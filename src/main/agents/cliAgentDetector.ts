import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AgentDetection, AgentSource, AgentStatus } from '@shared/contracts'
import { captureCommand } from '../process/command'

const UNC_PATH_PATTERN = /^(\\\\|\/\/)/
const SHIM_MISSING_PATTERN =
  /\b(?:cli was not found|command not found|not installed|run .+ in a terminal to install)\b/i
const DYNAMIC_ACP_BASENAME_PATTERN = /^(?:[a-z0-9._-]+-acp|acp-[a-z0-9._-]+)$/i
const WINDOWS_EXEC_EXTS = new Set(['.exe', '.cmd', '.bat', '.com'])

export interface CliAgentDetectorOptions {
  id: string
  name: string
  description: string
  binaryNames: {
    win32: string[]
    posix: string[]
  }
  acpArgs: string[]
  versionArgs?: string[]
  defaultPaths?: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string[]
  shimRejectPattern?: RegExp
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  custom?: boolean
  discovered?: boolean
  versionProbe?: (
    launcherPath: string
  ) => Promise<{ ok: boolean; version: string | null; shimMissing?: boolean }>
}

export interface DiscoveredAcpBinary {
  id: string
  name: string
  description: string
  commandPath: string
  version: string | null
  acpArgs: string[]
}

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

function expandEnv(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/%([^%]+)%/g, (match, variableName: string) => {
    return getEnv(env, variableName) ?? match
  })
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isAbsoluteForPlatform(platform: NodeJS.Platform, value: string): boolean {
  return platform === 'win32'
    ? path.win32.isAbsolute(value)
    : path.posix.isAbsolute(value)
}

function sanitizedProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'electron_run_as_node' || value === undefined) {
      continue
    }
    sanitized[key] = value
  }
  return sanitized
}

export function getCommonCliSearchDirs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const dirs: string[] = []
  const userProfile = getEnv(env, 'USERPROFILE') ?? getEnv(env, 'HOME')
  if (platform === 'win32') {
    const appData =
      getEnv(env, 'APPDATA') ??
      (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : undefined)
    const localAppData =
      getEnv(env, 'LOCALAPPDATA') ??
      (userProfile ? path.join(userProfile, 'AppData', 'Local') : undefined)
    if (appData) {
      dirs.push(path.join(appData, 'npm'))
    }
    if (localAppData) {
      dirs.push(
        path.join(localAppData, 'agy', 'bin'),
        path.join(localAppData, 'omp'),
        path.join(localAppData, 'pnpm', 'bin'),
        path.join(localAppData, 'pnpm'),
        path.join(localAppData, 'Yarn', 'bin'),
        path.join(localAppData, 'Microsoft', 'WinGet', 'Links')
      )
    }
    if (userProfile) {
      dirs.push(
        path.join(userProfile, '.grok', 'bin'),
        path.join(userProfile, '.opencode', 'bin'),
        path.join(userProfile, '.local', 'bin'),
        path.join(userProfile, '.local', 'share', 'mise', 'shims'),
        path.join(userProfile, '.bun', 'bin'),
        path.join(userProfile, '.cargo', 'bin'),
        path.join(userProfile, '.volta', 'bin'),
        path.join(userProfile, 'scoop', 'shims')
      )
    }
  } else if (userProfile) {
    dirs.push(
      path.join(userProfile, '.opencode', 'bin'),
      path.join(userProfile, '.grok', 'bin'),
      path.join(userProfile, '.local', 'bin'),
      path.join(userProfile, '.local', 'share', 'mise', 'shims'),
      path.join(userProfile, '.bun', 'bin'),
      path.join(userProfile, '.cargo', 'bin'),
      path.join(userProfile, '.volta', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    )
  }
  return [...new Set(dirs)]
}

function getPathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const pathValue = getEnv(env, 'PATH')
  if (!pathValue) return []
  const delimiter = platform === 'win32' ? ';' : ':'
  const out: string[] = []
  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry || !isAbsoluteForPlatform(platform, entry)) continue
    out.push(entry)
  }
  return [...new Set(out)]
}

function findInDirs(dirs: string[], names: string[]): string | null {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isFile(candidate)) {
        return path.resolve(candidate)
      }
    }
  }
  return null
}

function resolveOverride(
  candidatePath: string,
  names: string[]
): string | null {
  if (UNC_PATH_PATTERN.test(candidatePath)) return null
  let isDirectory = false
  try {
    isDirectory = statSync(candidatePath).isDirectory()
  } catch {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }
  if (!isDirectory) {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }
  const direct = findInDirs([candidatePath, path.join(candidatePath, 'bin')], names)
  return direct
}

export async function probeCliVersion(
  launcherPath: string,
  env: NodeJS.ProcessEnv,
  versionArgs: string[] = ['--version'],
  shimRejectPattern: RegExp = SHIM_MISSING_PATTERN
): Promise<{ ok: boolean; version: string | null; shimMissing?: boolean }> {
  const result = await captureCommand(launcherPath, versionArgs, {
    timeoutMs: 10_000,
    env: sanitizedProbeEnv(env)
  })
  const combined = `${result.stdout}\n${result.stderr}`
  if (shimRejectPattern.test(combined)) {
    return { ok: false, version: null, shimMissing: true }
  }
  if (result.error || result.code !== 0) {
    return { ok: false, version: null, shimMissing: false }
  }
  const firstLine =
    result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ??
    result.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0)
  return { ok: true, version: firstLine ? firstLine.slice(0, 80) : null }
}

export class CliAgentDetector {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly names: string[]

  constructor(private readonly options: CliAgentDetectorOptions) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.names =
      this.platform === 'win32'
        ? options.binaryNames.win32
        : options.binaryNames.posix
  }

  private async runProbe(
    launcherPath: string
  ): Promise<{ ok: boolean; version: string | null; shimMissing?: boolean }> {
    if (this.options.versionProbe) {
      return this.options.versionProbe(launcherPath)
    }
    return probeCliVersion(
      launcherPath,
      this.env,
      this.options.versionArgs,
      this.options.shimRejectPattern
    )
  }

  async detect(overridePath: string): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString()
    const base = {
      id: this.options.id,
      name: this.options.name,
      description: this.options.description,
      acpArgs: [...this.options.acpArgs],
      ...(this.options.custom ? { custom: true } : {}),
      ...(this.options.discovered ? { discovered: true } : {}),
      checkedAt
    }

    const override = overridePath.trim()
    if (override) {
      const expanded = expandEnv(override, this.env)
      const trimmedExpanded = expanded.trim()
      const isUnc = UNC_PATH_PATTERN.test(trimmedExpanded)
      const resolved = isUnc ? trimmedExpanded : path.resolve(expanded)
      const launcher = isUnc ? null : resolveOverride(resolved, this.names)

      if (!launcher) {
        return {
          ...base,
          status: 'invalid',
          source: 'override',
          commandPath: resolved,
          version: null,
          message: `No ${this.options.name} launcher was found at the custom path.`
        }
      }
      return this.finishDetection(launcher, 'override', base)
    }

    const pathDirs = getPathDirs(this.env, this.platform)
    const pathLauncher = findInDirs(pathDirs, this.names)
    if (pathLauncher) {
      const res = await this.finishDetection(pathLauncher, 'path', base)
      if (res.status === 'ready') return res
      if (res.status === 'not-found') {
        // Shim detected; continue searching other directories before giving up.
      } else {
        return res
      }
    }

    const extraDirs = getCommonCliSearchDirs(this.env, this.platform)
    const extraLauncher = findInDirs(extraDirs, this.names)
    if (extraLauncher && extraLauncher !== pathLauncher) {
      const res = await this.finishDetection(extraLauncher, 'default', base)
      if (res.status !== 'not-found') return res
    }

    const defaultCandidates = this.options.defaultPaths?.(this.env, this.platform) ?? []
    for (const candidate of defaultCandidates) {
      if (isFile(candidate)) {
        const resolved = path.resolve(candidate)
        if (resolved === pathLauncher || resolved === extraLauncher) continue
        const res = await this.finishDetection(resolved, 'default', base)
        if (res.status !== 'not-found') return res
      }
    }

    return {
      ...base,
      status: 'not-found',
      source: 'none',
      commandPath: null,
      version: null,
      message: `${this.options.name} was not found. Install it or set a custom launcher path.`
    }
  }

  private async finishDetection(
    launcherPath: string,
    source: AgentSource,
    base: Pick<
      AgentDetection,
      'id' | 'name' | 'description' | 'acpArgs' | 'custom' | 'discovered' | 'checkedAt'
    >
  ): Promise<AgentDetection> {
    const probed = await this.runProbe(launcherPath)
    if (probed.shimMissing && source !== 'override') {
      return {
        ...base,
        status: 'not-found',
        source: 'none',
        commandPath: null,
        version: null,
        message: `${this.options.name} shim found but underlying CLI is not installed.`
      }
    }
    const status: AgentStatus = probed.ok ? 'ready' : 'error'
    return {
      ...base,
      status,
      source,
      commandPath: launcherPath,
      version: probed.version,
      message: probed.ok
        ? null
        : `Found ${this.options.name} at ${launcherPath}, but could not read its version.`
    }
  }
}

function slugFromBinaryBase(baseName: string): string {
  return baseName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

export async function scanDynamicAcpBinaries(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  knownBinaryStems: ReadonlySet<string>
): Promise<DiscoveredAcpBinary[]> {
  const dirs = [
    ...getPathDirs(env, platform),
    ...getCommonCliSearchDirs(env, platform)
  ]
  const uniqueDirs = [...new Set(dirs)]
  const seenStems = new Set<string>()
  const candidates: Array<{ stem: string; fullPath: string }> = []

  for (const dir of uniqueDirs) {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      const ext = path.extname(entry).toLowerCase()
      if (platform === 'win32' && !WINDOWS_EXEC_EXTS.has(ext)) {
        continue
      }
      const stem = platform === 'win32' ? path.basename(entry, ext) : entry
      const lowerStem = stem.toLowerCase()
      if (
        !DYNAMIC_ACP_BASENAME_PATTERN.test(stem) ||
        knownBinaryStems.has(lowerStem) ||
        seenStems.has(lowerStem)
      ) {
        continue
      }
      const fullPath = path.join(dir, entry)
      if (!isFile(fullPath)) continue
      seenStems.add(lowerStem)
      candidates.push({ stem, fullPath: path.resolve(fullPath) })
    }
  }

  const results: DiscoveredAcpBinary[] = []
  await Promise.all(
    candidates.slice(0, 12).map(async ({ stem, fullPath }) => {
      const probed = await probeCliVersion(fullPath, env, ['--version'])
      if (probed.shimMissing || !probed.ok) {
        return
      }
      const slug = slugFromBinaryBase(stem)
      if (!slug) return
      results.push({
        id: `discovered:${slug}`,
        name: stem,
        description: `Auto-detected ACP executable (${path.basename(fullPath)})`,
        commandPath: fullPath,
        version: probed.version,
        acpArgs: []
      })
    })
  )

  return results.sort((a, b) => a.name.localeCompare(b.name))
}
