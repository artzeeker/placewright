import { useCallback, useEffect, useMemo, useState } from 'react'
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
import { CodeView } from './components/CodeView'
import { GitView } from './components/GitView'
import { ProjectsView } from './components/ProjectsView'
import { ScaffoldWizard } from './components/ScaffoldWizard'
import { SettingsView } from './components/SettingsView'
import { StudioView } from './components/StudioView'
import { Sidebar, type View } from './components/Sidebar'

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
  const [probeResult, setProbeResult] = useState<AcpProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    void (async () => {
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

      setLoading(false)
    })()

    return () => {
      cancelled = true
    }
  }, [])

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
    const confirmed = window.confirm(
      `Remove "${project.name}" from Placewright?\n\nFiles on disk will not be deleted.`
    )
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

  async function handleScaffoldCreated(project: Project): Promise<void> {
    setActiveProjectId(project.id)
    setSettings((current) =>
      current ? { ...current, activeProjectId: project.id } : current
    )
    try {
      await loadProjects()
    } catch (caught) {
      setError(toMessage(caught))
    }
  }

  async function handleSaveOverride(nextPath: string): Promise<void> {
    if (busyAction) {
      return
    }
    setError(null)
    setBusyAction('save-override')
    try {
      const saved = unwrap(
        await window.placewright.settings.setAgentOverride(activeAgentId, nextPath)
      )
      setSettings(saved)
      setOverrideInput(saved.agentOverridePaths[activeAgentId] ?? '')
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
    setError(null)
    setBusyAction('agent-select')
    try {
      const saved = unwrap(await window.placewright.settings.setActiveAgent(agentId))
      setSettings(saved)
      setActiveAgentId(saved.activeAgentId)
      setOverrideInput(saved.agentOverridePaths[saved.activeAgentId] ?? '')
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

  function handleNavigate(nextView: View): void {
    if (nextView === view) {
      return
    }
    if (view === 'code' && codeDirty && nextView !== 'code') {
      const confirmed = window.confirm(
        'You have unsaved changes in the code editor. Leave Code and discard them?'
      )
      if (!confirmed) {
        return
      }
      setCodeDirty(false)
    }
    setView(nextView)
  }

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        projectCount={projects.length}
        agent={activeAgent}
        version={appInfo?.version ?? ''}
        onNavigate={handleNavigate}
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
            onOpenChat={() => setView('chat')}
            onGoSettings={() => setView('settings')}
          />
        ) : view === 'code' ? (
          <CodeView
            project={activeProject}
            onGoProjects={() => handleNavigate('projects')}
            onGoChat={() => handleNavigate('chat')}
            onDirtyChange={setCodeDirty}
          />
        ) : view === 'git' ? (
          <GitView
            project={activeProject}
            onGoProjects={() => handleNavigate('projects')}
          />
        ) : view === 'chat' ? (
          <ChatView
            activeProject={activeProject}
            agent={activeAgent}
            agents={agents}
            activeAgentId={activeAgentId}
            onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
            onGoProjects={() => setView('projects')}
            onGoSettings={() => setView('settings')}
          />
        ) : view === 'studio' ? (
          <StudioView
            project={activeProject}
            onGoProjects={() => handleNavigate('projects')}
          />
        ) : (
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
            onOverrideInputChange={setOverrideInput}
            onSaveOverride={(nextPath) => void handleSaveOverride(nextPath)}
            onSelectAgent={(agentId) => void handleSelectAgent(agentId)}
            onRefreshAgent={() => void handleRefreshAgent()}
            onProbe={() => void handleProbe()}
          />
        )}
      </main>

      {scaffoldOpen ? (
        <ScaffoldWizard
          onClose={() => setScaffoldOpen(false)}
          onCreated={(project) => void handleScaffoldCreated(project)}
        />
      ) : null}
    </div>
  )
}
