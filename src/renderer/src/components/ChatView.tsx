import { useEffect } from 'react'
import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  Project
} from '@shared/contracts'
import { isAgentId } from '@shared/contracts'
import {
  DRAFT_SESSION_KEY,
  PROMPT_STARTERS,
  type ChatWorkspaceController
} from '../hooks/useChatWorkspace'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import { EffortSelect, ModelSelect } from './AgentModelPicker'
import { ChatComposer } from './ChatComposer'
import { ChatTimeline } from './ChatTimeline'
import { ChatToolsDialog } from './ChatToolsDialog'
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
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onGoSettings: () => void
  onOpenMcp?: () => void
  onOpenCodeFile?: (relativePath: string) => void
}

export function ChatView({
  chat,
  activeProject,
  agent,
  featureAgentConfig,
  isActive,
  onSelectAgent,
  onSetFeatureAgent,
  onGoProjects,
  onGoSettings,
  onOpenMcp,
  onOpenCodeFile
}: ChatViewProps): React.JSX.Element {
  // Keep newly streamed output visible when switching back from Editor or Diff.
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
                {chat.usageDisplay ? (
                  <>
                    <span className="chat-panel__sep" aria-hidden="true">
                      ·
                    </span>
                    <span
                      className="chat-usage"
                      data-testid="usage-chip"
                      title={chat.usageDisplay.title}
                    >
                      {chat.usageDisplay.text}
                    </span>
                  </>
                ) : null}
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

        <div className="chat-center-toolbar__chips">
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--ghost btn--small chat-guidance-toggle chat-quiet-chip ${
                chat.playbookOpen || (chat.playbookConfig?.enabledChapterIds.length ?? 0) > 0
                  ? 'has-guidance'
                  : ''
              }`}
              data-testid="chat-playbook-toggle"
              aria-label="Playbook"
              aria-expanded={chat.playbookOpen}
              title="Roblox engineering Playbook & Project Mapper"
              onClick={() =>
                chat.activeToolModal === 'playbook'
                  ? chat.closeToolModal()
                  : chat.openToolModal('playbook')
              }
            >
              <Icon name="sparkles" size={12} />
              <span>Playbook</span>
              <span
                className={`chat-guidance-toggle__badge ${
                  (chat.playbookConfig?.enabledChapterIds.length ?? 0) > 0 ||
                  chat.playbookConfig?.autoMatch !== false
                    ? 'is-present'
                    : ''
                }`}
              >
                {chat.playbookBadgeText}
              </span>
            </button>
          ) : null}
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--ghost btn--small chat-guidance-toggle chat-quiet-chip ${
                chat.guidanceOpen || chat.guidance ? 'has-guidance' : ''
              }`}
              aria-label="Guidance"
              aria-expanded={chat.guidanceOpen}
              title={chat.guidance ? 'View AGENTS.md' : 'No AGENTS.md'}
              onClick={() =>
                chat.activeToolModal === 'guidance'
                  ? chat.closeToolModal()
                  : chat.openToolModal('guidance')
              }
            >
              <Icon name="file" size={12} />
              <span>Guidance</span>
              <span
                className={`chat-guidance-toggle__badge ${chat.guidance ? 'is-present' : ''}`}
              >
                {chat.guidanceBadge}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className={`btn btn--ghost btn--small chat-guidance-toggle chat-quiet-chip ${
              !chat.robloxMcpMissing && chat.activeReadyMcp.length > 0 ? 'has-guidance' : ''
            }`}
            data-testid="chat-mcp-indicator"
            aria-label={`MCP servers: ${chat.mcpBadgeText}`}
            title={chat.mcpTitle}
            onClick={onOpenMcp ?? onGoSettings}
          >
            <Icon name="plug" size={12} />
            <span>MCP</span>
            <span
              className={`chat-guidance-toggle__badge ${
                chat.robloxMcpMissing
                  ? 'is-warning'
                  : chat.activeReadyMcp.length > 0
                    ? 'is-present'
                    : ''
              }`}
            >
              {chat.mcpBadgeText}
            </span>
          </button>
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--ghost btn--small chat-audit-toggle chat-quiet-chip ${
                chat.auditOpen ? 'is-active' : ''
              }`}
              aria-label="Audit"
              aria-expanded={chat.auditOpen}
              title="Permission audit log"
              onClick={chat.handleToggleAudit}
            >
              <Icon name="shield" size={12} />
              <span>Audit</span>
            </button>
          ) : null}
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
            <select
              className="chat-composer__select"
              value={chat.newChatAgentId}
              aria-label="Agent for new chats"
              onChange={(event) => {
                if (isAgentId(event.target.value)) {
                  if (onSetFeatureAgent) {
                    onSetFeatureAgent({ agentId: event.target.value, modelId: null })
                  } else {
                    onSelectAgent(event.target.value)
                  }
                }
              }}
              disabled={chat.agentOptions.length === 0}
            >
              {chat.agentOptions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                  {candidate.status === 'ready' ? '' : ' (not ready)'}
                </option>
              ))}
            </select>
            <ModelSelect
              agentId={chat.newChatAgentId}
              modelId={chat.newChatModelId}
              projectId={activeProject?.id}
              disabled={!chat.newChatAgentReady}
              ariaLabel="Model for new chats"
              testId="chat-new-model-select"
              placeholder="Default model"
              className="chat-composer__select"
              onChange={(nextModel) => {
                onSetFeatureAgent?.({
                  agentId: featureAgentConfig?.agentId ?? chat.newChatAgentId,
                  modelId: nextModel,
                  effort: featureAgentConfig?.effort ?? null
                })
              }}
            />
            <EffortSelect
              agentId={chat.newChatAgentId}
              effort={chat.newChatEffort}
              projectId={activeProject?.id}
              disabled={!chat.newChatAgentReady}
              hideWhenUnsupported
              ariaLabel="Effort for new chats"
              testId="chat-new-effort-select"
              placeholder="Effort"
              className="chat-composer__select"
              onChange={(nextEffort) => {
                onSetFeatureAgent?.({
                  agentId: featureAgentConfig?.agentId ?? chat.newChatAgentId,
                  modelId: featureAgentConfig?.modelId ?? null,
                  effort: nextEffort
                })
              }}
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
                    changesLocked={chat.changesLocked}
                    changeBusy={chat.changeAction !== null}
                    changeErrors={chat.changeErrors}
                    onChangeAction={chat.handleChangeAction}
                    onEditMessage={chat.handleEditMessage}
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
            newChatAgentId={chat.newChatAgentId}
            newChatAgentReady={chat.newChatAgentReady}
            newChatModelId={chat.newChatModelId}
            newChatEffort={chat.newChatEffort}
            featureAgentConfig={featureAgentConfig}
            configOptions={chat.detail?.configOptions}
            configBusyId={chat.configBusyId}
            onConfigChange={(option, value) => void chat.handleConfigChange(option, value)}
            onSelectAgent={onSelectAgent}
            onSetFeatureAgent={onSetFeatureAgent}
            onSelectRole={(roleId) => void chat.handleSelectRole(roleId)}
            onChangePermissionMode={(mode) => void chat.handlePermissionModeChange(mode)}
            onSend={chat.sendText}
            onQueue={chat.handleQueueMessage}
            onRemoveQueued={chat.handleRemoveQueued}
            onCancel={chat.handleCancel}
            onDismissError={chat.handleDismissError}
          />
        </section>
      )}
      {chat.activeToolModal !== null && activeProject && activeProject.exists ? (
        <ChatToolsDialog
          chat={chat}
          activeProject={activeProject}
          onOpenCodeFile={onOpenCodeFile}
        />
      ) : null}
    </div>
  )
}
