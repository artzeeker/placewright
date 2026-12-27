import { useEffect, useState } from 'react'
import {
  type AgentDetection,
  type AgentFeature,
  type AgentId,
  type AppInfo,
  type AppPreferencesUpdate,
  type AppUpdateStatus,
  type ChatPermissionMode,
  type FeatureAgentConfig,
  type Settings,
  type StartupView,
  type UiDensity
} from '@shared/contracts'
import { AgentModelPicker, EffortSelect, ModelSelect } from './AgentModelPicker'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import '../styles/views-quiet-studio.css'

interface AppSettingsViewProps {
  settings: Settings | null
  agents?: AgentDetection[]
  activeProjectId?: string | null
  appInfo: AppInfo | null
  busyAction: string | null
  updateStatus?: AppUpdateStatus | null
  onUpdatePreferences: (patch: AppPreferencesUpdate) => void
  onSelectDefaultAgent?: (agentId: AgentId) => void
  onSetDefaultAgentModel?: (agentId: AgentId, modelId: string | null) => void
  onSetDefaultAgentEffort?: (agentId: AgentId, effort: string | null) => void
  onSetDefaultAgentPermission?: (
    agentId: AgentId,
    mode: ChatPermissionMode | null
  ) => void
  onSetFeatureAgent?: (feature: AgentFeature, config: FeatureAgentConfig) => void
  onSetDesktopNotifications?: (enabled: boolean) => void
  onSetAutoCheckUpdates?: (enabled: boolean) => void
  onCheckForUpdates?: () => void
  onDownloadUpdate?: () => void
  onInstallUpdate?: () => void
  onOpenAgentSettings: () => void
  onOpenSetupWizard?: () => void
}

const PERMISSION_LABELS: Record<ChatPermissionMode, string> = {
  ask: 'Ask every time',
  'auto-read': 'Auto-approve reads',
  'auto-edit': 'Auto-approve workspace edits',
  'full-auto': 'Allow all (Autonomous)'
}

const PERMISSION_DESCRIPTIONS: Record<ChatPermissionMode, string> = {
  ask: 'Always pause and ask before running any tool call (safest default).',
  'auto-read': 'Automatically approve read/search/screenshot calls; ask before edits or commands.',
  'auto-edit':
    'Automatically approve reads and workspace file edits; ask before running shell commands, deletes, or cloud uploads.',
  'full-auto': 'Approve all tool calls automatically without prompting (use with caution).'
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

export function AppSettingsView({
  settings,
  agents = [],
  activeProjectId = null,
  appInfo,
  busyAction,
  updateStatus,
  onUpdatePreferences,
  onSelectDefaultAgent,
  onSetDefaultAgentModel,
  onSetDefaultAgentEffort,
  onSetDefaultAgentPermission,
  onSetFeatureAgent,
  onSetDesktopNotifications,
  onSetAutoCheckUpdates,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenAgentSettings,
  onOpenSetupWizard
}: AppSettingsViewProps): React.JSX.Element {
  const [defaultProjectsDir, setDefaultProjectsDir] = useState('')
  const [pickingDefaultDir, setPickingDefaultDir] = useState(false)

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

  const defaultPermissionMode: ChatPermissionMode =
    settings?.defaultPermissionMode ?? 'ask'
  const uiDensity: UiDensity = settings?.uiDensity ?? 'comfortable'
  const editorFontSize = settings?.editorFontSize ?? 13
  const startupView: StartupView = settings?.startupView ?? 'projects'
  const notificationsEnabled = settings?.desktopNotifications ?? true
  const autoCheckUpdatesEnabled =
    settings?.autoCheckUpdates ?? updateStatus?.autoCheckEnabled ?? true
  const updateSupported = updateStatus?.supported ?? false
  const updatePhase = updateStatus?.phase
  const updateBadge = updatePhaseMeta(updatePhase)
  const busy = busyAction !== null
  const sortedAgents = [...agents].sort((a, b) => {
    const aReady = a.status === 'ready' ? 0 : 1
    const bReady = b.status === 'ready' ? 0 : 1
    if (aReady !== bReady) return aReady - bReady
    return a.name.localeCompare(b.name)
  })

  return (
    <div className="view settings-view" data-testid="app-settings-view">
      <header className="page-header">
        <div>
          <p className="eyebrow">Preferences</p>
          <h1>App Settings</h1>
          <p className="page-subtitle">
            Customize Placewright&apos;s defaults, chat permissions, editor appearance, startup
            behavior, and updates.
          </p>
        </div>
        <div className="page-header__actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onOpenAgentSettings}
          >
            <Icon name="cpu" size={16} />
            Agent &amp; MCP
          </button>
          {onOpenSetupWizard ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onOpenSetupWizard}
              disabled={busy}
            >
              <Icon name="sparkles" size={16} />
              Run Setup Wizard
            </button>
          ) : null}
        </div>
      </header>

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
              <h2>Default AI Agent &amp; Models</h2>
              <p>
                Set your global default agent and model, or assign a different agent and model
                independently to Chat, 3D Assets, and Git AI Commit.
              </p>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 14,
              marginBottom: 14
            }}
          >
            <div className="override-form">
              <label htmlFor="global-default-agent">Global default agent</label>
              <select
                id="global-default-agent"
                data-testid="global-default-agent-select"
                value={settings?.activeAgentId ?? ''}
                disabled={!settings || busy || agents.length === 0}
                onChange={(e) => onSelectDefaultAgent?.(e.target.value as AgentId)}
                style={{ width: '100%', height: 34 }}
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
              <label>Global default model</label>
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
                placeholder="Agent built-in default"
                onChange={(modelId) => {
                  if (settings?.activeAgentId) {
                    onSetDefaultAgentModel?.(settings.activeAgentId, modelId)
                  }
                }}
                style={{ width: '100%' }}
              />
            </div>

            <div className="override-form">
              <label>Global default effort</label>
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
                placeholder="Agent built-in default"
                onChange={(effort) => {
                  if (settings?.activeAgentId) {
                    onSetDefaultAgentEffort?.(settings.activeAgentId, effort)
                  }
                }}
                style={{ width: '100%', height: 34 }}
              />
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 14,
              paddingTop: 12,
              borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.08))'
            }}
          >
            {([
              ['chat', 'Chat default'],
              ['assets', '3D Assets default'],
              ['git', 'Git AI Commit default']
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
        </section>

        <section
          className="card settings-card settings-card--wide"
          data-testid="app-settings-detected-agents-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="sparkles" size={18} />
            </div>
            <div className="settings-card__titles">
              <h2>Detected Agents — Per-Agent Defaults</h2>
              <p>
                Configure default model, reasoning effort, and permission override individually
                for each agent detected on this machine.
              </p>
            </div>
          </div>

          {sortedAgents.length === 0 ? (
            <p className="field-hint">
              No ACP agents detected yet. Open Agent &amp; MCP to inspect or add custom agents.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {sortedAgents.map((candidate) => {
                const isReady = candidate.status === 'ready'
                const isGlobal = settings?.activeAgentId === candidate.id
                const modelVal = settings?.defaultModelByAgent?.[candidate.id] ?? null
                const effortVal = settings?.defaultEffortByAgent?.[candidate.id] ?? null
                const permOverride = settings?.defaultPermissionByAgent?.[candidate.id] ?? ''
                return (
                  <div
                    key={candidate.id}
                    data-testid={`agent-defaults-row-${candidate.id}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      padding: 12,
                      borderRadius: 10,
                      border: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
                      background: 'rgba(255,255,255,0.02)'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>{candidate.name}</strong>
                      <StatusPill tone={isReady ? 'success' : 'warning'} dot>
                        {isReady ? 'Ready' : 'Not ready'}
                      </StatusPill>
                      {candidate.version ? (
                        <StatusPill tone="neutral">{candidate.version}</StatusPill>
                      ) : null}
                      {isGlobal ? <StatusPill tone="accent">Global Default</StatusPill> : null}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                        gap: 10
                      }}
                    >
                      <div className="override-form">
                        <label>Default model</label>
                        <ModelSelect
                          agentId={candidate.id}
                          modelId={modelVal}
                          projectId={activeProjectId}
                          disabled={!settings || busy || !isReady}
                          ariaLabel={`Default model for ${candidate.name}`}
                          testId={`agent-default-model-${candidate.id}`}
                          placeholder="Agent built-in default"
                          onChange={(nextModel) =>
                            onSetDefaultAgentModel?.(candidate.id, nextModel)
                          }
                          style={{ width: '100%' }}
                        />
                      </div>

                      <div className="override-form">
                        <label>Default effort</label>
                        <EffortSelect
                          agentId={candidate.id}
                          effort={effortVal}
                          projectId={activeProjectId}
                          disabled={!settings || busy || !isReady}
                          ariaLabel={`Default effort for ${candidate.name}`}
                          testId={`agent-default-effort-${candidate.id}`}
                          placeholder="Agent built-in default"
                          onChange={(nextEffort) =>
                            onSetDefaultAgentEffort?.(candidate.id, nextEffort)
                          }
                          style={{ width: '100%', height: 32 }}
                        />
                      </div>

                      <div className="override-form">
                        <label>Permission (override global)</label>
                        <select
                          className="assets-select"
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
                          style={{ width: '100%', height: 32 }}
                        >
                          <option value="">
                            Inherit global ({PERMISSION_LABELS[defaultPermissionMode]})
                          </option>
                          <option value="ask">Ask every time</option>
                          <option value="auto-read">Auto-approve reads</option>
                          <option value="auto-edit">Auto-approve workspace edits</option>
                          <option value="full-auto">Allow all (Autonomous)</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        <section
          className="card settings-card settings-card--wide"
          data-testid="app-settings-permissions-card"
        >
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="shield" size={18} />
            </div>
            <div className="settings-card__titles">
              <h2>Chat &amp; Permissions</h2>
              <p>
                Default permission policy applied when creating new chats. You can still change
                it per chat inside the composer toolbar.
              </p>
            </div>
          </div>

          <div className="override-form">
            <label htmlFor="default-permission-mode">Default chat permission mode</label>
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
              style={{ width: '100%', maxWidth: 360, height: 36 }}
            >
              <option value="ask">Ask every time (Recommended)</option>
              <option value="auto-read">Auto-approve reads</option>
              <option value="auto-edit">Auto-approve workspace edits</option>
              <option value="full-auto">Allow all (Autonomous)</option>
            </select>
            <p className="field-hint">{PERMISSION_DESCRIPTIONS[defaultPermissionMode]}</p>
          </div>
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
              <h2>Interface &amp; Editor</h2>
              <p>Tune spacing, editor legibility, and where Placewright opens on launch.</p>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 16
            }}
          >
            <div className="override-form">
              <label htmlFor="app-ui-density">Workspace density</label>
              <select
                id="app-ui-density"
                data-testid="app-ui-density-select"
                value={uiDensity}
                disabled={!settings || busy}
                onChange={(event) =>
                  onUpdatePreferences({ uiDensity: event.target.value as UiDensity })
                }
                style={{ width: '100%', height: 36 }}
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </div>

            <div className="override-form">
              <label htmlFor="app-editor-font-size">Code editor font size</label>
              <select
                id="app-editor-font-size"
                data-testid="app-editor-font-size-select"
                value={String(editorFontSize)}
                disabled={!settings || busy}
                onChange={(event) =>
                  onUpdatePreferences({ editorFontSize: Number(event.target.value) })
                }
                style={{ width: '100%', height: 36 }}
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
                style={{ width: '100%', height: 36 }}
              >
                <option value="projects">Projects</option>
                <option value="chat">Chat</option>
                <option value="code">Code</option>
                <option value="assets">Assets (3D Forge)</option>
                <option value="studio">Studio</option>
              </select>
            </div>
          </div>

          <div className="notification-toggle-row" style={{ marginTop: 18 }}>
            <div className="notification-toggle-row__text">
              <label htmlFor="app-desktop-notifications-toggle">Desktop notifications</label>
              <p className="field-hint">
                Notify when an agent requests permission or finishes a turn while Placewright is in
                the background.
              </p>
            </div>
            <label className="quiet-switch">
              <input
                id="app-desktop-notifications-toggle"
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
              <h2>Workspace &amp; Default Projects Folder</h2>
              <p>Pre-filled when creating or cloning Roblox projects.</p>
            </div>
          </div>
          <div className="input-group">
            <input
              type="text"
              value={defaultProjectsDir}
              readOnly
              aria-label="Default projects folder"
              placeholder="Documents\\Placewright Projects"
            />
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => void handlePickDefaultProjectsDir()}
              disabled={pickingDefaultDir}
            >
              <Icon name="folder" size={15} />
              {pickingDefaultDir ? 'Choosing…' : 'Browse…'}
            </button>
          </div>
        </section>

        <section className="card settings-card settings-card--wide">
          <div className="settings-card__head">
            <div className="settings-card__icon" aria-hidden="true">
              <Icon name="arrowDown" size={18} />
            </div>
            <div className="settings-card__titles">
              <h2>Updates &amp; About</h2>
              <p>Check for updates and inspect local Placewright data paths.</p>
            </div>
            <StatusPill tone={updateBadge.tone} dot>
              {updateBadge.label}
            </StatusPill>
          </div>

          <div className="notification-toggle-row">
            <div className="notification-toggle-row__text">
              <label htmlFor="app-auto-check-updates-toggle">Automatically check for updates</label>
              <p className="field-hint">
                Check GitHub Releases shortly after startup. Clicking Update downloads, installs
                silently, and restarts automatically.
              </p>
            </div>
            <label className="quiet-switch">
              <input
                id="app-auto-check-updates-toggle"
                className="quiet-switch__input"
                type="checkbox"
                checked={autoCheckUpdatesEnabled}
                onChange={(event) => onSetAutoCheckUpdates?.(event.target.checked)}
                disabled={!settings || busy}
              />
              <span className="quiet-switch__track" aria-hidden="true">
                <span className="quiet-switch__thumb" />
              </span>
            </label>
          </div>

          <div className="update-card__actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={
                !updateSupported ||
                updatePhase === 'checking' ||
                updatePhase === 'downloading' ||
                busy
              }
              onClick={() => onCheckForUpdates?.()}
            >
              <Icon name="refresh" size={15} />
              Check for updates
            </button>
            {updatePhase === 'available' ? (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={() => onDownloadUpdate?.()}
              >
                {updateStatus?.phase === 'available' && busy ? 'Updating…' : 'Update now'}
              </button>
            ) : null}
            {updatePhase === 'downloaded' ? (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={() => onInstallUpdate?.()}
              >
                Restart &amp; install
              </button>
            ) : null}
          </div>

          <dl className="detail-grid detail-grid--three" style={{ marginTop: 16 }}>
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
