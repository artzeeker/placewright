import type { AppUpdateStatus } from '@shared/contracts'
import { redactText, type Logger } from '../logging/logger'

export const DEFAULT_STARTUP_CHECK_DELAY_MS = 15_000
export const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const MAX_RELEASE_NOTES_LENGTH = 2_000

export interface UpdaterInfoPayload {
  version?: string
  releaseDate?: string
  releaseNotes?:
    | string
    | Array<{ version?: string | null; note?: string | null }>
    | null
}

export interface UpdaterProgressPayload {
  percent?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
}

export interface UpdaterLoggerAdapter {
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
}

export interface AutoUpdaterDriver {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  logger?: UpdaterLoggerAdapter | null
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface AutoUpdateSupport {
  supported: boolean
  reason: string | null
}

export interface AutoUpdateServiceOptions {
  currentVersion: string
  isPackaged: boolean
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  getAutoCheckEnabled: () => boolean
  emitStatus: (status: AppUpdateStatus) => void
  logger: Logger
  onBeforeInstall?: () => Promise<void>
  driverFactory?: () => Promise<AutoUpdaterDriver>
  startupDelayMs?: number
  checkIntervalMs?: number
  now?: () => Date
}

function formatLogArgs(args: unknown[]): string {
  return redactText(
    args
      .map((item) => {
        if (item instanceof Error) {
          return item.message
        }
        if (typeof item === 'string') {
          return item
        }
        try {
          return JSON.stringify(item)
        } catch {
          return String(item)
        }
      })
      .filter((item) => item.length > 0)
      .join(' ')
  )
}

function createLoggerAdapter(logger: Logger): UpdaterLoggerAdapter {
  return {
    info: (...args) => logger.info('Auto-updater', { message: formatLogArgs(args) }),
    warn: (...args) => logger.warn('Auto-updater', { message: formatLogArgs(args) }),
    error: (...args) =>
      logger.error('Auto-updater error', undefined, { message: formatLogArgs(args) }),
    debug: (...args) => logger.debug('Auto-updater', { message: formatLogArgs(args) })
  }
}

export function evaluateAutoUpdateSupport(options: {
  isPackaged: boolean
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
}): AutoUpdateSupport {
  if (options.env.PLACEWRIGHT_DISABLE_AUTO_UPDATE === '1') {
    return {
      supported: false,
      reason: 'Automatic updates are disabled by environment configuration.'
    }
  }
  if (!options.isPackaged) {
    return {
      supported: false,
      reason: 'Automatic updates are only available in installed Placewright builds.'
    }
  }
  if (
    options.platform === 'win32' &&
    Boolean(
      options.env.PORTABLE_EXECUTABLE_FILE || options.env.PORTABLE_EXECUTABLE_DIR
    )
  ) {
    return {
      supported: false,
      reason:
        'Portable builds cannot update automatically. Install the Setup build from GitHub Releases for automatic updates.'
    }
  }
  if (options.platform === 'linux' && !options.env.APPIMAGE) {
    return {
      supported: false,
      reason: 'Automatic updates on Linux require the AppImage build.'
    }
  }
  return { supported: true, reason: null }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/gi, '&')
}

export function normalizeReleaseNotes(
  notes: UpdaterInfoPayload['releaseNotes']
): string | null {
  if (!notes) {
    return null
  }
  let raw = ''
  if (typeof notes === 'string') {
    raw = notes
  } else if (Array.isArray(notes)) {
    raw = notes
      .map((entry) => {
        if (!entry || typeof entry !== 'object') {
          return ''
        }
        const note = typeof entry.note === 'string' ? entry.note.trim() : ''
        if (!note) {
          return ''
        }
        const version =
          typeof entry.version === 'string' && entry.version.trim()
            ? entry.version.trim()
            : null
        return version ? `${version}\n${note}` : note
      })
      .filter((chunk) => chunk.length > 0)
      .join('\n\n')
  }
  if (!raw.trim()) {
    return null
  }
  const withLineBreaks = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
  const stripped = decodeHtmlEntities(withLineBreaks.replace(/<[^>]*>/g, ''))
  const normalized = redactText(
    stripped
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
  if (!normalized) {
    return null
  }
  return normalized.length > MAX_RELEASE_NOTES_LENGTH
    ? `${normalized.slice(0, MAX_RELEASE_NOTES_LENGTH - 1).trimEnd()}…`
    : normalized
}

export function formatAutoUpdateError(error: unknown): string {
  const raw = redactText(
    error instanceof Error ? error.message : String(error ?? 'Unknown update error.')
  ).trim()
  if (!raw) {
    return 'Could not check for updates.'
  }
  if (/\b404\b|latest\.yml|cannot find latest|http 404/i.test(raw)) {
    return 'Could not reach GitHub Releases for updates (the repository may be private or no matching Windows release is published yet).'
  }
  if (/enotfound|econnrefused|etimedout|err_internet_disconnected|network/i.test(raw)) {
    return `Could not connect to GitHub Releases: ${raw}`
  }
  return raw
}

export async function createElectronUpdaterDriver(): Promise<AutoUpdaterDriver> {
  const mod = (await import('electron-updater')) as unknown as {
    autoUpdater?: AutoUpdaterDriver
    default?: { autoUpdater?: AutoUpdaterDriver }
  }
  const updater = mod.autoUpdater ?? mod.default?.autoUpdater
  if (!updater) {
    throw new Error('Could not initialize electron-updater.')
  }
  return updater
}

function toFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export class AutoUpdateService {
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly support: AutoUpdateSupport
  private readonly driverFactory: () => Promise<AutoUpdaterDriver>
  private readonly startupDelayMs: number
  private readonly checkIntervalMs: number
  private readonly now: () => Date

  private driver: AutoUpdaterDriver | null = null
  private listeners: Array<[string, (...args: unknown[]) => void]> = []
  private startupTimer: NodeJS.Timeout | null = null
  private periodicTimer: NodeJS.Timeout | null = null
  private inFlightCheck: Promise<AppUpdateStatus> | null = null
  private inFlightDownload: Promise<AppUpdateStatus> | null = null
  private started = false
  private stopped = false
  private status: AppUpdateStatus

  constructor(private readonly options: AutoUpdateServiceOptions) {
    this.platform = options.platform ?? process.platform
    this.env = options.env ?? process.env
    this.support = evaluateAutoUpdateSupport({
      isPackaged: options.isPackaged,
      platform: this.platform,
      env: this.env
    })
    this.driverFactory = options.driverFactory ?? createElectronUpdaterDriver
    this.startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.now = options.now ?? (() => new Date())

    this.status = {
      phase: this.support.supported ? 'idle' : 'disabled',
      supported: this.support.supported,
      reason: this.support.reason,
      currentVersion: options.currentVersion,
      availableVersion: null,
      releaseDate: null,
      releaseNotes: null,
      downloadPercent: null,
      bytesPerSecond: null,
      transferredBytes: null,
      totalBytes: null,
      checkedAt: null,
      error: null,
      autoCheckEnabled: options.getAutoCheckEnabled()
    }
  }

  getStatus(): AppUpdateStatus {
    return { ...this.status }
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) {
      return
    }
    this.started = true
    if (!this.support.supported) {
      return
    }

    try {
      await this.ensureDriver()
    } catch (error) {
      this.setStatus({
        phase: 'error',
        error: formatAutoUpdateError(error)
      })
      return
    }

    if (this.stopped) {
      this.detachListeners()
      return
    }

    if (this.startupDelayMs >= 0 && this.options.getAutoCheckEnabled()) {
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null
        if (!this.stopped && this.options.getAutoCheckEnabled()) {
          void this.checkForUpdates({ manual: false })
        }
      }, this.startupDelayMs)
      this.startupTimer.unref?.()
    }

    if (this.checkIntervalMs > 0) {
      this.periodicTimer = setInterval(() => {
        if (this.stopped || !this.options.getAutoCheckEnabled()) {
          return
        }
        if (
          this.status.phase === 'checking' ||
          this.status.phase === 'downloading' ||
          this.status.phase === 'downloaded'
        ) {
          return
        }
        void this.checkForUpdates({ manual: false })
      }, this.checkIntervalMs)
      this.periodicTimer.unref?.()
    }
  }

  setAutoCheckEnabled(enabled: boolean): AppUpdateStatus {
    this.setStatus({ autoCheckEnabled: enabled })
    return this.getStatus()
  }

  async checkForUpdates(
    options: { manual?: boolean } = {}
  ): Promise<AppUpdateStatus> {
    if (!this.support.supported || this.stopped) {
      return this.getStatus()
    }
    if (
      this.status.phase === 'downloading' ||
      this.status.phase === 'downloaded'
    ) {
      return this.getStatus()
    }
    if (this.inFlightCheck) {
      return this.inFlightCheck
    }

    const promise = (async (): Promise<AppUpdateStatus> => {
      try {
        const driver = await this.ensureDriver()
        if (this.stopped) {
          return this.getStatus()
        }
        this.setStatus({
          phase: 'checking',
          error: null
        })
        await driver.checkForUpdates()
        return this.getStatus()
      } catch (error) {
        const message = formatAutoUpdateError(error)
        this.options.logger.warn('Failed to check for updates', {
          manual: Boolean(options.manual),
          error: message
        })
        this.setStatus({
          phase: 'error',
          error: message,
          checkedAt: this.now().toISOString()
        })
        return this.getStatus()
      }
    })().finally(() => {
      if (this.inFlightCheck === promise) {
        this.inFlightCheck = null
      }
    })

    this.inFlightCheck = promise
    return promise
  }

  async downloadUpdate(): Promise<AppUpdateStatus> {
    if (!this.support.supported) {
      throw new Error(
        this.support.reason ?? 'Automatic updates are not available in this build.'
      )
    }
    if (
      this.status.phase === 'downloading' ||
      this.status.phase === 'downloaded'
    ) {
      return this.getStatus()
    }
    if (this.status.phase !== 'available') {
      throw new Error('No update is currently available to download.')
    }
    if (this.inFlightDownload) {
      return this.inFlightDownload
    }

    const promise = (async (): Promise<AppUpdateStatus> => {
      try {
        const driver = await this.ensureDriver()
        this.setStatus({
          phase: 'downloading',
          downloadPercent: 0,
          bytesPerSecond: null,
          transferredBytes: 0,
          totalBytes: this.status.totalBytes,
          error: null
        })
        await driver.downloadUpdate()
        return this.getStatus()
      } catch (error) {
        const message = formatAutoUpdateError(error)
        this.options.logger.warn('Failed to download update', { error: message })
        this.setStatus({
          phase: 'error',
          error: message
        })
        return this.getStatus()
      }
    })().finally(() => {
      if (this.inFlightDownload === promise) {
        this.inFlightDownload = null
      }
    })

    this.inFlightDownload = promise
    return promise
  }

  async installUpdate(): Promise<void> {
    if (!this.support.supported) {
      throw new Error(
        this.support.reason ?? 'Automatic updates are not available in this build.'
      )
    }
    if (this.status.phase !== 'downloaded') {
      throw new Error('No downloaded update is ready to install.')
    }
    const driver = await this.ensureDriver()
    if (this.options.onBeforeInstall) {
      await this.options.onBeforeInstall()
    }
    // Silent install skips the NSIS Next/Install/Finish wizard and force-relaunches after updating.
    driver.quitAndInstall(true, true)
  }

  shutdown(): void {
    this.stopped = true
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    this.detachListeners()
  }

  private async ensureDriver(): Promise<AutoUpdaterDriver> {
    if (this.driver) {
      return this.driver
    }
    const driver = await this.driverFactory()
    driver.autoDownload = false
    driver.autoInstallOnAppQuit = true
    driver.allowPrerelease = false
    driver.logger = createLoggerAdapter(this.options.logger)
    this.driver = driver
    this.attachListeners(driver)
    return driver
  }

  private attachListeners(driver: AutoUpdaterDriver): void {
    const bind = (event: string, listener: (...args: unknown[]) => void): void => {
      driver.on(event, listener)
      this.listeners.push([event, listener])
    }

    bind('checking-for-update', () => {
      this.setStatus({
        phase: 'checking',
        error: null
      })
    })

    bind('update-available', (rawInfo) => {
      const info = (rawInfo ?? {}) as UpdaterInfoPayload
      this.setStatus({
        phase: 'available',
        availableVersion:
          typeof info.version === 'string' && info.version.trim()
            ? info.version.trim()
            : null,
        releaseDate:
          typeof info.releaseDate === 'string' && info.releaseDate.trim()
            ? info.releaseDate.trim()
            : null,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        downloadPercent: null,
        bytesPerSecond: null,
        transferredBytes: null,
        totalBytes: null,
        checkedAt: this.now().toISOString(),
        error: null
      })
    })

    bind('update-not-available', () => {
      this.setStatus({
        phase: 'not-available',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        downloadPercent: null,
        bytesPerSecond: null,
        transferredBytes: null,
        totalBytes: null,
        checkedAt: this.now().toISOString(),
        error: null
      })
    })

    bind('download-progress', (rawProgress) => {
      const progress = (rawProgress ?? {}) as UpdaterProgressPayload
      const rawPercent = toFiniteNumberOrNull(progress.percent)
      const downloadPercent =
        rawPercent === null
          ? this.status.downloadPercent
          : Math.max(0, Math.min(100, Math.round(rawPercent)))
      this.setStatus({
        phase: 'downloading',
        downloadPercent,
        bytesPerSecond: toFiniteNumberOrNull(progress.bytesPerSecond),
        transferredBytes: toFiniteNumberOrNull(progress.transferred),
        totalBytes: toFiniteNumberOrNull(progress.total),
        error: null
      })
    })

    bind('update-downloaded', (rawInfo) => {
      const info = (rawInfo ?? {}) as UpdaterInfoPayload
      this.setStatus({
        phase: 'downloaded',
        availableVersion:
          typeof info.version === 'string' && info.version.trim()
            ? info.version.trim()
            : this.status.availableVersion,
        releaseDate:
          typeof info.releaseDate === 'string' && info.releaseDate.trim()
            ? info.releaseDate.trim()
            : this.status.releaseDate,
        releaseNotes:
          info.releaseNotes !== undefined
            ? normalizeReleaseNotes(info.releaseNotes)
            : this.status.releaseNotes,
        downloadPercent: 100,
        bytesPerSecond: null,
        error: null
      })
    })

    bind('error', (rawError) => {
      const message = formatAutoUpdateError(rawError)
      this.options.logger.warn('Auto-updater emitted error', { error: message })
      this.setStatus({
        phase: 'error',
        error: message
      })
    })
  }

  private detachListeners(): void {
    if (!this.driver) {
      this.listeners = []
      return
    }
    for (const [event, listener] of this.listeners) {
      this.driver.removeListener(event, listener)
    }
    this.listeners = []
  }

  private setStatus(patch: Partial<AppUpdateStatus>): void {
    this.status = {
      ...this.status,
      ...patch
    }
    try {
      this.options.emitStatus({ ...this.status })
    } catch (error) {
      this.options.logger.warn('Failed to emit update status', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}
