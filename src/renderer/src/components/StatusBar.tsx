import type { AgentDetection, AppInfo, AppUpdateStatus } from '@shared/contracts'
import type { StudioChromeState } from '../hooks/useStudioChromeState'
import { agentStatusLabel, agentStatusTone } from '../lib/format'
import { Icon } from './Icon'
import type { AppView, SettingsTab } from './TopTabBar'

interface StatusBarProps {
  view: AppView
  inProject: boolean
  activeAgent: AgentDetection | null
  gitBranch: string | null
  gitDirtyCount: number
  pendingChangesCount: number
  codeDirty: boolean
  mcpReadyCount: number
  mcpTotalCount: number
  appInfo: AppInfo | null
  updateStatus: AppUpdateStatus | null
  studioChrome: StudioChromeState
  onNavigate: (view: AppView) => void
  onOpenSettings: (tab?: SettingsTab) => void
  onOpenEnvironment: () => void
  onOpenGit: () => void
  onOpenDiff: () => void
  onOpenEditor: () => void
  onToggleLeftPane: () => void
  onToggleRightPane: () => void
}

export function StatusBar({
  view,
  inProject,
  activeAgent,
  gitBranch,
  gitDirtyCount,
  pendingChangesCount,
  codeDirty,
  mcpReadyCount,
  mcpTotalCount,
  appInfo,
  updateStatus,
  studioChrome,
  onNavigate,
  onOpenSettings,
  onOpenEnvironment,
  onOpenGit,
  onOpenDiff,
  onOpenEditor,
  onToggleLeftPane,
  onToggleRightPane
}: StatusBarProps): React.JSX.Element {
  const agentTone = agentStatusTone(activeAgent?.status)
  const {
    environmentStatus,
    environmentLabel,
    environmentTitle,
    studioReady,
    isPlaying,
    rojoEnabled,
    rojoForThisProject,
    rojoForOtherProject,
    rojoState,
    rojoLabel,
    rojoTitle,
    sceneStatus,
    busy
  } = studioChrome

  const showUpdateItem =
    updateStatus?.phase === 'available' ||
    updateStatus?.phase === 'downloading' ||
    updateStatus?.phase === 'downloaded'
  const updateLabel =
    updateStatus?.phase === 'downloaded'
      ? 'Restart'
      : updateStatus?.phase === 'downloading'
        ? `Updating ${updateStatus.downloadPercent ?? 0}%`
        : 'Update'

  return (
    <footer className="statusbar" data-testid="app-status-bar" aria-label="Status bar">
      <div className="statusbar__left">
        {inProject && gitBranch ? (
          <button
            type="button"
            className="statusbar__item"
            data-testid="statusbar-git"
            title={`Git branch: ${gitBranch}${gitDirtyCount > 0 ? ` (${gitDirtyCount} changed)` : ''}`}
            onClick={onOpenGit}
          >
            <Icon name="git" size={11} />
            <span className="statusbar__label">{gitBranch}</span>
            {gitDirtyCount > 0 ? <span className="statusbar__count">{gitDirtyCount}</span> : null}
          </button>
        ) : null}

        {inProject && pendingChangesCount > 0 ? (
          <button
            type="button"
            className="statusbar__item statusbar__item--accent"
            data-testid="statusbar-changes"
            title={`${pendingChangesCount} pending AI change${pendingChangesCount === 1 ? '' : 's'} to review`}
            onClick={onOpenDiff}
          >
            <span className="status-dot status-dot--accent" aria-hidden="true" />
            <span>{pendingChangesCount} pending</span>
          </button>
        ) : null}

        {inProject ? (
          <button
            type="button"
            className={`statusbar__item ${rojoForThisProject ? 'statusbar__item--live' : ''}`}
            aria-label={rojoForThisProject ? 'Stop Rojo server' : 'Start Rojo server'}
            title={rojoTitle}
            disabled={busy !== null || rojoForOtherProject || (!rojoForThisProject && !rojoEnabled)}
            onClick={() => void studioChrome.handleToggleRojo()}
            data-testid="topbar-rojo"
          >
            {rojoForThisProject ? (
              <span
                className={`status-dot status-dot--${
                  rojoState === 'running' ? 'success' : 'warning'
                }`}
                aria-hidden="true"
              />
            ) : (
              <Icon name="terminal" size={11} />
            )}
            <span>
              {busy === 'rojo' ? (rojoForThisProject ? 'Stopping…' : 'Starting…') : rojoLabel}
            </span>
          </button>
        ) : null}

        {inProject ? (
          <button
            type="button"
            className={`statusbar__item ${studioReady ? 'statusbar__item--live' : ''}`}
            data-testid="statusbar-studio"
            title={
              isPlaying
                ? 'Roblox Studio is playtesting — open Studio tab'
                : studioReady
                  ? 'Roblox Studio connected — open Studio tab'
                  : 'Roblox Studio is offline — open Studio tab'
            }
            onClick={() => onNavigate('studio')}
          >
            <span
              className={`status-dot status-dot--${
                isPlaying ? 'warning' : studioReady ? 'success' : 'neutral'
              }`}
              aria-hidden="true"
            />
            <span>{isPlaying ? 'Playing' : studioReady ? 'Studio' : 'Studio offline'}</span>
          </button>
        ) : null}

        {inProject && sceneStatus?.needsStudioReload ? (
          <button
            type="button"
            className="statusbar__item statusbar__item--warning"
            onClick={() => void studioChrome.handleOpenStudio()}
            disabled={busy !== null || !rojoEnabled}
            title="Git updated place/*.rbxlx. Click to reopen in Roblox Studio."
            data-testid="topbar-reload-studio"
          >
            <span className="status-dot status-dot--warning" aria-hidden="true" />
            <span>Reload Studio</span>
          </button>
        ) : null}

        {inProject ? (
          <button
            type="button"
            className={`statusbar__item ${
              environmentStatus && !environmentStatus.ready ? 'statusbar__item--warning' : ''
            }`}
            aria-label={`Project environment: ${environmentTitle}`}
            title={environmentTitle}
            onClick={onOpenEnvironment}
            data-testid="topbar-environment"
          >
            <span
              className={`status-dot status-dot--${
                !environmentStatus ? 'neutral' : environmentStatus.ready ? 'success' : 'warning'
              }`}
              aria-hidden="true"
            />
            <span>{environmentLabel}</span>
          </button>
        ) : null}
      </div>

      <div className="statusbar__right">
        {inProject && codeDirty ? (
          <button
            type="button"
            className="statusbar__item statusbar__item--warning"
            data-testid="statusbar-unsaved"
            title="You have unsaved editor changes"
            onClick={onOpenEditor}
          >
            <span className="status-dot status-dot--warning" aria-hidden="true" />
            <span>Unsaved</span>
          </button>
        ) : null}

        <button
          type="button"
          className="statusbar__item"
          data-testid="statusbar-agent"
          title={`${activeAgent?.name ?? 'Agent'}: ${agentStatusLabel(activeAgent?.status)}`}
          onClick={() => onOpenSettings('agents')}
        >
          <span className={`status-dot status-dot--${agentTone}`} aria-hidden="true" />
          <span className="statusbar__label">{activeAgent?.name ?? 'Agent'}</span>
        </button>

        {mcpTotalCount > 0 || inProject ? (
          <button
            type="button"
            className="statusbar__item"
            data-testid="statusbar-mcp"
            title="Configure MCP servers"
            onClick={() => onOpenSettings('integrations')}
          >
            <Icon name="plug" size={11} />
            <span>MCP {mcpReadyCount}</span>
          </button>
        ) : null}

        {showUpdateItem ? (
          <button
            type="button"
            className="statusbar__item statusbar__item--accent"
            data-testid="statusbar-update"
            title="Open updates settings"
            onClick={() => onOpenSettings('updates')}
          >
            <Icon name="download" size={11} />
            <span>{updateLabel}</span>
          </button>
        ) : null}

        {view === 'workspace' ? (
          <>
            <span className="statusbar__sep" aria-hidden="true" />
            <button
              type="button"
              className="statusbar__icon-btn"
              aria-label="Toggle Chats pane"
              title="Toggle Chats pane"
              onClick={onToggleLeftPane}
            >
              <Icon name="panelLeft" size={12} />
            </button>
            <button
              type="button"
              className="statusbar__icon-btn"
              aria-label="Toggle Explorer and Git pane"
              title="Toggle Explorer and Git pane (Ctrl+B)"
              onClick={onToggleRightPane}
            >
              <Icon name="panelRight" size={12} />
            </button>
          </>
        ) : null}

        {appInfo?.version ? <span className="statusbar__version">v{appInfo.version}</span> : null}
      </div>
    </footer>
  )
}
