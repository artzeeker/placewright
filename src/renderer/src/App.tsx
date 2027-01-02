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
  Settings,
  StartupView
} from '@shared/contracts'
import { AGENT_IDS } from '@shared/contracts'
import { CommandPalette } from './components/CommandPalette'
import { EnvironmentDialog } from './components/EnvironmentDialog'
import { Icon } from './components/Icon'
import { useConfirmDialog } from './components/ConfirmDialog'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ProjectsView } from './components/ProjectsView'
import { MarketExplorerModal } from './components/MarketExplorerModal'
import { McpDialog } from './components/McpDialog'
import { PhoneCompanionModal } from './components/PhoneCompanionModal'
import { PromoStudioModal } from './components/PromoStudioModal'
import { ScaffoldWizard } from './components/ScaffoldWizard'
import { SettingsView } from './components/SettingsView'
import { SetupPipeline } from './components/SetupPipeline'
import { StatusBar } from './components/StatusBar'
import { StudioDialog } from './components/StudioDialog'
import { ThumbnailTesterModal } from './components/ThumbnailTesterModal'
import { ToastHost } from './components/ToastHost'
import { TopTabBar, type AppView, type SettingsTab } from './components/TopTabBar'
import { useStudioChromeState } from './hooks/useStudioChromeState'
import { getStudioCache, patchStudioCache } from './lib/studioCache'
import { refreshEnvironment } from './lib/environment'
import { applyDocumentTheme } from './lib/theme'
import { pushToast } from './lib/toast'

// WorkspaceView pulls in Monaco (~7 MB), so load it lazily.
const WorkspaceView = lazy(() =>
  import('./components/WorkspaceView').then((mod) => ({ default: mod.WorkspaceView }))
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

function mapStartupView(startupView: StartupView | undefined): AppView {
  switch (startupView) {
    case 'workspace':
    case 'chat':
    case 'code':
    case 'studio':
      return 'workspace'
    case 'assets':
      return 'assets'
    case 'projects':
    default:
      return 'starter'
  }
}

export default function App() {
  const [view, setView] = useState<AppView>('starter')
  const [returnView, setReturnView] = useState<Exclude<AppView, 'settings'>>('starter')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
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
  const setError = useCallback((next: string | null | ((current: string | null) => string | null)) => {
    const message = typeof next === 'function' ? next(null) : next
    if (message) {
      pushToast({ message, tone: 'danger' })
    }
  }, [])
  const [loading, setLoading] = useState(true)
  const [scaffoldOpen, setScaffoldOpen] = useState(false)
  const [environmentOpen, setEnvironmentOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [thumbTesterOpen, setThumbTesterOpen] = useState(false)
  const [promoStudioOpen, setPromoStudioOpen] = useState(false)
  const [marketOpen, setMarketOpen] = useState(false)
  const [companionOpen, setCompanionOpen] = useState(false)
  const [setupPipelineOpen, setSetupPipelineOpen] = useState(false)
  const [setupReopened, setSetupReopened] = useState(false)
  const [autoStartChatProjectId, setAutoStartChatProjectId] = useState<string | null>(null)
  const [requestedChatDraft, setRequestedChatDraft] = useState<string | null>(null)
  const [codeDirty, setCodeDirty] = useState(false)
  const [requestedCodeFile, setRequestedCodeFile] = useState<string | null>(null)
  const [probeResult, setProbeResult] = useState<AcpProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [toggleLeftSignal, setToggleLeftSignal] = useState(0)
  const [toggleRightSignal, setToggleRightSignal] = useState(0)
  const [openChatSignal, setOpenChatSignal] = useState(0)
  const [openEditorSignal, setOpenEditorSignal] = useState(0)
  const [openDiffSignal, setOpenDiffSignal] = useState(0)
  const [openGitSignal, setOpenGitSignal] = useState(0)
  const [gitSummary, setGitSummary] = useState<{
    branch: string | null
    dirtyCount: number
  }>({ branch: null, dirtyCount: 0 })
  const [pendingChangesCount, setPendingChangesCount] = useState(0)

  const overrideDraftsRef = useRef<Partial<Record<AgentId, string>>>({})
  const allowUnloadRef = useRef(false)
  const autoInstallAfterDownloadRef = useRef(false)
  const scaffoldCreatedRef = useRef(false)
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
          window.roblue.projects.list(),
          window.roblue.settings.get(),
          window.roblue.agent.list(),
          window.roblue.app.info(),
          window.roblue.setup.getState()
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
            const initialView = mapStartupView(settingsResult.value.startupView)
            if (initialView !== 'starter') {
              setView(initialView)
              setReturnView(initialView as Exclude<AppView, 'settings'>)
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
  }, [setError])

  useEffect(() => {
    let cancelled = false
    void window.roblue.updater
      .getStatus()
      .then((result) => {
        if (!cancelled && result.ok) {
          setUpdateStatus(result.value)
        }
      })
      .catch(() => undefined)
    void window.roblue.mcp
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
    return window.roblue.updater.onStatusChanged((next) => {
      setUpdateStatus(next)
      if (next.phase === 'downloaded') {
        setDismissedUpdateVersion(null)
        if (autoInstallAfterDownloadRef.current) {
          autoInstallAfterDownloadRef.current = false
          setBusyAction('update-install')
          void window.roblue.updater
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
  }, [setError])

  useEffect(() => {
    void window.roblue.app.setUnsavedChanges(codeDirty).catch(() => undefined)
    return () => {
      void window.roblue.app.setUnsavedChanges(false).catch(() => undefined)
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

  const confirmLeaveDirtyCode = useCallback(async (): Promise<boolean> => {
    if (view !== 'workspace' || !codeDirty) {
      return true
    }
    const confirmed = await confirm({
      title: 'Discard unsaved changes?',
      message: 'You have unsaved changes in the code editor.',
      detail: 'Leaving the Workspace now will discard those edits.',
      confirmLabel: 'Discard and leave',
      cancelLabel: 'Stay in Workspace',
      tone: 'danger'
    })
    if (confirmed) {
      setCodeDirty(false)
    }
    return confirmed
  }, [codeDirty, confirm, view])

  const handleNavigate = useCallback(
    async (nextView: AppView): Promise<void> => {
      if (nextView === view) {
        return
      }
      if (nextView === 'workspace' || nextView === 'assets') {
        if (!activeProjectIdRef.current) {
          setView('starter')
          return
        }
      }
      if (view === 'workspace' && nextView !== 'workspace') {
        const ok = await confirmLeaveDirtyCode()
        if (!ok) return
      }
      if (nextView === 'starter') {
        setStudioOpen(false)
        setThumbTesterOpen(false)
        setPromoStudioOpen(false)
      }
      if (nextView !== 'settings') {
        setReturnView(nextView)
      }
      setView(nextView)
    },
    [confirmLeaveDirtyCode, view]
  )

  const handleOpenSettings = useCallback(
    async (tab?: SettingsTab): Promise<void> => {
      if (view === 'workspace') {
        const ok = await confirmLeaveDirtyCode()
        if (!ok) return
      }
      if (view !== 'settings') {
        setReturnView(view)
      }
      if (tab) {
        setSettingsTab(tab)
      }
      setView('settings')
    },
    [confirmLeaveDirtyCode, view]
  )

  const handleOpenMcpSettings = useCallback(() => {
    setMcpOpen(false)
    void handleOpenSettings('integrations')
  }, [handleOpenSettings])

  const handleBackFromSettings = useCallback((): void => {
    if (returnView !== 'starter' && !activeProjectIdRef.current) {
      setView('starter')
      return
    }
    setView(returnView)
  }, [returnView])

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
        setToggleRightSignal((n) => n + 1)
      } else if (key === ',') {
        event.preventDefault()
        if (view === 'settings') {
          handleBackFromSettings()
        } else {
          void handleOpenSettings()
        }
      } else if (activeProjectIdRef.current && (key === '1' || key === '2')) {
        event.preventDefault()
        const target: AppView = key === '1' ? 'workspace' : 'assets'
        void handleNavigate(target)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleBackFromSettings, handleNavigate, handleOpenSettings, view])

  const refreshGitSummary = useCallback((projectId: string | undefined): void => {
    if (!projectId) {
      setGitSummary({ branch: null, dirtyCount: 0 })
      return
    }
    void window.roblue.git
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
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    setGitSummary({ branch: null, dirtyCount: 0 })
    refreshGitSummary(activeProject?.id)
  }, [activeProject?.id, refreshGitSummary])

  useEffect(() => {
    const id = activeProject?.id
    if (!id) {
      void window.roblue.scene.unwatch().catch(() => undefined)
      return
    }
    void window.roblue.scene.watch(id).catch(() => undefined)
    return () => {
      void window.roblue.scene.unwatch().catch(() => undefined)
    }
  }, [activeProject?.id])

  const refreshStudioStatus = useCallback(async (): Promise<void> => {
    const id = activeProjectIdRef.current
    if (!id) {
      return
    }
    try {
      const result = await window.roblue.studio.status(id, true)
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
      // Leave last snapshot intact.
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
      const result = await window.roblue.chat.listChanges(id)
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
      // Advisory badge; keep previous value.
    }
  }, [])

  useEffect(() => {
    pendingRequestRef.current += 1
    setPendingChangesCount(0)
    void refreshPendingChanges()
  }, [activeProjectId, refreshPendingChanges])

  useEffect(() => {
    let timer: number | null = null
    const unsubscribe = window.roblue.chat.onEvent((event) => {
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
    const result = await window.roblue.projects.list()
    if (!result.ok) {
      throw new Error(result.error)
    }
    setProjects(result.value)
    return result.value
  }, [])

  const refreshMcpServers = useCallback(async (refresh = false): Promise<void> => {
    const result = await window.roblue.mcp.list(refresh)
    if (!result.ok) {
      throw new Error(result.error)
    }
    setMcpServers(result.value)
  }, [])

  async function handleAddProject(): Promise<void> {
    if (busyAction) {
      return
    }
    if (view === 'workspace') {
      const ok = await confirmLeaveDirtyCode()
      if (!ok) return
    }
    setError(null)
    setBusyAction('add')
    try {
      const picked = unwrap(await window.roblue.projects.pickFolder())
      if (!picked) {
        return
      }
      const registered = unwrap(await window.roblue.projects.register(picked))
      const opened = unwrap(await window.roblue.projects.open(registered.id))
      setActiveProjectId(opened.id)
      setSettings((current) =>
        current ? { ...current, activeProjectId: opened.id } : current
      )
      void refreshEnvironment(opened.id)
      setProbeResult(null)
      setProbeError(null)
      await loadProjects()
      setReturnView('workspace')
      setView('workspace')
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
    if (view === 'workspace' && project.id !== activeProjectId) {
      const ok = await confirmLeaveDirtyCode()
      if (!ok) return
    }
    setError(null)
    setBusyAction(`open:${project.id}`)
    try {
      const opened = unwrap(await window.roblue.projects.open(project.id))
      setActiveProjectId(opened.id)
      setSettings((current) =>
        current ? { ...current, activeProjectId: opened.id } : current
      )
      void refreshEnvironment(opened.id)
      setProbeResult(null)
      setProbeError(null)
      await loadProjects()
      setReturnView('workspace')
      setView('workspace')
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
      title: `Remove "${project.name}" from Roblue?`,
      message:
        'Files on disk stay intact. Local chat history and review snapshots for this project will be removed.',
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
      unwrap(await window.roblue.projects.remove(project.id))
      const remaining = await loadProjects()
      if (activeProjectId === project.id) {
        setActiveProjectId('')
        setSettings((current) => (current ? { ...current, activeProjectId: '' } : current))
        setProbeResult(null)
        setProbeError(null)
        setStudioOpen(false)
        setThumbTesterOpen(false)
        setPromoStudioOpen(false)
        setReturnView('starter')
        setView('starter')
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
      unwrap(await window.roblue.projects.reveal(project.id))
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
      const picked = unwrap(await window.roblue.projects.pickFolder())
      if (!picked) {
        return
      }
      const relocated = unwrap(await window.roblue.projects.relocate(project.id, picked))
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
    scaffoldCreatedRef.current = true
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

  function handleScaffoldClose(): void {
    setScaffoldOpen(false)
    if (scaffoldCreatedRef.current) {
      scaffoldCreatedRef.current = false
      setReturnView('workspace')
      setView('workspace')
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
    setReturnView('workspace')
    setView('workspace')
    try {
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  useEffect(() => {
    const preference = settings?.themeMode ?? 'dark'
    applyDocumentTheme(preference)
    if (preference !== 'system' || typeof window.matchMedia !== 'function') {
      return
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = (): void => {
      applyDocumentTheme('system')
    }
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', handleChange)
      return () => media.removeEventListener('change', handleChange)
    }
    media.addListener(handleChange)
    return () => media.removeListener(handleChange)
  }, [settings?.themeMode])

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
      const saved = unwrap(await window.roblue.settings.setAppPreferences(patch))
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
        await window.roblue.settings.setDefaultAgentModel(agentId, modelId)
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
        await window.roblue.settings.setDefaultAgentEffort(agentId, effort)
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
        await window.roblue.settings.setDefaultAgentPermission(agentId, mode)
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
        await window.roblue.settings.setFeatureAgent(feature, config)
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
        await window.roblue.settings.setDesktopNotifications(enabled)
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
        await window.roblue.settings.setAutoCheckUpdates(enabled)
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
      const status = unwrap(await window.roblue.updater.check())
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
          'Roblue will download the update, install it, and restart, discarding those edits.',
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
      const status = unwrap(await window.roblue.updater.download())
      setUpdateStatus(status)
      if (status.phase === 'downloaded' && autoInstallAfterDownloadRef.current) {
        autoInstallAfterDownloadRef.current = false
        setBusyAction('update-install')
        unwrap(await window.roblue.updater.install())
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
      unwrap(await window.roblue.updater.install())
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
        await window.roblue.settings.setAgentOverride(targetAgentId, nextPath)
      )
      setSettings(saved)
      delete overrideDraftsRef.current[targetAgentId]
      setOverrideInput(saved.agentOverridePaths[targetAgentId] ?? '')
      refreshActiveEnvironment()
      const detected = await window.roblue.agent.list()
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
      const detected = unwrap(await window.roblue.agent.list())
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
      const saved = unwrap(await window.roblue.settings.setActiveAgent(agentId))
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
      const result = await window.roblue.agent.probe(activeAgentId, activeProject?.id)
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

  const handleProjectsChanged = useCallback(() => {
    void loadProjects().catch((caught) => {
      setError(toMessage(caught))
    })
  }, [loadProjects, setError])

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
        const detected = await window.roblue.agent.list()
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
          setOpenChatSignal((n) => n + 1)
        }
        setReturnView('workspace')
        setView('workspace')
        return
      }
      setReturnView('starter')
      setView('starter')
    },
    [loadProjects, refreshMcpServers, setError]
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
        await window.roblue.settings.setAgentOverride(agentId, launcherPath)
      )
      setSettings(saved)
      delete overrideDraftsRef.current[agentId]
      if (agentId === activeAgentId) {
        setOverrideInput(saved.agentOverridePaths[agentId] ?? '')
      }
      const detected = await window.roblue.agent.list()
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
    setOpenChatSignal((n) => n + 1)
    setReturnView('workspace')
    setView('workspace')
  }, [])

  const handleRequestedChatDraftConsumed = useCallback(() => {
    setRequestedChatDraft(null)
  }, [])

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
  const inProject = Boolean(
    activeProject &&
      (view === 'workspace' ||
        view === 'assets' ||
        (view === 'settings' && returnView !== 'starter'))
  )
  const studioChrome = useStudioChromeState(inProject ? activeProject : null)
  const mcpReadyCount = mcpServers.filter((server) => server.status === 'ready').length

  return (
    <div className="app-shell">
      <TopTabBar
        view={view}
        inProject={inProject}
        activeProject={activeProject}
        projects={projects}
        pendingChangesCount={pendingChangesCount}
        gitDirtyCount={gitSummary.dirtyCount}
        updateAvailable={updateAvailableHint}
        studioChrome={studioChrome}
        onNavigate={(nextView) => void handleNavigate(nextView)}
        onBackFromSettings={handleBackFromSettings}
        onOpenSettings={(tab) => void handleOpenSettings(tab)}
        onSelectProject={(project) => void handleOpenProject(project)}
        onGoStarter={() => void handleNavigate('starter')}
        onNewProject={() => setScaffoldOpen(true)}
        onAddProject={() => void handleAddProject()}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenEnvironment={() => setEnvironmentOpen(true)}
        onOpenStudio={() => setStudioOpen(true)}
        onOpenCompanion={() => setCompanionOpen(true)}
      />

      <main
        className={`content ${
          view === 'workspace'
            ? 'content--workspace'
            : view === 'assets'
              ? 'content--assets'
              : ''
        }`}
      >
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
                  Roblue{' '}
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
                    Downloading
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
                  Roblue{' '}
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
                    onClick={() => void handleOpenSettings('updates')}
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
        ) : view === 'starter' ? (
          <ErrorBoundary key="projects" scope="projects">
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
              onOpenMarket={() => setMarketOpen(true)}
            />
          </ErrorBoundary>
        ) : view === 'workspace' ? (
          <ErrorBoundary key="workspace" scope="workspace">
            <Suspense fallback={<div className="view-loading">Loading Workspace…</div>}>
              <WorkspaceView
                project={activeProject}
                agent={activeAgent}
                agents={agents}
                activeAgentId={activeAgentId}
                featureAgentConfig={settings?.featureAgents?.chat}
                gitFeatureAgentConfig={settings?.featureAgents?.git}
                defaultModelByAgent={settings?.defaultModelByAgent}
                defaultEffortByAgent={settings?.defaultEffortByAgent}
                mcpServers={mcpServers}
                pendingChangesCount={pendingChangesCount}
                editorFontSize={settings?.editorFontSize ?? 13}
                autoStartChatProjectId={autoStartChatProjectId}
                initialChatDraft={requestedChatDraft}
                initialCodeFile={requestedCodeFile}
                toggleLeftSignal={toggleLeftSignal}
                toggleRightSignal={toggleRightSignal}
                openChatSignal={openChatSignal}
                openEditorSignal={openEditorSignal}
                openDiffSignal={openDiffSignal}
                openGitSignal={openGitSignal}
                onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
                onSetChatFeatureAgent={(cfg) => void handleSetFeatureAgent('chat', cfg)}
                onSetGitFeatureAgent={(cfg) => void handleSetFeatureAgent('git', cfg)}
                onGoStarter={() => void handleNavigate('starter')}
                onGoSettings={() => void handleOpenSettings('agents')}
                onOpenMcp={() => setMcpOpen(true)}
                onDirtyChange={setCodeDirty}
                onAutoStartConsumed={handleAutoStartConsumed}
                onInitialChatDraftConsumed={handleRequestedChatDraftConsumed}
                onInitialCodeFileHandled={handleCodeRequestHandled}
                onProjectsChanged={handleProjectsChanged}
                onGitSummaryChange={setGitSummary}
              />
            </Suspense>
          </ErrorBoundary>
        ) : view === 'assets' ? (
          <ErrorBoundary key="assets" scope="assets">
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
                onGoProjects={() => void handleNavigate('starter')}
                onGoSettings={() => void handleOpenSettings('agents')}
                onSendToChat={handleSendAssetToChat}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <ErrorBoundary key="settings" scope="settings">
            <SettingsView
              initialTab={settingsTab}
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
              onUpdatePreferences={(patch) => void handleUpdatePreferences(patch)}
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
              onTabChange={setSettingsTab}
              onAgentsChanged={async () => {
                const [settingsRes, agentsRes] = await Promise.all([
                  window.roblue.settings.get(),
                  window.roblue.agent.list()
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

      <StatusBar
        view={view}
        inProject={inProject}
        activeAgent={activeAgent}
        gitBranch={gitSummary.branch}
        gitDirtyCount={gitSummary.dirtyCount}
        pendingChangesCount={pendingChangesCount}
        codeDirty={codeDirty}
        mcpReadyCount={mcpReadyCount}
        mcpTotalCount={mcpServers.length}
        appInfo={appInfo}
        updateStatus={updateStatus}
        studioChrome={studioChrome}
        studioOpen={studioOpen}
        mcpOpen={mcpOpen}
        onOpenStudio={() => setStudioOpen((open) => !open)}
        onOpenMcp={() => setMcpOpen((open) => !open)}
        onOpenSettings={(tab) => void handleOpenSettings(tab)}
        onOpenEnvironment={() => setEnvironmentOpen(true)}
        onOpenGit={() => {
          setOpenGitSignal((n) => n + 1)
          void handleNavigate('workspace')
        }}
        onOpenDiff={() => {
          setOpenDiffSignal((n) => n + 1)
          void handleNavigate('workspace')
        }}
        onOpenEditor={() => {
          setOpenEditorSignal((n) => n + 1)
          void handleNavigate('workspace')
        }}
        onToggleLeftPane={() => setToggleLeftSignal((n) => n + 1)}
        onToggleRightPane={() => setToggleRightSignal((n) => n + 1)}
      />

      {paletteOpen ? (
        <CommandPalette
          activeProject={activeProject}
          projects={projects}
          onClose={closePalette}
          onNavigate={(nextView) => void handleNavigate(nextView)}
          onNewProject={() => setScaffoldOpen(true)}
          onAddProject={() => void handleAddProject()}
          onToggleChatPane={() => setToggleLeftSignal((n) => n + 1)}
          onToggleRightPane={() => setToggleRightSignal((n) => n + 1)}
          onRefreshStudio={() => void refreshStudioStatus()}
          onSelectProject={(project) => void handleOpenProject(project)}
          onOpenStudio={() => setStudioOpen(true)}
          onOpenThumbnailTester={() => setThumbTesterOpen(true)}
          onOpenPromoStudio={() => setPromoStudioOpen(true)}
          onOpenMarket={() => setMarketOpen(true)}
          onOpenCompanion={() => setCompanionOpen(true)}
          onOpenMcp={() => setMcpOpen(true)}
        />
      ) : null}

      {studioOpen ? (
        <ErrorBoundary scope="studio">
          <StudioDialog
            project={activeProject}
            suppressEscape={thumbTesterOpen || promoStudioOpen || paletteOpen || mcpOpen}
            onClose={() => setStudioOpen(false)}
            onGoProjects={() => {
              setStudioOpen(false)
              void handleNavigate('starter')
            }}
            onOpenThumbnailTester={() => setThumbTesterOpen(true)}
            onOpenPromoStudio={() => setPromoStudioOpen(true)}
          />
        </ErrorBoundary>
      ) : null}

      {thumbTesterOpen && activeProject ? (
        <ThumbnailTesterModal
          projectId={activeProject.id}
          projectName={activeProject.name}
          initialImageDataUrl={null}
          onClose={() => setThumbTesterOpen(false)}
        />
      ) : null}

      {promoStudioOpen && activeProject ? (
        <PromoStudioModal
          projectId={activeProject.id}
          projectName={activeProject.name}
          onClose={() => setPromoStudioOpen(false)}
        />
      ) : null}

      {scaffoldOpen ? (
        <ScaffoldWizard
          onClose={handleScaffoldClose}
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

      {mcpOpen ? (
        <McpDialog
          servers={mcpServers}
          onClose={() => setMcpOpen(false)}
          onRefresh={refreshMcpServers}
          onOpenSettings={handleOpenMcpSettings}
        />
      ) : null}

      {marketOpen ? (
        <MarketExplorerModal
          onClose={() => setMarketOpen(false)}
          onSendToChat={(prompt) => {
            setRequestedChatDraft(prompt)
            if (activeProject) {
              setOpenChatSignal((n) => n + 1)
              void handleNavigate('workspace')
            } else {
              void handleNavigate('starter')
            }
          }}
        />
      ) : null}

      {companionOpen ? (
        <PhoneCompanionModal onClose={() => setCompanionOpen(false)} />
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
      <ToastHost />
    </div>
  )
}
