import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT_IDS,
  type AgentDetection,
  type AgentSource,
  type AgentStatus
} from '@shared/contracts'
import { captureCommand } from '../process/command'

export interface DeepSeekHarnessDetectorOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  versionProbe?: (launcherPath: string) => Promise<string | null>
}

const WINDOWS_LAUNCHER_NAMES = ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh']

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
    path.join(candidatePath, 'dsh.cmd'),
    path.join(candidatePath, 'dsh.exe'),
    path.join(candidatePath, 'dsh'),
    path.join(candidatePath, 'bin', 'dsh.cmd'),
    path.join(candidatePath, 'runtime', 'cli', 'bin', 'dsh.cmd'),
    path.join(candidatePath, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
  ])
}

function findOnPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const pathValue = getEnv(env, 'PATH')
  if (!pathValue) {
    return null
  }

  const delimiter = platform === 'win32' ? ';' : ':'
  const names = platform === 'win32' ? WINDOWS_LAUNCHER_NAMES : ['dsh']

  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) {
      continue
    }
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

  const candidates: string[] = []
  const localAppData = getEnv(env, 'LOCALAPPDATA')
  const programFiles = getEnv(env, 'ProgramFiles')

  const relative = ['resources', 'runtime', 'cli', 'bin', 'dsh.cmd']
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'Programs', 'DeepSeek Harness', ...relative),
      path.join(localAppData, 'DeepSeek Harness', ...relative)
    )
  }
  if (programFiles) {
    candidates.push(path.join(programFiles, 'DeepSeek Harness', ...relative))
  }

  return firstExisting(candidates)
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

export class DeepSeekHarnessDetector {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly versionProbe: (launcherPath: string) => Promise<string | null>

  constructor(options: DeepSeekHarnessDetectorOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.versionProbe = options.versionProbe ?? defaultVersionProbe
  }

  async detect(overridePath: string): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString()
    const base = {
      id: AGENT_IDS.deepseekHarness,
      name: 'DeepSeek Harness',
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
            'No DeepSeek Harness launcher was found at the custom path. Select dsh.cmd or the DeepSeek Harness install folder.'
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
      message: 'DeepSeek Harness was not found. Install it or set a custom launcher path.'
    }
  }

  private async finishDetection(
    launcherPath: string,
    source: AgentSource,
    base: Pick<AgentDetection, 'id' | 'name' | 'checkedAt'>
  ): Promise<AgentDetection> {
    const version = await this.versionProbe(launcherPath)
    const status: AgentStatus = version ? 'ready' : 'error'
    return {
      ...base,
      status,
      source,
      commandPath: launcherPath,
      version,
      message: version
        ? null
        : 'Found a DeepSeek Harness launcher but could not read its version. The installation may be incomplete.'
    }
  }
}
