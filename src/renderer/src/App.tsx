import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  AcpProbeResult,
  AgentDetection,
  AgentFeature,
  AgentId,
  AppInfo,
  AppPreferencesUpdate,
  AppUpdateStatus,
  ChatPermissionMode,
  FeatureAgentConfig,
  IpcResult,
  McpServerView,
  Project,
  Settings
} from '@shared/contracts'
import { AGENT_IDS } from '@shared/contracts'
import { AppSettingsView } from './components/AppSettingsView'
import { CommandPalette } from './components/CommandPalette'
import { EnvironmentDialog } from './components/EnvironmentDialog'
import { Icon } from './components/Icon'
import { ChatView } from './components/ChatView'
import { useConfirmDialog } from './components/ConfirmDialog'
import { ErrorBoundary } from './components/ErrorBoundary'
import { GitView } from './components/GitView'
import { ProjectsView } from './components/ProjectsView'
import { ScaffoldWizard } from './components/ScaffoldWizard'
import { SettingsView } from './components/SettingsView'
import { SetupPipeline } from './components/SetupPipeline'
import { StudioView } from './components/StudioView'
import { Sidebar, type View } from './components/Sidebar'
import { TopControlBar } from './components/TopControlBar'
import {
  getStudioCache,
  patchStudioCache,
  subscribeStudioCache,
  type StudioProjectCache
} from './lib/studioCache'
import { refreshEnvironment } from './lib/environment'

// CodeView pulls in Monaco (~7 MB), so load it only when the Code view opens.
const CodeView = lazy(() =>
  import('./components/CodeView').then((mod) => ({ default: mod.CodeView }))
)
// AssetsView pulls in Three.js (~1.5 MB), so load it lazily as well.
const AssetsView = lazy(() =>
  import('./components/AssetsView').then((mod) => ({ default: mod.AssetsView }))
)

function unwrap<T>(result: IpcResult<T>): T {
  if (!result.ok) {
    throw new Error(result.error)
  }
  return result.value
}

function toMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

export default function App() {
  const [view, setView] = useState<View>('projects')
  const [projects, setProjects] = useState<Project[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [agents, setAgents] = useState<AgentDetection[]>([])
  const [activeAgentId, setActiveAgentId] = useState<AgentId>(AGENT_IDS.deepseekHarness)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus | null>(null)
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([])
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  const [activeProjectId, setActiveProjectId] = useState('')
  const [overrideInput, setOverrideInput] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scaffoldOpen, setScaffoldOpen] = useState(false)
  const [environmentOpen, setEnvironmentOpen] = useState(false)
  const [setupPipelineOpen, setSetupPipelineOpen] = useState(false)
  const [setupReopened, setSetupReopened] = useState(false)
  const [autoStartChatProjectId, setAutoStartChatProjectId] = useState<string | null>(null)
  const [requestedChatDraft, setRequestedChatDraft] = useState<string | null>(null)
  const [codeDirty, setCodeDirty] = useState(false)
  const [requestedCodeFile, setRequestedCodeFile] = useState<string | null>(null)
  const [probeResult, setProbeResult] = useState<AcpProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('placewright:sidebar-collapsed') === 'true'
    } catch {
      return false
    }
  })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [gitSummary, setGitSummary] = useState<{
    branch: string | null
    dirtyCount: number
  }>({ branch: null, dirtyCount: 0 })
  const [pendingChangesCount, setPendingChangesCount] = useState(0)
  const [studioCacheState, setStudioCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache | null
  }>({ projectId: '', cache: null })
  const overrideDraftsRef = useRef<Partial<Record<AgentId, string>>>({})
  const allowUnloadRef = useRef(false)
  const autoInstallAfterDownloadRef = useRef(false)
  const activeProjectIdRef = useRef(activeProjectId)
  activeProjectIdRef.current = activeProjectId
  const pendingRequestRef = useRef(0)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const [
          projectsResult,
          settingsResult,
          agentsResult,
          infoResult,
          setupStateResult
        ] = await Promise.all([
          window.placewright.projects.list(),
          window.placewright.settings.get(),
          window.placewright.agent.list(),
          window.placewright.app.info(),
          window.placewright.setup.getState()
        ])

        if (cancelled) {
          return
        }

        if (setupStateResult.ok && setupStateResult.value.shouldShowOnStartup) {
          setSetupReopened(false)
          setSetupPipelineOpen(true)
        }

        if (projectsResult.ok) {
          setProjects(projectsResult.value)
        } else {
          setError(projectsResult.error)
        }

        if (settingsResult.ok) {
          setSettings(settingsResult.value)
          setActiveAgentId(settingsResult.value.activeAgentId)
          setOverrideInput(
            settingsResult.value.agentOverridePaths[settingsResult.value.activeAgentId] ?? ''
          )
          const activeId = settingsResult.value.activeProjectId
          const hasValidActive = Boolean(
            activeId &&
              projectsResult.ok &&
              projectsResult.value.some((project) => project.id === activeId)
          )
          if (hasValidActive) {
            setActiveProjectId(activeId)
            if (
              settingsResult.value.startupView &&
              settingsResult.value.startupView !== 'projects'
            ) {
              setView(settingsResult.value.startupView)
            }
          }
        } else {
          setError((current) => current ?? settingsResult.error)
        }

        if (agentsResult.ok) {
          setAgents(agentsResult.value)
        } else {
          setError((current) => current ?? agentsResult.error)
        }

        if (infoResult.ok) {
          setAppInfo(infoResult.value)
        } else {
          setError((current) => current ?? infoResult.error)
        }
      } catch (caught) {
        if (!cancelled) {
          setError(toMessage(caught))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.placewright.updater
      .getStatus()
      .then((result) => {
        if (!cancelled && result.ok) {
          setUpdateStatus(result.value)
        }
      })
      .catch(() => undefined)
    void window.placewright.mcp
      .list(false)
      .then((result) => {
        if (!cancelled && result.ok) {
          setMcpServers(result.value)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return window.placewright.updater.onStatusChanged((next) => {
      setUpdateStatus(next)
      if (next.phase === 'downloaded') {
        setDismissedUpdateVersion(null)
        if (autoInstallAfterDownloadRef.current) {
          autoInstallAfterDownloadRef.current = false
          setBusyAction('update-install')
          void window.placewright.updater
            .install()
            .then((result) => {
              if (!result.ok) {
                setError(result.error)
                setBusyAction(null)
              }
            })
            .catch((caught) => {
              setError(toMessage(caught))
              setBusyAction(null)
            })
        }
      } else if (next.phase === 'error') {
        autoInstallAfterDownloadRef.current = false
      }
    })
  }, [])

  // Keep the main process informed so closing the window can guard unsaved Code edits.
  useEffect(() => {
    void window.placewright.app.setUnsavedChanges(codeDirty).catch(() => undefined)
    return () => {
      void window.placewright.app.setUnsavedChanges(false).catch(() => undefined)
    }
  }, [codeDirty])

  useEffect(() => {
    if (!codeDirty) {
      allowUnloadRef.current = false
      return
    }
    let retryTimer: number | null = null
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (allowUnloadRef.current) {
        return
      }
      event.preventDefault()
      event.returnValue = ''
      // Electron fires BrowserWindow's close event before beforeunload, so the
      // main-process discard dialog has already run when this guard is reached.
      // Re-issue the close on the next tick so the renderer guard cannot
      // deadlock a close the main process already approved.
      retryTimer = window.setTimeout(() => {
        allowUnloadRef.current = true
        window.close()
      }, 0)
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
      }
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [codeDirty])

  // A requested cross-view file only applies to the project that requested it.
  useEffect(() => {
    setRequestedCodeFile(null)
  }, [activeProjectId])

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  )
  const activeAgent = useMemo(
    () => agents.find((candidate) => candidate.id === activeAgentId) ?? null,
    [agents, activeAgentId]
  )

  const toggleSidebar = useCallback((): void => {
    setSidebarCollapsed((current) => {
      const next = !current
      try {
        window.localStorage.setItem('placewright:sidebar-collapsed', next ? 'true' : 'false')
      } catch {
        // Sidebar preference persistence is best-effort.
      }
      return next
    })
  }, [])

  const closePalette = useCallback((): void => {
    setPaletteOpen(false)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.repeat) {
        return
      }
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        setPaletteOpen((open) => !open)
      } else if (key === 'b') {
        event.preventDefault()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleSidebar])

  // Fetch a lightweight Git hint once per active project; failures are silent
  // because the Git view reports repository errors in detail.
  const refreshGitSummary = useCallback((projectId: string | undefined): void => {
    if (!projectId) {
      setGitSummary({ branch: null, dirtyCount: 0 })
      return
    }
    void window.placewright.git
      .status(projectId)
      .then((result) => {
        if (!result.ok || activeProjectIdRef.current !== projectId) {
          return
        }
        const status = result.value.status
        setGitSummary({
          branch: status.isRepo ? status.branch : null,
          dirtyCount: status.isRepo ? status.files.length : 0
        })
      })
      .catch(() => {
        // Git hints are optional and quietly omitted when unavailable.
      })
  }, [])

  useEffect(() => {
    setGitSummary({ branch: null, dirtyCount: 0 })
    refreshGitSummary(activeProject?.id)
  }, [activeProject?.id, refreshGitSummary])

  // Watch the active project's tracked place/*.rbxlx file for Studio saves.
  useEffect(() => {
    const id = activeProject?.id
    if (!id) {
      void window.placewright.scene.unwatch().catch(() => undefined)
      return
    }
    void window.placewright.scene.watch(id).catch(() => undefined)
    return () => {
      void window.placewright.scene.unwatch().catch(() => undefined)
    }
  }, [activeProject?.id])

  // Mirror the shared Studio cache so the sidebar status dot reacts to top bar
  // and Studio actions without any additional polling.
  useEffect(() => {
    const id = activeProject?.id
    if (!id) {
      setStudioCacheState({ projectId: '', cache: null })
      return
    }
    setStudioCacheState({ projectId: id, cache: getStudioCache(id) })
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setStudioCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
  }, [activeProject?.id])

  const refreshStudioStatus = useCallback(async (): Promise<void> => {
    const id = activeProjectIdRef.current
    if (!id) {
      return
    }
    try {
      const result = await window.placewright.studio.status(id, true)
      if (!result.ok) {
        return
      }
      const current = getStudioCache(id)
      const selectedStudioId =
        current.selectedStudioId &&
        result.value.studios.some((studio) => studio.id === current.selectedStudioId)
          ? current.selectedStudioId
          : (result.value.studios[0]?.id ?? null)
      patchStudioCache(id, { status: result.value, selectedStudioId })
    } catch {
      // Status refresh failures leave the last known snapshot in place.
    }
  }, [])

  const refreshPendingChanges = useCallback(async (): Promise<void> => {
    const id = activeProjectIdRef.current
    if (!id) {
      setPendingChangesCount(0)
      return
    }
    const requestId = pendingRequestRef.current + 1
    pendingRequestRef.current = requestId
    try {
      const result = await window.placewright.chat.listChanges(id)
      if (requestId !== pendingRequestRef.current || activeProjectIdRef.current !== id) {
        return
      }
      if (!result.ok) {
        setPendingChangesCount(0)
        return
      }
      setPendingChangesCount(
        result.value.reduce(
          (total, entry) =>
            total + entry.part.files.filter((file) => file.decision === 'pending').length,
          0
        )
      )
    } catch {
      // Pending change hints are advisory; keep the last known count on failure.
    }
  }, [])

  useEffect(() => {
    pendingRequestRef.current += 1
    setPendingChangesCount(0)
    void refreshPendingChanges()
  }, [activeProjectId, refreshPendingChanges])

  // Refresh the pending-change hint only when a changes part is created or
  // updated, keeping event subscription overhead negligible.
  useEffect(() => {
    let timer: number | null = null
    const unsubscribe = window.placewright.chat.onEvent((event) => {
      const affectsChanges =
        ((event.type === 'part_created' || event.type === 'part_updated') &&
          event.part.kind === 'changes') ||
        event.type === 'session_removed'
      const turnFinished =
        event.type === 'session_updated' && event.session.state === 'ready'
      if (turnFinished) {
        refreshGitSummary(activeProjectIdRef.current || undefined)
      }
      if (!affectsChanges) {
        return
      }
      if (timer !== null) {
        window.clearTimeout(timer)
      }
      timer = window.setTimeout(() => {
        timer = null
        void refreshPendingChanges()
      }, 150)
    })
    return () => {
      if (timer !== null) {
        window.clearTimeout(timer)
      }
      unsubscribe()
    }
  }, [refreshPendingChanges, refreshGitSummary])

  const loadProjects = useCallback(async (): Promise<Project[]> => {
    const result = await window.placewright.projects.list()
    if (!result.ok) {
      throw new Error(result.error)
    }
    setProjects(result.value)
    return result.value
  }, [])

  const refreshMcpServers = useCallback(async (refresh = false): Promise<void> => {
    const result = await window.placewright.mcp.list(refresh)
    if (!result.ok) {
      throw new Error(result.error)
    }
    setMcpServers(result.value)
  }, [])

  async function handleAddProject(): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction('add')
    try {
      const picked = unwrap(await window.placewright.projects.pickFolder())
      if (!picked) {
        return
      }
      const registered = unwrap(await window.placewright.projects.register(picked))
      const opened = unwrap(await window.placewright.projects.open(registered.id))
      setActiveProjectId(opened.id)
      setSettings((current) =>
        current ? { ...current, activeProjectId: opened.id } : current
      )
      void refreshEnvironment(opened.id)
      setProbeResult(null)
      setProbeError(null)
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleOpenProject(project: Project): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction(`open:${project.id}`)
    try {
      const opened = unwrap(await window.placewright.projects.open(project.id))
      setActiveProjectId(opened.id)
      setSettings((current) =>
        current ? { ...current, activeProjectId: opened.id } : current
      )
      void refreshEnvironment(opened.id)
      setProbeResult(null)
      setProbeError(null)
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRemoveProject(project: Project): Promise<void> {
    if (busyAction) {
      return
    }
    const confirmed = await confirm({
      title: `Remove "${project.name}" from Placewright?`,
      message:
        'Files on disk will not be deleted, but local chat history and pending review snapshots for this project will be permanently removed.',
      confirmLabel: 'Remove project',
      cancelLabel: 'Cancel',
      tone: 'danger'
    })
    if (!confirmed) {
      return
    }

    setError(null)
    setBusyAction(`remove:${project.id}`)
    try {
      unwrap(await window.placewright.projects.remove(project.id))
      const remaining = await loadProjects()
      if (activeProjectId === project.id) {
        setActiveProjectId('')
        setSettings((current) => (current ? { ...current, activeProjectId: '' } : current))
        setProbeResult(null)
        setProbeError(null)
      }
      if (!remaining.some((item) => item.id === activeProjectId) && activeProjectId !== project.id) {
        setActiveProjectId('')
      }
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRevealProject(project: Project): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction(`reveal:${project.id}`)
    try {
      unwrap(await window.placewright.projects.reveal(project.id))
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRelocateProject(project: Project): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction(`relocate:${project.id}`)
    try {
      const picked = unwrap(await window.placewright.projects.pickFolder())
      if (!picked) {
        return
      }
      const relocated = unwrap(await window.placewright.projects.relocate(project.id, picked))
      setProjects((current) =>
        current.map((item) => (item.id === relocated.id ? relocated : item))
      )
      if (activeProjectId === relocated.id) {
        setProbeResult(null)
        setProbeError(null)
      }
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleScaffoldCreated(project: Project): Promise<void> {
    setActiveProjectId(project.id)
    setSettings((current) =>
      current ? { ...current, activeProjectId: project.id } : current
    )
    void refreshEnvironment(project.id)
    setProbeResult(null)
    setProbeError(null)
    try {
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleClonedProject(project: Project): Promise<void> {
    setProjects((current) => {
      const exists = current.some((item) => item.id === project.id)
      return exists
        ? current.map((item) => (item.id === project.id ? project : item))
        : [...current, project]
    })
    setActiveProjectId(project.id)
    setSettings((current) =>
      current ? { ...current, activeProjectId: project.id } : current
    )
    void refreshEnvironment(project.id)
    setProbeResult(null)
    setProbeError(null)
    setRequestedCodeFile(null)
    setError(null)
    setView('projects')
    try {
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  useEffect(() => {
    const density = settings?.uiDensity ?? 'comfortable'
    document.documentElement.dataset.density = density
    const fontSize = settings?.editorFontSize ?? 13
    document.documentElement.style.setProperty('--code-font-size', `${fontSize}px`)
  }, [settings?.uiDensity, settings?.editorFontSize])

  async function handleUpdatePreferences(patch: AppPreferencesUpdate): Promise<void> {
    if (busyAction) {
      return
    }
    const previous = settings
    setError(null)
    setBusyAction('app-preferences')
    setSettings((current) => (current ? { ...current, ...patch } : current))
    try {
      const saved = unwrap(await window.placewright.settings.setAppPreferences(patch))
      setSettings(saved)
    } catch (caught) {
      if (previous) setSettings(previous)
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleSetDefaultAgentModel(
    agentId: AgentId,
    modelId: string | null
  ): Promise<void> {
    setError(null)
    try {
      const saved = unwrap(
        await window.placewright.settings.setDefaultAgentModel(agentId, modelId)
      )
      setSettings(saved)
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleSetDefaultAgentEffort(
    agentId: AgentId,
    effort: string | null
  ): Promise<void> {
    setError(null)
    try {
      const saved = unwrap(
        await window.placewright.settings.setDefaultAgentEffort(agentId, effort)
      )
      setSettings(saved)
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleSetDefaultAgentPermission(
    agentId: AgentId,
    mode: ChatPermissionMode | null
  ): Promise<void> {
    setError(null)
    try {
      const saved = unwrap(
        await window.placewright.settings.setDefaultAgentPermission(agentId, mode)
      )
      setSettings(saved)
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleSetFeatureAgent(
    feature: AgentFeature,
    config: FeatureAgentConfig
  ): Promise<void> {
    setError(null)
    setSettings((current) =>
      current
        ? {
            ...current,
            featureAgents: {
              ...current.featureAgents,
              [feature]: config
            }
          }
        : current
    )
    try {
      const saved = unwrap(
        await window.placewright.settings.setFeatureAgent(feature, config)
      )
      setSettings(saved)
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleSetDesktopNotifications(enabled: boolean): Promise<void> {
    if (busyAction) {
      return
    }
    const previous = settings?.desktopNotifications
    setError(null)
    setBusyAction('desktop-notifications')
    setSettings((current) =>
      current ? { ...current, desktopNotifications: enabled } : current
    )
    try {
      const saved = unwrap(
        await window.placewright.settings.setDesktopNotifications(enabled)
      )
      setSettings(saved)
    } catch (caught) {
      setSettings((current) =>
        current && previous !== undefined
          ? { ...current, desktopNotifications: previous }
          : current
      )
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleSetAutoCheckUpdates(enabled: boolean): Promise<void> {
    if (busyAction) {
      return
    }
    const previous = settings?.autoCheckUpdates
    setError(null)
    setBusyAction('auto-check-updates')
    setSettings((current) =>
      current ? { ...current, autoCheckUpdates: enabled } : current
    )
    try {
      const saved = unwrap(
        await window.placewright.settings.setAutoCheckUpdates(enabled)
      )
      setSettings(saved)
    } catch (caught) {
      setSettings((current) =>
        current && previous !== undefined
          ? { ...current, autoCheckUpdates: previous }
          : current
      )
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCheckForUpdates(): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction('update-check')
    try {
      const status = unwrap(await window.placewright.updater.check())
      setUpdateStatus(status)
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDownloadUpdate(): Promise<void> {
    if (busyAction) {
      return
    }
    if (codeDirty) {
      const confirmed = await confirm({
        title: 'Discard unsaved changes and update?',
        message: 'You have unsaved changes in the code editor.',
        detail:
          'Placewright will download the update, install it automatically, and restart, discarding those edits.',
        confirmLabel: 'Discard & update',
        cancelLabel: 'Cancel',
        tone: 'danger'
      })
      if (!confirmed) {
        return
      }
      setCodeDirty(false)
    }
    autoInstallAfterDownloadRef.current = true
    setError(null)
    setBusyAction('update-download')
    try {
      const status = unwrap(await window.placewright.updater.download())
      setUpdateStatus(status)
      if (status.phase === 'downloaded' && autoInstallAfterDownloadRef.current) {
        autoInstallAfterDownloadRef.current = false
        setBusyAction('update-install')
        unwrap(await window.placewright.updater.install())
      } else if (status.phase === 'error') {
        autoInstallAfterDownloadRef.current = false
      }
    } catch (caught) {
      autoInstallAfterDownloadRef.current = false
      setError(toMessage(caught))
      setBusyAction(null)
    } finally {
      setBusyAction((current) => (current === 'update-install' ? current : null))
    }
  }

  async function handleInstallUpdate(): Promise<void> {
    if (busyAction) {
      return
    }
    if (codeDirty) {
      const confirmed = await confirm({
        title: 'Discard unsaved changes and restart?',
        message: 'You have unsaved changes in the code editor.',
        detail: 'Restarting Placewright to install the update will discard those edits.',
        confirmLabel: 'Discard & restart',
        cancelLabel: 'Cancel',
        tone: 'danger'
      })
      if (!confirmed) {
        return
      }
      setCodeDirty(false)
    }
    setError(null)
    setBusyAction('update-install')
    try {
      unwrap(await window.placewright.updater.install())
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  function handleOverrideInputChange(nextValue: string): void {
    setOverrideInput(nextValue)
    const saved = settings?.agentOverridePaths[activeAgentId] ?? ''
    if (nextValue === saved) {
      delete overrideDraftsRef.current[activeAgentId]
    } else {
      overrideDraftsRef.current[activeAgentId] = nextValue
    }
  }

  async function handleSaveOverride(nextPath: string): Promise<void> {
    if (busyAction) {
      return
    }
    const targetAgentId = activeAgentId
    setError(null)
    setBusyAction('save-override')
    try {
      const saved = unwrap(
        await window.placewright.settings.setAgentOverride(targetAgentId, nextPath)
      )
      setSettings(saved)
      delete overrideDraftsRef.current[targetAgentId]
      setOverrideInput(saved.agentOverridePaths[targetAgentId] ?? '')
      refreshActiveEnvironment()
      const detected = await window.placewright.agent.list()
      if (detected.ok) {
        setAgents(detected.value)
      } else {
        setError(detected.error)
      }
      setProbeResult(null)
      setProbeError(null)
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRefreshAgent(): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction('agent-refresh')
    try {
      const detected = unwrap(await window.placewright.agent.list())
      setAgents(detected)
      refreshActiveEnvironment()
      setProbeResult(null)
      setProbeError(null)
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleSelectAgent(agentId: AgentId): Promise<void> {
    if (busyAction || agentId === activeAgentId) {
      return
    }
    const currentSaved = settings?.agentOverridePaths[activeAgentId] ?? ''
    if (overrideInput !== currentSaved) {
      overrideDraftsRef.current[activeAgentId] = overrideInput
    }
    setError(null)
    setBusyAction('agent-select')
    try {
      const saved = unwrap(await window.placewright.settings.setActiveAgent(agentId))
      setSettings(saved)
      setActiveAgentId(saved.activeAgentId)
      const draft = overrideDraftsRef.current[saved.activeAgentId]
      setOverrideInput(draft ?? saved.agentOverridePaths[saved.activeAgentId] ?? '')
      refreshActiveEnvironment()
      setProbeResult(null)
      setProbeError(null)
    } catch (caught) {
      setError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  async function handleProbe(): Promise<void> {
    if (busyAction) {
      return
    }
    setProbeResult(null)
    setProbeError(null)
    setBusyAction('probe')
    try {
      const result = await window.placewright.agent.probe(activeAgentId, activeProject?.id)
      if (result.ok) {
        setProbeResult(result.value)
      } else {
        setProbeError(result.error)
      }
    } catch (caught) {
      setProbeError(toMessage(caught))
    } finally {
      setBusyAction(null)
    }
  }

  const handleNavigate = useCallback(
    async (nextView: View): Promise<void> => {
      if (nextView === view) {
        return
      }
      if (view === 'code' && codeDirty && nextView !== 'code') {
        const confirmed = await confirm({
          title: 'Discard unsaved changes?',
          message: 'You have unsaved changes in the code editor.',
          detail: 'Leaving Code now will discard those edits.',
          confirmLabel: 'Discard and leave',
          cancelLabel: 'Stay in Code',
          tone: 'danger'
        })
        if (!confirmed) {
          return
        }
        setCodeDirty(false)
      }
      setView(nextView)
    },
    [codeDirty, confirm, view]
  )

  const handleOpenCodeFile = useCallback(
    (relativePath: string) => {
      setRequestedCodeFile(relativePath)
      void handleNavigate('code')
    },
    [handleNavigate]
  )

  const handleProjectsChanged = useCallback(() => {
    void loadProjects().catch((caught) => {
      setError(toMessage(caught))
    })
  }, [loadProjects])

  const handleCodeRequestHandled = useCallback(() => {
    setRequestedCodeFile(null)
  }, [])

  const handleOpenSetupWizard = useCallback(() => {
    setEnvironmentOpen(false)
    setSetupReopened(true)
    setSetupPipelineOpen(true)
  }, [])

  const handleSetupComplete = useCallback(
    async ({ project, openChat }: { project: Project | null; openChat: boolean }) => {
      setSetupPipelineOpen(false)
      setSetupReopened(false)
      try {
        await loadProjects()
        const detected = await window.placewright.agent.list()
        if (detected.ok) {
          setAgents(detected.value)
        }
        await refreshMcpServers(true).catch(() => undefined)
      } catch (caught) {
        setError(toMessage(caught))
      }
      if (project) {
        setActiveProjectId(project.id)
        setSettings((current) =>
          current ? { ...current, activeProjectId: project.id } : current
        )
        void refreshEnvironment(project.id)
        if (openChat) {
          setAutoStartChatProjectId(project.id)
          setView('chat')
          return
        }
      }
      setView('projects')
    },
    [loadProjects, refreshMcpServers]
  )

  const refreshActiveEnvironment = useCallback((): void => {
    const id = activeProjectIdRef.current
    if (id) {
      void refreshEnvironment(id)
    }
  }, [])

  const handleSetupOverrideSave = useCallback(
    async (agentId: AgentId, launcherPath: string) => {
      const saved = unwrap(
        await window.placewright.settings.setAgentOverride(agentId, launcherPath)
      )
      setSettings(saved)
      delete overrideDraftsRef.current[agentId]
      if (agentId === activeAgentId) {
        setOverrideInput(saved.agentOverridePaths[agentId] ?? '')
      }
      const detected = await window.placewright.agent.list()
      if (detected.ok) {
        setAgents(detected.value)
      }
      refreshActiveEnvironment()
    },
    [activeAgentId, refreshActiveEnvironment]
  )

  const handleAutoStartConsumed = useCallback(() => {
    setAutoStartChatProjectId(null)
  }, [])

  const handleSendAssetToChat = useCallback((draftText: string) => {
    setRequestedChatDraft(draftText)
    setView('chat')
  }, [])

  const handleRequestedChatDraftConsumed = useCallback(() => {
    setRequestedChatDraft(null)
  }, [])

  const studioCache =
    activeProject && studioCacheState.projectId === activeProject.id
      ? studioCacheState.cache
      : null
  const studioStatus = studioCache?.status ?? null
  const rojoLiveForActiveProject = Boolean(
    activeProject &&
      studioStatus &&
      (studioStatus.rojo.state === 'running' || studioStatus.rojo.state === 'starting') &&
      studioStatus.rojo.projectId === activeProject.id
  )
  const studioLive = Boolean(
    (studioStatus &&
      studioStatus.mcp.state === 'connected' &&
      studioStatus.mcp.supported &&
      studioStatus.studios.length > 0) ||
      rojoLiveForActiveProject
  )

  const updateAvailableHint =
    updateStatus?.phase === 'available' || updateStatus?.phase === 'downloaded'
  const showUpdateBanner = Boolean(
    updateStatus &&
      (updateStatus.phase === 'available' ||
        updateStatus.phase === 'downloading' ||
        updateStatus.phase === 'downloaded') &&
      (updateStatus.phase === 'downloading' ||
        updateStatus.phase === 'downloaded' ||
        dismissedUpdateVersion !== updateStatus.availableVersion)
  )

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'app-shell--sidebar-collapsed' : ''}`}>
      <Sidebar
        view={view}
        projectCount={projects.length}
        agent={activeAgent}
        version={appInfo?.version ?? ''}
        onNavigate={(nextView) => void handleNavigate(nextView)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebar}
        pendingChangesCount={pendingChangesCount}
        gitDirtyCount={gitSummary.dirtyCount}
        studioLive={studioLive}
        updateAvailable={updateAvailableHint}
      />

      <div className="workspace-column">
        <TopControlBar
          activeProject={activeProject}
          gitBranch={gitSummary.branch}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
          onNavigate={(nextView) => void handleNavigate(nextView)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenEnvironment={() => setEnvironmentOpen(true)}
        />

        <main
          className={`content ${
            view === 'chat'
              ? 'content--chat'
              : view === 'code'
                ? 'content--code'
                : view === 'git'
                  ? 'content--git'
                  : view === 'assets'
                    ? 'content--assets'
                    : ''
          }`}
        >
        {error ? (
          <div className="global-error" role="alert">
            <Icon name="alert" size={17} />
            <span>{error}</span>
            <button
              type="button"
              className="global-error__close"
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        ) : null}

        {showUpdateBanner && updateStatus ? (
          <div
            className={`update-banner update-banner--${updateStatus.phase}`}
            role="status"
            data-testid="update-banner"
          >
            <Icon
              name={updateStatus.phase === 'downloaded' ? 'check' : 'arrowDown'}
              size={16}
            />
            <div className="update-banner__body">
              {updateStatus.phase === 'available' ? (
                <span>
                  Placewright{' '}
                  <strong>
                    {updateStatus.availableVersion
                      ? `v${updateStatus.availableVersion}`
                      : 'update'}
                  </strong>{' '}
                  is available.
                </span>
              ) : updateStatus.phase === 'downloading' ? (
                <>
                  <span>
                    Downloading update
                    {updateStatus.availableVersion
                      ? ` v${updateStatus.availableVersion}`
                      : ''}
                    … {updateStatus.downloadPercent ?? 0}%
                  </span>
                  <span className="update-banner__progress" aria-hidden="true">
                    <span
                      className="update-banner__progress-fill"
                      style={{ width: `${updateStatus.downloadPercent ?? 0}%` }}
                    />
                  </span>
                </>
              ) : busyAction === 'update-install' ? (
                <span>Installing update and restarting…</span>
              ) : (
                <span>
                  Placewright{' '}
                  <strong>
                    {updateStatus.availableVersion
                      ? `v${updateStatus.availableVersion}`
                      : 'update'}
                  </strong>{' '}
                  is ready to install.
                </span>
              )}
            </div>
            <div className="update-banner__actions">
              {updateStatus.phase === 'available' ? (
                <>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleDownloadUpdate()}
                  >
                    {busyAction === 'update-download' ? 'Updating…' : 'Update now'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      setDismissedUpdateVersion(updateStatus.availableVersion ?? '__dismissed__')
                    }
                  >
                    Dismiss
                  </button>
                </>
              ) : updateStatus.phase === 'downloaded' && busyAction !== 'update-install' ? (
                <>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleInstallUpdate()}
                  >
                    Restart &amp; install
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setView('settings')}
                  >
                    Later
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="loading-state" role="status">
            <span className="spinner" aria-hidden="true" />
            <p>Opening your workspace…</p>
          </div>
        ) : view === 'projects' ? (
          <ErrorBoundary scope="projects">
            <ProjectsView
              projects={projects}
              activeProjectId={activeProjectId}
              busyAction={busyAction}
              onAdd={() => void handleAddProject()}
              onNewProject={() => setScaffoldOpen(true)}
              onOpen={(project) => void handleOpenProject(project)}
              onRemove={(project) => void handleRemoveProject(project)}
              onReveal={(project) => void handleRevealProject(project)}
              onRelocateProject={(project) => void handleRelocateProject(project)}
              onClonedProject={(project) => void handleClonedProject(project)}
              onOpenChat={() => void handleNavigate('chat')}
              onOpenEnvironment={() => setEnvironmentOpen(true)}
            />
          </ErrorBoundary>
        ) : view === 'code' ? (
          <ErrorBoundary scope="code">
            <Suspense fallback={<div className="view-loading">Loading Code workspace…</div>}>
              <CodeView
                project={activeProject}
                onGoProjects={() => void handleNavigate('projects')}
                onGoChat={() => void handleNavigate('chat')}
                onDirtyChange={setCodeDirty}
                initialFilePath={requestedCodeFile}
                onInitialFilePathHandled={handleCodeRequestHandled}
                editorFontSize={settings?.editorFontSize ?? 13}
              />
            </Suspense>
          </ErrorBoundary>
        ) : view === 'git' ? (
          <ErrorBoundary scope="git">
            <GitView
              project={activeProject}
              agents={agents}
              activeAgentId={activeAgentId}
              featureAgentConfig={settings?.featureAgents?.git}
              onSetFeatureAgent={(cfg) => void handleSetFeatureAgent('git', cfg)}
              onGoProjects={() => void handleNavigate('projects')}
              onProjectsChanged={handleProjectsChanged}
              onOpenCodeFile={handleOpenCodeFile}
            />
          </ErrorBoundary>
        ) : view === 'chat' ? (
          <ErrorBoundary scope="chat">
            <ChatView
              activeProject={activeProject}
              agent={activeAgent}
              agents={agents}
              activeAgentId={activeAgentId}
              featureAgentConfig={settings?.featureAgents?.chat}
              defaultModelByAgent={settings?.defaultModelByAgent}
              defaultEffortByAgent={settings?.defaultEffortByAgent}
              onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
              onSetFeatureAgent={(cfg) => void handleSetFeatureAgent('chat', cfg)}
              mcpServers={mcpServers}
              onGoProjects={() => void handleNavigate('projects')}
              onGoSettings={() => void handleNavigate('settings')}
              onOpenCodeFile={handleOpenCodeFile}
              autoStartProjectId={autoStartChatProjectId}
              onAutoStartConsumed={handleAutoStartConsumed}
              initialDraftText={requestedChatDraft}
              onInitialDraftConsumed={handleRequestedChatDraftConsumed}
            />
          </ErrorBoundary>
        ) : view === 'assets' ? (
          <ErrorBoundary scope="assets">
            <Suspense fallback={<div className="view-loading">Loading 3D Asset Forge…</div>}>
              <AssetsView
                project={activeProject}
                activeAgent={activeAgent}
                agents={agents}
                activeAgentId={activeAgentId}
                featureAgentConfig={settings?.featureAgents?.assets}
                defaultModelByAgent={settings?.defaultModelByAgent}
                defaultEffortByAgent={settings?.defaultEffortByAgent}
                onSetFeatureAgent={(cfg) => void handleSetFeatureAgent('assets', cfg)}
                onGoProjects={() => void handleNavigate('projects')}
                onGoSettings={() => void handleNavigate('settings')}
                onSendToChat={handleSendAssetToChat}
              />
            </Suspense>
          </ErrorBoundary>
        ) : view === 'studio' ? (
          <ErrorBoundary scope="studio">
            <StudioView
              project={activeProject}
              onGoProjects={() => void handleNavigate('projects')}
            />
          </ErrorBoundary>
        ) : view === 'app-settings' ? (
          <ErrorBoundary scope="settings">
            <AppSettingsView
              settings={settings}
              agents={agents}
              activeProjectId={activeProjectId || null}
              appInfo={appInfo}
              busyAction={busyAction}
              updateStatus={updateStatus}
              onUpdatePreferences={(patch) => void handleUpdatePreferences(patch)}
              onSelectDefaultAgent={(agentId) => void handleSelectAgent(agentId)}
              onSetDefaultAgentModel={(agentId, modelId) =>
                void handleSetDefaultAgentModel(agentId, modelId)
              }
              onSetDefaultAgentEffort={(agentId, effort) =>
                void handleSetDefaultAgentEffort(agentId, effort)
              }
              onSetDefaultAgentPermission={(agentId, mode) =>
                void handleSetDefaultAgentPermission(agentId, mode)
              }
              onSetFeatureAgent={(feature, cfg) =>
                void handleSetFeatureAgent(feature, cfg)
              }
              onSetDesktopNotifications={(enabled) =>
                void handleSetDesktopNotifications(enabled)
              }
              onSetAutoCheckUpdates={(enabled) =>
                void handleSetAutoCheckUpdates(enabled)
              }
              onCheckForUpdates={() => void handleCheckForUpdates()}
              onDownloadUpdate={() => void handleDownloadUpdate()}
              onInstallUpdate={() => void handleInstallUpdate()}
              onOpenAgentSettings={() => void handleNavigate('settings')}
              onOpenSetupWizard={handleOpenSetupWizard}
            />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary scope="settings">
            <SettingsView
              settings={settings}
              agents={agents}
              activeAgentId={activeAgentId}
              activeAgent={activeAgent}
              appInfo={appInfo}
              activeProject={activeProject}
              overrideInput={overrideInput}
              probeResult={probeResult}
              probeError={probeError}
              busyAction={busyAction}
              onOverrideInputChange={handleOverrideInputChange}
              onSaveOverride={(nextPath) => void handleSaveOverride(nextPath)}
              onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
              onRefreshAgent={() => void handleRefreshAgent()}
              onProbe={() => void handleProbe()}
              onSetDesktopNotifications={(enabled) =>
                void handleSetDesktopNotifications(enabled)
              }
              updateStatus={updateStatus}
              onSetAutoCheckUpdates={(enabled) =>
                void handleSetAutoCheckUpdates(enabled)
              }
              onCheckForUpdates={() => void handleCheckForUpdates()}
              onDownloadUpdate={() => void handleDownloadUpdate()}
              onInstallUpdate={() => void handleInstallUpdate()}
              mcpServers={mcpServers}
              onRefreshMcp={refreshMcpServers}
              onOpenSetupWizard={handleOpenSetupWizard}
              onOpenAppSettings={() => void handleNavigate('app-settings')}
              onAgentsChanged={async () => {
                const [settingsRes, agentsRes] = await Promise.all([
                  window.placewright.settings.get(),
                  window.placewright.agent.list()
                ])
                if (settingsRes.ok) {
                  setSettings(settingsRes.value)
                  setActiveAgentId(settingsRes.value.activeAgentId)
                }
                if (agentsRes.ok) {
                  setAgents(agentsRes.value)
                }
              }}
            />
          </ErrorBoundary>
        )}
        </main>
      </div>

      {paletteOpen ? (
        <CommandPalette
          activeProject={activeProject}
          projects={projects}
          onClose={closePalette}
          onNavigate={(nextView) => void handleNavigate(nextView)}
          onNewProject={() => setScaffoldOpen(true)}
          onAddProject={() => void handleAddProject()}
          onToggleSidebar={toggleSidebar}
          onRefreshStudio={() => void refreshStudioStatus()}
          onSelectProject={(project) => void handleOpenProject(project)}
        />
      ) : null}

      {scaffoldOpen ? (
        <ScaffoldWizard
          onClose={() => setScaffoldOpen(false)}
          onCreated={(project) => void handleScaffoldCreated(project)}
        />
      ) : null}

      {environmentOpen ? (
        <EnvironmentDialog
          project={activeProject}
          onClose={() => setEnvironmentOpen(false)}
          onOpenSetupWizard={handleOpenSetupWizard}
        />
      ) : null}

      {setupPipelineOpen ? (
        <SetupPipeline
          reopened={setupReopened}
          activeProject={activeProject}
          agents={agents}
          activeAgentId={activeAgentId}
          onSelectAgent={(agentId) => handleSelectAgent(agentId)}
          onSaveAgentOverride={handleSetupOverrideSave}
          onComplete={(result) => void handleSetupComplete(result)}
          onDismiss={() => {
            setSetupPipelineOpen(false)
            setSetupReopened(false)
          }}
        />
      ) : null}

      {confirmDialog}
    </div>
  )
}
