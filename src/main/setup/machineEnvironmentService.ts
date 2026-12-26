import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
  AgentDetection,
  MachineEnvironmentStatus,
  ProjectEnvironmentToolId,
  RojoPluginStatus,
  SetupRokitToolId,
  SetupToolCheck,
  SetupToolSource,
  StudioInstallationInfo
} from '@shared/contracts'
import { SETUP_ROKIT_TOOL_IDS } from '@shared/contracts'
import type { AgentService } from '../agents/agentService'
import { resolveGhExecutable, resolveGitExecutable } from '../git/gitRunner'
import { TOOLCHAIN_PINS } from '../scaffold/toolchainPins'
import {
  defaultToolCommandRunner,
  executableNames,
  findInDirectory,
  findOnPath,
  getEnv,
  rokitHomeBinDirectories,
  stripAnsi,
  uniqueStrings,
  summarizeOutput,
  type ToolCommandRunner
} from '../scaffold/toolchainService'
import type { SettingsService } from '../settings/settingsService'
import {
  detectRojoPlugin,
  getDefaultProjectsDir,
  getManagedToolsDir,
  isManagedToolPath
} from './managedPaths'
import { ROBLOX_CREATOR_HUB_URL } from './toolCatalog'

const VERSION_TIMEOUT_MS = 10_000
const GIT_PATH_ENV = 'PLACEWRIGHT_GIT_PATH'
const GH_PATH_ENV = 'PLACEWRIGHT_GH_PATH'
const ROJO_PATH_ENV = 'PLACEWRIGHT_ROJO_PATH'

export interface MachineEnvironmentServiceOptions {
  agentService: AgentService
  settingsService: SettingsService
  studioService: {
    getInstallationSnapshot(
      refresh?: boolean
    ): Promise<{ info: StudioInstallationInfo; error: string | null }>
  }
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  runner?: ToolCommandRunner
  now?: () => Date
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function extractToolVersion(output: string): string | null {
  const cleaned = stripAnsi(output).trim()
  if (!cleaned) return null
  const firstLine =
    cleaned
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  if (!firstLine) return null
  const match = /(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/.exec(firstLine)
  if (match?.[1]) return match[1]
  return firstLine.slice(0, 120) || null
}

function isInsideAnyDirectory(
  candidatePath: string,
  directories: string[],
  platform: NodeJS.Platform
): boolean {
  const resolved = path.resolve(candidatePath)
  const normResolved = platform === 'win32' ? resolved.toLowerCase() : resolved
  const sep = platform === 'win32' ? '\\' : path.sep
  return directories.some((dir) => {
    const normDir = platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir)
    const prefix = normDir.endsWith(sep) ? normDir : `${normDir}${sep}`
    return normResolved === normDir || normResolved.startsWith(prefix)
  })
}

function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function withPathPrefix(
  env: NodeJS.ProcessEnv,
  directories: string[],
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  delete next.ELECTRON_RUN_AS_NODE
  const key = pathKey(next)
  const delimiter = platform === 'win32' ? ';' : ':'
  const prefix = uniqueStrings(directories).join(delimiter)
  if (!prefix) {
    return next
  }
  const existing = next[key] ?? ''
  next[key] = existing ? `${prefix}${delimiter}${existing}` : prefix
  return next
}

export class MachineEnvironmentService {
  private readonly agentService: AgentService
  private readonly settingsService: SettingsService
  private readonly studioService: {
    getInstallationSnapshot(
      refresh?: boolean
    ): Promise<{ info: StudioInstallationInfo; error: string | null }>
  }
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly runner: ToolCommandRunner
  private readonly now: () => Date

  constructor(options: MachineEnvironmentServiceOptions) {
    this.agentService = options.agentService
    this.settingsService = options.settingsService
    this.studioService = options.studioService
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.runner = options.runner ?? defaultToolCommandRunner
    this.now = options.now ?? (() => new Date())
  }

  async scan(refresh = false): Promise<MachineEnvironmentStatus> {
    const managedToolsDir = getManagedToolsDir(this.env, this.platform)
    const defaultProjectsDir =
      this.settingsService.getDefaultProjectsDir() ||
      getDefaultProjectsDir(this.env)
    const settings = this.settingsService.getSettings()
    const wingetAvailable = Boolean(findOnPath(this.env, 'winget', this.platform))

    const [
      gitCheck,
      ghCheck,
      rokitCheck,
      rokitToolChecks,
      studioResult,
      agents
    ] = await Promise.all([
      this.checkGit(),
      this.checkGh(),
      this.checkRokit(),
      Promise.all(SETUP_ROKIT_TOOL_IDS.map((tool) => this.checkRokitTool(tool))),
      this.studioService
        .getInstallationSnapshot(refresh)
        .catch((error: unknown) => ({
          info: {
            installed: false,
            versionDir: null,
            studioExecutable: null,
            mcpExecutable: null,
            batchPath: null,
            override: false
          } as StudioInstallationInfo,
          error: error instanceof Error ? error.message : String(error)
        })),
      this.agentService.detectAll(settings.agentOverridePaths, settings.activeAgentId)
    ])

    const rojoPlugin = detectRojoPlugin(this.env, this.platform)
    const studioCheck = this.buildStudioCheck(studioResult)
    const rojoPluginCheck = this.buildRojoPluginCheck(rojoPlugin)
    const agentCheck = this.buildAgentCheck(agents, settings.activeAgentId)

    const tools: SetupToolCheck[] = [
      gitCheck,
      ghCheck,
      rokitCheck,
      ...rokitToolChecks,
      studioCheck,
      rojoPluginCheck,
      agentCheck
    ]
    const byId = new Map(tools.map((tool) => [tool.id, tool]))

    const coreReady =
      byId.get('git')?.status === 'ready' &&
      byId.get('rokit')?.status === 'ready' &&
      byId.get('rojo')?.status === 'ready' &&
      byId.get('wally')?.status === 'ready' &&
      byId.get('lune')?.status === 'ready'
    const studioReady =
      studioCheck.status === 'ready' && rojoPluginCheck.status === 'ready'
    const agentReady = agents.some((candidate) => candidate.status === 'ready')
    const ready = coreReady && studioReady && agentReady

    const requiredMissing: ProjectEnvironmentToolId[] = tools
      .filter((tool) => tool.required && tool.status !== 'ready')
      .map((tool) => tool.id)

    const missingNames = requiredMissing.map(
      (id) => byId.get(id)?.name ?? id
    )
    const summary = ready
      ? 'Machine environment is ready.'
      : `Setup recommended: ${missingNames.join(', ')}`

    return {
      checkedAt: this.now().toISOString(),
      platform: this.platform,
      managedToolsDir,
      defaultProjectsDir,
      ready,
      coreReady,
      studioReady,
      agentReady,
      summary,
      requiredMissing,
      tools,
      studio: studioResult.info,
      rojoPlugin,
      agents,
      activeAgentId: settings.activeAgentId,
      wingetAvailable
    }
  }

  private async runVersion(
    executablePath: string,
    extraDirs: string[] = []
  ) {
    const dirs = uniqueStrings([
      path.dirname(executablePath),
      ...rokitHomeBinDirectories(this.env),
      ...extraDirs
    ])
    try {
      return await this.runner(executablePath, ['--version'], {
        env: withPathPrefix(this.env, dirs, this.platform),
        timeoutMs: VERSION_TIMEOUT_MS
      })
    } catch (error) {
      return {
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private async checkGit(): Promise<SetupToolCheck> {
    const base = {
      id: 'git' as const,
      name: 'Git',
      category: 'core' as const,
      required: true,
      installableInApp: true,
      pinned: null,
      installUrl: 'https://git-scm.com/download/win'
    }
    const overrideRaw = getEnv(this.env, GIT_PATH_ENV)?.trim()
    const resolved = resolveGitExecutable(this.env, this.platform)
    if (overrideRaw && (!resolved || !isFile(resolved))) {
      return {
        ...base,
        status: 'broken',
        source: 'override',
        version: null,
        path: path.resolve(overrideRaw),
        message: `${GIT_PATH_ENV} points to a file that does not exist: ${path.resolve(overrideRaw)}`,
        guidance: ['Fix PLACEWRIGHT_GIT_PATH or install portable MinGit in Placewright.']
      }
    }
    if (!resolved || !isFile(resolved)) {
      return {
        ...base,
        status: 'missing',
        source: 'none',
        version: null,
        path: null,
        message:
          'Git was not found. Install portable MinGit in Placewright (no admin prompt required) or install Git via winget.',
        guidance: [
          'Use Express Setup to install portable MinGit inside Placewright.',
          'Or choose winget in Custom mode to install Git system-wide.'
        ]
      }
    }
    const source: SetupToolSource = overrideRaw
      ? 'override'
      : isManagedToolPath(resolved, this.env, this.platform)
        ? 'managed'
        : 'system'
    const result = await this.runVersion(resolved)
    if (!result.ok) {
      return {
        ...base,
        status: 'broken',
        source,
        version: null,
        path: resolved,
        message: `Git was found at ${resolved} but could not run: ${summarizeOutput(result)}`,
        guidance: ['Reinstall portable MinGit or check your system Git installation.']
      }
    }
    const match = /git version\s+(\S+)/i.exec(`${result.stdout}\n${result.stderr}`)
    return {
      ...base,
      status: 'ready',
      source,
      version: match?.[1] ?? extractToolVersion(`${result.stdout}\n${result.stderr}`),
      path: resolved,
      message: null,
      guidance: []
    }
  }

  private async checkGh(): Promise<SetupToolCheck> {
    const base = {
      id: 'gh' as const,
      name: 'GitHub CLI',
      category: 'core' as const,
      required: false,
      installableInApp: true,
      pinned: null,
      installUrl: 'https://cli.github.com/'
    }
    const overrideRaw = getEnv(this.env, GH_PATH_ENV)?.trim()
    const resolved = resolveGhExecutable(this.env, this.platform)
    if (overrideRaw && (!resolved || !isFile(resolved))) {
      return {
        ...base,
        status: 'broken',
        source: 'override',
        version: null,
        path: path.resolve(overrideRaw),
        message: `${GH_PATH_ENV} points to a file that does not exist: ${path.resolve(overrideRaw)}`,
        guidance: ['Fix PLACEWRIGHT_GH_PATH or install GitHub CLI inside Placewright.']
      }
    }
    if (!resolved || !isFile(resolved)) {
      return {
        ...base,
        status: 'missing',
        source: 'none',
        version: null,
        path: null,
        message: 'GitHub CLI (optional) is needed only for GitHub publishing and pull requests.',
        guidance: ['Install GitHub CLI here or skip if you only work locally.']
      }
    }
    const source: SetupToolSource = overrideRaw
      ? 'override'
      : isManagedToolPath(resolved, this.env, this.platform)
        ? 'managed'
        : 'system'
    const result = await this.runVersion(resolved)
    if (!result.ok) {
      return {
        ...base,
        status: 'broken',
        source,
        version: null,
        path: resolved,
        message: `GitHub CLI was found at ${resolved} but could not run: ${summarizeOutput(result)}`,
        guidance: ['Reinstall GitHub CLI or check your installation.']
      }
    }
    const match = /gh version\s+(\S+)/i.exec(`${result.stdout}\n${result.stderr}`)
    return {
      ...base,
      status: 'ready',
      source,
      version: match?.[1] ?? extractToolVersion(`${result.stdout}\n${result.stderr}`),
      path: resolved,
      message: null,
      guidance: []
    }
  }

  private findRokitPath(): { path: string | null; source: SetupToolSource } {
    const names = executableNames('rokit', this.platform)
    const homeBins = uniqueStrings(rokitHomeBinDirectories(this.env))
    for (const dir of homeBins) {
      const found = findInDirectory(dir, names)
      if (found) {
        return { path: found, source: 'rokit' }
      }
    }
    const onPath = findOnPath(this.env, 'rokit', this.platform)
    if (onPath) {
      return {
        path: onPath,
        source: isInsideAnyDirectory(onPath, homeBins, this.platform)
          ? 'rokit'
          : 'system'
      }
    }
    return { path: null, source: 'none' }
  }

  private async checkRokit(): Promise<SetupToolCheck> {
    const base = {
      id: 'rokit' as const,
      name: 'Rokit',
      category: 'toolchain' as const,
      required: true,
      installableInApp: true,
      pinned: null,
      installUrl: 'https://github.com/rojo-rbx/rokit'
    }
    const { path: rokitPath, source } = this.findRokitPath()
    if (!rokitPath) {
      return {
        ...base,
        status: 'missing',
        source: 'none',
        version: null,
        path: null,
        message:
          'Rokit was not found. Install Rokit inside Placewright to manage Rojo, Wally, Selene, StyLua, and Lune.',
        guidance: [
          'Click Install Rokit to download the official Windows binary and run self-install.'
        ]
      }
    }
    const result = await this.runVersion(rokitPath)
    if (!result.ok) {
      return {
        ...base,
        status: 'broken',
        source,
        version: null,
        path: rokitPath,
        message: `Rokit was found at ${rokitPath} but could not run: ${summarizeOutput(result)}`,
        guidance: ['Reinstall Rokit to repair the launcher.']
      }
    }
    return {
      ...base,
      status: 'ready',
      source,
      version: extractToolVersion(`${result.stdout}\n${result.stderr}`),
      path: rokitPath,
      message: null,
      guidance: []
    }
  }

  private async checkRokitTool(tool: SetupRokitToolId): Promise<SetupToolCheck> {
    const displayNames: Record<SetupRokitToolId, string> = {
      rojo: 'Rojo',
      wally: 'Wally',
      selene: 'Selene',
      stylua: 'StyLua',
      lune: 'Lune'
    }
    const installUrls: Record<SetupRokitToolId, string> = {
      rojo: 'https://github.com/rojo-rbx/rojo',
      wally: 'https://github.com/UpliftGames/wally',
      selene: 'https://github.com/Kampfkarren/selene',
      stylua: 'https://github.com/JohnnyMorganz/StyLua',
      lune: 'https://github.com/lune-org/lune'
    }
    const required = tool === 'rojo' || tool === 'wally' || tool === 'lune'
    const base = {
      id: tool,
      name: displayNames[tool],
      category: 'toolchain' as const,
      required,
      installableInApp: true,
      pinned: TOOLCHAIN_PINS[tool],
      installUrl: installUrls[tool]
    }

    const homeBins = uniqueStrings(rokitHomeBinDirectories(this.env))
    const names = executableNames(tool, this.platform)
    let toolPath: string | null = null
    let source: SetupToolSource = 'none'

    if (tool === 'rojo') {
      const overrideRaw = getEnv(this.env, ROJO_PATH_ENV)?.trim()
      if (overrideRaw) {
        const resolved = path.resolve(overrideRaw)
        if (!isFile(resolved)) {
          return {
            ...base,
            status: 'broken',
            source: 'override',
            version: null,
            path: resolved,
            message: `${ROJO_PATH_ENV} points to a file that does not exist: ${resolved}`,
            guidance: ['Fix PLACEWRIGHT_ROJO_PATH or install Rojo with Rokit.']
          }
        }
        toolPath = resolved
        source = 'override'
      }
    }

    if (!toolPath) {
      for (const dir of homeBins) {
        const found = findInDirectory(dir, names)
        if (found) {
          toolPath = found
          source = 'rokit'
          break
        }
      }
    }
    if (!toolPath) {
      const onPath = findOnPath(this.env, tool, this.platform)
      if (onPath) {
        toolPath = onPath
        source = isInsideAnyDirectory(onPath, homeBins, this.platform)
          ? 'rokit'
          : 'system'
      }
    }

    if (!toolPath) {
      return {
        ...base,
        status: 'missing',
        source: 'none',
        version: null,
        path: null,
        message: `${displayNames[tool]} is not installed yet. Install it via Rokit (${TOOLCHAIN_PINS[tool]}).`,
        guidance: [
          `Approve trust and install ${TOOLCHAIN_PINS[tool]} with Rokit.`
        ]
      }
    }

    const result = await this.runVersion(toolPath)
    if (!result.ok) {
      return {
        ...base,
        status: 'broken',
        source,
        version: null,
        path: toolPath,
        message: `${displayNames[tool]} was found at ${toolPath} but could not run: ${summarizeOutput(result)}`,
        guidance: [`Reinstall ${displayNames[tool]} using Rokit.`]
      }
    }

    return {
      ...base,
      status: 'ready',
      source,
      version: extractToolVersion(`${result.stdout}\n${result.stderr}`),
      path: toolPath,
      message: null,
      guidance: []
    }
  }

  private buildStudioCheck(result: {
    info: StudioInstallationInfo
    error: string | null
  }): SetupToolCheck {
    const base = {
      id: 'studio' as const,
      name: 'Roblox Studio',
      category: 'studio' as const,
      required: true,
      installableInApp: true,
      pinned: null,
      installUrl: ROBLOX_CREATOR_HUB_URL
    }
    if (result.error) {
      return {
        ...base,
        status: 'broken',
        source: result.info.override ? 'override' : 'system',
        version: null,
        path: result.info.mcpExecutable ?? result.info.studioExecutable,
        message: result.error,
        guidance: [
          'Update Roblox Studio or check PLACEWRIGHT_STUDIO_MCP_PATH.'
        ]
      }
    }
    if (!result.info.installed) {
      return {
        ...base,
        status: 'missing',
        source: 'none',
        version: null,
        path: null,
        message:
          'Roblox Studio was not found. Install it directly inside Placewright via winget (Roblox.RobloxStudio) or download the official installer.',
        guidance: [
          'Click Install Roblox Studio (winget) for one-click in-app installation.',
          'Or use Download & Run Installer / open Roblox Creator Hub as a fallback.'
        ]
      }
    }
    if (!result.info.mcpExecutable) {
      return {
        ...base,
        status: 'broken',
        source: 'system',
        version: null,
        path: result.info.studioExecutable,
        message:
          'StudioMCP.exe was not found in the Roblox Studio installation. Update Roblox Studio to enable playtest and screenshot integration.',
        guidance: ['Launch Roblox Studio so it updates to the latest version.']
      }
    }
    return {
      ...base,
      status: 'ready',
      source: result.info.override ? 'override' : 'system',
      version: null,
      path: result.info.studioExecutable ?? result.info.mcpExecutable,
      message: null,
      guidance: []
    }
  }

  private buildRojoPluginCheck(plugin: RojoPluginStatus): SetupToolCheck {
    const base = {
      id: 'rojo-plugin' as const,
      name: 'Rojo Studio plugin',
      category: 'studio' as const,
      required: true,
      installableInApp: true,
      pinned: null,
      installUrl: null
    }
    if (plugin.installed) {
      return {
        ...base,
        status: 'ready',
        source: plugin.source === 'creator-store' ? 'plugin-cloud' : 'plugin-local',
        version: plugin.version,
        path: plugin.path,
        message: plugin.message,
        guidance: plugin.hasDuplicateCloudPlugin
          ? [
              'Disable the duplicate Creator Store Rojo copy in Roblox Studio → Plugins → Manage Plugins.'
            ]
          : []
      }
    }
    return {
      ...base,
      status: 'missing',
      source: 'none',
      version: null,
      path: plugin.pluginsDir,
      message:
        plugin.message ??
        'Rojo Studio plugin is required and was not found. Click Install Rojo Plugin to run "rojo plugin install".',
      guidance: [
        'Click Install Rojo Plugin to install the matching local plugin via "rojo plugin install".',
        'Restart Roblox Studio if it is currently open.'
      ]
    }
  }

  private buildAgentCheck(
    agents: AgentDetection[],
    activeAgentId: string
  ): SetupToolCheck {
    const active = agents.find((candidate) => candidate.id === activeAgentId)
    const readyAgent =
      (active?.status === 'ready' ? active : null) ??
      agents.find((candidate) => candidate.status === 'ready') ??
      null
    const base = {
      id: 'agent' as const,
      name: 'AI agent (ACP)',
      category: 'agent' as const,
      required: true,
      installableInApp: false,
      pinned: null,
      installUrl: null
    }
    if (readyAgent) {
      return {
        ...base,
        status: 'ready',
        source: readyAgent.source === 'override' ? 'override' : 'system',
        version: readyAgent.version,
        path: readyAgent.commandPath,
        message:
          active && active.status !== 'ready'
            ? `${active.name} is not ready, but ${readyAgent.name} is ready. You can switch to ${readyAgent.name} here.`
            : null,
        guidance: []
      }
    }
    return {
      ...base,
      status: active?.status === 'invalid' || active?.status === 'error' ? 'broken' : 'missing',
      source: 'none',
      version: null,
      path: active?.commandPath ?? null,
      message:
        active?.message ??
        'No installed AI agent was detected. Install any ACP-compatible coding agent (DeepSeek Harness, omp, Claude Code ACP, Codex ACP, Gemini CLI, OpenCode, Goose, Kiro CLI, Copilot CLI, Qwen, Auggie) or add a custom launcher.',
      guidance: [
        'Placewright automatically detects ACP-compatible agents installed on your PC.',
        'After installing, click Re-check or add a custom ACP agent in Agent & Settings.'
      ]
    }
  }
}
