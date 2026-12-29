import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RoblueMcpServer,
  tokensEqualConstantTime
} from '../../src/main/mcp/roblueMcpServer'
import {
  ROBLUE_MCP_ENDPOINT_FILENAME,
  createRoblueMcpBridge
} from '../../src/main/mcp/roblueMcpBridge'
import { SecretVault } from '../../src/main/security/secretVault'

function rpcCall(
  endpoint: string,
  body: Record<string, unknown>,
  token?: string
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  return fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  })
}

describe('RoblueMcpServer & stdio bridge', () => {
  let tempRoot: string
  let projectDir: string
  let server: RoblueMcpServer
  let enabled = false

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-mcp-srv-'))
    projectDir = path.join(tempRoot, 'game')
    mkdirSync(projectDir, { recursive: true })
    enabled = false

    const vault = new SecretVault(path.join(tempRoot, 'secrets.json'), {
      encryptionProvider: null,
      allowTestFallback: true
    })

    server = new RoblueMcpServer({
      userDataPath: tempRoot,
      executablePath: 'C:\\Roblue\\Roblue.exe',
      secretVault: vault,
      settingsService: {
        getRoblueMcpEnabled: () => enabled,
        setRoblueMcpEnabled: (next) => {
          enabled = next
          return next
        }
      },
      projectService: {
        list: () => [
          {
            id: 'p1',
            name: 'Obby',
            path: projectDir,
            exists: true,
            createdAt: new Date().toISOString(),
            lastOpenedAt: new Date().toISOString(),
            isGitRepo: false
          }
        ],
        findById: (id) =>
          id === 'p1'
            ? {
                id: 'p1',
                name: 'Obby',
                path: projectDir,
                exists: true,
                createdAt: new Date().toISOString(),
                lastOpenedAt: new Date().toISOString(),
                isGitRepo: false
              }
            : null
      },
      studioService: {
        getCockpitStatus: vi.fn(),
        startRojo: vi.fn(),
        stopRojo: vi.fn(),
        setPlay: vi.fn(),
        getConsole: vi.fn(async () => ({
          text: 'Hello Studio',
          capturedAt: new Date().toISOString()
        })),
        getScreenshot: vi.fn()
      },
      assetsService: {
        list: vi.fn(async () => []),
        exportGlbToPath: vi.fn(async () => ({ exported: true, paths: [], message: 'ok' })),
        exportRbxmxToPath: vi.fn(async () => ({ exported: true, paths: [], message: 'ok' })),
        generate: vi.fn()
      }
    })
  })

  afterEach(async () => {
    await server.stop()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('compares bearer tokens in constant time', () => {
    expect(tokensEqualConstantTime('abc123', 'abc123')).toBe(true)
    expect(tokensEqualConstantTime('abc123', 'abc124')).toBe(false)
    expect(tokensEqualConstantTime('short', 'longer')).toBe(false)
    expect(tokensEqualConstantTime('', '')).toBe(false)
  })

  it('binds loopback only, enforces token rotation/revocation, blocks forbidden tools, and guards paths', async () => {
    const endpoint = await server.start()
    expect(endpoint.startsWith('http://127.0.0.1:')).toBe(true)
    expect(existsSync(path.join(tempRoot, ROBLUE_MCP_ENDPOINT_FILENAME))).toBe(true)

    const { token: token1 } = server.rotateToken()
    expect((await rpcCall(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
    expect((await rpcCall(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'wrong')).status).toBe(401)

    const okList = await rpcCall(endpoint, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, token1)
    expect(okList.status).toBe(200)
    const listJson = (await okList.json()) as { result: { tools: Array<{ name: string }> } }
    expect(listJson.result.tools.some((tool) => tool.name === 'list_projects')).toBe(true)

    const projCall = await rpcCall(
      endpoint,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } },
      token1
    )
    expect(((await projCall.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text).toContain('Obby')

    const planCall = await rpcCall(
      endpoint,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'submit_build_plan',
          arguments: { title: 'Shop Plan', summary: 'Add coins', steps: ['Create module'] }
        }
      },
      token1
    )
    expect(planCall.status).toBe(200)
    expect(server.getStatus().submittedPlans[0]?.title).toBe('Shop Plan')

    const forbidden = await rpcCall(
      endpoint,
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'publish', arguments: {} } },
      token1
    )
    expect(((await forbidden.json()) as { error?: { message: string } }).error?.message).toMatch(/forbidden/i)

    const traversal = await rpcCall(
      endpoint,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'export_asset',
          arguments: { projectId: 'p1', assetId: 'a1', format: 'glb', outputPath: '../evil.glb' }
        }
      },
      token1
    )
    expect(((await traversal.json()) as { error?: { message: string } }).error?.message).toMatch(/inside the selected project/i)

    const { token: token2 } = server.rotateToken()
    expect((await rpcCall(endpoint, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, token1)).status).toBe(401)
    expect((await rpcCall(endpoint, { jsonrpc: '2.0', id: 8, method: 'tools/list' }, token2)).status).toBe(200)

    server.revokeToken()
    expect((await rpcCall(endpoint, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, token2)).status).toBe(401)
  })

  it('bridges stdio MCP requests to the running server and handles shutdown gracefully', async () => {
    await server.start()
    const { token } = server.rotateToken()

    const runBridge = async (lines: string[]): Promise<Array<{ id: number | null; result?: unknown; error?: { message: string } }>> => {
      const input = new PassThrough()
      const output = new PassThrough()
      const outChunks: string[] = []
      output.on('data', (chunk) => outChunks.push(String(chunk)))
      const bridge = createRoblueMcpBridge({
        input,
        output,
        userDataPath: tempRoot,
        env: { ROBLUE_MCP_TOKEN: token }
      })
      for (const line of lines) input.write(`${line}\n`)
      input.end()
      await bridge.closed
      return outChunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    }

    const online = await runBridge([
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    ])
    expect(online[0]?.result).toBeTruthy()
    expect(online[1]?.result).toBeTruthy()

    await server.stop()
    expect(existsSync(path.join(tempRoot, ROBLUE_MCP_ENDPOINT_FILENAME))).toBe(false)

    const offline = await runBridge([
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    ])
    expect(offline[0]?.error?.message).toMatch(/not running/i)
  })
})
