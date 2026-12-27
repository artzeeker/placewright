import type { ChatWorkspaceController } from '../hooks/useChatWorkspace'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import { Icon } from './Icon'

interface ChatSessionsPaneProps {
  chat: ChatWorkspaceController
  onCollapsePane: () => void
}

export function ChatSessionsPane({
  chat,
  onCollapsePane
}: ChatSessionsPaneProps): React.JSX.Element {
  return (
    <div className="chat-sessions-pane" data-testid="chat-sessions-pane">
      <div className="workspace-pane__head">
        <div className="chat-sessions-pane__title">
          <Icon name="message" size={13} />
          <span>Chats</span>
          <span className="workspace-tab-count">{chat.sessions.length}</span>
        </div>
        <button
          type="button"
          className="icon-btn workspace-pane-collapse"
          aria-label="Collapse Sessions pane"
          title="Collapse Sessions pane"
          onClick={onCollapsePane}
        >
          <Icon name="chevronLeft" size={14} />
        </button>
      </div>

      <div className="chat-sessions-pane__controls">
        <button
          type="button"
          className="btn btn--primary btn--small chat-sessions-pane__new"
          onClick={() => void chat.handleNewChat()}
          disabled={!chat.canCreateChat || chat.creating}
          title={
            chat.agentReady
              ? 'Start a new chat'
              : `${chat.activeAgentName} is not ready. Open Settings → Agents.`
          }
        >
          <Icon name={chat.creating ? 'refresh' : 'plus'} size={14} />
          {chat.creating ? 'Creating…' : 'New chat'}
        </button>

        {chat.sessions.length > 0 ? (
          <div className="chat-sessions__filter">
            <Icon name="search" size={13} />
            <input
              type="search"
              className="chat-sessions__filter-input"
              placeholder="Filter chats…"
              aria-label="Filter chats"
              value={chat.sessionFilter}
              onChange={(event) => chat.setSessionFilter(event.target.value)}
            />
          </div>
        ) : null}
      </div>

      <div className="chat-sessions__list" data-testid="chat-sessions-list">
        {!chat.sessionsLoaded ? (
          <div className="chat-sessions-pane__empty" role="status">
            Loading chats…
          </div>
        ) : chat.sessions.length === 0 ? (
          <p className="chat-sessions-pane__empty">No chats yet.</p>
        ) : chat.visibleSessions.length === 0 ? (
          <p className="chat-sessions__empty">
            No chats match &ldquo;{chat.sessionFilter.trim()}&rdquo;.
          </p>
        ) : (
          chat.visibleSessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className={`chat-session ${session.id === chat.selectedSessionId ? 'is-active' : ''}`}
              aria-current={session.id === chat.selectedSessionId ? 'true' : undefined}
              onClick={() => chat.handleSelectSession(session.id)}
            >
              <div className="chat-session__title-row">
                <span
                  className={`status-dot status-dot--${chatStateTone(session.state)}`}
                  aria-hidden="true"
                />
                <span className="chat-session__title">{session.title}</span>
                {session.pinned ? (
                  <span className="chat-session__pin" title="Pinned chat">
                    Pinned
                  </span>
                ) : null}
              </div>
              <div className="chat-session__meta">
                {chatStateLabel(session.state)} · {formatRelativeTime(session.updatedAt)}
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
