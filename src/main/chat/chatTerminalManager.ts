import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type {
  ChatBackgroundCommandStatus,
  ChatBackgroundCommandView
} from '@shared/contracts'
import { redactText, type Logger } from '../logging/logger'
import { buildCommandInvocation, type CommandInvocation } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'

const MAX_TERMINALS_PER_SESSION = 16
const DEFAULT_OUTPUT_BYTE_LIMIT = 256 * 1024
const MAX_OUTPUT_BYTE_LIMIT = 512 * 1024
const EMIT_THROTTLE_MS = 120
const MAX_COMPLETED_COMMANDS_PER_SESSION = 8

export interface ChatTerminalCreateInput {
  sessionId: string
  projectRoot: string
  command: string
  args?: string[]
  env?: Array<{ name: string; value: string }>
  cwd?: string | null
  outputByteLimit?: number | null
  source: 'acp-terminal' | 'direct-api'
  shell?: boolean
}

export interface ChatTerminalExitStatus {
  exitCode: number | null
  signal: string | null
}

interface TerminalEntry {
  id: string
  processId: string
  sessionId: string
  command: string
  args: string[]
  cwd: string
  source: 'acp-terminal' | 'direct-api'
  status: ChatBackgroundCommandStatus
  startedAt: string
  startedAtMs: number
  finishedAt: string | null
  exitCode: number | null
  signal: string | null
  outputChunks: Buffer[]
  outputBytes: number
  outputByteLimit: number
  truncated: boolean
  released: boolean
  exitPromise: Promise<ChatTerminalExitStatus>
  resolveExit: (status: ChatTerminalExitStatus) => void
  exitResolved: boolean
}

export interface ChatTerminalManagerOptions {
  supervisor: ProcessSupervisor
  logger?: Logger
  onSessionCommandsChanged?: (
    sessionId: string,
    commands: ChatBackgroundCommandView[]
  ) => void
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const sep = process.platform === 'win32' ? '\\' : '/'
  const trimmedRoot =
    normRoot.length > 1 && normRoot.endsWith(sep) ? normRoot.slice(0, -1) : normRoot
  return normCandidate === trimmedRoot || normCandidate.startsWith(`${trimmedRoot}${sep}`)
}

export function resolveSafeTerminalCwd(
  projectRoot: string,
  requestedCwd?: string | null
): string {
  const absRoot = path.resolve(projectRoot)
  if (!requestedCwd || !requestedCwd.trim()) {
    return absRoot
  }
  const raw = requestedCwd.trim()
  if (raw.includes('\0')) {
    throw new Error('Terminal working directory contains invalid characters.')
  }
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(absRoot, raw)
  if (!isPathInsideRoot(resolved, absRoot)) {
    throw new Error(`Terminal working directory escapes project root: ${raw}`)
  }
  return resolved
}

function shouldUseShell(command: string, args: string[] | undefined, forceShell?: boolean): boolean {
  if (forceShell) {
    return true
  }
  if (args !== undefined && args.length > 0) {
    return false
  }
  if (/[\s|&;<>()$`]/.test(command) && !existsSync(command)) {
    return true
  }
  return false
}

function buildShellInvocation(command: string): CommandInvocation {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe'
    return {
      file: comspec,
      args: ['/d', '/s', '/c', `"${command}"`],
      display: command,
      windowsVerbatimArguments: true
    }
  }
  return {
    file: '/bin/sh',
    args: ['-c', command],
    display: command
  }
}

export class ChatTerminalManager {
  private readonly entries = new Map<string, Map<string, TerminalEntry>>()
  private readonly emitTimers = new Map<string, NodeJS.Timeout>()

  constructor(private readonly options: ChatTerminalManagerOptions) {}

  create(input: ChatTerminalCreateInput): { terminalId: string } {
    const command = typeof input.command === 'string' ? input.command.trim() : ''
    if (!command || command.includes('\0')) {
      throw new Error('Command cannot be empty or contain null bytes.')
    }
    const args = Array.isArray(input.args)
      ? input.args.map((arg) => String(arg)).filter((arg) => !arg.includes('\0'))
      : []
    const cwd = resolveSafeTerminalCwd(input.projectRoot, input.cwd)

    let sessionMap = this.entries.get(input.sessionId)
    if (!sessionMap) {
      sessionMap = new Map()
      this.entries.set(input.sessionId, sessionMap)
    }

    const runningCount = [...sessionMap.values()].filter((e) => e.status === 'running').length
    if (runningCount >= MAX_TERMINALS_PER_SESSION) {
      throw new Error(
        `Too many running background commands in this chat (limit ${MAX_TERMINALS_PER_SESSION}).`
      )
    }
    this.pruneOldCompleted(sessionMap)

    const limitRaw =
      typeof input.outputByteLimit === 'number' && Number.isFinite(input.outputByteLimit)
        ? Math.floor(input.outputByteLimit)
        : DEFAULT_OUTPUT_BYTE_LIMIT
    const outputByteLimit = Math.min(Math.max(limitRaw, 1024), MAX_OUTPUT_BYTE_LIMIT)

    const terminalId = `term-${randomUUID().slice(0, 8)}`
    const processId = `chat-term-${input.sessionId}-${terminalId}`

    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    if (Array.isArray(input.env)) {
      for (const pair of input.env) {
        if (
          pair &&
          typeof pair.name === 'string' &&
          pair.name &&
          !pair.name.includes('\0') &&
          typeof pair.value === 'string'
        ) {
          env[pair.name] = pair.value
        }
      }
    }

    const invocation = shouldUseShell(command, input.args, input.shell)
      ? buildShellInvocation(command)
      : buildCommandInvocation(command, args)

    let resolveExit!: (status: ChatTerminalExitStatus) => void
    const exitPromise = new Promise<ChatTerminalExitStatus>((resolve) => {
      resolveExit = resolve
    })

    const startedAtMs = Date.now()
    const entry: TerminalEntry = {
      id: terminalId,
      processId,
      sessionId: input.sessionId,
      command,
      args,
      cwd,
      source: input.source,
      status: 'running',
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      finishedAt: null,
      exitCode: null,
      signal: null,
      outputChunks: [],
      outputBytes: 0,
      outputByteLimit,
      truncated: false,
      released: false,
      exitPromise,
      resolveExit,
      exitResolved: false
    }

    sessionMap.set(terminalId, entry)

    const child = this.options.supervisor.spawn(processId, invocation, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    const onChunk = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      if (buf.length === 0) {
        return
      }
      this.appendOutput(entry, buf)
      this.scheduleEmit(input.sessionId)
    }

    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)

    const finalize = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (entry.exitResolved) {
        return
      }
      entry.exitResolved = true
      entry.exitCode = code
      entry.signal = signal ?? null
      entry.finishedAt = new Date().toISOString()
      if (entry.status === 'running') {
        entry.status = 'exited'
      }
      entry.resolveExit({ exitCode: entry.exitCode, signal: entry.signal })
      if (entry.released && entry.source === 'acp-terminal') {
        this.entries.get(entry.sessionId)?.delete(entry.id)
      }
      this.emitNow(input.sessionId)
    }

    child.once('exit', (code, signal) => finalize(code, signal))
    child.once('error', (error) => {
      this.appendOutput(entry, Buffer.from(`\n${error.message}\n`, 'utf8'))
      finalize(1, null)
    })

    this.emitNow(input.sessionId)
    return { terminalId }
  }

  getOutput(
    sessionId: string,
    terminalId: string
  ): {
    output: string
    truncated: boolean
    exitStatus: ChatTerminalExitStatus | null
  } {
    const entry = this.requireEntry(sessionId, terminalId)
    return {
      output: this.readOutput(entry),
      truncated: entry.truncated,
      exitStatus: entry.exitResolved
        ? { exitCode: entry.exitCode, signal: entry.signal }
        : null
    }
  }

  async waitForExit(
    sessionId: string,
    terminalId: string,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<ChatTerminalExitStatus> {
    const entry = this.requireEntry(sessionId, terminalId)
    if (entry.exitResolved) {
      return { exitCode: entry.exitCode, signal: entry.signal }
    }
    return new Promise<ChatTerminalExitStatus>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        if (settled) return
        settled = true
        cleanup()
        const err = new Error('Wait for terminal exit was aborted.')
        err.name = 'AbortError'
        reject(err)
      }
      const timer =
        typeof timeoutMs === 'number' && timeoutMs > 0
          ? setTimeout(() => {
              if (settled) return
              settled = true
              cleanup()
              reject(new Error('TIMED_OUT'))
            }, timeoutMs)
          : null
      timer?.unref?.()

      if (signal) {
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      void entry.exitPromise.then((status) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(status)
      })
    })
  }

  async kill(sessionId: string, terminalId: string): Promise<void> {
    const entry = this.entries.get(sessionId)?.get(terminalId)
    if (!entry) {
      throw new Error('Background command not found.')
    }
    if (entry.status !== 'running') {
      return
    }
    entry.status = 'killed'
    try {
      await this.options.supervisor.terminate(entry.processId)
    } catch (error) {
      this.options.logger?.warn('Failed to terminate background command', {
        sessionId,
        terminalId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    if (!entry.exitResolved) {
      entry.exitResolved = true
      entry.finishedAt = new Date().toISOString()
      entry.signal = entry.signal ?? 'SIGTERM'
      entry.resolveExit({ exitCode: entry.exitCode, signal: entry.signal })
    }
    this.emitNow(sessionId)
  }

  async release(sessionId: string, terminalId: string): Promise<void> {
    const sessionMap = this.entries.get(sessionId)
    const entry = sessionMap?.get(terminalId)
    if (!entry || !sessionMap) {
      return
    }
    entry.released = true
    if (entry.status === 'running') {
      await this.kill(sessionId, terminalId)
    }
    if (entry.source === 'acp-terminal') {
      sessionMap.delete(terminalId)
      if (sessionMap.size === 0) {
        this.entries.delete(sessionId)
      }
      this.emitNow(sessionId)
    }
  }

  dismiss(sessionId: string, commandId: string): void {
    const sessionMap = this.entries.get(sessionId)
    const entry = sessionMap?.get(commandId)
    if (!entry || !sessionMap) {
      return
    }
    if (entry.status === 'running') {
      throw new Error('Stop the command before dismissing it.')
    }
    sessionMap.delete(commandId)
    if (sessionMap.size === 0) {
      this.entries.delete(sessionId)
    }
    this.emitNow(sessionId)
  }

  list(sessionId: string): ChatBackgroundCommandView[] {
    const sessionMap = this.entries.get(sessionId)
    if (!sessionMap || sessionMap.size === 0) {
      return []
    }
    return [...sessionMap.values()]
      .sort((left, right) => {
        const leftRunning = left.status === 'running' ? 1 : 0
        const rightRunning = right.status === 'running' ? 1 : 0
        if (leftRunning !== rightRunning) {
          return rightRunning - leftRunning
        }
        return right.startedAtMs - left.startedAtMs
      })
      .map((entry) => this.toView(entry))
  }

  async disposeSession(sessionId: string): Promise<void> {
    this.clearEmitTimer(sessionId)
    const sessionMap = this.entries.get(sessionId)
    if (!sessionMap) {
      return
    }
    this.entries.delete(sessionId)
    const all = [...sessionMap.values()]
    await Promise.all(
      all.map(async (entry) => {
        entry.released = true
        if (entry.status === 'running') {
          entry.status = 'killed'
          await this.options.supervisor.terminate(entry.processId).catch(() => undefined)
        }
        if (!entry.exitResolved) {
          entry.exitResolved = true
          entry.finishedAt = new Date().toISOString()
          entry.resolveExit({ exitCode: entry.exitCode, signal: entry.signal })
        }
      })
    )
    this.options.onSessionCommandsChanged?.(sessionId, [])
  }

  async disposeAll(): Promise<void> {
    const ids = [...this.entries.keys()]
    await Promise.all(ids.map((id) => this.disposeSession(id)))
  }

  private requireEntry(sessionId: string, terminalId: string): TerminalEntry {
    const entry = this.entries.get(sessionId)?.get(terminalId)
    if (!entry) {
      throw new Error(`Terminal not found: ${terminalId}`)
    }
    return entry
  }

  private appendOutput(entry: TerminalEntry, chunk: Buffer): void {
    entry.outputChunks.push(chunk)
    entry.outputBytes += chunk.length
    if (entry.outputBytes <= entry.outputByteLimit) {
      return
    }
    entry.truncated = true
    let overflow = entry.outputBytes - entry.outputByteLimit
    while (overflow > 0 && entry.outputChunks.length > 0) {
      const head = entry.outputChunks[0]
      if (head.length <= overflow) {
        entry.outputChunks.shift()
        entry.outputBytes -= head.length
        overflow -= head.length
      } else {
        entry.outputChunks[0] = head.subarray(overflow)
        entry.outputBytes -= overflow
        overflow = 0
      }
    }
  }

  private readOutput(entry: TerminalEntry): string {
    if (entry.outputChunks.length === 0) {
      return ''
    }
    const raw = Buffer.concat(entry.outputChunks).toString('utf8')
    return redactText(raw)
  }

  private pruneOldCompleted(sessionMap: Map<string, TerminalEntry>): void {
    const completed = [...sessionMap.values()]
      .filter((entry) => entry.status !== 'running')
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
    while (completed.length >= MAX_COMPLETED_COMMANDS_PER_SESSION) {
      const oldest = completed.shift()
      if (oldest) {
        sessionMap.delete(oldest.id)
      }
    }
  }

  private toView(entry: TerminalEntry): ChatBackgroundCommandView {
    return {
      id: entry.id,
      sessionId: entry.sessionId,
      command: entry.command,
      args: [...entry.args],
      cwd: entry.cwd,
      source: entry.source,
      status: entry.status,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      exitCode: entry.exitCode,
      signal: entry.signal,
      output: this.readOutput(entry),
      truncated: entry.truncated
    }
  }

  private scheduleEmit(sessionId: string): void {
    if (!this.options.onSessionCommandsChanged || this.emitTimers.has(sessionId)) {
      return
    }
    const timer = setTimeout(() => {
      this.emitTimers.delete(sessionId)
      this.options.onSessionCommandsChanged?.(sessionId, this.list(sessionId))
    }, EMIT_THROTTLE_MS)
    timer.unref?.()
    this.emitTimers.set(sessionId, timer)
  }

  private emitNow(sessionId: string): void {
    this.clearEmitTimer(sessionId)
    this.options.onSessionCommandsChanged?.(sessionId, this.list(sessionId))
  }

  private clearEmitTimer(sessionId: string): void {
    const timer = this.emitTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.emitTimers.delete(sessionId)
    }
  }
}
