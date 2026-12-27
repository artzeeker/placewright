import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_ROBLOX_MCP_ID,
  type StudioInstallationInfo
} from '@shared/contracts'
import { AppDatabase } from '../../src/main/database/database'
import { McpRepository } from '../../src/main/database/mcpRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { GitHubAuthService } from '../../src/main/git/githubAuthService'
import { Logger } from '../../src/main/logging/logger'
import { McpService } from '../../src/main/mcp/mcpService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { SecretVault } from '../../src/main/security/secretVault'
import { SettingsService } from '../../src/main/settings/settingsService'

const fakeStudioMcpScript = fileURLToPath(
  new URL('../fixtures/fake-studio-mcp.mjs', import.meta.url)
)

function makeStudioInfo(
  mcpExecutable: string | null,
  installed = mcpExecutable !== null
): StudioInstallationInfo {
  return {
    installed,
    versionDir: mcpExecutable ? path.dirname(mcpExecutable) : null,
    studioExecutable: null,
    mcpExecutable,
    batchPath: null,
    override: Boolean(mcpExecutable)
  }
}

describe('McpService', () => {
  let tempRoot: string
  let database: AppDatabase
  let repository: McpRepository
  let supervisor: ProcessSupervisor
  let studioMcpLauncher: string
  let studioSnapshot: { info: StudioInstallationInfo; error: string | null }

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-mcp-test-'))
    if (process.platform === 'win32') {
      studioMcpLauncher = path.join(tempRoot, 'fake-studio-mcp.cmd')
      writeFileSync(
        studioMcpLauncher,
        `@echo off\r\n"${process.execPath}" "${fakeStudioMcpScript}" %*\r\n`
      )
    } else {
      studioMcpLauncher = path.join(tempRoot, 'fake-studio-mcp.sh')
      writeFileSync(
        studioMcpLauncher,
        `#!/bin/sh\nexec "${process.execPath}" "${fakeStudioMcpScript}" "$@"\n`
      )
      chmodSync(studioMcpLauncher, 0o755)
    }

    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    repository = new McpRepository(database.connection)
    supervisor = new ProcessSupervisor()
    studioSnapshot = {
      info: makeStudioInfo(studioMcpLauncher),
      error: null
    }
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function createService(env: NodeJS.ProcessEnv = process.env): McpService {
    return new McpService({
      repository,
      getStudioSnapshot: async () => studioSnapshot,
      supervisor,
      logger: new Logger(),
      appVersion: '0.1.0',
      env
    })
  }

  it('always exposes built-in required roblox-studio first and locks mutations', async () => {
    const service = createService()
    const readyList = await service.list()
    expect(readyList).toHaveLength(1)
    expect(readyList[0]).toMatchObject({
      id: BUILTIN_ROBLOX_MCP_ID,
      name: BUILTIN_ROBLOX_MCP_ID,
      displayName: 'Roblox Studio MCP',
      transport: 'stdio',
      builtIn: true,
      required: true,
      enabled: true,
      status: 'ready',
      resolvedCommand: studioMcpLauncher,
      args: ['--stdio']
    })

    expect(() =>
      service.update(BUILTIN_ROBLOX_MCP_ID, {
        name: 'custom',
        transport: 'http',
        url: 'http://127.0.0.1:9999'
      })
    ).toThrow(/required/i)
    expect(() => service.setEnabled(BUILTIN_ROBLOX_MCP_ID, false)).toThrow(/required/i)
    expect(() => service.delete(BUILTIN_ROBLOX_MCP_ID)).toThrow(/required/i)

    studioSnapshot = { info: makeStudioInfo(null, false), error: null }
    expect((await service.list())[0].status).toBe('missing')

    studioSnapshot = {
      info: makeStudioInfo(null, true),
      error: 'Override path does not exist'
    }
    expect((await service.list())[0]).toMatchObject({
      status: 'broken',
      statusMessage: 'Override path does not exist'
    })
  })

  it('supports CRUD, persistence, and validates custom server inputs', async () => {
    const service = createService()

    const createdHttp = service.create({
      name: 'docs-http',
      transport: 'http',
      url: 'http://127.0.0.1:8080/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer secret-token' }]
    })
    expect(createdHttp).toMatchObject({
      name: 'docs-http',
      transport: 'http',
      enabled: true,
      status: 'ready',
      url: 'http://127.0.0.1:8080/mcp'
    })

    const createdStdio = service.create({
      name: 'local-stdio',
      transport: 'stdio',
      command: studioMcpLauncher,
      args: ['--stdio'],
      env: [{ name: 'DEMO_FLAG', value: '1' }]
    })
    expect(createdStdio.status).toBe('ready')
    expect(createdStdio.resolvedCommand).toBe(path.resolve(studioMcpLauncher))

    const updated = service.update(createdHttp.id, {
      name: 'docs-http-v2',
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: []
    })
    expect(updated.name).toBe('docs-http-v2')
    expect(service.setEnabled(updated.id, false).status).toBe('disabled')

    const reloaded = createService()
    const list = await reloaded.list()
    expect(list.map((s) => s.name)).toEqual([
      'roblox-studio',
      'docs-http-v2',
      'local-stdio'
    ])

    reloaded.delete(createdStdio.id)
    expect((await reloaded.list()).map((s) => s.name)).toEqual([
      'roblox-studio',
      'docs-http-v2'
    ])

    // Validation failures
    expect(() =>
      service.create({ name: 'roblox-studio', transport: 'http', url: 'http://127.0.0.1/mcp' })
    ).toThrow(/reserved/i)
    expect(() =>
      service.create({ name: 'bad name!', transport: 'http', url: 'http://127.0.0.1/mcp' })
    ).toThrow()
    expect(() =>
      service.create({ name: 'docs-http-v2', transport: 'http', url: 'http://127.0.0.1/mcp' })
    ).toThrow(/already exists/i)
    expect(() =>
      service.create({ name: 'unc-srv', transport: 'stdio', command: '\\\\server\\share\\x.exe' })
    ).toThrow(/UNC/i)
    expect(() =>
      service.create({ name: 'bad-url', transport: 'http', url: 'ftp://example.com/mcp' })
    ).toThrow()
    expect(() =>
      service.create({
        name: 'bad-hdr',
        transport: 'http',
        url: 'http://127.0.0.1/mcp',
        headers: [{ name: 'X-Test', value: 'ok\r\nevil: 1' }]
      })
    ).toThrow()
    expect(() =>
      service.create({
        name: 'bad-env',
        transport: 'stdio',
        command: studioMcpLauncher,
        env: [{ name: '123INVALID', value: '1' }]
      })
    ).toThrow()
  })

  it('filters resolved ACP mcpServers by agent capabilities and omits type on stdio entries', async () => {
    const service = createService()
    service.create({
      name: 'custom-http',
      transport: 'http',
      url: 'http://127.0.0.1:4001/mcp'
    })
    service.create({
      name: 'custom-sse',
      transport: 'sse',
      url: 'http://127.0.0.1:4002/sse'
    })
    service.create({
      name: 'disabled-http',
      transport: 'http',
      enabled: false,
      url: 'http://127.0.0.1:4003/mcp'
    })

    const full = await service.resolveForAgent({
      mcpCapabilities: { http: true, sse: true }
    })
    expect(full.activeNames).toEqual(['roblox-studio', 'custom-http', 'custom-sse'])
    expect(full.skipped).toEqual([])
    const stdioEntry = full.servers.find((s) => s.name === 'roblox-studio')
    expect(stdioEntry).toBeDefined()
    expect('type' in stdioEntry!).toBe(false)
    expect(full.servers.find((s) => s.name === 'custom-http')).toMatchObject({
      type: 'http',
      name: 'custom-http'
    })
    expect(full.servers.find((s) => s.name === 'custom-sse')).toMatchObject({
      type: 'sse',
      name: 'custom-sse'
    })

    const dsh = await service.resolveForAgent({
      mcpCapabilities: { http: true }
    })
    expect(dsh.activeNames).toEqual(['roblox-studio', 'custom-http'])
    expect(dsh.skipped).toEqual([
      expect.objectContaining({ name: 'custom-sse', required: false })
    ])

    studioSnapshot = { info: makeStudioInfo(null, false), error: null }
    const stdioOnlyMissing = await service.resolveForAgent({})
    expect(stdioOnlyMissing.activeNames).toEqual([])
    expect(stdioOnlyMissing.skipped.some((entry) => entry.name === 'roblox-studio' && entry.required)).toBe(true)
  })

  it('probes stdio, http (JSON and SSE), and sse MCP servers and redacts errors', async () => {
    const service = createService()

    const stdioProbe = await service.probeServer(BUILTIN_ROBLOX_MCP_ID)
    expect(stdioProbe.ok).toBe(true)
    expect(stdioProbe.protocolVersion).toBe('2025-06-18')
    expect(stdioProbe.toolCount).toBe(5)
    expect(stdioProbe.tools.map((t) => t.name)).toContain('list_roblox_studios')
    expect(stdioProbe.tools.map((t) => t.name)).toContain('screen_capture')

    const httpJsonServer = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        const msg = JSON.parse(body || '{}') as { id?: number; method?: string }
        if (msg.method === 'initialize') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Mcp-Session-Id': 'sess-json'
          })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                serverInfo: { name: 'json-mcp', version: '1.0.0' }
              }
            })
          )
        } else if (msg.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'json_ping', description: 'Ping JSON' }] }
            })
          )
        } else {
          res.writeHead(202)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => httpJsonServer.listen(0, '127.0.0.1', resolve))
    const jsonPort = (httpJsonServer.address() as { port: number }).port

    const httpSseBodyServer = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        const msg = JSON.parse(body || '{}') as { id?: number; method?: string }
        if (msg.method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-06-18',
                serverInfo: { name: 'stream-http-mcp', version: '2.0.0' }
              }
            })}\n\n`
          )
        } else if (msg.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'stream_tool' }] }
            })}\n\n`
          )
        } else {
          res.writeHead(202)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => httpSseBodyServer.listen(0, '127.0.0.1', resolve))
    const streamPort = (httpSseBodyServer.address() as { port: number }).port

    const activeSseResponses: http.ServerResponse[] = []
    const sseServer = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        })
        activeSseResponses.push(res)
        res.write('event: endpoint\ndata: /messages\n\n')
        return
      }
      if (req.method === 'POST' && req.url === '/messages') {
        let body = ''
        req.on('data', (chunk) => {
          body += chunk
        })
        req.on('end', () => {
          const msg = JSON.parse(body || '{}') as { id?: number; method?: string }
          res.writeHead(202)
          res.end()
          const target = activeSseResponses[activeSseResponses.length - 1]
          if (msg.method === 'initialize') {
            target?.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  protocolVersion: '2024-11-05',
                  serverInfo: { name: 'sse-mcp', version: '0.5.0' }
                }
              })}\n\n`
            )
          } else if (msg.method === 'tools/list') {
            target?.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { tools: [{ name: 'sse_tool', description: 'From SSE' }] }
              })}\n\n`
            )
          }
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve))
    const ssePort = (sseServer.address() as { port: number }).port

    try {
      const jsonSrv = service.create({
        name: 'http-json',
        transport: 'http',
        url: `http://127.0.0.1:${jsonPort}/mcp`
      })
      const jsonResult = await service.probeServer(jsonSrv.id)
      expect(jsonResult).toMatchObject({
        ok: true,
        serverName: 'json-mcp',
        toolCount: 1
      })
      expect(jsonResult.tools[0].name).toBe('json_ping')

      const streamSrv = service.create({
        name: 'http-stream',
        transport: 'http',
        url: `http://127.0.0.1:${streamPort}/mcp`
      })
      const streamResult = await service.probeServer(streamSrv.id)
      expect(streamResult).toMatchObject({
        ok: true,
        serverName: 'stream-http-mcp',
        toolCount: 1
      })
      expect(streamResult.tools[0].name).toBe('stream_tool')

      const sseSrv = service.create({
        name: 'sse-demo',
        transport: 'sse',
        url: `http://127.0.0.1:${ssePort}/sse`
      })
      const sseResult = await service.probeServer(sseSrv.id)
      expect(sseResult).toMatchObject({
        ok: true,
        serverName: 'sse-mcp',
        toolCount: 1
      })
      expect(sseResult.tools[0].name).toBe('sse_tool')
    } finally {
      for (const stream of activeSseResponses) {
        stream.end()
      }
      await Promise.all([
        new Promise<void>((resolve) => httpJsonServer.close(() => resolve())),
        new Promise<void>((resolve) => httpSseBodyServer.close(() => resolve())),
        new Promise<void>((resolve) => sseServer.close(() => resolve()))
      ])
    }

    const secretService = new McpService({
      repository,
      getStudioSnapshot: async () => studioSnapshot,
      supervisor,
      logger: new Logger(),
      fetchImpl: async () => {
        throw new Error('Failed with Bearer supersecret123')
      }
    })
    const failing = secretService.create({
      name: 'failing-http',
      transport: 'http',
      url: 'http://127.0.0.1:9999/mcp'
    })
    const failedProbe = await secretService.probeServer(failing.id)
    expect(failedProbe.ok).toBe(false)
    expect(failedProbe.error).toContain('[redacted]')
    expect(failedProbe.error).not.toContain('supersecret123')
  })

  it('supports zero-install remote presets and injects GitHub Bearer token only at runtime', async () => {
    const settingsService = new SettingsService(new SettingsRepository(database.connection))
    const vault = new SecretVault(path.join(tempRoot, 'vault.json'), {
      encryptionProvider: null,
      allowTestFallback: true
    })
    const githubAuth = new GitHubAuthService({
      vault,
      settingsService,
      logger: new Logger(),
      fetchFn: async () =>
        new Response(JSON.stringify({ login: 'mcpuser', name: 'MCP User', email: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    })
    let seenAuthHeader: string | null = null
    const service = new McpService({
      repository,
      getStudioSnapshot: async () => studioSnapshot,
      githubAuth,
      supervisor,
      logger: new Logger(),
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers)
        seenAuthHeader = headers.get('Authorization')
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string }
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { protocolVersion: '2025-06-18', serverInfo: { name: 'gh-mcp' } }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
    })

    const initialPresets = service.listPresets()
    expect(initialPresets.map((p) => p.id)).toContain('github-remote')
    expect(initialPresets.map((p) => p.id)).toContain('context7')
    expect(() => service.enablePreset('github-remote')).toThrow(/Sign in to GitHub/i)

    const context7 = service.enablePreset('context7')
    expect(context7.transport).toBe('http')

    await githubAuth.setPersonalAccessToken('ghp_runtime_only_9876')
    const ghPreset = service.enablePreset('github-remote')
    // Placeholder stored in DB — raw token MUST NEVER be persisted in SQLite.
    const stored = repository.findById(ghPreset.id)
    expect(JSON.stringify(stored)).toContain('{{GITHUB_TOKEN}}')
    expect(JSON.stringify(stored)).not.toContain('ghp_runtime_only_9876')

    const bundle = await service.resolveForAgent({ mcpCapabilities: { http: true } })
    const ghEntry = bundle.servers.find((s) => s.name === 'github') as {
      headers?: Array<{ name: string; value: string }>
    }
    expect(ghEntry?.headers).toEqual([
      { name: 'Authorization', value: 'Bearer ghp_runtime_only_9876' }
    ])

    const probe = await service.probeServer(ghPreset.id)
    expect(probe.ok).toBe(true)
    expect(seenAuthHeader).toBe('Bearer ghp_runtime_only_9876')
  })
})
