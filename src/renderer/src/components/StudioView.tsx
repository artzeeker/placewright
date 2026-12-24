import { useEffect, useRef, useState } from 'react'
import type {
  Project,
  RojoServerStatus,
  StudioCockpitStatus,
  StudioScreenshotResult
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'

interface StudioViewProps {
  project: Project | null
  onGoProjects: () => void
}

type StatusMode = 'initial' | 'refresh' | 'poll'

const EMPTY_CONSOLE =
  'No console output yet. Run scripts or start a playtest in Studio to see output here.'

const ROJO_STATE_LABELS: Record<RojoServerStatus['state'], string> = {
  stopped: 'Stopped',
  starting: 'Starting',
  running: 'Running',
  error: 'Error',
  unavailable: 'Unavailable'
}

function rojoTone(state: RojoServerStatus['state']): Tone {
  switch (state) {
    case 'running':
      return 'success'
    case 'starting':
      return 'accent'
    case 'error':
      return 'danger'
    case 'unavailable':
      return 'warning'
    default:
      return 'neutral'
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function mergeConsoleText(previous: string, incoming: string): string {
  if (!incoming) return previous
  if (!previous) return incoming
  if (incoming === previous) return previous
  if (incoming.startsWith(previous)) return incoming
  if (previous.includes(incoming)) return previous
  if (previous.endsWith(`${incoming}`)) return previous
  const separator =
    previous.endsWith('\n') || incoming.startsWith('\n') ? '' : previous.length > 0 ? '\n' : ''
  return `${previous}${separator}${incoming}`
}

export function StudioView({ project, onGoProjects }: StudioViewProps): React.JSX.Element {
  const [status, setStatus] = useState<StudioCockpitStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [selectedStudioId, setSelectedStudioId] = useState('')
  const [consoleText, setConsoleText] = useState('')
  const [consoleUpdatedAt, setConsoleUpdatedAt] = useState<string | null>(null)
  const [consoleError, setConsoleError] = useState<string | null>(null)
  const [consoleRefreshing, setConsoleRefreshing] = useState(false)
  const [screenshot, setScreenshot] = useState<StudioScreenshotResult | null>(null)

  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const busyActionRef = useRef<string | null>(null)
  busyActionRef.current = busyAction
  const statusInFlightRef = useRef(false)
  const consoleInFlightRef = useRef(false)

  const activeStudio = status
    ? status.studios.find((studio) => studio.id === selectedStudioId) ??
      status.studios[0] ??
      null
    : null
  const studioReady = Boolean(
    status &&
      status.mcp.state === 'connected' &&
      status.mcp.supported &&
      activeStudio !== null
  )
  const busy = busyAction !== null
  const rojo = status?.rojo ?? null
  const rojoRunning = rojo?.state === 'running' || rojo?.state === 'starting'
  const rojoForOtherProject = Boolean(
    rojoRunning && rojo?.projectId && rojo.projectId !== projectId
  )

  function applyStatus(next: StudioCockpitStatus): void {
    setStatus(next)
    setSelectedStudioId((previous) => {
      if (previous && next.studios.some((studio) => studio.id === previous)) {
        return previous
      }
      return next.studios[0]?.id ?? ''
    })
    if (next.studios.length === 0) {
      setConsoleText('')
      setConsoleUpdatedAt(null)
      setConsoleError(null)
      setScreenshot(null)
    }
  }

  async function fetchStatus(mode: StatusMode): Promise<void> {
    const id = projectIdRef.current
    if (!id) return
    if (statusInFlightRef.current) return
    statusInFlightRef.current = true
    if (mode !== 'poll') {
      setLoading(true)
    }
    try {
      const result = await window.placewright.studio.status(id, mode === 'refresh')
      if (projectIdRef.current !== id) return
      if (!result.ok) {
        setStatusError(result.error)
        return
      }
      setStatusError(null)
      applyStatus(result.value)
    } catch (caught) {
      if (projectIdRef.current === id) {
        setStatusError(errorMessage(caught))
      }
    } finally {
      statusInFlightRef.current = false
      if (mode !== 'poll') {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    setStatus(null)
    setLoading(false)
    setStatusError(null)
    setActionError(null)
    setNotice(null)
    setBusyAction(null)
    setSelectedStudioId('')
    setConsoleText('')
    setConsoleUpdatedAt(null)
    setConsoleError(null)
    setConsoleRefreshing(false)
    setScreenshot(null)
    busyActionRef.current = null
    if (!projectId || !projectExists) {
      return
    }
    void fetchStatus('initial')
    // Fetch is intentionally scoped to project changes; later refreshes use polling
    // and explicit refresh actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectExists])

  useEffect(() => {
    if (!projectId || !projectExists) {
      return
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && busyActionRef.current === null) {
        void fetchStatus('poll')
      }
    }, 2500)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectExists])

  // Console polling is tied to the selected studio and only runs while the
  // MCP connection reports a supported, active Studio instance.
  useEffect(() => {
    if (!studioReady || !activeStudio) {
      return
    }
    const requestProjectId = projectId
    const studioId = activeStudio.id
    let cancelled = false

    async function pollConsole(): Promise<void> {
      if (consoleInFlightRef.current) return
      consoleInFlightRef.current = true
      try {
        const result = await window.placewright.studio.console(requestProjectId, studioId)
        if (cancelled) return
        if (!result.ok) {
          setConsoleError(result.error)
          return
        }
        setConsoleError(null)
        setConsoleText((previous) => mergeConsoleText(previous, result.value.text))
        setConsoleUpdatedAt(result.value.capturedAt)
      } catch (caught) {
        if (!cancelled) {
          setConsoleError(errorMessage(caught))
        }
      } finally {
        consoleInFlightRef.current = false
      }
    }

    void pollConsole()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollConsole()
      }
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [projectId, activeStudio?.id, studioReady])

  async function perform<T>(
    key: string,
    task: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>
  ): Promise<T | null> {
    if (busyActionRef.current) {
      return null
    }
    busyActionRef.current = key
    setBusyAction(key)
    setActionError(null)
    setNotice(null)
    try {
      const result = await task()
      if (!result.ok) {
        setActionError(result.error)
        return null
      }
      return result.value
    } catch (caught) {
      setActionError(errorMessage(caught))
      return null
    } finally {
      busyActionRef.current = null
      setBusyAction(null)
    }
  }

  function handleRefresh(): void {
    setActionError(null)
    setStatusError(null)
    void fetchStatus('refresh')
  }

  async function handleRojoStart(): Promise<void> {
    if (!projectId) return
    const value = await perform('rojo-start', () =>
      window.placewright.studio.rojoStart(projectId)
    )
    if (value) {
      applyStatus(value)
      setNotice('Rojo server started.')
    } else {
      void fetchStatus('poll')
    }
  }

  async function handleRojoStop(): Promise<void> {
    if (!projectId) return
    const value = await perform('rojo-stop', () =>
      window.placewright.studio.rojoStop(projectId)
    )
    if (value) {
      applyStatus(value)
      setNotice('Rojo server stopped.')
    }
  }

  async function handlePlay(isStart: boolean): Promise<void> {
    if (!projectId || !activeStudio) return
    const studioId = activeStudio.id
    const value = await perform(isStart ? 'play-start' : 'play-stop', () =>
      window.placewright.studio.setPlay(projectId, studioId, isStart)
    )
    if (value) {
      applyStatus(value)
      setNotice(isStart ? 'Playtest started.' : 'Playtest stopped.')
    } else {
      void fetchStatus('poll')
    }
  }

  async function handleCapture(): Promise<void> {
    if (!projectId || !activeStudio) return
    const studioId = activeStudio.id
    const value = await perform('screenshot', () =>
      window.placewright.studio.screenshot(projectId, studioId)
    )
    if (value) {
      setScreenshot(value)
      setNotice('Screenshot captured.')
    }
  }

  async function handleRefreshConsole(): Promise<void> {
    if (!projectId || !activeStudio || consoleRefreshing) return
    setConsoleRefreshing(true)
    try {
      const result = await window.placewright.studio.console(projectId, activeStudio.id)
      if (!result.ok) {
        setConsoleError(result.error)
        return
      }
      setConsoleError(null)
      setConsoleText((previous) => mergeConsoleText(previous, result.value.text))
      setConsoleUpdatedAt(result.value.capturedAt)
    } catch (caught) {
      setConsoleError(errorMessage(caught))
    } finally {
      setConsoleRefreshing(false)
    }
  }

  function handleCompleteSelectStudio(studioId: string): void {
    if (studioId === activeStudio?.id) return
    setSelectedStudioId(studioId)
    setConsoleText('')
    setConsoleUpdatedAt(null)
    setConsoleError(null)
    setScreenshot(null)
  }

  let studioPillLabel = 'Studio closed'
  let studioPillTone: Tone = 'warning'
  if (status) {
    if (!status.installation.installed || status.mcp.state === 'unavailable') {
      studioPillLabel = 'Unavailable'
      studioPillTone = 'warning'
    } else if (status.mcp.state === 'error') {
      studioPillLabel = 'MCP error'
      studioPillTone = 'danger'
    } else if (status.mcp.state === 'unsupported' || !status.mcp.supported) {
      studioPillLabel = 'Unsupported'
      studioPillTone = 'danger'
    } else if (!activeStudio) {
      studioPillLabel = status.studioProcessRunning ? 'No active place' : 'Studio closed'
      studioPillTone = 'warning'
    } else if (activeStudio.isPlaying) {
      studioPillLabel = 'Playing'
      studioPillTone = 'success'
    } else {
      studioPillLabel = 'Ready'
      studioPillTone = 'success'
    }
  }

  return (
    <div className="view studio-view">
      <header className="page-header code-page-header">
        <div>
          <p className="eyebrow">Studio cockpit</p>
          <h1>Studio</h1>
          <p className="page-subtitle">
            Run a Rojo server for the project, connect to Roblox Studio through Studio MCP, start
            or stop playtests, stream console output, and capture screenshots.
          </p>
        </div>
        <div className="studio-header__actions">
          {project ? (
            <div className="project-context" title={project.path}>
              <Icon name="folder" size={16} />
              <div className="project-context__text">
                <span>{project.name}</span>
                <code>{project.path}</code>
              </div>
            </div>
          ) : null}
          {project && project.exists ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={handleRefresh}
              disabled={loading || busy}
              data-testid="studio-refresh"
            >
              <Icon name="refresh" size={14} />
              {loading ? 'Refreshing…' : 'Refresh cockpit'}
            </button>
          ) : null}
        </div>
      </header>

      {!project ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="studio" size={26} />
          </div>
          <p className="eyebrow">No active project</p>
          <h2>Open a project to use the Studio cockpit</h2>
          <p>
            The cockpit connects the active project to Rojo and Roblox Studio. Open or add a
            project, then return here to start Rojo and playtest.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !project.exists ? (
        <div className="chat-inline-warning" role="alert">
          <Icon name="alert" size={16} />
          <span>
            Project folder not found: <code>{project.path}</code>. Reconnect the project before
            using the Studio cockpit.
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={onGoProjects}
          >
            Go to Projects
          </button>
        </div>
      ) : loading && !status ? (
        <div className="studio-loading card" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Checking Rojo and Roblox Studio…</p>
        </div>
      ) : !status ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="alert" size={26} />
          </div>
          <p className="eyebrow">Studio cockpit</p>
          <h2>Could not read cockpit status</h2>
          <p>{statusError ?? 'Studio status is unavailable.'}</p>
          <button type="button" className="btn btn--primary" onClick={handleRefresh}>
            <Icon name="refresh" size={16} />
            Retry
          </button>
        </section>
      ) : (
        <>
          {statusError ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{statusError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio status error"
                onClick={() => setStatusError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {actionError ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{actionError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio action error"
                onClick={() => setActionError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--info git-banner" role="status">
              <Icon name="check" size={15} />
              <span>{notice}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio notice"
                onClick={() => setNotice(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}

          <div className="studio-grid">
            <section className="card studio-card" data-testid="studio-rojo-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="terminal" size={20} />
                  </div>
                  <div>
                    <h2>Rojo server</h2>
                    <p>Sync the project into Studio through a local Rojo server</p>
                  </div>
                </div>
                {rojo ? (
                  <StatusPill tone={rojoTone(rojo.state)} dot>
                    {ROJO_STATE_LABELS[rojo.state]}
                  </StatusPill>
                ) : null}
              </div>

              {rojo ? (
                <>
                  <dl className="detail-grid studio-details">
                    <div>
                      <dt>Version</dt>
                      <dd>{rojo.version ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>Project file</dt>
                      <dd>
                        <code>{rojo.projectFile ?? '—'}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Port</dt>
                      <dd>{rojo.port ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>PID</dt>
                      <dd>{rojo.pid ?? '—'}</dd>
                    </div>
                    {rojo.url ? (
                      <div className="detail-grid__wide">
                        <dt>URL</dt>
                        <dd>
                          <code>{rojo.url}</code>
                        </dd>
                      </div>
                    ) : null}
                    {rojo.launcher ? (
                      <div className="detail-grid__wide">
                        <dt>Launcher</dt>
                        <dd>
                          <code>{rojo.launcher}</code>
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  {rojoForOtherProject ? (
                    <div className="notice notice--warning" role="status">
                      <Icon name="info" size={15} />
                      <span>
                        Rojo is currently running for another project. Stop that server before
                        starting Rojo for this project.
                      </span>
                    </div>
                  ) : null}
                  {rojo.message ? (
                    <div
                      className={`notice ${
                        rojo.state === 'error' ? 'notice--danger' : 'notice--warning'
                      }`}
                      role="status"
                    >
                      <Icon name="alert" size={15} />
                      <span>{rojo.message}</span>
                    </div>
                  ) : null}
                  {rojo.state === 'running' && rojo.url ? (
                    <p className="studio-card__hint">
                      Rojo is serving the project at <code>{rojo.url}</code>. Connect the Rojo
                      plugin in Studio to sync files.
                    </p>
                  ) : null}
                  {rojo.output.length > 0 ? (
                    <pre
                      className="studio-rojo-output"
                      data-testid="studio-rojo-output"
                      aria-label="Rojo server output"
                    >
                      {rojo.output.slice(-12).join('\n')}
                    </pre>
                  ) : null}

                  <div className="studio-card__actions">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handleRojoStart()}
                      disabled={busy || rojoRunning}
                      data-testid="rojo-start"
                    >
                      <Icon name="play" size={14} />
                      {busyAction === 'rojo-start' ? 'Starting…' : 'Start Rojo'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleRojoStop()}
                      disabled={busy || !rojoRunning}
                      data-testid="rojo-stop"
                    >
                      <Icon name="stop" size={14} />
                      {busyAction === 'rojo-stop' ? 'Stopping…' : 'Stop Rojo'}
                    </button>
                  </div>
                </>
              ) : null}
            </section>

            <section className="card studio-card" data-testid="studio-connection-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="plug" size={20} />
                  </div>
                  <div>
                    <h2>Roblox Studio</h2>
                    <p>Studio MCP connection, active instances, and playtest controls</p>
                  </div>
                </div>
                <StatusPill tone={studioPillTone} dot>
                  {studioPillLabel}
                </StatusPill>
              </div>

              {status.message ? (
                <div
                  className={`notice ${
                    status.mcp.state === 'error' ||
                    status.mcp.state === 'unsupported' ||
                    !status.installation.installed
                      ? 'notice--danger'
                      : 'notice--warning'
                  }`}
                  role="status"
                  data-testid="studio-state-message"
                >
                  <Icon
                    name={
                      status.mcp.state === 'error' || status.mcp.state === 'unsupported'
                        ? 'alert'
                        : 'info'
                    }
                    size={15}
                  />
                  <span>{status.message}</span>
                </div>
              ) : (
                <div className="notice notice--info" role="status" data-testid="studio-state-message">
                  <Icon name="check" size={15} />
                  <span>Studio MCP connected and an active Studio instance is ready.</span>
                </div>
              )}

              <dl className="detail-grid studio-details">
                <div>
                  <dt>Studio MCP</dt>
                  <dd>
                    {status.mcp.state === 'connected'
                      ? 'Connected'
                      : status.mcp.state === 'unsupported'
                        ? 'Unsupported'
                        : status.mcp.state === 'error'
                          ? 'Error'
                          : 'Unavailable'}
                  </dd>
                </div>
                <div>
                  <dt>Protocol</dt>
                  <dd>{status.mcp.protocolVersion ?? '—'}</dd>
                </div>
                <div>
                  <dt>Server</dt>
                  <dd>
                    {status.mcp.serverName
                      ? `${status.mcp.serverName}${
                          status.mcp.serverVersion ? ` ${status.mcp.serverVersion}` : ''
                        }`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Tools</dt>
                  <dd>
                    {status.mcp.toolCount > 0
                      ? `${status.mcp.toolCount} available`
                      : '—'}
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Studio process</dt>
                  <dd>
                    {status.studioProcessRunning === true
                      ? 'Running'
                      : status.studioProcessRunning === false
                        ? 'Not running'
                        : 'Unknown'}
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Installation</dt>
                  <dd>
                    <code>{status.installation.versionDir ?? 'Not found'}</code>
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Studio MCP path</dt>
                  <dd>
                    <code>{status.installation.mcpExecutable ?? 'Not found'}</code>
                  </dd>
                </div>
              </dl>

              {activeStudio ? (
                <div className="studio-instance" data-testid="studio-instance">
                  <div className="studio-instance__top">
                    <label htmlFor="studio-instance-select">Studio instance</label>
                    {status.studios.length > 1 ? (
                      <select
                        id="studio-instance-select"
                        aria-label="Studio instance"
                        value={activeStudio.id}
                        onChange={(event) => handleCompleteSelectStudio(event.target.value)}
                        disabled={busy}
                      >
                        {status.studios.map((studio) => (
                          <option key={studio.id} value={studio.id}>
                            {studio.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <code className="studio-instance__single">{activeStudio.name}</code>
                    )}
                  </div>
                  <div className="studio-instance__meta">
                    <StatusPill
                      tone={activeStudio.isPlaying ? 'success' : 'neutral'}
                      dot
                    >
                      {activeStudio.isPlaying ? 'Playing' : 'Editing'}
                    </StatusPill>
                    <span>Mode: {activeStudio.mode ?? '—'}</span>
                    <span>State: {activeStudio.state ?? '—'}</span>
                    {activeStudio.placeId ? <span>Place: {activeStudio.placeId}</span> : null}
                  </div>
                  {activeStudio.file ? (
                    <p className="studio-card__hint studio-card__hint--path">
                      <code>{activeStudio.file}</code>
                    </p>
                  ) : null}
                  <div className="studio-playtest">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handlePlay(true)}
                      disabled={busy || !studioReady || activeStudio.isPlaying}
                      data-testid="start-play"
                    >
                      <Icon name="play" size={14} />
                      {busyAction === 'play-start' ? 'Starting…' : 'Start Playtest'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handlePlay(false)}
                      disabled={busy || !studioReady || !activeStudio.isPlaying}
                      data-testid="stop-play"
                    >
                      <Icon name="stop" size={14} />
                      {busyAction === 'play-stop' ? 'Stopping…' : 'Stop Playtest'}
                    </button>
                    <span className="studio-card__hint">
                      {activeStudio.isPlaying
                        ? 'Playtest is running in Studio. Stop returns to edit mode.'
                        : 'Start Playtest launches the play solo session in Studio.'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="studio-instance studio-instance--empty">
                  <Icon name="play" size={18} />
                  <p>
                    {status.mcp.state === 'connected' && status.mcp.supported
                      ? 'Playtest controls become available when an active Studio instance is connected.'
                      : 'Playtest controls are disabled until Studio MCP reports a supported, active Studio instance.'}
                  </p>
                </div>
              )}
            </section>

            <section className="card studio-card studio-console-card" data-testid="studio-console-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="terminal" size={20} />
                  </div>
                  <div>
                    <h2>Console</h2>
                    <p>Output log streamed from the selected Studio instance</p>
                  </div>
                </div>
                <div className="studio-card__head-actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void handleRefreshConsole()}
                    disabled={!studioReady || consoleRefreshing}
                    data-testid="refresh-console"
                  >
                    <Icon name="refresh" size={13} />
                    {consoleRefreshing ? 'Refreshing…' : 'Refresh'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => {
                      setConsoleText('')
                      setConsoleUpdatedAt(null)
                      setConsoleError(null)
                    }}
                    disabled={!consoleText}
                  >
                    Clear
                  </button>
                </div>
              </div>
              {consoleError ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{consoleError}</span>
                </div>
              ) : null}
              <pre
                className="studio-console"
                data-testid="studio-console"
                role="log"
                aria-label="Studio console output"
              >
                {consoleText ||
                  (studioReady
                    ? EMPTY_CONSOLE
                    : 'Console is unavailable until an active Studio instance is connected.')}
              </pre>
              <div className="studio-card__foot">
                <span>
                  {studioReady
                    ? 'Live polling via get_console_output'
                    : 'Not connected to an active Studio instance'}
                </span>
                {consoleUpdatedAt ? (
                  <span>Updated {new Date(consoleUpdatedAt).toLocaleTimeString()}</span>
                ) : null}
              </div>
            </section>

            <section
              className="card studio-card studio-screenshot-card"
              data-testid="studio-screenshot-card"
            >
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="camera" size={20} />
                  </div>
                  <div>
                    <h2>Screenshot</h2>
                    <p>Capture the current Studio viewport with screen_capture</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => void handleCapture()}
                  disabled={busy || !studioReady}
                  data-testid="capture-screenshot"
                >
                  <Icon name="camera" size={14} />
                  {busyAction === 'screenshot' ? 'Capturing…' : 'Capture screenshot'}
                </button>
              </div>
              {screenshot ? (
                <div className="studio-shot">
                  <div className="studio-shot__frame">
                    <img
                      src={screenshot.dataUrl}
                      alt="Studio screenshot"
                      data-testid="studio-screenshot"
                    />
                  </div>
                  <div className="studio-shot__meta">
                    <span>
                      Captured {new Date(screenshot.capturedAt).toLocaleTimeString()}
                    </span>
                    {screenshot.width && screenshot.height ? (
                      <span>
                        {screenshot.width} × {screenshot.height}
                      </span>
                    ) : null}
                    <span>{screenshot.mimeType}</span>
                  </div>
                  {screenshot.note ? (
                    <p className="studio-card__hint">{screenshot.note}</p>
                  ) : null}
                </div>
              ) : (
                <div className="studio-shot studio-shot--empty">
                  <Icon name="camera" size={26} />
                  <h3>No screenshot yet</h3>
                  <p>
                    Capture a screenshot while Studio is open to inspect the current viewport
                    here.
                  </p>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
