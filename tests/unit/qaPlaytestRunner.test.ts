import { describe, expect, it, vi } from 'vitest'
import type { StudioCockpitStatus } from '@shared/contracts'
import {
  QaPlaytestRunner,
  classifyConsoleOutput
} from '../../src/main/studio/qaPlaytestRunner'

const SAMPLE_PNG = `data:image/png;base64,${Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
]).toString('base64')}`

function connectedStatus(studios = [{ id: 's1', name: 'MainPlace' }]): StudioCockpitStatus {
  return {
    projectId: 'p1',
    studioProcessRunning: true,
    installation: {
      installed: true,
      versionDir: null,
      studioExecutable: null,
      mcpExecutable: null,
      batchPath: null,
      override: false
    },
    mcp: {
      state: 'connected',
      protocolVersion: '2025-03-26',
      serverName: 'StudioMCP',
      serverVersion: '1.0',
      toolCount: 5,
      supported: true,
      missingTools: [],
      pid: 1,
      message: null
    },
    studios: studios.map((s) => ({
      ...s,
      mode: 'Edit',
      state: 'Idle',
      isPlaying: false,
      persistedToCloud: false,
      placeId: null,
      universeId: null,
      file: null
    })),
    message: null,
    rojo: {
      state: 'stopped',
      launcher: null,
      version: null,
      projectFile: null,
      port: null,
      url: null,
      pid: null,
      projectId: null,
      startedAt: null,
      message: null,
      output: []
    }
  }
}

describe('QaPlaytestRunner', () => {
  it('classifies clean, warning, and error console output accurately', () => {
    expect(classifyConsoleOutput('Server started\nLoaded 3 items')).toMatchObject({
      status: 'pass',
      errorCount: 0,
      warningCount: 0
    })
    expect(
      classifyConsoleOutput('Infinite yield possible on Workspace:WaitForChild("Door")')
    ).toMatchObject({
      status: 'warn',
      errorCount: 0,
      warningCount: 1
    })
    expect(
      classifyConsoleOutput(
        'ServerScriptService.Shop:14: attempt to index nil with "Coins"\nStack Begin'
      )
    ).toMatchObject({
      status: 'fail',
      errorCount: 2
    })
  })

  it('runs before screenshot, play start, console poll, after screenshot, and stops playtest', async () => {
    const calls: string[] = []
    const studioService = {
      getCockpitStatus: vi.fn(async () => connectedStatus()),
      setPlay: vi.fn(async (_pid: string, _sid: string, start: boolean) => {
        calls.push(start ? 'play-start' : 'play-stop')
        return connectedStatus()
      }),
      getConsole: vi.fn(async () => {
        calls.push('console')
        return { text: 'Boot ok', capturedAt: new Date().toISOString() }
      }),
      getScreenshot: vi.fn(async () => {
        calls.push('screenshot')
        return {
          dataUrl: SAMPLE_PNG,
          mimeType: 'image/png',
          width: 1,
          height: 1,
          capturedAt: new Date().toISOString(),
          note: null
        }
      })
    }
    const saveQaImage = vi.fn(async (turnId: string, slot: string) => `/snaps/${turnId}/${slot}.png`)
    const runner = new QaPlaytestRunner({
      studioService,
      changeTracker: { saveQaImage }
    })

    const report = await runner.runPlaytest({
      projectId: 'p1',
      sessionId: 'sess1',
      turnId: 'turn1',
      durationMs: 500,
      pollIntervalMs: 120
    })

    expect(report.status).toBe('pass')
    expect(report.beforeScreenshotPath).toBe('/snaps/turn1/qa-before.png')
    expect(report.afterScreenshotPath).toBe('/snaps/turn1/qa-after.png')
    expect(calls[0]).toBe('screenshot')
    expect(calls[1]).toBe('play-start')
    expect(calls).toContain('console')
    expect(calls[calls.length - 1]).toBe('play-stop')
  })

  it('always stops playtest when cancelled or disconnected', async () => {
    const disconnectedStatus = connectedStatus([])
    disconnectedStatus.mcp.state = 'unavailable'
    disconnectedStatus.mcp.supported = false
    disconnectedStatus.mcp.message = 'Studio MCP disconnected.'

    const disconnectedRunner = new QaPlaytestRunner({
      studioService: {
        getCockpitStatus: vi.fn(async () => disconnectedStatus),
        setPlay: vi.fn(),
        getConsole: vi.fn(),
        getScreenshot: vi.fn()
      },
      changeTracker: { saveQaImage: vi.fn() }
    })
    await expect(
      disconnectedRunner.runPlaytest({ projectId: 'p1', sessionId: 's', turnId: 't' })
    ).rejects.toThrow(/disconnected/i)

    const setPlay = vi.fn(async () => connectedStatus())
    const runner = new QaPlaytestRunner({
      studioService: {
        getCockpitStatus: vi.fn(async () => connectedStatus()),
        setPlay,
        getConsole: vi.fn(async () => {
          runner.cancel('sess1', 'turn-cancel')
          return { text: 'running', capturedAt: new Date().toISOString() }
        }),
        getScreenshot: vi.fn(async () => ({
          dataUrl: SAMPLE_PNG,
          mimeType: 'image/png',
          width: 1,
          height: 1,
          capturedAt: new Date().toISOString(),
          note: null
        }))
      },
      changeTracker: { saveQaImage: vi.fn(async () => '/snaps/qa-before.png') }
    })

    const report = await runner.runPlaytest({
      projectId: 'p1',
      sessionId: 'sess1',
      turnId: 'turn-cancel',
      durationMs: 5_000,
      pollIntervalMs: 100
    })

    expect(report.note).toMatch(/cancelled/i)
    expect(setPlay).toHaveBeenCalledWith('p1', 's1', true)
    expect(setPlay).toHaveBeenCalledWith('p1', 's1', false)
  })

  it('guards against concurrent playtests on the same Studio instance', async () => {
    let releaseFirst!: () => void
    const studioService = {
      getCockpitStatus: vi.fn(async () => connectedStatus()),
      setPlay: vi.fn(async (_pid: string, _sid: string, start: boolean) => {
        if (start) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }
        return connectedStatus()
      }),
      getConsole: vi.fn(async () => ({ text: '', capturedAt: new Date().toISOString() })),
      getScreenshot: vi.fn(async () => ({
        dataUrl: SAMPLE_PNG,
        mimeType: 'image/png',
        width: 1,
        height: 1,
        capturedAt: new Date().toISOString(),
        note: null
      }))
    }
    const runner = new QaPlaytestRunner({
      studioService,
      changeTracker: { saveQaImage: vi.fn(async () => '/snaps/qa.png') }
    })

    const firstPromise = runner.runPlaytest({
      projectId: 'p1',
      sessionId: 's1',
      turnId: 't1',
      captureBefore: false,
      durationMs: 500,
      pollIntervalMs: 100
    })
    await vi.waitFor(() => expect(studioService.setPlay).toHaveBeenCalledTimes(1))

    await expect(
      runner.runPlaytest({
        projectId: 'p1',
        sessionId: 's2',
        turnId: 't2',
        captureBefore: false
      })
    ).rejects.toThrow(/already running/i)

    releaseFirst()
    await firstPromise
  })
})
