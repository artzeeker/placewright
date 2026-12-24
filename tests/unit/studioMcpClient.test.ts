import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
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
})
