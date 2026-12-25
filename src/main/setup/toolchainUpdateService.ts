import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  SETUP_ROKIT_TOOL_IDS,
  type SetupRokitToolId,
  type ToolchainOutcome,
  type ToolchainPinsSnapshot,
  type ToolchainUpdateCheck,
  type ToolchainUpdateItem
} from '@shared/contracts'
import type { ProjectEnvironmentService } from '../environment/projectEnvironmentService'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import { TOOLCHAIN_PINS, TOOLCHAIN_REPOS } from '../scaffold/toolchainPins'
import {
  readRokitTools,
  type ToolchainService
} from '../scaffold/toolchainService'

const CACHE_TTL_MS = 30 * 60 * 1000
const REQUEST_TIMEOUT_MS = 3000

export interface ToolchainUpdateServiceOptions {
  projectService: ProjectService
  toolchainService: ToolchainService
  environmentService: ProjectEnvironmentService
  logger: Logger
  env?: NodeJS.ProcessEnv
  fetchFn?: typeof fetch
  now?: () => Date
}

function parseSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '').split(/[+-]/)[0]
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) {
      return pa[i] > pb[i] ? 1 : -1
    }
  }
  return 0
}

export function versionFromSpec(spec: string | null | undefined): string | null {
  if (!spec) return null
  const idx = spec.lastIndexOf('@')
  if (idx <= 0 || idx === spec.length - 1) return null
  return spec.slice(idx + 1).trim().replace(/^v/i, '') || null
}

function updateRokitTomlContent(
  content: string,
  updates: Partial<Record<SetupRokitToolId, string>>
): string {
  let section = ''
  const lines = content.split(/\r?\n/)
  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n'
  const updated = lines.map((rawLine) => {
    const trimmed = rawLine.replace(/#.*$/, '').trim()
    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed)
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase()
      return rawLine
    }
    if (section !== 'tools') {
      return rawLine
    }
    const match = /^(\s*)(["']?)([A-Za-z0-9_-]+)\2(\s*=\s*)(["'])(.*?)\5(.*)$/.exec(
      rawLine
    )
    if (!match) {
      return rawLine
    }
    const key = match[3].toLowerCase() as SetupRokitToolId
    const nextSpec = updates[key]
    if (!nextSpec) {
      return rawLine
    }
    return `${match[1]}${match[2]}${match[3]}${match[2]}${match[4]}${match[5]}${nextSpec}${match[5]}${match[7]}`
  })
  return updated.join(lineEnding)
}

export class ToolchainUpdateService {
  private readonly projectService: ProjectService
  private readonly toolchainService: ToolchainService
  private readonly environmentService: ProjectEnvironmentService
  private readonly logger: Logger
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchFn: typeof fetch
  private readonly now: () => Date
  private cache: { value: ToolchainPinsSnapshot; at: number } | null = null

  constructor(options: ToolchainUpdateServiceOptions) {
    this.projectService = options.projectService
    this.toolchainService = options.toolchainService
    this.environmentService = options.environmentService
    this.logger = options.logger
    this.env = options.env ?? process.env
    this.fetchFn = options.fetchFn ?? fetch
    this.now = options.now ?? (() => new Date())
  }

  async resolveLatestPins(refresh = false): Promise<ToolchainPinsSnapshot> {
    if (this.env.PLACEWRIGHT_OFFLINE_TOOLCHAIN === '1') {
      return {
        pins: { ...TOOLCHAIN_PINS },
        online: false,
        checkedAt: this.now().toISOString()
      }
    }
    if (!refresh && this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.value
    }

    const pins: Record<SetupRokitToolId, string> = { ...TOOLCHAIN_PINS }
    let online = false

    await Promise.all(
      SETUP_ROKIT_TOOL_IDS.map(async (tool) => {
        const meta = TOOLCHAIN_REPOS[tool]
        const baselineVersion = versionFromSpec(TOOLCHAIN_PINS[tool])
        try {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
          try {
            const response = await this.fetchFn(
              `https://api.github.com/repos/${meta.repo}/releases/latest`,
              {
                headers: {
                  'User-Agent': 'Placewright',
                  Accept: 'application/vnd.github+json'
                },
                signal: controller.signal
              }
            )
            if (!response.ok) {
              return
            }
            const data = (await response.json()) as { tag_name?: unknown }
            if (typeof data.tag_name !== 'string') {
              return
            }
            online = true
            const latestVersion = data.tag_name.trim().replace(/^v/i, '')
            const parsed = parseSemver(latestVersion)
            if (!parsed || parsed[0] !== meta.major) {
              return
            }
            if (baselineVersion && compareSemver(latestVersion, baselineVersion) > 0) {
              pins[tool] = `${meta.repo}@${latestVersion}`
            }
          } finally {
            clearTimeout(timer)
          }
        } catch {
          // Offline or timed out; keep baseline pin.
        }
      })
    )

    const snapshot: ToolchainPinsSnapshot = {
      pins,
      online,
      checkedAt: this.now().toISOString()
    }
    this.cache = { value: snapshot, at: Date.now() }
    return snapshot
  }

  async checkProjectUpdates(projectId: string): Promise<ToolchainUpdateCheck> {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    const [currentPins, latestSnapshot] = await Promise.all([
      readRokitTools(project.path),
      this.resolveLatestPins(true)
    ])

    const items: ToolchainUpdateItem[] = []
    for (const tool of SETUP_ROKIT_TOOL_IDS) {
      const currentSpec = currentPins[tool]
      if (!currentSpec) continue
      const currentVersion = versionFromSpec(currentSpec)
      const latestSpec = latestSnapshot.pins[tool]
      const latestVersion = versionFromSpec(latestSpec) ?? ''
      const updateAvailable = Boolean(
        currentVersion &&
          latestVersion &&
          compareSemver(latestVersion, currentVersion) > 0
      )
      items.push({
        tool,
        currentSpec,
        currentVersion,
        latestSpec,
        latestVersion,
        updateAvailable
      })
    }

    return {
      projectId: project.id,
      checkedAt: latestSnapshot.checkedAt,
      online: latestSnapshot.online,
      hasUpdates: items.some((item) => item.updateAvailable),
      items
    }
  }

  async updateProjectTools(
    projectId: string,
    requestedTools?: SetupRokitToolId[]
  ) {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    const check = await this.checkProjectUpdates(projectId)
    const allowed = requestedTools ? new Set(requestedTools) : null
    const targets = check.items.filter(
      (item) => item.updateAvailable && (!allowed || allowed.has(item.tool))
    )

    if (targets.length === 0) {
      const environment = await this.environmentService.status(project.id, true)
      return {
        projectId: project.id,
        updatedTools: [] as SetupRokitToolId[],
        rojoPluginUpdated: false,
        rojoPluginError: null,
        toolchain: {
          attempted: false,
          toolsInstalled: true,
          buildVerified: null,
          error: null,
          guidance: []
        } as ToolchainOutcome,
        environment
      }
    }

    const updatesMap: Partial<Record<SetupRokitToolId, string>> = {}
    for (const item of targets) {
      updatesMap[item.tool] = item.latestSpec
    }

    const rokitPath = path.join(project.path, 'rokit.toml')
    const currentToml = await readFile(rokitPath, 'utf8')
    const nextToml = updateRokitTomlContent(currentToml, updatesMap)
    await writeFile(rokitPath, nextToml, 'utf8')

    const manifestPath = path.join(project.path, '.rbxsetup.json')
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as {
          toolchain?: { tools?: Record<string, string | null> }
        }
        if (parsed.toolchain?.tools) {
          for (const item of targets) {
            if (item.tool in parsed.toolchain.tools) {
              parsed.toolchain.tools[item.tool] = item.latestSpec
            }
          }
          await writeFile(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
        }
      } catch {
        // Leave .rbxsetup.json intact if custom or malformed.
      }
    }

    const toolchain = await this.toolchainService.installFromRokit(project.path)
    const updatedTools = targets.map((item) => item.tool)

    let rojoPluginUpdated = false
    let rojoPluginError: string | null = null
    if (updatedTools.includes('rojo')) {
      const pluginRes = await this.toolchainService.installRojoPlugin(project.path)
      rojoPluginUpdated = pluginRes.ok
      rojoPluginError = pluginRes.ok ? null : pluginRes.error
    }

    this.environmentService.invalidate(project.id)
    const environment = await this.environmentService.status(project.id, true)
    this.logger.info('Project toolchain updated', {
      projectId: project.id,
      updatedTools,
      rojoPluginUpdated
    })

    return {
      projectId: project.id,
      updatedTools,
      rojoPluginUpdated,
      rojoPluginError,
      toolchain,
      environment
    }
  }
}
