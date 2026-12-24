import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type {
  AgentDetection,
  AgentId,
  ChatEvent,
  ChangesPart,
  ChatSessionDetail,
  ChatSessionSummary,
  Project
} from '@shared/contracts'
import { agentDisplayName, isAgentId } from '@shared/contracts'
import { ChatTimeline } from './ChatTimeline'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'

interface ChatViewProps {
  activeProject: Project | null
  agent: AgentDetection | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  onSelectAgent: (agentId: AgentId) => void
  onGoProjects: () => void
  onGoSettings: () => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function toSummary(detail: ChatSessionDetail): ChatSessionSummary {
  return {
    id: detail.id,
    projectId: detail.projectId,
    title: detail.title,
    agentId: detail.agentId,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    state: detail.state,
    error: detail.error
  }
}

function upsertSession(
  sessions: ChatSessionSummary[],
  summary: ChatSessionSummary
): ChatSessionSummary[] {
  const exists = sessions.some((session) => session.id === summary.id)
  const next = exists
    ? sessions.map((session) => (session.id === summary.id ? summary : session))
    : [summary, ...sessions]
  return [...next].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function applyPartEvent(detail: ChatSessionDetail, event: ChatEvent): ChatSessionDetail {
  if (event.type === 'part_created') {
    if (detail.parts.some((part) => part.id === event.part.id)) {
      return detail
    }
    return {
      ...detail,
      parts: [...detail.parts, event.part].sort((left, right) => left.seq - right.seq)
    }
  }

  if (event.type === 'part_delta') {
    return {
      ...detail,
      parts: detail.parts.map((part) => {
        if (part.id !== event.partId) {
          return part
        }
        if (part.kind === 'agent_message' || part.kind === 'thinking') {
          return { ...part, text: part.text + event.delta }
        }
        return part
      })
    }
  }

  if (event.type === 'part_updated') {
    return {
      ...detail,
      parts: detail.parts.map((part) => (part.id === event.part.id ? event.part : part))
    }
  }

  return detail
}

const SUGGESTIONS = [
  "Explain this project's structure",
  'Suggest a first feature to build',
  'Review this folder for Roblox best practices'
]

export function ChatView({
  activeProject,
  agent,
  agents,
  activeAgentId,
  onSelectAgent,
  onGoProjects,
  onGoSettings
}: ChatViewProps) {
  const projectId = activeProject?.id ?? ''
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([])
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ChatSessionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [creating, setCreating] = useState(false)
  const [sessionAction, setSessionAction] = useState<'close' | 'delete' | null>(null)
  const [pendingPermissionId, setPendingPermissionId] = useState<string | null>(null)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [changeAction, setChangeAction] = useState<string | null>(null)
  const [changeErrors, setChangeErrors] = useState<Record<string, string>>({})

  const selectedRef = useRef<string | null>(null)
  const projectIdRef = useRef('')
  const timelineRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    selectedRef.current = selectedSessionId
  }, [selectedSessionId])

  useEffect(() => {
    projectIdRef.current = projectId
  }, [projectId])

  useEffect(() => {
    setSessions([])
    setSelectedSessionId(null)
    setDetail(null)
    setComposerError(null)
    setChangeAction(null)
    setChangeErrors({})
    setInput('')
    setSessionsLoaded(false)

    if (!projectId) {
      setSessionsLoaded(true)
      return
    }

    let cancelled = false
    void (async () => {
      try {
        const result = await window.placewright.chat.listSessions(projectId)
        if (cancelled) return
        if (result.ok) {
          setSessions(result.value)
          if (result.value.length > 0) {
            setSelectedSessionId(result.value[0].id)
          }
        } else {
          setComposerError(result.error)
        }
      } catch (caught) {
        if (!cancelled) {
          setComposerError(errorMessage(caught))
        }
      } finally {
        if (!cancelled) {
          setSessionsLoaded(true)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId])

  useEffect(() => {
    if (!selectedSessionId) {
      setDetail(null)
      setDetailLoading(false)
      return
    }

    let cancelled = false
    setDetailLoading(true)
    setComposerError(null)
    setChangeErrors({})
    stickToBottomRef.current = true

    void (async () => {
      try {
        const result = await window.placewright.chat.getSession(selectedSessionId)
        if (cancelled) return
        if (result.ok) {
          setDetail(result.value)
        } else {
          setDetail(null)
          setComposerError(result.error)
        }
      } catch (caught) {
        if (!cancelled) {
          setComposerError(errorMessage(caught))
        }
      } finally {
        if (!cancelled) {
          setDetailLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [selectedSessionId])

  useEffect(() => {
    const unsubscribe = window.placewright.chat.onEvent((event) => {
      if (event.type === 'session_removed') {
        setSessions((previous) => previous.filter((session) => session.id !== event.sessionId))
        if (selectedRef.current === event.sessionId) {
          setSelectedSessionId(null)
          setDetail(null)
        }
        return
      }

      if (event.type === 'session_updated') {
        const summary = event.session
        if (summary.projectId !== projectIdRef.current) {
          return
        }
        setSessions((previous) => upsertSession(previous, summary))
        if (selectedRef.current === summary.id) {
          setDetail((previous) =>
            previous && previous.id === summary.id ? { ...previous, ...summary } : previous
          )
        }
        return
      }

      if (event.sessionId !== selectedRef.current) {
        return
      }

      setDetail((previous) =>
        previous && previous.id === event.sessionId ? applyPartEvent(previous, event) : previous
      )
    })

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe()
      }
    }
  }, [])

  useEffect(() => {
    const element = timelineRef.current
    if (element && stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [detail?.parts])

  const canUseProject = Boolean(activeProject?.exists)
  const canType = Boolean(canUseProject) && detail?.state === 'ready' && !sending
  const canSend = canType && input.trim().length > 0
  const isRunning = detail?.state === 'running' || detail?.state === 'cancelling'
  const changesLocked =
    detail !== null && detail.state !== 'ready' && detail.state !== 'detached'
  const activeProjectLabel = useMemo(() => activeProject?.name ?? '', [activeProject?.name])
  const activeAgentName = agent?.name ?? agentDisplayName(activeAgentId)
  const sessionAgent = detail
    ? agents.find((candidate) => candidate.id === detail.agentId) ?? null
    : null
  const sessionAgentName = detail
    ? sessionAgent?.name ?? agentDisplayName(detail.agentId)
    : activeAgentName
  const agentOptions = agents.length > 0 ? agents : agent ? [agent] : []

  function handleTimelineScroll(): void {
    const element = timelineRef.current
    if (!element) return
    stickToBottomRef.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96
  }

  async function handleNewChat(): Promise<void> {
    if (!activeProject || !activeProject.exists || creating) {
      return
    }
    setCreating(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.createSession(activeProject.id)
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const created = result.value
      stickToBottomRef.current = true
      setSessions((previous) => upsertSession(previous, toSummary(created)))
      setSelectedSessionId(created.id)
      setDetail(created)
      setInput('')
      requestAnimationFrame(() => textareaRef.current?.focus())
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setCreating(false)
    }
  }

  function handleSelectSession(sessionId: string): void {
    if (sessionId === selectedSessionId) {
      return
    }
    setSelectedSessionId(sessionId)
    setDetail(null)
    setComposerError(null)
    setInput('')
  }

  async function handleSend(): Promise<void> {
    if (!detail || sending || detail.state !== 'ready') {
      return
    }
    const content = input.trim()
    if (!content) {
      return
    }

    setSending(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.sendMessage(detail.id, content)
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      setInput('')
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setSending(false)
    }
  }

  async function handleCancel(): Promise<void> {
    if (!detail || stopping) {
      return
    }
    setStopping(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.cancelTurn(detail.id)
      if (!result.ok) {
        setComposerError(result.error)
      }
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setStopping(false)
    }
  }

  async function handleRespondPermission(
    permissionId: string,
    optionId: string
  ): Promise<void> {
    if (pendingPermissionId) {
      return
    }
    setPendingPermissionId(permissionId)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.respondPermission(permissionId, optionId)
      if (!result.ok) {
        setComposerError(result.error)
      }
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setPendingPermissionId(null)
    }
  }

  async function handleChangeAction(
    part: ChangesPart,
    action: 'accept' | 'revert',
    path: string | null
  ): Promise<void> {
    if (!detail || changeAction) {
      return
    }

    const pendingFiles = part.files.filter((file) => file.decision === 'pending')
    const targets =
      path === null ? pendingFiles : pendingFiles.filter((file) => file.path === path)
    if (targets.length === 0) {
      return
    }

    if (action === 'revert') {
      const hasAdded = targets.some((file) => file.status === 'added')
      const message =
        path === null
          ? `Revert ${targets.length} pending change${targets.length === 1 ? '' : 's'}?\n\n${
              hasAdded ? 'New files created in this turn will be deleted. ' : ''
            }Modified or deleted files will be restored to their state before this turn.`
          : targets[0].status === 'added'
            ? `Revert added file "${targets[0].path}"?\n\nThe file will be deleted from the project.`
            : `Revert changes to "${targets[0].path}"?\n\nThe file will be restored to its state before this turn.`
      if (!window.confirm(message)) {
        return
      }
    }

    setChangeAction(`${part.turnId}:${action}:${path ?? '*'}`)
    setChangeErrors((previous) => {
      if (!(part.id in previous)) return previous
      const next = { ...previous }
      delete next[part.id]
      return next
    })

    try {
      const result = await window.placewright.chat.decideChanges(
        detail.id,
        part.turnId,
        action,
        path === null ? null : [path]
      )
      if (!result.ok) {
        setChangeErrors((previous) => ({ ...previous, [part.id]: result.error }))
        return
      }
      const updated = result.value
      setDetail((previous) =>
        previous
          ? {
              ...previous,
              parts: previous.parts.map((item) => (item.id === updated.id ? updated : item))
            }
          : previous
      )
    } catch (caught) {
      setChangeErrors((previous) => ({ ...previous, [part.id]: errorMessage(caught) }))
    } finally {
      setChangeAction(null)
    }
  }

  async function handleCloseSession(): Promise<void> {
    if (!detail || sessionAction) {
      return
    }
    const confirmed = window.confirm(
      'Close this chat?\n\nAny task in progress will be stopped. The transcript stays available in local history.'
    )
    if (!confirmed) {
      return
    }

    setSessionAction('close')
    setComposerError(null)
    try {
      const result = await window.placewright.chat.closeSession(detail.id)
      if (!result.ok) {
        setComposerError(result.error)
      }
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setSessionAction(null)
    }
  }

  async function handleDeleteSession(): Promise<void> {
    if (!detail || sessionAction) {
      return
    }
    const confirmed = window.confirm(
      'Delete this chat and its local transcript?\n\nProject files are not affected.'
    )
    if (!confirmed) {
      return
    }

    setSessionAction('delete')
    setComposerError(null)
    try {
      const result = await window.placewright.chat.deleteSession(detail.id)
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      setSessions((previous) => previous.filter((session) => session.id !== detail.id))
      setSelectedSessionId((previous) => (previous === detail.id ? null : previous))
      setDetail((previous) => (previous?.id === detail.id ? null : previous))
    } catch (caught) {
      setComposerError(errorMessage(caught))
    } finally {
      setSessionAction(null)
    }
  }

  function handleUseSuggestion(suggestion: string): void {
    setInput(suggestion)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend) {
        void handleSend()
      }
    }
  }

  return (
    <div className="view chat-view">
      <header className="page-header chat-page-header">
        <div>
          <p className="eyebrow">Agent chat</p>
          <h1>Chat</h1>
          <p className="page-subtitle">
            Chat with the active agent inside the project. Tool calls pause for your permission
            before they run.
          </p>
        </div>
        <div className="chat-page-header__actions">
          <label className="chat-agent-select">
            <span>New chats</span>
            <select
              value={activeAgentId}
              aria-label="Agent for new chats"
              onChange={(event) => {
                if (isAgentId(event.target.value)) {
                  onSelectAgent(event.target.value)
                }
              }}
              disabled={agentOptions.length === 0}
            >
              {agentOptions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                  {candidate.status === 'ready' ? '' : ' (not ready)'}
                </option>
              ))}
            </select>
          </label>
          {activeProject ? (
            <div className="project-context" title={activeProject.path}>
              <Icon name="folder" size={16} />
              <div className="project-context__text">
                <span>{activeProjectLabel}</span>
                <code>{activeProject.path}</code>
              </div>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleNewChat()}
            disabled={!canUseProject || creating}
          >
            <Icon name={creating ? 'refresh' : 'plus'} size={16} />
            {creating ? 'Creating…' : 'New chat'}
          </button>
        </div>
      </header>

      {activeProject && !activeProject.exists ? (
        <div className="chat-inline-warning" role="alert">
          <Icon name="alert" size={16} />
          <span>
            Project folder not found: <code>{activeProject.path}</code>. Reconnect the project
            before starting another chat.
          </span>
          <button type="button" className="btn btn--secondary btn--small" onClick={onGoProjects}>
            Go to Projects
          </button>
        </div>
      ) : null}

      {!activeProject ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="message" size={26} />
          </div>
          <p className="eyebrow">No active project</p>
          <h2>Open a project to start chatting</h2>
          <p>
            Chats are tied to a project folder so the agent works in the right place. Open or add
            a project, then come back to start a conversation.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !sessionsLoaded ? (
        <div className="chat-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Loading chats…</p>
        </div>
      ) : sessions.length === 0 ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="spark" size={26} />
          </div>
          <p className="eyebrow">New conversation</p>
          <h2>Start a chat in {activeProjectLabel}</h2>
          <p>
            Ask {activeAgentName} to inspect the project, plan a feature, or make a change. You
            approve tool calls before they run, and the transcript stays on this machine.
          </p>
          {composerError ? (
            <div className="chat-composer__error" role="alert">
              <Icon name="alert" size={15} />
              <span>{composerError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setComposerError(null)}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn--primary btn--large"
            onClick={() => void handleNewChat()}
            disabled={!canUseProject || creating}
          >
            <Icon name="plus" size={17} />
            {creating ? 'Creating chat…' : 'New chat'}
          </button>
          <div className="chat-empty__agent">
            <span className={`status-dot status-dot--${agent?.status === 'ready' ? 'success' : 'warning'}`} />
            <span>
              {agent?.status === 'ready'
                ? `${agent.name} ${agent.version ?? ''} is ready`
                : `${activeAgentName} is not ready yet`}
            </span>
            {agent?.status !== 'ready' ? (
              <button type="button" className="link-btn" onClick={onGoSettings}>
                Open agent settings
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <div className="chat-layout">
          <aside className="chat-sessions card" aria-label="Chat sessions">
            <div className="chat-sessions__head">
              <span>Chats</span>
              <span className="chat-sessions__count">{sessions.length}</span>
            </div>
            <div className="chat-sessions__list">
              {sessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  className={`chat-session ${session.id === selectedSessionId ? 'is-active' : ''}`}
                  aria-current={session.id === selectedSessionId ? 'true' : undefined}
                  onClick={() => handleSelectSession(session.id)}
                >
                  <div className="chat-session__title-row">
                    <span
                      className={`status-dot status-dot--${chatStateTone(session.state)}`}
                      aria-hidden="true"
                    />
                    <span className="chat-session__title">{session.title}</span>
                  </div>
                  <div className="chat-session__meta">
                    {chatStateLabel(session.state)} · {formatRelativeTime(session.updatedAt)}
                  </div>
                </button>
              ))}
            </div>
          </aside>

          <section className="chat-panel card" aria-label="Conversation">
            {detailLoading && !detail ? (
              <div className="chat-loading chat-loading--panel" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>Opening chat…</p>
              </div>
            ) : detail ? (
              <>
                <div className="chat-panel__head">
                  <div className="chat-panel__titles">
                    <h2>{detail.title}</h2>
                    <div className="chat-panel__sub">
                      <StatusPill tone={chatStateTone(detail.state)} dot>
                        {chatStateLabel(detail.state)}
                      </StatusPill>
                      <span className="chat-panel__path" title={activeProject.path}>
                        {activeProject.name} · {activeProject.path}
                      </span>
                    </div>
                  </div>
                  <div className="chat-panel__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleCloseSession()}
                      disabled={detail.state === 'detached' || sessionAction !== null}
                      title="Stop the agent process; the transcript stays in local history"
                    >
                      {sessionAction === 'close' ? 'Closing…' : 'Close chat'}
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--danger"
                      aria-label="Delete chat"
                      title="Delete chat and local transcript"
                      onClick={() => void handleDeleteSession()}
                      disabled={sessionAction !== null}
                    >
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                </div>

                {detail.state === 'detached' ? (
                  <div className="chat-history-banner">
                    <Icon name="info" size={15} />
                    <span>
                      This transcript is from an earlier session. Start a new chat to talk to the
                      agent again.
                    </span>
                  </div>
                ) : null}
                {detail.state === 'error' && detail.error ? (
                  <div className="chat-history-banner chat-history-banner--danger" role="alert">
                    <Icon name="alert" size={15} />
                    <span>{detail.error}</span>
                  </div>
                ) : null}

                <div
                  className="chat-timeline"
                  ref={timelineRef}
                  onScroll={handleTimelineScroll}
                  data-testid="chat-timeline"
                >
                  {detail.parts.length === 0 ? (
                    <div className="chat-welcome">
                      <div className="chat-welcome__glyph" aria-hidden="true">
                        <Icon name="spark" size={24} />
                      </div>
                      <h3>What are we building?</h3>
                      <p>
                        Ask {sessionAgentName} to explore this project, plan a feature, or make a
                        change. Tool calls pause for your approval before they run.
                      </p>
                      {sessionAgent && sessionAgent.status !== 'ready' ? (
                        <div className="notice notice--warning">
                          <Icon name="alert" size={16} />
                          <span>
                            {sessionAgent.message ?? `${sessionAgentName} is not ready yet.`}{' '}
                            <button type="button" className="link-btn" onClick={onGoSettings}>
                              Open agent settings
                            </button>
                          </span>
                        </div>
                      ) : null}
                      {canUseProject ? (
                        <div className="chat-suggestions">
                          {SUGGESTIONS.map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              className="chat-suggestion"
                              onClick={() => handleUseSuggestion(suggestion)}
                            >
                              {suggestion}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <ChatTimeline
                      parts={detail.parts}
                      agentName={sessionAgentName}
                      pendingPermissionId={pendingPermissionId}
                      onRespondPermission={(permissionId, optionId) =>
                        void handleRespondPermission(permissionId, optionId)
                      }
                      changesLocked={changesLocked}
                      changeBusy={changeAction !== null}
                      changeErrors={changeErrors}
                      onChangeAction={(part, action, path) =>
                        void handleChangeAction(part, action, path)
                      }
                    />
                  )}
                </div>

                <div className="chat-composer">
                  {composerError ? (
                    <div className="chat-composer__error" role="alert">
                      <Icon name="alert" size={15} />
                      <span>{composerError}</span>
                      <button
                        type="button"
                        aria-label="Dismiss error"
                        onClick={() => setComposerError(null)}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                  ) : null}
                  <div className="chat-composer__box">
                    <textarea
                      ref={textareaRef}
                      value={input}
                      onChange={(event) => setInput(event.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={
                        detail.state === 'ready'
                          ? `Ask ${sessionAgentName} to plan, explain, or change something…`
                          : detail.state === 'detached'
                            ? 'History only — start a new chat to continue'
                            : detail.state === 'error'
                              ? 'Agent disconnected — start a new chat'
                              : detail.state === 'running'
                                ? 'Agent is working…'
                                : 'Connecting to the agent…'
                      }
                      rows={1}
                      disabled={!canType}
                      aria-label={`Message ${sessionAgentName}`}
                    />
                    {isRunning ? (
                      <button
                        type="button"
                        className="btn btn--secondary chat-composer__send"
                        onClick={() => void handleCancel()}
                        disabled={stopping || detail.state === 'cancelling'}
                      >
                        <Icon name="stop" size={14} />
                        {detail.state === 'cancelling' ? 'Cancelling…' : 'Stop'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--primary chat-composer__send"
                        onClick={() => void handleSend()}
                        disabled={!canSend || sending}
                      >
                        <Icon name={sending ? 'refresh' : 'send'} size={15} />
                        {sending ? 'Starting…' : 'Send'}
                      </button>
                    )}
                  </div>
                  <div className="chat-composer__hint">
                    {detail.state === 'ready' && activeProject.exists ? (
                      <>
                        Working in <code>{activeProject.path}</code> · Enter to send, Shift+Enter
                        for a new line
                      </>
                    ) : detail.state === 'detached' ? (
                      'History only — create a new chat to continue.'
                    ) : detail.state === 'error' ? (
                      'Agent disconnected — create a new chat to continue.'
                    ) : detail.state === 'running' ? (
                      'Agent is working. Stop cancels the current turn.'
                    ) : detail.state === 'starting' ? (
                      `Starting ${sessionAgentName}…`
                    ) : detail.state === 'cancelling' ? (
                      'Waiting for the agent to cancel…'
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <div className="chat-panel__placeholder">
                <div className="chat-welcome__glyph" aria-hidden="true">
                  <Icon name="message" size={22} />
                </div>
                <h3>Select a chat</h3>
                <p>Choose a conversation from the list, or start a new chat with the agent.</p>
                {composerError ? (
                  <div className="chat-composer__error" role="alert">
                    <Icon name="alert" size={15} />
                    <span>{composerError}</span>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
