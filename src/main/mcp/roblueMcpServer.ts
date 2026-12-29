import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type {
  AssetStylePreset,
  RobloxAssetProfile,
  RoblueMcpBuildPlan,
  RoblueMcpLastCall,
  RoblueMcpServerStatus,
  RoblueMcpTokenResult
} from '@shared/contracts'
import type { AssetsService } from '../assets/assetsService'
import type { ProjectEnvironmentService } from '../environment/projectEnvironmentService'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import type { SecretVault } from '../security/secretVault'
import type { SettingsService } from '../settings/settingsService'
import type { StudioService } from '../studio/studioService'
import { ROBLUE_MCP_ENDPOINT_FILENAME } from './roblueMcpBridge'

export const ROBLUE_MCP_TOKEN_VAULT_KEY = 'roblueMcp.bearerToken'
const MAX_BODY_BYTES = 512 * 1024
const MAX_SUBMITTED_PLANS = 20

const FORBIDDEN_TOOLS = new Set([
  'save_place',
  'publish',
  'publish_place',
  'upload_roblox',
  'delete_project',
  'exec_shell'
])

export interface RoblueMcpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const ROBLUE_MCP_TOOLS: RoblueMcpToolDefinition[] = [
  {
    name: 'list_projects',
    description: 'List local Roblox projects registered in Roblue (metadata only).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_project_environment',
    description: 'Inspect Rokit, Rojo, Wally, Selene, StyLua, and Studio readiness for a project.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'rojo_status_and_build',
    description: 'Check Rojo server status, start/stop Rojo, or inspect project readiness.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        action: { type: 'string', enum: ['status', 'start', 'stop'] }
      }
    }
  },
  {
    name: 'studio_list_instances',
    description: 'List open Roblox Studio instances reported via Studio MCP.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'studio_playtest',
    description: 'Start or stop playtest in a selected open Roblox Studio instance.',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'studioId', 'action'],
      properties: {
        projectId: { type: 'string' },
        studioId: { type: 'string' },
        action: { type: 'string', enum: ['start', 'stop'] }
      }
    }
  },
  {
    name: 'studio_console',
    description: 'Read console output from a selected Roblox Studio instance.',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'studioId'],
      properties: {
        projectId: { type: 'string' },
        studioId: { type: 'string' }
      }
    }
  },
  {
    name: 'studio_screenshot',
    description: 'Capture a screenshot from a selected Roblox Studio instance.',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'studioId'],
      properties: {
        projectId: { type: 'string' },
        studioId: { type: 'string' }
      }
    }
  },
  {
    name: 'list_and_validate_assets',
    description: 'List project 3D assets and their Roblox validation scores.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: { projectId: { type: 'string' } }
    }
  },
  {
    name: 'export_asset',
    description: 'Export a project 3D asset (.glb or .rbxmx) to a path inside that project folder.',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'assetId', 'format', 'outputPath'],
      properties: {
        projectId: { type: 'string' },
        assetId: { type: 'string' },
        format: { type: 'string', enum: ['glb', 'rbxmx'] },
        outputPath: { type: 'string' }
      }
    }
  },
  {
    name: 'generate_procedural_asset',
    description: 'Generate a local procedural 3D asset draft (never uploaded automatically).',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'prompt'],
      properties: {
        projectId: { type: 'string' },
        prompt: { type: 'string' },
        style: { type: 'string', enum: ['low-poly', 'pbr-stylized', 'voxel', 'realistic'] },
        profile: { type: 'string', enum: ['prop', 'hero', 'tool', 'ugc', 'avatar'] },
        targetHeightStuds: { type: 'number' }
      }
    }
  },
  {
    name: 'submit_build_plan',
    description: 'Submit a proposed build plan to display inside Roblue for user review.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary', 'steps'],
      properties: {
        projectId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' } }
      }
    }
  }
]

export interface RoblueMcpServerDeps {
  userDataPath: string
  executablePath: string
  secretVault: Pick<SecretVault, 'isAvailable' | 'has' | 'get' | 'set' | 'delete' | 'getMaskedHint'>
  settingsService: Pick<SettingsService, 'getRoblueMcpEnabled' | 'setRoblueMcpEnabled'>
  projectService: Pick<ProjectService, 'list' | 'findById'>
  environmentService?: Pick<ProjectEnvironmentService, 'status'>
  studioService?: Pick<
    StudioService,
    'getCockpitStatus' | 'startRojo' | 'stopRojo' | 'setPlay' | 'getConsole' | 'getScreenshot'
  >
  assetsService?: Pick<
    AssetsService,
    'list' | 'exportGlbToPath' | 'exportRbxmxToPath' | 'generate'
  >
  logger?: Logger
}

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export function tokensEqualConstantTime(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return false
  }
  return timingSafeEqual(a, b)
}

function assertOutputPathInsideProject(projectPath: string, rawOutputPath: string): string {
  const resolvedRoot = path.resolve(projectPath)
  const resolvedTarget = path.isAbsolute(rawOutputPath)
    ? path.resolve(rawOutputPath)
    : path.resolve(resolvedRoot, rawOutputPath)
  const relative = path.relative(resolvedRoot, resolvedTarget)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('export_asset outputPath must stay inside the selected project folder.')
  }
  return resolvedTarget
}

export class RoblueMcpServer {
  private server: http.Server | null = null
  private endpoint: string | null = null
  private lastCall: RoblueMcpLastCall | null = null
  private submittedPlans: RoblueMcpBuildPlan[] = []
  private lastError: string | null = null

  constructor(private readonly deps: RoblueMcpServerDeps) {}

  private get endpointFilePath(): string {
    return path.join(this.deps.userDataPath, ROBLUE_MCP_ENDPOINT_FILENAME)
  }

  private writeEndpointFile(url: string): void {
    mkdirSync(this.deps.userDataPath, { recursive: true })
    writeFileSync(
      this.endpointFilePath,
      `${JSON.stringify({ url, pid: process.pid, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 }
    )
  }

  private removeEndpointFile(): void {
    try {
      if (existsSync(this.endpointFilePath)) {
        unlinkSync(this.endpointFilePath)
      }
    } catch {
      // Ignore cleanup errors.
    }
  }

  getStatus(): RoblueMcpServerStatus {
    return {
      enabled: this.deps.settingsService.getRoblueMcpEnabled(),
      listening: this.server !== null && this.endpoint !== null,
      endpoint: this.endpoint,
      executablePath: this.deps.executablePath,
      hasToken: this.deps.secretVault.has(ROBLUE_MCP_TOKEN_VAULT_KEY),
      maskedTokenHint: this.deps.secretVault.getMaskedHint(ROBLUE_MCP_TOKEN_VAULT_KEY),
      encryptionAvailable: this.deps.secretVault.isAvailable(),
      lastCall: this.lastCall ? { ...this.lastCall } : null,
      submittedPlans: this.submittedPlans.map((plan) => ({
        ...plan,
        steps: [...plan.steps]
      })),
      error: this.lastError
    }
  }

  rotateToken(): RoblueMcpTokenResult {
    const token = `rbl_${randomBytes(24).toString('base64url')}`
    this.deps.secretVault.set(ROBLUE_MCP_TOKEN_VAULT_KEY, token)
    return { token, status: this.getStatus() }
  }

  revokeToken(): RoblueMcpServerStatus {
    this.deps.secretVault.delete(ROBLUE_MCP_TOKEN_VAULT_KEY)
    return this.getStatus()
  }

  revealToken(): string | null {
    return this.deps.secretVault.get(ROBLUE_MCP_TOKEN_VAULT_KEY)
  }

  dismissPlan(planId: string): RoblueMcpServerStatus {
    this.submittedPlans = this.submittedPlans.filter((plan) => plan.id !== planId)
    return this.getStatus()
  }

  async setEnabled(enabled: boolean): Promise<RoblueMcpServerStatus> {
    this.deps.settingsService.setRoblueMcpEnabled(enabled)
    if (enabled) {
      if (!this.deps.secretVault.has(ROBLUE_MCP_TOKEN_VAULT_KEY) && this.deps.secretVault.isAvailable()) {
        this.rotateToken()
      }
      await this.start()
    } else {
      await this.stop()
    }
    return this.getStatus()
  }

  async start(): Promise<string> {
    if (this.server && this.endpoint) {
      return this.endpoint
    }
    this.lastError = null
    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        this.lastError = error.message
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        resolve()
      })
    })

    const address = server.address() as AddressInfo | null
    if (!address || typeof address.port !== 'number') {
      server.close()
      throw new Error('Could not bind local MCP server to a loopback port.')
    }

    this.server = server
    this.endpoint = `http://127.0.0.1:${address.port}/mcp`
    this.writeEndpointFile(this.endpoint)
    this.deps.logger?.info('Roblue local MCP server listening', {
      endpoint: this.endpoint
    })
    return this.endpoint
  }

  async stop(): Promise<void> {
    const active = this.server
    this.server = null
    this.endpoint = null
    this.removeEndpointFile()
    if (!active) return
    await new Promise<void>((resolve) => {
      active.close(() => resolve())
    })
  }

  private verifyAuthorization(req: http.IncomingMessage): boolean {
    let expected: string | null = null
    try {
      expected = this.deps.secretVault.get(ROBLUE_MCP_TOKEN_VAULT_KEY)
    } catch {
      return false
    }
    if (!expected) return false

    const authHeader = req.headers.authorization
    if (typeof authHeader !== 'string') return false
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (!match) return false
    return tokensEqualConstantTime(match[1].trim(), expected)
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const sendJson = (status: number, payload: unknown): void => {
      const body = JSON.stringify(payload)
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      })
      res.end(body)
    }

    if (req.method !== 'POST' || req.url !== '/mcp') {
      sendJson(404, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Use POST /mcp.' }
      })
      return
    }

    if (!this.verifyAuthorization(req)) {
      sendJson(401, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: 'Unauthorized: missing, invalid, or revoked ROBLUE_MCP_TOKEN.'
        }
      })
      return
    }

    let rawBody = ''
    try {
      for await (const chunk of req) {
        rawBody += String(chunk)
        if (rawBody.length > MAX_BODY_BYTES) {
          sendJson(413, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Request body too large.' }
          })
          return
        }
      }
    } catch {
      sendJson(400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Failed to read request body.' }
      })
      return
    }

    let rpc: JsonRpcRequest
    try {
      rpc = JSON.parse(rawBody) as JsonRpcRequest
    } catch {
      sendJson(400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Invalid JSON body.' }
      })
      return
    }

    const id = rpc.id ?? null
    if (rpc.method === 'tools/list') {
      this.lastCall = {
        toolName: 'tools/list',
        timestamp: new Date().toISOString(),
        ok: true,
        errorCode: null
      }
      sendJson(200, {
        jsonrpc: '2.0',
        id,
        result: { tools: ROBLUE_MCP_TOOLS }
      })
      return
    }

    if (rpc.method === 'tools/call') {
      const toolName =
        typeof rpc.params?.name === 'string' ? rpc.params.name.trim() : ''
      const args =
        rpc.params?.arguments &&
        typeof rpc.params.arguments === 'object' &&
        !Array.isArray(rpc.params.arguments)
          ? (rpc.params.arguments as Record<string, unknown>)
          : {}
      try {
        const result = await this.invokeTool(toolName, args)
        this.lastCall = {
          toolName: toolName || 'unknown',
          timestamp: new Date().toISOString(),
          ok: true,
          errorCode: null
        }
        sendJson(200, { jsonrpc: '2.0', id, result })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const isForbidden = FORBIDDEN_TOOLS.has(toolName)
        this.lastCall = {
          toolName: toolName || 'unknown',
          timestamp: new Date().toISOString(),
          ok: false,
          errorCode: isForbidden ? 'FORBIDDEN' : 'TOOL_ERROR'
        }
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          error: { code: isForbidden ? -32601 : -32000, message }
        })
      }
      return
    }

    sendJson(200, {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${String(rpc.method)}` }
    })
  }

  private async invokeTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ content: Array<Record<string, unknown>> }> {
    if (FORBIDDEN_TOOLS.has(toolName)) {
      throw new Error(
        `Refusing forbidden action "${toolName}": Roblue MCP never publishes, saves places, uploads to Open Cloud, or deletes projects without desktop user approval.`
      )
    }

    const reqString = (key: string): string => {
      const val = args[key]
      if (typeof val !== 'string' || !val.trim()) {
        throw new Error(`Missing required string argument: ${key}`)
      }
      return val.trim()
    }

    const jsonContent = (value: unknown): { content: Array<Record<string, unknown>> } => ({
      content: [{ type: 'text', text: JSON.stringify(value, null, 2) }]
    })

    switch (toolName) {
      case 'list_projects': {
        const projects = this.deps.projectService.list().map((p) => ({
          id: p.id,
          name: p.name,
          path: p.path,
          exists: p.exists,
          lastOpenedAt: p.lastOpenedAt
        }))
        return jsonContent({ projects })
      }
      case 'get_project_environment': {
        if (!this.deps.environmentService) {
          throw new Error('Environment service is unavailable.')
        }
        return jsonContent(await this.deps.environmentService.status(reqString('projectId')))
      }
      case 'rojo_status_and_build': {
        if (!this.deps.studioService) {
          throw new Error('Studio service is unavailable.')
        }
        const projectId = reqString('projectId')
        const action = typeof args.action === 'string' ? args.action : 'status'
        if (action === 'start') {
          const next = await this.deps.studioService.startRojo(projectId)
          return jsonContent(next.rojo)
        }
        if (action === 'stop') {
          const next = await this.deps.studioService.stopRojo(projectId)
          return jsonContent(next.rojo)
        }
        const status = await this.deps.studioService.getCockpitStatus(projectId)
        return jsonContent(status.rojo)
      }
      case 'studio_list_instances': {
        if (!this.deps.studioService) {
          throw new Error('Studio service is unavailable.')
        }
        const status = await this.deps.studioService.getCockpitStatus(reqString('projectId'))
        return jsonContent({
          mcpState: status.mcp.state,
          studios: status.studios
        })
      }
      case 'studio_playtest': {
        if (!this.deps.studioService) {
          throw new Error('Studio service is unavailable.')
        }
        const action = reqString('action')
        if (action !== 'start' && action !== 'stop') {
          throw new Error('studio_playtest action must be "start" or "stop".')
        }
        const status = await this.deps.studioService.setPlay(
          reqString('projectId'),
          reqString('studioId'),
          action === 'start'
        )
        return jsonContent({ ok: true, studios: status.studios })
      }
      case 'studio_console': {
        if (!this.deps.studioService) {
          throw new Error('Studio service is unavailable.')
        }
        return jsonContent(
          await this.deps.studioService.getConsole(
            reqString('projectId'),
            reqString('studioId')
          )
        )
      }
      case 'studio_screenshot': {
        if (!this.deps.studioService) {
          throw new Error('Studio service is unavailable.')
        }
        const shot = await this.deps.studioService.getScreenshot(
          reqString('projectId'),
          reqString('studioId')
        )
        const base64 = shot.dataUrl.includes(',')
          ? shot.dataUrl.slice(shot.dataUrl.indexOf(',') + 1)
          : shot.dataUrl
        return {
          content: [
            { type: 'image', data: base64, mimeType: shot.mimeType },
            {
              type: 'text',
              text: `Captured Studio screenshot (${shot.width ?? '?'}x${shot.height ?? '?'}) at ${shot.capturedAt}.`
            }
          ]
        }
      }
      case 'list_and_validate_assets': {
        if (!this.deps.assetsService) {
          throw new Error('Assets service is unavailable.')
        }
        return jsonContent({ assets: await this.deps.assetsService.list(reqString('projectId')) })
      }
      case 'export_asset': {
        if (!this.deps.assetsService) {
          throw new Error('Assets service is unavailable.')
        }
        const projectId = reqString('projectId')
        const project = this.deps.projectService.findById(projectId)
        if (!project) {
          throw new Error('Project not found.')
        }
        const safePath = assertOutputPathInsideProject(project.path, reqString('outputPath'))
        const format = reqString('format')
        if (format === 'glb') {
          return jsonContent(
            await this.deps.assetsService.exportGlbToPath(
              projectId,
              reqString('assetId'),
              safePath
            )
          )
        }
        if (format === 'rbxmx') {
          return jsonContent(
            await this.deps.assetsService.exportRbxmxToPath(
              projectId,
              reqString('assetId'),
              safePath
            )
          )
        }
        throw new Error('format must be "glb" or "rbxmx".')
      }
      case 'generate_procedural_asset': {
        if (!this.deps.assetsService) {
          throw new Error('Assets service is unavailable.')
        }
        const detail = await this.deps.assetsService.generate({
          projectId: reqString('projectId'),
          prompt: reqString('prompt'),
          style:
            typeof args.style === 'string'
              ? (args.style as AssetStylePreset)
              : 'pbr-stylized',
          profile:
            typeof args.profile === 'string'
              ? (args.profile as RobloxAssetProfile)
              : 'prop',
          targetHeightStuds:
            typeof args.targetHeightStuds === 'number' && Number.isFinite(args.targetHeightStuds)
              ? args.targetHeightStuds
              : undefined
        })
        return jsonContent({
          id: detail.id,
          name: detail.name,
          status: detail.status,
          score: detail.score,
          totalTriangles: detail.totalTriangles,
          note: 'Saved locally as a draft. Nothing was uploaded to Roblox.'
        })
      }
      case 'submit_build_plan': {
        const title = reqString('title').slice(0, 120)
        const summary = reqString('summary').slice(0, 1200)
        const steps = Array.isArray(args.steps)
          ? args.steps
              .filter((step): step is string => typeof step === 'string' && step.trim().length > 0)
              .map((step) => step.trim().slice(0, 400))
              .slice(0, 20)
          : []
        const plan: RoblueMcpBuildPlan = {
          id: randomUUID(),
          projectId: typeof args.projectId === 'string' ? args.projectId.trim() || null : null,
          title,
          summary,
          steps,
          createdAt: new Date().toISOString()
        }
        this.submittedPlans = [plan, ...this.submittedPlans].slice(0, MAX_SUBMITTED_PLANS)
        return jsonContent({
          planId: plan.id,
          message: 'Build plan submitted to Roblue for desktop review.'
        })
      }
      default:
        throw new Error(`Unknown tool: ${toolName}`)
    }
  }
}
