import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import type { Logger } from '../logging/logger'
import { buildCommandInvocation, type CommandInvocation } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'

export interface McpToolDefinition {
  name: string
  description?: string
  inputSchema?: unknown
}

export interface McpCallToolResult {
  content?: Array<{
    type?: string
    text?: string
    data?: string
    mimeType?: string
    resource?: {
      uri?: string
      mimeType?: string
      blob?: string
      text?: string
    }
  }>
  structuredContent?: unknown
  isError?: boolean
  [key: string]: unknown
}

export interface StudioMcpClientOptions {
  commandPath: string
  args?: string[]
  env?: NodeJS.ProcessEnv
  clientName?: string
  clientVersion?: string
  connectTimeoutMs?: number
  requestTimeoutMs?: number
  logger?: Logger
  supervisor?: ProcessSupervisor
  processId?: string
  maxFrameBytes?: number
}

export interface StudioMcpConnectionInfo {
  protocolVersion: string | null
  serverName: string | null
  serverVersion: string | null
  tools: McpToolDefinition[]
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const DEFAULT_CONNECT_TIMEOUT_MS = 8000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
export const MAX_STUDIO_MCP_STDOUT_FRAME_BYTES = 36 * 1024 * 1024
const MAX_STDERR_TAIL_CHARS = 4000
const MAX_STDERR_LINE_CHARS = 2000
const MAX_STDERR_PARTIAL_CHARS = 16_000
const DEFAULT_MCP_PROCESS_ID = 'studio-mcp'

let fallbackProcessIdCounter = 0

export class StudioMcpTransportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StudioMcpTransportError'
  }
}

export function isStudioMcpTransportError(error: unknown): boolean {
  if (error instanceof StudioMcpTransportError) return true
  return error instanceof Error && error.name === 'StudioMcpTransportError'
}

export function extractMcpText(result: McpCallToolResult): string {
  if (Array.isArray(result.content)) {
    const texts = result.content
      .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text as string)
    if (texts.length > 0) {
      return texts.join('\n')
    }
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    try {
      return JSON.stringify(result.structuredContent)
    } catch {
      return String(result.structuredContent)
    }
  }
  return ''
}

function runTaskkillAsync(pid: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const finish = (): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve()
    }
    let killer: ChildProcess | null = null
    try {
      killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } catch {
      finish()
      return
    }
    killer.once('error', finish)
    killer.once('close', finish)
    timer = setTimeout(finish, 5000)
    timer.unref()
  })
}

export class StudioMcpClient {
  private child: ChildProcess | null = null
  private managedProcessId: string | null = null
  private stdoutLineParts: Buffer[] = []
  private stdoutPendingBytes = 0
  private discardUntilNewline = false
  private stderrBuffer = ''
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private stderrTail = ''
  private alive = false
  private connecting: Promise<StudioMcpConnectionInfo> | null = null
  private connectionInfo: StudioMcpConnectionInfo | null = null
  private terminating: Promise<void> | null = null

  constructor(private readonly options: StudioMcpClientOptions) {}

  get isAlive(): boolean {
    return (
      this.alive &&
      this.child !== null &&
      this.child.exitCode === null &&
      this.connectionInfo !== null
    )
  }

  get isConnecting(): boolean {
    return this.connecting !== null
  }

  get commandPath(): string {
    return this.options.commandPath
  }

  get pid(): number | null {
    return this.child?.pid ?? null
  }

  get info(): StudioMcpConnectionInfo | null {
    return this.connectionInfo
  }

  get stderrSummary(): string {
    return this.stderrTail.trim().slice(-1200)
  }

  async connect(): Promise<StudioMcpConnectionInfo> {
    if (this.isAlive && this.connectionInfo) {
      return this.connectionInfo
    }
    if (this.connecting) {
      return this.connecting
    }
    this.connecting = this.connectInternal().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  async listTools(): Promise<McpToolDefinition[]> {
    return this.connectionInfo?.tools ?? []
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  ): Promise<McpCallToolResult> {
    if (!this.isAlive) {
      throw new StudioMcpTransportError('Roblox Studio MCP is not connected.')
    }
    const raw = await this.request(
      'tools/call',
      { name, arguments: args },
      timeoutMs
    )
    const result = (raw ?? {}) as McpCallToolResult
    if (result.isError) {
      throw new Error(extractMcpText(result).trim() || `Studio MCP tool "${name}" failed.`)
    }
    return result
  }

  async close(): Promise<void> {
    this.alive = false
    this.rejectPending(new StudioMcpTransportError('Roblox Studio MCP connection closed.'))
    const child = this.child
    const processId = this.managedProcessId
    this.child = null
    this.managedProcessId = null
    this.connectionInfo = null
    this.resetStdoutState()
    this.stderrBuffer = ''
    if (!child) {
      if (this.terminating) {
        try {
          await this.terminating
        } catch {
          // Ignore termination failures from a previous disconnect.
        }
      }
      return
    }
    try {
      child.stdin?.end()
    } catch {
      // Ignore.
    }
    await this.beginTermination(child, processId)
    if (this.terminating) {
      try {
        await this.terminating
      } catch {
        // Ignore termination failures.
      }
    }
  }

  private get maxFrameBytes(): number {
    const configured = this.options.maxFrameBytes
    return typeof configured === 'number' && configured > 0
      ? configured
      : MAX_STUDIO_MCP_STDOUT_FRAME_BYTES
  }

  private async connectInternal(): Promise<StudioMcpConnectionInfo> {
    if (!this.options.commandPath) {
      throw new StudioMcpTransportError('Roblox Studio MCP executable was not found.')
    }
    if (this.terminating) {
      try {
        await this.terminating
      } catch {
        // Ignore cleanup failures from a previous process.
      }
    }
    let invocation: CommandInvocation
    try {
      invocation = buildCommandInvocation(
        this.options.commandPath,
        this.options.args ?? ['--stdio']
      )
    } catch (error) {
      throw new StudioMcpTransportError(
        `Could not prepare Studio MCP launch: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    const env: NodeJS.ProcessEnv = { ...(this.options.env ?? process.env) }
    delete env.ELECTRON_RUN_AS_NODE

    let spawned: { child: ChildProcess; processId: string | null }
    try {
      spawned = this.spawnChild(invocation, env)
    } catch (error) {
      throw new StudioMcpTransportError(
        `Could not launch Studio MCP: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
    const child = spawned.child
    this.child = child
    this.managedProcessId = spawned.processId
    this.resetStdoutState()
    this.stderrBuffer = ''
    this.stderrTail = ''
    this.connectionInfo = null
    this.alive = false

    if (!child.stdin || !child.stdout || !child.stderr) {
      this.child = null
      this.managedProcessId = null
      await this.terminateChild(child, spawned.processId)
      throw new StudioMcpTransportError('Studio MCP process did not expose stdio pipes.')
    }

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (this.child !== child) return
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL_CHARS)
      this.stderrBuffer += chunk
      let newlineIndex
      while ((newlineIndex = this.stderrBuffer.indexOf('\n')) >= 0) {
        const line = this.stderrBuffer
          .slice(0, newlineIndex)
          .replace(/\r$/, '')
          .trim()
        this.stderrBuffer = this.stderrBuffer.slice(newlineIndex + 1)
        if (line) {
          this.options.logger?.debug('Studio MCP stderr', {
            line: line.slice(0, MAX_STDERR_LINE_CHARS)
          })
        }
      }
      if (this.stderrBuffer.length > MAX_STDERR_PARTIAL_CHARS) {
        this.stderrBuffer = this.stderrBuffer.slice(-MAX_STDERR_PARTIAL_CHARS)
      }
    })

    child.stdout.on('data', (chunk: Buffer | string) => {
      if (this.child !== child) return
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      this.handleStdoutChunk(buffer)
    })

    child.once('error', (error) => {
      this.handleDisconnect(
        child,
        new StudioMcpTransportError(`Studio MCP process error: ${error.message}`)
      )
    })
    child.once('exit', (code, signal) => {
      const stderr = this.stderrTail.trim()
      this.handleDisconnect(
        child,
        new StudioMcpTransportError(
          `Studio MCP process exited (${code ?? signal ?? 'unknown'})${
            stderr ? `: ${stderr.slice(-400)}` : ''
          }`
        )
      )
    })
    child.stdin.on('error', (error) => {
      this.handleDisconnect(
        child,
        new StudioMcpTransportError(`Studio MCP stdin error: ${error.message}`)
      )
    })

    try {
      const timeout = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
      const initialize = (await this.request(
        'initialize',
        {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: {
            name: this.options.clientName ?? 'placewright',
            version: this.options.clientVersion ?? '0.1.0'
          }
        },
        timeout
      )) as {
        protocolVersion?: string
        serverInfo?: { name?: string; version?: string }
      }
      this.notify('notifications/initialized')

      const toolsResult = (await this.request('tools/list', {}, timeout)) as {
        tools?: McpToolDefinition[]
      }
      const tools = Array.isArray(toolsResult.tools) ? toolsResult.tools : []
      this.connectionInfo = {
        protocolVersion: typeof initialize.protocolVersion === 'string' ? initialize.protocolVersion : null,
        serverName: typeof initialize.serverInfo?.name === 'string' ? initialize.serverInfo.name : null,
        serverVersion:
          typeof initialize.serverInfo?.version === 'string'
            ? initialize.serverInfo.version
            : null,
        tools
      }
      this.alive = true
      return this.connectionInfo
    } catch (error) {
      await this.close()
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  private spawnChild(
    invocation: CommandInvocation,
    env: NodeJS.ProcessEnv
  ): { child: ChildProcess; processId: string | null } {
    const spawnOptions: SpawnOptions = {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments
    }
    const supervisor = this.options.supervisor
    if (!supervisor) {
      return {
        child: spawn(invocation.file, invocation.args, spawnOptions),
        processId: null
      }
    }
    const baseId = this.options.processId?.trim() || DEFAULT_MCP_PROCESS_ID
    try {
      return {
        child: supervisor.spawn(baseId, invocation, spawnOptions),
        processId: baseId
      }
    } catch (error) {
      if (!(error instanceof Error) || !/already registered/i.test(error.message)) {
        throw error
      }
      // Another StudioService instance in the same process already owns this id.
      let id = baseId
      do {
        fallbackProcessIdCounter += 1
        id = `${baseId}-${fallbackProcessIdCounter}`
      } while (supervisor.getChild(id))
      return {
        child: supervisor.spawn(id, invocation, spawnOptions),
        processId: id
      }
    }
  }

  private handleStdoutChunk(chunk: Buffer): void {
    const maxBytes = this.maxFrameBytes
    let offset = 0
    while (offset < chunk.length) {
      if (this.discardUntilNewline) {
        const newlineIndex = chunk.indexOf(0x0a, offset)
        if (newlineIndex === -1) {
          return
        }
        this.discardUntilNewline = false
        offset = newlineIndex + 1
        continue
      }

      const newlineIndex = chunk.indexOf(0x0a, offset)
      if (newlineIndex === -1) {
        const rest = chunk.subarray(offset)
        if (this.stdoutPendingBytes + rest.length > maxBytes) {
          const bytes = this.stdoutPendingBytes + rest.length
          this.failOversizedFrame(bytes, maxBytes)
          return
        }
        if (rest.length > 0) {
          this.stdoutLineParts.push(rest)
          this.stdoutPendingBytes += rest.length
        }
        return
      }

      const segment = chunk.subarray(offset, newlineIndex)
      const lineLength = this.stdoutPendingBytes + segment.length
      offset = newlineIndex + 1
      if (lineLength > maxBytes) {
        this.failOversizedFrame(lineLength, maxBytes)
        // The oversized frame ended at this newline; resume parsing normally.
        this.discardUntilNewline = false
        continue
      }

      let lineBuffer: Buffer
      if (this.stdoutLineParts.length === 0) {
        lineBuffer = segment
      } else {
        if (segment.length > 0) {
          this.stdoutLineParts.push(segment)
        }
        lineBuffer = Buffer.concat(this.stdoutLineParts, lineLength)
      }
      this.stdoutLineParts = []
      this.stdoutPendingBytes = 0
      const line = lineBuffer.toString('utf8').trim()
      if (line) {
        this.handleLine(line)
      }
    }
  }

  private failOversizedFrame(bytes: number, maxBytes: number): void {
    this.discardUntilNewline = true
    this.stdoutLineParts = []
    this.stdoutPendingBytes = 0
    const error = new StudioMcpTransportError(
      `Studio MCP stdout frame exceeded the ${maxBytes} byte limit (${bytes} bytes).`
    )
    this.options.logger?.warn('Studio MCP stdout frame exceeded limit', {
      bytes,
      maxBytes
    })
    this.rejectPending(error)
  }

  private resetStdoutState(): void {
    this.stdoutLineParts = []
    this.stdoutPendingBytes = 0
    this.discardUntilNewline = false
  }

  private handleLine(line: string): void {
    let message: {
      id?: number | string | null
      method?: string
      params?: unknown
      result?: unknown
      error?: { code?: number; message?: string; data?: unknown }
    }
    try {
      message = JSON.parse(line)
    } catch {
      this.options.logger?.debug('Studio MCP non-JSON stdout', { line: line.slice(0, 200) })
      return
    }
    if (!message || typeof message !== 'object') return

    if (message.id !== undefined && message.id !== null && message.method) {
      // Incoming server request: answer ping, reject anything unsupported.
      if (message.method === 'ping') {
        this.writeMessage({ jsonrpc: '2.0', id: message.id, result: {} })
      } else {
        this.writeMessage({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `Client does not implement ${message.method}` }
        })
      }
      return
    }

    if (message.id !== undefined && message.id !== null) {
      const id = Number(message.id)
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (message.error) {
        const detail = message.error.message ?? 'Studio MCP request failed.'
        pending.reject(new Error(String(detail)))
      } else {
        pending.resolve(message.result)
      }
    }
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin || this.child.exitCode !== null) {
        reject(new StudioMcpTransportError('Roblox Studio MCP is not running.'))
        return
      }
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new StudioMcpTransportError(
            `Studio MCP request "${method}" timed out after ${timeoutMs}ms.`
          )
        )
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(
          error instanceof StudioMcpTransportError
            ? error
            : new StudioMcpTransportError(
                error instanceof Error ? error.message : String(error)
              )
        )
      }
    })
  }

  private notify(method: string, params?: unknown): void {
    this.writeMessage(
      params === undefined
        ? { jsonrpc: '2.0', method }
        : { jsonrpc: '2.0', method, params }
    )
  }

  private writeMessage(message: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new StudioMcpTransportError('Roblox Studio MCP stdin is not available.')
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  private handleDisconnect(child: ChildProcess, error: Error): void {
    if (this.child !== child) {
      return
    }
    const processId = this.managedProcessId
    this.child = null
    this.managedProcessId = null
    this.alive = false
    this.connectionInfo = null
    this.resetStdoutState()
    this.stderrBuffer = ''
    this.rejectPending(error)
    this.options.logger?.warn('Studio MCP disconnected', { error: error.message })
    if (child.exitCode === null && child.signalCode === null) {
      void this.beginTermination(child, processId)
    }
  }

  private beginTermination(child: ChildProcess, processId: string | null): Promise<void> {
    const promise = this.terminateChild(child, processId).catch(() => undefined)
    this.terminating = promise
    void promise.finally(() => {
      if (this.terminating === promise) {
        this.terminating = null
      }
    })
    return promise
  }

  private async terminateChild(
    child: ChildProcess,
    processId: string | null
  ): Promise<void> {
    const supervisor = this.options.supervisor
    if (supervisor && processId && supervisor.getChild(processId) === child) {
      try {
        await supervisor.terminate(processId)
      } catch {
        // Fall through to direct termination if the supervisor could not stop it.
      }
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      return
    }
    if (process.platform === 'win32' && child.pid) {
      await runTaskkillAsync(child.pid)
      return
    }
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore termination failures; the process may already have exited.
    }
  }
}
