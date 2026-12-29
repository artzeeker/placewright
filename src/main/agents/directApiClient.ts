import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  AuthenticateResponse,
  InitializeResponse,
  LoadSessionResponse,
  McpServer,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionNotification
} from '@agentclientprotocol/sdk'
import type { DirectApiProviderId } from '@shared/contracts'
import type { Logger } from '../logging/logger'
import { redactText } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { StudioMcpClient } from '../studio/studioMcpClient'
import { DIRECT_API_PROVIDER_PRESETS } from './directApiModels'

export interface DirectApiClientOptions {
  processId: string
  provider: DirectApiProviderId
  apiKey: string
  baseUrl?: string
  defaultModel?: string
  cwd: string
  supervisor?: ProcessSupervisor
  logger?: Logger
  fetchFn?: typeof fetch
  allowTools?: boolean
  onPermissionRequest?: (
    request: RequestPermissionRequest,
    signal: AbortSignal
  ) => Promise<RequestPermissionResponse>
  onSessionUpdate?: (notification: SessionNotification) => void
  onClosed?: (reason: string) => void
}

interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  images?: Array<{ dataUrl: string; label?: string }>
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
}

interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  kind: 'read' | 'edit' | 'execute'
  execute: (args: Record<string, unknown>) => Promise<string>
}

interface McpConnectionHandle {
  serverName: string
  client: StudioMcpClient | null
  httpUrl: string | null
  httpHeaders: Record<string, string>
}

const MAX_TOOL_ROUNDS = 12
const MAX_FILE_READ_BYTES = 128 * 1024

function resolveSafeWorkspacePath(root: string, relPath: string): string {
  const cleaned = String(relPath ?? '').trim()
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('File path is required.')
  }
  const absRoot = path.resolve(root)
  const target = path.isAbsolute(cleaned)
    ? path.resolve(cleaned)
    : path.resolve(absRoot, cleaned)
  const normRoot = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const sep = process.platform === 'win32' ? '\\' : '/'
  if (normTarget !== normRoot && !normTarget.startsWith(`${normRoot}${sep}`)) {
    throw new Error(`Path escapes workspace root: ${relPath}`)
  }
  return target
}

function buildWorkspaceTools(cwd: string): ToolDef[] {
  return [
    {
      name: 'list_files',
      description: 'List files and directories inside the workspace (relative path optional).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path (defaults to ".")' }
        }
      },
      kind: 'read',
      execute: async (args) => {
        const dir = resolveSafeWorkspacePath(cwd, typeof args.path === 'string' && args.path.trim() ? args.path : '.')
        if (!existsSync(dir)) return `Directory not found: ${String(args.path ?? '.')}`
        const entries = readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
          .slice(0, 200)
          .map((e) => `${e.isDirectory() ? '[dir] ' : ''}${e.name}`)
        return entries.join('\n') || '(empty directory)'
      }
    },
    {
      name: 'read_file',
      description: 'Read a UTF-8 text file inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' }
        },
        required: ['path']
      },
      kind: 'read',
      execute: async (args) => {
        const filePath = resolveSafeWorkspacePath(cwd, String(args.path ?? ''))
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          return `File not found: ${String(args.path ?? '')}`
        }
        const raw = readFileSync(filePath, 'utf8')
        return raw.length > MAX_FILE_READ_BYTES
          ? `${raw.slice(0, MAX_FILE_READ_BYTES)}\n... [truncated]`
          : raw
      }
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
          content: { type: 'string', description: 'Full file content' }
        },
        required: ['path', 'content']
      },
      kind: 'edit',
      execute: async (args) => {
        const filePath = resolveSafeWorkspacePath(cwd, String(args.path ?? ''))
        mkdirSync(path.dirname(filePath), { recursive: true })
        writeFileSync(filePath, String(args.content ?? ''), 'utf8')
        return `Wrote ${String(args.content ?? '').length} chars to ${String(args.path ?? '')}`
      }
    },
    {
      name: 'edit_file',
      description: 'Replace an exact text snippet inside an existing workspace file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
          target: { type: 'string', description: 'Exact existing text to replace' },
          replacement: { type: 'string', description: 'Replacement text' }
        },
        required: ['path', 'target', 'replacement']
      },
      kind: 'edit',
      execute: async (args) => {
        const filePath = resolveSafeWorkspacePath(cwd, String(args.path ?? ''))
        if (!existsSync(filePath)) return `File not found: ${String(args.path ?? '')}`
        const content = readFileSync(filePath, 'utf8')
        const target = String(args.target ?? '')
        if (!target || !content.includes(target)) {
          return `Target text not found in ${String(args.path ?? '')}.`
        }
        writeFileSync(filePath, content.replace(target, String(args.replacement ?? '')), 'utf8')
        return `Updated ${String(args.path ?? '')}.`
      }
    },
    {
      name: 'search_files',
      description: 'Search for a plain-text substring across text files in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring to search for (case-insensitive)' }
        },
        required: ['query']
      },
      kind: 'read',
      execute: async (args) => {
        const query = String(args.query ?? '').trim().toLowerCase()
        if (!query) return 'Empty query.'
        const matches: string[] = []
        const walk = (dir: string, depth: number): void => {
          if (depth > 5 || matches.length >= 60) return
          let entries
          try {
            entries = readdirSync(dir, { withFileTypes: true })
          } catch {
            return
          }
          for (const entry of entries) {
            if (matches.length >= 60) break
            if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'out') continue
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) {
              walk(full, depth + 1)
            } else if (entry.isFile()) {
              try {
                const st = statSync(full)
                if (st.size > 256 * 1024) continue
                const text = readFileSync(full, 'utf8')
                const lines = text.split(/\r?\n/)
                for (let i = 0; i < lines.length && matches.length < 60; i += 1) {
                  if (lines[i].toLowerCase().includes(query)) {
                    const rel = path.relative(cwd, full).replace(/\\/g, '/')
                    matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`)
                  }
                }
              } catch {
                // Skip unreadable files.
              }
            }
          }
        }
        walk(cwd, 0)
        return matches.length > 0 ? matches.join('\n') : 'No matches found.'
      }
    }
  ]
}

export class DirectApiClient {
  private readonly fetchFn: typeof fetch
  private readonly preset
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly cwd: string
  private readonly allowTools: boolean
  private modelId: string
  private effort = 'high'
  private closed = false
  private sessionId: string | null = null
  private messages: ChatMsg[] = []
  private tools: ToolDef[] = []
  private mcpHandles: McpConnectionHandle[] = []
  private activeAbort: AbortController | null = null

  constructor(private readonly options: DirectApiClientOptions) {
    this.fetchFn = options.fetchFn ?? fetch
    this.preset = DIRECT_API_PROVIDER_PRESETS[options.provider]
    this.baseUrl = (options.baseUrl?.trim() || this.preset.defaultBaseUrl).replace(/\/+$/, '')
    this.apiKey = options.apiKey.trim()
    this.cwd = path.resolve(options.cwd)
    this.allowTools = options.allowTools !== false
    this.modelId = options.defaultModel?.trim() || this.preset.defaultModel || 'deepseek-chat'
  }

  get isConnected(): boolean {
    return !this.closed && Boolean(this.baseUrl && this.apiKey)
  }

  private buildConfigOptions(): SessionConfigOption[] {
    const modelOptions = [...this.preset.models]
    if (this.modelId && !modelOptions.some((m) => m.value === this.modelId)) {
      modelOptions.unshift({
        value: this.modelId,
        name: this.modelId,
        group: this.preset.name
      })
    }
    return [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: this.modelId,
        options: modelOptions.map((m) => ({ value: m.value, name: m.name }))
      },
      {
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        category: 'thought_level',
        type: 'select',
        currentValue: this.effort,
        options: this.preset.effortOptions.map((e) => ({ value: e.value, name: e.name }))
      }
    ] as unknown as SessionConfigOption[]
  }

  async initialize(_options?: { timeoutMs?: number }): Promise<InitializeResponse> {
    if (this.closed) throw new Error('Direct API client is closed.')
    if (!this.apiKey) {
      throw new Error(`API key for ${this.preset.name} is not configured.`)
    }
    if (!this.baseUrl) {
      throw new Error(`Base URL for ${this.preset.name} is not configured.`)
    }
    return {
      protocolVersion: 1,
      agentInfo: {
        name: `Built-in API (${this.preset.name})`,
        version: '1.0.0'
      },
      agentCapabilities: {
        mcpCapabilities: { http: true, sse: false }
      },
      authMethods: []
    } as unknown as InitializeResponse
  }

  async authenticate(
    _methodId?: string,
    _options?: { timeoutMs?: number }
  ): Promise<AuthenticateResponse> {
    return {} as AuthenticateResponse
  }

  async createSession(
    cwd: string,
    mcpServers: McpServer[] = [],
    _options?: { timeoutMs?: number }
  ): Promise<NewSessionResponse> {
    const targetCwd = cwd || this.cwd
    this.sessionId = `direct-${randomUUID()}`
    this.messages = [
      {
        role: 'system',
        content: this.allowTools
          ? `You are Roblue's built-in Roblox development assistant working inside "${targetCwd}". Use provided tools when inspecting or editing project files or interacting with Roblox Studio MCP. Be concise and accurate.`
          : 'You are a helpful coding assistant. Follow the user prompt strictly and do not call tools.'
      }
    ]
    this.tools = this.allowTools ? buildWorkspaceTools(targetCwd) : []
    if (this.allowTools && mcpServers.length > 0) {
      await this.attachMcpServers(mcpServers)
    }
    return {
      sessionId: this.sessionId,
      configOptions: this.buildConfigOptions()
    } as unknown as NewSessionResponse
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: McpServer[] = [],
    _options?: { timeoutMs?: number }
  ): Promise<LoadSessionResponse> {
    const res = await this.createSession(cwd, mcpServers)
    this.sessionId = sessionId
    return { configOptions: res.configOptions } as unknown as LoadSessionResponse
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    mcpServers: McpServer[] = [],
    _options?: { timeoutMs?: number }
  ): Promise<ResumeSessionResponse> {
    const res = await this.createSession(cwd, mcpServers)
    this.sessionId = sessionId
    return { configOptions: res.configOptions } as unknown as ResumeSessionResponse
  }

  async setConfigOption(
    _sessionId: string,
    configId: string,
    value: string
  ): Promise<SessionConfigOption[]> {
    if (configId === 'model') {
      this.modelId = value.trim()
    } else if (configId === 'reasoning_effort' || configId === 'thinking' || configId === 'effort') {
      this.effort = value.trim()
    }
    return this.buildConfigOptions()
  }

  async cancel(): Promise<void> {
    this.activeAbort?.abort()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.activeAbort?.abort()
    for (const handle of this.mcpHandles) {
      await handle.client?.close().catch(() => undefined)
    }
    this.mcpHandles = []
    this.options.onClosed?.('Direct API client closed.')
  }

  private emitUpdate(sessionId: string, update: Record<string, unknown>): void {
    this.options.onSessionUpdate?.({
      sessionId,
      update
    } as unknown as SessionNotification)
  }

  private async attachMcpServers(mcpServers: McpServer[]): Promise<void> {
    for (const raw of mcpServers) {
      const server = raw as unknown as Record<string, unknown>
      const name = typeof server.name === 'string' ? server.name : 'mcp'
      if (server.type === 'http' && typeof server.url === 'string') {
        const headers: Record<string, string> = {}
        if (Array.isArray(server.headers)) {
          for (const h of server.headers as Array<{ name: string; value: string }>) {
            headers[h.name] = h.value
          }
        }
        try {
          const listRes = await this.callHttpMcp(server.url, headers, 'tools/list', {})
          const tools = Array.isArray((listRes as { tools?: unknown[] })?.tools)
            ? ((listRes as { tools: Array<Record<string, unknown>> }).tools)
            : []
          const handle: McpConnectionHandle = {
            serverName: name,
            client: null,
            httpUrl: server.url,
            httpHeaders: headers
          }
          this.mcpHandles.push(handle)
          for (const t of tools.slice(0, 32)) {
            const toolName = typeof t.name === 'string' ? t.name : ''
            if (!toolName) continue
            const safeName = `${name}__${toolName}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
            this.tools.push({
              name: safeName,
              description: `[MCP:${name}] ${typeof t.description === 'string' ? t.description : toolName}`,
              parameters:
                t.inputSchema && typeof t.inputSchema === 'object'
                  ? (t.inputSchema as Record<string, unknown>)
                  : { type: 'object', properties: {} },
              kind: 'execute',
              execute: async (args) => {
                const res = await this.callHttpMcp(server.url as string, headers, 'tools/call', {
                  name: toolName,
                  arguments: args
                })
                return JSON.stringify(res).slice(0, 24_000)
              }
            })
          }
        } catch (error) {
          this.options.logger?.debug('Skipped HTTP MCP server in DirectApiClient', {
            name,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      } else if (typeof server.command === 'string') {
        const env: NodeJS.ProcessEnv = { ...process.env }
        if (Array.isArray(server.env)) {
          for (const e of server.env as Array<{ name: string; value: string }>) {
            env[e.name] = e.value
          }
        }
        const client = new StudioMcpClient({
          commandPath: server.command,
          args: Array.isArray(server.args) ? (server.args as string[]) : [],
          env,
          clientName: 'roblue',
          clientVersion: '1.0.0',
          connectTimeoutMs: 10_000,
          requestTimeoutMs: 30_000,
          supervisor: this.options.supervisor,
          processId: `${this.options.processId}-mcp-${name}`,
          logger: this.options.logger
        })
        try {
          const info = await client.connect()
          this.mcpHandles.push({
            serverName: name,
            client,
            httpUrl: null,
            httpHeaders: {}
          })
          for (const t of info.tools.slice(0, 32)) {
            const safeName = `${name}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
            this.tools.push({
              name: safeName,
              description: `[MCP:${name}] ${t.description ?? t.name}`,
              parameters:
                t.inputSchema && typeof t.inputSchema === 'object'
                  ? (t.inputSchema as Record<string, unknown>)
                  : { type: 'object', properties: {} },
              kind: 'execute',
              execute: async (args) => {
                const res = await client.callTool(t.name, args, 30_000)
                return JSON.stringify(res).slice(0, 24_000)
              }
            })
          }
        } catch (error) {
          await client.close().catch(() => undefined)
          this.options.logger?.debug('Skipped stdio MCP server in DirectApiClient', {
            name,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
    }
  }

  private async callHttpMcp(
    url: string,
    headers: Record<string, string>,
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: randomUUID(),
        method,
        params
      }),
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) {
      throw new Error(`MCP HTTP ${response.status}`)
    }
    const text = await response.text()
    const trimmed = text.trim()
    const jsonLine = trimmed.startsWith('data:')
      ? trimmed
          .split(/\r?\n/)
          .find((l) => l.startsWith('data:'))
          ?.slice(5)
          .trim() ?? '{}'
      : trimmed
    const parsed = JSON.parse(jsonLine) as { result?: unknown; error?: { message?: string } }
    if (parsed.error) {
      throw new Error(parsed.error.message ?? 'MCP tool error')
    }
    return parsed.result
  }

  async prompt(
    sessionId: string,
    text: string,
    options?: {
      timeoutMs?: number
      images?: Array<{ dataUrl: string; label?: string }>
    }
  ): Promise<PromptResponse> {
    if (this.closed) throw new Error('Direct API client is closed.')
    const controller = new AbortController()
    this.activeAbort = controller
    this.messages.push({
      role: 'user',
      content: text,
      ...(options?.images && options.images.length > 0 ? { images: options.images } : {})
    })

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        if (controller.signal.aborted) {
          return { stopReason: 'cancelled' } as PromptResponse
        }
        const turnResult =
          this.preset.protocol === 'anthropic'
            ? await this.runAnthropicTurn(sessionId, controller.signal)
            : await this.runOpenAiTurn(sessionId, controller.signal)

        if (controller.signal.aborted) {
          return { stopReason: 'cancelled' } as PromptResponse
        }

        if (turnResult.toolCalls.length === 0) {
          return { stopReason: 'end_turn' } as PromptResponse
        }

        this.messages.push({
          role: 'assistant',
          content: turnResult.text || null,
          tool_calls: turnResult.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.rawArgs }
          }))
        })

        for (const tc of turnResult.toolCalls) {
          const tool = this.tools.find((entry) => entry.name === tc.name)
          let parsedArgs: Record<string, unknown> = {}
          try {
            const raw = tc.rawArgs ? JSON.parse(tc.rawArgs) : {}
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              parsedArgs = raw as Record<string, unknown>
            }
          } catch {
            parsedArgs = {}
          }

          this.emitUpdate(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: tc.id,
            title: tool ? `${tool.name}` : tc.name,
            name: tc.name,
            kind: tool?.kind ?? 'execute',
            status: 'in_progress',
            rawInput: parsedArgs
          })

          if (!tool) {
            const msg = `Unknown tool: ${tc.name}`
            this.emitUpdate(sessionId, {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id,
              status: 'failed',
              rawOutput: msg
            })
            this.messages.push({ role: 'tool', tool_call_id: tc.id, content: msg })
            continue
          }

          const permDecision = await this.requestPermission(
            sessionId,
            tc.id,
            tool.name,
            tool.kind,
            parsedArgs,
            controller.signal
          )
          if (!permDecision) {
            const msg = 'Permission rejected by user.'
            this.emitUpdate(sessionId, {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id,
              status: 'failed',
              rawOutput: msg
            })
            this.messages.push({ role: 'tool', tool_call_id: tc.id, content: msg })
            continue
          }

          try {
            const output = await tool.execute(parsedArgs)
            this.emitUpdate(sessionId, {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id,
              status: 'completed',
              rawOutput: redactText(output).slice(0, 8000)
            })
            this.messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: output.slice(0, 24_000)
            })
          } catch (error) {
            const errMsg = redactText(error instanceof Error ? error.message : String(error))
            this.emitUpdate(sessionId, {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id,
              status: 'failed',
              rawOutput: errMsg
            })
            this.messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: `Error: ${errMsg}`
            })
          }
        }
      }
      return { stopReason: 'end_turn' } as PromptResponse
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null
      }
    }
  }

  private async requestPermission(
    sessionId: string,
    toolCallId: string,
    title: string,
    kind: 'read' | 'edit' | 'execute',
    rawInput: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<boolean> {
    if (!this.options.onPermissionRequest) {
      return false
    }
    const resp = await this.options.onPermissionRequest(
      {
        sessionId,
        toolCall: {
          toolCallId,
          title,
          kind,
          rawInput
        },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
        ]
      } as unknown as RequestPermissionRequest,
      signal
    )
    const outcome = resp.outcome as { outcome?: string; optionId?: string } | undefined
    return outcome?.outcome === 'selected' && outcome.optionId === 'allow_once'
  }

  private async runOpenAiTurn(
    sessionId: string,
    signal: AbortSignal
  ): Promise<{
    text: string
    toolCalls: Array<{ id: string; name: string; rawArgs: string }>
  }> {
    const openAiMessages = this.messages.map((msg) => {
      if (msg.role === 'user' && msg.images && msg.images.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: msg.content ?? '' },
            ...msg.images.map((img) => ({
              type: 'image_url',
              image_url: { url: img.dataUrl }
            }))
          ]
        }
      }
      if (msg.images) {
        const { images: _ignored, ...rest } = msg
        return rest
      }
      return msg
    })
    const body: Record<string, unknown> = {
      model: this.modelId,
      stream: true,
      messages: openAiMessages
    }
    if (this.tools.length > 0) {
      body.tools = this.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }
      }))
    }
    if (
      this.effort &&
      this.effort !== 'off' &&
      (this.options.provider === 'openai' || /^o\d/i.test(this.modelId))
    ) {
      body.reasoning_effort = this.effort === 'max' ? 'high' : this.effort
    }

    const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok || !response.body) {
      const errBody = await response.text().catch(() => '')
      throw new Error(
        redactText(`${this.preset.name} API error (${response.status}): ${errBody.slice(0, 300)}`)
      )
    }

    let fullText = ''
    const toolCallMap = new Map<number, { id: string; name: string; rawArgs: string }>()
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '').trim()
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(payload) as Record<string, unknown>
        } catch {
          continue
        }
        const choices = Array.isArray(parsed.choices) ? parsed.choices : []
        const delta =
          choices[0] && typeof choices[0] === 'object'
            ? ((choices[0] as Record<string, unknown>).delta as Record<string, unknown> | undefined)
            : undefined
        if (!delta) continue
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          this.emitUpdate(sessionId, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: delta.reasoning_content }
          })
        }
        if (typeof delta.content === 'string' && delta.content) {
          fullText += delta.content
          this.emitUpdate(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: delta.content }
          })
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls as Array<Record<string, unknown>>) {
            const tcIdx = typeof rawTc.index === 'number' ? rawTc.index : 0
            const prev = toolCallMap.get(tcIdx) ?? {
              id: typeof rawTc.id === 'string' ? rawTc.id : `call_${randomUUID().slice(0, 8)}`,
              name: '',
              rawArgs: ''
            }
            if (typeof rawTc.id === 'string' && rawTc.id) prev.id = rawTc.id
            const fn = rawTc.function as Record<string, unknown> | undefined
            if (fn) {
              if (typeof fn.name === 'string') prev.name += fn.name
              if (typeof fn.arguments === 'string') prev.rawArgs += fn.arguments
            }
            toolCallMap.set(tcIdx, prev)
          }
        }
      }
    }

    if (fullText && toolCallMap.size === 0) {
      this.messages.push({ role: 'assistant', content: fullText })
    }
    return {
      text: fullText,
      toolCalls: [...toolCallMap.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
    }
  }

  private async runAnthropicTurn(
    sessionId: string,
    signal: AbortSignal
  ): Promise<{
    text: string
    toolCalls: Array<{ id: string; name: string; rawArgs: string }>
  }> {
    const systemMsg = this.messages.find((m) => m.role === 'system')?.content ?? ''
    const anthropicMessages: Array<Record<string, unknown>> = []
    for (const msg of this.messages) {
      if (msg.role === 'system') continue
      if (msg.role === 'user') {
        if (msg.images && msg.images.length > 0) {
          const blocks: Array<Record<string, unknown>> = [
            { type: 'text', text: msg.content ?? '' }
          ]
          for (const img of msg.images) {
            const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
              img.dataUrl
            )
            if (match) {
              blocks.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: match[1].toLowerCase(),
                  data: match[2].replace(/\s+/g, '')
                }
              })
            }
          }
          anthropicMessages.push({ role: 'user', content: blocks })
        } else {
          anthropicMessages.push({ role: 'user', content: msg.content ?? '' })
        }
      } else if (msg.role === 'assistant') {
        const blocks: Array<Record<string, unknown>> = []
        if (msg.content) blocks.push({ type: 'text', text: msg.content })
        for (const tc of msg.tool_calls ?? []) {
          let inputObj: Record<string, unknown> = {}
          try {
            inputObj = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>
          } catch {
            inputObj = {}
          }
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: inputObj })
        }
        anthropicMessages.push({ role: 'assistant', content: blocks })
      } else if (msg.role === 'tool' && msg.tool_call_id) {
        anthropicMessages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: msg.tool_call_id,
              content: msg.content ?? ''
            }
          ]
        })
      }
    }

    const body: Record<string, unknown> = {
      model: this.modelId,
      max_tokens: 4096,
      stream: true,
      ...(systemMsg ? { system: systemMsg } : {}),
      messages: anthropicMessages
    }
    if (this.tools.length > 0) {
      body.tools = this.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters
      }))
    }

    const response = await this.fetchFn(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok || !response.body) {
      const errBody = await response.text().catch(() => '')
      throw new Error(
        redactText(`Anthropic API error (${response.status}): ${errBody.slice(0, 300)}`)
      )
    }

    let fullText = ''
    const toolBlocks = new Map<number, { id: string; name: string; rawArgs: string }>()
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '').trim()
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload) continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(payload) as Record<string, unknown>
        } catch {
          continue
        }
        const type = parsed.type
        if (type === 'content_block_start') {
          const cb = parsed.content_block as Record<string, unknown> | undefined
          if (cb?.type === 'tool_use') {
            toolBlocks.set(Number(parsed.index ?? 0), {
              id: typeof cb.id === 'string' ? cb.id : `call_${randomUUID().slice(0, 8)}`,
              name: typeof cb.name === 'string' ? cb.name : '',
              rawArgs: ''
            })
          }
        } else if (type === 'content_block_delta') {
          const delta = parsed.delta as Record<string, unknown> | undefined
          if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
            fullText += delta.text
            this.emitUpdate(sessionId, {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: delta.text }
            })
          } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            this.emitUpdate(sessionId, {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: delta.thinking }
            })
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const tb = toolBlocks.get(Number(parsed.index ?? 0))
            if (tb) tb.rawArgs += delta.partial_json
          }
        }
      }
    }

    if (fullText && toolBlocks.size === 0) {
      this.messages.push({ role: 'assistant', content: fullText })
    }
    return {
      text: fullText,
      toolCalls: [...toolBlocks.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
    }
  }
}
