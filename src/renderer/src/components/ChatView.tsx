import { useCallback, useEffect, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  Project
} from '@shared/contracts'
import {
  DRAFT_SESSION_KEY,
  PROMPT_STARTERS,
  type ChatWorkspaceController
} from '../hooks/useChatWorkspace'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import { ChatComposer } from './ChatComposer'
import { ChatModelPopover } from './ChatModelPopover'
import { ChatTimeline } from './ChatTimeline'
import { Icon } from './Icon'
import { InfoTip } from './InfoTip'
import { StatusPill } from './StatusPill'
import '../styles/chat-enhancements.css'

interface ChatViewProps {
  chat: ChatWorkspaceController
  activeProject: Project | null
  agent: AgentDetection | null
  featureAgentConfig?: FeatureAgentConfig
  isActive: boolean
  leftCollapsed?: boolean
  rightCollapsed?: boolean
  onExpandLeft?: () => void
  onExpandRight?: () => void
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onGoSettings: () => void
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenChangeDiff?: (sessionId: string, partId: string, filePath: string) => void
  onOpenDiffModal?: () => void
  onOpenEditorModal?: () => void
}

export function ChatView({
  chat,
  activeProject,
  agent,
  featureAgentConfig,
  isActive,
  leftCollapsed = false,
  rightCollapsed = false,
  onExpandLeft,
  onExpandRight,
  onSelectAgent,
  onSetFeatureAgent,
  onGoProjects,
  onGoSettings,
  onOpenCodeFile,
  onOpenChangeDiff,
  onOpenDiffModal,
  onOpenEditorModal
}: ChatViewProps): React.JSX.Element {
  const [tasksExpanded, setTasksExpanded] = useState(false)
  const activeSessionKey = chat.detail?.id ?? DRAFT_SESSION_KEY

  useEffect(() => {
    setTasksExpanded(false)
  }, [activeSessionKey])

  const handleToggleTasks = useCallback(() => {
    setTasksExpanded((prev) => !prev)
  }, [])

  const handleRunSlashCommand = useCallback(
    (name: string): boolean => {
      switch (name) {
        case 'new':
          void chat.handleNewChat()
          return true
        case 'diff':
          onOpenDiffModal?.()
          return Boolean(onOpenDiffModal)
        case 'editor':
          onOpenEditorModal?.()
          return Boolean(onOpenEditorModal)
        case 'context':
          chat.openToolModal('playbook')
          return true
        case 'tasks':
          setTasksExpanded((prev) => !prev)
          return true
        case 'export':
          void chat.handleExportSession()
          return true
        case 'pin':
          void chat.handleTogglePin()
          return true
        case 'rename':
          chat.handleStartRename()
          return true
        case 'stop':
          void chat.handleCancel()
          return true
        case 'clear-queue':
          chat.handleClearQueue()
          return true
        default:
          return false
      }
    },
    [chat, onOpenDiffModal, onOpenEditorModal]
  )

  // Keep newly streamed output visible when closing an overlay back to Chat.
  const { scrollTimelineToBottom } = chat
  useEffect(() => {
    if (!isActive) {
      return
    }
    scrollTimelineToBottom()
  }, [isActive, scrollTimelineToBottom])

  return (
    <div className="view chat-view chat-view--center" data-testid="chat-center-view">
      <header className="chat-header">
        {leftCollapsed && onExpandLeft ? (
          <button
            type="button"
            className="icon-btn workspace-pane-reopen"
            aria-label="Expand Sessions pane"
            title="Show Chat sessions"
            onClick={onExpandLeft}
          >
            <Icon name="panelLeft" size={14} />
          </button>
        ) : null}
        <div className="chat-header__left" title={activeProject?.path}>
          {chat.detail ? (
            <>
              <h2 className="chat-header__title" title={chat.detail.title}>
                {chat.detail.title}
              </h2>
              <div className="chat-panel__sub">
                <StatusPill
                  className="chat-panel__state-pill"
                  tone={chatStateTone(chat.detail.state)}
                  dot
                >
                  {chatStateLabel(chat.detail.state)}
                </StatusPill>
              </div>
            </>
          ) : chat.draftNewChat ? (
            <>
              <h2 className="chat-header__title">New chat</h2>
              <div className="chat-panel__sub">
                <StatusPill className="chat-panel__state-pill" tone="neutral" dot>
                  Draft
                </StatusPill>
              </div>
            </>
          ) : (
            <span className="chat-header__placeholder">Chat</span>
          )}
        </div>
        {rightCollapsed && onExpandRight ? (
          <button
            type="button"
            className="icon-btn workspace-pane-reopen"
            aria-label="Expand Explorer and Git pane"
            title="Show Explorer / Git (Ctrl+B)"
            onClick={onExpandRight}
          >
            <Icon name="panelRight" size={14} />
          </button>
        ) : null}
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
            Chats are tied to a project folder so the agent works in the right place. Open or add a
            project, then come back to start a conversation.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !chat.sessionsLoaded ? (
        <div className="chat-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Loading chats…</p>
        </div>
      ) : chat.detailLoading && !chat.detail && !chat.draftNewChat ? (
        <div className="chat-loading chat-loading--panel" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Opening chat…</p>
        </div>
      ) : !chat.detail && !chat.draftNewChat ? (
        <section className="chat-empty chat-empty--stage" data-testid="chat-empty-state">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="message" size={22} />
          </div>
          <h2 className="label-with-tip">
            Start a chat
            <InfoTip
              text={`Ask ${chat.activeAgentName} to inspect, plan, or edit files in ${chat.activeProjectLabel}. Tool calls pause for approval.`}
              label="About agent chat"
            />
          </h2>
          <p className="chat-empty__sub">
            Ask {chat.activeAgentName} to inspect, plan, or build in {chat.activeProjectLabel}.
          </p>
          {chat.composerError ? (
            <div className="chat-composer__error" role="alert">
              <Icon name="alert" size={15} />
              <span>{chat.composerError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => chat.setComposerError(null)}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn--primary chat-empty__cta"
            onClick={() => void chat.handleNewChat()}
            disabled={!chat.canCreateChat}
            title={
              chat.agentReady
                ? 'Start a new chat'
                : `${chat.activeAgentName} is not ready. Configure an agent in Settings → Agents.`
            }
          >
            <Icon name="plus" size={15} />
            New chat
          </button>

          <div className="chat-empty__starters" aria-label="Quick start prompts">
            {PROMPT_STARTERS.slice(0, 4).map((starter) => (
              <button
                key={starter.label}
                type="button"
                className="chat-empty__starter"
                disabled={!chat.canCreateChat}
                onClick={() => chat.handleStartDraftWithPrompt(starter.prompt)}
              >
                <span className="chat-empty__starter-title">{starter.label}</span>
                <span className="chat-empty__starter-desc">{starter.prompt}</span>
              </button>
            ))}
          </div>

          {chat.sessions.length > 0 ? (
            <div className="chat-empty__recent" aria-label="Recent chats">
              <span className="chat-empty__recent-label">Recent chats</span>
              <div className="chat-empty__recent-list">
                {chat.visibleSessions.slice(0, 4).map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    className="chat-empty__recent-item"
                    onClick={() => chat.handleSelectSession(session.id)}
                  >
                    <span
                      className={`status-dot status-dot--${chatStateTone(session.state)}`}
                      aria-hidden="true"
                    />
                    <span className="chat-empty__recent-title">{session.title}</span>
                    <span className="chat-empty__recent-time">
                      {formatRelativeTime(session.updatedAt)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="chat-empty__agent">
            <span
              className={`status-dot status-dot--${agent?.status === 'ready' ? 'success' : 'warning'}`}
            />
            <span>
              {agent?.status === 'ready'
                ? `${agent.name} ready`
                : `${chat.activeAgentName} not ready`}
            </span>
            {agent?.status !== 'ready' ? (
              <button type="button" className="link-btn" onClick={onGoSettings}>
                Configure
              </button>
            ) : null}
          </div>
          <div className="chat-empty-pickers">
            <ChatModelPopover
              agents={chat.agentOptions}
              activeAgentId={chat.newChatAgentId}
              modelId={chat.newChatModelId}
              effort={chat.newChatEffort}
              projectId={activeProject?.id ?? null}
              sessionAgentId={null}
              featureAgentConfig={featureAgentConfig}
              align="left"
              onSelectAgent={onSelectAgent}
              onSetFeatureAgent={onSetFeatureAgent}
            />
          </div>
        </section>
      ) : (
        <section className="chat-panel chat-panel--center" aria-label="Conversation">
          {chat.detail?.state === 'error' ? (
            <div
              className="chat-history-banner chat-history-banner--danger chat-history-banner--reconnect"
              role="alert"
            >
              <Icon name="alert" size={15} />
              <span>{chat.detail.error ?? 'The agent disconnected. Reconnect to continue.'}</span>
              <button
                type="button"
                className="btn btn--secondary btn--small chat-reconnect-btn"
                onClick={() => void chat.handleRestartSession()}
                disabled={chat.restarting}
              >
                <Icon name={chat.restarting ? 'refresh' : 'plug'} size={14} />
                {chat.restarting ? 'Reconnecting…' : 'Reconnect agent'}
              </button>
            </div>
          ) : null}

          <div className="chat-timeline-wrap">
            <div
              className="chat-timeline"
              ref={chat.timelineRef}
              onScroll={chat.handleTimelineScroll}
              onWheel={chat.handleTimelineWheel}
              data-testid="chat-timeline"
            >
              {chat.displayParts.length === 0 ? (
                <div className="chat-welcome">
                  <div className="chat-welcome__glyph" aria-hidden="true">
                    <Icon name="terminal" size={18} />
                  </div>
                  <h3 className="label-with-tip">
                    What are we building?
                    <InfoTip
                      text={`Ask ${chat.sessionAgentName} to explore, plan, or change code. Tool calls pause for your approval.`}
                      label="Chat help"
                    />
                  </h3>
                  <div
                    className="chat-welcome__starters"
                    data-testid="prompt-starters"
                    aria-label="Prompt starters"
                  >
                    {PROMPT_STARTERS.map((starter) => (
                      <button
                        key={starter.label}
                        type="button"
                        className="chat-starter"
                        title={starter.prompt}
                        disabled={
                          !chat.canUseProject ||
                          (chat.detail !== null &&
                            chat.detail.state !== 'ready' &&
                            chat.detail.state !== 'detached')
                        }
                        onClick={() => chat.handleInsertPrompt(starter.prompt)}
                      >
                        {starter.label}
                      </button>
                    ))}
                  </div>
                  {chat.sessionAgent && chat.sessionAgent.status !== 'ready' ? (
                    <div className="notice notice--warning">
                      <Icon name="alert" size={16} />
                      <span>
                        {chat.sessionAgent.message ?? `${chat.sessionAgentName} is not ready yet.`}{' '}
                        <button type="button" className="link-btn" onClick={onGoSettings}>
                          Open settings
                        </button>
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="chat-timeline__inner" ref={chat.timelineContentRef}>
                  <ChatTimeline
                    parts={chat.displayParts}
                    agentName={chat.sessionAgentName}
                    projectPath={activeProject?.path ?? null}
                    sessionState={chat.detail?.state ?? (chat.sending ? 'starting' : 'ready')}
                    sending={chat.sending}
                    optimisticPhase={chat.optimisticTurn?.phase ?? null}
                    liveStreamPartIds={chat.liveStreamPartIds}
                    onStreamTick={chat.scrollTimelineToBottom}
                    pendingPermissionId={chat.pendingPermissionId}
                    onRespondPermission={chat.handleRespondPermission}
                    changeErrors={chat.changeErrors}
                    rewinding={chat.rewinding}
                    onOpenCodeFile={onOpenCodeFile}
                    onOpenChangeDiff={onOpenChangeDiff}
                    onRewindAndResend={chat.handleRewindAndResend}
                    onRetryMessage={chat.handleRetryMessage}
                    projectId={activeProject?.id ?? null}
                  />
                </div>
              )}
            </div>
            {chat.isAwayFromBottom && chat.displayParts.length > 0 ? (
              <button
                type="button"
                className="chat-scroll-bottom"
                data-testid="chat-scroll-bottom"
                onClick={chat.handleJumpToBottom}
              >
                <Icon name="arrowDown" size={13} />
                <span>Jump to latest</span>
              </button>
            ) : null}
          </div>

          <ChatComposer
            key={chat.composerInstanceKey}
            sessionId={chat.detail?.id ?? DRAFT_SESSION_KEY}
            state={chat.detail?.state ?? 'ready'}
            agentName={chat.sessionAgentName}
            projectId={activeProject?.id ?? null}
            projectPath={activeProject?.exists ? activeProject.path : null}
            guidance={chat.guidance}
            sending={chat.sending}
            stopping={chat.stopping}
            error={chat.composerError}
            draftOverride={chat.draftOverride}
            focusNonce={chat.focusComposerNonce}
            queued={chat.activeQueue}
            permissionMode={chat.detail?.permissionMode ?? chat.draftPermissionMode}
            permissionBusy={chat.permissionModeBusy}
            roles={chat.rolePresets}
            selectedRoleId={chat.selectedRoleId}
            agentOptions={chat.agentOptions}
            newChatAgentId={chat.effectiveDetailAgentId}
            newChatAgentReady={chat.newChatAgentReady}
            newChatModelId={chat.effectiveDetailModelId}
            newChatEffort={chat.effectiveDetailEffort}
            sessionAgentId={chat.detail && chat.detail.parts.length > 0 ? chat.detail.agentId : null}
            sessionLocked={chat.changesLocked}
            featureAgentConfig={featureAgentConfig}
            configOptions={chat.detail?.configOptions}
            configBusyId={chat.configBusyId}
            onConfigChange={(option, value) => void chat.handleConfigChange(option, value)}
            onSwitchSessionAgent={(agentId, modelId, effort) =>
              void chat.handleSwitchSessionAgent(agentId, modelId, effort)
            }
            onSelectAgent={onSelectAgent}
            onSetFeatureAgent={onSetFeatureAgent}
            onSelectRole={(roleId) => void chat.handleSelectRole(roleId)}
            onChangePermissionMode={(mode) => void chat.handlePermissionModeChange(mode)}
            onSend={chat.sendText}
            onQueue={chat.handleQueueMessage}
            onRemoveQueued={chat.handleRemoveQueued}
            onEditQueued={chat.handleEditQueued}
            onClearQueued={chat.handleClearQueue}
            onCancel={chat.handleCancel}
            onDismissError={chat.handleDismissError}
            plan={chat.activePlan}
            tasksExpanded={tasksExpanded}
            onToggleTasks={handleToggleTasks}
            backgroundCommands={chat.backgroundCommands}
            onKillBackgroundCommand={(commandId) => void chat.handleKillBackgroundCommand(commandId)}
            onDismissBackgroundCommand={(commandId) => void chat.handleDismissBackgroundCommand(commandId)}
            availableCommands={chat.availableCommands}
            onRunSlashCommand={handleRunSlashCommand}
            usage={chat.detail?.usage ?? null}
            usageDisplay={chat.usageDisplay}
            contextMeter={chat.contextMeter}
            lastUserPrompt={chat.lastUserMessageText}
          />
        </section>
      )}
    </div>
  )
}
