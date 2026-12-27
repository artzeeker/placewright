import { useEffect, useRef, useState } from 'react'
import type {
  AgentDetection,
  Project,
  SceneSyncStatus,
  StudioCockpitStatus
} from '@shared/contracts'
import { Icon } from './Icon'
import {
  getStudioCache,
  patchStudioCache,
  saveProjectThumbnailFromScreenshot,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
import {
  featureBlockedMessage,
  isFeatureEnabled,
  useProjectEnvironment
} from '../lib/environment'
import { agentStatusLabel, agentStatusTone } from '../lib/format'

export type AppView = 'starter' | 'workspace' | 'assets' | 'studio' | 'settings'
export type SettingsTab = 'general' | 'agents' | 'integrations' | 'updates'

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

export function TopTabBar({
  view,
  inProject,
  activeProject,
  projects,
  activeAgent,
  gitBranch,
  pendingChangesCount = 0,
  gitDirtyCount = 0,
  studioLive = false,
  updateAvailable = false,
  onNavigate,
  onBackFromSettings,
  onOpenSettings,
  onSelectProject,
  onGoStarter,
  onNewProject,
  onAddProject,
  onOpenPalette,
  onOpenEnvironment
}: {
  view: AppView
  inProject: boolean
  activeProject: Project | null
  projects: Project[]
  activeAgent: AgentDetection | null
  gitBranch: string | null
  pendingChangesCount?: number
  gitDirtyCount?: number
  studioLive?: boolean
  updateAvailable?: boolean
  onNavigate: (view: AppView) => void
  onBackFromSettings: () => void
  onOpenSettings: (tab?: SettingsTab) => void
  onSelectProject: (project: Project) => void
  onGoStarter: () => void
  onNewProject: () => void
  onAddProject: () => void
  onOpenPalette: () => void
  onOpenEnvironment: () => void
}): React.JSX.Element {
  const project = inProject ? activeProject : null
  const environment = useProjectEnvironment(project?.id ?? '')
  const environmentStatus =
    environment.projectId === (project?.id ?? '') ? environment.status : null
  const rojoEnabled = isFeatureEnabled(environmentStatus, 'studio.rojo')
  const rojoBlockedMessage = featureBlockedMessage(
    environmentStatus,
    'studio.rojo'
  )
  const projectKey = project?.id ?? ''
  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache
  }>(() => ({
    projectId: projectKey,
    cache: projectKey ? getStudioCache(projectKey) : EMPTY_STUDIO_CACHE
  }))
  const cache =
    cacheState.projectId === projectKey
      ? cacheState.cache
      : projectKey
        ? getStudioCache(projectKey)
        : EMPTY_STUDIO_CACHE
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [sceneStatus, setSceneStatus] = useState<SceneSyncStatus | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const projectIdRef = useRef(projectKey)
  projectIdRef.current = projectKey
  const mountedRef = useRef(true)
  const busyRef = useRef<string | null>(null)
  const actionTokenRef = useRef(0)
  const feedbackTimerRef = useRef<number | null>(null)
  const switcherRef = useRef<HTMLDivElement>(null)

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

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (
        switcherRef.current &&
        event.target instanceof Node &&
        !switcherRef.current.contains(event.target)
      ) {
        setMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    const id = projectKey
    projectIdRef.current = id
    actionTokenRef.current += 1
    busyRef.current = null
    setBusy(null)
    setFeedback(null)
    setMenuOpen(false)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    if (!id) {
      setCacheState({ projectId: '', cache: EMPTY_STUDIO_CACHE })
      setSceneStatus(null)
      return
    }
    setCacheState({ projectId: id, cache: getStudioCache(id) })
    const unsubscribe = subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
    let cancelled = false
    void window.roblue.studio
      .status(id, false)
      .then((result) => {
        if (cancelled || projectIdRef.current !== id) {
          return
        }
        if (result.ok) {
          mergeStudioStatus(id, result.value)
        }
      })
      .catch(() => undefined)
    setSceneStatus(null)
    void window.roblue.scene
      .status(id)
      .then((result) => {
        if (!cancelled && projectIdRef.current === id && result.ok) {
          setSceneStatus(result.value)
        }
      })
      .catch(() => undefined)
    const unsubScene = window.roblue.scene.onUpdated((event) => {
      if (event.projectId === id && mountedRef.current) {
        setSceneStatus(event.status)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
      unsubScene()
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
      const result = await window.roblue.studio.setPlay(
        targetProjectId,
        targetStudioId,
        isStart
      )
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // Studio cockpit reports action failures.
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
      const result = await window.roblue.studio.screenshot(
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
      // Studio cockpit reports screenshot failures.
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
    if (!rojoForThisProject && !rojoEnabled) {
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
        ? await window.roblue.studio.rojoStop(targetProjectId)
        : await window.roblue.studio.rojoStart(targetProjectId)
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      } else {
        showFeedback(result.error)
      }
    } catch {
      showFeedback('Rojo request failed.')
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleOpenStudio(): Promise<void> {
    if (!project || !rojoEnabled || busyRef.current !== null) return
    const targetProjectId = project.id
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'open-studio'
    setBusy('open-studio')
    try {
      const result = await window.roblue.scene.openInStudio(targetProjectId)
      if (!result.ok) {
        showFeedback(result.error)
        return
      }
      if (projectIdRef.current === targetProjectId && mountedRef.current) {
        setSceneStatus(result.value.status)
        showFeedback(result.value.studioLaunched ? 'Opened Studio' : 'Place ready')
      }
      const studioRes = await window.roblue.studio.status(targetProjectId, true)
      if (studioRes.ok) {
        mergeStudioStatus(targetProjectId, studioRes.value)
      }
    } catch {
      showFeedback('Could not open Studio.')
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  const showStarterChrome = view === 'starter' || (view === 'settings' && !inProject)
  const otherProjects = projects
    .filter((candidate) => candidate.id !== activeProject?.id)
    .slice(0, 6)
  const agentTone = agentStatusTone(activeAgent?.status)
  const workspaceHasActivity = pendingChangesCount > 0 || gitDirtyCount > 0
  const environmentLabel =
    environment.loading && !environmentStatus
      ? 'Env…'
      : environmentStatus
        ? environmentStatus.ready
          ? 'Env'
          : 'Setup'
        : 'Env'
  const environmentTitle = environmentStatus
    ? environmentStatus.summary
    : (environment.error ?? 'Project environment checklist')
  const playTitle = !studioReady
    ? 'Open a place in Roblox Studio to playtest'
    : isPlaying
      ? 'Stop playtest'
      : 'Start playtest'
  const captureTitle = !studioReady
    ? 'Open a place in Roblox Studio to capture'
    : 'Capture Studio viewport'
  const rojoTitle = rojoForOtherProject
    ? 'Rojo is running for another project.'
    : rojoForThisProject
      ? 'Stop Rojo server'
      : !rojoEnabled
        ? (rojoBlockedMessage ?? 'Rojo is unavailable.')
        : 'Start Rojo server'

  return (
    <header className="top-tabbar" data-testid="top-control-bar">
      <div className="top-tabbar__left">
        {showStarterChrome ? (
          <>
            <span className="top-tabbar__brand-mark" aria-hidden="true">
              <img src="./icon.png" alt="" className="top-tabbar__brand-img" />
            </span>
            <span className="top-tabbar__brand-name">Roblue</span>
            {view === 'settings' ? (
              <button
                type="button"
                className="top-tabbar__back"
                data-testid="settings-back-btn"
                onClick={onBackFromSettings}
              >
                <Icon name="chevronLeft" size={14} />
                <span>Projects</span>
              </button>
            ) : null}
          </>
        ) : (
          <>
            <span className="top-tabbar__brand-mark" aria-hidden="true">
              <img src="./icon.png" alt="" className="top-tabbar__brand-img" />
            </span>
            <div className="project-switcher" ref={switcherRef}>
              <button
                type="button"
                className={`project-switcher__trigger ${menuOpen ? 'is-open' : ''}`}
                data-testid="project-switcher"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={activeProject?.path ?? 'Switch project'}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <span className="project-switcher__name">
                  {activeProject?.name ?? 'Projects'}
                </span>
                <Icon name="chevronDown" size={13} />
              </button>
              {menuOpen ? (
                <div
                  className="project-menu"
                  role="menu"
                  aria-label="Project menu"
                >
                  {activeProject ? (
                    <div className="project-menu__head">
                      <strong>{activeProject.name}</strong>
                      <code title={activeProject.path}>{activeProject.path}</code>
                    </div>
                  ) : null}
                  {otherProjects.length > 0 ? (
                    <div className="project-menu__section">
                      <span className="project-menu__label">Recent</span>
                      {otherProjects.map((candidate) => (
                        <button
                          key={candidate.id}
                          type="button"
                          role="menuitem"
                          className="project-menu__item"
                          onClick={() => {
                            setMenuOpen(false)
                            onSelectProject(candidate)
                          }}
                        >
                          <Icon name="folder" size={14} />
                          <span className="project-menu__item-text">{candidate.name}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className="project-menu__divider" />
                  <div className="project-menu__section">
                    <button
                      type="button"
                      role="menuitem"
                      className="project-menu__item"
                      data-testid="switch-to-starter"
                      onClick={() => {
                        setMenuOpen(false)
                        onGoStarter()
                      }}
                    >
                      <Icon name="columns" size={14} />
                      <span className="project-menu__item-text">All Projects…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="project-menu__item"
                      onClick={() => {
                        setMenuOpen(false)
                        onNewProject()
                      }}
                    >
                      <Icon name="folderPlus" size={14} />
                      <span className="project-menu__item-text">New project…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="project-menu__item"
                      onClick={() => {
                        setMenuOpen(false)
                        onAddProject()
                      }}
                    >
                      <Icon name="plus" size={14} />
                      <span className="project-menu__item-text">Add folder…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="project-menu__item"
                      onClick={() => {
                        setMenuOpen(false)
                        onOpenEnvironment()
                      }}
                    >
                      <Icon name="shield" size={14} />
                      <span className="project-menu__item-text">Project environment…</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
            {gitBranch ? (
              <span className="topbar__branch top-tabbar__branch" title={`Git branch: ${gitBranch}`}>
                <Icon name="git" size={11} />
                <code>{gitBranch}</code>
              </span>
            ) : null}
          </>
        )}
      </div>

      {!showStarterChrome ? (
        <nav
          className="top-tabbar__tabs"
          role="tablist"
          aria-label="Primary workspace tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === 'workspace'}
            data-testid="tab-workspace"
            className={`top-tab ${view === 'workspace' ? 'is-active' : ''}`}
            onClick={() => onNavigate('workspace')}
          >
            <Icon name="code" size={14} />
            <span>Workspace</span>
            {workspaceHasActivity ? (
              <span
                className={`top-tab__dot ${
                  pendingChangesCount > 0 ? 'top-tab__dot--pending' : 'top-tab__dot--git'
                }`}
                aria-hidden="true"
                data-testid={
                  pendingChangesCount > 0
                    ? 'nav-pending-changes-dot'
                    : 'nav-git-dirty-dot'
                }
              />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'assets'}
            data-testid="tab-assets"
            className={`top-tab ${view === 'assets' ? 'is-active' : ''}`}
            onClick={() => onNavigate('assets')}
          >
            <Icon name="cube" size={14} />
            <span>Assets</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'studio'}
            data-testid="tab-studio"
            className={`top-tab ${view === 'studio' ? 'is-active' : ''}`}
            onClick={() => onNavigate('studio')}
          >
            <Icon name="studio" size={14} />
            <span>Studio</span>
            {studioLive ? (
              <span
                className="top-tab__dot top-tab__dot--live"
                aria-hidden="true"
                data-testid="nav-studio-live-dot"
              />
            ) : null}
          </button>
        </nav>
      ) : null}

      <div className="top-tabbar__right">
        {showStarterChrome ? (
          <button
            type="button"
            className="top-tabbar__agent-pill"
            title={`${activeAgent?.name ?? 'Agent'}: ${agentStatusLabel(activeAgent?.status)}`}
            onClick={() => onOpenSettings('agents')}
          >
            <span className={`status-dot status-dot--${agentTone}`} aria-hidden="true" />
            <span>{activeAgent?.name ?? 'Agent'}</span>
          </button>
        ) : project ? (
          <>
            <div className="topbar__seg top-tabbar__studio-seg" role="group" aria-label="Studio controls">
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
                <span className="top-tabbar__action-label">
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
                <span className="top-tabbar__action-label">
                  {busy === 'capture' ? 'Capturing…' : 'Capture'}
                </span>
              </button>
              <button
                type="button"
                className={`topbar__action ${rojoForThisProject ? 'is-live' : ''}`}
                aria-label={rojoForThisProject ? 'Stop Rojo server' : 'Start Rojo server'}
                title={rojoTitle}
                disabled={
                  busy !== null ||
                  rojoForOtherProject ||
                  (!rojoForThisProject && !rojoEnabled)
                }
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
                <span className="top-tabbar__action-label">
                  {busy === 'rojo'
                    ? rojoForThisProject
                      ? 'Stopping…'
                      : 'Starting…'
                    : rojoLabel}
                </span>
              </button>
              <button
                type="button"
                className="topbar__action"
                aria-label="Open place in Roblox Studio"
                title={
                  !rojoEnabled
                    ? (rojoBlockedMessage ?? 'Install Rojo and the Rojo Studio plugin first.')
                    : 'Start Rojo and open place/*.rbxlx in Roblox Studio'
                }
                disabled={busy !== null || !rojoEnabled}
                onClick={() => void handleOpenStudio()}
                data-testid="topbar-open-studio"
              >
                <Icon name="studio" size={13} />
                <span className="top-tabbar__action-label">
                  {busy === 'open-studio' ? 'Opening…' : 'Open'}
                </span>
              </button>
            </div>
            {sceneStatus?.needsStudioReload ? (
              <button
                type="button"
                className="environment-chip is-warning"
                onClick={() => void handleOpenStudio()}
                disabled={busy !== null || !rojoEnabled}
                title="Git updated place/*.rbxlx. Click to reopen in Roblox Studio."
                data-testid="topbar-reload-studio"
              >
                <span className="status-dot status-dot--warning" aria-hidden="true" />
                <span>Reload</span>
              </button>
            ) : null}
            {feedback ? (
              <span className="topbar__feedback" role="status">
                {feedback}
              </span>
            ) : null}
            <button
              type="button"
              className={`environment-chip ${
                environment.loading && !environmentStatus
                  ? 'is-busy'
                  : environmentStatus?.ready
                    ? 'is-ready'
                    : environmentStatus
                      ? 'is-warning'
                      : ''
              }`}
              aria-label={`Project environment: ${environmentTitle}`}
              title={environmentTitle}
              onClick={onOpenEnvironment}
              data-testid="topbar-environment"
            >
              <span
                className={`status-dot status-dot--${
                  !environmentStatus
                    ? 'neutral'
                    : environmentStatus.ready
                      ? 'success'
                      : 'warning'
                }`}
                aria-hidden="true"
              />
              <span className="top-tabbar__env-label">{environmentLabel}</span>
            </button>
          </>
        ) : null}

        <button
          type="button"
          className="topbar__palette"
          aria-label="Open command palette"
          title="Command palette (Ctrl+K)"
          data-testid="command-palette-trigger"
          onClick={onOpenPalette}
        >
          <Icon name="search" size={14} />
          <kbd className="topbar__kbd">Ctrl K</kbd>
        </button>

        <button
          type="button"
          className={`top-tabbar__settings ${view === 'settings' ? 'is-active' : ''}`}
          aria-label="Settings"
          title={updateAvailable ? 'Settings (update available)' : 'Settings (Ctrl+,)'}
          data-testid="topbar-settings"
          onClick={() => (view === 'settings' ? onBackFromSettings() : onOpenSettings())}
        >
          <Icon name="settings" size={15} />
          {updateAvailable ? (
            <span
              className="top-tabbar__update-dot"
              aria-label="Update available"
              data-testid="topbar-update-dot"
            />
          ) : null}
        </button>
      </div>
    </header>
  )
}
