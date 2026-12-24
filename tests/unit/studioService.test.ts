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
import { StudioService } from '../../src/main/studio/studioService'

vi.setConfig({ testTimeout: 30_000 })

function createEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const managed = new Set([
    'PLACEWRIGHT_STUDIO_MCP_PATH',
    'PLACEWRIGHT_STUDIO_VERSIONS_DIR',
    'PLACEWRIGHT_ROJO_PATH',
    'FAKE_STUDIO_STATE_FILE',
    'FAKE_STUDIO_TOOL_SET',
    'FAKE_STUDIO_CRASH',
    'FAKE_ROJO_FAIL',
    'FAKE_ROJO_BAD_VERSION'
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
        PLACEWRIGHT_STUDIO_MCP_PATH: fakeMcp,
        PLACEWRIGHT_STUDIO_VERSIONS_DIR: emptyVersionsDir,
        PLACEWRIGHT_ROJO_PATH: fakeRojo,
        FAKE_STUDIO_STATE_FILE: stateFile,
        ...overrides
      }),
      appVersion: '0.1.0'
    })
    services.push(service)
    return service
  }

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-studio-service-test-'))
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
      PLACEWRIGHT_STUDIO_MCP_PATH: undefined,
      PLACEWRIGHT_STUDIO_VERSIONS_DIR: emptyVersionsDir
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
      PLACEWRIGHT_STUDIO_MCP_PATH: path.join(tempRoot, 'missing-mcp.exe'),
      PLACEWRIGHT_STUDIO_VERSIONS_DIR: emptyVersionsDir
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
    expect(supervisor.list()).toHaveLength(0)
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
    expect(supervisor.list()).toHaveLength(0)
  })

  it('starts and stops a real cached Rojo server when available', async () => {
    const realRojo = path.join(
      process.env.USERPROFILE ?? os.homedir(),
      '.rokit',
      'bin',
      process.platform === 'win32' ? 'rojo.exe' : 'rojo'
    )
    if (!existsSync(realRojo)) {
      return
    }
    const service = makeService({
      PLACEWRIGHT_ROJO_PATH: realRojo,
      PLACEWRIGHT_STUDIO_MCP_PATH: undefined,
      PLACEWRIGHT_STUDIO_VERSIONS_DIR: emptyVersionsDir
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
    expect(supervisor.list()).toHaveLength(0)
  })

  it('connects to the real Studio MCP proxy when Roblox Studio is installed', async () => {
    const versionsDir = path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
      'Roblox',
      'Versions'
    )
    const installed = existsSync(versionsDir)
      ? readdirSync(versionsDir).some((name) =>
          existsSync(path.join(versionsDir, name, 'StudioMCP.exe'))
        )
      : false
    if (!installed) {
      return
    }

    const realEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const key of Object.keys(realEnv)) {
      if (
        /^PLACEWRIGHT_(STUDIO|ROJO)/i.test(key) ||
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
})
