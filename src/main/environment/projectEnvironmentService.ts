import { existsSync, statSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentDetection,
  Project,
  ProjectEnvironmentSetupResult,
  ProjectEnvironmentStatus,
  ProjectEnvironmentTool,
  ProjectEnvironmentToolCategory,
  ProjectEnvironmentToolId,
  ProjectFeatureGate,
  ProjectFeatureId,
  RbxSetupManifest,
  StudioInstallationInfo,
  ToolchainOutcome
} from '@shared/contracts'
import { PROJECT_ENVIRONMENT_TOOL_IDS } from '@shared/contracts'
import type { ProjectService } from '../projects/projectService'
import {
  defaultToolCommandRunner,
  executableNames,
  findInDirectory,
  findOnPath,
  getEnv,
  parseRokitTools,
  rokitHomeBinDirectories,
  stripAnsi,
  summarizeOutput,
  uniqueStrings,
  type ToolCommandRunner,
  type ToolchainToolName
} from '../scaffold/toolchainService'
import { parseManifest, RBXSETUP_MANIFEST_FILE } from '../scaffold/manifest'
import { resolveGhExecutable, resolveGitExecutable } from '../git/gitRunner'
import { detectRojoPlugin } from '../setup/managedPaths'

const DEFAULT_CACHE_TTL_MS = 10_000
const VERSION_TIMEOUT_MS = 10_000
const ROJO_PATH_ENV = 'PLACEWRIGHT_ROJO_PATH'
const GIT_PATH_ENV = 'PLACEWRIGHT_GIT_PATH'
const GH_PATH_ENV = 'PLACEWRIGHT_GH_PATH'

interface ToolDefinition {
  id: ProjectEnvironmentToolId
  name: string
  category: ProjectEnvironmentToolCategory
  installUrl: string | null
}

const TOOL_DEFINITIONS: Record<ProjectEnvironmentToolId, ToolDefinition> = {
  rokit: {
    id: 'rokit',
    name: 'Rokit',
    category: 'toolchain',
    installUrl: 'https://github.com/rojo-rbx/rokit'
  },
  rojo: {
    id: 'rojo',
    name: 'Rojo',
    category: 'roblox',
    installUrl: 'https://github.com/rojo-rbx/rojo'
  },
  'rojo-plugin': {
    id: 'rojo-plugin',
    name: 'Rojo Studio plugin',
    category: 'roblox',
    installUrl: null
  },
  wally: {
    id: 'wally',
    name: 'Wally',
    category: 'roblox',
    installUrl: 'https://github.com/UpliftGames/wally'
  },
  selene: {
    id: 'selene',
    name: 'Selene',
    category: 'roblox',
    installUrl: 'https://github.com/Kampfkarren/selene'
  },
  stylua: {
    id: 'stylua',
    name: 'StyLua',
    category: 'roblox',
    installUrl: 'https://github.com/JohnnyMorganz/StyLua'
  },
  lune: {
    id: 'lune',
    name: 'Lune',
    category: 'roblox',
    installUrl: 'https://github.com/lune-org/lune'
  },
  git: {
    id: 'git',
    name: 'Git',
    category: 'workspace',
    installUrl: 'https://git-scm.com/download/win'
  },
  gh: {
    id: 'gh',
    name: 'GitHub CLI',
    category: 'workspace',
    installUrl: 'https://cli.github.com/'
  },
  agent: {
    id: 'agent',
    name: 'AI agent',
    category: 'workspace',
    installUrl: null
  },
  studio: {
    id: 'studio',
    name: 'Roblox Studio',
    category: 'workspace',
    installUrl: 'https://create.roblox.com/'
  }
}

interface ProjectFacts {
  hasRokitToml: boolean
  rokitPins: Partial<Record<ToolchainToolName, string>>
  manifest: RbxSetupManifest | null
  hasRojoProjectFile: boolean
  hasWallyToml: boolean
  hasSeleneConfig: boolean
  hasStyluaConfig: boolean
}

interface ToolEvaluation {
  status: ProjectEnvironmentTool['status']
  version: string | null
  path: string | null
  message: string | null
  guidance: string[]
}

export interface ProjectEnvironmentServiceOptions {
  projectService: ProjectService
  toolchain: {
    installFromRokit(projectPath: string): Promise<ToolchainOutcome>
  }
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  runner?: ToolCommandRunner
  getAgentDetection?: () => Promise<AgentDetection | null>
  getStudioSnapshot?: (
    refresh?: boolean
  ) => Promise<{ info: StudioInstallationInfo; error: string | null }>
  now?: () => Date
  cacheTtlMs?: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === code
  )
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function pathKey(env: NodeJS.ProcessEnv): string {
  return (
    Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  )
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

function parsePinnedVersion(spec: string | null): string | null {
  if (!spec) return null
  const index = spec.lastIndexOf('@')
  if (index <= 0 || index === spec.length - 1) return null
  return spec.slice(index + 1).trim() || null
}

function versionsEqual(installed: string, pinned: string): boolean {
  const normalize = (value: string): string =>
    value.trim().replace(/^v/i, '').split(/[+\s]/)[0].toLowerCase()
  return normalize(installed) === normalize(pinned)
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
  const fallback = firstLine.slice(0, 120)
  return fallback || null
}

function missingMessage(id: ProjectEnvironmentToolId): string {
  switch (id) {
    case 'rokit':
      return 'Rokit was not found. Install Rokit, then run project setup to install the pinned toolchain.'
    case 'rojo':
      return 'Rojo was not found for this project. Run project setup to install the pinned toolchain, or install Rojo on PATH.'
    case 'rojo-plugin':
      return 'Rojo Studio plugin is required and was not found in your Roblox Plugins folder. Click Install to run "rojo plugin install".'
    case 'wally':
      return 'Wally was not found for this project. Run project setup to install the pinned toolchain, or install Wally on PATH.'
    case 'selene':
      return 'Selene was not found for this project. Run project setup or add Kampfkarren/selene to rokit.toml.'
    case 'stylua':
      return 'StyLua was not found for this project. Run project setup or add JohnnyMorganz/StyLua to rokit.toml.'
    case 'lune':
      return 'Lune was not found for this project. Run project setup or add lune-org/lune to rokit.toml.'
    case 'git':
      return 'Git was not found. Install Git for Windows and restart Placewright.'
    case 'gh':
      return 'GitHub CLI (gh) was not found. Install GitHub CLI and run "gh auth login".'
    case 'agent':
      return 'No AI agent is ready. Install DeepSeek Harness or omp, or configure a launcher in Agent & Settings.'
    case 'studio':
      return 'Roblox Studio was not found. Install Roblox Studio (with its built-in Studio MCP) to use the Studio cockpit.'
  }
}

function missingGuidance(id: ProjectEnvironmentToolId): string[] {
  switch (id) {
    case 'rokit':
      return [
        'Install Rokit from https://github.com/rojo-rbx/rokit and restart Placewright.',
        'Then run project setup to install the tools pinned in rokit.toml.'
      ]
    case 'rojo':
      return [
        'Run project setup to install the pinned toolchain with Rokit.',
        'Or install Rojo from https://github.com/rojo-rbx/rojo and make sure rojo is on PATH.'
      ]
    case 'rojo-plugin':
      return [
        'Click Install to run "rojo plugin install" into your local Roblox Plugins folder (matches your Rojo CLI version).',
        'Restart Roblox Studio if it is currently open.'
      ]
    case 'wally':
      return [
        'Run project setup to install the pinned toolchain with Rokit.',
        'Or install Wally from https://github.com/UpliftGames/wally and make sure wally is on PATH.'
      ]
    case 'selene':
      return [
        'Run project setup, or add Kampfkarren/selene to rokit.toml and run "rokit install".'
      ]
    case 'stylua':
      return [
        'Run project setup, or add JohnnyMorganz/StyLua to rokit.toml and run "rokit install".'
      ]
    case 'lune':
      return [
        'Run project setup, or add lune-org/lune to rokit.toml and run "rokit install".'
      ]
    case 'git':
      return [
        'Install Git for Windows from https://git-scm.com/download/win and restart Placewright.'
      ]
    case 'gh':
      return [
        'Install GitHub CLI from https://cli.github.com/, restart Placewright, and run "gh auth login" in a terminal.'
      ]
    case 'agent':
      return [
        'Open Agent & Settings to install or configure DeepSeek Harness or omp.'
      ]
    case 'studio':
      return [
        'Install Roblox Studio from https://create.roblox.com/, open it once, then refresh the cockpit.'
      ]
  }
}

const FEATURE_DEFINITIONS: Array<{
  id: ProjectFeatureId
  label: string
  tools: ProjectEnvironmentToolId[]
}> = [
  { id: 'packages', label: 'Wally packages', tools: ['wally'] },
  { id: 'code.format', label: 'Code formatting (StyLua)', tools: ['stylua'] },
  { id: 'code.lint', label: 'Luau linting (Selene)', tools: ['selene'] },
  { id: 'git', label: 'Git source control', tools: ['git'] },
  { id: 'github', label: 'GitHub publishing & pull requests', tools: ['git', 'gh'] },
  { id: 'chat', label: 'AI chat', tools: ['agent'] },
  { id: 'studio.rojo', label: 'Rojo server & sync', tools: ['rojo', 'rojo-plugin'] },
  { id: 'studio.playtest', label: 'Studio cockpit & playtest', tools: ['studio'] }
]

export class ProjectEnvironmentService {
  private readonly projectService: ProjectService
  private readonly toolchain: {
    installFromRokit(projectPath: string): Promise<ToolchainOutcome>
  }
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly runner: ToolCommandRunner
  private readonly getAgentDetection?: () => Promise<AgentDetection | null>
  private readonly getStudioSnapshot?: (
    refresh?: boolean
  ) => Promise<{ info: StudioInstallationInfo; error: string | null }>
  private readonly now: () => Date
  private readonly cacheTtlMs: number
  private readonly cache = new Map<
    string,
    { status: ProjectEnvironmentStatus; at: number }
  >()
  private readonly pending = new Map<
    string,
    Promise<ProjectEnvironmentStatus>
  >()

  constructor(options: ProjectEnvironmentServiceOptions) {
    this.projectService = options.projectService
    this.toolchain = options.toolchain
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.runner = options.runner ?? defaultToolCommandRunner
    this.getAgentDetection = options.getAgentDetection
    this.getStudioSnapshot = options.getStudioSnapshot
    this.now = options.now ?? (() => new Date())
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  }

  invalidate(projectId?: string): void {
    if (projectId) {
      this.cache.delete(projectId)
      return
    }
    this.cache.clear()
  }

  async status(
    projectId: string,
    refresh = false
  ): Promise<ProjectEnvironmentStatus> {
    const project = this.requireProject(projectId)
    if (!refresh) {
      const cached = this.cache.get(project.id)
      if (cached && Date.now() - cached.at < this.cacheTtlMs) {
        return cached.status
      }
      const inFlight = this.pending.get(project.id)
      if (inFlight) {
        return inFlight
      }
    } else if (this.pending.has(project.id)) {
      await this.pending.get(project.id)?.catch(() => undefined)
    }

    const promise = this.computeStatus(project, refresh)
      .then((status) => {
        this.cache.set(project.id, { status, at: Date.now() })
        return status
      })
      .finally(() => {
        if (this.pending.get(project.id) === promise) {
          this.pending.delete(project.id)
        }
      })
    this.pending.set(project.id, promise)
    return promise
  }

  async setup(projectId: string): Promise<ProjectEnvironmentSetupResult> {
    const project = this.requireProject(projectId)
    let outcome: ToolchainOutcome
    try {
      outcome = await this.toolchain.installFromRokit(project.path)
    } finally {
      this.invalidate(project.id)
    }
    const status = await this.status(project.id, true)
    return { outcome, status }
  }

  private requireProject(projectId: string): Project {
    if (typeof projectId !== 'string' || projectId.trim() === '') {
      throw new Error('Project id is required.')
    }
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  private async readProjectFacts(projectPath: string): Promise<ProjectFacts> {
    let entries: string[] = []
    try {
      entries = await readdir(projectPath)
    } catch {
      entries = []
    }
    const byLower = new Map(entries.map((entry) => [entry.toLowerCase(), entry]))
    const hasFile = (name: string): boolean => byLower.has(name.toLowerCase())
    const readProjectFile = async (name: string): Promise<string | null> => {
      const actual = byLower.get(name.toLowerCase())
      if (!actual) return null
      try {
        return await readFile(path.join(projectPath, actual), 'utf8')
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return null
        return null
      }
    }

    const hasRokitToml = hasFile('rokit.toml')
    const rokitContent = hasRokitToml ? await readProjectFile('rokit.toml') : null
    const rokitPins = rokitContent ? parseRokitTools(rokitContent) : {}

    let manifest: RbxSetupManifest | null = null
    const manifestContent = hasFile(RBXSETUP_MANIFEST_FILE)
      ? await readProjectFile(RBXSETUP_MANIFEST_FILE)
      : null
    if (manifestContent) {
      try {
        manifest = parseManifest(JSON.parse(manifestContent))
      } catch {
        manifest = null
      }
    }

    const rojoProjectFiles = entries.filter(
      (entry) =>
        entry.toLowerCase().endsWith('.project.json') &&
        isFile(path.join(projectPath, entry))
    )

    return {
      hasRokitToml,
      rokitPins,
      manifest,
      hasRojoProjectFile: rojoProjectFiles.length > 0,
      hasWallyToml: hasFile('wally.toml'),
      hasSeleneConfig: hasFile('selene.toml'),
      hasStyluaConfig: hasFile('stylua.toml') || hasFile('.stylua.toml')
    }
  }

  private async computeStatus(
    project: Project,
    refresh: boolean
  ): Promise<ProjectEnvironmentStatus> {
    const facts = await this.readProjectFacts(project.path)
    const projectIsRoblox = Boolean(
      facts.hasRokitToml ||
        facts.manifest ||
        facts.hasRojoProjectFile ||
        facts.hasWallyToml ||
        Object.keys(facts.rokitPins).length > 0
    )

    const pinFor = (tool: ToolchainToolName): string | null =>
      facts.rokitPins[tool] ??
      (facts.manifest?.toolchain.tools[tool] as string | null | undefined) ??
      null

    const requiredFor = (id: ProjectEnvironmentToolId): boolean => {
      switch (id) {
        case 'rokit':
          return Boolean(
            facts.hasRokitToml ||
              facts.manifest ||
              Object.keys(facts.rokitPins).length > 0
          )
        case 'rojo':
          return Boolean(
            facts.hasRojoProjectFile ||
              facts.rokitPins.rojo ||
              facts.manifest?.toolchain.tools.rojo
          )
        case 'rojo-plugin':
          return projectIsRoblox
        case 'wally':
          return Boolean(
            facts.hasWallyToml ||
              facts.rokitPins.wally ||
              facts.manifest?.toolchain.tools.wally
          )
        case 'selene':
          return Boolean(
            facts.hasSeleneConfig ||
              facts.rokitPins.selene ||
              facts.manifest?.toolchain.tools.selene
          )
        case 'stylua':
          return Boolean(
            facts.hasStyluaConfig ||
              facts.rokitPins.stylua ||
              facts.manifest?.toolchain.tools.stylua
          )
        case 'lune':
          return Boolean(
            projectIsRoblox ||
              facts.rokitPins.lune ||
              facts.manifest?.toolchain.tools.lune
          )
        case 'git':
          return true
        case 'gh':
          return false
        case 'agent':
          return false
        case 'studio':
          return projectIsRoblox
      }
    }

    const evaluations = new Map<ProjectEnvironmentToolId, ToolEvaluation>()
    const cliTools: ToolchainToolName[] = [
      'rojo',
      'wally',
      'selene',
      'stylua',
      'lune'
    ]
    const [rokitEval, gitEval, ghEval, agentEval, studioEval, ...restEvals] =
      await Promise.all([
        this.evaluateRokit(project.path),
        this.evaluateGit(project.path),
        this.evaluateGh(project.path),
        this.evaluateAgent(),
        this.evaluateStudio(refresh, projectIsRoblox),
        ...cliTools.map((tool) =>
          this.evaluateProjectCliTool(
            tool,
            project.path,
            pinFor(tool)
          )
        )
      ])
    evaluations.set('rokit', rokitEval)
    evaluations.set('git', gitEval)
    evaluations.set('gh', ghEval)
    evaluations.set('agent', agentEval)
    evaluations.set('studio', studioEval)
    cliTools.forEach((tool, index) => {
      evaluations.set(tool, restEvals[index])
    })
    const rojoEval = evaluations.get('rojo')
    const semverMatch = (value: string | null | undefined): string | null =>
      value ? (/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(value)?.[1] ?? null) : null
    const targetRojoVersion =
      semverMatch(rojoEval?.version) ?? semverMatch(pinFor('rojo'))
    evaluations.set('rojo-plugin', this.evaluateRojoPlugin(targetRojoVersion))

    const tools: ProjectEnvironmentTool[] = PROJECT_ENVIRONMENT_TOOL_IDS.map(
      (id) => {
        const definition = TOOL_DEFINITIONS[id]
        const evaluation = evaluations.get(id)!
        return {
          ...definition,
          required: requiredFor(id),
          status: evaluation.status,
          version: evaluation.version,
          path: evaluation.path,
          pinned:
            id === 'rojo-plugin'
              ? targetRojoVersion
              : id === 'rojo' ||
                  id === 'wally' ||
                  id === 'selene' ||
                  id === 'stylua' ||
                  id === 'lune'
                ? pinFor(id)
                : null,
          message: evaluation.message,
          guidance: evaluation.guidance
        }
      }
    )
    const toolById = new Map(tools.map((tool) => [tool.id, tool]))
    const requiredMissing = tools
      .filter((tool) => tool.required && tool.status !== 'ready')
      .map((tool) => tool.id)
    const ready = requiredMissing.length === 0

    const features: ProjectFeatureGate[] = FEATURE_DEFINITIONS.map((feature) => {
      const missingTools = feature.tools.filter(
        (id) => toolById.get(id)?.status !== 'ready'
      )
      const enabled = missingTools.length === 0
      const missing = missingTools
        .map((id) => toolById.get(id))
        .filter((tool): tool is ProjectEnvironmentTool => Boolean(tool))
      return {
        id: feature.id,
        label: feature.label,
        enabled,
        missingTools,
        message: enabled
          ? null
          : missing
              .map((tool) => tool.message ?? `${tool.name} is not available.`)
              .filter(Boolean)
              .join(' ') || 'Required tools are missing.',
        guidance: uniqueStrings(
          missing.flatMap((tool) => tool.guidance)
        )
      }
    })

    const rokit = toolById.get('rokit')!
    let setup: ProjectEnvironmentStatus['setup']
    if (!facts.hasRokitToml) {
      setup = {
        available: false,
        reason:
          'This project has no rokit.toml, so there is no pinned toolchain to install. Scaffold a new project or add rokit.toml first.'
      }
    } else if (rokit.status !== 'ready') {
      setup = {
        available: false,
        reason: rokit.message ?? 'Rokit is not available.'
      }
    } else {
      setup = { available: true, reason: null }
    }

    const missingNames = requiredMissing.map(
      (id) => toolById.get(id)?.name ?? id
    )
    return {
      projectId: project.id,
      projectPath: project.path,
      checkedAt: this.now().toISOString(),
      ready,
      summary: ready
        ? 'Project environment is ready.'
        : `Setup needed: ${missingNames.join(', ')}`,
      requiredMissing,
      tools,
      features,
      setup
    }
  }

  private toolDirs(projectPath: string): string[] {
    return uniqueStrings([
      path.join(projectPath, '.rokit', 'bin'),
      ...rokitHomeBinDirectories(this.env)
    ])
  }

  private findRokitPath(): string | null {
    const names = executableNames('rokit', this.platform)
    const direct = uniqueStrings(rokitHomeBinDirectories(this.env))
    for (const directory of direct) {
      const found = findInDirectory(directory, names)
      if (found) return found
    }
    return findOnPath(this.env, 'rokit', this.platform)
  }

  private findProjectToolPath(
    tool: ToolchainToolName,
    projectPath: string
  ): string | null {
    const names = executableNames(tool, this.platform)
    const directories = [...this.toolDirs(projectPath)]
    const rokitPath = this.findRokitPath()
    if (rokitPath) {
      directories.push(path.dirname(rokitPath))
    }
    for (const directory of uniqueStrings(directories)) {
      const found = findInDirectory(directory, names)
      if (found) return found
    }
    return findOnPath(this.env, tool, this.platform)
  }

  private envForCommand(
    toolPath: string,
    projectPath: string
  ): NodeJS.ProcessEnv {
    const dirs = [
      path.dirname(toolPath),
      ...this.toolDirs(projectPath)
    ]
    const rokitPath = this.findRokitPath()
    if (rokitPath) dirs.push(path.dirname(rokitPath))
    return withPathPrefix(this.env, dirs, this.platform)
  }

  private async evaluateRokit(projectPath: string): Promise<ToolEvaluation> {
    const toolPath = this.findRokitPath()
    if (!toolPath) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('rokit'),
        guidance: missingGuidance('rokit')
      }
    }
    const result = await this.runCommand(toolPath, ['--version'], {
      cwd: projectPath,
      env: this.envForCommand(toolPath, projectPath),
      timeoutMs: VERSION_TIMEOUT_MS
    })
    if (!result.ok) {
      return {
        status: 'broken',
        version: null,
        path: toolPath,
        message: `Rokit was found at ${toolPath} but could not run: ${summarizeOutput(result)}`,
        guidance: [
          'Check your Rokit installation and restart Placewright.'
        ]
      }
    }
    const version = extractToolVersion(`${result.stdout}\n${result.stderr}`)
    return {
      status: 'ready',
      version,
      path: toolPath,
      message: null,
      guidance: []
    }
  }

  private explicitOverride(
    envName: string
  ): { raw: string; resolved: string; exists: boolean } | null {
    const raw = getEnv(this.env, envName)?.trim()
    if (!raw) return null
    const resolved = path.resolve(raw)
    return { raw, resolved, exists: isFile(resolved) }
  }

  private async evaluateGit(projectPath: string): Promise<ToolEvaluation> {
    const override = this.explicitOverride(GIT_PATH_ENV)
    if (override && !override.exists) {
      return {
        status: 'broken',
        version: null,
        path: override.resolved,
        message: `${GIT_PATH_ENV} points to a file that does not exist: ${override.resolved}`,
        guidance: missingGuidance('git')
      }
    }
    const toolPath = resolveGitExecutable(this.env, this.platform)
    if (!toolPath || !isFile(toolPath)) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('git'),
        guidance: missingGuidance('git')
      }
    }
    const result = await this.runCommand(toolPath, ['--version'], {
      cwd: projectPath,
      env: this.envForCommand(toolPath, projectPath),
      timeoutMs: VERSION_TIMEOUT_MS
    })
    if (!result.ok) {
      return {
        status: 'broken',
        version: null,
        path: toolPath,
        message: `Git was found at ${toolPath} but could not run: ${summarizeOutput(result)}`,
        guidance: ['Check your Git installation and restart Placewright.']
      }
    }
    const match = /git version\s+(\S+)/i.exec(
      `${result.stdout}\n${result.stderr}`
    )
    const version =
      match?.[1] ??
      stripAnsi(result.stdout).trim().split(/\r?\n/)[0]?.slice(0, 120) ??
      null
    return { status: 'ready', version, path: toolPath, message: null, guidance: [] }
  }

  private async evaluateGh(projectPath: string): Promise<ToolEvaluation> {
    const override = this.explicitOverride(GH_PATH_ENV)
    if (override && !override.exists) {
      return {
        status: 'broken',
        version: null,
        path: override.resolved,
        message: `${GH_PATH_ENV} points to a file that does not exist: ${override.resolved}`,
        guidance: missingGuidance('gh')
      }
    }
    const toolPath = resolveGhExecutable(this.env, this.platform)
    if (!toolPath || !isFile(toolPath)) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('gh'),
        guidance: missingGuidance('gh')
      }
    }
    const result = await this.runCommand(toolPath, ['--version'], {
      cwd: projectPath,
      env: this.envForCommand(toolPath, projectPath),
      timeoutMs: VERSION_TIMEOUT_MS
    })
    if (!result.ok) {
      return {
        status: 'broken',
        version: null,
        path: toolPath,
        message: `GitHub CLI was found at ${toolPath} but could not run: ${summarizeOutput(result)}`,
        guidance: ['Check your GitHub CLI installation and restart Placewright.']
      }
    }
    const match = /gh version\s+(\S+)/i.exec(
      `${result.stdout}\n${result.stderr}`
    )
    const version =
      match?.[1] ??
      extractToolVersion(`${result.stdout}\n${result.stderr}`)
    return { status: 'ready', version, path: toolPath, message: null, guidance: [] }
  }

  private async evaluateProjectCliTool(
    tool: ToolchainToolName,
    projectPath: string,
    pinned: string | null
  ): Promise<ToolEvaluation> {
    let toolPath: string | null
    if (tool === 'rojo') {
      const override = this.explicitOverride(ROJO_PATH_ENV)
      if (override) {
        if (!override.exists) {
          return {
            status: 'broken',
            version: null,
            path: override.resolved,
            message: `${ROJO_PATH_ENV} points to a file that does not exist: ${override.resolved}`,
            guidance: missingGuidance('rojo')
          }
        }
        toolPath = override.resolved
      } else {
        toolPath = this.findProjectToolPath(tool, projectPath)
      }
    } else {
      toolPath = this.findProjectToolPath(tool, projectPath)
    }

    const definition = TOOL_DEFINITIONS[tool]
    if (!toolPath) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage(tool),
        guidance: missingGuidance(tool)
      }
    }

    const result = await this.runCommand(toolPath, ['--version'], {
      cwd: projectPath,
      env: this.envForCommand(toolPath, projectPath),
      timeoutMs: VERSION_TIMEOUT_MS
    })
    if (!result.ok) {
      return {
        status: 'broken',
        version: null,
        path: toolPath,
        message: `${definition.name} was found at ${toolPath} but could not run: ${summarizeOutput(result)}`,
        guidance: [
          `Run project setup to reinstall the pinned toolchain, or check "${tool} --version" in the project folder.`
        ]
      }
    }

    const version = extractToolVersion(`${result.stdout}\n${result.stderr}`)
    const pinnedVersion = parsePinnedVersion(pinned)
    if (pinnedVersion && version && !versionsEqual(version, pinnedVersion)) {
      return {
        status: 'broken',
        version,
        path: toolPath,
        message: `${definition.name} ${version} does not match the pinned version ${pinnedVersion} from rokit.toml. Run project setup to install the pinned toolchain.`,
        guidance: [
          `Run project setup to install ${definition.name} ${pinnedVersion}.`
        ]
      }
    }

    return {
      status: 'ready',
      version,
      path: toolPath,
      message: null,
      guidance: []
    }
  }

  private evaluateRojoPlugin(targetRojoVersion: string | null): ToolEvaluation {
    const plugin = detectRojoPlugin(this.env, this.platform)
    if (plugin.installed) {
      if (
        plugin.version &&
        targetRojoVersion &&
        plugin.version !== targetRojoVersion
      ) {
        const pluginMajor = Number.parseInt(plugin.version.split('.')[0] ?? '', 10)
        const targetMajor = Number.parseInt(targetRojoVersion.split('.')[0] ?? '', 10)
        const incompatibleMajor =
          Number.isFinite(pluginMajor) &&
          Number.isFinite(targetMajor) &&
          pluginMajor !== targetMajor
        if (incompatibleMajor) {
          return {
            status: 'broken',
            version: plugin.version,
            path: plugin.path,
            message: `Rojo Studio plugin ${plugin.version} is incompatible with project Rojo ${targetRojoVersion}. Click Install to run "rojo plugin install" for this project, then restart Roblox Studio.`,
            guidance: [
              `Click Install to install Rojo plugin ${targetRojoVersion}, then restart Roblox Studio.`
            ]
          }
        }
        const guidance = [
          `Click Update plugin or Open Studio to install Rojo plugin ${targetRojoVersion}, then restart Roblox Studio if it is open.`
        ]
        if (plugin.hasDuplicateCloudPlugin) {
          guidance.push(
            'Open Roblox Studio → Plugins → Manage Plugins and disable the duplicate Creator Store Rojo copy.'
          )
        }
        return {
          status: 'ready',
          version: plugin.version,
          path: plugin.path,
          message: `Rojo Studio plugin ${plugin.version} does not match project Rojo ${targetRojoVersion}. Placewright will sync it automatically when you open Studio or click Update plugin (restart Studio if already open).${
            plugin.hasDuplicateCloudPlugin
              ? ' A duplicate Creator Store copy was also detected.'
              : ''
          }`,
          guidance
        }
      }
      return {
        status: 'ready',
        version: plugin.version,
        path: plugin.path,
        message: plugin.message,
        guidance: plugin.hasDuplicateCloudPlugin
          ? [
              'Open Roblox Studio → Plugins → Manage Plugins and disable the duplicate Creator Store Rojo copy.'
            ]
          : []
      }
    }
    return {
      status: 'missing',
      version: null,
      path: plugin.pluginsDir,
      message: plugin.message ?? missingMessage('rojo-plugin'),
      guidance: missingGuidance('rojo-plugin')
    }
  }

  private async evaluateAgent(): Promise<ToolEvaluation> {
    if (!this.getAgentDetection) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('agent'),
        guidance: missingGuidance('agent')
      }
    }
    let detection: AgentDetection | null = null
    try {
      detection = await this.getAgentDetection()
    } catch (error) {
      return {
        status: 'broken',
        version: null,
        path: null,
        message: `Could not check the active AI agent: ${errorMessage(error)}`,
        guidance: missingGuidance('agent')
      }
    }
    if (!detection) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('agent'),
        guidance: missingGuidance('agent')
      }
    }
    if (detection.status === 'ready') {
      return {
        status: 'ready',
        version: detection.version,
        path: detection.commandPath,
        message: null,
        guidance: []
      }
    }
    return {
      status: detection.status === 'not-found' ? 'missing' : 'broken',
      version: detection.version,
      path: detection.commandPath,
      message:
        detection.message ??
        `${detection.name} is not available. Open Agent & Settings to configure it.`,
      guidance: missingGuidance('agent')
    }
  }

  private async evaluateStudio(
    refresh: boolean,
    projectIsRoblox: boolean
  ): Promise<ToolEvaluation> {
    if (!this.getStudioSnapshot) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: projectIsRoblox
          ? missingMessage('studio')
          : 'Roblox Studio installation could not be checked.',
        guidance: missingGuidance('studio')
      }
    }
    let snapshot: { info: StudioInstallationInfo; error: string | null }
    try {
      snapshot = await this.getStudioSnapshot(refresh)
    } catch (error) {
      return {
        status: 'broken',
        version: null,
        path: null,
        message: `Could not check Roblox Studio: ${errorMessage(error)}`,
        guidance: missingGuidance('studio')
      }
    }
    if (snapshot.error) {
      return {
        status: 'broken',
        version: null,
        path: snapshot.info.mcpExecutable ?? snapshot.info.studioExecutable,
        message: snapshot.error,
        guidance: missingGuidance('studio')
      }
    }
    const info = snapshot.info
    if (!info.installed) {
      return {
        status: 'missing',
        version: null,
        path: null,
        message: missingMessage('studio'),
        guidance: missingGuidance('studio')
      }
    }
    if (!info.mcpExecutable) {
      return {
        status: 'broken',
        version: null,
        path: info.studioExecutable,
        message:
          'StudioMCP.exe was not found in the Roblox Studio installation. Update Roblox Studio or set a custom MCP path.',
        guidance: missingGuidance('studio')
      }
    }
    return {
      status: 'ready',
      version: null,
      path: info.studioExecutable ?? info.mcpExecutable,
      message: null,
      guidance: []
    }
  }

  private async runCommand(
    commandPath: string,
    args: string[],
    options: {
      cwd?: string
      env?: NodeJS.ProcessEnv
      timeoutMs?: number
    }
  ) {
    try {
      return await this.runner(commandPath, args, options)
    } catch (error) {
      return {
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        error: errorMessage(error)
      }
    }
  }
}
