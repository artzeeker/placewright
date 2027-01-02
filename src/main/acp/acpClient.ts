import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  PROTOCOL_VERSION,
  client,
  methods,
  ndJsonStream,
  type AuthenticateResponse,
  type ClientConnection,
  type ContentBlock,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type InitializeResponse,
  type KillTerminalRequest,
  type KillTerminalResponse,
  type LoadSessionResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type ReleaseTerminalRequest,
  type ReleaseTerminalResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type TerminalOutputRequest,
  type TerminalOutputResponse,
  type WaitForTerminalExitRequest,
  type WaitForTerminalExitResponse
} from '@agentclientprotocol/sdk'
import { buildCommandInvocation } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { redactText, type Logger } from '../logging/logger'

const STDERR_LINE_BUFFER_LIMIT = 64 * 1024

export interface AcpTerminalHandler {
  create: (
    params: CreateTerminalRequest,
    signal: AbortSignal
  ) => Promise<CreateTerminalResponse>
  output: (
    params: TerminalOutputRequest,
    signal: AbortSignal
  ) => Promise<TerminalOutputResponse>
  waitForExit: (
    params: WaitForTerminalExitRequest,
    signal: AbortSignal
  ) => Promise<WaitForTerminalExitResponse>
  kill: (
    params: KillTerminalRequest,
    signal: AbortSignal
  ) => Promise<KillTerminalResponse>
  release: (
    params: ReleaseTerminalRequest,
    signal: AbortSignal
  ) => Promise<ReleaseTerminalResponse>
}

export interface AcpClientOptions {
  processId: string
  commandPath: string
  args?: string[]
  cwd: string
  supervisor: ProcessSupervisor
  logger?: Logger
  appVersion?: string
  clientName?: string
  env?: NodeJS.ProcessEnv
  terminalHandler?: AcpTerminalHandler
  onPermissionRequest?: (
    request: RequestPermissionRequest,
    signal: AbortSignal
  ) => Promise<RequestPermissionResponse>
  onSessionUpdate?: (notification: SessionNotification) => void
  onStderr?: (line: string) => void
  onClosed?: (reason: string) => void
}

export interface RequestOptions {
  timeoutMs?: number
}

export class AcpClient {
  private connection: ClientConnection | null = null
  private startPromise: Promise<void> | null = null
  private initializePromise: Promise<InitializeResponse> | null = null
  private initializeResult: InitializeResponse | null = null
  private closed = false
  private closing = false
  private flushStderr: (() => void) | null = null

  constructor(private readonly options: AcpClientOptions) {}

  get isConnected(): boolean {
    return (
      this.connection !== null &&
      !this.closed &&
      !this.connection.signal.aborted
    )
  }

  start(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('ACP client is closed.'))
    }
    if (this.connection) {
      return Promise.resolve()
    }
    if (!this.startPromise) {
      this.startPromise = this.doStart().catch((error: unknown) => {
        this.startPromise = null
        throw error
      })
    }
    return this.startPromise
  }

  private async doStart(): Promise<void> {
    const invocation = buildCommandInvocation(
      this.options.commandPath,
      this.options.args ?? ['--profile', 'acp']
    )
    const env = { ...process.env, ...(this.options.env ?? {}) }
    delete env.ELECTRON_RUN_AS_NODE

    const child = this.options.supervisor.spawn(this.options.processId, invocation, {
      cwd: path.resolve(this.options.cwd),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    if (this.closed) {
      await this.options.supervisor
        .terminate(this.options.processId)
        .catch(() => undefined)
      throw new Error('ACP client is closed.')
    }

    if (!child.stdin || !child.stdout) {
      await this.options.supervisor
        .terminate(this.options.processId)
        .catch(() => undefined)
      throw new Error('Agent process did not expose stdio pipes.')
    }

    let stderrBuffer = ''
    const emitStderrLines = (flushRemainder: boolean): void => {
      let newlineIndex: number
      while ((newlineIndex = stderrBuffer.indexOf('\n')) >= 0) {
        const rawLine = stderrBuffer.slice(0, newlineIndex).replace(/\r$/, '')
        stderrBuffer = stderrBuffer.slice(newlineIndex + 1)
        const trimmed = redactText(rawLine).trim()
        if (trimmed) {
          this.options.onStderr?.(trimmed)
        }
      }
      if (flushRemainder) {
        const remainder = stderrBuffer
        stderrBuffer = ''
        const trimmed = redactText(remainder).trim()
        if (trimmed) {
          this.options.onStderr?.(trimmed)
        }
      }
    }
    this.flushStderr = () => emitStderrLines(true)

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string | Buffer) => {
      stderrBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      emitStderrLines(false)
      if (stderrBuffer.length > STDERR_LINE_BUFFER_LIMIT) {
        // Bound memory for agents that write huge lines without newlines. Keep
        // a small tail so a token split at the boundary is still redacted.
        const cut = stderrBuffer.length - 1024
        const prefix = stderrBuffer.slice(0, cut)
        stderrBuffer = stderrBuffer.slice(cut)
        const trimmed = redactText(prefix).trim()
        if (trimmed) {
          this.options.onStderr?.(trimmed)
        }
      }
    })

    let closedNotified = false
    const closeConnectionWithError = (reason: string): void => {
      const connection = this.connection
      if (!connection) {
        return
      }
      try {
        connection.close(new Error(reason))
      } catch {
        // The connection may already be closed.
      }
    }
    const notifyClosed = (reason: string): void => {
      emitStderrLines(true)
      if (this.closing || closedNotified) {
        return
      }
      closedNotified = true
      this.connection = null
      const safeReason = redactText(reason)
      this.options.logger?.warn('ACP connection closed unexpectedly', {
        processId: this.options.processId,
        reason: safeReason
      })
      this.options.onClosed?.(safeReason)
    }

    child.once('exit', (code, signal) => {
      this.options.logger?.info('Agent process exited', {
        processId: this.options.processId,
        code,
        signal
      })
      emitStderrLines(true)
      const reason = `Agent process exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}).`
      // Close the connection even if a grandchild process inherited stdout on
      // Windows and keeps the read stream open; otherwise pending prompt()
      // requests would hang forever.
      closeConnectionWithError(reason)
      notifyClosed(reason)
    })

    child.once('error', (error) => {
      this.options.logger?.error('Agent process error', error, {
        processId: this.options.processId
      })
      closeConnectionWithError(error.message)
      notifyClosed(error.message)
    })

    try {
      const app = client({ name: 'Roblue' })
        .onRequest(methods.client.session.requestPermission, async ({ params, signal }) => {
          if (this.options.onPermissionRequest) {
            return this.options.onPermissionRequest(params, signal)
          }
          return { outcome: { outcome: 'cancelled' } } satisfies RequestPermissionResponse
        })
        .onNotification(methods.client.session.update, ({ params }) => {
          this.options.onSessionUpdate?.(params)
        })

      if (this.options.terminalHandler) {
        const handler = this.options.terminalHandler
        app
          .onRequest(methods.client.terminal.create, ({ params, signal }) =>
            handler.create(params, signal)
          )
          .onRequest(methods.client.terminal.output, ({ params, signal }) =>
            handler.output(params, signal)
          )
          .onRequest(methods.client.terminal.waitForExit, ({ params, signal }) =>
            handler.waitForExit(params, signal)
          )
          .onRequest(methods.client.terminal.kill, ({ params, signal }) =>
            handler.kill(params, signal)
          )
          .onRequest(methods.client.terminal.release, ({ params, signal }) =>
            handler.release(params, signal)
          )
      }

      const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>
      const input = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
      const stream = ndJsonStream(output, input)

      const connection = app.connect(stream)
      this.connection = connection

      if (this.closed) {
        try {
          connection.close(new Error('ACP client is closed.'))
        } catch {
          // Ignore closing failures.
        }
        this.connection = null
        await this.options.supervisor
          .terminate(this.options.processId)
          .catch(() => undefined)
        throw new Error('ACP client is closed.')
      }

      void connection.closed
        .then(() => notifyClosed('ACP connection closed.'))
        .catch((error: unknown) => {
          notifyClosed(error instanceof Error ? error.message : 'ACP connection closed.')
        })

      connection.signal.addEventListener(
        'abort',
        () => {
          this.options.logger?.debug('ACP connection closed', {
            processId: this.options.processId
          })
        },
        { once: true }
      )
    } catch (error) {
      emitStderrLines(true)
      this.connection = null
      await this.options.supervisor
        .terminate(this.options.processId)
        .catch(() => undefined)
      throw error
    }
  }

  async initialize(options: RequestOptions = {}): Promise<InitializeResponse> {
    if (this.initializeResult) {
      return this.initializeResult
    }
    if (!this.initializePromise) {
      this.initializePromise = this.doInitialize(options).catch((error: unknown) => {
        this.initializePromise = null
        throw error
      })
    }
    return this.initializePromise
  }

  private async doInitialize(options: RequestOptions): Promise<InitializeResponse> {
    await this.start()
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    const result = await connection.agent.request(
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: this.options.terminalHandler ? { terminal: true } : {},
        clientInfo: {
          name: this.options.clientName ?? 'roblue',
          title: 'Roblue',
          version: this.options.appVersion ?? '0.1.0'
        }
      },
      requestOptions
    )
    this.initializeResult = result
    return result
  }

  async authenticate(
    methodId: string,
    options: RequestOptions = {}
  ): Promise<AuthenticateResponse> {
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    return connection.agent.request(
      methods.agent.authenticate,
      { methodId },
      requestOptions
    )
  }

  async createSession(
    cwd = this.options.cwd,
    mcpServers: McpServer[] = [],
    options: RequestOptions = {}
  ): Promise<NewSessionResponse> {
    if (!path.isAbsolute(cwd)) {
      throw new Error('Session working directory must be an absolute path.')
    }
    const absoluteCwd = path.resolve(cwd)

    await this.initialize(options)
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    const response = await connection.agent.request(
      methods.agent.session.new,
      {
        cwd: absoluteCwd,
        mcpServers
      },
      requestOptions
    )
    return { ...response, configOptions: response.configOptions ?? [] }
  }

  async loadSession(
    sessionId: string,
    cwd = this.options.cwd,
    mcpServers: McpServer[] = [],
    options: RequestOptions = {}
  ): Promise<LoadSessionResponse> {
    if (!path.isAbsolute(cwd)) {
      throw new Error('Session working directory must be an absolute path.')
    }
    const absoluteCwd = path.resolve(cwd)
    await this.initialize(options)
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    const response = await connection.agent.request(
      methods.agent.session.load,
      {
        sessionId,
        cwd: absoluteCwd,
        mcpServers
      },
      requestOptions
    )
    return { ...response, configOptions: response.configOptions ?? [] }
  }

  async resumeSession(
    sessionId: string,
    cwd = this.options.cwd,
    mcpServers: McpServer[] = [],
    options: RequestOptions = {}
  ): Promise<ResumeSessionResponse> {
    if (!path.isAbsolute(cwd)) {
      throw new Error('Session working directory must be an absolute path.')
    }
    const absoluteCwd = path.resolve(cwd)
    await this.initialize(options)
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    const response = await connection.agent.request(
      methods.agent.session.resume,
      {
        sessionId,
        cwd: absoluteCwd,
        mcpServers
      },
      requestOptions
    )
    return { ...response, configOptions: response.configOptions ?? [] }
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<SessionConfigOption[]> {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Session id is required.')
    }
    if (typeof configId !== 'string' || configId.trim() === '') {
      throw new Error('Config option id is required.')
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error('Config option value is required.')
    }
    const connection = this.requireConnection()
    const result = await connection.agent.request(
      methods.agent.session.setConfigOption,
      {
        sessionId,
        configId,
        value
      },
      {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true
      }
    )
    return Array.isArray(result.configOptions) ? result.configOptions : []
  }

  get supportsImagePrompt(): boolean {
    return this.initializeResult?.agentCapabilities?.promptCapabilities?.image === true
  }

  async prompt(
    sessionId: string,
    text: string,
    options: RequestOptions & {
      images?: Array<{ dataUrl: string; mimeType: string; label?: string }>
    } = {}
  ): Promise<PromptResponse> {
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    const promptBlocks: ContentBlock[] = [{ type: 'text', text }]
    if (options.images && options.images.length > 0 && this.supportsImagePrompt) {
      for (const img of options.images) {
        const commaIndex = img.dataUrl.indexOf(',')
        const base64 = commaIndex === -1 ? img.dataUrl : img.dataUrl.slice(commaIndex + 1)
        promptBlocks.push({
          type: 'image',
          data: base64.replace(/\s+/g, ''),
          mimeType: img.mimeType
        })
      }
    }

    return connection.agent.request(
      methods.agent.session.prompt,
      {
        sessionId,
        prompt: promptBlocks
      },
      requestOptions
    )
  }

  async cancel(sessionId: string): Promise<void> {
    const connection = this.requireConnection()
    await connection.agent.notify(methods.agent.session.cancel, { sessionId })
  }

  async close(): Promise<void> {
    if (this.closed) {
      return
    }
    this.closed = true
    this.closing = true
    this.flushStderr?.()

    const connection = this.connection
    this.connection = null
    try {
      connection?.close(new Error('ACP client closed.'))
    } catch {
      // The connection may already be closed by the agent exiting.
    }

    try {
      await this.options.supervisor.terminate(this.options.processId)
    } catch (error) {
      this.options.logger?.warn('Failed to terminate agent process cleanly', {
        processId: this.options.processId,
        error: error instanceof Error ? error.message : String(error)
      })
    }

    this.flushStderr?.()
    this.flushStderr = null
  }

  private requireConnection(): ClientConnection {
    if (!this.connection || this.closed || this.connection.signal.aborted) {
      throw new Error('ACP client is not connected.')
    }
    return this.connection
  }
}
