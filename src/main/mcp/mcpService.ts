import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AgentCapabilities, McpServer } from '@agentclientprotocol/sdk'
import {
  BUILTIN_ROBLOX_MCP_ID,
  isMcpTransport,
  type McpKeyValue,
  type McpPresetSummary,
  type McpProbeResult,
  type McpProbeToolSummary,
  type McpServerInput,
  type McpServerStatus,
  type McpServerView,
  type McpTransport,
  type StudioInstallationInfo
} from '@shared/contracts'
import type { GitHubAuthService } from '../git/githubAuthService'
import type {
  McpRepository,
  StoredMcpServer
} from '../database/mcpRepository'
import { redactText, type Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { findOnPath, getEnv } from '../scaffold/toolchainService'
import {
  StudioMcpClient,
  type McpToolDefinition
} from '../studio/studioMcpClient'

const BUILTIN_LOCKED_MESSAGE =
  'Roblox Studio MCP is built-in and required by Placewright.'
const MCP_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const MAX_COMMAND_LENGTH = 4096
const MAX_ARG_COUNT = 64
const MAX_ARG_LENGTH = 4096
const MAX_ENV_COUNT = 64
const MAX_URL_LENGTH = 2048
const MAX_HEADER_COUNT = 32
const PROBE_TIMEOUT_MS = 10_000
const MCP_PROTOCOL_VERSION = '2025-06-18'

export interface SkippedMcpServer {
  id: string
  name: string
  required: boolean
  reason: string
}

export interface ResolvedMcpBundle {
  servers: McpServer[]
  activeNames: string[]
  skipped: SkippedMcpServer[]
}

export const GITHUB_REMOTE_MCP_URL = 'https://api.githubcopilot.com/mcp/'

interface McpPresetDef {
  id: string
  name: string
  displayName: string
  description: string
  transport: 'http' | 'sse'
  url: string
  requiresGitHubAuth: boolean
}

const REMOTE_MCP_PRESETS: McpPresetDef[] = [
  {
    id: 'github-remote',
    name: 'github',
    displayName: 'GitHub Remote MCP',
    description: 'Issues, PRs, repos, and GitHub Actions directly in AI Chat using your in-app GitHub sign-in.',
    transport: 'http',
    url: GITHUB_REMOTE_MCP_URL,
    requiresGitHubAuth: true
  },
  {
    id: 'context7',
    name: 'context7',
    displayName: 'Context7 Docs MCP',
    description: 'Live up-to-date documentation search over remote HTTP (no local installation required).',
    transport: 'http',
    url: 'https://mcp.context7.com/mcp',
    requiresGitHubAuth: false
  }
]

export interface McpServiceOptions {
  repository: McpRepository
  getStudioSnapshot: (
    refresh?: boolean
  ) => Promise<{ info: StudioInstallationInfo; error: string | null }>
  githubAuth?: GitHubAuthService
  supervisor: ProcessSupervisor
  logger: Logger
  appVersion?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  fetchImpl?: typeof fetch
  now?: () => Date
}

interface NormalizedMcpInput {
  name: string
  transport: McpTransport
  enabled: boolean
  command: string | null
  args: string[]
  env: McpKeyValue[]
  url: string | null
  headers: McpKeyValue[]
}

interface JsonRpcResponse {
  id?: number | string | null
  result?: unknown
  error?: { code?: number; message?: string }
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isAbsoluteAnyPlatform(target: string): boolean {
  return path.isAbsolute(target) || path.win32.isAbsolute(target)
}

function findCommandOnPath(
  env: NodeJS.ProcessEnv,
  command: string,
  platform: NodeJS.Platform
): string | null {
  const fromHelper = findOnPath(env, command, platform)
  if (fromHelper) {
    return fromHelper
  }
  const pathValue = getEnv(env, 'PATH') ?? ''
  const delimiter = platform === 'win32' ? ';' : ':'
  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) continue
    const candidate = path.join(entry, command)
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

function resolveStdioCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string | null {
  const trimmed = command.trim()
  if (!trimmed) {
    return null
  }
  if (isAbsoluteAnyPlatform(trimmed)) {
    return isFile(trimmed) ? path.resolve(trimmed) : null
  }
  return findCommandOnPath(env, trimmed, platform)
}

function validateEnvList(raw: unknown): McpKeyValue[] {
  if (raw === undefined || raw === null) {
    return []
  }
  if (!Array.isArray(raw)) {
    throw new Error('Environment variables must be a list.')
  }
  if (raw.length > MAX_ENV_COUNT) {
    throw new Error(`Too many environment variables (max ${MAX_ENV_COUNT}).`)
  }
  const seen = new Set<string>()
  const result: McpKeyValue[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Each environment variable must be an object.')
    }
    const record = entry as Record<string, unknown>
    if (typeof record.name !== 'string' || typeof record.value !== 'string') {
      throw new Error('Environment variable name and value must be strings.')
    }
    const name = record.name.trim()
    if (!ENV_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid environment variable name: "${name}".`)
    }
    if (record.value.includes('\0')) {
      throw new Error(`Environment variable "${name}" contains invalid characters.`)
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate environment variable: "${name}".`)
    }
    seen.add(name)
    result.push({ name, value: record.value })
  }
  return result
}

function validateHeaderList(raw: unknown): McpKeyValue[] {
  if (raw === undefined || raw === null) {
    return []
  }
  if (!Array.isArray(raw)) {
    throw new Error('HTTP headers must be a list.')
  }
  if (raw.length > MAX_HEADER_COUNT) {
    throw new Error(`Too many HTTP headers (max ${MAX_HEADER_COUNT}).`)
  }
  const seen = new Set<string>()
  const result: McpKeyValue[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Each HTTP header must be an object.')
    }
    const record = entry as Record<string, unknown>
    if (typeof record.name !== 'string' || typeof record.value !== 'string') {
      throw new Error('HTTP header name and value must be strings.')
    }
    const name = record.name.trim()
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid HTTP header name: "${name}".`)
    }
    if (/[\r\n\0]/.test(record.value)) {
      throw new Error(`HTTP header "${name}" contains invalid characters.`)
    }
    const lower = name.toLowerCase()
    if (seen.has(lower)) {
      throw new Error(`Duplicate HTTP header: "${name}".`)
    }
    seen.add(lower)
    result.push({ name, value: record.value })
  }
  return result
}

function normalizeServerInput(raw: unknown): NormalizedMcpInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('MCP server configuration must be an object.')
  }
  const input = raw as Record<string, unknown>
  if (typeof input.name !== 'string') {
    throw new Error('MCP server name is required.')
  }
  const name = input.name.trim()
  if (!MCP_NAME_PATTERN.test(name)) {
    throw new Error(
      'Server name must start with a letter or number and use only letters, numbers, ".", "_", or "-" (max 64 characters).'
    )
  }
  if (name.toLowerCase() === BUILTIN_ROBLOX_MCP_ID) {
    throw new Error(
      `"${BUILTIN_ROBLOX_MCP_ID}" is reserved for the built-in Roblox Studio MCP server.`
    )
  }
  if (!isMcpTransport(input.transport)) {
    throw new Error('Transport must be stdio, http, or sse.')
  }
  const enabled =
    input.enabled === undefined ? true : Boolean(input.enabled)

  if (input.transport === 'stdio') {
    if (typeof input.command !== 'string') {
      throw new Error('Command is required for stdio MCP servers.')
    }
    const command = input.command.trim()
    if (!command) {
      throw new Error('Command is required for stdio MCP servers.')
    }
    if (command.length > MAX_COMMAND_LENGTH) {
      throw new Error('Command path is too long.')
    }
    if (command.includes('\0')) {
      throw new Error('Command path contains invalid characters.')
    }
    if (/^(\\\\|\/\/)/.test(command)) {
      throw new Error('Network (UNC) command paths are not supported.')
    }

    let args: string[] = []
    if (input.args !== undefined && input.args !== null) {
      if (!Array.isArray(input.args)) {
        throw new Error('Arguments must be a list of strings.')
      }
      if (input.args.length > MAX_ARG_COUNT) {
        throw new Error(`Too many arguments (max ${MAX_ARG_COUNT}).`)
      }
      args = input.args.map((arg) => {
        if (typeof arg !== 'string') {
          throw new Error('Each argument must be a string.')
        }
        if (arg.length > MAX_ARG_LENGTH) {
          throw new Error('Argument is too long.')
        }
        if (arg.includes('\0')) {
          throw new Error('Argument contains invalid characters.')
        }
        return arg
      })
    }

    const env = validateEnvList(input.env)
    return {
      name,
      transport: 'stdio',
      enabled,
      command,
      args,
      env,
      url: null,
      headers: []
    }
  }

  if (typeof input.url !== 'string') {
    throw new Error('URL is required for HTTP/SSE MCP servers.')
  }
  const rawUrl = input.url.trim()
  if (!rawUrl) {
    throw new Error('URL is required for HTTP/SSE MCP servers.')
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    throw new Error('URL is too long.')
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Enter a valid http:// or https:// URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('MCP server URL must use http:// or https://.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(
      'Credentials in MCP server URLs are not supported. Use HTTP headers instead.'
    )
  }
  const headers = validateHeaderList(input.headers)
  return {
    name,
    transport: input.transport,
    enabled,
    command: null,
    args: [],
    env: [],
    url: parsed.toString(),
    headers
  }
}

function mapTools(tools: McpToolDefinition[] | undefined): McpProbeToolSummary[] {
  if (!Array.isArray(tools)) {
    return []
  }
  return tools
    .filter((tool) => tool && typeof tool.name === 'string' && tool.name.trim())
    .map((tool) => ({
      name: tool.name.trim(),
      description:
        typeof tool.description === 'string' && tool.description.trim()
          ? tool.description.trim()
          : null
    }))
}

function extractJsonRpcFromSse(bodyText: string, expectedId?: number): JsonRpcResponse | null {
  const blocks = bodyText.replace(/\r\n/g, '\n').split('\n\n')
  let fallback: JsonRpcResponse | null = null
  for (const block of blocks) {
    const dataLines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
    if (dataLines.length === 0) continue
    const payload = dataLines.join('\n').trim()
    if (!payload) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    const message = parsed as JsonRpcResponse
    if (expectedId !== undefined && Number(message.id) === expectedId) {
      return message
    }
    fallback = message
  }
  return fallback
}

function parseJsonRpcResponse(
  contentType: string,
  bodyText: string,
  expectedId?: number
): JsonRpcResponse {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    throw new Error('MCP server returned an empty response.')
  }
  if (/text\/event-stream/i.test(contentType) || trimmed.startsWith('data:') || trimmed.startsWith('event:')) {
    const fromSse = extractJsonRpcFromSse(trimmed, expectedId)
    if (!fromSse) {
      throw new Error('MCP server returned an unreadable SSE response.')
    }
    return fromSse
  }
  const parsed = JSON.parse(trimmed) as unknown
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('MCP server returned an invalid JSON-RPC payload.')
  }
  return parsed as JsonRpcResponse
}

function buildHeaderMap(headers: McpKeyValue[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const header of headers) {
    map[header.name] = header.value
  }
  return map
}

function createAbortSignal(timeoutMs: number): {
  controller: AbortController
  dispose: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`MCP probe timed out after ${timeoutMs}ms.`))
  }, timeoutMs)
  timer.unref?.()
  return {
    controller,
    dispose: () => clearTimeout(timer)
  }
}

export class McpService {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  private readonly appVersion: string
  private readonly probeCache = new Map<string, McpProbeResult>()

  constructor(private readonly options: McpServiceOptions) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.now = options.now ?? (() => new Date())
    this.appVersion = options.appVersion ?? '0.1.0'
  }

  async list(refresh = false): Promise<McpServerView[]> {
    const builtIn = await this.buildRobloxServerView(refresh)
    const custom = this.options.repository
      .list()
      .map((record) => this.buildCustomServerView(record))
    return [builtIn, ...custom]
  }

  listPresets(): McpPresetSummary[] {
    const existing = new Set(
      this.options.repository.list().map((row) => row.name.toLowerCase())
    )
    return REMOTE_MCP_PRESETS.map((preset) => ({
      id: preset.id,
      name: preset.name,
      displayName: preset.displayName,
      description: preset.description,
      transport: preset.transport,
      url: preset.url,
      requiresGitHubAuth: preset.requiresGitHubAuth,
      installed: existing.has(preset.name.toLowerCase())
    }))
  }

  enablePreset(presetId: string): McpServerView {
    const preset = REMOTE_MCP_PRESETS.find((entry) => entry.id === presetId)
    if (!preset) {
      throw new Error(`Unknown MCP preset: ${presetId}`)
    }
    const existing = this.options.repository.findByName(preset.name)
    if (existing) {
      const updatedAt = this.now().toISOString()
      this.options.repository.setEnabled(existing.id, true, updatedAt)
      this.probeCache.delete(existing.id)
      return this.buildCustomServerView({ ...existing, enabled: true, updatedAt })
    }
    if (preset.requiresGitHubAuth && !this.options.githubAuth?.getToken()) {
      throw new Error('Sign in to GitHub in the Git tab first to enable GitHub Remote MCP.')
    }
    return this.create({
      name: preset.name,
      transport: preset.transport,
      enabled: true,
      url: preset.url,
      headers: preset.requiresGitHubAuth
        ? [{ name: 'Authorization', value: '{{GITHUB_TOKEN}}' }]
        : []
    })
  }

  private resolveRuntimeHeaders(server: McpServerView): McpKeyValue[] {
    const token = this.options.githubAuth?.getToken() ?? null
    const isGitHubRemote =
      server.url?.toLowerCase().replace(/\/+$/, '') ===
      GITHUB_REMOTE_MCP_URL.toLowerCase().replace(/\/+$/, '')
    const resolved: McpKeyValue[] = []
    let hasAuthHeader = false
    for (const entry of server.headers) {
      if (entry.name.toLowerCase() === 'authorization') {
        hasAuthHeader = true
        if (entry.value.includes('{{GITHUB_TOKEN}}')) {
          if (token) {
            resolved.push({
              name: entry.name,
              value: `Bearer ${token}`
            })
          }
          continue
        }
      }
      resolved.push({ name: entry.name, value: entry.value })
    }
    if (isGitHubRemote && !hasAuthHeader && token) {
      resolved.push({ name: 'Authorization', value: `Bearer ${token}` })
    }
    return resolved
  }

  create(input: McpServerInput): McpServerView {
    const normalized = normalizeServerInput(input)
    if (this.options.repository.findByName(normalized.name)) {
      throw new Error(`An MCP server named "${normalized.name}" already exists.`)
    }
    const timestamp = this.now().toISOString()
    const record: StoredMcpServer = {
      id: randomUUID(),
      name: normalized.name,
      transport: normalized.transport,
      enabled: normalized.enabled,
      command: normalized.command,
      args: normalized.args,
      env: normalized.env,
      url: normalized.url,
      headers: normalized.headers,
      createdAt: timestamp,
      updatedAt: timestamp
    }
    this.options.repository.insert(record)
    this.options.logger.info('MCP server added', {
      serverId: record.id,
      name: record.name,
      transport: record.transport
    })
    return this.buildCustomServerView(record)
  }

  update(id: string, input: McpServerInput): McpServerView {
    if (id === BUILTIN_ROBLOX_MCP_ID) {
      throw new Error(BUILTIN_LOCKED_MESSAGE)
    }
    const existing = this.options.repository.findById(id)
    if (!existing) {
      throw new Error('MCP server not found.')
    }
    const normalized = normalizeServerInput(input)
    const clash = this.options.repository.findByName(normalized.name)
    if (clash && clash.id !== id) {
      throw new Error(`An MCP server named "${normalized.name}" already exists.`)
    }
    const updated: StoredMcpServer = {
      ...existing,
      name: normalized.name,
      transport: normalized.transport,
      enabled: normalized.enabled,
      command: normalized.command,
      args: normalized.args,
      env: normalized.env,
      url: normalized.url,
      headers: normalized.headers,
      updatedAt: this.now().toISOString()
    }
    this.options.repository.update(updated)
    this.probeCache.delete(id)
    this.options.logger.info('MCP server updated', {
      serverId: updated.id,
      name: updated.name,
      transport: updated.transport
    })
    return this.buildCustomServerView(updated)
  }

  setEnabled(id: string, enabled: boolean): McpServerView {
    if (id === BUILTIN_ROBLOX_MCP_ID) {
      throw new Error(BUILTIN_LOCKED_MESSAGE)
    }
    if (typeof enabled !== 'boolean') {
      throw new Error('Enabled must be a boolean.')
    }
    const existing = this.options.repository.findById(id)
    if (!existing) {
      throw new Error('MCP server not found.')
    }
    const updatedAt = this.now().toISOString()
    this.options.repository.setEnabled(id, enabled, updatedAt)
    this.probeCache.delete(id)
    return this.buildCustomServerView({
      ...existing,
      enabled,
      updatedAt
    })
  }

  delete(id: string): void {
    if (id === BUILTIN_ROBLOX_MCP_ID) {
      throw new Error(BUILTIN_LOCKED_MESSAGE)
    }
    const existing = this.options.repository.findById(id)
    if (!existing) {
      throw new Error('MCP server not found.')
    }
    this.options.repository.delete(id)
    this.probeCache.delete(id)
    this.options.logger.info('MCP server removed', {
      serverId: existing.id,
      name: existing.name
    })
  }

  async resolveForAgent(
    agentCapabilities?: AgentCapabilities | null
  ): Promise<ResolvedMcpBundle> {
    const views = await this.list(false)
    const servers: McpServer[] = []
    const activeNames: string[] = []
    const skipped: SkippedMcpServer[] = []

    for (const server of views) {
      if (!server.enabled) {
        continue
      }

      if (server.transport === 'stdio') {
        if (!server.resolvedCommand) {
          skipped.push({
            id: server.id,
            name: server.name,
            required: server.required,
            reason: server.statusMessage ?? 'Executable not found.'
          })
          continue
        }
        servers.push({
          name: server.name,
          command: server.resolvedCommand,
          args: [...server.args],
          env: server.env.map((entry) => ({
            name: entry.name,
            value: entry.value
          }))
        })
        activeNames.push(server.name)
        continue
      }

      if (server.transport === 'http') {
        if (!agentCapabilities?.mcpCapabilities?.http) {
          skipped.push({
            id: server.id,
            name: server.name,
            required: server.required,
            reason: 'Agent does not advertise HTTP MCP support.'
          })
          continue
        }
        const headers = this.resolveRuntimeHeaders(server)
        const needsGitHub = server.headers.some((h) => h.value.includes('{{GITHUB_TOKEN}}'))
        if (needsGitHub && !headers.some((h) => h.name.toLowerCase() === 'authorization')) {
          skipped.push({
            id: server.id,
            name: server.name,
            required: server.required,
            reason: 'Sign in to GitHub first to authorize GitHub Remote MCP.'
          })
          continue
        }
        servers.push({
          type: 'http',
          name: server.name,
          url: server.url!,
          headers
        })
        activeNames.push(server.name)
        continue
      }

      if (!agentCapabilities?.mcpCapabilities?.sse) {
        skipped.push({
          id: server.id,
          name: server.name,
          required: server.required,
          reason: 'Agent does not advertise SSE MCP support.'
        })
        continue
      }
      servers.push({
        type: 'sse',
        name: server.name,
        url: server.url!,
        headers: this.resolveRuntimeHeaders(server)
      })
      activeNames.push(server.name)
    }

    return { servers, activeNames, skipped }
  }

  async probeServer(id: string): Promise<McpProbeResult> {
    const server =
      id === BUILTIN_ROBLOX_MCP_ID
        ? await this.buildRobloxServerView(true)
        : (() => {
            const record = this.options.repository.findById(id)
            if (!record) {
              throw new Error('MCP server not found.')
            }
            return this.buildCustomServerView(record)
          })()

    const startedAt = Date.now()
    try {
      const probed =
        server.transport === 'stdio'
          ? await this.probeStdioServer(server)
          : server.transport === 'http'
            ? await this.probeHttpServer(server)
            : await this.probeSseServer(server)
      const result: McpProbeResult = {
        ok: true,
        serverId: server.id,
        transport: server.transport,
        protocolVersion: probed.protocolVersion,
        serverName: probed.serverName,
        serverVersion: probed.serverVersion,
        toolCount: probed.tools.length,
        tools: probed.tools,
        error: null,
        durationMs: Date.now() - startedAt,
        checkedAt: this.now().toISOString()
      }
      this.probeCache.set(server.id, result)
      return result
    } catch (error) {
      const safeError = redactText(
        error instanceof Error ? error.message : String(error)
      ).trim()
      this.options.logger.warn('MCP server probe failed', {
        serverId: server.id,
        name: server.name,
        transport: server.transport,
        error: safeError
      })
      const result: McpProbeResult = {
        ok: false,
        serverId: server.id,
        transport: server.transport,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
        toolCount: 0,
        tools: [],
        error: safeError || 'MCP probe failed.',
        durationMs: Date.now() - startedAt,
        checkedAt: this.now().toISOString()
      }
      this.probeCache.set(server.id, result)
      return result
    }
  }

  private async buildRobloxServerView(refresh: boolean): Promise<McpServerView> {
    let snapshot: { info: StudioInstallationInfo; error: string | null }
    try {
      snapshot = await this.options.getStudioSnapshot(refresh)
    } catch (error) {
      snapshot = {
        info: {
          installed: false,
          versionDir: null,
          studioExecutable: null,
          mcpExecutable: null,
          batchPath: null,
          override: false
        },
        error: error instanceof Error ? error.message : String(error)
      }
    }

    const mcpExecutable = snapshot.info.mcpExecutable
    let status: McpServerStatus
    let statusMessage: string | null
    if (snapshot.error) {
      status = 'broken'
      statusMessage = snapshot.error
    } else if (!mcpExecutable) {
      status = snapshot.info.installed ? 'broken' : 'missing'
      statusMessage = snapshot.info.installed
        ? 'StudioMCP.exe was not found in the Roblox Studio installation. Update Roblox Studio to enable shared MCP access.'
        : 'Roblox Studio was not found. Install Roblox Studio so all agents can use the required Roblox Studio MCP server.'
    } else {
      status = 'ready'
      statusMessage = null
    }

    return {
      id: BUILTIN_ROBLOX_MCP_ID,
      name: BUILTIN_ROBLOX_MCP_ID,
      displayName: 'Roblox Studio MCP',
      description:
        'Official Roblox Studio MCP server shared with all AI agents for inspecting places, playtesting, console logs, and screenshots.',
      transport: 'stdio',
      builtIn: true,
      required: true,
      enabled: true,
      status,
      statusMessage,
      command: mcpExecutable,
      resolvedCommand: mcpExecutable,
      args: ['--stdio'],
      env: [],
      url: null,
      headers: [],
      lastProbe: this.probeCache.get(BUILTIN_ROBLOX_MCP_ID) ?? null,
      createdAt: '',
      updatedAt: ''
    }
  }

  private buildCustomServerView(record: StoredMcpServer): McpServerView {
    let resolvedCommand: string | null = null
    let status: McpServerStatus
    let statusMessage: string | null = null

    if (record.transport === 'stdio') {
      resolvedCommand = record.command
        ? resolveStdioCommand(record.command, this.env, this.platform)
        : null
      if (!record.enabled) {
        status = 'disabled'
      } else if (resolvedCommand) {
        status = 'ready'
      } else {
        status = 'missing'
        statusMessage = `Command "${record.command ?? ''}" was not found on PATH or at the configured path.`
      }
    } else {
      status = record.enabled ? 'ready' : 'disabled'
    }

    return {
      id: record.id,
      name: record.name,
      displayName: record.name,
      description: null,
      transport: record.transport,
      builtIn: false,
      required: false,
      enabled: record.enabled,
      status,
      statusMessage,
      command: record.command,
      resolvedCommand,
      args: [...record.args],
      env: record.env.map((entry) => ({ ...entry })),
      url: record.url,
      headers: record.headers.map((entry) => ({ ...entry })),
      lastProbe: this.probeCache.get(record.id) ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  private async probeStdioServer(server: McpServerView): Promise<{
    protocolVersion: string | null
    serverName: string | null
    serverVersion: string | null
    tools: McpProbeToolSummary[]
  }> {
    if (!server.resolvedCommand) {
      throw new Error(server.statusMessage ?? 'Executable not found.')
    }
    const env: NodeJS.ProcessEnv = { ...this.env }
    for (const entry of server.env) {
      env[entry.name] = entry.value
    }
    const client = new StudioMcpClient({
      commandPath: server.resolvedCommand,
      args: server.args,
      env,
      clientName: 'placewright',
      clientVersion: this.appVersion,
      connectTimeoutMs: PROBE_TIMEOUT_MS,
      requestTimeoutMs: PROBE_TIMEOUT_MS,
      logger: this.options.logger,
      supervisor: this.options.supervisor,
      processId: `mcp-probe-${randomUUID()}`
    })
    try {
      const info = await client.connect()
      return {
        protocolVersion: info.protocolVersion,
        serverName: info.serverName,
        serverVersion: info.serverVersion,
        tools: mapTools(info.tools)
      }
    } finally {
      await client.close().catch(() => undefined)
    }
  }

  private async probeHttpServer(server: McpServerView): Promise<{
    protocolVersion: string | null
    serverName: string | null
    serverVersion: string | null
    tools: McpProbeToolSummary[]
  }> {
    if (!server.url) {
      throw new Error('Server URL is missing.')
    }
    const abort = createAbortSignal(PROBE_TIMEOUT_MS)
    try {
      const baseHeaders: Record<string, string> = {
        ...buildHeaderMap(this.resolveRuntimeHeaders(server)),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      }

      const initRes = await this.postJsonRpc(
        server.url,
        baseHeaders,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: {
              name: 'placewright',
              version: this.appVersion
            }
          }
        },
        abort.controller.signal,
        1
      )
      const sessionId = initRes.sessionId
      const sessionHeaders: Record<string, string> = sessionId
        ? { ...baseHeaders, 'Mcp-Session-Id': sessionId }
        : baseHeaders

      if (initRes.message.error) {
        throw new Error(
          initRes.message.error.message ?? 'MCP initialize request failed.'
        )
      }
      const initResult = (initRes.message.result ?? {}) as {
        protocolVersion?: string
        serverInfo?: { name?: string; version?: string }
      }

      // Best-effort initialized notification; some stateless servers return 202/204/404.
      await this.fetchImpl(server.url, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {}
        }),
        signal: abort.controller.signal
      }).catch(() => undefined)

      const toolsRes = await this.postJsonRpc(
        server.url,
        sessionHeaders,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {}
        },
        abort.controller.signal,
        2
      )
      if (toolsRes.message.error) {
        throw new Error(
          toolsRes.message.error.message ?? 'MCP tools/list request failed.'
        )
      }
      const toolsResult = (toolsRes.message.result ?? {}) as {
        tools?: McpToolDefinition[]
      }
      return {
        protocolVersion:
          typeof initResult.protocolVersion === 'string'
            ? initResult.protocolVersion
            : null,
        serverName:
          typeof initResult.serverInfo?.name === 'string'
            ? initResult.serverInfo.name
            : null,
        serverVersion:
          typeof initResult.serverInfo?.version === 'string'
            ? initResult.serverInfo.version
            : null,
        tools: mapTools(toolsResult.tools)
      }
    } finally {
      abort.dispose()
    }
  }

  private async postJsonRpc(
    url: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    signal: AbortSignal,
    expectedId: number
  ): Promise<{ message: JsonRpcResponse; sessionId: string | null }> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
    }
    const contentType = response.headers.get('content-type') ?? ''
    const sessionId =
      response.headers.get('mcp-session-id') ??
      response.headers.get('Mcp-Session-Id')
    const text = await response.text()
    const message = parseJsonRpcResponse(contentType, text, expectedId)
    return { message, sessionId }
  }

  private async probeSseServer(server: McpServerView): Promise<{
    protocolVersion: string | null
    serverName: string | null
    serverVersion: string | null
    tools: McpProbeToolSummary[]
  }> {
    if (!server.url) {
      throw new Error('Server URL is missing.')
    }
    const abort = createAbortSignal(PROBE_TIMEOUT_MS)
    const pending = new Map<
      number,
      {
        resolve: (value: JsonRpcResponse) => void
        reject: (error: Error) => void
      }
    >()
    const endpointState: {
      resolve: ((endpoint: string) => void) | null
      reject: ((error: Error) => void) | null
    } = {
      resolve: null,
      reject: null
    }
    const endpointPromise = new Promise<string>((resolve, reject) => {
      endpointState.resolve = resolve
      endpointState.reject = reject
    })

    const rejectAll = (error: Error): void => {
      if (endpointState.reject) {
        const reject = endpointState.reject
        endpointState.reject = null
        endpointState.resolve = null
        reject(error)
      }
      for (const [id, entry] of pending) {
        entry.reject(error)
        pending.delete(id)
      }
    }

    abort.controller.signal.addEventListener(
      'abort',
      () => {
        const reason = abort.controller.signal.reason
        rejectAll(
          reason instanceof Error
            ? reason
            : new Error(`MCP SSE probe timed out after ${PROBE_TIMEOUT_MS}ms.`)
        )
      },
      { once: true }
    )

    const baseHeaders: Record<string, string> = buildHeaderMap(
      this.resolveRuntimeHeaders(server)
    )
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

    try {
      const response = await this.fetchImpl(server.url, {
        method: 'GET',
        headers: {
          ...baseHeaders,
          Accept: 'text/event-stream'
        },
        signal: abort.controller.signal
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
      }
      if (!response.body) {
        throw new Error('SSE endpoint did not return a response stream.')
      }

      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      const pump = (async (): Promise<void> => {
        try {
          while (!abort.controller.signal.aborted) {
            const { value, done } = await reader!.read()
            if (done) {
              break
            }
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
            let sepIndex: number
            while ((sepIndex = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, sepIndex)
              buffer = buffer.slice(sepIndex + 2)
              let eventName = 'message'
              const dataLines: string[] = []
              for (const line of block.split('\n')) {
                if (line.startsWith('event:')) {
                  eventName = line.slice(6).trim()
                } else if (line.startsWith('data:')) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
              if (dataLines.length === 0) continue
              const data = dataLines.join('\n').trim()
              if (eventName === 'endpoint' && endpointState.resolve) {
                const resolved = new URL(data, server.url!).toString()
                const fn = endpointState.resolve
                endpointState.resolve = null
                endpointState.reject = null
                fn(resolved)
              } else if (eventName === 'message') {
                let msg: JsonRpcResponse
                try {
                  msg = JSON.parse(data) as JsonRpcResponse
                } catch {
                  continue
                }
                if (msg && msg.id !== undefined && msg.id !== null) {
                  const id = Number(msg.id)
                  const waiter = pending.get(id)
                  if (waiter) {
                    pending.delete(id)
                    waiter.resolve(msg)
                  }
                }
              }
            }
          }
          rejectAll(new Error('SSE stream closed before MCP probe completed.'))
        } catch (error) {
          rejectAll(error instanceof Error ? error : new Error(String(error)))
        }
      })()

      const endpointUrl = await endpointPromise
      const sendSseRequest = async (
        id: number,
        method: string,
        params: Record<string, unknown>
      ): Promise<JsonRpcResponse> => {
        const waiterPromise = new Promise<JsonRpcResponse>((resolve, reject) => {
          pending.set(id, { resolve, reject })
        })
        const postRes = await this.fetchImpl(endpointUrl, {
          method: 'POST',
          headers: {
            ...baseHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: abort.controller.signal
        })
        if (!postRes.ok) {
          pending.delete(id)
          throw new Error(`HTTP ${postRes.status} ${postRes.statusText}`.trim())
        }
        const text = await postRes.text()
        if (text.trim()) {
          try {
            const inline = JSON.parse(text) as JsonRpcResponse
            if (inline && typeof inline === 'object' && inline.id !== undefined) {
              const waiter = pending.get(id)
              if (waiter) {
                pending.delete(id)
                waiter.resolve(inline)
              }
            }
          } catch {
            // Response will arrive on the SSE stream.
          }
        }
        return waiterPromise
      }

      const initMessage = await sendSseRequest(1, 'initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: 'placewright',
          version: this.appVersion
        }
      })
      if (initMessage.error) {
        throw new Error(
          initMessage.error.message ?? 'MCP initialize request failed.'
        )
      }
      const initResult = (initMessage.result ?? {}) as {
        protocolVersion?: string
        serverInfo?: { name?: string; version?: string }
      }

      await this.fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {}
        }),
        signal: abort.controller.signal
      }).catch(() => undefined)

      const toolsMessage = await sendSseRequest(2, 'tools/list', {})
      if (toolsMessage.error) {
        throw new Error(
          toolsMessage.error.message ?? 'MCP tools/list request failed.'
        )
      }
      const toolsResult = (toolsMessage.result ?? {}) as {
        tools?: McpToolDefinition[]
      }

      abort.controller.abort()
      await pump.catch(() => undefined)

      return {
        protocolVersion:
          typeof initResult.protocolVersion === 'string'
            ? initResult.protocolVersion
            : null,
        serverName:
          typeof initResult.serverInfo?.name === 'string'
            ? initResult.serverInfo.name
            : null,
        serverVersion:
          typeof initResult.serverInfo?.version === 'string'
            ? initResult.serverInfo.version
            : null,
        tools: mapTools(toolsResult.tools)
      }
    } finally {
      abort.controller.abort()
      await reader?.cancel().catch(() => undefined)
      abort.dispose()
    }
  }
}
