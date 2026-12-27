import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AGENT_PROVIDER_INFO,
  SCAFFOLD_TEMPLATE_IDS,
  SETUP_ROKIT_TOOL_IDS,
  type AcpProbeResult,
  type AgentDetection,
  type AgentId,
  type MachineEnvironmentStatus,
  type Project,
  type ProjectInitFileId,
  type ProjectInitInspection,
  type ProjectInitResult,
  type SetupGhInstallMethod,
  type SetupGitInstallMethod,
  type SetupProgressEvent,
  type SetupRokitInstallMethod,
  type SetupRokitToolId,
  type SetupToolCheck,
  type StudioVfsGrantsStatus
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import { agentStatusLabel, agentStatusTone } from '../lib/format'
import '../styles/setup-pipeline.css'

type SetupStepId = 'scan' | 'core' | 'toolchain' | 'studio' | 'agent' | 'project'
type SetupMode = 'express' | 'custom'
type ProjectTab = 'create' | 'open' | 'clone'

interface SetupPipelineProps {
  reopened?: boolean
  activeProject: Project | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  onSelectAgent: (agentId: AgentId) => Promise<void> | void
  onSaveAgentOverride: (agentId: AgentId, launcherPath: string) => Promise<void> | void
  onComplete: (result: { project: Project | null; openChat: boolean }) => void
  onDismiss: () => void
}

const STEPS: Array<{ id: SetupStepId; title: string; subtitle: string }> = [
  { id: 'scan', title: 'Scan & Mode', subtitle: 'Check this PC' },
  { id: 'core', title: 'Core CLI', subtitle: 'Git & GitHub CLI' },
  { id: 'toolchain', title: 'Roblox Toolchain', subtitle: 'Rokit, Rojo, Wally' },
  { id: 'studio', title: 'Studio & Plugin', subtitle: 'StudioMCP & Rojo' },
  { id: 'agent', title: 'AI Agent', subtitle: 'ACP connection' },
  { id: 'project', title: 'Project', subtitle: 'Create or open' }
]

const ROKIT_TOOL_LABELS: Record<SetupRokitToolId, { name: string; required: boolean; desc: string }> = {
  rojo: { name: 'Rojo', required: true, desc: 'Syncs project files with Roblox Studio and builds .rbxlx' },
  wally: { name: 'Wally', required: true, desc: 'Package manager for Luau dependencies' },
  lune: { name: 'Lune', required: true, desc: 'Required standalone Luau runtime for scripts and automation' },
  selene: { name: 'Selene', required: false, desc: 'Luau static analysis & linting' },
  stylua: { name: 'StyLua', required: false, desc: 'Deterministic Luau formatter' }
}

function toolTone(tool: SetupToolCheck | undefined): Tone {
  if (!tool) return 'neutral'
  if (tool.status === 'ready') return 'success'
  if (tool.status === 'broken') return 'danger'
  return tool.required ? 'warning' : 'neutral'
}

function toolStatusLabel(tool: SetupToolCheck | undefined): string {
  if (!tool) return 'Checking'
  if (tool.status === 'ready') return 'Ready'
  if (tool.status === 'broken') return 'Problem'
  return 'Missing'
}

function errMsg(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

export function SetupPipeline({
  reopened = false,
  activeProject,
  agents,
  activeAgentId,
  onSelectAgent,
  onSaveAgentOverride,
  onComplete,
  onDismiss
}: SetupPipelineProps): React.JSX.Element {
  const [step, setStep] = useState<SetupStepId>('scan')
  const [mode, setMode] = useState<SetupMode>('express')
  const [machine, setMachine] = useState<MachineEnvironmentStatus | null>(null)
  const [scanning, setScanning] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [expressApprovalOpen, setExpressApprovalOpen] = useState(false)

  const [gitMethod, setGitMethod] = useState<SetupGitInstallMethod>('managed-mingit')
  const [ghMethod, setGhMethod] = useState<SetupGhInstallMethod>('managed-zip')
  const [rokitMethod, setRokitMethod] = useState<SetupRokitInstallMethod>('managed-zip')
  const [rokitHome, setRokitHome] = useState('')
  const [expressIncludeStudio, setExpressIncludeStudio] = useState(true)
  const [selectedRokitTools, setSelectedRokitTools] = useState<Record<SetupRokitToolId, boolean>>({
    rojo: true,
    wally: true,
    lune: true,
    selene: true,
    stylua: true
  })
  const [rokitTrustApproved, setRokitTrustApproved] = useState(false)
  const [studioPolling, setStudioPolling] = useState(false)
  const [studioMessage, setStudioMessage] = useState<string | null>(null)
  const [vfsGrants, setVfsGrants] = useState<StudioVfsGrantsStatus | null>(null)
  const [vfsCopied, setVfsCopied] = useState(false)

  const [overridePath, setOverridePath] = useState('')
  const [probeResult, setProbeResult] = useState<AcpProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)

  const [projectTab, setProjectTab] = useState<ProjectTab>('create')
  const [projectName, setProjectName] = useState('My Roblox Game')
  const [defaultProjectsDir, setDefaultProjectsDir] = useState('')
  const [parentDir, setParentDir] = useState('')
  const [createTools, setCreateTools] = useState({ selene: true, stylua: true, lune: true })
  const [createGitInit, setCreateGitInit] = useState(true)
  const [createRunRokit, setCreateRunRokit] = useState(true)
  const [cloneUrl, setCloneUrl] = useState('')
  const [cloneFolderName, setCloneFolderName] = useState('')
  const [readyProject, setReadyProject] = useState<Project | null>(activeProject)
  const [inspection, setInspection] = useState<ProjectInitInspection | null>(null)
  const [initSelectedFiles, setInitSelectedFiles] = useState<Record<string, boolean>>({})
  const [initGit, setInitGit] = useState(false)
  const [initRunRokit, setInitRunRokit] = useState(true)
  const [initTrustRepos, setInitTrustRepos] = useState(false)
  const [initResult, setInitResult] = useState<ProjectInitResult | null>(null)

  const [progress, setProgress] = useState<SetupProgressEvent | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const runScan = useCallback(async (refresh = false): Promise<MachineEnvironmentStatus | null> => {
    setScanning(true)
    setError(null)
    try {
      const response = await window.placewright.setup.scan(refresh)
      if (!mountedRef.current) return null
      if (!response.ok) {
        setError(response.error)
        return null
      }
      setMachine(response.value)
      return response.value
    } catch (caught) {
      if (mountedRef.current) setError(errMsg(caught))
      return null
    } finally {
      if (mountedRef.current) setScanning(false)
    }
  }, [])

  const loadVfsGrants = useCallback(async (): Promise<void> => {
    try {
      const res = await window.placewright.studio.vfsGrants()
      if (mountedRef.current && res.ok) {
        setVfsGrants(res.value)
      }
    } catch {
      // Optional helper; ignore if unavailable.
    }
  }, [])

  useEffect(() => {
    void runScan(false)
    void loadVfsGrants()
    void window.placewright.setup
      .getDefaultProjectsDir()
      .then(async (res) => {
        if (!mountedRef.current || !res.ok) return
        setDefaultProjectsDir(res.value)
        setParentDir((current) => current || res.value)
        const suggested = await window.placewright.setup.suggestProjectName(res.value)
        if (mountedRef.current && suggested.ok && suggested.value) {
          setProjectName(suggested.value)
        }
      })
      .catch(() => undefined)
  }, [runScan, loadVfsGrants])

  useEffect(() => {
    if (step === 'studio') {
      void loadVfsGrants()
    }
  }, [step, loadVfsGrants])

  useEffect(() => {
    const unsubscribe = window.placewright.setup.onProgress((event) => {
      if (!mountedRef.current) return
      setProgress(event)
      if (event.phase !== 'completed') {
        setDrawerOpen(true)
      }
      if (event.logLine) {
        setLogs((prev) => [...prev.slice(-120), event.logLine!])
      }
    })
    return unsubscribe
  }, [])

  // Poll every 3s while user waits for Roblox Studio installer to finish.
  useEffect(() => {
    if (!studioPolling) return
    const timer = window.setInterval(() => {
      void window.placewright.setup
        .scan(true)
        .then((res) => {
          if (!mountedRef.current || !res.ok) return
          setMachine(res.value)
          const studioCheck = res.value.tools.find((t) => t.id === 'studio')
          if (studioCheck?.status === 'ready') {
            setStudioPolling(false)
            setStudioMessage('Roblox Studio and StudioMCP.exe detected.')
          }
        })
        .catch(() => undefined)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [studioPolling])

  const toolById = useMemo(() => {
    const map = new Map<string, SetupToolCheck>()
    for (const tool of machine?.tools ?? []) {
      map.set(tool.id, tool)
    }
    return map
  }, [machine])

  const gitTool = toolById.get('git')
  const ghTool = toolById.get('gh')
  const rokitTool = toolById.get('rokit')
  const studioTool = toolById.get('studio')
  const rojoPluginTool = toolById.get('rojo-plugin')
  const agentList = machine?.agents ?? agents
  const activeAgentDetection =
    agentList.find((candidate) => candidate.id === activeAgentId) ?? agentList[0] ?? null
  const anyAgentReady = agentList.some((candidate) => candidate.status === 'ready')

  const missingExpressRokitTools = useMemo(() => {
    return (['rojo', 'wally', 'lune', 'selene', 'stylua'] as SetupRokitToolId[]).filter(
      (id) => toolById.get(id)?.status !== 'ready'
    )
  }, [toolById])

  function stepDotTone(id: SetupStepId): 'success' | 'warning' | 'neutral' {
    if (!machine) return 'neutral'
    switch (id) {
      case 'scan':
        return machine.ready ? 'success' : 'warning'
      case 'core':
        return gitTool?.status === 'ready' ? 'success' : 'warning'
      case 'toolchain':
        return rokitTool?.status === 'ready' &&
          toolById.get('rojo')?.status === 'ready' &&
          toolById.get('wally')?.status === 'ready' &&
          toolById.get('lune')?.status === 'ready'
          ? 'success'
          : 'warning'
      case 'studio':
        return machine.studioReady ? 'success' : 'warning'
      case 'agent':
        return anyAgentReady ? 'success' : 'warning'
      case 'project':
        return readyProject ? 'success' : 'neutral'
    }
  }

  async function handleInstallGit(): Promise<MachineEnvironmentStatus | null> {
    setError(null)
    setBusy('git')
    setDrawerOpen(true)
    try {
      const res = await window.placewright.setup.installTool({
        toolId: 'git',
        method: gitMethod
      })
      if (!res.ok) {
        setError(res.error)
        return null
      }
      setMachine(res.value.machine)
      if (!res.value.ok && !res.value.cancelled) {
        setError(res.value.message ?? 'Git installation failed.')
      }
      return res.value.machine
    } catch (caught) {
      setError(errMsg(caught))
      return null
    } finally {
      setBusy(null)
    }
  }

  async function handleInstallGh(): Promise<void> {
    setError(null)
    setBusy('gh')
    setDrawerOpen(true)
    try {
      const res = await window.placewright.setup.installTool({
        toolId: 'gh',
        method: ghMethod
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setMachine(res.value.machine)
      if (!res.value.ok && !res.value.cancelled) {
        setError(res.value.message ?? 'GitHub CLI installation failed.')
      }
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleInstallRokit(): Promise<MachineEnvironmentStatus | null> {
    setError(null)
    setBusy('rokit')
    setDrawerOpen(true)
    try {
      const res = await window.placewright.setup.installTool({
        toolId: 'rokit',
        method: rokitMethod,
        rokitHome: rokitHome.trim() || undefined
      })
      if (!res.ok) {
        setError(res.error)
        return null
      }
      setMachine(res.value.machine)
      if (!res.value.ok && !res.value.cancelled) {
        setError(res.value.message ?? 'Rokit installation failed.')
      }
      return res.value.machine
    } catch (caught) {
      setError(errMsg(caught))
      return null
    } finally {
      setBusy(null)
    }
  }

  async function handleInstallRokitTools(
    tools: SetupRokitToolId[],
    approved: boolean
  ): Promise<MachineEnvironmentStatus | null> {
    setError(null)
    setBusy('rokit-tools')
    setDrawerOpen(true)
    try {
      const res = await window.placewright.setup.installRokitTools({
        tools,
        trustApproved: approved
      })
      if (!res.ok) {
        setError(res.error)
        return null
      }
      setMachine(res.value.machine)
      if (!res.value.ok && !res.value.cancelled) {
        setError(res.value.message ?? 'Rokit toolchain installation failed.')
      }
      return res.value.machine
    } catch (caught) {
      setError(errMsg(caught))
      return null
    } finally {
      setBusy(null)
    }
  }

  async function handleInstallRojoPlugin(): Promise<MachineEnvironmentStatus | null> {
    setError(null)
    setBusy('rojo-plugin')
    setDrawerOpen(true)
    try {
      const res = await window.placewright.setup.installRojoPlugin()
      if (!res.ok) {
        setError(res.error)
        return null
      }
      setMachine(res.value.machine)
      if (!res.value.ok && !res.value.cancelled) {
        setError(res.value.message ?? 'Rojo Studio plugin installation failed.')
      } else if (res.value.ok) {
        setStudioMessage('Rojo Studio plugin installed. Restart Roblox Studio if it is open.')
      }
      return res.value.machine
    } catch (caught) {
      setError(errMsg(caught))
      return null
    } finally {
      setBusy(null)
    }
  }

  async function handleLaunchStudio(
    modeChoice: 'winget' | 'download-and-run' | 'open-browser'
  ): Promise<void> {
    setError(null)
    setStudioMessage(null)
    setBusy('studio')
    if (modeChoice === 'download-and-run' || modeChoice === 'winget') {
      setDrawerOpen(true)
    }
    try {
      const res = await window.placewright.setup.launchStudioInstaller(modeChoice)
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStudioMessage(res.value.message)
      if (modeChoice === 'winget') {
        await runScan(true)
        if (!res.value.launched) {
          setError(res.value.message)
        }
      } else {
        setStudioPolling(true)
      }
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleRunExpress(): Promise<void> {
    if (busy) return
    setExpressApprovalOpen(false)
    setError(null)
    setDrawerOpen(true)
    setBusy('express')
    try {
      let current = machine ?? (await runScan(true))
      if (!current) return

      if (current.tools.find((t) => t.id === 'git')?.status !== 'ready') {
        const res = await window.placewright.setup.installTool({
          toolId: 'git',
          method: 'managed-mingit'
        })
        if (!res.ok) {
          setError(res.error)
          return
        }
        current = res.value.machine
        setMachine(current)
        if (!res.value.ok) {
          setError(res.value.message ?? 'Portable MinGit installation failed.')
          setStep('core')
          return
        }
      }

      if (current.tools.find((t) => t.id === 'rokit')?.status !== 'ready') {
        const res = await window.placewright.setup.installTool({ toolId: 'rokit' })
        if (!res.ok) {
          setError(res.error)
          return
        }
        current = res.value.machine
        setMachine(current)
        if (!res.value.ok) {
          setError(res.value.message ?? 'Rokit installation failed.')
          setStep('toolchain')
          return
        }
      }

      const toolsToInstall = (['rojo', 'wally', 'lune', 'selene', 'stylua'] as SetupRokitToolId[]).filter(
        (id) => current!.tools.find((t) => t.id === id)?.status !== 'ready'
      )
      if (toolsToInstall.length > 0) {
        const res = await window.placewright.setup.installRokitTools({
          tools: toolsToInstall,
          trustApproved: true
        })
        if (!res.ok) {
          setError(res.error)
          return
        }
        current = res.value.machine
        setMachine(current)
        if (!res.value.ok) {
          setError(res.value.message ?? 'Rokit tools installation failed.')
          setStep('toolchain')
          return
        }
      }

      if (
        expressIncludeStudio &&
        current.wingetAvailable &&
        current.tools.find((t) => t.id === 'studio')?.status !== 'ready'
      ) {
        const res = await window.placewright.setup.installTool({
          toolId: 'studio',
          method: 'winget'
        })
        if (res.ok) {
          current = res.value.machine
          setMachine(current)
          if (!res.value.ok && !res.value.cancelled) {
            setError(
              res.value.message ??
                'Roblox Studio winget install failed. You can use Download & Run Installer below.'
            )
            setStep('studio')
            return
          }
        }
      }

      if (
        current.tools.find((t) => t.id === 'rojo')?.status === 'ready' &&
        current.tools.find((t) => t.id === 'rojo-plugin')?.status !== 'ready'
      ) {
        const res = await window.placewright.setup.installRojoPlugin()
        if (res.ok) {
          current = res.value.machine
          setMachine(current)
        }
      }

      if (!current.studioReady) {
        setStep('studio')
      } else if (!current.agentReady) {
        setStep('agent')
      } else {
        setStep('project')
      }
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleProbeAgent(): Promise<void> {
    setProbeError(null)
    setProbeResult(null)
    setBusy('probe')
    try {
      const res = await window.placewright.agent.probe(activeAgentId, readyProject?.id)
      if (!res.ok) {
        setProbeError(res.error)
      } else {
        setProbeResult(res.value)
      }
    } catch (caught) {
      setProbeError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleBrowseAgentOverride(): Promise<void> {
    setError(null)
    try {
      const res = await window.placewright.settings.pickAgentOverride(activeAgentId)
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (res.value) {
        setOverridePath(res.value)
      }
    } catch (caught) {
      setError(errMsg(caught))
    }
  }

  async function handleSaveAgentOverride(): Promise<void> {
    setError(null)
    setBusy('save-agent')
    try {
      await onSaveAgentOverride(activeAgentId, overridePath)
      await runScan(true)
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handlePickParentDir(): Promise<void> {
    setError(null)
    try {
      const res = await window.placewright.projects.pickFolder()
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (res.value) {
        setParentDir(res.value)
      }
    } catch (caught) {
      setError(errMsg(caught))
    }
  }

  async function handleCreateProject(): Promise<void> {
    const trimmedName = projectName.trim()
    const targetParent = parentDir.trim() || defaultProjectsDir
    if (!trimmedName || !targetParent) {
      setError('Enter a project name and choose a parent folder.')
      return
    }
    setError(null)
    setBusy('create-project')
    try {
      const res = await window.placewright.scaffold.create({
        projectName: trimmedName,
        parentDir: targetParent,
        templateId: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
        tools: createTools,
        gitInit: createGitInit && gitTool?.status === 'ready',
        installToolchain: createRunRokit && rokitTool?.status === 'ready'
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setReadyProject(res.value.project)
      setInspection(null)
      setInitResult(null)
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function loadProjectInspection(project: Project): Promise<void> {
    const inspectRes = await window.placewright.setup.inspectProject(project.id)
    if (!inspectRes.ok) {
      setError(inspectRes.error)
      return
    }
    setInspection(inspectRes.value)
    const defaults: Record<string, boolean> = {}
    for (const item of inspectRes.value.files) {
      defaults[item.id] = !item.exists && item.recommended
    }
    setInitSelectedFiles(defaults)
    setInitGit(!inspectRes.value.isGitRepo && gitTool?.status === 'ready')
    setInitRunRokit(rokitTool?.status === 'ready')
  }

  async function handleOpenExistingProject(): Promise<void> {
    setError(null)
    setInitResult(null)
    setBusy('open-project')
    try {
      const picked = await window.placewright.projects.pickFolder()
      if (!picked.ok) {
        setError(picked.error)
        return
      }
      if (!picked.value) return
      const reg = await window.placewright.projects.register(picked.value)
      if (!reg.ok) {
        setError(reg.error)
        return
      }
      const opened = await window.placewright.projects.open(reg.value.id)
      if (!opened.ok) {
        setError(opened.error)
        return
      }
      setReadyProject(opened.value)
      await loadProjectInspection(opened.value)
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleCloneProject(): Promise<void> {
    const trimmedUrl = cloneUrl.trim()
    const targetParent = parentDir.trim() || defaultProjectsDir
    if (!trimmedUrl || !targetParent) {
      setError('Enter a repository URL and choose a parent folder.')
      return
    }
    setError(null)
    setInitResult(null)
    setBusy('clone-project')
    try {
      const res = await window.placewright.git.clone({
        url: trimmedUrl,
        parentDir: targetParent,
        folderName: cloneFolderName.trim() || undefined
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setReadyProject(res.value.project)
      await loadProjectInspection(res.value.project)
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleInitializeProject(expressAllRecommended: boolean): Promise<void> {
    if (!inspection) return
    const files: ProjectInitFileId[] = expressAllRecommended
      ? inspection.missingRecommended
      : inspection.files
          .filter((item) => !item.exists && initSelectedFiles[item.id])
          .map((item) => item.id)
    setError(null)
    setBusy('init-project')
    try {
      const res = await window.placewright.setup.initializeProject({
        projectId: inspection.projectId,
        files,
        tools: {
          selene: files.includes('selene.toml') || inspection.files.some((f) => f.id === 'selene.toml' && f.exists),
          stylua: files.includes('stylua.toml') || inspection.files.some((f) => f.id === 'stylua.toml' && f.exists),
          lune: true
        },
        gitInit: expressAllRecommended ? !inspection.isGitRepo && gitTool?.status === 'ready' : initGit,
        runRokitInstall: expressAllRecommended ? rokitTool?.status === 'ready' : initRunRokit,
        trustPinnedRepos: expressAllRecommended ? true : initTrustRepos
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setInitResult(res.value)
      if (readyProject) {
        await loadProjectInspection(readyProject)
      }
    } catch (caught) {
      setError(errMsg(caught))
    } finally {
      setBusy(null)
    }
  }

  async function handleFinish(openChat: boolean): Promise<void> {
    setBusy('finish')
    try {
      await window.placewright.setup.completeOnboarding()
      onComplete({ project: readyProject, openChat })
    } finally {
      if (mountedRef.current) setBusy(null)
    }
  }

  async function handleCancelInstall(): Promise<void> {
    await window.placewright.setup.cancelInstall(progress?.operationId).catch(() => undefined)
  }

  async function handleSkipAll(): Promise<void> {
    if (!reopened) {
      await window.placewright.setup.completeOnboarding().catch(() => undefined)
    }
    onDismiss()
  }

  const currentIndex = STEPS.findIndex((s) => s.id === step)
  const goNext = (): void => {
    if (currentIndex < STEPS.length - 1) setStep(STEPS[currentIndex + 1].id)
  }
  const goPrev = (): void => {
    if (currentIndex > 0) setStep(STEPS[currentIndex - 1].id)
  }

  return (
    <div className="setup-pipeline" data-testid="setup-pipeline">
      <header className="setup-pipeline__topbar">
        <div className="setup-pipeline__brand">
          <div className="setup-pipeline__brand-mark" aria-hidden="true">
            <Icon name="brandMark" size={16} />
          </div>
          <div>
            <h1>Placewright Setup Pipeline</h1>
            <span>Prepare your Roblox development environment</span>
          </div>
        </div>
        <div className="setup-pipeline__topbar-actions">
          <div className="setup-mode-switch" role="group" aria-label="Setup mode">
            <button
              type="button"
              className={mode === 'express' ? 'is-active' : ''}
              onClick={() => setMode('express')}
              data-testid="setup-mode-express"
            >
              Express
            </button>
            <button
              type="button"
              className={mode === 'custom' ? 'is-active' : ''}
              onClick={() => setMode('custom')}
              data-testid="setup-mode-custom"
            >
              Custom
            </button>
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => void handleSkipAll()}
            disabled={busy !== null}
            data-testid="setup-skip"
          >
            {reopened ? 'Close' : 'Skip for now'}
          </button>
        </div>
      </header>

      <div className="setup-pipeline__body">
        <nav className="setup-rail" aria-label="Setup steps" data-testid="setup-step-rail">
          <p className="setup-rail__label">Checklist</p>
          {STEPS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={`setup-rail__step ${step === item.id ? 'is-active' : ''}`}
              onClick={() => setStep(item.id)}
              disabled={busy === 'express'}
              data-testid={`setup-rail-${item.id}`}
            >
              <span
                className={`status-dot status-dot--${stepDotTone(item.id)}`}
                aria-hidden="true"
              />
              <span className="setup-rail__step-text">
                <strong>
                  {idx + 1}. {item.title}
                </strong>
                <span>{item.subtitle}</span>
              </span>
            </button>
          ))}
        </nav>

        <main className="setup-main">
          <div className="setup-main__inner">
            {error ? (
              <div className="notice notice--danger" role="alert" data-testid="setup-error">
                <Icon name="alert" size={16} />
                <span>{error}</span>
              </div>
            ) : null}

            {step === 'scan' ? (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 1 of 6</p>
                    <h2>Check this PC &amp; choose your setup mode</h2>
                    <p>
                      Placewright installs portable developer tools right inside the app without
                      manual downloads, guides Roblox Studio setup, and initializes your project so
                      you can start chatting with AI immediately.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void runScan(true)}
                    disabled={scanning || busy !== null}
                  >
                    <Icon name="refresh" size={14} />
                    {scanning ? 'Scanning…' : 'Re-scan'}
                  </button>
                </header>

                <div className="setup-summary-grid">
                  <div className="setup-summary-card">
                    <div className="setup-summary-card__top">
                      <strong>Core CLI</strong>
                      <StatusPill tone={toolTone(gitTool)} dot>
                        {gitTool?.status === 'ready' ? 'Ready' : 'Needs Git'}
                      </StatusPill>
                    </div>
                    <p>
                      Git: {gitTool?.status === 'ready' ? `v${gitTool.version ?? 'ready'}` : 'missing'}{' '}
                      · GitHub CLI: {ghTool?.status === 'ready' ? 'ready' : 'optional'}
                    </p>
                  </div>
                  <div className="setup-summary-card">
                    <div className="setup-summary-card__top">
                      <strong>Roblox Toolchain</strong>
                      <StatusPill
                        tone={
                          rokitTool?.status === 'ready' &&
                          toolById.get('rojo')?.status === 'ready'
                            ? 'success'
                            : 'warning'
                        }
                        dot
                      >
                        {rokitTool?.status === 'ready' &&
                        toolById.get('rojo')?.status === 'ready'
                          ? 'Ready'
                          : 'Needs setup'}
                      </StatusPill>
                    </div>
                    <p>
                      Rokit: {toolStatusLabel(rokitTool)} · Rojo: {toolStatusLabel(toolById.get('rojo'))}{' '}
                      · Wally: {toolStatusLabel(toolById.get('wally'))} · Lune:{' '}
                      {toolStatusLabel(toolById.get('lune'))}
                    </p>
                  </div>
                  <div className="setup-summary-card">
                    <div className="setup-summary-card__top">
                      <strong>Roblox Studio &amp; Plugin</strong>
                      <StatusPill tone={machine?.studioReady ? 'success' : 'warning'} dot>
                        {machine?.studioReady ? 'Ready' : 'Action needed'}
                      </StatusPill>
                    </div>
                    <p>
                      Studio + MCP: {toolStatusLabel(studioTool)} · Rojo plugin:{' '}
                      {toolStatusLabel(rojoPluginTool)}
                    </p>
                  </div>
                  <div className="setup-summary-card">
                    <div className="setup-summary-card__top">
                      <strong>AI Agent (ACP)</strong>
                      <StatusPill tone={anyAgentReady ? 'success' : 'warning'} dot>
                        {anyAgentReady ? 'Ready' : 'Not detected'}
                      </StatusPill>
                    </div>
                    <p>
                      Auto-detects installed ACP agents on your PC (Antigravity (agy), DeepSeek
                      Harness, omp, Claude Code ACP, Codex ACP, OpenCode, Pi ACP, Grok, Gemini CLI,
                      and custom launchers).
                    </p>
                  </div>
                </div>

                {expressApprovalOpen ? (
                  <section className="setup-approval" data-testid="setup-express-approval">
                    <h3>Confirm Express Setup actions</h3>
                    <ul>
                      {gitTool?.status !== 'ready' ? (
                        <li>Download &amp; verify portable MinGit into Placewright’s managed folder (no UAC).</li>
                      ) : null}
                      {rokitTool?.status !== 'ready' ? (
                        <li>Download &amp; verify official Rokit binary and run self-install.</li>
                      ) : null}
                      {missingExpressRokitTools.length > 0 ? (
                        <li>
                          Trust and install official Rokit tools globally:{' '}
                          {missingExpressRokitTools
                            .map((id) => toolById.get(id)?.pinned ?? id)
                            .join(', ')}
                          .
                        </li>
                      ) : null}
                      {rojoPluginTool?.status !== 'ready' ? (
                        <li>Run <code>rojo plugin install</code> into your Roblox Plugins folder.</li>
                      ) : null}
                      {studioTool?.status !== 'ready' && machine?.wingetAvailable ? (
                        <li>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <input
                              type="checkbox"
                              checked={expressIncludeStudio}
                              onChange={(e) => setExpressIncludeStudio(e.target.checked)}
                            />
                            Also install Roblox Studio inside Placewright via winget (<code>Roblox.RobloxStudio</code>)
                          </label>
                        </li>
                      ) : null}
                    </ul>
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void handleRunExpress()}
                        disabled={busy !== null}
                        data-testid="setup-express-approve"
                      >
                        <Icon name="check" size={15} />
                        Approve &amp; Run Express Setup
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost"
                        onClick={() => setExpressApprovalOpen(false)}
                        disabled={busy !== null}
                      >
                        Cancel
                      </button>
                    </div>
                  </section>
                ) : (
                  <div className="setup-card__actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => {
                        setMode('express')
                        if (
                          gitTool?.status === 'ready' &&
                          rokitTool?.status === 'ready' &&
                          missingExpressRokitTools.length === 0 &&
                          rojoPluginTool?.status === 'ready'
                        ) {
                          if (!machine?.studioReady) setStep('studio')
                          else if (!machine?.agentReady) setStep('agent')
                          else setStep('project')
                        } else {
                          setExpressApprovalOpen(true)
                        }
                      }}
                      disabled={scanning || busy !== null}
                      data-testid="setup-express-start"
                    >
                      <Icon name="sparkles" size={15} />
                      Express Setup (Recommended)
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => {
                        setMode('custom')
                        setStep('core')
                      }}
                      disabled={scanning || busy !== null}
                      data-testid="setup-custom-start"
                    >
                      Custom Setup (Step-by-Step)
                    </button>
                  </div>
                )}
              </>
            ) : step === 'core' ? (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 2 of 6</p>
                    <h2>Core CLI tools</h2>
                    <p>
                      Git is required for version control, project history, and cloning repos.
                      GitHub CLI is optional for publishing and pull requests.
                    </p>
                  </div>
                </header>

                <section className="setup-card" data-testid="setup-card-git">
                  <div className="setup-card__head">
                    <div>
                      <h3>Git (Required)</h3>
                      <p>{gitTool?.message ?? 'Git is ready for source control and cloning.'}</p>
                    </div>
                    <StatusPill tone={toolTone(gitTool)} dot>
                      {toolStatusLabel(gitTool)}
                    </StatusPill>
                  </div>
                  {gitTool?.path ? (
                    <div className="setup-card__meta">
                      {gitTool.version ? <span>v{gitTool.version}</span> : null}
                      <span>Source: {gitTool.source}</span>
                      <code>{gitTool.path}</code>
                    </div>
                  ) : null}
                  {mode === 'custom' && gitTool?.status !== 'ready' ? (
                    <div className="setup-options-row">
                      <label
                        className={`setup-radio-chip ${gitMethod === 'managed-mingit' ? 'is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="git-method"
                          checked={gitMethod === 'managed-mingit'}
                          onChange={() => setGitMethod('managed-mingit')}
                        />
                        Portable MinGit (No admin prompt)
                      </label>
                      {machine?.wingetAvailable ? (
                        <label
                          className={`setup-radio-chip ${gitMethod === 'winget' ? 'is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name="git-method"
                            checked={gitMethod === 'winget'}
                            onChange={() => setGitMethod('winget')}
                          />
                          System Git via winget
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="setup-card__actions">
                    {gitTool?.status !== 'ready' ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => void handleInstallGit()}
                        disabled={busy !== null}
                        data-testid="setup-install-git"
                      >
                        <Icon name="arrowDown" size={14} />
                        {busy === 'git' ? 'Installing Git…' : 'Install Git'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void runScan(true)}
                      disabled={busy !== null}
                    >
                      Re-check
                    </button>
                  </div>
                </section>

                <section className="setup-card" data-testid="setup-card-gh">
                  <div className="setup-card__head">
                    <div>
                      <h3>GitHub CLI (Optional)</h3>
                      <p>
                        {ghTool?.message ?? 'GitHub CLI is installed.'}{' '}
                        Built-in GitHub sign-in works in the Git tab without installing{' '}
                        <code>gh</code>.
                      </p>
                    </div>
                    <StatusPill tone={toolTone(ghTool)} dot>
                      {toolStatusLabel(ghTool)}
                    </StatusPill>
                  </div>
                  {ghTool?.path ? (
                    <div className="setup-card__meta">
                      {ghTool.version ? <span>v{ghTool.version}</span> : null}
                      <code>{ghTool.path}</code>
                    </div>
                  ) : null}
                  {mode === 'custom' && ghTool?.status !== 'ready' ? (
                    <div className="setup-options-row">
                      <label
                        className={`setup-radio-chip ${ghMethod === 'managed-zip' ? 'is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="gh-method"
                          checked={ghMethod === 'managed-zip'}
                          onChange={() => setGhMethod('managed-zip')}
                        />
                        Portable zip in Placewright
                      </label>
                      {machine?.wingetAvailable ? (
                        <label
                          className={`setup-radio-chip ${ghMethod === 'winget' ? 'is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name="gh-method"
                            checked={ghMethod === 'winget'}
                            onChange={() => setGhMethod('winget')}
                          />
                          Install via winget
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="setup-card__actions">
                    {ghTool?.status !== 'ready' ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleInstallGh()}
                        disabled={busy !== null}
                        data-testid="setup-install-gh"
                      >
                        <Icon name="arrowDown" size={14} />
                        {busy === 'gh' ? 'Installing gh…' : 'Install GitHub CLI'}
                      </button>
                    ) : null}
                  </div>
                </section>
              </>
            ) : step === 'toolchain' ? (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 3 of 6</p>
                    <h2>Roblox toolchain (Rokit)</h2>
                    <p>
                      Rokit installs pinned Roblox development tools once into your cache so every
                      project initializes almost instantaneously.
                    </p>
                  </div>
                </header>

                <section className="setup-card" data-testid="setup-card-rokit">
                  <div className="setup-card__head">
                    <div>
                      <h3>Rokit toolchain manager</h3>
                      <p>{rokitTool?.message ?? 'Rokit is ready.'}</p>
                    </div>
                    <StatusPill tone={toolTone(rokitTool)} dot>
                      {toolStatusLabel(rokitTool)}
                    </StatusPill>
                  </div>
                  {rokitTool?.path ? (
                    <div className="setup-card__meta">
                      {rokitTool.version ? <span>v{rokitTool.version}</span> : null}
                      <code>{rokitTool.path}</code>
                    </div>
                  ) : null}
                  {mode === 'custom' && rokitTool?.status !== 'ready' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {machine?.wingetAvailable ? (
                        <div className="setup-options-row">
                          <label
                            className={`setup-radio-chip ${rokitMethod === 'managed-zip' ? 'is-selected' : ''}`}
                          >
                            <input
                              type="radio"
                              name="rokit-method"
                              checked={rokitMethod === 'managed-zip'}
                              onChange={() => setRokitMethod('managed-zip')}
                            />
                            Official zip + self-install
                          </label>
                          <label
                            className={`setup-radio-chip ${rokitMethod === 'winget' ? 'is-selected' : ''}`}
                          >
                            <input
                              type="radio"
                              name="rokit-method"
                              checked={rokitMethod === 'winget'}
                              onChange={() => setRokitMethod('winget')}
                            />
                            Install via winget (Rojo.Rokit)
                          </label>
                        </div>
                      ) : null}
                      <div className="setup-field">
                        <label htmlFor="setup-rokit-home">Custom ROKIT_HOME (optional)</label>
                        <input
                          id="setup-rokit-home"
                          type="text"
                          value={rokitHome}
                          onChange={(e) => setRokitHome(e.target.value)}
                          placeholder="Leave blank for default (~/.rokit)"
                        />
                      </div>
                    </div>
                  ) : null}
                  <div className="setup-card__actions">
                    {rokitTool?.status !== 'ready' ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => void handleInstallRokit()}
                        disabled={busy !== null}
                        data-testid="setup-install-rokit"
                      >
                        <Icon name="arrowDown" size={14} />
                        {busy === 'rokit' ? 'Installing Rokit…' : 'Install Rokit'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void runScan(true)}
                      disabled={busy !== null}
                    >
                      Re-check
                    </button>
                  </div>
                </section>

                <section className="setup-card">
                  <div className="setup-card__head">
                    <div>
                      <h3>Global Roblox tools</h3>
                      <p>Select the pinned tools to trust and install via Rokit.</p>
                    </div>
                  </div>
                  <div className="setup-check-list">
                    {SETUP_ROKIT_TOOL_IDS.map((id) => {
                      const info = ROKIT_TOOL_LABELS[id]
                      const check = toolById.get(id)
                      const ready = check?.status === 'ready'
                      return (
                        <label key={id} className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={ready || selectedRokitTools[id]}
                            disabled={ready || info.required || busy !== null}
                            onChange={(e) =>
                              setSelectedRokitTools((prev) => ({
                                ...prev,
                                [id]: e.target.checked
                              }))
                            }
                          />
                          <div className="setup-check-row__body">
                            <div className="setup-check-row__title">
                              <strong>{info.name}</strong>
                              {check?.pinned ? <code>{check.pinned}</code> : null}
                              <StatusPill tone={toolTone(check)} dot>
                                {toolStatusLabel(check)}
                              </StatusPill>
                            </div>
                            <span>{info.desc}</span>
                          </div>
                        </label>
                      )
                    })}
                  </div>

                  <label className="setup-check-row">
                    <input
                      type="checkbox"
                      checked={rokitTrustApproved}
                      onChange={(e) => setRokitTrustApproved(e.target.checked)}
                      data-testid="setup-trust-rokit"
                    />
                    <div className="setup-check-row__body">
                      <div className="setup-check-row__title">
                        <strong>I trust these official Rokit repositories</strong>
                      </div>
                      <span>
                        Rokit requires explicit approval before downloading and executing tools from
                        GitHub releases.
                      </span>
                    </div>
                  </label>

                  <div className="setup-card__actions">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      disabled={
                        busy !== null ||
                        rokitTool?.status !== 'ready' ||
                        !rokitTrustApproved
                      }
                      onClick={() => {
                        const toolsToInstall = SETUP_ROKIT_TOOL_IDS.filter(
                          (id) =>
                            toolById.get(id)?.status !== 'ready' &&
                            (ROKIT_TOOL_LABELS[id].required || selectedRokitTools[id])
                        )
                        void handleInstallRokitTools(toolsToInstall, rokitTrustApproved)
                      }}
                      data-testid="setup-install-rokit-tools"
                    >
                      <Icon name="terminal" size={14} />
                      {busy === 'rokit-tools' ? 'Installing tools…' : 'Install selected tools'}
                    </button>
                  </div>
                </section>
              </>
            ) : step === 'studio' ? (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 4 of 6</p>
                    <h2>Roblox Studio &amp; Rojo plugin</h2>
                    <p>
                      Roblox Studio runs its own installer outside Placewright. Once installed,
                      Placewright detects StudioMCP.exe automatically. You can also skip this step
                      for now — Studio features stay gated until ready.
                    </p>
                  </div>
                </header>

                {studioMessage ? (
                  <div className="notice notice--info" role="status">
                    <Icon name="info" size={16} />
                    <span>{studioMessage}</span>
                  </div>
                ) : null}

                <section className="setup-card" data-testid="setup-card-studio">
                  <div className="setup-card__head">
                    <div>
                      <h3>Roblox Studio + StudioMCP</h3>
                      <p>{studioTool?.message ?? 'Roblox Studio and StudioMCP.exe are ready.'}</p>
                    </div>
                    <StatusPill tone={toolTone(studioTool)} dot>
                      {toolStatusLabel(studioTool)}
                    </StatusPill>
                  </div>
                  {studioTool?.path ? (
                    <div className="setup-card__meta">
                      <code>{studioTool.path}</code>
                    </div>
                  ) : null}
                  <div className="setup-card__actions">
                    {studioTool?.status !== 'ready' ? (
                      <>
                        {machine?.wingetAvailable ? (
                          <button
                            type="button"
                            className="btn btn--primary btn--small"
                            onClick={() => void handleLaunchStudio('winget')}
                            disabled={busy !== null}
                            data-testid="setup-studio-winget"
                          >
                            <Icon name="arrowDown" size={14} />
                            {busy === 'studio'
                              ? 'Installing Roblox Studio…'
                              : 'Install Roblox Studio (winget)'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={`btn ${machine?.wingetAvailable ? 'btn--secondary' : 'btn--primary'} btn--small`}
                          onClick={() => void handleLaunchStudio('download-and-run')}
                          disabled={busy !== null}
                          data-testid="setup-studio-download"
                        >
                          <Icon name="arrowDown" size={14} />
                          Download &amp; Run Installer
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() => void handleLaunchStudio('open-browser')}
                          disabled={busy !== null}
                        >
                          <Icon name="external" size={14} />
                          Open Creator Hub
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void runScan(true)}
                      disabled={busy !== null}
                    >
                      Re-check
                    </button>
                    {studioPolling ? (
                      <span className="setup-polling">
                        <span className="spinner" aria-hidden="true" />
                        Waiting for Roblox Studio…
                      </span>
                    ) : null}
                  </div>
                </section>

                <section className="setup-card" data-testid="setup-card-rojo-plugin">
                  <div className="setup-card__head">
                    <div>
                      <h3>Rojo Studio plugin</h3>
                      <p>
                        {rojoPluginTool?.message ??
                          'Rojo Studio plugin is installed and ready for live sync.'}
                      </p>
                    </div>
                    <StatusPill tone={toolTone(rojoPluginTool)} dot>
                      {toolStatusLabel(rojoPluginTool)}
                    </StatusPill>
                  </div>
                  {rojoPluginTool?.path ? (
                    <div className="setup-card__meta">
                      <code>{rojoPluginTool.path}</code>
                    </div>
                  ) : null}
                  <div className="setup-card__actions">
                    {rojoPluginTool?.status !== 'ready' ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => void handleInstallRojoPlugin()}
                        disabled={busy !== null || toolById.get('rojo')?.status !== 'ready'}
                        title={
                          toolById.get('rojo')?.status !== 'ready'
                            ? 'Install Rojo in Step 3 first'
                            : 'Run rojo plugin install'
                        }
                        data-testid="setup-install-rojo-plugin"
                      >
                        <Icon name="plug" size={14} />
                        {busy === 'rojo-plugin' ? 'Installing plugin…' : 'Install Rojo Plugin'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void window.placewright.setup.openPluginsFolder()}
                      disabled={busy !== null}
                    >
                      <Icon name="folder" size={14} />
                      Open Plugins folder
                    </button>
                  </div>
                  {machine?.rojoPlugin.hasDuplicateCloudPlugin ? (
                    <div className="notice notice--warning" role="status">
                      <Icon name="alert" size={15} />
                      <span>
                        Duplicate Creator Store Rojo plugin detected. Disable it in Roblox Studio
                        → Plugins → Manage Plugins so only the CLI-matching local plugin runs.
                      </span>
                    </div>
                  ) : null}
                </section>

                <section className="setup-card" data-testid="studio-vfs-helper-card">
                  <div className="setup-card__head">
                    <div>
                      <h3>Local File Access Helper</h3>
                      <p>
                        In Roblox Studio → Assistant Settings → MCP Permissions → Local file
                        access, add your parent projects folder once so all child projects are
                        automatically covered for keyless uploads.
                      </p>
                    </div>
                    <StatusPill
                      tone={vfsGrants?.defaultDirApproved ? 'success' : 'warning'}
                      dot
                    >
                      {vfsGrants?.defaultDirApproved ? 'Approved' : 'Action needed'}
                    </StatusPill>
                  </div>
                  <div className="setup-card__meta">
                    <code>{vfsGrants?.defaultProjectsDir ?? (defaultProjectsDir || '—')}</code>
                  </div>
                  <div className="setup-card__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      disabled={!vfsGrants?.defaultProjectsDir && !defaultProjectsDir}
                      onClick={() => {
                        const target = vfsGrants?.defaultProjectsDir || defaultProjectsDir
                        if (!target) return
                        void navigator.clipboard
                          ?.writeText(target)
                          .then(() => {
                            setVfsCopied(true)
                            window.setTimeout(() => setVfsCopied(false), 2000)
                          })
                          .catch(() => undefined)
                      }}
                    >
                      <Icon name={vfsCopied ? 'check' : 'file'} size={14} />
                      {vfsCopied ? 'Copied path' : 'Copy Projects Folder Path'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void loadVfsGrants()}
                    >
                      <Icon name="refresh" size={14} />
                      Refresh
                    </button>
                  </div>
                </section>
              </>
            ) : step === 'agent' ? (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 5 of 6</p>
                    <h2>AI agent (BYO ACP)</h2>
                    <p>
                      Placewright automatically detects ACP-compatible agents installed on your
                      machine (Antigravity (agy), DeepSeek Harness, omp, Claude Code ACP, Codex
                      ACP, OpenCode, Pi ACP, Grok, Gemini CLI, and custom launchers). Pick your
                      active agent, test the handshake, or skip for now.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void runScan(true)}
                    disabled={scanning || busy !== null}
                  >
                    <Icon name="refresh" size={14} />
                    Re-check
                  </button>
                </header>

                <section className="setup-card">
                  <div className="setup-check-list" role="radiogroup" aria-label="AI agents">
                    {agentList.map((candidate) => {
                      const info = AGENT_PROVIDER_INFO[candidate.id]
                      const selected = candidate.id === activeAgentId
                      return (
                        <label
                          key={candidate.id}
                          className="setup-check-row"
                          data-testid={`setup-agent-${candidate.id}`}
                        >
                          <input
                            type="radio"
                            name="setup-active-agent"
                            checked={selected}
                            onChange={() => void onSelectAgent(candidate.id)}
                          />
                          <div className="setup-check-row__body">
                            <div className="setup-check-row__title">
                              <strong>{candidate.name}</strong>
                              <StatusPill tone={agentStatusTone(candidate.status)} dot>
                                {agentStatusLabel(candidate.status)}
                              </StatusPill>
                            </div>
                            <span>{info?.description ?? 'ACP coding agent'}</span>
                            {candidate.commandPath ? <code>{candidate.commandPath}</code> : null}
                          </div>
                        </label>
                      )
                    })}
                  </div>

                  <div className="setup-field">
                    <label htmlFor="setup-agent-override">
                      Custom launcher path for {activeAgentDetection?.name ?? activeAgentId}
                    </label>
                    <div className="setup-field__row">
                      <input
                        id="setup-agent-override"
                        type="text"
                        value={overridePath}
                        onChange={(e) => setOverridePath(e.target.value)}
                        placeholder="Optional path to launcher binary or install directory"
                      />
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleBrowseAgentOverride()}
                        disabled={busy !== null}
                      >
                        Browse…
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleSaveAgentOverride()}
                        disabled={busy !== null}
                      >
                        Save
                      </button>
                    </div>
                  </div>

                  <div className="notice notice--info" role="status">
                    <Icon name="sparkles" size={16} />
                    <span>
                      No CLI agent installed yet? Open <strong>Agent &amp; Settings</strong> after
                      setup to use the <strong>Built-in API Agent</strong> (just paste an API key)
                      or install popular agents (omp, OpenCode, Claude Code ACP, Codex ACP, Pi ACP,
                      Grok, Gemini CLI) in 1 click.
                    </span>
                  </div>

                  <div className="setup-card__actions">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handleProbeAgent()}
                      disabled={busy !== null || activeAgentDetection?.status !== 'ready'}
                      data-testid="setup-probe-agent"
                    >
                      <Icon name="plug" size={14} />
                      {busy === 'probe' ? 'Testing ACP…' : 'Test ACP connection'}
                    </button>
                  </div>

                  {probeError ? (
                    <div className="notice notice--danger" role="alert">
                      <Icon name="alert" size={16} />
                      <span>{probeError}</span>
                    </div>
                  ) : null}
                  {probeResult ? (
                    <div
                      className={`notice ${probeResult.ok ? 'notice--info' : 'notice--danger'}`}
                      data-testid="setup-probe-result"
                    >
                      <Icon name={probeResult.ok ? 'check' : 'alert'} size={16} />
                      <span>
                        {probeResult.ok
                          ? `Connected to ${probeResult.agentName ?? activeAgentId} (ACP v${probeResult.protocolVersion ?? '?'}) in ${probeResult.durationMs}ms.`
                          : (probeResult.error ?? 'ACP probe failed.')}
                      </span>
                    </div>
                  ) : null}
                </section>
              </>
            ) : (
              <>
                <header className="setup-step-head">
                  <div>
                    <p className="eyebrow">Step 6 of 6</p>
                    <h2>Create or open your Roblox project</h2>
                    <p>
                      Placewright automatically initializes rokit.toml, default.project.json,
                      AGENTS.md, and starter configs so you can immediately start chatting with AI.
                    </p>
                  </div>
                </header>

                <div className="setup-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={projectTab === 'create'}
                    className={projectTab === 'create' ? 'is-active' : ''}
                    onClick={() => setProjectTab('create')}
                    data-testid="setup-project-tab-create"
                  >
                    Create new project
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={projectTab === 'open'}
                    className={projectTab === 'open' ? 'is-active' : ''}
                    onClick={() => setProjectTab('open')}
                    data-testid="setup-project-tab-open"
                  >
                    Open existing folder
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={projectTab === 'clone'}
                    className={projectTab === 'clone' ? 'is-active' : ''}
                    onClick={() => setProjectTab('clone')}
                    data-testid="setup-project-tab-clone"
                  >
                    Clone repo
                  </button>
                </div>

                {projectTab === 'create' ? (
                  <section className="setup-card">
                    <div className="setup-field">
                      <label htmlFor="setup-project-name">Project name</label>
                      <input
                        id="setup-project-name"
                        type="text"
                        value={projectName}
                        onChange={(e) => setProjectName(e.target.value)}
                        data-testid="setup-project-name"
                      />
                    </div>
                    <div className="setup-field">
                      <label htmlFor="setup-project-parent">Parent folder</label>
                      <div className="setup-field__row">
                        <input
                          id="setup-project-parent"
                          type="text"
                          value={parentDir}
                          onChange={(e) => setParentDir(e.target.value)}
                          placeholder={defaultProjectsDir}
                          data-testid="setup-project-parent"
                        />
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() => void handlePickParentDir()}
                          disabled={busy !== null}
                        >
                          Browse…
                        </button>
                      </div>
                    </div>
                    {mode === 'custom' ? (
                      <div className="setup-check-list">
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={createTools.selene}
                            onChange={(e) =>
                              setCreateTools((prev) => ({ ...prev, selene: e.target.checked }))
                            }
                          />
                          <div className="setup-check-row__body">
                            <strong>Include Selene config</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={createTools.stylua}
                            onChange={(e) =>
                              setCreateTools((prev) => ({ ...prev, stylua: e.target.checked }))
                            }
                          />
                          <div className="setup-check-row__body">
                            <strong>Include StyLua config</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={createTools.lune}
                            onChange={(e) =>
                              setCreateTools((prev) => ({ ...prev, lune: e.target.checked }))
                            }
                          />
                          <div className="setup-check-row__body">
                            <strong>Include Lune scripts</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={createGitInit && gitTool?.status === 'ready'}
                            disabled={gitTool?.status !== 'ready'}
                            onChange={(e) => setCreateGitInit(e.target.checked)}
                          />
                          <div className="setup-check-row__body">
                            <strong>Initialize local Git repository</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={createRunRokit && rokitTool?.status === 'ready'}
                            disabled={rokitTool?.status !== 'ready'}
                            onChange={(e) => setCreateRunRokit(e.target.checked)}
                          />
                          <div className="setup-check-row__body">
                            <strong>Run rokit install &amp; Rojo build check</strong>
                          </div>
                        </label>
                      </div>
                    ) : null}
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void handleCreateProject()}
                        disabled={busy !== null || !projectName.trim()}
                        data-testid="setup-project-create"
                      >
                        <Icon name="folderPlus" size={15} />
                        {busy === 'create-project' ? 'Creating project…' : 'Create project'}
                      </button>
                    </div>
                  </section>
                ) : projectTab === 'open' ? (
                  <section className="setup-card">
                    <p style={{ margin: 0, color: 'var(--text-soft)', fontSize: '12.5px' }}>
                      Open an existing folder. Placewright will scan for missing Roblox config files
                      and offer non-destructive initialization without overwriting anything you
                      already have.
                    </p>
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void handleOpenExistingProject()}
                        disabled={busy !== null}
                        data-testid="setup-project-open-existing"
                      >
                        <Icon name="folder" size={15} />
                        {busy === 'open-project' ? 'Opening…' : 'Choose folder…'}
                      </button>
                    </div>
                  </section>
                ) : (
                  <section className="setup-card">
                    <div className="setup-field">
                      <label htmlFor="setup-clone-url">Git repository URL</label>
                      <input
                        id="setup-clone-url"
                        type="text"
                        value={cloneUrl}
                        onChange={(e) => setCloneUrl(e.target.value)}
                        placeholder="https://github.com/owner/repo.git"
                      />
                    </div>
                    <div className="setup-field">
                      <label htmlFor="setup-clone-folder">Folder name (optional)</label>
                      <input
                        id="setup-clone-folder"
                        type="text"
                        value={cloneFolderName}
                        onChange={(e) => setCloneFolderName(e.target.value)}
                        placeholder="Defaults to repo name"
                      />
                    </div>
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void handleCloneProject()}
                        disabled={busy !== null || !cloneUrl.trim() || gitTool?.status !== 'ready'}
                      >
                        <Icon name="git" size={15} />
                        {busy === 'clone-project' ? 'Cloning…' : 'Clone & inspect'}
                      </button>
                    </div>
                  </section>
                )}

                {inspection && inspection.files.some((f) => !f.exists) ? (
                  <section className="setup-card" data-testid="setup-project-init">
                    <div className="setup-card__head">
                      <div>
                        <h3>Auto-initialize missing Roblox files</h3>
                        <p>
                          Found missing files in <code>{inspection.projectPath}</code>. Existing
                          files are never overwritten.
                        </p>
                      </div>
                      <StatusPill tone={inspection.needsInit ? 'warning' : 'success'} dot>
                        {inspection.needsInit ? 'Recommended' : 'Optional'}
                      </StatusPill>
                    </div>
                    {mode === 'custom' ? (
                      <>
                        <div className="setup-check-list">
                          {inspection.files
                            .filter((item) => !item.exists)
                            .map((item) => (
                              <label key={item.id} className="setup-check-row">
                                <input
                                  type="checkbox"
                                  checked={Boolean(initSelectedFiles[item.id])}
                                  onChange={(e) =>
                                    setInitSelectedFiles((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.checked
                                    }))
                                  }
                                />
                                <div className="setup-check-row__body">
                                  <div className="setup-check-row__title">
                                    <strong>{item.label}</strong>
                                    <code>{item.relativePath}</code>
                                  </div>
                                  <span>{item.description}</span>
                                </div>
                              </label>
                            ))}
                        </div>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={initGit}
                            disabled={inspection.isGitRepo || gitTool?.status !== 'ready'}
                            onChange={(e) => setInitGit(e.target.checked)}
                          />
                          <div className="setup-check-row__body">
                            <strong>Initialize local Git repository</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={initRunRokit}
                            disabled={rokitTool?.status !== 'ready'}
                            onChange={(e) => setInitRunRokit(e.target.checked)}
                          />
                          <div className="setup-check-row__body">
                            <strong>Run rokit install after initializing</strong>
                          </div>
                        </label>
                        <label className="setup-check-row">
                          <input
                            type="checkbox"
                            checked={initTrustRepos}
                            disabled={!initRunRokit}
                            onChange={(e) => setInitTrustRepos(e.target.checked)}
                          />
                          <div className="setup-check-row__body">
                            <strong>Trust pinned Rokit repositories</strong>
                          </div>
                        </label>
                      </>
                    ) : null}
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => void handleInitializeProject(mode === 'express')}
                        disabled={busy !== null}
                        data-testid="setup-project-init-run"
                      >
                        <Icon name="sparkles" size={14} />
                        {busy === 'init-project'
                          ? 'Initializing…'
                          : mode === 'express'
                            ? 'Initialize recommended files'
                            : 'Initialize selected files'}
                      </button>
                    </div>
                  </section>
                ) : null}

                {initResult ? (
                  <div className="notice notice--info" data-testid="setup-project-init-result">
                    <Icon name="check" size={16} />
                    <span>
                      Created {initResult.createdFiles.length} file(s); skipped{' '}
                      {initResult.skippedExisting.length} existing file(s).
                    </span>
                  </div>
                ) : null}

                {readyProject ? (
                  <section className="setup-card" data-testid="setup-project-ready">
                    <div className="setup-card__head">
                      <div>
                        <h3>Ready: {readyProject.name}</h3>
                        <p>
                          <code>{readyProject.path}</code>
                        </p>
                      </div>
                      <StatusPill tone="success" dot>
                        Active
                      </StatusPill>
                    </div>
                    <div className="setup-card__actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void handleFinish(true)}
                        disabled={busy !== null}
                        data-testid="setup-finish-chat"
                      >
                        <Icon name="message" size={15} />
                        Start chatting with AI
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => void handleFinish(false)}
                        disabled={busy !== null}
                      >
                        Go to Projects
                      </button>
                    </div>
                  </section>
                ) : null}
              </>
            )}

            <footer className="setup-step-nav">
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={goPrev}
                disabled={currentIndex === 0 || busy !== null}
              >
                <Icon name="chevronLeft" size={14} />
                Back
              </button>
              <div className="setup-step-nav__right">
                {step !== 'project' ? (
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={goNext}
                    disabled={busy !== null}
                    data-testid="setup-next-step"
                  >
                    {step === 'studio' || step === 'agent' ? 'Skip / Next' : 'Next'}
                    <Icon name="chevronRight" size={14} />
                  </button>
                ) : null}
              </div>
            </footer>
          </div>
        </main>
      </div>

      {progress || logs.length > 0 ? (
        <div className="setup-drawer" data-testid="setup-progress-drawer">
          <div className="setup-drawer__bar">
            <div className="setup-drawer__status">
              <strong>{progress?.toolId ?? 'setup'}</strong>
              <span>{progress?.message ?? 'Ready'}</span>
              {progress &&
              (progress.phase === 'downloading' ||
                progress.phase === 'extracting' ||
                progress.phase === 'installing' ||
                progress.phase === 'verifying' ||
                progress.phase === 'verifying-install') ? (
                <div className="setup-drawer__progress" aria-hidden="true">
                  <div
                    className={`setup-drawer__progress-fill ${
                      progress.percent === null ? 'is-indeterminate' : ''
                    }`}
                    style={
                      progress.percent !== null ? { width: `${progress.percent}%` } : undefined
                    }
                  />
                </div>
              ) : null}
            </div>
            <div className="setup-drawer__actions">
              {busy !== null &&
              progress &&
              progress.phase !== 'completed' &&
              progress.phase !== 'failed' &&
              progress.phase !== 'cancelled' ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => void handleCancelInstall()}
                  data-testid="setup-cancel-install"
                >
                  Cancel
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => setDrawerOpen((open) => !open)}
              >
                {drawerOpen ? 'Hide log' : 'Show log'}
              </button>
            </div>
          </div>
          {drawerOpen && logs.length > 0 ? (
            <div className="setup-drawer__logs">
              {logs.map((line, idx) => (
                <div key={`${idx}-${line.slice(0, 16)}`}>{line}</div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
