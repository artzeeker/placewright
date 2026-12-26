import type { AgentDetection } from '@shared/contracts'
import { Icon } from './Icon'
import { agentStatusLabel, agentStatusTone } from '../lib/format'

export type View =
  | 'projects'
  | 'code'
  | 'git'
  | 'chat'
  | 'assets'
  | 'studio'
  | 'settings'
  | 'app-settings'

export function Sidebar({
  view,
  projectCount,
  agent,
  version,
  onNavigate,
  collapsed = false,
  onToggleCollapse,
  pendingChangesCount = 0,
  gitDirtyCount = 0,
  studioLive = false,
  updateAvailable = false
}: {
  view: View
  projectCount: number
  agent: AgentDetection | null
  version: string
  onNavigate: (view: View) => void
  collapsed?: boolean
  onToggleCollapse?: () => void
  pendingChangesCount?: number
  gitDirtyCount?: number
  studioLive?: boolean
  updateAvailable?: boolean
}): React.JSX.Element {
  const tone = agentStatusTone(agent?.status)
  const hasPendingChanges = pendingChangesCount > 0
  const hasGitChanges = gitDirtyCount > 0

  return (
    <aside className={`sidebar ${collapsed ? 'is-collapsed' : ''}`} aria-label="Primary sidebar">
      <div className="brand">
        <button
          type="button"
          className="brand__mark"
          aria-label="Toggle sidebar"
          title="Toggle sidebar (Ctrl+B)"
          onClick={onToggleCollapse}
        >
          <Icon name="brandMark" size={15} />
        </button>
        <div className="brand__text">
          <div className="brand__name">Placewright</div>
          <div className="brand__tagline">Roblox game studio</div>
        </div>
      </div>

      <nav className="nav" aria-label="Primary">
        <button
          type="button"
          className={`nav__item ${view === 'projects' ? 'is-active' : ''}`}
          aria-label="Projects"
          title="Projects"
          aria-current={view === 'projects' ? 'page' : undefined}
          onClick={() => onNavigate('projects')}
        >
          <Icon name="folder" size={18} />
          <span className="nav__label">Projects</span>
          {projectCount > 0 ? <span className="nav__count">{projectCount}</span> : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'git' ? 'is-active' : ''}`}
          aria-label="Git"
          title="Git"
          aria-current={view === 'git' ? 'page' : undefined}
          onClick={() => onNavigate('git')}
        >
          <Icon name="git" size={18} />
          <span className="nav__label">Git</span>
          {hasGitChanges ? (
            <span
              className="nav__dot nav__dot--git"
              aria-hidden="true"
              data-testid="nav-git-dirty-dot"
            />
          ) : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'code' ? 'is-active' : ''}`}
          aria-label="Code"
          title="Code"
          aria-current={view === 'code' ? 'page' : undefined}
          onClick={() => onNavigate('code')}
        >
          <Icon name="code" size={18} />
          <span className="nav__label">Code</span>
          {hasPendingChanges ? (
            <span
              className="nav__dot nav__dot--pending"
              aria-hidden="true"
              data-testid="nav-pending-changes-dot"
            />
          ) : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'chat' ? 'is-active' : ''}`}
          aria-label="Chat"
          title="Chat"
          aria-current={view === 'chat' ? 'page' : undefined}
          onClick={() => onNavigate('chat')}
        >
          <Icon name="message" size={18} />
          <span className="nav__label">Chat</span>
          {hasPendingChanges ? (
            <span
              className="nav__dot nav__dot--pending"
              aria-hidden="true"
              data-testid="nav-pending-changes-dot"
            />
          ) : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'assets' ? 'is-active' : ''}`}
          aria-label="Assets"
          title="3D Asset Forge"
          aria-current={view === 'assets' ? 'page' : undefined}
          onClick={() => onNavigate('assets')}
        >
          <Icon name="cube" size={18} />
          <span className="nav__label">Assets</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'studio' ? 'is-active' : ''}`}
          aria-label="Studio"
          title="Studio"
          aria-current={view === 'studio' ? 'page' : undefined}
          onClick={() => onNavigate('studio')}
        >
          <Icon name="studio" size={18} />
          <span className="nav__label">Studio</span>
          {studioLive ? (
            <span
              className="nav__dot nav__dot--live"
              aria-hidden="true"
              data-testid="nav-studio-live-dot"
            />
          ) : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'settings' ? 'is-active' : ''}`}
          aria-label="Agent & Settings"
          title="Agent & Settings"
          aria-current={view === 'settings' ? 'page' : undefined}
          onClick={() => onNavigate('settings')}
        >
          <Icon name="cpu" size={18} />
          <span className="nav__label">Agent &amp; Settings</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'app-settings' ? 'is-active' : ''}`}
          aria-label="App Settings"
          title="App Settings"
          aria-current={view === 'app-settings' ? 'page' : undefined}
          onClick={() => onNavigate('app-settings')}
        >
          <Icon name="settings" size={18} />
          <span className="nav__label">App Settings</span>
        </button>
      </nav>

      <div className="sidebar__spacer" />

      <button
        type="button"
        className="agent-card"
        aria-label="Open agent settings"
        title="Open agent settings"
        onClick={() => onNavigate('settings')}
      >
        <span className="agent-card__top">
          <span className={`status-dot status-dot--${tone}`} aria-hidden="true" />
          <span className="agent-card__label">AI agent</span>
        </span>
        <span className="agent-card__name">{agent?.name ?? 'Agent'}</span>
        <span className="agent-card__status">
          {agentStatusLabel(agent?.status)}
          {agent?.version ? ` · ${agent.version}` : ''}
        </span>
        <span className="agent-card__link">
          Agent settings <Icon name="arrowRight" size={13} />
        </span>
      </button>

      <button
        type="button"
        className={`sidebar__footer ${updateAvailable ? 'has-update' : ''}`}
        title={
          updateAvailable
            ? 'An update is available — open Agent & Settings'
            : 'Open Agent & Settings'
        }
        onClick={() => onNavigate('settings')}
      >
        <Icon name="brandMark" size={12} />
        <span>Placewright {version ? `v${version}` : ''}</span>
        {updateAvailable ? (
          <span
            className="sidebar__update-dot"
            aria-label="Update available"
            data-testid="sidebar-update-dot"
          />
        ) : null}
      </button>
    </aside>
  )
}
