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

const WINDOWS_LAUNCHER_NAMES = ['omp.exe', 'omp.cmd', 'omp.bat', 'omp']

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

function resolveOverride(candidatePath: string): string | null {
  let isDirectory = false
  try {
    isDirectory = statSync(candidatePath).isDirectory()
  } catch {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }

  if (!isDirectory) {
    return isFile(candidatePath) ? path.resolve(candidatePath) : null
  }

  return firstExisting([
    path.join(candidatePath, 'omp.exe'),
    path.join(candidatePath, 'omp.cmd'),
    path.join(candidatePath, 'omp.bat'),
    path.join(candidatePath, 'omp'),
    path.join(candidatePath, 'bin', 'omp.exe'),
    path.join(candidatePath, 'bin', 'omp.cmd'),
    path.join(candidatePath, 'bin', 'omp')
  ])
}

function findOnPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const pathValue = getEnv(env, 'PATH')
  if (!pathValue) {
    return null
  }

  const delimiter = platform === 'win32' ? ';' : ':'
  const names = platform === 'win32' ? WINDOWS_LAUNCHER_NAMES : ['omp']

  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) continue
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

  const localAppData =
    getEnv(env, 'LOCALAPPDATA') ??
    (getEnv(env, 'USERPROFILE')
      ? path.join(getEnv(env, 'USERPROFILE') as string, 'AppData', 'Local')
      : undefined)

  if (!localAppData) {
    return null
  }

  const installDir = path.join(localAppData, 'omp')
  return firstExisting([
    path.join(installDir, 'omp.exe'),
    path.join(installDir, 'omp.cmd'),
    path.join(installDir, 'omp.bat'),
    path.join(installDir, 'omp')
  ])
}

async function defaultVersionProbe(launcherPath: string): Promise<string | null> {
  const result = await captureCommand(launcherPath, ['--version'], { timeoutMs: 6000 })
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
    this.versionProbe = options.versionProbe ?? defaultVersionProbe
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
      const resolved = path.resolve(expanded)
      const launcher = resolveOverride(resolved)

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
