import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { buildCommandInvocation } from '../process/command'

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

function findOnPath(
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

export function resolveGitExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  explicitPath?: string | null
): string | null {
  if (explicitPath && explicitPath.trim()) {
    return path.resolve(explicitPath.trim())
  }
  const names =
    platform === 'win32'
      ? ['git.exe', 'git.cmd', 'git.bat', 'git']
      : ['git']
  const onPath = findOnPath(env, platform, names)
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
  return findInDirs(
    [
      path.join(programFiles, 'Git'),
      path.join(programFilesX86, 'Git'),
      localAppData ? path.join(localAppData, 'Programs', 'Git') : ''
    ],
    ['cmd/git.exe', 'bin/git.exe', 'git.exe']
  )
}

export function resolveGhExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  explicitPath?: string | null
): string | null {
  if (explicitPath && explicitPath.trim()) {
    return path.resolve(explicitPath.trim())
  }
  const names =
    platform === 'win32' ? ['gh.exe', 'gh.cmd', 'gh.bat', 'gh'] : ['gh']
  const onPath = findOnPath(env, platform, names)
  if (onPath) {
    return onPath
  }
  if (platform !== 'win32') {
    return null
  }
  const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files'
  const localAppData = envValue(env, 'LOCALAPPDATA') ?? ''
  return findInDirs(
    [
      path.join(programFiles, 'GitHub CLI'),
      localAppData ? path.join(localAppData, 'Programs', 'GitHub CLI') : ''
    ],
    ['gh.exe']
  )
}

/**
 * Runs an executable directly (never through a shell) with piped stdio,
 * bounded output capture, optional stdin, and a timeout that terminates the
 * child process. Git and gh invocations pass explicit argument arrays.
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
    let outputTruncated = false
    let timedOut = false
    let settled = false

    const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) }
    delete env.ELECTRON_RUN_AS_NODE

    let invocation
    try {
      invocation = buildCommandInvocation(commandPath, args)
    } catch (error) {
      resolve({
        code: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        outputTruncated: false
      })
      return
    }

    let child: ReturnType<typeof spawn>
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
        outputTruncated: false
      })
      return
    }

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut, outputTruncated })
    }

    const kill = (): void => {
      if (child.exitCode !== null) return
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(
          'taskkill',
          ['/PID', String(child.pid), '/T', '/F'],
          { stdio: 'ignore', windowsHide: true }
        )
        killer.on('error', () => undefined)
      } else {
        child.kill('SIGKILL')
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)

    const append = (target: 'stdout' | 'stderr', chunk: string): void => {
      const current = target === 'stdout' ? stdout : stderr
      if (current.length >= maxOutputChars) {
        outputTruncated = true
        return
      }
      const next = current + chunk
      const clipped = next.length > maxOutputChars ? next.slice(0, maxOutputChars) : next
      if (clipped.length < next.length) {
        outputTruncated = true
      }
      if (target === 'stdout') stdout = clipped
      else stderr = clipped
    }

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
