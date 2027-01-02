import { useEffect, useRef, useState } from 'react'
import {
  AGENT_IDS,
  AGENT_PROVIDER_INFO,
  DIRECT_API_PROVIDERS,
  type AcpProbeResult,
  type AgentDetection,
  type AgentFeature,
  type AgentId,
  type AgentInstallProgressEvent,
  type AppInfo,
  type AppPreferencesUpdate,
  type AppUpdateStatus,
  type ChatPermissionMode,
  type DirectApiProviderId,
  type DirectApiStatus,
  type FeatureAgentConfig,
  type InstallableAgentSummary,
  type McpServerView,
  type Project,
  type RobloxCreatorType,
  type RobloxOpenCloudStatus,
  type Settings,
  type StartupView,
  type ThemePreference,
  type UiDensity
} from '@shared/contracts'
import { AgentModelPicker, EffortSelect, ModelSelect } from './AgentModelPicker'
import { Icon } from './Icon'
import { InfoTip } from './InfoTip'
import { McpServersSection } from './McpServersSection'
import { StatusPill } from './StatusPill'
import type { SettingsTab } from './TopTabBar'
import {
  agentSourceLabel,
  agentStatusLabel,
  agentStatusTone
} from '../lib/format'
import '../styles/views-quiet-studio.css'

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents' },
  { id: 'integrations', label: 'MCP & Cloud' },
  { id: 'updates', label: 'Updates' }
]

const PERMISSION_LABELS: Record<ChatPermissionMode, string> = {
  ask: 'Ask every time',
  'auto-read': 'Auto-approve reads',
  'auto-edit': 'Auto-approve workspace edits',
  'full-auto': 'Allow all (Autonomous)'
}

interface SettingsViewProps {
  initialTab?: SettingsTab
  settings: Settings | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  activeAgent: AgentDetection | null
  appInfo: AppInfo | null
  activeProject: Project | null
  overrideInput: string
  probeResult: AcpProbeResult | null
  probeError: string | null
  busyAction: string | null
  onOverrideInputChange: (value: string) => void
  onSaveOverride: (launcherPath: string) => void
  onSelectAgent: (agentId: AgentId) => void
  onRefreshAgent: () => void
  onProbe: () => void
  onUpdatePreferences: (patch: AppPreferencesUpdate) => void
  onSetDefaultAgentModel?: (agentId: AgentId, modelId: string | null) => void
  onSetDefaultAgentEffort?: (agentId: AgentId, effort: string | null) => void
  onSetDefaultAgentPermission?: (agentId: AgentId, mode: ChatPermissionMode | null) => void
  onSetFeatureAgent?: (feature: AgentFeature, config: FeatureAgentConfig) => void
  onSetDesktopNotifications?: (enabled: boolean) => void
  updateStatus?: AppUpdateStatus | null
  onSetAutoCheckUpdates?: (enabled: boolean) => void
  onCheckForUpdates?: () => void
  onDownloadUpdate?: () => void
  onInstallUpdate?: () => void
  mcpServers?: McpServerView[]
  onRefreshMcp?: (refresh?: boolean) => Promise<void>
  onOpenSetupWizard?: () => void
  onAgentsChanged?: () => Promise<void>
  onTabChange?: (tab: SettingsTab) => void
}

function updatePhaseMeta(phase: AppUpdateStatus['phase'] | undefined): {
  label: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
} {
  switch (phase) {
    case 'checking':
      return { label: 'Checking…', tone: 'neutral' }
    case 'available':
      return { label: 'Update available', tone: 'accent' }
    case 'not-available':
      return { label: 'Up to date', tone: 'success' }
    case 'downloading':
      return { label: 'Downloading', tone: 'accent' }
    case 'downloaded':
      return { label: 'Ready to install', tone: 'success' }
    case 'error':
      return { label: 'Error', tone: 'danger' }
    case 'disabled':
      return { label: 'Unavailable', tone: 'warning' }
    case 'idle':
    default:
      return { label: 'Idle', tone: 'neutral' }
  }
}

export function SettingsView({
  initialTab = 'general',
  settings,
  agents,
  activeAgentId,
  activeAgent,
  appInfo,
  activeProject,
  overrideInput,
  probeResult,
  probeError,
  busyAction,
  onOverrideInputChange,
  onSaveOverride,
  onSelectAgent,
  onRefreshAgent,
  onProbe,
  onUpdatePreferences,
  onSetDefaultAgentModel,
  onSetDefaultAgentEffort,
  onSetDefaultAgentPermission,
  onSetFeatureAgent,
  onSetDesktopNotifications,
  updateStatus,
  onSetAutoCheckUpdates,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  mcpServers = [],
  onRefreshMcp,
  onOpenSetupWizard,
  onAgentsChanged,
  onTabChange
}: SettingsViewProps): React.JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const refreshing = busyAction === 'agent-refresh'
  const saving = busyAction === 'save-override'
  const probing = busyAction === 'probe'
  const busy = busyAction !== null
  const activeProviderInfo = AGENT_PROVIDER_INFO[activeAgentId] ?? {
    name: activeAgent?.name ?? activeAgentId,
    description: activeAgent?.description ?? 'ACP agent installed on your PC'
  }
  const savedOverridePath = settings?.agentOverridePaths[activeAgentId] ?? ''
  const overrideDirty = overrideInput.trim() !== savedOverridePath
  const probeCwd = activeProject?.exists ? activeProject.path : (appInfo?.userDataPath ?? '—')
  const probeDisabled = probing || busy || activeAgent?.status !== 'ready'
  const isOmp = activeAgentId === AGENT_IDS.omp
  const activeAgentName = activeAgent?.name ?? activeProviderInfo.name
  const defaultPermissionMode: ChatPermissionMode = settings?.defaultPermissionMode ?? 'ask'
  const themeMode: ThemePreference = settings?.themeMode ?? 'dark'
  const uiDensity: UiDensity = settings?.uiDensity ?? 'comfortable'
  const editorFontSize = settings?.editorFontSize ?? 13
  const rawStartupView: StartupView = settings?.startupView ?? 'projects'
  const startupView: StartupView =
    rawStartupView === 'chat' || rawStartupView === 'code' || rawStartupView === 'studio'
      ? 'workspace'
      : rawStartupView
  const notificationsEnabled = settings?.desktopNotifications ?? true
  const autoCheckUpdatesEnabled =
    settings?.autoCheckUpdates ?? updateStatus?.autoCheckEnabled ?? true
  const updateSupported = updateStatus?.supported ?? false
  const updatePhase = updateStatus?.phase
  const updateBadge = updatePhaseMeta(updatePhase)
  const checkUpdatesDisabled =
    !updateSupported || updatePhase === 'checking' || updatePhase === 'downloading' || busy

  const [browsing, setBrowsing] = useState(false)
  const [browseError, setBrowseError] = useState<string | null>(null)
  const [defaultProjectsDir, setDefaultProjectsDir] = useState('')
  const [pickingDefaultDir, setPickingDefaultDir] = useState(false)
  const [openCloudStatus, setOpenCloudStatus] = useState<RobloxOpenCloudStatus | null>(null)
  const [ocCreatorType, setOcCreatorType] = useState<RobloxCreatorType>('user')
  const [ocCreatorId, setOcCreatorId] = useState('')
  const [ocApiKey, setOcApiKey] = useState('')
  const [ocSaving, setOcSaving] = useState(false)
  const [ocNotice, setOcNotice] = useState<string | null>(null)
  const [ocError, setOcError] = useState<string | null>(null)
  const [customFormOpen, setCustomFormOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customPath, setCustomPath] = useState('')
  const [customArgs, setCustomArgs] = useState('acp')
  const [customBusy, setCustomBusy] = useState(false)
  const [customError, setCustomError] = useState<string | null>(null)
  const [directApiStatus, setDirectApiStatus] = useState<DirectApiStatus | null>(null)
  const [daProvider, setDaProvider] = useState<DirectApiProviderId>('deepseek')
  const [daBaseUrl, setDaBaseUrl] = useState('')
  const [daCustomModel, setDaCustomModel] = useState('')
  const [daApiKey, setDaApiKey] = useState('')
  const [daSaving, setDaSaving] = useState(false)
  const [daNotice, setDaNotice] = useState<string | null>(null)
  const [daError, setDaError] = useState<string | null>(null)
  const [installableAgents, setInstallableAgents] = useState<InstallableAgentSummary[]>([])
  const [installingAgentId, setInstallingAgentId] = useState<AgentId | null>(null)
  const [installProgress, setInstallProgress] = useState<AgentInstallProgressEvent | null>(null)
  const [installNotice, setInstallNotice] = useState<string | null>(null)
  const [installError, setInstallError] = useState<string | null>(null)
  const activeAgentIdRef = useRef(activeAgentId)
  activeAgentIdRef.current = activeAgentId

  const sortedAgents = [...agents].sort((a, b) => {
    const aReady = a.status === 'ready' ? 0 : 1
    const bReady = b.status === 'ready' ? 0 : 1
    if (aReady !== bReady) return aReady - bReady
    return a.name.localeCompare(b.name)
  })

  useEffect(() => {
    let cancelled = false
    void window.roblue.settings
      .getDirectApi()
      .then((res) => {
        if (!cancelled && res.ok) {
          setDirectApiStatus(res.value)
          setDaProvider(res.value.provider)
          setDaBaseUrl(res.value.baseUrl)
          setDaCustomModel(res.value.customModel)
        }
      })
      .catch(() => undefined)
    void window.roblue.agent
      .listInstallable()
      .then((res) => {
        if (!cancelled && res.ok) {
          setInstallableAgents(res.value)
        }
      })
      .catch(() => undefined)
    void window.roblue.settings
      .getRobloxOpenCloud()
      .then((res) => {
        if (!cancelled && res.ok) {
          setOpenCloudStatus(res.value)
          setOcCreatorType(res.value.creatorType)
          setOcCreatorId(res.value.creatorId)
        }
      })
      .catch(() => undefined)
    void window.roblue.setup
      .getDefaultProjectsDir()
      .then((res) => {
        if (!cancelled && res.ok) {
          setDefaultProjectsDir(res.value)
        }
      })
      .catch(() => undefined)
    const unsubscribe = window.roblue.agent.onInstallProgress((event) => {
      if (!cancelled) {
        setInstallProgress(event)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    setBrowsing(false)
    setBrowseError(null)
  }, [activeAgentId])

  async function refreshInstallableAgents(): Promise<void> {
    const res = await window.roblue.agent.listInstallable()
    if (res.ok) {
      setInstallableAgents(res.value)
    }
  }

  async function handleSaveDirectApi(clearKey = false): Promise<void> {
    if (daSaving) return
    setDaSaving(true)
    setDaNotice(null)
    setDaError(null)
    try {
      const res = await window.roblue.settings.setDirectApi({
        provider: daProvider,
        baseUrl: daBaseUrl,
        customModel: daCustomModel,
        ...(clearKey ? { clearApiKey: true } : daApiKey.trim() ? { apiKey: daApiKey.trim() } : {})
      })
      if (!res.ok) {
        setDaError(res.error)
        return
      }
      setDirectApiStatus(res.value)
      setDaApiKey('')
      setDaNotice(clearKey ? 'Cleared stored API key.' : 'Saved API key securely.')
      await onAgentsChanged?.()
    } catch (caught) {
      setDaError(caught instanceof Error ? caught.message : 'Could not save API settings.')
    } finally {
      setDaSaving(false)
    }
  }

  async function handleInstallAgent(agentId: AgentId): Promise<void> {
    if (installingAgentId) return
    setInstallingAgentId(agentId)
    setInstallNotice(null)
    setInstallError(null)
    setInstallProgress(null)
    try {
      const res = await window.roblue.agent.install(agentId)
      if (!res.ok) {
        setInstallError(res.error)
        return
      }
      if (res.value.ok) {
        setInstallNotice(res.value.message)
      } else {
        setInstallError(res.value.message)
      }
      await refreshInstallableAgents()
      await onAgentsChanged?.()
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : 'Agent install failed.')
    } finally {
      setInstallingAgentId(null)
    }
  }

  async function handleSaveOpenCloud(clearKey = false): Promise<void> {
    if (ocSaving) return
    setOcSaving(true)
    setOcNotice(null)
    setOcError(null)
    try {
      const res = await window.roblue.settings.setRobloxOpenCloud({
        creatorType: ocCreatorType,
        creatorId: ocCreatorId,
        ...(clearKey ? { clearApiKey: true } : ocApiKey.trim() ? { apiKey: ocApiKey.trim() } : {})
      })
      if (!res.ok) {
        setOcError(res.error)
        return
      }
      setOpenCloudStatus(res.value)
      setOcApiKey('')
      setOcNotice(clearKey ? 'Cleared API key.' : 'Saved Open Cloud credentials.')
    } catch (caught) {
      setOcError(caught instanceof Error ? caught.message : 'Could not save credentials.')
    } finally {
      setOcSaving(false)
    }
  }

  async function handlePickDefaultProjectsDir(): Promise<void> {
    if (pickingDefaultDir) return
    setPickingDefaultDir(true)
    try {
      const res = await window.roblue.setup.pickDefaultProjectsDir()
      if (res.ok && res.value) {
        setDefaultProjectsDir(res.value)
      }
    } finally {
      setPickingDefaultDir(false)
    }
  }

  async function handleAddCustomAgent(): Promise<void> {
    if (customBusy) return
    setCustomBusy(true)
    setCustomError(null)
    try {
      const parsedArgs = customArgs
        .split(/\s+/)
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
      const res = await window.roblue.agent.addCustom({
        name: customName,
        commandPath: customPath,
        args: parsedArgs
      })
      if (!res.ok) {
        setCustomError(res.error)
        return
      }
      setCustomName('')
      setCustomPath('')
      setCustomArgs('acp')
      setCustomFormOpen(false)
      await onAgentsChanged?.()
    } catch (caught) {
      setCustomError(caught instanceof Error ? caught.message : 'Could not add custom agent.')
    } finally {
      setCustomBusy(false)
    }
  }

  async function handleRemoveCustomAgent(agentId: AgentId): Promise<void> {
    if (customBusy) return
    setCustomBusy(true)
    setCustomError(null)
    try {
      const res = await window.roblue.agent.removeCustom(agentId)
      if (!res.ok) {
        setCustomError(res.error)
        return
      }
      await onAgentsChanged?.()
    } catch (caught) {
      setCustomError(caught instanceof Error ? caught.message : 'Could not remove custom agent.')
    } finally {
      setCustomBusy(false)
    }
  }

  async function handlePickCustomPath(): Promise<void> {
    const res = await window.roblue.settings.pickAgentOverride(AGENT_IDS.omp)
    if (res.ok && res.value) {
      setCustomPath(res.value)
    }
  }

  async function handleBrowseOverride(): Promise<void> {
    if (browsing || saving || busy) return
    const targetAgentId = activeAgentId
    setBrowseError(null)
    setBrowsing(true)
    try {
      const result = await window.roblue.settings.pickAgentOverride(targetAgentId)
      if (activeAgentIdRef.current !== targetAgentId) return
      if (!result.ok) {
        setBrowseError(result.error)
        return
      }
      if (result.value) {
        onOverrideInputChange(result.value)
      }
    } catch (caught) {
      if (activeAgentIdRef.current === targetAgentId) {
        setBrowseError(
          caught instanceof Error && caught.message
            ? caught.message
            : 'Could not open the file picker.'
        )
      }
    } finally {
      if (activeAgentIdRef.current === targetAgentId) {
        setBrowsing(false)
      }
    }
  }

  const activeProjectId = activeProject?.id ?? null

  return (
    <div className="view settings-view" data-testid="settings-view">
      <header className="page-header">
        <div>
          <h1>Settings</h1>
        </div>
        <div className="page-header__actions">
          {onOpenSetupWizard ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={onOpenSetupWizard}
              disabled={busy}
              data-testid="settings-open-setup-wizard"
            >
              <Icon name="sparkles" size={14} />
              Setup Wizard
            </button>
          ) : null}
          {tab === 'agents' ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => onRefreshAgent()}
              disabled={refreshing || busy}
            >
              <Icon name="refresh" size={14} />
              {refreshing ? 'Checking…' : 'Re-check'}
            </button>
          ) : null}
        </div>
      </header>

      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {SETTINGS_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-testid={`settings-tab-${item.id}`}
            className={`settings-tab ${tab === item.id ? 'is-active' : ''}`}
            onClick={() => {
              setTab(item.id)
              onTabChange?.(item.id)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'general' ? (
        <div className="settings-grid">
          <section
            className="card settings-card settings-card--wide"
            data-testid="app-settings-agents-card"
          >
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="cpu" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2 className="label-with-tip">
                  Default AI Agent &amp; Models
                  <InfoTip
                    text="Set a global default agent/model, or override it per feature (Chat, 3D Assets, Git AI Commit)."
                    label="Default agent details"
                    align="left"
                  />
                </h2>
                <p>Choose your default agent and model.</p>
              </div>
            </div>

            <div className="settings-grid-3">
              <div className="override-form">
                <label htmlFor="global-default-agent">Global agent</label>
                <select
                  id="global-default-agent"
                  data-testid="global-default-agent-select"
                  value={settings?.activeAgentId ?? ''}
                  disabled={!settings || busy || agents.length === 0}
                  onChange={(e) => onSelectAgent(e.target.value as AgentId)}
                  className="u-field-control--lg"
                >
                  {agents.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                      {candidate.status === 'ready' ? '' : ' (not ready)'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="override-form">
                <label>Global model</label>
                <ModelSelect
                  agentId={settings?.activeAgentId}
                  modelId={
                    settings?.activeAgentId
                      ? (settings.defaultModelByAgent?.[settings.activeAgentId] ?? null)
                      : null
                  }
                  projectId={activeProjectId}
                  disabled={!settings || busy}
                  ariaLabel="Global default model"
                  testId="global-default-model-select"
                  placeholder="Agent default"
                  onChange={(modelId) => {
                    if (settings?.activeAgentId) {
                      onSetDefaultAgentModel?.(settings.activeAgentId, modelId)
                    }
                  }}
                  className="u-w-full"
                />
              </div>

              <div className="override-form">
                <label>Global effort</label>
                <EffortSelect
                  agentId={settings?.activeAgentId}
                  effort={
                    settings?.activeAgentId
                      ? (settings.defaultEffortByAgent?.[settings.activeAgentId] ?? null)
                      : null
                  }
                  projectId={activeProjectId}
                  disabled={!settings || busy}
                  ariaLabel="Global default effort"
                  testId="global-default-effort-select"
                  placeholder="Agent default"
                  onChange={(effort) => {
                    if (settings?.activeAgentId) {
                      onSetDefaultAgentEffort?.(settings.activeAgentId, effort)
                    }
                  }}
                  className="u-field-control--lg"
                />
              </div>
            </div>

            <div className="settings-feature-overrides">
              {([
                ['chat', 'Chat'],
                ['assets', '3D Assets'],
                ['git', 'Git AI Commit']
              ] as Array<[AgentFeature, string]>).map(([feature, label]) => {
                const cfg = settings?.featureAgents?.[feature] ?? {
                  agentId: null,
                  modelId: null,
                  effort: null
                }
                return (
                  <div className="override-form" key={feature}>
                    <label>{label}</label>
                    <AgentModelPicker
                      agents={agents}
                      agentId={settings?.activeAgentId ?? ''}
                      modelId={cfg.modelId}
                      effort={cfg.effort ?? null}
                      showEffort
                      projectId={activeProjectId}
                      allowInherit
                      inheritLabel="Use global default"
                      inheritedAgentId={cfg.agentId}
                      disabled={!settings || busy}
                      agentAriaLabel={`${label} agent`}
                      modelAriaLabel={`${label} model`}
                      effortAriaLabel={`${label} effort`}
                      agentTestId={`feature-agent-${feature}`}
                      modelTestId={`feature-model-${feature}`}
                      effortTestId={`feature-effort-${feature}`}
                      onChange={(agentId, modelId, effort) =>
                        onSetFeatureAgent?.(feature, {
                          agentId,
                          modelId,
                          effort: effort ?? null
                        })
                      }
                    />
                  </div>
                )
              })}
            </div>

            {sortedAgents.length > 0 ? (
              <details className="studio-tech-details settings-per-agent">
                <summary>Per-agent overrides ({sortedAgents.length})</summary>
                <div className="settings-per-agent__list">
                  {sortedAgents.map((candidate) => {
                    const isReady = candidate.status === 'ready'
                    const modelVal = settings?.defaultModelByAgent?.[candidate.id] ?? null
                    const effortVal = settings?.defaultEffortByAgent?.[candidate.id] ?? null
                    const permOverride = settings?.defaultPermissionByAgent?.[candidate.id] ?? ''
                    return (
                      <div
                        key={candidate.id}
                        data-testid={`agent-defaults-row-${candidate.id}`}
                        className="settings-per-agent__row"
                      >
                        <div className="settings-per-agent__head">
                          <strong>{candidate.name}</strong>
                          <StatusPill tone={isReady ? 'success' : 'warning'} dot>
                            {isReady ? 'Ready' : 'Not ready'}
                          </StatusPill>
                        </div>
                        <div className="settings-grid-3">
                          <div className="override-form">
                            <label>Model</label>
                            <ModelSelect
                              agentId={candidate.id}
                              modelId={modelVal}
                              projectId={activeProjectId}
                              disabled={!settings || busy || !isReady}
                              ariaLabel={`Default model for ${candidate.name}`}
                              testId={`agent-default-model-${candidate.id}`}
                              placeholder="Agent default"
                              onChange={(nextModel) =>
                                onSetDefaultAgentModel?.(candidate.id, nextModel)
                              }
                              className="u-w-full"
                            />
                          </div>
                          <div className="override-form">
                            <label>Effort</label>
                            <EffortSelect
                              agentId={candidate.id}
                              effort={effortVal}
                              projectId={activeProjectId}
                              disabled={!settings || busy || !isReady}
                              ariaLabel={`Default effort for ${candidate.name}`}
                              testId={`agent-default-effort-${candidate.id}`}
                              placeholder="Agent default"
                              onChange={(nextEffort) =>
                                onSetDefaultAgentEffort?.(candidate.id, nextEffort)
                              }
                              className="u-field-control"
                            />
                          </div>
                          <div className="override-form">
                            <label>Permission</label>
                            <select
                              className="assets-select u-field-control"
                              aria-label={`Permission override for ${candidate.name}`}
                              data-testid={`agent-default-permission-${candidate.id}`}
                              value={permOverride}
                              disabled={!settings || busy}
                              onChange={(event) => {
                                const val = event.target.value
                                onSetDefaultAgentPermission?.(
                                  candidate.id,
                                  (val || null) as ChatPermissionMode | null
                                )
                              }}
                            >
                              <option value="">
                                Global ({PERMISSION_LABELS[defaultPermissionMode]})
                              </option>
                              <option value="ask">Ask every time</option>
                              <option value="auto-read">Auto-approve reads</option>
                              <option value="auto-edit">Auto-approve edits</option>
                              <option value="full-auto">Allow all</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </details>
            ) : null}
          </section>

          <section
            className="card settings-card settings-card--wide"
            data-testid="app-settings-interface-card"
          >
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="settings" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>Interface &amp; Preferences</h2>
                <p>Theme, spacing, editor font size, permissions, and notifications.</p>
              </div>
            </div>

            <div className="settings-grid-3">
              <div className="override-form">
                <label htmlFor="default-permission-mode" className="label-with-tip">
                  Default chat permission
                  <InfoTip
                    text="Ask every time pauses before every tool call. Auto-approve modes skip confirmation for reads, workspace edits, or all calls."
                    label="Permission modes explained"
                  />
                </label>
                <select
                  id="default-permission-mode"
                  data-testid="default-permission-mode-select"
                  value={defaultPermissionMode}
                  disabled={!settings || busy}
                  onChange={(event) =>
                    onUpdatePreferences({
                      defaultPermissionMode: event.target.value as ChatPermissionMode
                    })
                  }
                  className="u-field-control--lg"
                >
                  <option value="ask">Ask every time</option>
                  <option value="auto-read">Auto-approve reads</option>
                  <option value="auto-edit">Auto-approve edits</option>
                  <option value="full-auto">Allow all (Autonomous)</option>
                </select>
              </div>

              <div className="override-form">
                <label htmlFor="app-theme-mode">Theme</label>
                <select
                  id="app-theme-mode"
                  data-testid="app-theme-mode-select"
                  value={themeMode}
                  disabled={!settings || busy}
                  onChange={(event) =>
                    onUpdatePreferences({ themeMode: event.target.value as ThemePreference })
                  }
                  className="u-field-control--lg"
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </select>
              </div>

              <div className="override-form">
                <label htmlFor="app-ui-density">Density</label>
                <select
                  id="app-ui-density"
                  data-testid="app-ui-density-select"
                  value={uiDensity}
                  disabled={!settings || busy}
                  onChange={(event) =>
                    onUpdatePreferences({ uiDensity: event.target.value as UiDensity })
                  }
                  className="u-field-control--lg"
                >
                  <option value="comfortable">Comfortable</option>
                  <option value="compact">Compact</option>
                </select>
              </div>

              <div className="override-form">
                <label htmlFor="app-editor-font-size">Editor font size</label>
                <select
                  id="app-editor-font-size"
                  data-testid="app-editor-font-size-select"
                  value={String(editorFontSize)}
                  disabled={!settings || busy}
                  onChange={(event) =>
                    onUpdatePreferences({ editorFontSize: Number(event.target.value) })
                  }
                  className="u-field-control--lg"
                >
                  {[12, 13, 14, 15, 16].map((size) => (
                    <option key={size} value={String(size)}>
                      {size} px
                    </option>
                  ))}
                </select>
              </div>

              <div className="override-form">
                <label htmlFor="app-startup-view">Startup view</label>
                <select
                  id="app-startup-view"
                  data-testid="app-startup-view-select"
                  value={startupView}
                  disabled={!settings || busy}
                  onChange={(event) =>
                    onUpdatePreferences({ startupView: event.target.value as StartupView })
                  }
                  className="u-field-control--lg"
                >
                  <option value="projects">Projects (Starter)</option>
                  <option value="workspace">Workspace (last project)</option>
                  <option value="assets">Assets (3D Forge)</option>
                </select>
              </div>
            </div>

            <div className="notification-toggle-row u-mt-lg">
              <div className="notification-toggle-row__text">
                <label htmlFor="desktop-notifications-toggle">Desktop notifications</label>
                <p className="field-hint">Notify on permission requests or turn completion.</p>
              </div>
              <label className="quiet-switch">
                <input
                  id="desktop-notifications-toggle"
                  className="quiet-switch__input"
                  type="checkbox"
                  checked={notificationsEnabled}
                  onChange={(event) => onSetDesktopNotifications?.(event.target.checked)}
                  disabled={!settings || busy}
                />
                <span className="quiet-switch__track" aria-hidden="true">
                  <span className="quiet-switch__thumb" />
                </span>
              </label>
            </div>
          </section>

          <section className="card settings-card settings-card--wide">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="folder" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>Default Projects Folder</h2>
                <p>Pre-filled for new and cloned projects.</p>
              </div>
            </div>
            <div className="input-group">
              <input
                type="text"
                value={defaultProjectsDir}
                readOnly
                aria-label="Default projects folder"
                placeholder="Documents\\Roblue Projects"
                data-testid="settings-default-projects-dir"
              />
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => void handlePickDefaultProjectsDir()}
                disabled={pickingDefaultDir}
                data-testid="settings-pick-default-projects-dir"
              >
                <Icon name="folder" size={15} />
                {pickingDefaultDir ? 'Choosing…' : 'Browse…'}
              </button>
            </div>
          </section>
        </div>
      ) : tab === 'agents' ? (
        <div className="settings-grid">
          <section className="card settings-card settings-card--wide">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="cpu" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2 className="label-with-tip">
                  AI Agents
                  <InfoTip
                    text="Detects installed ACP coding agents on your machine or lets you add a custom ACP launcher."
                    label="Agent detection details"
                    align="left"
                  />
                </h2>
                <p>Select the active agent for new chats.</p>
              </div>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => {
                  setCustomFormOpen((open) => !open)
                  setCustomError(null)
                }}
                data-testid="toggle-add-custom-agent"
              >
                <Icon name={customFormOpen ? 'close' : 'plus'} size={14} />
                {customFormOpen ? 'Cancel' : 'Add custom'}
              </button>
            </div>

            <div className="agent-choice-list" role="radiogroup" aria-label="Agent for new chats">
              {agents.map((candidate) => {
                const info = AGENT_PROVIDER_INFO[candidate.id]
                const active = candidate.id === activeAgentId
                return (
                  <label
                    key={candidate.id}
                    className={`agent-choice ${active ? 'is-active' : ''} ${busy ? 'is-busy' : ''}`}
                    data-testid={`agent-choice-${candidate.id}`}
                  >
                    <input
                      type="radio"
                      name="active-agent"
                      value={candidate.id}
                      checked={active}
                      onChange={() => onSelectAgent(candidate.id)}
                      disabled={busy}
                    />
                    <div className="agent-choice__body">
                      <div className="agent-choice__top">
                        <strong>{candidate.name}</strong>
                        {candidate.discovered ? <StatusPill tone="neutral">Detected</StatusPill> : null}
                        {candidate.custom ? <StatusPill tone="neutral">Custom</StatusPill> : null}
                        {active ? <StatusPill tone="accent">Active</StatusPill> : null}
                        <StatusPill tone={agentStatusTone(candidate.status)} dot>
                          {agentStatusLabel(candidate.status)}
                        </StatusPill>
                        {candidate.custom ? (
                          <button
                            type="button"
                            className="btn btn--ghost btn--small u-ml-auto"
                            disabled={customBusy}
                            onClick={(event) => {
                              event.preventDefault()
                              void handleRemoveCustomAgent(candidate.id)
                            }}
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                      <div className="agent-choice__meta">
                        <span>{candidate.version ?? info?.description ?? '—'}</span>
                        <code title={candidate.commandPath ?? undefined}>
                          {candidate.commandPath ?? 'Not detected'}
                        </code>
                      </div>
                    </div>
                  </label>
                )
              })}
              {agents.length === 0 ? <p className="field-hint">Checking installed agents…</p> : null}
            </div>

            {customFormOpen ? (
              <div className="override-form settings-custom-agent" data-testid="custom-agent-form">
                <div className="u-grid-split-1fr-160">
                  <div>
                    <label htmlFor="custom-agent-name">Name</label>
                    <input
                      id="custom-agent-name"
                      type="text"
                      value={customName}
                      onChange={(event) => setCustomName(event.target.value)}
                      placeholder="My ACP Agent"
                      disabled={customBusy}
                    />
                  </div>
                  <div>
                    <label htmlFor="custom-agent-args">Args</label>
                    <input
                      id="custom-agent-args"
                      type="text"
                      value={customArgs}
                      onChange={(event) => setCustomArgs(event.target.value)}
                      placeholder="acp"
                      disabled={customBusy}
                    />
                  </div>
                </div>
                <div className="u-mt-md">
                  <label htmlFor="custom-agent-path">Executable path</label>
                  <div className="input-group">
                    <input
                      id="custom-agent-path"
                      type="text"
                      value={customPath}
                      onChange={(event) => setCustomPath(event.target.value)}
                      placeholder="Absolute path"
                      disabled={customBusy}
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => void handlePickCustomPath()}
                      disabled={customBusy}
                    >
                      Browse…
                    </button>
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => void handleAddCustomAgent()}
                      disabled={customBusy || !customName.trim() || !customPath.trim()}
                      data-testid="add-custom-agent-submit"
                    >
                      {customBusy ? 'Adding…' : 'Register'}
                    </button>
                  </div>
                </div>
                {customError ? (
                  <p className="field-error u-mt-xs" role="alert">
                    {customError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="card settings-card" data-testid="active-agent-details">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="terminal" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>{activeAgentName}</h2>
                <p>Active agent details</p>
              </div>
              <StatusPill tone={agentStatusTone(activeAgent?.status)} dot>
                {agentStatusLabel(activeAgent?.status)}
              </StatusPill>
            </div>

            <dl className="detail-grid">
              <div>
                <dt>Version</dt>
                <dd>{activeAgent?.version ?? '—'}</dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>{agentSourceLabel(activeAgent?.source)}</dd>
              </div>
              <div className="detail-grid__wide">
                <dt>Launcher</dt>
                <dd>
                  <code>{activeAgent?.commandPath ?? 'Not found'}</code>
                </dd>
              </div>
            </dl>

            {activeAgent?.message ? (
              <div
                className={`notice ${
                  activeAgent.status === 'ready' ? 'notice--info' : 'notice--warning'
                }`}
              >
                <Icon name="alert" size={15} />
                <span>{activeAgent.message}</span>
              </div>
            ) : null}

            <form
              className="override-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (!saving && overrideDirty) {
                  onSaveOverride(overrideInput)
                }
              }}
            >
              <label htmlFor="agent-override" className="label-with-tip">
                Custom launcher path (optional)
                <InfoTip
                  text={
                    isOmp
                      ? 'Leave blank to auto-detect omp.exe on PATH or local install folder.'
                      : 'Leave blank to auto-detect dsh launcher on PATH or default install location.'
                  }
                  label="Launcher override details"
                  align="left"
                />
              </label>
              <div className="input-group">
                <input
                  id="agent-override"
                  type="text"
                  value={overrideInput}
                  onChange={(event) => onOverrideInputChange(event.target.value)}
                  disabled={saving || busy}
                  placeholder={isOmp ? 'Auto-detect omp.exe' : 'Auto-detect dsh launcher'}
                  spellCheck={false}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn btn--secondary override-browse"
                  onClick={() => void handleBrowseOverride()}
                  disabled={browsing || saving || busy}
                >
                  Browse…
                </button>
                <button
                  type="submit"
                  className="btn btn--secondary"
                  disabled={browsing || saving || !overrideDirty || busy}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                {savedOverridePath ? (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => onSaveOverride('')}
                    disabled={browsing || saving || busy}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
              {browseError ? (
                <p className="field-error override-form__error" role="alert">
                  {browseError}
                </p>
              ) : null}
            </form>
          </section>

          <section className="card settings-card">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="plug" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2 className="label-with-tip">
                  ACP connection test
                  <InfoTip
                    text="Checks transport handshake and session creation without sending a prompt. Model credentials are checked when you chat."
                    label="Connection test details"
                    align="left"
                  />
                </h2>
                <p>{activeAgentName}</p>
              </div>
            </div>

            <div className="probe-actions">
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => onProbe()}
                disabled={probeDisabled}
              >
                <Icon name={probing ? 'refresh' : 'terminal'} size={15} />
                {probing ? 'Testing…' : 'Test ACP connection'}
              </button>
            </div>

            {probeError ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{probeError}</span>
              </div>
            ) : null}

            {probeResult ? (
              <div
                className={`probe-result ${probeResult.ok ? 'is-ok' : 'is-error'}`}
                data-testid="probe-result"
              >
                <div className="probe-result__top">
                  <StatusPill tone={probeResult.ok ? 'success' : 'danger'} dot>
                    {probeResult.ok ? 'Connected' : 'Failed'}
                  </StatusPill>
                  <span className="probe-result__time">{probeResult.durationMs} ms</span>
                </div>
                {probeResult.ok ? (
                  <dl className="detail-grid detail-grid--compact">
                    <div>
                      <dt>Protocol</dt>
                      <dd>ACP v{probeResult.protocolVersion ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>Agent</dt>
                      <dd>
                        {probeResult.agentName ?? 'Unknown'}
                        {probeResult.agentVersion ? ` ${probeResult.agentVersion}` : ''}
                      </dd>
                    </div>
                    <div>
                      <dt>Session</dt>
                      <dd>{probeResult.sessionCreated ? 'Created' : 'Not created'}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className="probe-result__error" role="alert">
                    {probeResult.error ?? 'Handshake failed.'}
                  </p>
                )}
              </div>
            ) : null}

            <p className="field-hint">
              CWD: <code>{probeCwd}</code>
            </p>
          </section>

          <section className="card settings-card settings-card--wide" data-testid="direct-api-card">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="sparkles" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2 className="label-with-tip">
                  Built-in API Key Agent
                  <InfoTip
                    text="Run Chat, 3D Assets, and AI commits with your own API key (encrypted via OS keychain / Windows DPAPI). No CLI needed."
                    label="Direct API Agent details"
                    align="left"
                  />
                </h2>
                <p>No CLI installation required.</p>
              </div>
              <StatusPill
                tone={
                  directApiStatus?.configured
                    ? 'success'
                    : directApiStatus?.encryptionAvailable === false
                      ? 'danger'
                      : 'warning'
                }
                dot
              >
                {directApiStatus?.configured
                  ? 'Configured'
                  : directApiStatus?.encryptionAvailable === false
                    ? 'Unavailable'
                    : 'Not configured'}
              </StatusPill>
            </div>

            <div className="override-form">
              <div className="u-grid-split-190">
                <div>
                  <label htmlFor="da-provider">Provider</label>
                  <select
                    id="da-provider"
                    className="assets-select u-field-control--lg"
                    value={daProvider}
                    onChange={(e) => {
                      const next = e.target.value as DirectApiProviderId
                      setDaProvider(next)
                      void window.roblue.settings
                        .setDirectApi({ provider: next })
                        .then((res) => {
                          if (res.ok) setDirectApiStatus(res.value)
                        })
                        .catch(() => undefined)
                    }}
                    disabled={daSaving}
                  >
                    {DIRECT_API_PROVIDERS.map((p) => (
                      <option key={p} value={p}>
                        {p === 'deepseek'
                          ? 'DeepSeek'
                          : p === 'gemini'
                            ? 'Google Gemini'
                            : p === 'openai'
                              ? 'OpenAI'
                              : p === 'anthropic'
                                ? 'Anthropic Claude'
                                : p === 'openrouter'
                                  ? 'OpenRouter'
                                  : 'Custom (OpenAI-compat)'}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="da-model">Model override (optional)</label>
                  <input
                    id="da-model"
                    type="text"
                    value={daCustomModel}
                    onChange={(e) => setDaCustomModel(e.target.value)}
                    placeholder="Provider default"
                    disabled={daSaving}
                    spellCheck={false}
                  />
                </div>
              </div>

              {daProvider === 'custom' || daBaseUrl ? (
                <div className="u-mt-md">
                  <label htmlFor="da-base-url">Base URL</label>
                  <input
                    id="da-base-url"
                    type="url"
                    value={daBaseUrl}
                    onChange={(e) => setDaBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                    disabled={daSaving}
                    spellCheck={false}
                  />
                </div>
              ) : null}

              <div className="u-mt-md">
                <label htmlFor="da-api-key">
                  API Key{' '}
                  {directApiStatus?.hasApiKey
                    ? `(${directApiStatus.maskedKeyHint ?? 'stored'})`
                    : ''}
                </label>
                <div className="input-group">
                  <input
                    id="da-api-key"
                    type="password"
                    value={daApiKey}
                    onChange={(e) => setDaApiKey(e.target.value)}
                    placeholder={
                      directApiStatus?.hasApiKey
                        ? 'Paste new key to replace'
                        : 'Paste provider API key'
                    }
                    disabled={daSaving}
                    spellCheck={false}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={daSaving}
                    onClick={() => void handleSaveDirectApi(false)}
                    data-testid="direct-api-save-btn"
                  >
                    {daSaving ? 'Storing…' : 'Store key'}
                  </button>
                  {directApiStatus?.hasApiKey ? (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={daSaving}
                      onClick={() => void handleSaveDirectApi(true)}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              {daNotice ? (
                <div className="notice notice--info u-mt-sm" role="status">
                  <Icon name="check" size={15} />
                  <span>{daNotice}</span>
                </div>
              ) : null}
              {daError ? (
                <div className="notice notice--warning u-mt-sm" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{daError}</span>
                </div>
              ) : null}
            </div>
          </section>

          <section
            className="card settings-card settings-card--wide"
            data-testid="agent-installer-card"
          >
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="arrowDown" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>Install Popular Agents</h2>
                <p>1-click install via npm or winget.</p>
              </div>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => void refreshInstallableAgents()}
                disabled={installingAgentId !== null}
              >
                <Icon name="refresh" size={13} />
                Refresh
              </button>
            </div>

            <div className="settings-installer-grid">
              {installableAgents.map((item) => {
                const isInstalling = installingAgentId === item.id
                return (
                  <div key={item.id} className="settings-installer-item">
                    <div className="settings-installer-item__main">
                      <div className="settings-installer-item__head">
                        <strong>{item.name}</strong>
                        <span className="chip">{item.method}</span>
                        {item.ready ? <StatusPill tone="success" dot>Ready</StatusPill> : null}
                      </div>
                      <p className="field-hint u-m-0">{item.description}</p>
                    </div>
                    <div className="settings-installer-item__actions">
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        disabled={installingAgentId !== null}
                        onClick={() => void handleInstallAgent(item.id)}
                        data-testid={`agent-install-${item.id}`}
                      >
                        {isInstalling ? 'Installing…' : item.ready ? 'Reinstall' : 'Install'}
                      </button>
                      {isInstalling ? (
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => void window.roblue.agent.cancelInstall()}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>

            {installProgress ? (
              <div className="notice notice--info u-mt-md" role="status">
                <Icon name="terminal" size={15} />
                <span>
                  {installProgress.message}
                  {installProgress.logLine ? ` — ${installProgress.logLine}` : ''}
                </span>
              </div>
            ) : null}
            {installNotice ? (
              <div className="notice notice--info u-mt-sm" role="status">
                <Icon name="check" size={15} />
                <span>{installNotice}</span>
              </div>
            ) : null}
            {installError ? (
              <div className="notice notice--warning u-mt-sm" role="alert">
                <Icon name="alert" size={15} />
                <span>{installError}</span>
              </div>
            ) : null}
          </section>
        </div>
      ) : tab === 'integrations' ? (
        <div className="settings-grid">
          <McpServersSection
            servers={mcpServers}
            busyAction={busyAction}
            onRefresh={async (refresh) => {
              await onRefreshMcp?.(refresh)
            }}
            onServersChanged={async () => {
              await onRefreshMcp?.(false)
            }}
            onOpenSetupWizard={onOpenSetupWizard}
          />

          <section
            className="card settings-card settings-card--wide"
            data-testid="roblox-open-cloud-card"
          >
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="cube" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2 className="label-with-tip">
                  Roblox Open Cloud (Fallback)
                  <InfoTip
                    text="Used only when Studio is closed. While Studio is open, uploads go via Studio MCP with no API key needed. Stored encrypted via Windows DPAPI."
                    label="Open Cloud fallback details"
                    align="left"
                  />
                </h2>
                <p>Optional headless asset uploads.</p>
              </div>
              <StatusPill
                tone={
                  openCloudStatus?.configured
                    ? 'success'
                    : openCloudStatus?.encryptionAvailable === false
                      ? 'danger'
                      : 'warning'
                }
                dot
              >
                {openCloudStatus?.configured
                  ? 'Configured'
                  : openCloudStatus?.encryptionAvailable === false
                    ? 'Unavailable'
                    : 'Not configured'}
              </StatusPill>
            </div>

            <div className="override-form">
              <div className="u-grid-split-160">
                <div>
                  <label htmlFor="oc-creator-type">Creator Type</label>
                  <select
                    id="oc-creator-type"
                    className="assets-select u-field-control--lg"
                    value={ocCreatorType}
                    onChange={(e) => setOcCreatorType(e.target.value as RobloxCreatorType)}
                    disabled={ocSaving}
                  >
                    <option value="user">User ID</option>
                    <option value="group">Group ID</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="oc-creator-id">
                    {ocCreatorType === 'group' ? 'Roblox Group ID' : 'Roblox User ID'}
                  </label>
                  <input
                    id="oc-creator-id"
                    type="text"
                    value={ocCreatorId}
                    onChange={(e) => setOcCreatorId(e.target.value)}
                    placeholder="Digits only"
                    disabled={ocSaving}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
              </div>

              <div className="u-mt-md">
                <label htmlFor="oc-api-key">
                  Open Cloud API Key{' '}
                  <span>
                    {openCloudStatus?.hasApiKey
                      ? `(stored ${openCloudStatus.maskedKeyHint ?? 'encrypted'})`
                      : '(optional)'}
                  </span>
                </label>
                <div className="input-group">
                  <input
                    id="oc-api-key"
                    type="password"
                    value={ocApiKey}
                    onChange={(e) => setOcApiKey(e.target.value)}
                    placeholder={
                      openCloudStatus?.hasApiKey
                        ? 'Leave blank to keep stored key'
                        : 'Assets write API key'
                    }
                    disabled={ocSaving}
                    spellCheck={false}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={ocSaving}
                    onClick={() => void handleSaveOpenCloud(false)}
                    data-testid="oc-save-btn"
                  >
                    {ocSaving ? 'Updating…' : 'Store credentials'}
                  </button>
                  {openCloudStatus?.hasApiKey ? (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={ocSaving}
                      onClick={() => void handleSaveOpenCloud(true)}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              {ocNotice ? (
                <div className="notice notice--info u-mt-sm" role="status">
                  <Icon name="check" size={15} />
                  <span>{ocNotice}</span>
                </div>
              ) : null}
              {ocError ? (
                <div className="notice notice--warning u-mt-sm" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{ocError}</span>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      ) : (
        <div className="settings-grid">
          <section className="card settings-card settings-card--wide" data-testid="updates-card">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="arrowDown" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>Updates</h2>
                <p>GitHub Releases auto-update.</p>
              </div>
              <StatusPill tone={updateBadge.tone} dot>
                {updateBadge.label}
              </StatusPill>
            </div>

            <div className="notification-toggle-row">
              <div className="notification-toggle-row__text">
                <label htmlFor="auto-check-updates-toggle">Automatically check for updates</label>
                <p className="field-hint">Checks on startup; downloads only when confirmed.</p>
              </div>
              <label className="quiet-switch">
                <input
                  id="auto-check-updates-toggle"
                  className="quiet-switch__input"
                  type="checkbox"
                  aria-label="Automatically check for updates"
                  checked={autoCheckUpdatesEnabled}
                  onChange={(event) => onSetAutoCheckUpdates?.(event.target.checked)}
                  disabled={!settings || busy}
                />
                <span className="quiet-switch__track" aria-hidden="true">
                  <span className="quiet-switch__thumb" />
                </span>
              </label>
            </div>

            <dl className="detail-grid detail-grid--three update-card__details">
              <div>
                <dt>Current version</dt>
                <dd>{updateStatus?.currentVersion ?? appInfo?.version ?? '—'}</dd>
              </div>
              <div>
                <dt>Latest found</dt>
                <dd>
                  {updateStatus?.availableVersion
                    ? `v${updateStatus.availableVersion}`
                    : updatePhase === 'not-available'
                      ? 'Up to date'
                      : '—'}
                </dd>
              </div>
              <div>
                <dt>Last checked</dt>
                <dd>
                  {updateStatus?.checkedAt
                    ? new Date(updateStatus.checkedAt).toLocaleString()
                    : '—'}
                </dd>
              </div>
            </dl>

            {updatePhase === 'downloading' ? (
              <div className="update-card__progress-block">
                <div className="update-card__progress-meta">
                  <span>
                    Downloading{updateStatus?.availableVersion ? ` v${updateStatus.availableVersion}` : ''}…
                  </span>
                  <span>{updateStatus?.downloadPercent ?? 0}%</span>
                </div>
                <div className="update-card__progress" aria-hidden="true">
                  <div
                    className="update-card__progress-fill"
                    style={{ width: `${updateStatus?.downloadPercent ?? 0}%` }}
                  />
                </div>
              </div>
            ) : null}

            {!updateSupported && updateStatus?.reason ? (
              <div className="notice notice--warning update-card__notice">
                <Icon name="info" size={15} />
                <span>{updateStatus.reason}</span>
              </div>
            ) : null}

            {updatePhase === 'error' && updateStatus?.error ? (
              <div className="notice notice--danger update-card__notice" role="alert">
                <Icon name="alert" size={15} />
                <span>{updateStatus.error}</span>
              </div>
            ) : null}

            {updateStatus?.releaseNotes ? (
              <details className="studio-tech-details">
                <summary>Release notes</summary>
                <pre className="update-card__notes-pre">{updateStatus.releaseNotes}</pre>
              </details>
            ) : null}

            <div className="update-card__actions">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={checkUpdatesDisabled}
                onClick={() => onCheckForUpdates?.()}
              >
                <Icon name="refresh" size={14} />
                {updatePhase === 'checking' || busyAction === 'update-check'
                  ? 'Checking…'
                  : 'Check for updates'}
              </button>
              {updatePhase === 'available' ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => onDownloadUpdate?.()}
                >
                  <Icon name="arrowDown" size={14} />
                  {busyAction === 'update-download' ? 'Updating…' : 'Update now'}
                </button>
              ) : null}
              {updatePhase === 'downloaded' ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => onInstallUpdate?.()}
                >
                  <Icon name="check" size={14} />
                  {busyAction === 'update-install' ? 'Installing…' : 'Restart & install'}
                </button>
              ) : null}
            </div>
          </section>

          <section className="card settings-card settings-card--wide">
            <div className="settings-card__head">
              <div className="settings-card__icon" aria-hidden="true">
                <Icon name="database" size={18} />
              </div>
              <div className="settings-card__titles">
                <h2>Application</h2>
                <p>Runtime metadata and local paths.</p>
              </div>
            </div>
            <dl className="detail-grid detail-grid--three">
              <div>
                <dt>Version</dt>
                <dd>{appInfo?.version ?? '—'}</dd>
              </div>
              <div>
                <dt>Platform</dt>
                <dd>{appInfo ? `${appInfo.platform} · ${appInfo.arch}` : '—'}</dd>
              </div>
              <div>
                <dt>Electron</dt>
                <dd>{appInfo?.electronVersion ?? '—'}</dd>
              </div>
            </dl>
            <details className="studio-tech-details">
              <summary>Local data paths</summary>
              <dl className="detail-grid detail-grid--three u-mt-md">
                <div className="detail-grid__wide">
                  <dt>Data folder</dt>
                  <dd>
                    <code>{appInfo?.userDataPath ?? '—'}</code>
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Database</dt>
                  <dd>
                    <code>{appInfo?.databasePath ?? '—'}</code>
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Log file</dt>
                  <dd>
                    <code>{appInfo?.logPath ?? '—'}</code>
                  </dd>
                </div>
              </dl>
            </details>
          </section>
        </div>
      )}
    </div>
  )
}
