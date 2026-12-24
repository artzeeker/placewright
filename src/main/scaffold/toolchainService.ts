import { randomUUID } from 'node:crypto'
import { existsSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  RbxSetupManifest,
  ScaffoldPreflight,
  SeleneDiagnostic,
  SeleneLintResult,
  StyLuaFormatResult,
  ToolAvailability,
  ToolchainOutcome
} from '@shared/contracts'
import { captureCommand } from '../process/command'
import { redactText } from '../logging/logger'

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

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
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

function executableNames(base: string, platform: NodeJS.Platform): string[] {
  return platform === 'win32'
    ? [`${base}.exe`, `${base}.cmd`, `${base}.bat`, `${base}.com`]
    : [base]
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function findInDirectory(directory: string, names: string[]): string | null {
  for (const name of names) {
    const candidate = path.join(directory, name)
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

function findOnPath(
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

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function firstNonEmptyLine(text: string): string {
  return (
    stripAnsi(text)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  )
}

function summarizeOutput(result: ToolCommandResult, maxLength = 320): string {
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

function extractVersion(output: string, pattern: RegExp): string | null {
  const line = firstNonEmptyLine(output)
  if (!line) return null
  const match = line.match(pattern)
  return match?.[1] ?? line
}

function homeDirectory(env: NodeJS.ProcessEnv): string {
  return getEnv(env, 'USERPROFILE') ?? getEnv(env, 'HOME') ?? os.homedir()
}

function rokitHomeBinDirectories(env: NodeJS.ProcessEnv): string[] {
  const directories: string[] = []
  const rokitHome = getEnv(env, 'ROKIT_HOME')
  if (rokitHome) {
    directories.push(path.join(rokitHome, 'bin'))
  }
  directories.push(path.join(homeDirectory(env), '.rokit', 'bin'))
  return uniqueStrings(directories)
}

function uniqueStrings(values: string[]): string[] {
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
    this.runner = options.runner ?? defaultRunner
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
    const rokitPath = this.findRokit()
    if (!rokitPath) {
      return {
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: 'Rokit was not found, so the pinned toolchain could not be installed.',
        guidance: uniqueStrings([
          'Install Rokit from https://github.com/rojo-rbx/rokit and restart Placewright.',
          `Manual fallback: open a terminal in "${projectDir}", run "rokit install", then "rojo build default.project.json -o build/game.rbxlx".`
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

    const tools: string[] = ['rojo', 'wally']
    if (manifest.toolchain.tools.selene) tools.push('selene')
    if (manifest.toolchain.tools.stylua) tools.push('stylua')
    if (manifest.toolchain.tools.lune) tools.push('lune')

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

    const rojoShim = shims.get('rojo')
    if (!rojoShim) {
      return {
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: 'The Rojo launcher was not resolved after installation.',
        guidance: [`Run "rokit install" in "${projectDir}".`]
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
        ['build', 'default.project.json', '-o', outputPath],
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
          `Open a terminal in "${projectDir}" and run "rojo build default.project.json -o build/game.rbxlx" to inspect the error.`
        ]
      }
    }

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
    const fromPath = findOnPath(this.env, 'git', this.platform)
    if (fromPath) {
      return fromPath
    }
    if (this.platform !== 'win32') {
      return null
    }
    const programFiles = getEnv(this.env, 'ProgramFiles')
    const localAppData = getEnv(this.env, 'LOCALAPPDATA')
    const candidates: string[] = []
    if (programFiles) {
      candidates.push(path.join(programFiles, 'Git', 'cmd', 'git.exe'))
      candidates.push(path.join(programFiles, 'Git', 'bin', 'git.exe'))
    }
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'))
    }
    for (const candidate of candidates) {
      if (isFile(candidate)) {
        return path.resolve(candidate)
      }
    }
    return null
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

const defaultRunner: ToolCommandRunner = async (commandPath, args, options) => {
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
