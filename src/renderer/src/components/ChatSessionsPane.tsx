import { useEffect, useRef, useState } from 'react'
import type { ChatSessionSummary } from '@shared/contracts'
import type { ChatWorkspaceController } from '../hooks/useChatWorkspace'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import { Icon } from './Icon'

interface ChatSessionsPaneProps {
  chat: ChatWorkspaceController
  onCollapsePane: () => void
}

interface OpenMenuState {
  sessionId: string
  top: number
  left: number
}

const MENU_WIDTH = 176
const MENU_HEIGHT = 176

export function ChatSessionsPane({
  chat,
  onCollapsePane
}: ChatSessionsPaneProps): React.JSX.Element {
  const [openMenu, setOpenMenu] = useState<OpenMenuState | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const activeMenuSession: ChatSessionSummary | null = openMenu
    ? (chat.sessions.find((session) => session.id === openMenu.sessionId) ?? null)
    : null

  useEffect(() => {
    if (!openMenu) {
      return
    }
    if (!activeMenuSession) {
      setOpenMenu(null)
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return
      }
      if (target instanceof Element && target.closest('.chat-session__more')) {
        return
      }
      setOpenMenu(null)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpenMenu(null)
      }
    }
    const handleScroll = (): void => setOpenMenu(null)
    const listEl = listRef.current
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    listEl?.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
      listEl?.removeEventListener('scroll', handleScroll)
    }
  }, [activeMenuSession, openMenu])

  function toggleMenu(session: ChatSessionSummary, rect: DOMRect): void {
    setOpenMenu((current) => {
      if (current?.sessionId === session.id) {
        return null
      }
      const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
      const top = Math.max(
        8,
        Math.min(rect.bottom + 4, window.innerHeight - MENU_HEIGHT - 8)
      )
      return { sessionId: session.id, top, left }
    })
  }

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

      <div className="chat-sessions__list" ref={listRef} data-testid="chat-sessions-list">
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
          chat.visibleSessions.map((session) => {
            const isRenaming = chat.renamingSessionId === session.id
            const menuOpen = openMenu?.sessionId === session.id
            return (
              <div
                key={session.id}
                className={`chat-session-wrap ${
                  session.id === chat.selectedSessionId ? 'is-active' : ''
                } ${menuOpen ? 'is-menu-open' : ''}`}
              >
                {isRenaming ? (
                  <input
                    type="text"
                    className="chat-session__rename-input"
                    aria-label="Chat title"
                    value={chat.renameValue}
                    autoFocus
                    maxLength={200}
                    disabled={chat.headerAction === 'rename'}
                    onChange={(event) => chat.setRenameValue(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void chat.handleSubmitRename()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        chat.handleCancelRename()
                      }
                    }}
                    onBlur={() => {
                      if (chat.headerActionRef.current !== 'rename') {
                        chat.handleCancelRename()
                      }
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className={`chat-session ${
                        session.id === chat.selectedSessionId ? 'is-active' : ''
                      }`}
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
                    <button
                      type="button"
                      className={`chat-session__more ${menuOpen ? 'is-open' : ''}`}
                      aria-label={`Chat actions for ${session.title}`}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      data-testid={`chat-session-menu-btn-${session.id}`}
                      title="Chat actions"
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleMenu(session, event.currentTarget.getBoundingClientRect())
                      }}
                    >
                      <Icon name="more" size={14} />
                    </button>
                  </>
                )}
              </div>
            )
          })
        )}
      </div>

      {openMenu && activeMenuSession ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Chat session actions"
          data-testid="chat-session-menu"
          className="chat-session-menu"
          style={{ top: `${openMenu.top}px`, left: `${openMenu.left}px` }}
        >
          <button
            type="button"
            role="menuitem"
            className="chat-session-menu__item"
            disabled={chat.headerAction !== null || chat.sessionAction !== null}
            onClick={() => {
              const id = activeMenuSession.id
              setOpenMenu(null)
              chat.handleStartRename(id)
            }}
          >
            <Icon name="pencil" size={13} />
            <span>Rename</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-session-menu__item"
            disabled={chat.headerAction !== null || chat.sessionAction !== null}
            onClick={() => {
              const id = activeMenuSession.id
              setOpenMenu(null)
              void chat.handleTogglePin(id)
            }}
          >
            <Icon name="arrowUp" size={13} />
            <span>{activeMenuSession.pinned ? 'Unpin' : 'Pin'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-session-menu__item"
            disabled={chat.headerAction !== null || chat.sessionAction !== null}
            onClick={() => {
              const id = activeMenuSession.id
              setOpenMenu(null)
              void chat.handleExportSession(id)
            }}
          >
            <Icon name="download" size={13} />
            <span>Export</span>
          </button>
          <div className="chat-session-menu__divider" />
          <button
            type="button"
            role="menuitem"
            className="chat-session-menu__item chat-session-menu__item--danger"
            disabled={chat.sessionAction !== null}
            onClick={() => {
              const id = activeMenuSession.id
              setOpenMenu(null)
              void chat.handleDeleteSession(id)
            }}
          >
            <Icon name="trash" size={13} />
            <span>Delete chat</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
