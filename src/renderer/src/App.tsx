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
  AgentId,
  AppInfo,
  IpcResult,
  Project,
  Settings
} from '@shared/contracts'
import { AGENT_IDS } from '@shared/contracts'
import { Icon } from './components/Icon'
import { ChatView } from './components/ChatView'
import { useConfirmDialog } from './components/ConfirmDialog'
import { ErrorBoundary } from './components/ErrorBoundary'
import { GitView } from './components/GitView'
import { ProjectsView } from './components/ProjectsView'
import { ScaffoldWizard } from './components/ScaffoldWizard'
import { SettingsView } from './components/SettingsView'
import { StudioView } from './components/StudioView'
import { Sidebar, type View } from './components/Sidebar'

// CodeView pulls in Monaco (~7 MB), so load it only when the Code view opens.
const CodeView = lazy(() =>
  import('./components/CodeView').then((mod) => ({ default: mod.CodeView }))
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
  const [activeProjectId, setActiveProjectId] = useState('')
  const [overrideInput, setOverrideInput] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scaffoldOpen, setScaffoldOpen] = useState(false)
  const [codeDirty, setCodeDirty] = useState(false)
  const [requestedCodeFile, setRequestedCodeFile] = useState<string | null>(null)
  const [probeResult, setProbeResult] = useState<AcpProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const overrideDraftsRef = useRef<Partial<Record<AgentId, string>>>({})
  const allowUnloadRef = useRef(false)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const [projectsResult, settingsResult, agentsResult, infoResult] = await Promise.all([
          window.placewright.projects.list(),
          window.placewright.settings.get(),
          window.placewright.agent.list(),
          window.placewright.app.info()
        ])

        if (cancelled) {
          return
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
          if (
            activeId &&
            projectsResult.ok &&
            projectsResult.value.some((project) => project.id === activeId)
          ) {
            setActiveProjectId(activeId)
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

  const loadProjects = useCallback(async (): Promise<Project[]> => {
    const result = await window.placewright.projects.list()
    if (!result.ok) {
      throw new Error(result.error)
    }
    setProjects(result.value)
    return result.value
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
    setProbeResult(null)
    setProbeError(null)
    try {
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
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

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        projectCount={projects.length}
        agent={activeAgent}
        version={appInfo?.version ?? ''}
        onNavigate={(nextView) => void handleNavigate(nextView)}
      />

      <main
        className={`content ${
          view === 'chat'
            ? 'content--chat'
            : view === 'code'
              ? 'content--code'
              : view === 'git'
                ? 'content--git'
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
              agent={activeAgent}
              busyAction={busyAction}
              onAdd={() => void handleAddProject()}
              onNewProject={() => setScaffoldOpen(true)}
              onOpen={(project) => void handleOpenProject(project)}
              onRemove={(project) => void handleRemoveProject(project)}
              onReveal={(project) => void handleRevealProject(project)}
              onRelocateProject={(project) => void handleRelocateProject(project)}
              onOpenChat={() => void handleNavigate('chat')}
              onGoSettings={() => void handleNavigate('settings')}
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
              />
            </Suspense>
          </ErrorBoundary>
        ) : view === 'git' ? (
          <ErrorBoundary scope="git">
            <GitView
              project={activeProject}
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
              onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
              onGoProjects={() => void handleNavigate('projects')}
              onGoSettings={() => void handleNavigate('settings')}
              onOpenCodeFile={handleOpenCodeFile}
            />
          </ErrorBoundary>
        ) : view === 'studio' ? (
          <ErrorBoundary scope="studio">
            <StudioView
              project={activeProject}
              onGoProjects={() => void handleNavigate('projects')}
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
            />
          </ErrorBoundary>
        )}
      </main>

      {scaffoldOpen ? (
        <ScaffoldWizard
          onClose={() => setScaffoldOpen(false)}
          onCreated={(project) => void handleScaffoldCreated(project)}
        />
      ) : null}

      {confirmDialog}
    </div>
  )
}
