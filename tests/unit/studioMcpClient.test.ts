import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import {
  MAX_STUDIO_MCP_STDOUT_FRAME_BYTES,
  StudioMcpClient,
  extractMcpText
} from '../../src/main/studio/studioMcpClient'

function createFakeMcp(root: string): string {
  const script = path.resolve(process.cwd(), 'tests', 'fixtures', 'fake-studio-mcp.mjs')
  if (process.platform === 'win32') {
    const launcher = path.join(root, 'fake-studio-mcp.cmd')
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    return launcher
  }
  const launcher = path.join(root, 'fake-studio-mcp')
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(launcher, 0o755)
  return launcher
}

function createScriptLauncher(root: string, name: string, source: string): string {
  const script = path.join(root, `${name}.mjs`)
  writeFileSync(script, source, 'utf8')
  if (process.platform === 'win32') {
    const launcher = path.join(root, `${name}.cmd`)
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    return launcher
  }
  const launcher = path.join(root, name)
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(launcher, 0o755)
  return launcher
}

function buildFakeMcpSource(options: {
  toolCallBody: string
  handshakeDelayMs?: number
}): string {
  const tools = [
    'list_roblox_studios',
    'get_studio_state',
    'start_stop_play',
    'get_console_output',
    'screen_capture'
  ]
  const delay = options.handshakeDelayMs ?? 0
  return `
const tools = ${JSON.stringify(tools)}.map((name) => ({
  name,
  description: 'Fake ' + name,
  inputSchema: { type: 'object', properties: {} }
}))
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}
function sendRaw(line) {
  process.stdout.write(line + '\\n')
}
function toolText(id, text) {
  reply(id, { content: [{ type: 'text', text }] })
}
function toolError(id, text) {
  reply(id, { isError: true, content: [{ type: 'text', text }] })
}
function writeChunked(text, chunkSize) {
  return new Promise((resolve) => {
    let offset = 0
    const next = () => {
      if (offset >= text.length) {
        resolve()
        return
      }
      const piece = text.slice(offset, offset + chunkSize)
      offset += piece.length
      if (process.stdout.write(piece)) setImmediate(next)
      else process.stdout.once('drain', next)
    }
    next()
  })
}
function handle(message) {
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') {
    const respond = () =>
      reply(message.id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'FakeStudioMCP', version: '1.0.0' }
      })
    if (${delay} > 0) setTimeout(respond, ${delay})
    else respond()
    return
  }
  if (message.method === 'notifications/initialized') return
  if (message.method === 'tools/list') {
    reply(message.id, { tools })
    return
  }
  if (message.method === 'tools/call') {
    const id = message.id
    const name = message.params && message.params.name
    const args = (message.params && message.params.arguments) || {}
    ${options.toolCallBody}
  }
}
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += String(chunk)
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    try {
      handle(JSON.parse(line))
    } catch {
      // Ignore malformed input.
    }
  }
})
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
`
}

describe('StudioMcpClient', () => {
  let tempRoot: string
  let stateFile: string
  let client: StudioMcpClient | null

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-studio-client-test-'))
    stateFile = path.join(tempRoot, 'studio-state.json')
    client = null
  })

  afterEach(async () => {
    await client?.close()
    client = null
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('performs the MCP handshake, lists tools, calls tools, and closes cleanly', async () => {
    writeFileSync(
      stateFile,
      JSON.stringify({
        studioOpen: true,
        playing: false,
        consoleText: 'Server booted\nSecond line'
      })
    )
    const launcher = createFakeMcp(tempRoot)
    client = new StudioMcpClient({
      commandPath: launcher,
      env: { ...process.env, FAKE_STUDIO_STATE_FILE: stateFile },
      clientName: 'placewright-test',
      clientVersion: '0.1.0'
    })

    const info = await client.connect()
    expect(info.protocolVersion).toBe('2025-06-18')
    expect(info.serverName).toBe('FakeStudioMCP')
    expect(info.serverVersion).toBe('1.0.0')
    expect(info.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'list_roblox_studios',
        'get_studio_state',
        'start_stop_play',
        'get_console_output',
        'screen_capture'
      ])
    )
    expect(client.isAlive).toBe(true)

    const listed = await client.callTool('list_roblox_studios', {})
    expect(extractMcpText(listed)).toContain('studio-1')

    const consoleResult = await client.callTool('get_console_output', {
      studio_id: 'studio-1'
    })
    expect(extractMcpText(consoleResult)).toContain('Server booted')

    const screenshot = await client.callTool('screen_capture', {
      studio_id: 'studio-1',
      capture_id: 'test-capture'
    })
    expect(screenshot.content?.some((item) => item.type === 'image')).toBe(true)

    await client.callTool('start_stop_play', { studio_id: 'studio-1', is_start: true })
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).playing).toBe(true)

    await client.close()
    expect(client.isAlive).toBe(false)
  })

  it('returns an empty studio list when closed and surfaces tool errors', async () => {
    writeFileSync(stateFile, JSON.stringify({ studioOpen: false }))
    const launcher = createFakeMcp(tempRoot)
    client = new StudioMcpClient({
      commandPath: launcher,
      env: { ...process.env, FAKE_STUDIO_STATE_FILE: stateFile }
    })
    await client.connect()

    const listed = await client.callTool('list_roblox_studios', {})
    expect(JSON.parse(extractMcpText(listed))).toEqual({ studios: [] })

    await expect(
      client.callTool('get_console_output', { studio_id: 'studio-1' })
    ).rejects.toThrow(/No active Roblox Studio/i)
    await expect(
      client.callTool('start_stop_play', { studio_id: 'studio-1', is_start: true })
    ).rejects.toThrow(/No active Roblox Studio/i)
    await expect(
      client.callTool('screen_capture', { studio_id: 'studio-1', capture_id: 'x' })
    ).rejects.toThrow(/No active Roblox Studio/i)
    await expect(
      client.callTool('not_a_real_tool', {}, 3000)
    ).rejects.toThrow(/Unknown tool/i)
  })

  it('rejects connect when the MCP process exits during startup', async () => {
    const launcher = createFakeMcp(tempRoot)
    client = new StudioMcpClient({
      commandPath: launcher,
      env: {
        ...process.env,
        FAKE_STUDIO_STATE_FILE: stateFile,
        FAKE_STUDIO_CRASH: '1'
      }
    })
    await expect(client.connect()).rejects.toThrow(/exited|error/i)
    expect(client.isAlive).toBe(false)
  })

  it('parses a >4MB screenshot frame delivered in chunks without dropping the buffer', async () => {
    const launcher = createScriptLauncher(
      tempRoot,
      'big-frame-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [] }))
      return
    }
    if (name === 'screen_capture') {
      const binary = Buffer.alloc(3900000)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(binary)
      const line =
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'text', text: 'Captured big screenshot' },
              { type: 'image', mimeType: 'image/png', data: binary.toString('base64') }
            ]
          }
        }) + '\\n'
      void writeChunked(line, 64 * 1024)
      return
    }
    toolError(id, 'Unknown tool: ' + name)
        `
      })
    )
    client = new StudioMcpClient({
      commandPath: launcher,
      env: { ...process.env },
      connectTimeoutMs: 5000,
      requestTimeoutMs: 25_000
    })

    await client.connect()
    const screenshot = await client.callTool('screen_capture', {}, 25_000)
    const image = screenshot.content?.find((item) => item.type === 'image')
    expect(image?.mimeType).toBe('image/png')
    expect(image?.data?.length).toBeGreaterThan(5_000_000)
    expect(image?.data?.startsWith('iVBORw0KGgo')).toBe(true)
    expect(client.isAlive).toBe(true)

    const listed = await client.callTool('list_roblox_studios', {})
    expect(extractMcpText(listed)).toContain('studios')
  })

  it('fails cleanly on oversized frames without corrupting subsequent messages', async () => {
    expect(MAX_STUDIO_MCP_STDOUT_FRAME_BYTES).toBe(36 * 1024 * 1024)
    const launcher = createScriptLauncher(
      tempRoot,
      'oversized-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'oversized') {
      sendRaw(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: 'x'.repeat(6000) }] }
        })
      )
      return
    }
    if (name === 'ok') {
      toolText(id, 'ok-after-overflow')
      return
    }
    toolError(id, 'Unknown tool: ' + name)
        `
      })
    )
    client = new StudioMcpClient({
      commandPath: launcher,
      env: { ...process.env },
      maxFrameBytes: 2048,
      requestTimeoutMs: 4000
    })

    await client.connect()
    await expect(client.callTool('oversized', {}, 3000)).rejects.toThrow(
      /exceeded|limit|oversized/i
    )
    const result = await client.callTool('ok', {}, 3000)
    expect(extractMcpText(result)).toBe('ok-after-overflow')
    expect(client.isAlive).toBe(true)
  })

  it('ignores a delayed exit from an old child after a replacement child connects', async () => {
    writeFileSync(stateFile, JSON.stringify({ studioOpen: true }))
    const launcher = createFakeMcp(tempRoot)
    client = new StudioMcpClient({
      commandPath: launcher,
      env: { ...process.env, FAKE_STUDIO_STATE_FILE: stateFile },
      clientName: 'placewright-test'
    })

    await client.connect()
    const firstPid = client.pid
    const closing = client.close()
    const info = await client.connect()
    await closing

    expect(info.serverName).toBe('FakeStudioMCP')
    expect(client.isAlive).toBe(true)
    const listed = await client.callTool('list_roblox_studios', {})
    expect(extractMcpText(listed)).toContain('studio-1')
    expect(client.pid).not.toBe(firstPid)
  })

  it('launches and terminates StudioMCP through ProcessSupervisor when provided', async () => {
    const supervisor = new ProcessSupervisor()
    try {
      const launcher = createFakeMcp(tempRoot)
      client = new StudioMcpClient({
        commandPath: launcher,
        env: { ...process.env, FAKE_STUDIO_STATE_FILE: stateFile },
        supervisor,
        processId: 'test-studio-mcp'
      })
      await client.connect()
      const entries = supervisor.list()
      expect(entries.some((entry) => entry.id === 'test-studio-mcp' && entry.running)).toBe(true)
      await client.close()
      expect(supervisor.list()).toHaveLength(0)
    } finally {
      await supervisor.terminateAll().catch(() => undefined)
    }
  })
})
