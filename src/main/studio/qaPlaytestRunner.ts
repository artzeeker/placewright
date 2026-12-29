import type { TurnQaReport, TurnQaStatus } from '@shared/contracts'
import type { ChangeTracker } from '../changes/changeTracker'
import type { Logger } from '../logging/logger'
import type { StudioService } from './studioService'

const DEFAULT_PLAYTEST_DURATION_MS = 4_500
const DEFAULT_POLL_INTERVAL_MS = 900
const MAX_PLAYTEST_DURATION_MS = 20_000
const MAX_CONSOLE_EXCERPT_CHARS = 3_000

const ERROR_LINE_PATTERN =
  /\b(?:error|exception|attempt to|stack begin|cannot|failed to load|is not a valid member|nil value|syntax error)\b|:\d+:/i
const WARNING_LINE_PATTERN =
  /\b(?:warn|warning|infinite yield possible|deprecated)\b/i

export interface ClassifiedConsole {
  status: TurnQaStatus
  errorCount: number
  warningCount: number
  excerpt: string
}

export function classifyConsoleOutput(text: string): ClassifiedConsole {
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)

  let errorCount = 0
  let warningCount = 0
  const flaggedLines: string[] = []

  for (const line of lines) {
    if (ERROR_LINE_PATTERN.test(line)) {
      errorCount += 1
      flaggedLines.push(line)
    } else if (WARNING_LINE_PATTERN.test(line)) {
      warningCount += 1
      flaggedLines.push(line)
    }
  }

  const status: TurnQaStatus =
    errorCount > 0 ? 'fail' : warningCount > 0 ? 'warn' : 'pass'

  const candidateLines =
    flaggedLines.length > 0
      ? [...flaggedLines, ...lines.slice(-6).filter((line) => !flaggedLines.includes(line))]
      : lines.slice(-20)
  const rawExcerpt = candidateLines.join('\n')
  const excerpt =
    rawExcerpt.length > MAX_CONSOLE_EXCERPT_CHARS
      ? `${rawExcerpt.slice(0, MAX_CONSOLE_EXCERPT_CHARS - 1)}…`
      : rawExcerpt

  return {
    status,
    errorCount,
    warningCount,
    excerpt
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export interface QaPlaytestRunnerDeps {
  studioService: Pick<
    StudioService,
    'getCockpitStatus' | 'setPlay' | 'getConsole' | 'getScreenshot'
  >
  changeTracker: Pick<ChangeTracker, 'saveQaImage'>
  logger?: Logger
}

export interface RunQaPlaytestParams {
  projectId: string
  sessionId: string
  turnId: string
  studioId?: string
  durationMs?: number
  pollIntervalMs?: number
  captureBefore?: boolean
}

export interface CaptureQaSnapshotParams {
  projectId: string
  turnId: string
  studioId?: string
}

interface ActiveRun {
  turnKey: string
  studioId: string
  controller: AbortController
}

export class QaPlaytestRunner {
  private readonly activeByStudio = new Map<string, ActiveRun>()
  private readonly activeByTurn = new Map<string, ActiveRun>()

  constructor(private readonly deps: QaPlaytestRunnerDeps) {}

  cancel(sessionId: string, turnId: string): boolean {
    const key = `${sessionId}:${turnId}`
    const active = this.activeByTurn.get(key)
    if (!active) return false
    active.controller.abort()
    return true
  }

  private async resolveStudio(
    projectId: string,
    requestedStudioId?: string
  ): Promise<{ id: string; name: string }> {
    const status = await this.deps.studioService.getCockpitStatus(projectId)
    if (status.mcp.state !== 'connected' || !status.mcp.supported) {
      throw new Error(
        status.mcp.message ??
          'Roblox Studio MCP is not connected. Open Studio with MCP enabled and try again.'
      )
    }
    if (status.studios.length === 0) {
      throw new Error(
        'No active Roblox Studio place is open. Open a place in Studio and try again.'
      )
    }
    const target = requestedStudioId
      ? status.studios.find((studio) => studio.id === requestedStudioId)
      : status.studios[0]
    if (!target) {
      throw new Error('Selected Roblox Studio window is no longer available.')
    }
    return { id: target.id, name: target.name }
  }

  async runPlaytest(params: RunQaPlaytestParams): Promise<TurnQaReport> {
    const studio = await this.resolveStudio(params.projectId, params.studioId)
    if (this.activeByStudio.has(studio.id)) {
      throw new Error(
        `A QA playtest is already running in "${studio.name}". Wait for it to finish or cancel it first.`
      )
    }

    const turnKey = `${params.sessionId}:${params.turnId}`
    const controller = new AbortController()
    const run: ActiveRun = { turnKey, studioId: studio.id, controller }
    this.activeByStudio.set(studio.id, run)
    this.activeByTurn.set(turnKey, run)

    const durationMs = Math.min(
      MAX_PLAYTEST_DURATION_MS,
      Math.max(500, Math.floor(params.durationMs ?? DEFAULT_PLAYTEST_DURATION_MS))
    )
    const pollIntervalMs = Math.max(
      100,
      Math.floor(params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
    )
    const captureBefore = params.captureBefore !== false

    const startedAt = Date.now()
    let beforeScreenshotPath: string | null = null
    let afterScreenshotPath: string | null = null
    let consoleText = ''
    let note: string | null = null
    let playStarted = false

    try {
      if (captureBefore && !controller.signal.aborted) {
        try {
          const shot = await this.deps.studioService.getScreenshot(
            params.projectId,
            studio.id
          )
          beforeScreenshotPath = await this.deps.changeTracker.saveQaImage(
            params.turnId,
            'qa-before',
            shot.dataUrl
          )
        } catch (error) {
          this.deps.logger?.warn('Could not capture pre-play QA screenshot', {
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }

      if (!controller.signal.aborted) {
        await this.deps.studioService.setPlay(params.projectId, studio.id, true)
        playStarted = true

        const deadline = Date.now() + durationMs
        while (!controller.signal.aborted) {
          try {
            const consoleRes = await this.deps.studioService.getConsole(
              params.projectId,
              studio.id
            )
            consoleText = consoleRes.text
          } catch (error) {
            note = `Console poll failed: ${error instanceof Error ? error.message : String(error)}`
          }

          const remaining = deadline - Date.now()
          if (remaining <= 0) break
          await abortableSleep(Math.min(pollIntervalMs, remaining), controller.signal)
        }

        if (!controller.signal.aborted) {
          try {
            const shot = await this.deps.studioService.getScreenshot(
              params.projectId,
              studio.id
            )
            afterScreenshotPath = await this.deps.changeTracker.saveQaImage(
              params.turnId,
              'qa-after',
              shot.dataUrl
            )
          } catch (error) {
            note = note
              ? `${note} Post-play screenshot failed.`
              : `Post-play screenshot failed: ${error instanceof Error ? error.message : String(error)}`
          }
        }
      }

      if (controller.signal.aborted) {
        note = 'Playtest cancelled by user.'
      }
    } finally {
      if (playStarted) {
        await this.deps.studioService
          .setPlay(params.projectId, studio.id, false)
          .catch((error: unknown) => {
            this.deps.logger?.warn('Failed to stop Studio playtest after QA run', {
              studioId: studio.id,
              error: error instanceof Error ? error.message : String(error)
            })
          })
      }
      this.activeByStudio.delete(studio.id)
      this.activeByTurn.delete(turnKey)
    }

    const classified = classifyConsoleOutput(consoleText)
    return {
      status: classified.status,
      studioId: studio.id,
      studioName: studio.name,
      beforeScreenshotPath,
      afterScreenshotPath,
      consoleErrorCount: classified.errorCount,
      consoleWarningCount: classified.warningCount,
      consoleExcerpt: classified.excerpt,
      durationMs: Math.max(0, Date.now() - startedAt),
      note,
      ranAt: new Date().toISOString()
    }
  }

  async captureSnapshot(params: CaptureQaSnapshotParams): Promise<TurnQaReport> {
    const studio = await this.resolveStudio(params.projectId, params.studioId)
    const startedAt = Date.now()
    let afterScreenshotPath: string | null = null
    let consoleText = ''
    let note: string | null = null

    try {
      const consoleRes = await this.deps.studioService.getConsole(
        params.projectId,
        studio.id
      )
      consoleText = consoleRes.text
    } catch (error) {
      note = `Console capture failed: ${error instanceof Error ? error.message : String(error)}`
    }

    try {
      const shot = await this.deps.studioService.getScreenshot(
        params.projectId,
        studio.id
      )
      afterScreenshotPath = await this.deps.changeTracker.saveQaImage(
        params.turnId,
        'qa-after',
        shot.dataUrl
      )
    } catch (error) {
      note = note
        ? `${note} Screenshot capture failed.`
        : `Screenshot capture failed: ${error instanceof Error ? error.message : String(error)}`
    }

    const classified = classifyConsoleOutput(consoleText)
    return {
      status: classified.status,
      studioId: studio.id,
      studioName: studio.name,
      beforeScreenshotPath: null,
      afterScreenshotPath,
      consoleErrorCount: classified.errorCount,
      consoleWarningCount: classified.warningCount,
      consoleExcerpt: classified.excerpt,
      durationMs: Math.max(0, Date.now() - startedAt),
      note,
      ranAt: new Date().toISOString()
    }
  }
}
