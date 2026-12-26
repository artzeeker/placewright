import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus } from '@shared/contracts'
import { Logger } from '../../src/main/logging/logger'
import {
  AutoUpdateService,
  formatAutoUpdateError,
  normalizeReleaseNotes,
  type AutoUpdaterDriver
} from '../../src/main/updater/autoUpdateService'

class FakeUpdaterDriver extends EventEmitter implements AutoUpdaterDriver {
  autoDownload = true
  autoInstallOnAppQuit = false
  allowPrerelease = true
  logger: AutoUpdaterDriver['logger'] = null
  checkCalls = 0
  downloadCalls = 0
  installCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = []
  onCheck: () => Promise<unknown> = async () => undefined
  onDownload: () => Promise<unknown> = async () => undefined

  checkForUpdates(): Promise<unknown> {
    this.checkCalls += 1
    return this.onCheck()
  }

  downloadUpdate(): Promise<unknown> {
    this.downloadCalls += 1
    return this.onDownload()
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.installCalls.push({ isSilent, isForceRunAfter })
  }
}

describe('AutoUpdateService', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('disables updates when unpackaged, portable, or disabled via env', async () => {
    const driverFactory = vi.fn(async () => new FakeUpdaterDriver())
    const logger = new Logger()

    const unpackaged = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: false,
      platform: 'win32',
      env: {},
      getAutoCheckEnabled: () => true,
      emitStatus: vi.fn(),
      logger,
      driverFactory
    })
    await unpackaged.start()
    expect(unpackaged.getStatus().phase).toBe('disabled')
    expect(unpackaged.getStatus().supported).toBe(false)
    expect(unpackaged.getStatus().reason).toMatch(/installed Placewright builds/i)
    expect(driverFactory).not.toHaveBeenCalled()

    const portable = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Downloads\\Placewright-Portable.exe' },
      getAutoCheckEnabled: () => true,
      emitStatus: vi.fn(),
      logger,
      driverFactory
    })
    await portable.start()
    expect(portable.getStatus().phase).toBe('disabled')
    expect(portable.getStatus().supported).toBe(false)
    expect(portable.getStatus().reason).toMatch(/Portable builds/i)
    expect(driverFactory).not.toHaveBeenCalled()

    const envDisabled = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: { PLACEWRIGHT_DISABLE_AUTO_UPDATE: '1' },
      getAutoCheckEnabled: () => true,
      emitStatus: vi.fn(),
      logger,
      driverFactory
    })
    await envDisabled.start()
    expect(envDisabled.getStatus().phase).toBe('disabled')
    expect(envDisabled.getStatus().supported).toBe(false)
    expect(driverFactory).not.toHaveBeenCalled()
  })

  it('runs startup auto-check when enabled and skips when disabled', async () => {
    vi.useFakeTimers()
    const driverA = new FakeUpdaterDriver()
    const enabled = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: {},
      getAutoCheckEnabled: () => true,
      emitStatus: vi.fn(),
      logger: new Logger(),
      driverFactory: async () => driverA,
      startupDelayMs: 500,
      checkIntervalMs: 10_000
    })

    await enabled.start()
    expect(driverA.autoDownload).toBe(false)
    expect(driverA.autoInstallOnAppQuit).toBe(true)
    expect(driverA.allowPrerelease).toBe(false)
    expect(driverA.checkCalls).toBe(0)

    await vi.advanceTimersByTimeAsync(500)
    expect(driverA.checkCalls).toBe(1)
    enabled.shutdown()

    const driverB = new FakeUpdaterDriver()
    const disabled = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: {},
      getAutoCheckEnabled: () => false,
      emitStatus: vi.fn(),
      logger: new Logger(),
      driverFactory: async () => driverB,
      startupDelayMs: 500,
      checkIntervalMs: 10_000
    })
    await disabled.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(driverB.checkCalls).toBe(0)
    disabled.shutdown()
  })

  it('handles full update lifecycle and runs onBeforeInstall before quitAndInstall', async () => {
    const driver = new FakeUpdaterDriver()
    const statuses: AppUpdateStatus[] = []
    const order: string[] = []
    driver.onCheck = async () => {
      driver.emit('checking-for-update')
      driver.emit('update-available', {
        version: '0.2.0',
        releaseDate: '2026-12-27T00:00:00.000Z',
        releaseNotes: '<h3>Highlights</h3><ul><li>Added &amp; improved updates</li></ul>'
      })
    }
    driver.onDownload = async () => {
      driver.emit('download-progress', {
        percent: 42.6,
        bytesPerSecond: 1024,
        transferred: 420,
        total: 1000
      })
      driver.emit('update-downloaded', { version: '0.2.0' })
    }
    const origQuit = driver.quitAndInstall.bind(driver)
    driver.quitAndInstall = (isSilent, isForceRunAfter) => {
      order.push('quitAndInstall')
      origQuit(isSilent, isForceRunAfter)
    }

    const service = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: {},
      getAutoCheckEnabled: () => true,
      emitStatus: (status) => statuses.push(status),
      logger: new Logger(),
      driverFactory: async () => driver,
      onBeforeInstall: async () => {
        order.push('onBeforeInstall')
      },
      now: () => new Date('2026-12-27T01:02:03.000Z')
    })

    await expect(service.downloadUpdate()).rejects.toThrow(/no update/i)
    await expect(service.installUpdate()).rejects.toThrow(/no downloaded update/i)

    const checked = await service.checkForUpdates({ manual: true })
    expect(checked.phase).toBe('available')
    expect(checked.availableVersion).toBe('0.2.0')
    expect(checked.releaseNotes).toContain('Highlights')
    expect(checked.releaseNotes).toContain('- Added & improved updates')
    expect(checked.releaseNotes).not.toContain('<h3>')
    expect(checked.checkedAt).toBe('2026-12-27T01:02:03.000Z')

    const downloaded = await service.downloadUpdate()
    expect(downloaded.phase).toBe('downloaded')
    expect(downloaded.downloadPercent).toBe(100)
    expect(statuses.some((item) => item.phase === 'downloading' && item.downloadPercent === 43)).toBe(true)

    await service.installUpdate()
    expect(order).toEqual(['onBeforeInstall', 'quitAndInstall'])
    expect(driver.installCalls).toEqual([{ isSilent: false, isForceRunAfter: true }])
    service.shutdown()
  })

  it('handles not-available, deduplicates concurrent checks, and formats 404 errors', async () => {
    const driver = new FakeUpdaterDriver()
    let releaseCheck: (() => void) | undefined
    driver.onCheck = () =>
      new Promise<void>((resolve) => {
        releaseCheck = resolve
      })

    const service = new AutoUpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'win32',
      env: {},
      getAutoCheckEnabled: () => true,
      emitStatus: vi.fn(),
      logger: new Logger(),
      driverFactory: async () => driver
    })

    const p1 = service.checkForUpdates({ manual: true })
    const p2 = service.checkForUpdates({ manual: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(driver.checkCalls).toBe(1)
    driver.emit('update-not-available', { version: '0.1.0' })
    releaseCheck!()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.phase).toBe('not-available')
    expect(r2.phase).toBe('not-available')

    driver.onCheck = async () => {
      throw new Error('HttpError: 404 Cannot find latest.yml')
    }
    const errored = await service.checkForUpdates({ manual: true })
    expect(errored.phase).toBe('error')
    expect(errored.error).toMatch(/repository may be private/i)
    service.shutdown()

    expect(
      formatAutoUpdateError(new Error('404 Not Found latest.yml'))
    ).toMatch(/repository may be private/i)
    expect(
      normalizeReleaseNotes([
        { version: '0.2.0', note: '<p>Hello<br>World</p>' }
      ])
    ).toBe('0.2.0\nHello\nWorld')
  })
})
