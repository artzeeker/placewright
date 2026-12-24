import type { AgentDetection } from '@shared/contracts'
import { Icon } from './Icon'
import { agentStatusLabel, agentStatusTone } from '../lib/format'

export type View = 'projects' | 'code' | 'git' | 'chat' | 'studio' | 'settings'

export function Sidebar({
  view,
  projectCount,
  agent,
  version,
  onNavigate
}: {
  view: View
  projectCount: number
  agent: AgentDetection | null
  version: string
  onNavigate: (view: View) => void
}): React.JSX.Element {
  const tone = agentStatusTone(agent?.status)

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand__mark" aria-hidden="true">
          P
        </div>
        <div>
          <div className="brand__name">Placewright</div>
          <div className="brand__tagline">Roblox game studio</div>
        </div>
      </div>

      <nav className="nav" aria-label="Primary">
        <button
          type="button"
          className={`nav__item ${view === 'projects' ? 'is-active' : ''}`}
          aria-current={view === 'projects' ? 'page' : undefined}
          onClick={() => onNavigate('projects')}
        >
          <Icon name="folder" size={18} />
          <span>Projects</span>
          {projectCount > 0 ? <span className="nav__count">{projectCount}</span> : null}
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'git' ? 'is-active' : ''}`}
          aria-current={view === 'git' ? 'page' : undefined}
          onClick={() => onNavigate('git')}
        >
          <Icon name="git" size={18} />
          <span>Git</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'code' ? 'is-active' : ''}`}
          aria-current={view === 'code' ? 'page' : undefined}
          onClick={() => onNavigate('code')}
        >
          <Icon name="code" size={18} />
          <span>Code</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'chat' ? 'is-active' : ''}`}
          aria-current={view === 'chat' ? 'page' : undefined}
          onClick={() => onNavigate('chat')}
        >
          <Icon name="message" size={18} />
          <span>Chat</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'studio' ? 'is-active' : ''}`}
          aria-current={view === 'studio' ? 'page' : undefined}
          onClick={() => onNavigate('studio')}
        >
          <Icon name="studio" size={18} />
          <span>Studio</span>
        </button>
        <button
          type="button"
          className={`nav__item ${view === 'settings' ? 'is-active' : ''}`}
          aria-current={view === 'settings' ? 'page' : undefined}
          onClick={() => onNavigate('settings')}
        >
          <Icon name="settings" size={18} />
          <span>Agent &amp; Settings</span>
        </button>
      </nav>

      <div className="sidebar__spacer" />

      <button
        type="button"
        className="agent-card"
        onClick={() => onNavigate('settings')}
        title="Open agent settings"
      >
        <div className="agent-card__top">
          <span className={`status-dot status-dot--${tone}`} aria-hidden="true" />
          <span className="agent-card__label">AI agent</span>
        </div>
        <div className="agent-card__name">{agent?.name ?? 'DeepSeek Harness'}</div>
        <div className="agent-card__status">
          {agentStatusLabel(agent?.status)}
          {agent?.version ? ` · ${agent.version}` : ''}
        </div>
        <span className="agent-card__link">
          Agent settings <Icon name="arrowRight" size={13} />
        </span>
      </button>

      <div className="sidebar__footer">
        <Icon name="spark" size={13} />
        <span>Placewright {version ? `v${version}` : ''}</span>
      </div>
    </aside>
  )
}
