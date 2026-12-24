import { spawn, spawnSync } from 'node:child_process'
import type { Logger } from '../logging/logger'
import { buildCommandInvocation } from '../process/command'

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

function killChildTree(child: ReturnType<typeof spawn>): void {
  if (!child || child.exitCode !== null) {
    return
  }
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 4000
      })
    } catch {
      // Ignore termination failures; the process may already have exited.
    }
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore.
    }
  }
}

export class StudioMcpClient {
  private child: ReturnType<typeof spawn> | null = null
  private buffer = ''
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private stderrTail = ''
  private alive = false
  private closing = false
  private connecting: Promise<StudioMcpConnectionInfo> | null = null
  private connectionInfo: StudioMcpConnectionInfo | null = null

  constructor(private readonly options: StudioMcpClientOptions) {}

  get isAlive(): boolean {
    return (
      this.alive &&
      this.child !== null &&
      this.child.exitCode === null &&
      this.connectionInfo !== null
    )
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
      throw new Error('Roblox Studio MCP is not connected.')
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
    this.closing = true
    this.alive = false
    this.rejectPending(new Error('Roblox Studio MCP connection closed.'))
    const child = this.child
    this.child = null
    this.connectionInfo = null
    if (!child) {
      this.closing = false
      return
    }
    try {
      child.stdin?.end()
    } catch {
      // Ignore.
    }
    killChildTree(child)
    this.closing = false
  }

  private async connectInternal(): Promise<StudioMcpConnectionInfo> {
    if (!this.options.commandPath) {
      throw new Error('Roblox Studio MCP executable was not found.')
    }
    let invocation
    try {
      invocation = buildCommandInvocation(
        this.options.commandPath,
        this.options.args ?? ['--stdio']
      )
    } catch (error) {
      throw new Error(
        `Could not prepare Studio MCP launch: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    const env: NodeJS.ProcessEnv = { ...(this.options.env ?? process.env) }
    delete env.ELECTRON_RUN_AS_NODE

    const child = spawn(invocation.file, invocation.args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments
    })
    this.child = child
    this.buffer = ''
    this.stderrTail = ''
    this.connectionInfo = null
    this.alive = false

    if (!child.stdin || !child.stdout || !child.stderr) {
      killChildTree(child)
      this.child = null
      throw new Error('Studio MCP process did not expose stdio pipes.')
    }

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000)
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) {
          this.options.logger?.debug('Studio MCP stderr', { line: line.trim() })
        }
      }
    })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let newlineIndex
      while ((newlineIndex = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newlineIndex).trim()
        this.buffer = this.buffer.slice(newlineIndex + 1)
        if (line) {
          this.handleLine(line)
        }
      }
      if (this.buffer.length > 4_000_000) {
        this.buffer = ''
      }
    })

    child.once('error', (error) => {
      this.handleDisconnect(new Error(`Studio MCP process error: ${error.message}`))
    })
    child.once('exit', (code, signal) => {
      this.handleDisconnect(
        new Error(
          `Studio MCP process exited (${code ?? signal ?? 'unknown'})${this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-400)}` : ''}`
        )
      )
    })
    child.stdin.on('error', () => undefined)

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
        reject(new Error('Roblox Studio MCP is not running.'))
        return
      }
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Studio MCP request "${method}" timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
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
      throw new Error('Roblox Studio MCP stdin is not available.')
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

  private handleDisconnect(error: Error): void {
    const hadChild = this.child !== null
    this.alive = false
    this.connectionInfo = null
    this.child = null
    this.rejectPending(error)
    if (hadChild && !this.closing) {
      this.options.logger?.warn('Studio MCP disconnected', { error: error.message })
    }
  }
}
