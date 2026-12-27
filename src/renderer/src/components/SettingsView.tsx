import { useEffect, useRef, useState } from 'react'
import {
  AGENT_IDS,
  AGENT_PROVIDER_INFO,
  DIRECT_API_PROVIDERS,
  type AcpProbeResult,
  type AgentDetection,
  type AgentId,
  type AgentInstallProgressEvent,
  type AppInfo,
  type AppUpdateStatus,
  type DirectApiProviderId,
  type DirectApiStatus,
  type InstallableAgentSummary,
  type McpServerView,
  type Project,
  type RobloxCreatorType,
  type RobloxOpenCloudStatus,
  type Settings
} from '@shared/contracts'
import { Icon } from './Icon'
import { McpServersSection } from './McpServersSection'
import { StatusPill } from './StatusPill'
import {
  agentSourceLabel,
  agentStatusLabel,
  agentStatusTone
} from '../lib/format'
import '../styles/views-quiet-studio.css'

interface SettingsViewProps {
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
  onSetDesktopNotifications?: (enabled: boolean) => void
  updateStatus?: AppUpdateStatus | null
  onSetAutoCheckUpdates?: (enabled: boolean) => void
  onCheckForUpdates?: () => void
  onDownloadUpdate?: () => void
  onInstallUpdate?: () => void
  mcpServers?: McpServerView[]
  onRefreshMcp?: (refresh?: boolean) => Promise<void>
  onOpenSetupWizard?: () => void
  onOpenAppSettings?: () => void
  onAgentsChanged?: () => Promise<void>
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
  onSetDesktopNotifications,
  updateStatus,
  onSetAutoCheckUpdates,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  mcpServers = [],
  onRefreshMcp,
  onOpenSetupWizard,
  onOpenAppSettings,
  onAgentsChanged
}: SettingsViewProps) {
  const refreshing = busyAction === 'agent-refresh'
  const saving = busyAction === 'save-override'
  const probing = busyAction === 'probe'
  const activeProviderInfo = AGENT_PROVIDER_INFO[activeAgentId] ?? {
    name: activeAgent?.name ?? activeAgentId,
    description: activeAgent?.description ?? 'ACP agent installed on your PC'
  }
  const savedOverridePath = settings?.agentOverridePaths[activeAgentId] ?? ''
  const overrideDirty = overrideInput.trim() !== savedOverridePath
  const probeCwd = activeProject?.exists ? activeProject.path : appInfo?.userDataPath ?? '—'
  const probeDisabled =
    probing || busyAction !== null || activeAgent?.status !== 'ready'
  const isOmp = activeAgentId === AGENT_IDS.omp
  const activeAgentName = activeAgent?.name ?? activeProviderInfo.name
  const notificationsEnabled = settings?.desktopNotifications ?? false
  const notificationsDisabled = !settings || busyAction !== null
  const autoCheckUpdatesEnabled =
    settings?.autoCheckUpdates ?? updateStatus?.autoCheckEnabled ?? true
  const autoCheckToggleDisabled = !settings || busyAction !== null
  const updateSupported = updateStatus?.supported ?? false
  const updatePhase = updateStatus?.phase
  const updateBadge = updatePhaseMeta(updatePhase)
  const checkUpdatesDisabled =
    !updateSupported ||
    updatePhase === 'checking' ||
    updatePhase === 'downloading' ||
    busyAction !== null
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

  useEffect(() => {
    let cancelled = false
    void window.placewright.settings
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
    void window.placewright.agent
      .listInstallable()
      .then((res) => {
        if (!cancelled && res.ok) {
          setInstallableAgents(res.value)
        }
      })
      .catch(() => undefined)
    const unsubscribe = window.placewright.agent.onInstallProgress((event) => {
      if (!cancelled) {
        setInstallProgress(event)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  async function refreshInstallableAgents(): Promise<void> {
    const res = await window.placewright.agent.listInstallable()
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
      const res = await window.placewright.settings.setDirectApi({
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
      setDaNotice(clearKey ? 'Cleared stored API key.' : 'Saved Built-in API Agent settings securely.')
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
      const res = await window.placewright.agent.install(agentId)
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

  useEffect(() => {
    let cancelled = false
    void window.placewright.settings
      .getRobloxOpenCloud()
      .then((res) => {
        if (!cancelled && res.ok) {
          setOpenCloudStatus(res.value)
          setOcCreatorType(res.value.creatorType)
          setOcCreatorId(res.value.creatorId)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  async function handleSaveOpenCloud(clearKey = false): Promise<void> {
    if (ocSaving) return
    setOcSaving(true)
    setOcNotice(null)
    setOcError(null)
    try {
      const res = await window.placewright.settings.setRobloxOpenCloud({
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
      setOcNotice(clearKey ? 'Cleared stored Roblox Open Cloud API key.' : 'Saved Roblox Open Cloud settings securely.')
    } catch (caught) {
      setOcError(caught instanceof Error ? caught.message : 'Could not save Open Cloud settings.')
    } finally {
      setOcSaving(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void window.placewright.setup
      .getDefaultProjectsDir()
      .then((res) => {
        if (!cancelled && res.ok) {
          setDefaultProjectsDir(res.value)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  async function handlePickDefaultProjectsDir(): Promise<void> {
    if (pickingDefaultDir) return
    setPickingDefaultDir(true)
    try {
      const res = await window.placewright.setup.pickDefaultProjectsDir()
      if (res.ok && res.value) {
        setDefaultProjectsDir(res.value)
      }
    } finally {
      setPickingDefaultDir(false)
    }
  }

  useEffect(() => {
    setBrowsing(false)
    setBrowseError(null)
  }, [activeAgentId])

  async function handleAddCustomAgent(): Promise<void> {
    if (customBusy) return
    setCustomBusy(true)
    setCustomError(null)
    try {
      const parsedArgs = customArgs
        .split(/\s+/)
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
      const res = await window.placewright.agent.addCustom({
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
      const res = await window.placewright.agent.removeCustom(agentId)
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
    const res = await window.placewright.settings.pickAgentOverride(AGENT_IDS.omp)
    if (res.ok && res.value) {
      setCustomPath(res.value)
    }
  }

  async function handleBrowseOverride(): Promise<void> {
    if (browsing || saving || busyAction !== null) {
      return
    }
    const targetAgentId = activeAgentId
    setBrowseError(null)
    setBrowsing(true)
    try {
      const result = await window.placewright.settings.pickAgentOverride(targetAgentId)
      if (activeAgentIdRef.current !== targetAgentId) {
        return
      }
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

  return (
    <div className="view settings-view">
      <header className="page-header">
        <div>
          <p className="eyebrow">Configuration</p>
          <h1>Agent &amp; Settings</h1>
          <p className="page-subtitle">
            Placewright connects to AI agents installed on your machine through ACP. It does not run
            a model or store model API keys.
          </p>
        </div>
        <div className="page-header__actions">
          {onOpenAppSettings ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onOpenAppSettings}
            >
              <Icon name="settings" size={16} />
              App Settings
            </button>
          ) : null}
          {onOpenSetupWizard ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onOpenSetupWizard}
              disabled={busyAction !== null}
              data-testid="settings-open-setup-wizard"
            >
              <Icon name="sparkles" size={16} />
              Run Setup Wizard
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => onRefreshAgent()}
            disabled={refreshing || busyAction !== null}
          >
            <Icon name="refresh" size={16} />
            {refreshing ? 'Checking…' : 'Re-check'}
          </button>
        </div>
      </header>

      <div className="settings-grid">
        <section className="card settings-card settings-card--wide">
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="cpu" size={18} />
            </div>
            <div className="settings-card__titles">
              <h2>AI agents</h2>
              <p>
                Automatically detects installed ACP coding agents on your PC. Choose which one
                Placewright uses for new chats, or add a custom ACP launcher.
              </p>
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
              {customFormOpen ? 'Cancel' : 'Add custom agent'}
            </button>
          </div>

          <div className="agent-choice-list" role="radiogroup" aria-label="Agent for new chats">
            {agents.map((candidate) => {
              const info = AGENT_PROVIDER_INFO[candidate.id]
              const active = candidate.id === activeAgentId
              return (
                <label
                  key={candidate.id}
                  className={`agent-choice ${active ? 'is-active' : ''} ${
                    busyAction !== null ? 'is-busy' : ''
                  }`}
                  data-testid={`agent-choice-${candidate.id}`}
                >
                  <input
                    type="radio"
                    name="active-agent"
                    value={candidate.id}
                    checked={active}
                    onChange={() => onSelectAgent(candidate.id)}
                    disabled={busyAction !== null}
                  />
                  <div className="agent-choice__body">
                    <div className="agent-choice__top">
                      <strong>{candidate.name}</strong>
                      {candidate.discovered ? (
                        <StatusPill tone="neutral">Auto-detected</StatusPill>
                      ) : null}
                      {candidate.custom ? (
                        <StatusPill tone="neutral">Custom</StatusPill>
                      ) : null}
                      {active ? <StatusPill tone="accent">Active for new chats</StatusPill> : null}
                      <StatusPill tone={agentStatusTone(candidate.status)} dot>
                        {agentStatusLabel(candidate.status)}
                      </StatusPill>
                      {candidate.custom ? (
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          disabled={customBusy}
                          onClick={(event) => {
                            event.preventDefault()
                            void handleRemoveCustomAgent(candidate.id)
                          }}
                          style={{ marginLeft: 'auto' }}
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                    <p>
                      {candidate.description ??
                        info?.description ??
                        'ACP agent installed separately on your PC'}
                    </p>
                    <div className="agent-choice__meta">
                      <span>{candidate.version ?? 'Version unavailable'}</span>
                      <code title={candidate.commandPath ?? undefined}>
                        {candidate.commandPath ?? 'Not detected'}
                      </code>
                    </div>
                  </div>
                </label>
              )
            })}
            {agents.length === 0 ? (
              <p className="field-hint">Checking installed agents…</p>
            ) : null}
          </div>

          {customFormOpen ? (
            <div
              className="override-form"
              style={{
                marginTop: 14,
                paddingTop: 14,
                borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.08))'
              }}
              data-testid="custom-agent-form"
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 180px',
                  gap: 10
                }}
              >
                <div>
                  <label htmlFor="custom-agent-name">Agent name</label>
                  <input
                    id="custom-agent-name"
                    type="text"
                    value={customName}
                    onChange={(event) => setCustomName(event.target.value)}
                    placeholder="e.g. My ACP Agent"
                    disabled={customBusy}
                  />
                </div>
                <div>
                  <label htmlFor="custom-agent-args">ACP args</label>
                  <input
                    id="custom-agent-args"
                    type="text"
                    value={customArgs}
                    onChange={(event) => setCustomArgs(event.target.value)}
                    placeholder="acp or --acp"
                    disabled={customBusy}
                  />
                </div>
              </div>
              <div style={{ marginTop: 10 }}>
                <label htmlFor="custom-agent-path">Executable path</label>
                <div className="input-group">
                  <input
                    id="custom-agent-path"
                    type="text"
                    value={customPath}
                    onChange={(event) => setCustomPath(event.target.value)}
                    placeholder="Absolute path to ACP executable"
                    disabled={customBusy}
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => void handlePickCustomPath()}
                    disabled={customBusy}
                  >
                    <Icon name="folder" size={15} />
                    Browse…
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void handleAddCustomAgent()}
                    disabled={customBusy || !customName.trim() || !customPath.trim()}
                    data-testid="add-custom-agent-submit"
                  >
                    {customBusy ? 'Adding…' : 'Register agent'}
                  </button>
                </div>
              </div>
              {customError ? (
                <p className="field-error" role="alert" style={{ marginTop: 6 }}>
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
              <p>{activeProviderInfo.description} · active for new chats</p>
            </div>
            <StatusPill tone={agentStatusTone(activeAgent?.status)} dot>
              {agentStatusLabel(activeAgent?.status)}
            </StatusPill>
          </div>

          <dl className="detail-grid">
            <div>
              <dt>Status</dt>
              <dd>
                {agentStatusLabel(activeAgent?.status)}
                {activeAgent?.checkedAt ? (
                  <span className="detail-sub">
                    {' '}
                    · checked {new Date(activeAgent.checkedAt).toLocaleTimeString()}
                  </span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Version</dt>
              <dd>{activeAgent?.version ?? '—'}</dd>
            </div>
            <div>
              <dt>Detected from</dt>
              <dd>{agentSourceLabel(activeAgent?.source)}</dd>
            </div>
            <div>
              <dt>Agent ID</dt>
              <dd className="mono">{activeAgentId}</dd>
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
              <Icon name="alert" size={16} />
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
            <label htmlFor="agent-override">
              Custom launcher path <span>(optional)</span>
            </label>
            <div className="input-group">
              <input
                id="agent-override"
                type="text"
                value={overrideInput}
                onChange={(event) => onOverrideInputChange(event.target.value)}
                disabled={saving || busyAction !== null}
                placeholder={
                  isOmp
                    ? 'Auto-detect — paste path to omp.exe or the install folder'
                    : 'Auto-detect — paste path to dsh.cmd or the install folder'
                }
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                className="btn btn--secondary override-browse"
                onClick={() => void handleBrowseOverride()}
                disabled={browsing || saving || busyAction !== null}
              >
                <Icon name="folder" size={15} />
                {browsing ? 'Browsing…' : 'Browse…'}
              </button>
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={browsing || saving || !overrideDirty || busyAction !== null}
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
              {savedOverridePath ? (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => onSaveOverride('')}
                  disabled={browsing || saving || busyAction !== null}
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
            <p className="field-hint">
              {isOmp
                ? 'Leave blank to search PATH and the local omp install folder. Select omp.exe or the folder containing it.'
                : 'Leave blank to search PATH and the default install location. If you point at the installation folder, Placewright locates its dsh launcher automatically.'}
            </p>
          </form>
        </section>

        <section className="card settings-card">
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="plug" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>ACP connection test</h2>
              <p>Checks handshake and session creation without sending a prompt</p>
            </div>
          </div>

          <p className="probe-context">
            Active agent: <strong>{activeAgentName}</strong>
            <br />
            Working directory: <code>{probeCwd}</code>
            <span>{activeProject?.exists ? ' · active project' : ' · app data folder'}</span>
          </p>

          <div className="probe-actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => onProbe()}
              disabled={probeDisabled}
            >
              <Icon name={probing ? 'refresh' : 'terminal'} size={16} />
              {probing ? 'Testing connection…' : 'Test ACP connection'}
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
              className={`probe-result ${probeResult.ok ? 'is-ok' : 'is-error'}`}
              data-testid="probe-result"
            >
              <div className="probe-result__top">
                <StatusPill tone={probeResult.ok ? 'success' : 'danger'} dot>
                  {probeResult.ok ? 'Connected' : 'Connection failed'}
                </StatusPill>
                <span className="probe-result__time">{probeResult.durationMs} ms</span>
              </div>

              {probeResult.ok ? (
                <>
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
                    <div>
                      <dt>Auth methods</dt>
                      <dd>
                        {probeResult.authMethodCount > 0
                          ? probeResult.authMethodCount
                          : 'None advertised'}
                      </dd>
                    </div>
                    <div className="detail-grid__wide">
                      <dt>Config options</dt>
                      <dd>
                        {probeResult.configOptionNames.length > 0
                          ? probeResult.configOptionNames.join(', ')
                          : 'None advertised'}
                      </dd>
                    </div>
                  </dl>

                  <div className="capability-block">
                    <span className="capability-block__label">Advertised capabilities</span>
                    <div className="chips">
                      {probeResult.capabilities.length > 0 ? (
                        probeResult.capabilities.map((capability) => (
                          <span className="chip" key={capability}>
                            {capability}
                          </span>
                        ))
                      ) : (
                        <span className="chip chip--muted">No optional capabilities</span>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <p className="probe-result__error" role="alert">
                  {probeResult.error ?? 'The agent did not complete the handshake.'}
                </p>
              )}
            </div>
          ) : null}

          <p className="field-hint">
            A successful test only validates ACP transport, optional local authentication, and
            session creation. Model credentials are owned by the agent and are checked when a
            prompt is sent.
          </p>
        </section>

        <section
          className="card settings-card settings-card--wide"
          data-testid="direct-api-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="sparkles" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Built-in API Key Agent (No CLI Required)</h2>
              <p>
                Run Chat, 3D Asset generation, and AI commit drafts directly inside Placewright
                with your own API key — encrypted via OS keychain / Windows DPAPI.
              </p>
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

          <div className="override-form" style={{ marginTop: 4 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '190px 1fr', gap: 10 }}>
              <div>
                <label htmlFor="da-provider">Provider</label>
                <select
                  id="da-provider"
                  className="assets-select"
                  style={{ width: '100%', height: 34 }}
                  value={daProvider}
                  onChange={(e) => {
                    const next = e.target.value as DirectApiProviderId
                    setDaProvider(next)
                    void window.placewright.settings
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
                <label htmlFor="da-model">Default Model Override (optional)</label>
                <input
                  id="da-model"
                  type="text"
                  value={daCustomModel}
                  onChange={(e) => setDaCustomModel(e.target.value)}
                  placeholder="Leave blank for provider default"
                  disabled={daSaving}
                  spellCheck={false}
                />
              </div>
            </div>

            {daProvider === 'custom' || daBaseUrl ? (
              <div style={{ marginTop: 10 }}>
                <label htmlFor="da-base-url">
                  Base URL {daProvider === 'custom' ? '(required)' : '(optional override)'}
                </label>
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

            <div style={{ marginTop: 10 }}>
              <label htmlFor="da-api-key">
                API Key{' '}
                <span>
                  {directApiStatus?.hasApiKey
                    ? `(stored ${directApiStatus.maskedKeyHint ?? 'encrypted'})`
                    : '(required to enable)'}
                </span>
              </label>
              <div className="input-group">
                <input
                  id="da-api-key"
                  type="password"
                  value={daApiKey}
                  onChange={(e) => setDaApiKey(e.target.value)}
                  placeholder={
                    directApiStatus?.hasApiKey
                      ? 'Leave blank to keep stored key, or paste a new key'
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
                  {daSaving ? 'Storing…' : 'Store API key'}
                </button>
                {directApiStatus?.hasApiKey ? (
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={daSaving}
                    onClick={() => void handleSaveDirectApi(true)}
                  >
                    Clear key
                  </button>
                ) : null}
              </div>
            </div>

            {daNotice ? (
              <div className="notice notice--info" role="status" style={{ marginTop: 8 }}>
                <Icon name="check" size={16} />
                <span>{daNotice}</span>
              </div>
            ) : null}
            {daError ? (
              <div className="notice notice--warning" role="alert" style={{ marginTop: 8 }}>
                <Icon name="alert" size={16} />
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
              <Icon name="arrowDown" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Install Popular AI Agents (1-Click)</h2>
              <p>
                Install CLI coding agents via npm (auto-installs Node.js LTS via winget if missing)
                or winget directly inside Placewright.
              </p>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void refreshInstallableAgents()}
              disabled={installingAgentId !== null}
            >
              <Icon name="refresh" size={14} />
              Refresh
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
            {installableAgents.map((item) => {
              const isInstalling = installingAgentId === item.id
              return (
                <div
                  key={item.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 10,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong>{item.name}</strong>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <span className="chip">{item.method}</span>
                      {item.ready ? <StatusPill tone="success" dot>Ready</StatusPill> : null}
                    </div>
                  </div>
                  <p className="field-hint" style={{ margin: 0 }}>{item.description}</p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      className={`btn ${item.ready ? 'btn--secondary' : 'btn--primary'} btn--sm`}
                      disabled={installingAgentId !== null}
                      onClick={() => void handleInstallAgent(item.id)}
                      data-testid={`agent-install-${item.id}`}
                    >
                      {isInstalling ? 'Installing…' : item.ready ? 'Reinstall' : 'Install'}
                    </button>
                    {isInstalling ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => void window.placewright.agent.cancelInstall()}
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
            <div className="notice notice--info" role="status" style={{ marginTop: 10 }}>
              <Icon name="terminal" size={15} />
              <span>
                {installProgress.message}
                {installProgress.logLine ? ` — ${installProgress.logLine}` : ''}
              </span>
            </div>
          ) : null}
          {installNotice ? (
            <div className="notice notice--info" role="status" style={{ marginTop: 8 }}>
              <Icon name="check" size={16} />
              <span>{installNotice}</span>
            </div>
          ) : null}
          {installError ? (
            <div className="notice notice--warning" role="alert" style={{ marginTop: 8 }}>
              <Icon name="alert" size={16} />
              <span>{installError}</span>
            </div>
          ) : null}
        </section>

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
          data-testid="notifications-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="message" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Notifications</h2>
              <p>System notifications keep you informed while Placewright works in the background.</p>
            </div>
          </div>

          <div className="notification-toggle-row">
            <div className="notification-toggle-row__text">
              <label htmlFor="desktop-notifications-toggle">Desktop notifications</label>
              <p id="desktop-notifications-help" className="field-hint">
                Show a Windows notification when Placewright is in the background and an agent
                requests permission or finishes a turn.
              </p>
            </div>
            <label className="quiet-switch">
              <input
                id="desktop-notifications-toggle"
                className="quiet-switch__input"
                type="checkbox"
                aria-label="Desktop notifications"
                aria-describedby="desktop-notifications-help"
                checked={notificationsEnabled}
                onChange={(event) => onSetDesktopNotifications?.(event.target.checked)}
                disabled={notificationsDisabled}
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
              <Icon name="folder" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Default projects folder</h2>
              <p>Pre-filled automatically when creating or cloning Roblox projects.</p>
            </div>
          </div>
          <div className="input-group">
            <input
              type="text"
              value={defaultProjectsDir}
              readOnly
              aria-label="Default projects folder"
              placeholder="Documents\\Placewright Projects"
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

        <section
          className="card settings-card settings-card--wide"
          data-testid="roblox-open-cloud-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="cube" size={18} />
            </div>
            <div className="settings-card__titles">
              <h2>Roblox Open Cloud (Fallback)</h2>
              <p>
                Optional fallback for headless uploads when Roblox Studio is closed or outside
                Local file access. When Studio is open, Placewright uploads automatically via
                Studio MCP (<code>open_cloud_invoke</code>) with no API key required. Stored
                encrypted via Windows DPAPI (<code>safeStorage</code>).
              </p>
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

          <div className="override-form" style={{ marginTop: 4 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 10 }}>
              <div>
                <label htmlFor="oc-creator-type">Creator Type</label>
                <select
                  id="oc-creator-type"
                  className="assets-select"
                  style={{ width: '100%', height: 34 }}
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
                  placeholder="Digits only, e.g. 12345678"
                  disabled={ocSaving}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
            </div>

            <div style={{ marginTop: 10 }}>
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
                      ? 'Leave blank to keep stored key, or paste a new key'
                      : 'Paste Roblox Open Cloud API key (Assets write permission)'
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
                    Clear Key
                  </button>
                ) : null}
              </div>
            </div>

            {ocNotice ? (
              <div className="notice notice--info" role="status" style={{ marginTop: 8 }}>
                <Icon name="check" size={16} />
                <span>{ocNotice}</span>
              </div>
            ) : null}
            {ocError ? (
              <div className="notice notice--warning" role="alert" style={{ marginTop: 8 }}>
                <Icon name="alert" size={16} />
                <span>{ocError}</span>
              </div>
            ) : null}
          </div>
        </section>

        <section
          className="card settings-card settings-card--wide"
          data-testid="updates-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="arrowDown" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Updates</h2>
              <p>Keep Placewright up to date from GitHub Releases.</p>
            </div>
            <StatusPill tone={updateBadge.tone} dot>
              {updateBadge.label}
            </StatusPill>
          </div>

          <div className="notification-toggle-row">
            <div className="notification-toggle-row__text">
              <label htmlFor="auto-check-updates-toggle">Automatically check for updates</label>
              <p id="auto-check-updates-help" className="field-hint">
                Check GitHub Releases shortly after startup and every few hours. Updates download
                only when you choose to install them.
              </p>
            </div>
            <label className="quiet-switch">
              <input
                id="auto-check-updates-toggle"
                className="quiet-switch__input"
                type="checkbox"
                aria-label="Automatically check for updates"
                aria-describedby="auto-check-updates-help"
                checked={autoCheckUpdatesEnabled}
                onChange={(event) => onSetAutoCheckUpdates?.(event.target.checked)}
                disabled={autoCheckToggleDisabled}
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
                  Downloading
                  {updateStatus?.availableVersion
                    ? ` v${updateStatus.availableVersion}`
                    : ' update'}
                  …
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
              <Icon name="info" size={16} />
              <span>{updateStatus.reason}</span>
            </div>
          ) : null}

          {updatePhase === 'error' && updateStatus?.error ? (
            <div className="notice notice--danger update-card__notice" role="alert">
              <Icon name="alert" size={16} />
              <span>{updateStatus.error}</span>
            </div>
          ) : null}

          {updateStatus?.releaseNotes ? (
            <div className="update-card__notes">
              <span className="capability-block__label">Release notes</span>
              <pre>{updateStatus.releaseNotes}</pre>
            </div>
          ) : null}

          <div className="update-card__actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={checkUpdatesDisabled}
              onClick={() => onCheckForUpdates?.()}
            >
              <Icon name="refresh" size={15} />
              {updatePhase === 'checking' || busyAction === 'update-check'
                ? 'Checking…'
                : 'Check for updates'}
            </button>
            {updatePhase === 'available' ? (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busyAction !== null}
                onClick={() => onDownloadUpdate?.()}
              >
                <Icon name="arrowDown" size={15} />
                {busyAction === 'update-download'
                  ? 'Updating…'
                  : `Update${
                      updateStatus?.availableVersion ? ` to v${updateStatus.availableVersion}` : ' now'
                    }`}
              </button>
            ) : null}
            {updatePhase === 'downloaded' ? (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busyAction !== null}
                onClick={() => onInstallUpdate?.()}
              >
                <Icon name="check" size={15} />
                {busyAction === 'update-install' ? 'Installing…' : 'Restart & install'}
              </button>
            ) : null}
          </div>
        </section>

        <section className="card settings-card settings-card--wide">
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="database" size={20} />
            </div>
            <div className="settings-card__titles">
              <h2>Application</h2>
              <p>Local metadata and runtime information</p>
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
        </section>
      </div>
    </div>
  )
}
