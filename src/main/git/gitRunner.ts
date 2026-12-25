import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  buildCommandInvocation,
  type CommandInvocation
} from '../process/command'
import {
  managedGhCandidates,
  managedGitCandidates
} from '../setup/managedPaths'

export interface ExecOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  input?: string
  maxOutputChars?: number
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  outputTruncated: boolean
  stdoutTruncated: boolean
  stderrTruncated: boolean
}

const GIT_PATH_ENV = 'PLACEWRIGHT_GIT_PATH'
const GH_PATH_ENV = 'PLACEWRIGHT_GH_PATH'
const HARD_TIMEOUT_FALLBACK_MS = 2000
const ACTIVE_PROCESS_SHUTDOWN_TIMEOUT_MS = 1500

interface ActiveProcessHandle {
  terminate: () => void
  forceFinish: () => void
  done: Promise<void>
}

const activeProcesses = new Set<ActiveProcessHandle>()

/**
 * Terminates any in-flight `git`/`gh` child processes (used on app quit).
 * Children are killed as process trees on Windows and the returned promise
 * settles once they exit or a short grace period elapses.
 */
export async function terminateActiveExecProcesses(
  timeoutMs: number = ACTIVE_PROCESS_SHUTDOWN_TIMEOUT_MS
): Promise<void> {
  const handles = [...activeProcesses]
  if (handles.length === 0) {
    return
  }
  for (const handle of handles) {
    try {
      handle.terminate()
    } catch {
      // Ignore termination failures; fallback below forces settlement.
    }
  }

  let timer: NodeJS.Timeout | null = null
  const allDone = Promise.all(
    handles.map((handle) => handle.done.catch(() => undefined))
  ).then(() => undefined)
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  await Promise.race([allDone, timedOut])
  if (timer) {
    clearTimeout(timer)
  }
  for (const handle of handles) {
    try {
      handle.forceFinish()
    } catch {
      // Ignore forced settlement failures.
    }
  }
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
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

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function findNamesOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  names: string[]
): string | null {
  const pathValue = envValue(env, 'PATH')
  if (!pathValue) {
    return null
  }
  const delimiter = platform === 'win32' ? ';' : ':'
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

/**
 * Searches PATH in passes. On Windows, `.exe` candidates are resolved before
 * script shims (`.cmd`/`.bat`), which would otherwise run through cmd.exe.
 */
function findOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  nameGroups: string[][]
): string | null {
  for (const names of nameGroups) {
    const found = findNamesOnPath(env, platform, names)
    if (found) {
      return found
    }
  }
  return null
}

function findInDirs(directories: string[], relativeCandidates: string[]): string | null {
  for (const directory of directories) {
    if (!directory) continue
    for (const relative of relativeCandidates) {
      const candidate = path.join(directory, ...relative.split('/'))
      if (isFile(candidate)) {
        return path.resolve(candidate)
      }
    }
  }
  return null
}

function resolveOverridePath(
  env: NodeJS.ProcessEnv,
  envName: string,
  explicitPath?: string | null
): string | null {
  const explicit = explicitPath?.trim()
  if (explicit) {
    return path.resolve(explicit)
  }
  const fromEnv = envValue(env, envName)?.trim()
  if (fromEnv) {
    return path.resolve(fromEnv)
  }
  return null
}

export function resolveGitExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  explicitPath?: string | null
): string | null {
  const override = resolveOverridePath(env, GIT_PATH_ENV, explicitPath)
  if (override) {
    return override
  }
  const nameGroups =
    platform === 'win32'
      ? [['git.exe'], ['git.cmd', 'git.bat', 'git']]
      : [['git']]
  const onPath = findOnPath(env, platform, nameGroups)
  if (onPath) {
    return onPath
  }
  if (platform !== 'win32') {
    return null
  }
  const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files'
  const programFilesX86 =
    envValue(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)'
  const localAppData = envValue(env, 'LOCALAPPDATA') ?? ''
  const systemFound = findInDirs(
    [
      path.join(programFiles, 'Git'),
      path.join(programFilesX86, 'Git'),
      localAppData ? path.join(localAppData, 'Programs', 'Git') : ''
    ],
    ['cmd/git.exe', 'bin/git.exe', 'git.exe']
  )
  if (systemFound) {
    return systemFound
  }
  for (const candidate of managedGitCandidates(env, platform)) {
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

export function resolveGhExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  explicitPath?: string | null
): string | null {
  const override = resolveOverridePath(env, GH_PATH_ENV, explicitPath)
  if (override) {
    return override
  }
  const nameGroups =
    platform === 'win32'
      ? [['gh.exe'], ['gh.cmd', 'gh.bat', 'gh']]
      : [['gh']]
  const onPath = findOnPath(env, platform, nameGroups)
  if (onPath) {
    return onPath
  }
  if (platform !== 'win32') {
    return null
  }
  const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files'
  const localAppData = envValue(env, 'LOCALAPPDATA') ?? ''
  const systemFound = findInDirs(
    [
      path.join(programFiles, 'GitHub CLI'),
      localAppData ? path.join(localAppData, 'Programs', 'GitHub CLI') : ''
    ],
    ['gh.exe']
  )
  if (systemFound) {
    return systemFound
  }
  for (const candidate of managedGhCandidates(env, platform)) {
    if (isFile(candidate)) {
      return path.resolve(candidate)
    }
  }
  return null
}

/**
 * Copies the environment and normalizes Windows' case-insensitive keys:
 * duplicate spellings collapse to a single entry and ELECTRON_RUN_AS_NODE is
 * always removed so child Electron processes cannot behave as Node by accident.
 */
function prepareEnvironment(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  const seen = new Map<string, string>()
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (lower === 'electron_run_as_node') continue
    if (platform === 'win32') {
      const previous = seen.get(lower)
      if (previous !== undefined && previous !== key) {
        delete result[previous]
      }
      seen.set(lower, key)
    }
    result[key] = value
  }
  return result
}

/**
 * Runs an executable directly (never through a shell) with piped stdio,
 * bounded output capture, optional stdin, and a timeout that terminates the
 * child process tree with a hard fallback so timeouts can never hang.
 */
export function execFileCapture(
  commandPath: string,
  args: string[],
  options: ExecOptions = {}
): Promise<ExecResult> {
  const timeoutMs = options.timeoutMs ?? 20_000
  const maxOutputChars = options.maxOutputChars ?? 2_000_000

  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let stdoutTruncated = false
    let stderrTruncated = false
    let timedOut = false
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let fallbackTimer: NodeJS.Timeout | null = null
    let handle: ActiveProcessHandle | null = null

    const env = prepareEnvironment(options.env ?? process.env, process.platform)

    let invocation: CommandInvocation
    try {
      if (/\.(?:mjs|cjs|js)$/i.test(commandPath)) {
        if (process.versions.electron) {
          env.ELECTRON_RUN_AS_NODE = '1'
        }
        invocation = {
          file: process.execPath,
          args: [commandPath, ...args],
          display: [commandPath, ...args].join(' ')
        }
      } else {
        invocation = buildCommandInvocation(commandPath, args)
      }
    } catch (error) {
      resolve({
        code: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        outputTruncated: false,
        stdoutTruncated: false,
        stderrTruncated: false
      })
      return
    }

    let child: ChildProcess
    try {
      child = spawn(invocation.file, invocation.args, {
        cwd: options.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments
      })
    } catch (error) {
      resolve({
        code: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        outputTruncated: false,
        stdoutTruncated: false,
        stderrTruncated: false
      })
      return
    }

    const destroyStreams = (): void => {
      try {
        child.stdin?.destroy()
      } catch {
        // Ignore stream teardown failures.
      }
      try {
        child.stdout?.destroy()
      } catch {
        // Ignore stream teardown failures.
      }
      try {
        child.stderr?.destroy()
      } catch {
        // Ignore stream teardown failures.
      }
    }

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (fallbackTimer) clearTimeout(fallbackTimer)
      if (handle) {
        activeProcesses.delete(handle)
      }
      resolveDone()
      resolve({
        code,
        stdout,
        stderr,
        timedOut,
        outputTruncated: stdoutTruncated || stderrTruncated,
        stdoutTruncated,
        stderrTruncated
      })
    }

    let resolveDone!: () => void
    const done = new Promise<void>((resolvePromise) => {
      resolveDone = resolvePromise
    })

    const forceKillChild = (): void => {
      if (child.exitCode !== null) return
      try {
        child.kill()
      } catch {
        // The process may already have exited.
      }
    }

    const killTree = (): void => {
      if (child.exitCode !== null) return
      if (process.platform === 'win32' && child.pid) {
        let fallbackUsed = false
        const fallback = (): void => {
          if (fallbackUsed) return
          fallbackUsed = true
          forceKillChild()
        }
        try {
          const killer = spawn(
            'taskkill',
            ['/PID', String(child.pid), '/T', '/F'],
            { stdio: 'ignore', windowsHide: true }
          )
          killer.once('error', fallback)
          killer.once('exit', (code) => {
            if (code !== 0) fallback()
          })
        } catch {
          fallback()
        }
      } else {
        try {
          child.kill('SIGKILL')
        } catch {
          // The process may already have exited.
        }
      }
    }

    handle = {
      terminate: killTree,
      forceFinish: () => {
        timedOut = true
        destroyStreams()
        finish(null)
      },
      done
    }
    activeProcesses.add(handle)

    const append = (target: 'stdout' | 'stderr', chunk: string): void => {
      const current = target === 'stdout' ? stdout : stderr
      if (current.length >= maxOutputChars) {
        if (target === 'stdout') stdoutTruncated = true
        else stderrTruncated = true
        return
      }
      const next = current + chunk
      if (next.length > maxOutputChars) {
        if (target === 'stdout') {
          stdout = next.slice(0, maxOutputChars)
          stdoutTruncated = true
        } else {
          stderr = next.slice(0, maxOutputChars)
          stderrTruncated = true
        }
      } else if (target === 'stdout') {
        stdout = next
      } else {
        stderr = next
      }
    }

    timer = setTimeout(() => {
      timedOut = true
      killTree()
      fallbackTimer = setTimeout(() => {
        killTree()
        destroyStreams()
        finish(null)
      }, HARD_TIMEOUT_FALLBACK_MS)
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => append('stdout', chunk))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => append('stderr', chunk))

    child.stdin?.on('error', () => undefined)
    if (options.input !== undefined) {
      child.stdin?.end(options.input)
    } else {
      child.stdin?.end()
    }

    child.once('error', (error) => {
      stderr = `${stderr}${error.message}`
      finish(null)
    })
    child.once('close', (code) => finish(code))
  })
}
