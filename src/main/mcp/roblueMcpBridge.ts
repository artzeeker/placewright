import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

export const ROBLUE_MCP_ENDPOINT_FILENAME = 'roblue-mcp-endpoint.json'
const MCP_PROTOCOL_VERSION = '2025-03-26'

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

export interface RoblueMcpBridgeOptions {
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
  errorOutput?: NodeJS.WritableStream
  env?: NodeJS.ProcessEnv
  userDataPath: string
  endpointUrl?: string
  version?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function readEndpointFromDisk(userDataPath: string): string | null {
  const filePath = path.join(userDataPath, ROBLUE_MCP_ENDPOINT_FILENAME)
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { url?: unknown }
    if (typeof parsed.url !== 'string') return null
    const parsedUrl = new URL(parsed.url)
    if (parsedUrl.protocol !== 'http:' || parsedUrl.hostname !== '127.0.0.1') {
      return null
    }
    return parsedUrl.toString()
  } catch {
    return null
  }
}

export function createRoblueMcpBridge(options: RoblueMcpBridgeOptions): {
  closed: Promise<void>
  close: () => void
} {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const version = options.version ?? '0.2.0'
  const timeoutMs = options.timeoutMs ?? 20_000

  const writeResponse = (response: JsonRpcResponse): void => {
    options.output.write(`${JSON.stringify(response)}\n`)
  }

  const forwardRpc = async (
    request: JsonRpcRequest
  ): Promise<JsonRpcResponse> => {
    const id = request.id ?? null
    const token = env.ROBLUE_MCP_TOKEN?.trim()
    if (!token) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32001,
          message:
            'ROBLUE_MCP_TOKEN environment variable is not set. Generate a token in Roblue Settings > MCP & Cloud.'
        }
      }
    }

    const endpoint =
      options.endpointUrl ??
      env.ROBLUE_MCP_ENDPOINT?.trim() ??
      readEndpointFromDisk(options.userDataPath)
    if (!endpoint) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32002,
          message:
            'Roblue is not running (or Local MCP Server is disabled in Settings > MCP & Cloud). Open Roblue and enable the Local MCP Server, then retry.'
        }
      }
    }

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: request.method,
          params: request.params ?? {}
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const text = await response.text()
      try {
        const parsed = JSON.parse(text) as JsonRpcResponse
        return { ...parsed, jsonrpc: '2.0', id }
      } catch {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32003,
            message: `Unexpected HTTP ${response.status} response from Roblue MCP server.`
          }
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32002,
          message: `Roblue is not running or could not be reached (${detail}). Open Roblue and enable the Local MCP Server in Settings > MCP & Cloud.`
        }
      }
    }
  }

  const handleLine = async (rawLine: string): Promise<void> => {
    const trimmed = rawLine.trim()
    if (!trimmed) return

    let request: JsonRpcRequest
    try {
      request = JSON.parse(trimmed) as JsonRpcRequest
    } catch {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON.' }
      })
      return
    }

    const method = request.method ?? ''
    if (method.startsWith('notifications/')) {
      return
    }
    const id = request.id ?? null

    if (method === 'initialize') {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'roblue-mcp',
            version
          }
        }
      })
      return
    }

    if (method === 'ping') {
      writeResponse({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list' || method === 'tools/call') {
      const response = await forwardRpc(request)
      writeResponse(response)
      return
    }

    writeResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    })
  }

  const rl = readline.createInterface({
    input: options.input,
    crlfDelay: Infinity
  })

  let chain = Promise.resolve()
  rl.on('line', (line) => {
    chain = chain.then(() => handleLine(line)).catch((error: unknown) => {
      options.errorOutput?.write(
        `[roblue-mcp] ${error instanceof Error ? error.message : String(error)}\n`
      )
    })
  })

  const closed = new Promise<void>((resolve) => {
    rl.once('close', () => {
      void chain.finally(resolve)
    })
  })

  return {
    closed,
    close: () => {
      rl.close()
    }
  }
}

export async function runRoblueMcpBridgeCli(options: {
  userDataPath: string
  version: string
}): Promise<void> {
  const bridge = createRoblueMcpBridge({
    input: process.stdin,
    output: process.stdout,
    errorOutput: process.stderr,
    env: process.env,
    userDataPath: options.userDataPath,
    version: options.version
  })
  await bridge.closed
}
