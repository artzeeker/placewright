import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { ProjectService } from '../../src/main/projects/projectService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import {
  StudioService,
  extractImageFromMcp,
  inferPlayState,
  readRobloxVfsGrantDirectories
} from '../../src/main/studio/studioService'

vi.setConfig({ testTimeout: 30_000 })

function createEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const managed = new Set([
    'ROBLUE_STUDIO_MCP_PATH',
    'ROBLUE_STUDIO_VERSIONS_DIR',
    'ROBLUE_ROJO_PATH',
    'FAKE_STUDIO_STATE_FILE',
    'FAKE_STUDIO_TOOL_SET',
    'FAKE_STUDIO_CRASH',
    'FAKE_ROJO_FAIL',
    'FAKE_ROJO_BAD_VERSION',
    'FAKE_ROJO_MARKER'
  ])
  for (const key of Object.keys(env)) {
    if (managed.has(key.toUpperCase())) {
      delete env[key]
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      for (const existing of Object.keys(env)) {
        if (existing.toUpperCase() === key.toUpperCase()) delete env[existing]
      }
    } else {
      env[key] = value
    }
  }
  return env
}

function createWrapper(root: string, name: string, fixtureFile: string): string {
  const script = path.resolve(process.cwd(), 'tests', 'fixtures', fixtureFile)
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

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const TINY_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
  0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]).toString('base64')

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
function toolText(id, text) {
  reply(id, { content: [{ type: 'text', text }] })
}
function toolError(id, text) {
  reply(id, { isError: true, content: [{ type: 'text', text }] })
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

const SLOW_ROJO_SOURCE = `
import http from 'node:http'
import process from 'node:process'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('Rojo 7.7.1')
  process.exit(0)
}
if (args[0] === 'serve') {
  const portIndex = args.indexOf('--port')
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 34872
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ version: '7.7.1', path: request.url }))
  })
  setTimeout(() => {
    server.listen(port, '127.0.0.1', () => {
      console.log('Rojo server listening at http://127.0.0.1:' + port)
    })
  }, 1500)
  process.on('SIGTERM', () => process.exit(0))
  process.on('SIGINT', () => process.exit(0))
}
`

const ADDRESS_IN_USE_ROJO_SOURCE = `
import fs from 'node:fs'
import http from 'node:http'
import process from 'node:process'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('Rojo 7.7.1')
  process.exit(0)
}
if (args[0] === 'serve') {
  const portIndex = args.indexOf('--port')
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 34872
  const marker = process.env.FAKE_ROJO_MARKER
  if (marker && !fs.existsSync(marker)) {
    fs.writeFileSync(marker, String(port), 'utf8')
    console.error('Error: listen EADDRINUSE: address already in use 127.0.0.1:' + port)
    process.exit(1)
  }
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ version: '7.7.1', path: request.url }))
  })
  server.listen(port, '127.0.0.1', () => {
    console.log('Rojo server listening at http://127.0.0.1:' + port)
  })
  process.on('SIGTERM', () => server.close(() => process.exit(0)))
  process.on('SIGINT', () => server.close(() => process.exit(0)))
}
`

describe('StudioService', () => {
  let tempRoot: string
  let projectDir: string
  let database: AppDatabase
  let projectService: ProjectService
  let projectId: string
  let supervisor: ProcessSupervisor
  let stateFile: string
  let fakeMcp: string
  let fakeRojo: string
  let emptyVersionsDir: string
  let services: StudioService[]

  const realRojoPath = path.join(
    process.env.USERPROFILE ?? os.homedir(),
    '.rokit',
    'bin',
    process.platform === 'win32' ? 'rojo.exe' : 'rojo'
  )
  const realStudioVersionsDir = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
    'Roblox',
    'Versions'
  )
  function detectRealStudioMcp(): boolean {
    try {
      if (!existsSync(realStudioVersionsDir)) return false
      return readdirSync(realStudioVersionsDir).some((name) =>
        existsSync(path.join(realStudioVersionsDir, name, 'StudioMCP.exe'))
      )
    } catch {
      return false
    }
  }
  const realStudioInstalled = detectRealStudioMcp()

  function writeProjectFiles(directory: string): void {
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      path.join(directory, 'default.project.json'),
      '{"name":"Studio Project","tree":{"$className":"DataModel"}}\n'
    )
    writeFileSync(
      path.join(directory, 'rokit.toml'),
      '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n'
    )
  }

  function writeState(state: Record<string, unknown>): void {
    writeFileSync(stateFile, JSON.stringify(state), 'utf8')
  }

  function readState(): Record<string, unknown> {
    return JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>
  }

  function makeService(overrides: Record<string, string | undefined> = {}): StudioService {
    const service = new StudioService({
      projectService,
      supervisor,
      env: createEnv({
        ROBLUE_STUDIO_MCP_PATH: fakeMcp,
        ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir,
        ROBLUE_ROJO_PATH: fakeRojo,
        FAKE_STUDIO_STATE_FILE: stateFile,
        ...overrides
      }),
      appVersion: '0.1.0'
    })
    services.push(service)
    return service
  }

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-studio-service-test-'))
    projectDir = path.join(tempRoot, 'Studio Project')
    writeProjectFiles(projectDir)
    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    projectService = new ProjectService(new ProjectRepository(database.connection))
    projectId = projectService.register(projectDir).id
    supervisor = new ProcessSupervisor()
    stateFile = path.join(tempRoot, 'studio-state.json')
    writeState({ studioOpen: false })
    fakeMcp = createWrapper(tempRoot, 'fake-studio-mcp', 'fake-studio-mcp.mjs')
    fakeRojo = createWrapper(tempRoot, 'fake-rojo', 'fake-rojo.mjs')
    emptyVersionsDir = path.join(tempRoot, 'no-studio-installed')
    mkdirSync(emptyVersionsDir, { recursive: true })
    services = []
  })

  afterEach(async () => {
    for (const service of services) {
      await service.shutdown().catch(() => undefined)
    }
    await supervisor.terminateAll().catch(() => undefined)
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('reports a missing Studio installation accurately without false-ready controls', async () => {
    const service = makeService({
      ROBLUE_STUDIO_MCP_PATH: undefined,
      ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir
    })

    const status = await service.getCockpitStatus(projectId)
    expect(status.installation.installed).toBe(false)
    expect(status.mcp.state).toBe('unavailable')
    expect(status.mcp.supported).toBe(false)
    expect(status.studios).toEqual([])
    expect(status.message).toMatch(/Roblox Studio was not found/i)
    expect(status.rojo.state).toBe('stopped')

    await expect(service.getScreenshot(projectId, 'studio-1')).rejects.toThrow(
      /Roblox Studio was not found/i
    )

    const badOverride = makeService({
      ROBLUE_STUDIO_MCP_PATH: path.join(tempRoot, 'missing-mcp.exe'),
      ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir
    })
    const badStatus = await badOverride.getCockpitStatus(projectId)
    expect(badStatus.mcp.state).toBe('unavailable')
    expect(badStatus.message).toMatch(/does not exist/i)
  })

  it('reports closed and unsupported Studio states and then runs open-state playtest, console, and screenshot calls', async () => {
    const service = makeService()
    const closed = await service.getCockpitStatus(projectId)
    expect(closed.mcp.state).toBe('connected')
    expect(closed.mcp.supported).toBe(true)
    expect(closed.mcp.missingTools).toEqual([])
    expect(closed.mcp.toolCount).toBe(5)
    expect(closed.studios).toEqual([])
    expect(closed.message).toMatch(/closed|running, but no active|No active Roblox Studio instance/i)
    expect(
      supervisor
        .list()
        .some((entry) => entry.id === 'studio-mcp' && entry.pid === closed.mcp.pid)
    ).toBe(true)

    await expect(service.setPlay(projectId, 'studio-1', true)).rejects.toThrow(
      /No active Roblox Studio/i
    )
    await expect(service.getConsole(projectId, 'studio-1')).rejects.toThrow(
      /No active Roblox Studio/i
    )
    await expect(service.getScreenshot(projectId, 'studio-1')).rejects.toThrow(
      /No active Roblox Studio/i
    )

    writeState({
      studioOpen: true,
      playing: false,
      consoleText: '[Server] Booted\n'
    })
    const open = await service.getCockpitStatus(projectId)
    expect(open.studios).toHaveLength(1)
    expect(open.studios[0]).toMatchObject({
      id: 'studio-1',
      name: 'Neon Runners - Place1',
      mode: 'Edit',
      isPlaying: false
    })
    expect(open.message).toBeNull()

    const consoleResult = await service.getConsole(projectId, 'studio-1')
    expect(consoleResult.text).toBe('[Server] Booted\n')
    expect(Number.isNaN(Date.parse(consoleResult.capturedAt))).toBe(false)

    writeState({
      studioOpen: true,
      playing: false,
      consoleText: '[Server] Booted\n[Server] Second line\n'
    })
    expect((await service.getConsole(projectId, 'studio-1')).text).toContain('Second line')

    const screenshot = await service.getScreenshot(projectId, 'studio-1')
    expect(screenshot.dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(screenshot.mimeType).toBe('image/png')
    expect(screenshot.note).toBe('Captured screenshot')
    expect(screenshot.width).toBeNull()

    const playing = await service.setPlay(projectId, 'studio-1', true)
    expect(playing.studios[0]).toMatchObject({ mode: 'Play', isPlaying: true })
    expect(readState().playing).toBe(true)

    const stopped = await service.setPlay(projectId, 'studio-1', false)
    expect(stopped.studios[0]).toMatchObject({ mode: 'Edit', isPlaying: false })
    expect(readState().playing).toBe(false)

    writeState({ studioOpen: false })
    const closedAgain = await service.getCockpitStatus(projectId)
    expect(closedAgain.studios).toEqual([])
    expect(closedAgain.message).toMatch(/closed|running, but no active|No active Roblox Studio instance/i)

    const unsupported = makeService({ FAKE_STUDIO_TOOL_SET: 'minimal' })
    const unsupportedStatus = await unsupported.getCockpitStatus(projectId)
    expect(unsupportedStatus.mcp.state).toBe('unsupported')
    expect(unsupportedStatus.mcp.supported).toBe(false)
    expect(unsupportedStatus.mcp.missingTools).toEqual(
      expect.arrayContaining(['get_studio_state', 'start_stop_play', 'get_console_output', 'screen_capture'])
    )
    expect(unsupportedStatus.studios).toEqual([])
    expect(unsupportedStatus.message).toMatch(/missing required cockpit tools/i)
    await expect(unsupported.setPlay(projectId, 'studio-1', true)).rejects.toThrow(
      /missing required cockpit tools/i
    )
  })

  it('surfaces MCP startup failures without reporting a ready state', async () => {
    const service = makeService({ FAKE_STUDIO_CRASH: '1' })
    const status = await service.getCockpitStatus(projectId)
    expect(status.installation.installed).toBe(true)
    expect(status.mcp.state).toBe('error')
    expect(status.mcp.supported).toBe(false)
    expect(status.studios).toEqual([])
    expect(status.message).toMatch(/Could not connect to Roblox Studio MCP/i)
    await expect(service.getConsole(projectId, 'studio-1')).rejects.toThrow(
      /Could not connect to Roblox Studio MCP/i
    )
  })

  it('starts, reports, and stops the Rojo server through a long-lived process', async () => {
    const service = makeService()
    const initial = await service.getCockpitStatus(projectId)
    expect(initial.rojo).toMatchObject({
      state: 'stopped',
      version: 'Rojo 7.7.1',
      projectFile: 'default.project.json',
      launcher: fakeRojo,
      port: null
    })

    const started = await service.startRojo(projectId)
    expect(started.rojo.state).toBe('running')
    expect(started.rojo.port).toBeGreaterThanOrEqual(34872)
    expect(started.rojo.url).toBe(`http://127.0.0.1:${started.rojo.port}`)
    expect(started.rojo.pid).toBeGreaterThan(0)
    expect(started.rojo.output.join('\n')).toMatch(/Rojo server listening/i)
    const response = await fetch(started.rojo.url as string)
    expect(await response.json()).toMatchObject({ version: '7.7.1' })

    const again = await service.getCockpitStatus(projectId)
    expect(again.rojo.state).toBe('running')
    expect(again.rojo.port).toBe(started.rojo.port)
    expect(again.rojo.pid).toBe(started.rojo.pid)

    const secondProjectDir = path.join(tempRoot, 'Second Studio Project')
    writeProjectFiles(secondProjectDir)
    const secondProjectId = projectService.register(secondProjectDir).id
    const otherStatus = await service.getCockpitStatus(secondProjectId)
    expect(otherStatus.rojo.state).toBe('running')
    expect(otherStatus.rojo.projectId).toBe(projectId)
    await expect(service.startRojo(secondProjectId)).rejects.toThrow(/another project/i)

    const stopped = await service.stopRojo(projectId)
    expect(stopped.rojo.state).toBe('stopped')
    expect(stopped.rojo.port).toBeNull()
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
    expect((await service.stopRojo(projectId)).rojo.state).toBe('stopped')
  })

  it('reports missing Rojo project files, bad launchers, and failed server startup', async () => {
    const noFileDir = path.join(tempRoot, 'No Project File')
    mkdirSync(noFileDir, { recursive: true })
    const noFileId = projectService.register(noFileDir).id
    const service = makeService()
    const unavailable = await service.getCockpitStatus(noFileId)
    expect(unavailable.rojo.state).toBe('unavailable')
    expect(unavailable.rojo.message).toMatch(/No Rojo project file/i)
    await expect(service.startRojo(noFileId)).rejects.toThrow(/No Rojo project file/i)

    const badVersion = makeService({ FAKE_ROJO_BAD_VERSION: '1' })
    const badProbe = await badVersion.getCockpitStatus(projectId)
    expect(badProbe.rojo.state).toBe('unavailable')
    expect(badProbe.rojo.message).toMatch(/could not run|rokit install/i)
    await expect(badVersion.startRojo(projectId)).rejects.toThrow(/could not run|rokit install/i)

    const failing = makeService({ FAKE_ROJO_FAIL: '1' })
    await expect(failing.startRojo(projectId)).rejects.toThrow(
      /Rojo server exited unexpectedly|fake rojo failed to serve/i
    )
    const failedStatus = await failing.getCockpitStatus(projectId)
    expect(failedStatus.rojo.state).toBe('error')
    expect(failedStatus.rojo.message).toMatch(/fake rojo failed to serve/i)
    expect(failedStatus.rojo.port).toBeNull()
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
  })

  it.skipIf(!existsSync(realRojoPath))('starts and stops a real cached Rojo server when available', async () => {
    const service = makeService({
      ROBLUE_ROJO_PATH: realRojoPath,
      ROBLUE_STUDIO_MCP_PATH: undefined,
      ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir
    })
    const initial = await service.getCockpitStatus(projectId)
    expect(initial.rojo.state).toBe('stopped')
    expect(initial.rojo.version).toMatch(/Rojo/i)
    const started = await service.startRojo(projectId)
    expect(started.rojo.state).toBe('running')
    expect(started.rojo.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const response = await fetch(started.rojo.url as string)
    expect(response.status).toBeLessThan(500)
    const stopped = await service.stopRojo(projectId)
    expect(stopped.rojo.state).toBe('stopped')
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
  })

  it.skipIf(!realStudioInstalled)('connects to the real Studio MCP proxy when Roblox Studio is installed', async () => {
    const realEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const key of Object.keys(realEnv)) {
      if (
        /^ROBLUE_(STUDIO|ROJO)/i.test(key) ||
        /^FAKE_(STUDIO|ROJO)/i.test(key)
      ) {
        delete realEnv[key]
      }
    }
    const realService = new StudioService({
      projectService,
      supervisor,
      env: realEnv,
      appVersion: '0.1.0'
    })
    services.push(realService)

    const status = await realService.getCockpitStatus(projectId)
    expect(status.installation.installed).toBe(true)
    expect(status.mcp.state).toBe('connected')
    expect(status.mcp.supported).toBe(true)
    expect(status.mcp.missingTools).toEqual([])
    expect(status.mcp.toolCount).toBeGreaterThanOrEqual(5)
    expect(status.mcp.protocolVersion).toBe('2025-06-18')
    if (status.studioProcessRunning === false) {
      expect(status.studios).toEqual([])
      expect(status.message).toMatch(/Studio is closed|No active Roblox Studio instance/i)
    }
    await realService.shutdown()
  })

  it('shares a single MCP connection across concurrent callers without resetting on tool errors', async () => {
    const slowMcp = createScriptLauncher(
      tempRoot,
      'slow-studio-mcp',
      buildFakeMcpSource({
        handshakeDelayMs: 300,
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [] }))
      return
    }
    if (name === 'get_console_output') {
      toolError(id, 'No active Roblox Studio instance is connected.')
      return
    }
    toolError(id, 'No active Roblox Studio instance is connected.')
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: slowMcp })

    const [firstResult, secondResult, consoleResult] = await Promise.allSettled([
      service.getCockpitStatus(projectId),
      service.getCockpitStatus(projectId),
      service.getConsole(projectId, 'studio-1')
    ])

    expect(firstResult.status).toBe('fulfilled')
    expect(secondResult.status).toBe('fulfilled')
    expect(consoleResult.status).toBe('rejected')
    if (firstResult.status !== 'fulfilled' || secondResult.status !== 'fulfilled') {
      throw new Error('Expected both cockpit status calls to succeed.')
    }
    if (consoleResult.status === 'rejected') {
      expect(String(consoleResult.reason)).toMatch(/No active Roblox Studio/i)
    }
    expect(firstResult.value.mcp.state).toBe('connected')
    expect(secondResult.value.mcp.state).toBe('connected')
    expect(firstResult.value.mcp.pid).toBe(secondResult.value.mcp.pid)

    const mcpProcesses = supervisor.list().filter((entry) => entry.id.startsWith('studio-mcp'))
    expect(mcpProcesses).toHaveLength(1)
    expect(mcpProcesses[0].running).toBe(true)

    // The application-level tool error above must not tear down the persistent session.
    const after = await service.getCockpitStatus(projectId)
    expect(after.mcp.state).toBe('connected')
    expect(after.mcp.pid).toBe(firstResult.value.mcp.pid)
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-mcp'))).toHaveLength(1)
  })

  it('keeps the MCP session alive when a snapshot tool call returns isError', async () => {
    const errorMcp = createScriptLauncher(
      tempRoot,
      'tool-error-studio-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolError(id, 'Transient studio tool failure')
      return
    }
    toolText(id, '{}')
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: errorMcp })

    const first = await service.getCockpitStatus(projectId)
    expect(first.mcp.state).toBe('error')
    expect(first.mcp.message).toMatch(/Transient studio tool failure|Roblox Studio MCP request failed/i)
    const firstProcesses = supervisor.list().filter((entry) => entry.id.startsWith('studio-mcp'))
    expect(firstProcesses).toHaveLength(1)
    expect(firstProcesses[0].running).toBe(true)
    const pid = firstProcesses[0].pid

    const second = await service.getCockpitStatus(projectId)
    expect(second.mcp.message).toMatch(/Transient studio tool failure|Roblox Studio MCP request failed/i)
    const secondProcesses = supervisor.list().filter((entry) => entry.id.startsWith('studio-mcp'))
    expect(secondProcesses).toHaveLength(1)
    expect(secondProcesses[0].pid).toBe(pid)
  })

  it('reports a missing ROBLUE_ROJO_PATH override instead of suggesting rokit install', async () => {
    const missingOverride = path.join(tempRoot, 'missing-rojo.exe')
    const service = makeService({ ROBLUE_ROJO_PATH: missingOverride })

    const status = await service.getCockpitStatus(projectId)
    expect(status.rojo.state).toBe('unavailable')
    expect(status.rojo.message).toMatch(/ROBLUE_ROJO_PATH/i)
    expect(status.rojo.message).toMatch(/does not exist/i)
    expect(status.rojo.message).not.toMatch(/rokit install/i)

    await expect(service.startRojo(projectId)).rejects.toThrow(/does not exist/i)
  })

  it('caches Studio discovery with a TTL and bypasses the cache when refresh is requested', async () => {
    const lateMcp = path.join(
      tempRoot,
      process.platform === 'win32' ? 'late-studio-mcp.cmd' : 'late-studio-mcp'
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: lateMcp })

    const initial = await service.getCockpitStatus(projectId)
    expect(initial.mcp.state).toBe('unavailable')
    expect(initial.message).toMatch(/does not exist/i)

    writeFileSync(lateMcp, readFileSync(fakeMcp))
    if (process.platform !== 'win32') chmodSync(lateMcp, 0o755)

    const cached = await service.getCockpitStatus(projectId)
    expect(cached.mcp.state).toBe('unavailable')
    expect(cached.message).toMatch(/does not exist/i)

    const refreshed = await service.getCockpitStatus(projectId, true)
    expect(refreshed.installation.override).toBe(true)
    expect(refreshed.mcp.state).toBe('connected')
  })

  it('reports Studio as running from MCP studios without querying tasklist', async () => {
    writeState({ studioOpen: true, playing: false })
    const service = makeService({
      SystemRoot: path.join(tempRoot, 'no-windows-here')
    })

    const status = await service.getCockpitStatus(projectId)
    expect(status.studios).toHaveLength(1)
    expect(status.studioProcessRunning).toBe(true)
    expect(status.message).toBeNull()
  })

  it('guards concurrent startRojo calls and cancels an in-flight start when stopRojo interleaves', async () => {
    const service = makeService()
    const [first, second] = await Promise.allSettled([
      service.startRojo(projectId),
      service.startRojo(projectId)
    ])
    const fulfilled = [first, second].filter((result) => result.status === 'fulfilled')
    const rejected = [first, second].filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    if (rejected[0].status === 'rejected') {
      expect(String(rejected[0].reason)).toMatch(/already starting/i)
    }
    const running = await service.getCockpitStatus(projectId)
    expect(running.rojo.state).toBe('running')
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(1)
    await service.stopRojo(projectId)
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)

    const startPromise = service.startRojo(projectId)
    const stopPromise = service.stopRojo(projectId)
    await expect(startPromise).rejects.toThrow(/cancelled/i)
    const stopped = await stopPromise
    expect(stopped.rojo.state).toBe('stopped')
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
    const finalStatus = await service.getCockpitStatus(projectId)
    expect(finalStatus.rojo.state).toBe('stopped')
  })

  it('cleans up a Rojo child that is still starting when stopRojo is called', async () => {
    const slowRojo = createScriptLauncher(tempRoot, 'slow-rojo', SLOW_ROJO_SOURCE)
    const service = makeService({ ROBLUE_ROJO_PATH: slowRojo })
    const startPromise = service.startRojo(projectId)
    const deadline = Date.now() + 5000
    while (
      Date.now() < deadline &&
      !supervisor.list().some((entry) => entry.id === 'studio-rojo')
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(supervisor.list().some((entry) => entry.id === 'studio-rojo')).toBe(true)

    const startRejection = expect(startPromise).rejects.toThrow(/cancelled/i)
    const stopped = await service.stopRojo(projectId)
    await startRejection
    expect(stopped.rojo.state).toBe('stopped')
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
  })

  it('retries Rojo startup on the next port after an address-in-use failure', async () => {
    const retryRojo = createScriptLauncher(
      tempRoot,
      'retry-rojo',
      ADDRESS_IN_USE_ROJO_SOURCE
    )
    const marker = path.join(tempRoot, 'rojo-first-port.txt')
    const service = makeService({
      ROBLUE_ROJO_PATH: retryRojo,
      FAKE_ROJO_MARKER: marker
    })

    const started = await service.startRojo(projectId)
    expect(started.rojo.state).toBe('running')
    expect(started.rojo.port).not.toBeNull()
    const firstPort = Number(readFileSync(marker, 'utf8'))
    expect(Number.isFinite(firstPort)).toBe(true)
    expect(started.rojo.port as number).toBeGreaterThan(firstPort)
    const response = await fetch(started.rojo.url as string)
    expect(await response.json()).toMatchObject({ version: '7.7.1' })
    await service.stopRojo(projectId)
  })

  it('stops Rojo and clears the probe cache when its project is removed', async () => {
    const service = makeService()
    const started = await service.startRojo(projectId)
    expect(started.rojo.state).toBe('running')
    expect(supervisor.list().some((entry) => entry.id === 'studio-rojo')).toBe(true)

    const otherProjectDir = path.join(tempRoot, 'Other Studio Project')
    writeProjectFiles(otherProjectDir)
    const otherProjectId = projectService.register(otherProjectDir).id
    await service.handleProjectRemoved(otherProjectId)
    expect(supervisor.list().some((entry) => entry.id === 'studio-rojo')).toBe(true)
    expect((await service.getCockpitStatus(projectId)).rojo.state).toBe('running')

    rmSync(path.join(projectDir, 'default.project.json'))
    await service.handleProjectRemoved(projectId)
    expect(supervisor.list().filter((entry) => entry.id.startsWith('studio-rojo'))).toHaveLength(0)
    const status = await service.getCockpitStatus(projectId)
    expect(status.rojo.state).toBe('unavailable')
    expect(status.rojo.message).toMatch(/No Rojo project file/i)
  })

  it('passes datamodel_type inferred from get_studio_state to screen_capture', async () => {
    const strictMcp = createScriptLauncher(
      tempRoot,
      'strict-capture-mcp',
      'import fs from \'node:fs\'\n' + buildFakeMcpSource({
        toolCallBody: `
    const state = JSON.parse(fs.readFileSync(process.env.FAKE_STUDIO_STATE_FILE, 'utf8'))
    const playing = Boolean(state.playing)
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [{ id: 'studio-1', name: 'Strict Place', mode: playing ? 'Play' : 'Edit' }] }))
      return
    }
    if (name === 'get_studio_state') {
      toolText(id, JSON.stringify({
        studioId: 'studio-1',
        mode: playing ? 'Play' : 'Edit',
        isPlaying: playing,
        datamodelTypes: playing ? ['Client', 'Server'] : []
      }))
      return
    }
    if (name === 'screen_capture') {
      if (args.datamodel_type !== 'Edit' && args.datamodel_type !== 'Client') {
        toolError(id, 'datamodel_type is required')
        return
      }
      reply(id, {
        content: [
          { type: 'text', text: 'Captured (' + args.datamodel_type + ')' },
          { type: 'image', mimeType: 'image/png', data: '${TINY_PNG_B64}' }
        ]
      })
      return
    }
    toolError(id, 'Unhandled tool: ' + name)
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: strictMcp })

    writeState({ studioOpen: true, playing: false })
    const editShot = await service.getScreenshot(projectId, 'studio-1')
    expect(editShot.mimeType).toBe('image/png')
    expect(editShot.note).toContain('Captured (Edit)')

    writeState({ studioOpen: true, playing: true })
    const clientShot = await service.getScreenshot(projectId, 'studio-1')
    expect(clientShot.mimeType).toBe('image/png')
    expect(clientShot.note).toContain('Captured (Client)')
  })

  it('infers Client datamodel from plain-text get_studio_state responses', async () => {
    const plainTextMcp = createScriptLauncher(
      tempRoot,
      'plaintext-state-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [{ id: 'studio-1', name: 'Text Place', mode: 'Play' }] }))
      return
    }
    if (name === 'get_studio_state') {
      toolText(id, 'Studio is currently playing (Client datamodel active)')
      return
    }
    if (name === 'screen_capture') {
      reply(id, {
        content: [
          { type: 'text', text: 'Captured (' + args.datamodel_type + ')' },
          { type: 'image', mimeType: 'image/png', data: '${TINY_PNG_B64}' }
        ]
      })
      return
    }
    toolError(id, 'Unhandled tool: ' + name)
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: plainTextMcp })
    const shot = await service.getScreenshot(projectId, 'studio-1')
    expect(shot.mimeType).toBe('image/png')
    expect(shot.note).toContain('Captured (Client)')
  })

  it('retries screen_capture with alternate datamodel_type when the first attempt fails', async () => {
    const retryMcp = createScriptLauncher(
      tempRoot,
      'retry-capture-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [{ id: 'studio-1', name: 'Retry Place', mode: 'Edit' }] }))
      return
    }
    if (name === 'get_studio_state') {
      toolText(id, JSON.stringify({ studioId: 'studio-1', mode: 'Edit', isPlaying: false }))
      return
    }
    if (name === 'screen_capture') {
      if (args.datamodel_type === 'Edit') {
        toolError(id, 'Edit datamodel is not currently visible')
        return
      }
      reply(id, {
        content: [
          { type: 'text', text: 'Captured on retry (' + args.datamodel_type + ')' },
          { type: 'image', mimeType: 'image/png', data: '${TINY_PNG_B64}' }
        ]
      })
      return
    }
    toolError(id, 'Unhandled tool: ' + name)
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: retryMcp })
    const shot = await service.getScreenshot(projectId, 'studio-1')
    expect(shot.mimeType).toBe('image/png')
    expect(shot.note).toContain('Captured on retry (Client)')
  })

  it('returns actionable viewport guidance when both screen_capture attempts return no image', async () => {
    const emptyMcp = createScriptLauncher(
      tempRoot,
      'empty-capture-mcp',
      buildFakeMcpSource({
        toolCallBody: `
    if (name === 'list_roblox_studios') {
      toolText(id, JSON.stringify({ studios: [{ id: 'studio-1', name: 'Hidden Place', mode: 'Edit' }] }))
      return
    }
    if (name === 'get_studio_state') {
      toolText(id, JSON.stringify({ studioId: 'studio-1', mode: 'Edit', isPlaying: false }))
      return
    }
    if (name === 'screen_capture') {
      toolText(id, 'Viewport unavailable')
      return
    }
    toolError(id, 'Unhandled tool: ' + name)
        `
      })
    )
    const service = makeService({ ROBLUE_STUDIO_MCP_PATH: emptyMcp })
    await expect(service.getScreenshot(projectId, 'studio-1')).rejects.toThrow(
      /not minimized.*3D viewport/i
    )
  })

  it('retries empty list_roblox_studios during MCP warm-up, coalesces concurrent callers, and stops retrying after completion', async () => {
    const countFile = path.join(tempRoot, 'list-calls.txt')
    const warmupMcp = createScriptLauncher(
      tempRoot,
      'warmup-studio-mcp',
      'import fs from \'node:fs\'\n' + buildFakeMcpSource({
        toolCallBody: `
    const countPath = ${JSON.stringify(countFile)}
    if (name === 'list_roblox_studios') {
      const prev = fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, 'utf8')) : 0
      const next = prev + 1
      fs.writeFileSync(countPath, String(next), 'utf8')
      if (next <= 2) {
        toolText(id, JSON.stringify({ studios: [] }))
      } else {
        toolText(id, JSON.stringify({ studios: [{ id: 'studio-warm', name: 'Warmup Place', mode: 'Edit' }] }))
      }
      return
    }
    if (name === 'get_studio_state') {
      toolText(id, JSON.stringify({ studioId: 'studio-warm', mode: 'Edit', isPlaying: false }))
      return
    }
    toolError(id, 'Unhandled tool: ' + name)
        `
      })
    )
    const warmupService = new StudioService({
      projectService,
      supervisor,
      env: createEnv({
        ROBLUE_STUDIO_MCP_PATH: warmupMcp,
        ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir,
        ROBLUE_ROJO_PATH: fakeRojo,
        FAKE_STUDIO_STATE_FILE: stateFile
      }),
      appVersion: '0.1.0',
      studioWarmupRetryDelaysMs: [35, 35]
    })
    services.push(warmupService)

    const [first, second] = await Promise.all([
      warmupService.getCockpitStatus(projectId),
      warmupService.getCockpitStatus(projectId)
    ])
    expect(first.studios).toHaveLength(1)
    expect(first.studios[0]).toMatchObject({ id: 'studio-warm', name: 'Warmup Place' })
    expect(second.studios).toHaveLength(1)
    expect(second.studios[0]).toMatchObject({ id: 'studio-warm', name: 'Warmup Place' })
    expect(Number(readFileSync(countFile, 'utf8'))).toBe(3)

    const emptyCountFile = path.join(tempRoot, 'empty-list-calls.txt')
    const alwaysEmptyMcp = createScriptLauncher(
      tempRoot,
      'empty-studio-mcp',
      'import fs from \'node:fs\'\n' + buildFakeMcpSource({
        toolCallBody: `
    const countPath = ${JSON.stringify(emptyCountFile)}
    if (name === 'list_roblox_studios') {
      const prev = fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, 'utf8')) : 0
      fs.writeFileSync(countPath, String(prev + 1), 'utf8')
      toolText(id, JSON.stringify({ studios: [] }))
      return
    }
    toolError(id, 'No active Roblox Studio instance is connected.')
        `
      })
    )
    const emptyService = new StudioService({
      projectService,
      supervisor,
      env: createEnv({
        ROBLUE_STUDIO_MCP_PATH: alwaysEmptyMcp,
        ROBLUE_STUDIO_VERSIONS_DIR: emptyVersionsDir,
        ROBLUE_ROJO_PATH: fakeRojo,
        FAKE_STUDIO_STATE_FILE: stateFile
      }),
      appVersion: '0.1.0',
      studioWarmupRetryDelaysMs: [40, 40]
    })
    services.push(emptyService)

    const firstEmpty = await emptyService.getCockpitStatus(projectId)
    expect(firstEmpty.studios).toEqual([])
    expect(Number(readFileSync(emptyCountFile, 'utf8'))).toBe(3)

    const secondStart = Date.now()
    const secondEmpty = await emptyService.getCockpitStatus(projectId)
    const secondElapsedMs = Date.now() - secondStart
    expect(secondEmpty.studios).toEqual([])
    expect(Number(readFileSync(emptyCountFile, 'utf8'))).toBe(4)
    expect(secondElapsedMs).toBeLessThan(60)
  })
})

describe('StudioService screenshot parsing', () => {
  it('rejects disallowed MIME types, malformed data URLs, JSON false positives, and magic mismatches', () => {
    const svgData = `data:image/svg+xml;base64,${TINY_PNG_B64}`
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: svgData, mimeType: 'image/svg+xml' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: TINY_PNG_B64, mimeType: 'image/svg+xml' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: TINY_PNG_B64, mimeType: 'text/html' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [
          {
            type: 'image',
            data: 'data:image/png;base64,not-valid-base64!!!',
            mimeType: 'image/png'
          }
        ]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: 'data:image/png;base64,', mimeType: 'image/png' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: 'data:image/png,AAAA', mimeType: 'image/png' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'image', data: TINY_PNG_B64, mimeType: 'image/jpeg' }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'text', text: JSON.stringify({ content: 'OK' }) }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'text', text: JSON.stringify({ data: 'Captured' }) }]
      })
    ).toBeNull()
    expect(
      extractImageFromMcp({
        content: [{ type: 'text', text: JSON.stringify({ content: 'OK', data: 'Captured' }) }]
      })
    ).toBeNull()
  })

  it('verifies PNG/JPEG magic bytes and preserves captions that appear after the image item', () => {
    const png = extractImageFromMcp({
      content: [
        { type: 'text', text: 'Before image' },
        { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' },
        { type: 'text', text: 'After image' }
      ]
    })
    expect(png).not.toBeNull()
    expect(png?.mimeType).toBe('image/png')
    expect(png?.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(png?.note).toContain('Before image')
    expect(png?.note).toContain('After image')

    const jpeg = extractImageFromMcp({
      content: [{ type: 'image', data: TINY_JPEG_B64 }]
    })
    expect(jpeg).not.toBeNull()
    expect(jpeg?.mimeType).toBe('image/jpeg')
    expect(jpeg?.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)

    const fromDataUrl = extractImageFromMcp({
      content: [{ type: 'text', text: `data:image/png;base64,${TINY_PNG_B64}` }]
    })
    expect(fromDataUrl?.mimeType).toBe('image/png')

    const fromJson = extractImageFromMcp({
      content: [{ type: 'text', text: JSON.stringify({ content: TINY_PNG_B64 }) }]
    })
    expect(fromJson?.mimeType).toBe('image/png')

    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WEBP'),
      Buffer.alloc(16)
    ]).toString('base64')
    expect(
      extractImageFromMcp({ content: [{ type: 'image', data: webp }] })?.mimeType
    ).toBe('image/webp')

    const gif = Buffer.concat([
      Buffer.from('GIF89a'),
      Buffer.alloc(12)
    ]).toString('base64')
    expect(
      extractImageFromMcp({ content: [{ type: 'image', data: gif }] })?.mimeType
    ).toBe('image/gif')
  })
})

describe('inferPlayState', () => {
  it('treats negated play and run states as not playing', () => {
    expect(inferPlayState('NotPlaying')).toBe(false)
    expect(inferPlayState('NotRunning')).toBe(false)
    expect(inferPlayState('Not Playing')).toBe(false)
    expect(inferPlayState('CannotPlay')).toBe(false)
    expect(inferPlayState(null, 'NotPlaying', null)).toBe(false)
    expect(inferPlayState(null, null, 'NotRunning')).toBe(false)
    expect(inferPlayState({ mode: 'NotPlaying' }, null, null)).toBe(false)
    expect(inferPlayState({ state: 'NotRunning' }, null, null)).toBe(false)

    expect(inferPlayState('Play')).toBe(true)
    expect(inferPlayState('Running')).toBe(true)
    expect(inferPlayState('Edit')).toBe(false)
    expect(inferPlayState({ mode: 'Play', isPlaying: true }, null, null)).toBe(true)
    expect(inferPlayState({ mode: 'Edit', isPlaying: false }, null, null)).toBe(false)
  })
})

describe('readRobloxVfsGrantDirectories', () => {
  it('reads agent_assistant grants and ignores markers, malformed JSON, and other plugins', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'roblue-vfs-grants-'))
    try {
      const grantsDir = path.join(tempDir, 'LocalStorage', 'VirtualFileSystem', 'grants')
      mkdirSync(grantsDir, { recursive: true })
      writeFileSync(path.join(grantsDir, 'upload-directories.migrated'), 'hash')
      writeFileSync(path.join(grantsDir, 'broken.json'), '{not-json')
      writeFileSync(
        path.join(grantsDir, 'agent.json'),
        JSON.stringify({
          version: 1,
          pluginId: 'agent_assistant',
          realPath: 'C:\\Users\\Demo\\Documents\\Roblue Projects',
          isDirectory: true,
          access: 'ReadWrite'
        })
      )
      writeFileSync(
        path.join(grantsDir, 'agent-dup.json'),
        JSON.stringify({
          version: 1,
          pluginId: 'agent_assistant',
          realPath: 'c:/users/demo/documents/roblue projects/'
        })
      )
      writeFileSync(
        path.join(grantsDir, 'other-plugin.json'),
        JSON.stringify({
          version: 1,
          pluginId: 'some_other_plugin',
          realPath: 'C:\\Users\\Demo\\Documents\\Ignored'
        })
      )
      const dirs = readRobloxVfsGrantDirectories(
        { ROBLUE_ROBLOX_DIR: tempDir },
        'win32'
      )
      expect(dirs).toHaveLength(1)
      expect(path.win32.resolve(dirs[0]).toLowerCase()).toBe(
        'c:\\users\\demo\\documents\\roblue projects'
      )
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
