import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT_IDS,
  AGENT_PROVIDER_INFO,
  type AgentDetection,
  type AgentSource,
  type AgentStatus
} from '@shared/contracts'
import { captureCommand } from '../process/command'

export interface OmpDetectorOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  versionProbe?: (launcherPath: string) => Promise<string | null>
}

const WINDOWS_LAUNCHER_NAMES = ['omp.exe', 'omp.cmd', 'omp.bat', 'omp.com']
const POSIX_LAUNCHER_NAMES = ['omp']
const UNC_PATH_PATTERN = /^(\\\\|\/\/)/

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

function firstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

function isAbsoluteForPlatform(platform: NodeJS.Platform, value: string): boolean {
  return platform === 'win32'
    ? path.win32.isAbsolute(value)
    : path.posix.isAbsolute(value)
}

function resolveOverride(
  candidatePath: string,
  platform: NodeJS.Platform
): string | null {
  if (UNC_PATH_PATTERN.test(candidatePath)) {
    return null
  }

  let isDirectory = false
  try {
    isDirectory = statSync(candidatePath).isDirectory()
  } catch {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }

  if (!isDirectory) {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }

  const names = platform === 'win32' ? WINDOWS_LAUNCHER_NAMES : POSIX_LAUNCHER_NAMES
  const candidates = names.map((name) => path.join(candidatePath, name))
  for (const directory of [['bin']]) {
    for (const name of names) {
      candidates.push(path.join(candidatePath, ...directory, name))
    }
  }
  return firstExisting(candidates)
}

function findOnPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const pathValue = getEnv(env, 'PATH')
  if (!pathValue) {
    return null
  }

  const delimiter = platform === 'win32' ? ';' : ':'
  const names = platform === 'win32' ? WINDOWS_LAUNCHER_NAMES : POSIX_LAUNCHER_NAMES

  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry || !isAbsoluteForPlatform(platform, entry)) continue
    for (const name of names) {
      const candidate = path.join(entry, name)
      if (isFile(candidate)) {
        return path.resolve(candidate)
      }
    }
  }

  return null
}

function findDefaultInstall(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  if (platform !== 'win32') {
    return null
  }

  const userProfile = getEnv(env, 'USERPROFILE') ?? getEnv(env, 'HOME')
  const localAppData =
    getEnv(env, 'LOCALAPPDATA') ??
    (userProfile ? path.join(userProfile, 'AppData', 'Local') : undefined)
  const appData =
    getEnv(env, 'APPDATA') ??
    (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : undefined)

  const dirs: string[] = []
  if (localAppData) {
    dirs.push(
      path.join(localAppData, 'omp'),
      path.join(localAppData, 'pnpm', 'bin')
    )
  }
  if (appData) {
    dirs.push(path.join(appData, 'npm'))
  }
  if (userProfile) {
    dirs.push(
      path.join(userProfile, '.bun', 'bin'),
      path.join(userProfile, '.local', 'bin')
    )
  }

  const candidates: string[] = []
  for (const dir of dirs) {
    for (const name of WINDOWS_LAUNCHER_NAMES) {
      candidates.push(path.join(dir, name))
    }
  }
  return firstExisting(candidates)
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

async function defaultVersionProbe(
  launcherPath: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  const result = await captureCommand(launcherPath, ['--version'], {
    timeoutMs: 6000,
    env: sanitizedProbeEnv(env)
  })
  if (result.error || result.code !== 0) {
    return null
  }
  const firstLine = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  return firstLine ?? null
}

function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^omp\//i, '')
}

export class OmpDetector {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly versionProbe: (launcherPath: string) => Promise<string | null>

  constructor(options: OmpDetectorOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.versionProbe =
      options.versionProbe ??
      ((launcherPath) => defaultVersionProbe(launcherPath, this.env))
  }

  async detect(overridePath: string): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString()
    const base = {
      id: AGENT_IDS.omp,
      name: AGENT_PROVIDER_INFO[AGENT_IDS.omp].name,
      checkedAt
    }

    const override = overridePath.trim()
    if (override) {
      const expanded = expandEnv(override, this.env)
      const trimmedExpanded = expanded.trim()
      const isUnc = UNC_PATH_PATTERN.test(trimmedExpanded)
      const resolved = isUnc ? trimmedExpanded : path.resolve(expanded)
      const launcher = isUnc ? null : resolveOverride(resolved, this.platform)

      if (!launcher) {
        return {
          ...base,
          status: 'invalid',
          source: 'override',
          commandPath: resolved,
          version: null,
          message:
            'No omp launcher was found at the custom path. Select omp.exe or the omp install folder.'
        }
      }

      return this.finishDetection(launcher, 'override', base)
    }

    const pathLauncher = findOnPath(this.env, this.platform)
    if (pathLauncher) {
      return this.finishDetection(pathLauncher, 'path', base)
    }

    const defaultLauncher = findDefaultInstall(this.env, this.platform)
    if (defaultLauncher) {
      return this.finishDetection(defaultLauncher, 'default', base)
    }

    return {
      ...base,
      status: 'not-found',
      source: 'none',
      commandPath: null,
      version: null,
      message: 'omp was not found. Install omp or set a custom launcher path.'
    }
  }

  private async finishDetection(
    launcherPath: string,
    source: AgentSource,
    base: Pick<AgentDetection, 'id' | 'name' | 'checkedAt'>
  ): Promise<AgentDetection> {
    const rawVersion = await this.versionProbe(launcherPath)
    const version = rawVersion ? normalizeVersion(rawVersion) : null
    const status: AgentStatus = version ? 'ready' : 'error'
    return {
      ...base,
      status,
      source,
      commandPath: launcherPath,
      version,
      message: version
        ? null
        : 'Found an omp launcher but could not read its version. The installation may be incomplete.'
    }
  }
}
