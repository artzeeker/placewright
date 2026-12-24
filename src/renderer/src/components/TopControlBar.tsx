import { useEffect, useRef, useState } from 'react'
import type { Project, StudioCockpitStatus } from '@shared/contracts'
import { Icon } from './Icon'
import {
  getStudioCache,
  patchStudioCache,
  saveProjectThumbnailFromScreenshot,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
import type { View } from './Sidebar'

const EMPTY_STUDIO_CACHE: StudioProjectCache = {
  status: null,
  selectedStudioId: null,
  consoleText: '',
  clearedBaseline: null,
  screenshot: null,
  updatedAt: 0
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

export function TopControlBar({
  activeProject,
  gitBranch,
  sidebarCollapsed,
  onToggleSidebar,
  onNavigate,
  onOpenPalette
}: {
  activeProject: Project | null
  gitBranch: string | null
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  onNavigate: (view: View) => void
  onOpenPalette: () => void
}): React.JSX.Element {
  const project = activeProject
  const projectKey = project?.id ?? ''
  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache
  }>(() => ({
    projectId: projectKey,
    cache: projectKey ? getStudioCache(projectKey) : EMPTY_STUDIO_CACHE
  }))
  // Never render another project's snapshot while a project switch is settling.
  const cache =
    cacheState.projectId === projectKey
      ? cacheState.cache
      : projectKey
        ? getStudioCache(projectKey)
        : EMPTY_STUDIO_CACHE
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const projectIdRef = useRef(projectKey)
  projectIdRef.current = projectKey
  const mountedRef = useRef(true)
  const busyRef = useRef<string | null>(null)
  const actionTokenRef = useRef(0)
  const feedbackTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
    }
  }, [])

  // Fetch the Studio snapshot once per project selection. All other updates
  // arrive through the shared studio cache instead of background polling.
  useEffect(() => {
    const id = projectKey
    projectIdRef.current = id
    actionTokenRef.current += 1
    busyRef.current = null
    setBusy(null)
    setFeedback(null)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    if (!id) {
      setCacheState({ projectId: '', cache: EMPTY_STUDIO_CACHE })
      return
    }
    setCacheState({ projectId: id, cache: getStudioCache(id) })
    const unsubscribe = subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
    let cancelled = false
    void window.placewright.studio
      .status(id, false)
      .then((result) => {
        if (cancelled || projectIdRef.current !== id) {
          return
        }
        if (result.ok) {
          mergeStudioStatus(id, result.value)
        }
      })
      .catch(() => {
        // Status is best-effort here; the Studio view surfaces detailed errors.
      })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [projectKey])

  const status = cache.status
  const activeStudio = status
    ? (status.studios.find((studio) => studio.id === cache.selectedStudioId) ??
      status.studios[0] ??
      null)
    : null
  const activeStudioId = activeStudio?.id ?? null
  const studioReady = Boolean(
    status && status.mcp.state === 'connected' && status.mcp.supported && activeStudio
  )
  const isPlaying = Boolean(activeStudio?.isPlaying)
  const rojo = status?.rojo ?? null
  const rojoRunning = rojo?.state === 'running' || rojo?.state === 'starting'
  const rojoForThisProject = Boolean(
    project && rojoRunning && rojo?.projectId === project.id
  )
  const rojoForOtherProject = Boolean(
    project && rojoRunning && rojo?.projectId && rojo.projectId !== project.id
  )
  const rojoLabel = rojoForThisProject ? `Rojo :${rojo?.port ?? 34872}` : 'Rojo'
  const studioLabel = !project ? 'No Studio' : studioReady ? 'Studio live' : 'Studio closed'
  const statusDotClass = studioReady ? 'is-live' : project ? 'is-closed' : 'is-none'

  function showFeedback(message: string): void {
    setFeedback(message)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null
      if (mountedRef.current) {
        setFeedback(null)
      }
    }, 2000)
  }

  async function handleTogglePlay(): Promise<void> {
    if (!project || !activeStudioId || !studioReady || busyRef.current !== null) {
      return
    }
    const targetProjectId = project.id
    const targetStudioId = activeStudioId
    const isStart = !isPlaying
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'play'
    setBusy('play')
    try {
      const result = await window.placewright.studio.setPlay(
        targetProjectId,
        targetStudioId,
        isStart
      )
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // Keep the last known state; the Studio cockpit reports the failure.
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleCapture(): Promise<void> {
    if (!project || !activeStudioId || !studioReady || busyRef.current !== null) {
      return
    }
    const targetProjectId = project.id
    const targetStudioId = activeStudioId
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'capture'
    setBusy('capture')
    try {
      const result = await window.placewright.studio.screenshot(
        targetProjectId,
        targetStudioId
      )
      if (result.ok) {
        patchStudioCache(targetProjectId, { screenshot: result.value })
        saveProjectThumbnailFromScreenshot(targetProjectId, result.value.dataUrl)
        if (projectIdRef.current === targetProjectId && mountedRef.current) {
          showFeedback('Captured')
        }
      }
    } catch {
      // Screenshot failures are surfaced in the Studio view.
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleToggleRojo(): Promise<void> {
    if (!project || rojoForOtherProject || busyRef.current !== null) {
      return
    }
    const targetProjectId = project.id
    const stopping = rojoForThisProject
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'rojo'
    setBusy('rojo')
    try {
      const result = stopping
        ? await window.placewright.studio.rojoStop(targetProjectId)
        : await window.placewright.studio.rojoStart(targetProjectId)
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // Rojo lifecycle errors are surfaced in the Studio view.
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  const playTitle = !project
    ? 'Open a project to playtest'
    : !studioReady
      ? 'Open a place in Roblox Studio to playtest'
      : isPlaying
        ? 'Stop the active playtest'
        : 'Start a playtest in Roblox Studio'
  const captureTitle = !project
    ? 'Open a project to capture a screenshot'
    : !studioReady
      ? 'Open a place in Roblox Studio to capture a screenshot'
      : 'Capture the current Studio viewport'
  const rojoTitle = rojoForOtherProject
    ? 'Rojo is running for another project. Open Studio to manage it.'
    : rojoForThisProject
      ? 'Stop the Rojo server for this project'
      : 'Start a Rojo server for this project'

  return (
    <header className="topbar" data-testid="top-control-bar">
      <div className="topbar__left">
        <button
          type="button"
          className="topbar__icon-btn"
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title="Toggle sidebar (Ctrl+B)"
          onClick={onToggleSidebar}
        >
          <Icon name="panelLeft" size={16} />
        </button>
        {project ? (
          <>
            <button
              type="button"
              className="topbar__project"
              title="Open Projects"
              onClick={() => onNavigate('projects')}
            >
              <Icon name="folder" size={14} />
              <span className="topbar__project-name">{project.name}</span>
            </button>
            {gitBranch ? (
              <span className="topbar__branch" title={`Git branch: ${gitBranch}`}>
                <Icon name="git" size={12} />
                <code>{gitBranch}</code>
              </span>
            ) : null}
          </>
        ) : (
          <span className="topbar__brand">Placewright</span>
        )}
      </div>

      {project ? (
        <div className="topbar__center">
          <div className="topbar__seg" role="group" aria-label="Studio controls">
            <button
              type="button"
              className={`topbar__action ${isPlaying ? 'is-playing' : ''}`}
              aria-label={isPlaying ? 'Stop playtest' : 'Start playtest'}
              title={playTitle}
              disabled={!studioReady || busy !== null}
              onClick={() => void handleTogglePlay()}
              data-testid="topbar-playtest"
            >
              <Icon name={isPlaying ? 'stop' : 'play'} size={13} />
              <span>
                {busy === 'play'
                  ? isPlaying
                    ? 'Stopping…'
                    : 'Starting…'
                  : isPlaying
                    ? 'Stop'
                    : 'Playtest'}
              </span>
            </button>
            <button
              type="button"
              className="topbar__action"
              aria-label="Capture Studio screenshot"
              title={captureTitle}
              disabled={!studioReady || busy !== null}
              onClick={() => void handleCapture()}
              data-testid="topbar-capture"
            >
              <Icon name="camera" size={13} />
              <span>{busy === 'capture' ? 'Capturing…' : 'Capture'}</span>
            </button>
            <button
              type="button"
              className={`topbar__action ${rojoForThisProject ? 'is-live' : ''}`}
              aria-label={rojoForThisProject ? 'Stop Rojo server' : 'Start Rojo server'}
              title={rojoTitle}
              disabled={busy !== null || rojoForOtherProject}
              onClick={() => void handleToggleRojo()}
              data-testid="topbar-rojo"
            >
              {rojoForThisProject ? (
                <span
                  className={`topbar__action-dot ${
                    rojo?.state === 'running' ? 'is-live' : 'is-pending'
                  }`}
                  aria-hidden="true"
                />
              ) : (
                <Icon name="terminal" size={13} />
              )}
              <span>
                {busy === 'rojo'
                  ? rojoForThisProject
                    ? 'Stopping…'
                    : 'Starting…'
                  : rojoLabel}
              </span>
            </button>
          </div>
          {feedback ? (
            <span className="topbar__feedback" role="status">
              {feedback}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="topbar__right">
        <button
          type="button"
          className="topbar__status"
          aria-label={`Studio status: ${studioLabel}`}
          title="Open Studio cockpit"
          onClick={() => onNavigate('studio')}
        >
          <span className={`topbar__status-dot ${statusDotClass}`} aria-hidden="true" />
          <span>{studioLabel}</span>
        </button>
        <button
          type="button"
          className="topbar__palette"
          aria-label="Open command palette"
          title="Open command palette (Ctrl+K)"
          data-testid="command-palette-trigger"
          onClick={onOpenPalette}
        >
          <Icon name="search" size={14} />
          <span className="topbar__palette-label">Search</span>
          <kbd className="topbar__kbd">Ctrl K</kbd>
        </button>
      </div>
    </header>
  )
}
