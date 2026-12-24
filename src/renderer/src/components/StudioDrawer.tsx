import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  IpcResult,
  Project,
  StudioCockpitStatus,
  StudioConsoleResult,
  StudioScreenshotResult
} from '@shared/contracts'
import { Icon } from './Icon'
import {
  getStudioCache,
  patchStudioCache,
  saveProjectThumbnailFromScreenshot,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'

interface StudioDrawerProps {
  project: Project | null
  guidance: string | null
  onClose: () => void
  onInsertPrompt: (text: string) => void
  onOpenGuidance: () => void
}

const EMPTY_STUDIO_CACHE: StudioProjectCache = {
  status: null,
  selectedStudioId: null,
  consoleText: '',
  clearedBaseline: null,
  screenshot: null,
  updatedAt: 0
}

const MAX_CONSOLE_CHARS = 24_000
const MAX_PROMPT_EXCERPT = 1200
const ERROR_LINE_RE =
  /\b(error|exception|traceback|stack trace|failed|failure|attempt to|is not a valid member|stack begin)\b/i

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function mergeStudioStatus(projectId: string, status: StudioCockpitStatus): void {
  const current = getStudioCache(projectId)
  const selectedStudioId =
    current.selectedStudioId &&
    status.studios.some((studio) => studio.id === current.selectedStudioId)
      ? current.selectedStudioId
      : (status.studios[0]?.id ?? null)
  patchStudioCache(projectId, { status, selectedStudioId })
}

function formatCapturedAt(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDimensions(screenshot: StudioScreenshotResult): string | null {
  if (!screenshot.width || !screenshot.height) {
    return null
  }
  return `${screenshot.width} × ${screenshot.height}`
}

/**
 * Build a concise, ready-to-send prompt from Studio console output. Prefers the
 * last error/stack lines when an error keyword is present; otherwise falls back
 * to the most recent output lines.
 */
export function buildConsolePrompt(consoleText: string): string {
  const lines = consoleText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))

  let errorIndex = -1
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (ERROR_LINE_RE.test(lines[index])) {
      errorIndex = index
      break
    }
  }

  let excerptLines: string[]
  if (errorIndex >= 0) {
    // Include one line of context before the error (often the emitting script)
    // and the stack/continuation lines that follow it.
    const contextStart = Math.max(0, errorIndex - 1)
    excerptLines = lines.slice(contextStart, errorIndex + 10)
  } else {
    excerptLines = lines.filter((line) => line.trim().length > 0).slice(-8)
  }

  const excerpt = excerptLines.join('\n').trim().slice(-MAX_PROMPT_EXCERPT)
  if (!excerpt) {
    return ''
  }
  const fence = excerpt.includes('```') ? '~~~' : '```'
  return `Investigate and fix the latest Roblox Studio console output. Explain the root cause before changing code:\n\n${fence}\n${excerpt}\n${fence}`
}

export function StudioDrawer({
  project,
  guidance,
  onClose,
  onInsertPrompt,
  onOpenGuidance
}: StudioDrawerProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const [cache, setCache] = useState<StudioProjectCache>(() =>
    projectId ? getStudioCache(projectId) : EMPTY_STUDIO_CACHE
  )
  const [statusLoading, setStatusLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [consoleRefreshing, setConsoleRefreshing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const busyRef = useRef<string | null>(null)
  const consoleRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Follow the shared Studio cache for the active project.
  useEffect(() => {
    busyRef.current = null
    setBusyAction(null)
    setActionError(null)
    setConsoleRefreshing(false)
    setStatusLoading(false)
    if (!projectId) {
      setCache(EMPTY_STUDIO_CACHE)
      return
    }
    setCache(getStudioCache(projectId))
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === projectId) {
        setCache(getStudioCache(projectId))
      }
    })
  }, [projectId])

  // Populate the shared cache once when the drawer opens without a snapshot.
  useEffect(() => {
    if (!projectId || !projectExists) {
      return
    }
    if (getStudioCache(projectId).status !== null) {
      return
    }
    let cancelled = false
    setStatusLoading(true)
    setActionError(null)
    void window.placewright.studio
      .status(projectId, false)
      .then((result) => {
        if (cancelled || projectIdRef.current !== projectId) {
          return
        }
        if (result.ok) {
          mergeStudioStatus(projectId, result.value)
        } else {
          setActionError(result.error)
        }
      })
      .catch((caught) => {
        if (!cancelled && projectIdRef.current === projectId) {
          setActionError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!cancelled && projectIdRef.current === projectId && mountedRef.current) {
          setStatusLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [projectId, projectExists])

  const status = cache.status
  const activeStudio = status
    ? (status.studios.find((studio) => studio.id === cache.selectedStudioId) ??
      status.studios[0] ??
      null)
    : null
  const studioReady = Boolean(
    status && status.mcp.state === 'connected' && status.mcp.supported && activeStudio
  )
  const isPlaying = Boolean(activeStudio?.isPlaying)
  const rojo = status?.rojo ?? null

  const consoleTail = useMemo(() => {
    const text = cache.consoleText
    if (!text) {
      return ''
    }
    return text.length > MAX_CONSOLE_CHARS ? text.slice(text.length - MAX_CONSOLE_CHARS) : text
  }, [cache.consoleText])

  useEffect(() => {
    const element = consoleRef.current
    if (element) {
      element.scrollTop = element.scrollHeight
    }
  }, [consoleTail])

  let rojoLabel = 'Rojo stopped'
  let rojoDot = 'idle'
  if (rojo) {
    if (rojo.state === 'running') {
      rojoLabel = `Rojo :${rojo.port ?? 34872}`
      rojoDot = 'live'
    } else if (rojo.state === 'starting') {
      rojoLabel = 'Rojo starting'
      rojoDot = 'pending'
    } else if (rojo.state === 'error') {
      rojoLabel = 'Rojo error'
      rojoDot = 'danger'
    } else if (rojo.state === 'unavailable') {
      rojoLabel = 'Rojo unavailable'
      rojoDot = 'idle'
    }
  }

  let statusLabel = 'Not connected'
  if (!project || !projectExists) {
    statusLabel = 'No project'
  } else if (statusLoading && !status) {
    statusLabel = 'Checking…'
  } else if (studioReady) {
    statusLabel = isPlaying ? 'Playing' : 'Ready'
  }

  async function runAction<T>(
    key: string,
    task: () => Promise<IpcResult<T>>,
    onSuccess: (value: T) => void
  ): Promise<void> {
    if (busyRef.current) {
      return
    }
    const targetProjectId = projectId
    if (!targetProjectId) {
      return
    }
    busyRef.current = key
    setBusyAction(key)
    setActionError(null)
    try {
      const result = await task()
      if (!mountedRef.current || projectIdRef.current !== targetProjectId) {
        return
      }
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      onSuccess(result.value)
    } catch (caught) {
      if (mountedRef.current && projectIdRef.current === targetProjectId) {
        setActionError(errorMessage(caught))
      }
    } finally {
      if (busyRef.current === key) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusyAction(null)
        }
      }
    }
  }

  function handleRefreshStatus(): void {
    if (!projectId || !projectExists || statusLoading || busyRef.current) {
      return
    }
    const targetProjectId = projectId
    setStatusLoading(true)
    setActionError(null)
    void window.placewright.studio
      .status(targetProjectId, true)
      .then((result) => {
        if (!mountedRef.current || projectIdRef.current !== targetProjectId) {
          return
        }
        if (result.ok) {
          mergeStudioStatus(targetProjectId, result.value)
        } else {
          setActionError(result.error)
        }
      })
      .catch((caught) => {
        if (mountedRef.current && projectIdRef.current === targetProjectId) {
          setActionError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (mountedRef.current && projectIdRef.current === targetProjectId) {
          setStatusLoading(false)
        }
      })
  }

  function handleCapture(): void {
    if (!projectId || !activeStudio || !studioReady) {
      return
    }
    const targetProjectId = projectId
    const studioId = activeStudio.id
    void runAction<StudioScreenshotResult>(
      'capture',
      () => window.placewright.studio.screenshot(targetProjectId, studioId),
      (shot) => {
        patchStudioCache(targetProjectId, { screenshot: shot })
        saveProjectThumbnailFromScreenshot(targetProjectId, shot.dataUrl)
      }
    )
  }

  function handleTogglePlay(): void {
    if (!projectId || !activeStudio || !studioReady) {
      return
    }
    const targetProjectId = projectId
    const studioId = activeStudio.id
    const isStart = !activeStudio.isPlaying
    void runAction<StudioCockpitStatus>(
      isStart ? 'play' : 'stop',
      () => window.placewright.studio.setPlay(targetProjectId, studioId, isStart),
      (nextStatus) => {
        mergeStudioStatus(targetProjectId, nextStatus)
      }
    )
  }

  function handleRefreshConsole(): void {
    if (!projectId || !activeStudio || !studioReady || consoleRefreshing) {
      return
    }
    const targetProjectId = projectId
    const studioId = activeStudio.id
    setConsoleRefreshing(true)
    setActionError(null)
    void window.placewright.studio
      .console(targetProjectId, studioId)
      .then((result: IpcResult<StudioConsoleResult>) => {
        if (!mountedRef.current || projectIdRef.current !== targetProjectId) {
          return
        }
        if (!result.ok) {
          setActionError(result.error)
          return
        }
        patchStudioCache(targetProjectId, { consoleText: result.value.text })
      })
      .catch((caught) => {
        if (mountedRef.current && projectIdRef.current === targetProjectId) {
          setActionError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (mountedRef.current && projectIdRef.current === targetProjectId) {
          setConsoleRefreshing(false)
        }
      })
  }

  function handleSendError(): void {
    const prompt = buildConsolePrompt(cache.consoleText)
    if (!prompt) {
      return
    }
    onInsertPrompt(prompt)
  }

  const dimensions = cache.screenshot ? formatDimensions(cache.screenshot) : null
  const hasConsole = consoleTail.trim().length > 0
  const busy = busyAction !== null

  return (
    <aside
      className="studio-drawer card"
      id="chat-studio-drawer"
      data-testid="studio-drawer"
      aria-label="Studio drawer"
    >
      <div className="studio-drawer__head">
        <div className="studio-drawer__title-row">
          <span
            className={`studio-drawer__status-dot ${studioReady ? 'is-live' : ''} ${
              isPlaying ? 'is-playing' : ''
            }`}
            aria-hidden="true"
          />
          <h3>Studio</h3>
          <span className="studio-drawer__status-text">{statusLabel}</span>
        </div>
        <div className="studio-drawer__head-actions">
          <button
            type="button"
            className={`icon-btn studio-drawer__icon-btn ${statusLoading ? 'is-spinning' : ''}`}
            aria-label="Refresh Studio status"
            title="Refresh Studio status"
            onClick={handleRefreshStatus}
            disabled={!projectExists || statusLoading || busy}
          >
            <Icon name="refresh" size={14} />
          </button>
          <button
            type="button"
            className="icon-btn studio-drawer__icon-btn"
            aria-label="Close Studio drawer"
            title="Close Studio drawer"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

      {actionError ? (
        <p className="studio-drawer__error" role="alert">
          <Icon name="alert" size={14} />
          <span>{actionError}</span>
        </p>
      ) : null}

      <section className="studio-drawer__section" aria-label="Studio preview">
        <div className="studio-drawer__section-head">
          <span className="studio-drawer__label">Preview</span>
          <div className="studio-drawer__toolbar">
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={handleCapture}
              disabled={!studioReady || busy}
              title={
                studioReady
                  ? 'Capture a screenshot from Roblox Studio'
                  : 'Open a place in Roblox Studio first'
              }
            >
              <Icon name="camera" size={13} />
              {busyAction === 'capture' ? 'Capturing…' : 'Capture'}
            </button>
            <button
              type="button"
              className={`btn btn--small ${studioReady && !isPlaying ? 'btn--primary' : 'btn--secondary'}`}
              onClick={handleTogglePlay}
              disabled={!studioReady || busy}
              title={
                studioReady
                  ? isPlaying
                    ? 'Stop the playtest in Roblox Studio'
                    : 'Start a playtest in Roblox Studio'
                  : 'Open a place in Roblox Studio first'
              }
            >
              <Icon name={isPlaying ? 'stop' : 'play'} size={13} />
              {busyAction === 'play'
                ? 'Starting…'
                : busyAction === 'stop'
                  ? 'Stopping…'
                  : isPlaying
                    ? 'Stop'
                    : 'Playtest'}
            </button>
          </div>
        </div>

        {cache.screenshot ? (
          <figure className="studio-drawer__preview">
            <div className="studio-drawer__frame">
              <img
                className="studio-drawer__shot"
                src={cache.screenshot.dataUrl}
                alt="Roblox Studio preview"
              />
            </div>
            <figcaption className="studio-drawer__meta">
              <span>{formatCapturedAt(cache.screenshot.capturedAt)}</span>
              {dimensions ? <span>{dimensions}</span> : null}
            </figcaption>
          </figure>
        ) : (
          <div
            className="studio-drawer__wire"
            aria-label={
              studioReady
                ? 'Studio connected, click Capture to take a screenshot'
                : 'Open a place in Roblox Studio'
            }
          >
            <div className="studio-drawer__wire-inner" aria-hidden="true">
              <span className="studio-drawer__wire-bar" />
              <span className="studio-drawer__wire-panel" />
              <span className="studio-drawer__wire-panel studio-drawer__wire-panel--short" />
              <span className="studio-drawer__wire-panel studio-drawer__wire-panel--wide" />
            </div>
            <p className="studio-drawer__wire-text">
              {!project || !projectExists
                ? 'No active project'
                : statusLoading && !status
                  ? 'Checking Studio…'
                  : studioReady
                    ? 'Studio connected · Click Capture'
                    : 'Open a place in Roblox Studio'}
            </p>
          </div>
        )}
      </section>

      <section className="studio-drawer__section" aria-label="Studio console">
        <div className="studio-drawer__section-head">
          <span className="studio-drawer__label">Console</span>
          <button
            type="button"
            className="btn btn--ghost btn--small studio-drawer__ghost"
            onClick={handleRefreshConsole}
            disabled={!studioReady || consoleRefreshing}
            title={
              studioReady ? 'Refresh Studio console output' : 'Open a place in Roblox Studio first'
            }
          >
            <Icon name="refresh" size={13} />
            {consoleRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        <pre
          ref={consoleRef}
          className={`studio-drawer__console ${hasConsole ? '' : 'is-empty'}`}
          data-testid="studio-drawer-console"
          tabIndex={0}
        >
          {hasConsole ? consoleTail : 'No console output yet.'}
        </pre>
        <button
          type="button"
          className="btn btn--secondary btn--small studio-drawer__send-error"
          onClick={handleSendError}
          disabled={!hasConsole}
          title={
            hasConsole
              ? 'Insert the latest console error into the chat composer'
              : 'No console output to send yet'
          }
        >
          <Icon name="alert" size={13} />
          Send latest error to AI
        </button>
      </section>

      <section
        className="studio-drawer__section studio-drawer__section--context"
        aria-label="Quick context"
      >
        <span className="studio-drawer__label">Context</span>
        <dl className="studio-drawer__facts">
          <div className="studio-drawer__fact">
            <dt>Rojo</dt>
            <dd>
              <span
                className={`studio-drawer__dot studio-drawer__dot--${rojoDot}`}
                aria-hidden="true"
              />
              {rojoLabel}
            </dd>
          </div>
          <div className="studio-drawer__fact">
            <dt>Guidance</dt>
            <dd>
              {guidance ? (
                <button
                  type="button"
                  className="studio-drawer__link"
                  onClick={onOpenGuidance}
                  title="View AGENTS.md guidance in Chat"
                >
                  <Icon name="file" size={13} />
                  AGENTS.md
                </button>
              ) : (
                <span className="studio-drawer__muted">No AGENTS.md</span>
              )}
            </dd>
          </div>
        </dl>
      </section>
    </aside>
  )
}
