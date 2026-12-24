import { spawn } from 'node:child_process'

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

function quoteForCmd(argument: string): string {
  if (argument === '') {
    return '""'
  }
  if (/["\r\n]/.test(argument)) {
    throw new Error('Unsupported character in command argument.')
  }
  if (/[\s&|<>^()%!]/.test(argument)) {
    return `"${argument}"`
  }
  return argument
}

/**
 * Builds a child-process invocation. On Windows, batch launchers such as
 * `dsh.cmd` must be started through cmd.exe; the quoted outer form
 * `""C:\path\dsh.cmd" args"` is the form verified against DeepSeek Harness.
 */
export function buildCommandInvocation(commandPath: string, args: string[] = []): CommandInvocation {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(commandPath)) {
    if (/["\r\n]/.test(commandPath)) {
      throw new Error('Unsupported character in command path.')
    }

    const commandLine =
      args.length > 0
        ? `""${commandPath}" ${args.map(quoteForCmd).join(' ')}"`
        : `""${commandPath}""`

    return {
      file: process.env.ComSpec || 'cmd.exe',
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
  options: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<CommandCaptureResult> {
  const timeoutMs = options.timeoutMs ?? 5000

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
      stdio: ['ignore', 'pipe', 'pipe'],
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
      child.kill()
      finish({
        code: null,
        stdout,
        stderr,
        error: new Error(`Timed out after ${timeoutMs}ms.`)
      })
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout = `${stdout}${chunk}`.slice(-8192)
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-8192)
    })

    child.once('error', (error) => {
      finish({ code: null, stdout, stderr, error })
    })

    child.once('close', (code) => {
      finish({ code, stdout, stderr, error: null })
    })
  })
}
