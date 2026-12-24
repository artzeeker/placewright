import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  PROTOCOL_VERSION,
  client,
  methods,
  ndJsonStream,
  type AuthenticateResponse,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification
} from '@agentclientprotocol/sdk'
import { buildCommandInvocation } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { redactText, type Logger } from '../logging/logger'

export interface AcpClientOptions {
  processId: string
  commandPath: string
  args?: string[]
  cwd: string
  supervisor: ProcessSupervisor
  logger?: Logger
  appVersion?: string
  clientName?: string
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
  private initializePromise: Promise<InitializeResponse> | null = null
  private initializeResult: InitializeResponse | null = null
  private closed = false
  private closing = false

  constructor(private readonly options: AcpClientOptions) {}

  get isConnected(): boolean {
    return this.connection !== null && !this.closed
  }

  async start(): Promise<void> {
    if (this.closed) {
      throw new Error('ACP client is closed.')
    }
    if (this.connection) {
      return
    }

    const invocation = buildCommandInvocation(
      this.options.commandPath,
      this.options.args ?? ['--profile', 'acp']
    )
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE

    const child = this.options.supervisor.spawn(this.options.processId, invocation, {
      cwd: path.resolve(this.options.cwd),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    if (!child.stdin || !child.stdout) {
      await this.options.supervisor.terminate(this.options.processId)
      throw new Error('Agent process did not expose stdio pipes.')
    }

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      const text = redactText(chunk)
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) {
          this.options.onStderr?.(trimmed)
        }
      }
    })

    child.once('exit', (code, signal) => {
      this.options.logger?.info('Agent process exited', {
        processId: this.options.processId,
        code,
        signal
      })
    })

    const app = client({ name: 'Placewright' })
      .onRequest(methods.client.session.requestPermission, async ({ params, signal }) => {
        if (this.options.onPermissionRequest) {
          return this.options.onPermissionRequest(params, signal)
        }
        return { outcome: { outcome: 'cancelled' } } satisfies RequestPermissionResponse
      })
      .onNotification(methods.client.session.update, ({ params }) => {
        this.options.onSessionUpdate?.(params)
      })

    const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>
    const input = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
    const stream = ndJsonStream(output, input)

    const connection = app.connect(stream)
    this.connection = connection

    let closedNotified = false
    const notifyClosed = (reason: string): void => {
      if (this.closing || closedNotified) {
        return
      }
      closedNotified = true
      this.options.logger?.warn('ACP connection closed unexpectedly', {
        processId: this.options.processId,
        reason
      })
      this.options.onClosed?.(reason)
    }

    child.once('exit', (code, signal) => {
      notifyClosed(
        `Agent process exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}).`
      )
    })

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

    child.once('error', (error) => {
      this.options.logger?.error('Agent process error', error, {
        processId: this.options.processId
      })
      notifyClosed(error.message)
      connection.close(error)
    })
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
        clientCapabilities: {},
        clientInfo: {
          name: this.options.clientName ?? 'placewright',
          title: 'Placewright',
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
    const absoluteCwd = path.resolve(cwd)
    if (!path.isAbsolute(cwd)) {
      throw new Error('Session working directory must be an absolute path.')
    }

    await this.initialize(options)
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    return connection.agent.request(
      methods.agent.session.new,
      {
        cwd: absoluteCwd,
        mcpServers
      },
      requestOptions
    )
  }

  async prompt(
    sessionId: string,
    text: string,
    options: RequestOptions = {}
  ): Promise<PromptResponse> {
    const connection = this.requireConnection()
    const requestOptions = options.timeoutMs
      ? {
          cancellationSignal: AbortSignal.timeout(options.timeoutMs),
          stopWaitingOnCancel: true
        }
      : undefined

    return connection.agent.request(
      methods.agent.session.prompt,
      {
        sessionId,
        prompt: [{ type: 'text', text }]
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

    try {
      this.connection?.close()
    } catch {
      // The connection may already be closed by the agent exiting.
    }
    this.connection = null

    try {
      await this.options.supervisor.terminate(this.options.processId)
    } catch (error) {
      this.options.logger?.warn('Failed to terminate agent process cleanly', {
        processId: this.options.processId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private requireConnection(): ClientConnection {
    if (!this.connection) {
      throw new Error('ACP client is not connected.')
    }
    return this.connection
  }
}
