import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  RbxSetupManifest,
  RojoPluginStatus,
  ScaffoldPreflight,
  SeleneDiagnostic,
  SeleneLintResult,
  SetupRokitToolId,
  StyLuaFormatResult,
  ToolAvailability,
  ToolchainOutcome
} from '@shared/contracts'
import { captureCommand } from '../process/command'
import { redactText } from '../logging/logger'
import { resolveGitExecutable } from '../git/gitRunner'
import { detectRojoPlugin } from '../setup/managedPaths'
import { TOOLCHAIN_PINS } from './toolchainPins'

export interface ToolCommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error: string | null
}

export interface ToolCommandOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  input?: string
  maxOutputChars?: number
}

export type ToolCommandRunner = (
  commandPath: string,
  args: string[],
  options: ToolCommandOptions
) => Promise<ToolCommandResult>

export interface ToolchainServiceOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  runner?: ToolCommandRunner
}

export interface ScaffoldToolchain {
  preflight(): Promise<ScaffoldPreflight>
  initGit(projectDir: string): Promise<void>
  install(projectDir: string, manifest: RbxSetupManifest): Promise<ToolchainOutcome>
}

const ROKIT_INSTALL_TIMEOUT_MS = 300_000
const ROKIT_VERIFY_TIMEOUT_MS = 30_000
const ROJO_BUILD_TIMEOUT_MS = 120_000
const STYLUA_TIMEOUT_MS = 30_000
const SELENE_TIMEOUT_MS = 60_000
const DIAGNOSTIC_MAX_OUTPUT_CHARS = 4_000_000

export const TOOLCHAIN_TOOL_NAMES = [
  'rojo',
  'wally',
  'selene',
  'stylua',
  'lune'
] as const

export type ToolchainToolName = (typeof TOOLCHAIN_TOOL_NAMES)[number]

function isToolchainToolName(value: string): value is ToolchainToolName {
  return (TOOLCHAIN_TOOL_NAMES as readonly string[]).includes(value)
}

export function parseRokitTools(
  content: string
): Partial<Record<ToolchainToolName, string>> {
  const tools: Partial<Record<ToolchainToolName, string>> = {}
  let section = ''
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) {
      continue
    }
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line)
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase()
      continue
    }
    if (section !== 'tools') {
      continue
    }
    const toolMatch = /^([A-Za-z0-9_"'-]+)\s*=\s*(["'])(.*?)\2/.exec(line)
    if (!toolMatch) {
      continue
    }
    const key = toolMatch[1].replace(/^["']|["']$/g, '').toLowerCase()
    if (isToolchainToolName(key)) {
      tools[key] = toolMatch[3]
    }
  }
  return tools
}

export async function readRokitTools(
  projectDir: string
): Promise<Partial<Record<ToolchainToolName, string>>> {
  const manifestPath = path.join(projectDir, 'rokit.toml')
  let content: string
  try {
    content = await readFile(manifestPath, 'utf8')
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as NodeJS.ErrnoException).code
        : undefined
    if (code === 'ENOENT') {
      throw new Error(
        `No rokit.toml found in ${projectDir}. Scaffold a project or add rokit.toml to pin the Roblox toolchain.`
      )
    }
    throw new Error(
      `Could not read rokit.toml: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return parseRokitTools(content)
}

function findRojoProjectFile(projectDir: string): string | null {
  let entries: string[] = []
  try {
    entries = readdirSync(projectDir)
  } catch {
    return null
  }
  const files = entries
    .filter(
      (name) =>
        name.endsWith('.project.json') && isFile(path.join(projectDir, name))
    )
    .sort((left, right) => left.localeCompare(right))
  if (files.includes('default.project.json')) {
    return 'default.project.json'
  }
  return files.length === 1 ? files[0] : null
}

export function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) {
    return env[name]
  }
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) {
      return value
    }
  }
  return undefined
}

export function executableNames(base: string, platform: NodeJS.Platform): string[] {
  return platform === 'win32'
    ? [`${base}.exe`, `${base}.cmd`, `${base}.bat`, `${base}.com`]
    : [base]
}

export function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function findInDirectory(directory: string, names: string[]): string | null {
  for (const name of names) {
    const candidate = path.join(directory, name)
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

export function findOnPath(
  env: NodeJS.ProcessEnv,
  base: string,
  platform: NodeJS.Platform
): string | null {
  const pathValue = getEnv(env, 'PATH')
  if (!pathValue) {
    return null
  }
  const delimiter = platform === 'win32' ? ';' : ':'
  const names = executableNames(base, platform)
  const isAbsolute = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute
  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry || !isAbsolute(entry)) continue
    const found = findInDirectory(entry, names)
    if (found) {
      return found
    }
  }
  return null
}

export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

export function firstNonEmptyLine(text: string): string {
  return (
    stripAnsi(text)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  )
}

export function summarizeOutput(result: ToolCommandResult, maxLength = 320): string {
  const combined = redactText(
    stripAnsi([result.stderr, result.stdout, result.error].filter(Boolean).join('\n'))
  )
  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const summary = lines.slice(-4).join(' · ')
  if (!summary) {
    return result.code !== null ? `exit code ${result.code}` : 'command failed'
  }
  return summary.length > maxLength ? `${summary.slice(0, maxLength)}…` : summary
}

export function extractVersion(output: string, pattern: RegExp): string | null {
  const line = firstNonEmptyLine(output)
  if (!line) return null
  const match = line.match(pattern)
  return match?.[1] ?? line
}

export function homeDirectory(env: NodeJS.ProcessEnv): string {
  return getEnv(env, 'USERPROFILE') ?? getEnv(env, 'HOME') ?? os.homedir()
}

export function rokitHomeBinDirectories(env: NodeJS.ProcessEnv): string[] {
  const directories: string[] = []
  const rokitHome = getEnv(env, 'ROKIT_HOME')
  if (rokitHome) {
    directories.push(path.join(rokitHome, 'bin'))
  }
  directories.push(path.join(homeDirectory(env), '.rokit', 'bin'))
  return uniqueStrings(directories)
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))]
}

function toPositiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.trunc(value))
    : fallback
}

function parseSeleneDiagnostic(value: unknown): SeleneDiagnostic | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as Record<string, unknown>
  const primary =
    record.primary_label && typeof record.primary_label === 'object'
      ? (record.primary_label as Record<string, unknown>)
      : null
  const rawSpan =
    primary?.span && typeof primary.span === 'object'
      ? primary.span
      : record.span && typeof record.span === 'object'
        ? record.span
        : null
  if (!rawSpan) {
    return null
  }
  const span = rawSpan as Record<string, unknown>
  const line = toPositiveInteger(span.start, 1)
  const column = toPositiveInteger(span.start_column, 1)
  const endLine = toPositiveInteger(span.end, line)
  const endColumn = toPositiveInteger(span.end_column, column)
  const rawPath = primary?.filename ?? record.filename ?? record.path
  const filePath =
    typeof rawPath === 'string'
      ? rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '')
      : ''
  const rawCode = record.code
  const code =
    typeof rawCode === 'string'
      ? rawCode
      : rawCode === undefined || rawCode === null
        ? ''
        : String(rawCode)
  const message = typeof record.message === 'string' ? record.message : ''
  if (!message && !code) {
    return null
  }
  const severity =
    typeof record.severity === 'string' &&
    record.severity.trim().toLowerCase() === 'error'
      ? 'error'
      : 'warning'
  return {
    path: filePath,
    line,
    column,
    endLine,
    endColumn,
    severity,
    code,
    message
  }
}

function parseSeleneDiagnostics(output: string): SeleneDiagnostic[] {
  const diagnostics: SeleneDiagnostic[] = []
  const pushValue = (value: unknown): void => {
    const diagnostic = parseSeleneDiagnostic(value)
    if (diagnostic) {
      diagnostics.push(diagnostic)
    }
  }
  const pushParsed = (parsed: unknown): void => {
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        pushValue(item)
      }
      return
    }
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      if (Array.isArray(record.diagnostics)) {
        for (const item of record.diagnostics) {
          pushValue(item)
        }
        return
      }
      pushValue(parsed)
    }
  }

  const cleaned = stripAnsi(output)
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || (line[0] !== '{' && line[0] !== '[')) {
      continue
    }
    try {
      pushParsed(JSON.parse(line))
    } catch {
      // Ignore non-JSON lines mixed into the diagnostics stream.
    }
  }

  if (diagnostics.length === 0) {
    const trimmed = cleaned.trim()
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        pushParsed(JSON.parse(trimmed))
      } catch {
        // Output was not a single JSON document.
      }
    }
  }
  return diagnostics
}

export class ToolchainService implements ScaffoldToolchain {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly runner: ToolCommandRunner

  constructor(options: ToolchainServiceOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.runner = options.runner ?? defaultToolCommandRunner
  }

  async preflight(): Promise<ScaffoldPreflight> {
    const [rokit, git] = await Promise.all([this.checkRokit(), this.checkGit()])
    return { rokit, git }
  }

  async initGit(projectDir: string): Promise<void> {
    const gitPath = this.findGit()
    if (!gitPath) {
      throw new Error(
        'Git was not found on PATH. Install Git for Windows to initialize a repository, or uncheck the Git option.'
      )
    }

    const result = await this.run(gitPath, ['init'], {
      cwd: projectDir,
      env: this.env,
      timeoutMs: 30_000
    })

    if (!result.ok) {
      throw new Error(`Could not initialize Git: ${summarizeOutput(result)}`)
    }
  }

  async formatWithStyLua(
    projectPath: string,
    filePath: string,
    content: string
  ): Promise<StyLuaFormatResult> {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      throw new Error('Project folder path is required.')
    }
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      throw new Error('File path is required.')
    }
    if (filePath.includes('\0')) {
      throw new Error('File path is invalid.')
    }
    if (typeof content !== 'string') {
      throw new Error('File content must be a string.')
    }

    const resolvedProject = path.resolve(projectPath)
    const located = this.findProjectTool(resolvedProject, 'stylua')
    if (!located) {
      throw new Error(
        'StyLua was not found. Install it with Rokit (add JohnnyMorganz/StyLua to rokit.toml and run "rokit install"), or make sure stylua is on PATH.'
      )
    }

    const maxOutputChars = Math.max(
      DIAGNOSTIC_MAX_OUTPUT_CHARS,
      Buffer.byteLength(content, 'utf8') * 2 + 1024
    )
    const result = await this.run(
      located.path,
      ['--stdin-filepath', filePath, '-'],
      {
        cwd: resolvedProject,
        env: located.env,
        timeoutMs: STYLUA_TIMEOUT_MS,
        input: content,
        maxOutputChars
      }
    )
    if (!result.ok) {
      throw new Error(
        `StyLua could not format ${filePath}: ${summarizeOutput(result)}`
      )
    }
    return {
      formatted: result.stdout,
      changed: result.stdout !== content
    }
  }

  async lintWithSelene(projectPath: string): Promise<SeleneLintResult> {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      throw new Error('Project folder path is required.')
    }
    const resolvedProject = path.resolve(projectPath)
    const located = this.findProjectTool(resolvedProject, 'selene')
    if (!located) {
      return {
        available: false,
        diagnostics: [],
        message:
          'Selene was not found. Install it with Rokit (add Kampfkarren/selene to rokit.toml and run "rokit install"), or make sure selene is on PATH.'
      }
    }

    const result = await this.run(
      located.path,
      ['--display-style=json', '.'],
      {
        cwd: resolvedProject,
        env: located.env,
        timeoutMs: SELENE_TIMEOUT_MS,
        maxOutputChars: DIAGNOSTIC_MAX_OUTPUT_CHARS
      }
    )
    if (result.code === null) {
      return {
        available: false,
        diagnostics: [],
        message: `Selene could not be run: ${summarizeOutput(result)}`
      }
    }

    const diagnostics = parseSeleneDiagnostics(
      `${result.stdout}\n${result.stderr}`
    )
    if (result.code !== 0 && diagnostics.length === 0) {
      return {
        available: true,
        diagnostics,
        message: `Selene reported an error: ${summarizeOutput(result)}`
      }
    }
    return { available: true, diagnostics, message: null }
  }

  async install(projectDir: string, manifest: RbxSetupManifest): Promise<ToolchainOutcome> {
    const tools: ToolchainToolName[] = ['rojo', 'wally']
    if (manifest.toolchain.tools.selene) tools.push('selene')
    if (manifest.toolchain.tools.stylua) tools.push('stylua')
    if (manifest.toolchain.tools.lune) tools.push('lune')
    return this.installTools(projectDir, tools, 'default.project.json')
  }

  async installFromRokit(projectDir: string): Promise<ToolchainOutcome> {
    const pins = await readRokitTools(projectDir)
    const tools = TOOLCHAIN_TOOL_NAMES.filter((name) => Boolean(pins[name]))
    if (tools.length === 0) {
      return {
        attempted: false,
        toolsInstalled: false,
        buildVerified: null,
        error:
          'rokit.toml does not pin any supported tools (Rojo, Wally, Selene, StyLua, or Lune).',
        guidance: [
          `Add the Roblox tools you need under [tools] in "${path.join(projectDir, 'rokit.toml')}", then retry setup.`
        ]
      }
    }
    const buildProjectFile = findRojoProjectFile(projectDir)
    return this.installTools(projectDir, tools, buildProjectFile)
  }

  findRojoExecutable(projectDir?: string): string | null {
    const override = getEnv(this.env, 'PLACEWRIGHT_ROJO_PATH')?.trim()
    if (override) {
      const resolved = path.resolve(override)
      return isFile(resolved) ? resolved : null
    }
    const names = executableNames('rojo', this.platform)
    const directories = uniqueStrings([
      ...(projectDir ? [path.join(path.resolve(projectDir), '.rokit', 'bin')] : []),
      ...rokitHomeBinDirectories(this.env)
    ])
    for (const directory of directories) {
      const found = findInDirectory(directory, names)
      if (found) {
        return found
      }
    }
    return findOnPath(this.env, 'rojo', this.platform)
  }

  async selfInstallRokit(
    rokitExePath: string,
    options: { rokitHome?: string; onOutput?: (line: string) => void } = {}
  ): Promise<ToolCommandResult> {
    const env: NodeJS.ProcessEnv = { ...this.env }
    delete env.ELECTRON_RUN_AS_NODE
    if (options.rokitHome && options.rokitHome.trim()) {
      const resolvedHome = path.resolve(options.rokitHome.trim())
      mkdirSync(resolvedHome, { recursive: true })
      env.ROKIT_HOME = resolvedHome
    }
    options.onOutput?.(`Running ${path.basename(rokitExePath)} self-install…`)
    const result = await this.run(rokitExePath, ['self-install'], {
      cwd: path.dirname(rokitExePath),
      env,
      timeoutMs: 60_000
    })
    if (result.stdout.trim()) {
      options.onOutput?.(stripAnsi(result.stdout).trim())
    }
    if (result.stderr.trim()) {
      options.onOutput?.(stripAnsi(result.stderr).trim())
    }
    return result
  }

  async trustProjectRepos(
    projectDir: string,
    repos: string[]
  ): Promise<ToolCommandResult[]> {
    const rokitPath = this.findRokit()
    if (!rokitPath) {
      return [
        {
          ok: false,
          code: null,
          stdout: '',
          stderr: 'Rokit was not found.',
          error: 'Rokit was not found.'
        }
      ]
    }
    const results: ToolCommandResult[] = []
    for (const rawRepo of uniqueStrings(repos)) {
      const repo = rawRepo.trim()
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        continue
      }
      const result = await this.run(rokitPath, ['trust', repo], {
        cwd: projectDir,
        env: this.env,
        timeoutMs: 30_000
      })
      results.push(result)
    }
    return results
  }

  async installGlobalTools(
    tools: SetupRokitToolId[],
    options: {
      trustApproved: boolean
      rokitHome?: string
      onOutput?: (line: string) => void
      onToolStart?: (tool: SetupRokitToolId, index: number, total: number) => void
    }
  ): Promise<{
    ok: boolean
    installed: SetupRokitToolId[]
    failedTool: SetupRokitToolId | null
    error: string | null
    guidance: string[]
  }> {
    if (!options.trustApproved) {
      return {
        ok: false,
        installed: [],
        failedTool: null,
        error: 'Explicit user trust approval is required before installing Rokit tools.',
        guidance: ['Review and check the trust approval box, then retry installation.']
      }
    }
    const requested = [...new Set(tools)].filter((tool) => isToolchainToolName(tool))
    if (requested.length === 0) {
      return {
        ok: true,
        installed: [],
        failedTool: null,
        error: null,
        guidance: []
      }
    }
    const rokitEnv: NodeJS.ProcessEnv = { ...this.env }
    delete rokitEnv.ELECTRON_RUN_AS_NODE
    if (options.rokitHome && options.rokitHome.trim()) {
      rokitEnv.ROKIT_HOME = path.resolve(options.rokitHome.trim())
    }
    const names = executableNames('rokit', this.platform)
    let rokitPath: string | null = null
    for (const directory of rokitHomeBinDirectories(rokitEnv)) {
      const found = findInDirectory(directory, names)
      if (found) {
        rokitPath = found
        break
      }
    }
    if (!rokitPath) {
      rokitPath = findOnPath(rokitEnv, 'rokit', this.platform)
    }
    if (!rokitPath) {
      return {
        ok: false,
        installed: [],
        failedTool: null,
        error: 'Rokit was not found. Install Rokit first before installing Roblox tools.',
        guidance: ['Complete the Rokit installation step, then retry.']
      }
    }

    const installed: SetupRokitToolId[] = []
    for (let index = 0; index < requested.length; index += 1) {
      const tool = requested[index]
      const spec = TOOLCHAIN_PINS[tool]
      options.onToolStart?.(tool, index, requested.length)
      options.onOutput?.(`Installing ${spec} globally with Rokit…`)
      const addResult = await this.run(rokitPath, ['add', '--global', spec], {
        env: rokitEnv,
        timeoutMs: ROKIT_INSTALL_TIMEOUT_MS
      })
      if (addResult.stdout.trim()) {
        options.onOutput?.(stripAnsi(addResult.stdout).trim())
      }
      if (addResult.stderr.trim()) {
        options.onOutput?.(stripAnsi(addResult.stderr).trim())
      }
      if (!addResult.ok) {
        return {
          ok: false,
          installed,
          failedTool: tool,
          error: `Rokit could not install ${spec}: ${summarizeOutput(addResult)}`,
          guidance: guidanceForInstallFailure(os.homedir(), addResult)
        }
      }
      const shim = this.findShim(tool, rokitPath)
      if (shim) {
        const check = await this.run(shim, ['--version'], {
          env: this.withPathPrefix(rokitEnv, [
            path.dirname(shim),
            path.dirname(rokitPath)
          ]),
          timeoutMs: ROKIT_VERIFY_TIMEOUT_MS
        })
        if (!check.ok) {
          return {
            ok: false,
            installed,
            failedTool: tool,
            error: `${tool} was installed by Rokit, but failed to start: ${summarizeOutput(check)}`,
            guidance: [`Run "rokit add --global ${spec}" in a terminal to inspect the error.`]
          }
        }
      }
      installed.push(tool)
    }

    return {
      ok: true,
      installed,
      failedTool: null,
      error: null,
      guidance: []
    }
  }

  async installRojoPlugin(
    projectDir?: string,
    options: { onOutput?: (line: string) => void } = {}
  ): Promise<{
    ok: boolean
    plugin: RojoPluginStatus
    error: string | null
    guidance: string[]
  }> {
    const rojoPath = this.findRojoExecutable(projectDir)
    if (!rojoPath) {
      return {
        ok: false,
        plugin: detectRojoPlugin(this.env, this.platform),
        error: 'Rojo was not found. Install Rojo first, then install the Rojo Studio plugin.',
        guidance: ['Install Rokit and Rojo in the Roblox Toolchain step first.']
      }
    }
    const before = detectRojoPlugin(this.env, this.platform)
    if (before.pluginsDir) {
      try {
        mkdirSync(before.pluginsDir, { recursive: true })
      } catch {
        // Proceed and let rojo plugin install report if directory creation fails.
      }
    }
    options.onOutput?.(`Running "${rojoPath}" plugin install…`)
    const result = await this.run(rojoPath, ['plugin', 'install'], {
      cwd: projectDir,
      env: this.withPathPrefix(this.env, [
        path.dirname(rojoPath),
        ...rokitHomeBinDirectories(this.env)
      ]),
      timeoutMs: 60_000
    })
    if (result.stdout.trim()) {
      options.onOutput?.(stripAnsi(result.stdout).trim())
    }
    if (result.stderr.trim()) {
      options.onOutput?.(stripAnsi(result.stderr).trim())
    }
    const after = detectRojoPlugin(this.env, this.platform)
    if (!result.ok) {
      return {
        ok: false,
        plugin: after,
        error: `Could not install the Rojo Studio plugin: ${summarizeOutput(result)}`,
        guidance: [
          'Verify Rojo runs properly ("rojo plugin install").',
          'Or install the Rojo plugin from the Roblox Creator Store (asset 13916111004).'
        ]
      }
    }
    if (!after.installed) {
      return {
        ok: false,
        plugin: after,
        error: 'rojo plugin install completed, but Rojo.rbxm was not detected in the Roblox Plugins folder.',
        guidance: [
          `Check "${after.pluginsDir ?? '%LOCALAPPDATA%\\Roblox\\Plugins'}" and restart Roblox Studio.`
        ]
      }
    }
    return {
      ok: true,
      plugin: after,
      error: null,
      guidance: []
    }
  }

  async ensureRojoPluginMatchesProject(projectDir: string): Promise<{
    synced: boolean
    previousVersion: string | null
    targetVersion: string | null
    plugin: RojoPluginStatus
    error: string | null
  }> {
    const plugin = detectRojoPlugin(this.env, this.platform)
    const rojoPath = this.findRojoExecutable(projectDir)
    if (!rojoPath) {
      return {
        synced: false,
        previousVersion: plugin.version,
        targetVersion: null,
        plugin,
        error: null
      }
    }

    const versionResult = await this.run(rojoPath, ['--version'], {
      cwd: projectDir,
      env: this.withPathPrefix(this.env, [
        path.dirname(rojoPath),
        ...rokitHomeBinDirectories(this.env)
      ]),
      timeoutMs: 15_000
    })
    const targetVersion = versionResult.ok
      ? extractVersion(
          `${versionResult.stdout}\n${versionResult.stderr}`,
          /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/
        )
      : null

    const needsSync =
      plugin.source !== 'local' ||
      (plugin.version !== null &&
        targetVersion !== null &&
        plugin.version !== targetVersion)
    if (!needsSync) {
      return {
        synced: false,
        previousVersion: plugin.version,
        targetVersion,
        plugin,
        error: null
      }
    }

    const outcome = await this.installRojoPlugin(projectDir)
    return {
      synced: outcome.ok,
      previousVersion: plugin.version,
      targetVersion,
      plugin: outcome.plugin,
      error: outcome.error
    }
  }

  private async installTools(
    projectDir: string,
    tools: ToolchainToolName[],
    buildProjectFile: string | null
  ): Promise<ToolchainOutcome> {
    const rokitPath = this.findRokit()
    if (!rokitPath) {
      return {
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: 'Rokit was not found, so the pinned toolchain could not be installed.',
        guidance: uniqueStrings([
          'Install Rokit from https://github.com/rojo-rbx/rokit and restart Placewright.',
          `Manual fallback: open a terminal in "${projectDir}", run "rokit install", then "rojo build ${buildProjectFile ?? 'default.project.json'} -o build/game.rbxlx".`
        ])
      }
    }

    const installResult = await this.run(rokitPath, ['install'], {
      cwd: projectDir,
      env: this.env,
      timeoutMs: ROKIT_INSTALL_TIMEOUT_MS
    })
    if (!installResult.ok) {
      return {
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: `Rokit could not install the pinned toolchain: ${summarizeOutput(installResult)}`,
        guidance: guidanceForInstallFailure(projectDir, installResult)
      }
    }

    const shims = new Map<string, string>()
    const shimDirectories: string[] = []
    const searchedDirectories = uniqueStrings([
      ...rokitHomeBinDirectories(this.env),
      path.dirname(rokitPath)
    ])
    for (const tool of tools) {
      const shim = this.findShim(tool, rokitPath)
      if (!shim) {
        return {
          attempted: true,
          toolsInstalled: false,
          buildVerified: false,
          error: `Rokit finished, but the "${tool}" launcher was not found in ${searchedDirectories.join(', ')}.`,
          guidance: [
            `Re-run "rokit install --force" in "${projectDir}" and restart Placewright.`
          ]
        }
      }
      const shimDirectory = path.dirname(shim)
      if (!shimDirectories.includes(shimDirectory)) {
        shimDirectories.push(shimDirectory)
      }
      shims.set(tool, shim)
    }

    const env = this.withPathPrefix(this.env, shimDirectories)
    for (const tool of tools) {
      const shim = shims.get(tool) as string
      const check = await this.run(shim, ['--version'], {
        cwd: projectDir,
        env,
        timeoutMs: ROKIT_VERIFY_TIMEOUT_MS
      })
      if (!check.ok) {
        return {
          attempted: true,
          toolsInstalled: false,
          buildVerified: false,
          error: `Toolchain tool "${tool}" could not be started after installing: ${summarizeOutput(check)}`,
          guidance: [
            `Run "rokit install --force" in "${projectDir}", then retry.`,
            `Manual check: run "${tool} --version" in "${projectDir}".`
          ]
        }
      }
    }

    const rojoShim = tools.includes('rojo') ? shims.get('rojo') : null
    if (tools.includes('rojo') && !rojoShim) {
      return {
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: 'The Rojo launcher was not resolved after installation.',
        guidance: [`Run "rokit install" in "${projectDir}".`]
      }
    }

    if (!rojoShim || !buildProjectFile) {
      if (rojoShim) {
        await this.ensureRojoPluginMatchesProject(projectDir).catch(() => undefined)
      }
      return {
        attempted: true,
        toolsInstalled: true,
        buildVerified: null,
        error: null,
        guidance: buildProjectFile
          ? []
          : [
              `No Rojo project file (*.project.json) was found in "${projectDir}", so no Rojo build check was run.`
            ]
      }
    }

    const outputPath = path.join(
      os.tmpdir(),
      `placewright-scaffold-build-${randomUUID()}.rbxlx`
    )
    let buildResult: ToolCommandResult
    let outputSize = 0
    try {
      buildResult = await this.run(
        rojoShim,
        ['build', buildProjectFile, '-o', outputPath],
        { cwd: projectDir, env, timeoutMs: ROJO_BUILD_TIMEOUT_MS }
      )
      try {
        outputSize = statSync(outputPath).size
      } catch {
        outputSize = 0
      }
    } finally {
      try {
        rmSync(outputPath, { force: true })
      } catch {
        // Ignore temporary build cleanup failures.
      }
    }

    if (!buildResult.ok || outputSize === 0) {
      return {
        attempted: true,
        toolsInstalled: true,
        buildVerified: false,
        error: `Tools were installed, but the starter project failed the Rojo build check: ${summarizeOutput(buildResult)}`,
        guidance: [
          `Open a terminal in "${projectDir}" and run "rojo build ${buildProjectFile} -o build/game.rbxlx" to inspect the error.`
        ]
      }
    }

    await this.ensureRojoPluginMatchesProject(projectDir).catch(() => undefined)
    return {
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    }
  }

  private async checkRokit(): Promise<ToolAvailability> {
    const rokitPath = this.findRokit()
    if (!rokitPath) {
      return {
        available: false,
        version: null,
        path: null,
        message:
          'Rokit was not found. Install Rokit (https://github.com/rojo-rbx/rokit) or run "rokit install" manually after creating the project.'
      }
    }

    const result = await this.run(rokitPath, ['--version'], {
      env: this.env,
      timeoutMs: 10_000
    })
    if (!result.ok) {
      return {
        available: false,
        version: null,
        path: rokitPath,
        message: `Rokit was found at ${rokitPath} but could not be run: ${summarizeOutput(result)}`
      }
    }

    return {
      available: true,
      version: extractVersion(`${result.stdout}\n${result.stderr}`, /(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/),
      path: rokitPath,
      message: null
    }
  }

  private async checkGit(): Promise<ToolAvailability> {
    const gitPath = this.findGit()
    if (!gitPath) {
      return {
        available: false,
        version: null,
        path: null,
        message:
          'Git was not found on PATH. Install Git for Windows to initialize a repository, or uncheck the Git option.'
      }
    }

    const result = await this.run(gitPath, ['--version'], {
      env: this.env,
      timeoutMs: 10_000
    })
    if (!result.ok) {
      return {
        available: false,
        version: null,
        path: gitPath,
        message: `Git was found at ${gitPath} but could not be run: ${summarizeOutput(result)}`
      }
    }

    return {
      available: true,
      version: extractVersion(`${result.stdout}\n${result.stderr}`, /git version\s+(\S+)/i),
      path: gitPath,
      message: null
    }
  }

  private findRokit(): string | null {
    const names = executableNames('rokit', this.platform)
    for (const directory of rokitHomeBinDirectories(this.env)) {
      const found = findInDirectory(directory, names)
      if (found) {
        return found
      }
    }
    return findOnPath(this.env, 'rokit', this.platform)
  }

  private findGit(): string | null {
    const resolved = resolveGitExecutable(this.env, this.platform)
    return resolved && isFile(resolved) ? resolved : null
  }

  private findShim(tool: string, rokitPath: string): string | null {
    const names = executableNames(tool, this.platform)
    const directories = uniqueStrings([
      ...rokitHomeBinDirectories(this.env),
      path.dirname(rokitPath)
    ])
    for (const directory of directories) {
      const found = findInDirectory(directory, names)
      if (found) {
        return found
      }
    }
    return findOnPath(this.env, tool, this.platform)
  }

  private findProjectTool(
    projectPath: string,
    tool: string
  ): { path: string; env: NodeJS.ProcessEnv } | null {
    const names = executableNames(tool, this.platform)
    const projectRoot = path.resolve(projectPath)
    const rokitPath = this.findRokit()
    const directories = uniqueStrings([
      path.join(projectRoot, '.rokit', 'bin'),
      ...rokitHomeBinDirectories(this.env),
      ...(rokitPath ? [path.dirname(rokitPath)] : [])
    ])

    let found: string | null = null
    for (const directory of directories) {
      found = findInDirectory(directory, names)
      if (found) {
        break
      }
    }
    if (!found) {
      found = findOnPath(this.env, tool, this.platform)
    }
    if (!found) {
      return null
    }
    return {
      path: found,
      env: this.withPathPrefix(this.env, [
        path.dirname(found),
        ...directories
      ])
    }
  }

  private withPathPrefix(
    env: NodeJS.ProcessEnv,
    directories: string[]
  ): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = { ...env }
    const pathKey =
      Object.keys(next).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const delimiter = this.platform === 'win32' ? ';' : ':'
    const prefix = uniqueStrings(directories).join(delimiter)
    if (!prefix) {
      return next
    }
    const existing = next[pathKey] ?? ''
    next[pathKey] = existing ? `${prefix}${delimiter}${existing}` : prefix
    return next
  }

  private async run(
    commandPath: string,
    args: string[],
    options: ToolCommandOptions
  ): Promise<ToolCommandResult> {
    try {
      return await this.runner(commandPath, args, options)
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
}

function guidanceForInstallFailure(
  projectDir: string,
  result: ToolCommandResult
): string[] {
  const combined = stripAnsi(
    [result.stdout, result.stderr, result.error].filter(Boolean).join('\n')
  )
  const guidance: string[] = []

  const trustedMatch =
    combined.match(/not (?:yet )?(?:been )?(?:marked as )?trusted:\s*([^\s]+)/i) ??
    combined.match(/trusted[^:]*:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i)

  if (trustedMatch?.[1]) {
    const tool = trustedMatch[1].replace(/[),.;]+$/g, '')
    guidance.push(
      `Rokit has not approved ${tool} yet. Review it, then run "rokit trust ${tool}" and "rokit install" in "${projectDir}".`
    )
  } else if (/trust/i.test(combined)) {
    guidance.push(
      `Rokit requires approval for first-time tools. In "${projectDir}", run "rokit install" and follow the trust instructions (for example "rokit trust <owner>/<repo>").`
    )
  }

  if (/network|timed? ?out|download|failed to fetch|dns|connection|proxy/i.test(combined)) {
    guidance.push(
      `Check your network connection, then run "rokit install" in "${projectDir}".`
    )
  }

  guidance.push(
    `Manual fallback: open a terminal in "${projectDir}", run "rokit install", then "rojo build default.project.json -o build/game.rbxlx".`
  )

  return uniqueStrings(guidance)
}

export const defaultToolCommandRunner: ToolCommandRunner = async (
  commandPath,
  args,
  options
) => {
  const result = await captureCommand(commandPath, args, {
    cwd: options.cwd,
    env: options.env,
    timeoutMs: options.timeoutMs,
    input: options.input,
    maxOutputChars: options.maxOutputChars
  })
  return {
    ok: result.code === 0 && !result.error,
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error ? result.error.message : null
  }
}
