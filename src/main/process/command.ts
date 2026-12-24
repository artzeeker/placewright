import { spawn } from 'node:child_process'
import path from 'node:path'

export interface CommandInvocation {
  file: string
  args: string[]
  windowsVerbatimArguments?: boolean
  display: string
}

export interface CommandCaptureResult {
  code: number | null
  stdout: string
  stderr: string
  error: Error | null
}

const MAX_CAPTURE_CHARS = 32768

export function quoteForCmd(argument: string): string {
  if (argument === '') {
    return '""'
  }
  if (/[\0"\r\n%!]/.test(argument)) {
    throw new Error('Unsupported character in command argument.')
  }
  if (/\\$/.test(argument)) {
    throw new Error('Unsupported trailing backslash in command argument.')
  }
  if (/[\s&|<>^()=,;]/.test(argument)) {
    return `"${argument}"`
  }
  return argument
}

function resolveCmdExe(): string {
  const fallback = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'cmd.exe'
  )
  for (const candidate of [process.env.ComSpec, process.env.COMSPEC]) {
    if (
      candidate &&
      path.isAbsolute(candidate) &&
      !/["%!\r\n\0]/.test(candidate) &&
      /(?:^|[\\/])cmd(?:\.exe)?$/i.test(candidate)
    ) {
      return candidate
    }
  }
  return fallback
}

/**
 * Builds a child-process invocation. On Windows, batch launchers such as
 * `dsh.cmd` must be started through cmd.exe; the quoted outer form
 * `""C:\path\dsh.cmd" args"` is the form verified against DeepSeek Harness.
 */
export function buildCommandInvocation(commandPath: string, args: string[] = []): CommandInvocation {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(commandPath)) {
    if (/[\0%!"\r\n]/.test(commandPath)) {
      throw new Error('Unsupported character in command path.')
    }

    const commandLine =
      args.length > 0
        ? `""${commandPath}" ${args.map(quoteForCmd).join(' ')}"`
        : `""${commandPath}""`

    return {
      file: resolveCmdExe(),
      args: ['/d', '/s', '/c', commandLine],
      windowsVerbatimArguments: true,
      display: [commandPath, ...args].join(' ')
    }
  }

  return {
    file: commandPath,
    args: [...args],
    display: [commandPath, ...args].join(' ')
  }
}

export function captureCommand(
  commandPath: string,
  args: string[],
  options: {
    timeoutMs?: number
    cwd?: string
    env?: NodeJS.ProcessEnv
    input?: string
    maxOutputChars?: number
  } = {}
): Promise<CommandCaptureResult> {
  const timeoutMs = options.timeoutMs ?? 5000
  const maxOutputChars = options.maxOutputChars ?? MAX_CAPTURE_CHARS

  return new Promise((resolve) => {
    let invocation: CommandInvocation
    try {
      invocation = buildCommandInvocation(commandPath, args)
    } catch (error) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        error: error instanceof Error ? error : new Error(String(error))
      })
      return
    }

    const child = spawn(invocation.file, invocation.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (result: CommandCaptureResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      if (process.platform === 'win32' && child.pid) {
        try {
          const killer = spawn(
            'taskkill',
            ['/PID', String(child.pid), '/T', '/F'],
            {
              stdio: 'ignore',
              windowsHide: true
            }
          )
          killer.once('error', () => {
            try {
              child.kill()
            } catch {
              // The child may already have exited.
            }
          })
          killer.unref?.()
        } catch {
          try {
            child.kill()
          } catch {
            // The child may already have exited.
          }
        }
      } else {
        try {
          child.kill()
        } catch {
          // The child may already have exited.
        }
      }
      finish({
        code: null,
        stdout,
        stderr,
        error: new Error(`Timed out after ${timeoutMs}ms.`)
      })
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout = `${stdout}${chunk}`.slice(-maxOutputChars)
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-maxOutputChars)
    })

    child.stdin?.on('error', () => undefined)
    if (options.input !== undefined) {
      child.stdin?.end(options.input)
    }

    child.once('error', (error) => {
      finish({ code: null, stdout, stderr, error })
    })

    child.once('close', (code) => {
      finish({ code, stdout, stderr, error: null })
    })
  })
}
