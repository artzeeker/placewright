import { useEffect } from 'react'
import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  Project
} from '@shared/contracts'
import { isAgentId } from '@shared/contracts'
import {
  auditBadge,
  PROMPT_STARTERS,
  type ChatWorkspaceController
} from '../hooks/useChatWorkspace'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import { EffortSelect, ModelSelect } from './AgentModelPicker'
import { ChatComposer } from './ChatComposer'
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
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onGoSettings: () => void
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
      <header className="chat-center-toolbar">
        <div className="chat-center-toolbar__pickers">
          <select
            className="chat-config__select"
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
            className="chat-config__select chat-agent-select--agent"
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
            className="chat-config__select chat-agent-select--effort"
            onChange={(nextEffort) => {
              onSetFeatureAgent?.({
                agentId: featureAgentConfig?.agentId ?? chat.newChatAgentId,
                modelId: featureAgentConfig?.modelId ?? null,
                effort: nextEffort
              })
            }}
          />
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
              onClick={() => chat.setPlaybookOpen((open) => !open)}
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
                chat.guidance ? 'has-guidance' : ''
              }`}
              aria-label="Guidance"
              aria-expanded={chat.guidanceOpen}
              title={chat.guidance ? 'View AGENTS.md' : 'No AGENTS.md'}
              onClick={() => chat.setGuidanceOpen((open) => !open)}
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
            onClick={onGoSettings}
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

      {chat.guidanceOpen && activeProject && activeProject.exists ? (
        <section className="chat-guidance-panel card" aria-label="Project guidance">
          <div className="chat-guidance-panel__head">
            <div className="chat-guidance-panel__titles">
              <p className="eyebrow">Project guidance</p>
              <h2>AGENTS.md</h2>
            </div>
            <div className="chat-guidance-panel__actions">
              <button
                type="button"
                className="btn btn--secondary btn--small"
                data-testid="map-existing-game-btn"
                onClick={() => void chat.handleMapExistingGame()}
                disabled={chat.mappingProject}
              >
                <Icon name="folder" size={14} />
                {chat.mappingProject ? 'Mapping…' : 'Map existing game'}
              </button>
              <button
                type="button"
                className="btn btn--primary btn--small"
                onClick={chat.handleInsertGuidance}
                disabled={!chat.guidance || !chat.detail || !chat.canUseProject}
              >
                <Icon name="plus" size={14} />
                Insert into message
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => onOpenCodeFile?.('AGENTS.md')}
                disabled={!chat.guidance}
                title={
                  onOpenCodeFile
                    ? 'Open AGENTS.md in the code editor'
                    : 'Open the code editor to edit AGENTS.md'
                }
              >
                <Icon name="code" size={14} />
                Edit in Code
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close guidance"
                title="Close guidance"
                onClick={() => chat.setGuidanceOpen(false)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </div>
          {!chat.guidanceLoaded ? (
            <p className="chat-guidance-panel__empty">Loading guidance…</p>
          ) : chat.guidance ? (
            <pre className="chat-guidance-panel__content">{chat.guidance}</pre>
          ) : (
            <p className="chat-guidance-panel__empty">
              {chat.guidanceError ??
                'No AGENTS.md found in this project. Add AGENTS.md to give the agent project-specific guidance.'}
            </p>
          )}
        </section>
      ) : null}

      {chat.playbookOpen && activeProject && activeProject.exists ? (
        <section
          className="chat-guidance-panel card chat-playbook-panel"
          aria-label="Roblox Playbook"
          data-testid="chat-playbook-panel"
        >
          <div className="chat-guidance-panel__head">
            <div className="chat-guidance-panel__titles">
              <p className="eyebrow">Roblox Playbook</p>
              <h2>Engineering &amp; Design Chapters</h2>
            </div>
            <div className="chat-guidance-panel__actions">
              <label className="chat-playbook-automatch">
                <input
                  type="checkbox"
                  checked={chat.playbookConfig?.autoMatch ?? true}
                  onChange={(event) => void chat.handleToggleAutoMatch(event.target.checked)}
                />
                <span>Auto-match prompts</span>
              </label>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => void chat.handleMapExistingGame()}
                disabled={chat.mappingProject}
              >
                <Icon name="folder" size={14} />
                {chat.mappingProject ? 'Mapping…' : 'Map existing game'}
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close Playbook"
                onClick={() => chat.setPlaybookOpen(false)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </div>
          {chat.playbookError ? (
            <p className="chat-guidance-panel__empty chat-audit-panel__empty--error" role="alert">
              {chat.playbookError}
            </p>
          ) : null}
          <div className="chat-playbook-grid">
            {chat.playbookChapters.map((chapter) => {
              const checked = chat.playbookConfig?.enabledChapterIds.includes(chapter.id) ?? false
              return (
                <label
                  key={chapter.id}
                  className={`chat-playbook-card ${checked ? 'is-enabled' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => void chat.handleTogglePlaybookChapter(chapter.id)}
                  />
                  <div className="chat-playbook-card__body">
                    <div className="chat-playbook-card__title-row">
                      <strong>{chapter.title}</strong>
                      <span className="chat-playbook-card__meta">
                        {chapter.category} · ~{chapter.tokenEstimate}t
                      </span>
                    </div>
                    <p>{chapter.summary}</p>
                  </div>
                </label>
              )
            })}
          </div>
        </section>
      ) : null}

      {chat.projectMapPreview && activeProject && activeProject.exists ? (
        <section
          className="chat-guidance-panel card chat-map-preview"
          aria-label="Project architecture map preview"
          data-testid="project-map-preview"
        >
          <div className="chat-guidance-panel__head">
            <div className="chat-guidance-panel__titles">
              <p className="eyebrow">AGENTS.md preview</p>
              <h2>
                Architecture map ({chat.projectMapPreview.scriptCount} scripts,{' '}
                {chat.projectMapPreview.moduleCount} modules
                {chat.projectMapPreview.includedStudioSummary ? ', + Studio' : ''})
              </h2>
            </div>
            <div className="chat-guidance-panel__actions">
              <button
                type="button"
                className="btn btn--primary btn--small"
                data-testid="apply-project-map-btn"
                onClick={() => void chat.handleApplyProjectMap()}
                disabled={chat.applyingMap}
              >
                <Icon name="check" size={14} />
                {chat.applyingMap ? 'Applying…' : 'Apply to AGENTS.md'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => chat.setProjectMapPreview(null)}
              >
                Cancel
              </button>
            </div>
          </div>
          <pre className="chat-guidance-panel__content">{chat.projectMapPreview.markdown}</pre>
        </section>
      ) : null}

      {chat.auditOpen && activeProject && activeProject.exists ? (
        <section
          className="chat-audit-panel card"
          aria-label="Permission audit"
          data-testid="permission-audit-panel"
        >
          <div className="chat-audit-panel__head">
            <div className="chat-audit-panel__titles">
              <p className="eyebrow">Permission audit</p>
              <h2>Recent decisions</h2>
              <p className="chat-audit-panel__sub">
                {chat.auditEntries.length} recorded decision
                {chat.auditEntries.length === 1 ? '' : 's'} for {chat.activeProjectLabel}
              </p>
            </div>
            <div className="chat-audit-panel__actions">
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => void chat.loadPermissionAudit(chat.projectId)}
                disabled={chat.auditLoading}
                aria-busy={chat.auditLoading}
              >
                <Icon name="refresh" size={14} />
                Refresh
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => chat.setAuditOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
          {chat.auditLoading && chat.auditEntries.length === 0 ? (
            <p className="chat-audit-panel__empty">Loading permission audit…</p>
          ) : chat.auditError ? (
            <p className="chat-audit-panel__empty chat-audit-panel__empty--error" role="alert">
              {chat.auditError}
            </p>
          ) : chat.auditEntries.length === 0 ? (
            <p className="chat-audit-panel__empty">
              No permission decisions recorded yet. Approvals and rejections will appear here.
            </p>
          ) : (
            <div className="chat-audit-panel__table-wrap">
              <table className="chat-audit-table">
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Decision</th>
                    <th scope="col">Option chosen</th>
                    <th scope="col">When</th>
                  </tr>
                </thead>
                <tbody>
                  {chat.auditEntries.map((entry) => {
                    const badge = auditBadge(entry)
                    return (
                      <tr key={entry.id}>
                        <td className="chat-audit-table__title" title={entry.title}>
                          {entry.title}
                        </td>
                        <td>
                          <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                        </td>
                        <td className="chat-audit-table__option">
                          {entry.selectedOptionName ?? '—'}
                        </td>
                        <td
                          className="chat-audit-table__time"
                          title={new Date(entry.createdAt).toLocaleString()}
                        >
                          {formatRelativeTime(entry.createdAt)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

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
      ) : chat.sessions.length === 0 ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="message" size={20} />
          </div>
          <h2 className="label-with-tip">
            Start a chat
            <InfoTip
              text={`Ask ${chat.activeAgentName} to inspect, plan, or edit files in ${chat.activeProjectLabel}. Tool calls pause for approval.`}
              label="About agent chat"
            />
          </h2>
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
            className="btn btn--primary"
            onClick={() => void chat.handleNewChat()}
            disabled={!chat.canCreateChat || chat.creating}
            title={
              chat.agentReady
                ? 'Start a new chat'
                : `${chat.activeAgentName} is not ready. Configure an agent in Settings → Agents.`
            }
          >
            <Icon name="plus" size={15} />
            {chat.creating ? 'Creating…' : 'New chat'}
          </button>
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
        </section>
      ) : (
        <section className="chat-panel chat-panel--center" aria-label="Conversation">
          {chat.detailLoading && !chat.detail ? (
            <div className="chat-loading chat-loading--panel" role="status">
              <span className="spinner" aria-hidden="true" />
              <p>Opening chat…</p>
            </div>
          ) : chat.detail ? (
            <>
              <div className="chat-panel__head">
                <div className="chat-panel__titles" title={activeProject.path}>
                  {chat.renaming ? (
                    <div className="chat-rename">
                      <input
                        type="text"
                        className="chat-rename__input"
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
                            chat.setRenaming(false)
                            chat.setRenameValue(chat.detail!.title)
                          }
                        }}
                        onBlur={() => {
                          if (chat.headerActionRef.current !== 'rename') {
                            chat.setRenaming(false)
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <h2>{chat.detail.title}</h2>
                  )}
                  <div className="chat-panel__sub">
                    <StatusPill
                      className="chat-panel__state-pill"
                      tone={chatStateTone(chat.detail.state)}
                      dot
                    >
                      {chatStateLabel(chat.detail.state)}
                    </StatusPill>
                    <span className="chat-panel__sep" aria-hidden="true">
                      ·
                    </span>
                    <span>{chat.sessionAgentName}</span>
                  </div>
                  {chat.detail.configOptions.length > 0 || chat.usageDisplay ? (
                    <div className="chat-panel__controls" data-testid="chat-controls">
                      {chat.detail.configOptions.map((option) => (
                        <label
                          key={option.id}
                          className="chat-config"
                          title={
                            option.category ? `${option.category} · ${option.name}` : option.name
                          }
                        >
                          <span className="chat-config__label">{option.name}</span>
                          <select
                            className="chat-config__select"
                            aria-label={option.name}
                            value={option.currentValue}
                            disabled={chat.configBusyId !== null}
                            onChange={(event) =>
                              void chat.handleConfigChange(option, event.target.value)
                            }
                          >
                            {option.options.some(
                              (choice) => choice.value === option.currentValue
                            ) ? null : (
                              <option value={option.currentValue}>{option.currentValue}</option>
                            )}
                            {option.options.map((choice) => (
                              <option key={choice.value} value={choice.value}>
                                {choice.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                      {chat.usageDisplay ? (
                        <span
                          className="chat-usage"
                          data-testid="usage-chip"
                          title={chat.usageDisplay.title}
                        >
                          {chat.usageDisplay.text}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <div className="chat-panel__actions">
                  {!chat.renaming ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={chat.handleStartRename}
                      disabled={chat.headerAction !== null || chat.sessionAction !== null}
                      title="Rename this chat"
                    >
                      Rename
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void chat.handleTogglePin()}
                    disabled={chat.headerAction !== null || chat.sessionAction !== null}
                    title={chat.detail.pinned ? 'Unpin this chat' : 'Pin this chat to the top'}
                  >
                    {chat.detail.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void chat.handleExportSession()}
                    disabled={chat.headerAction !== null || chat.sessionAction !== null}
                    title="Export this chat as Markdown"
                  >
                    {chat.headerAction === 'export' ? 'Exporting…' : 'Export'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void chat.handleCloseSession()}
                    disabled={chat.detail.state === 'detached' || chat.sessionAction !== null}
                    title="Stop the agent process; the transcript stays in local history"
                  >
                    {chat.sessionAction === 'close' ? 'Closing…' : 'Close chat'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    aria-label="Delete chat"
                    title="Delete chat and local transcript"
                    onClick={() => void chat.handleDeleteSession()}
                    disabled={chat.sessionAction !== null}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>

              {chat.sessionNotice ? (
                <div className="chat-quiet-notice" role="status">
                  <Icon name="check" size={14} />
                  <span>{chat.sessionNotice}</span>
                </div>
              ) : null}

              {chat.detail.state === 'detached' ? (
                <div className="chat-history-banner chat-history-banner--reconnect">
                  <Icon name="info" size={15} />
                  <span>
                    This transcript is from an earlier session. Reconnect the agent to keep
                    chatting in this chat.
                  </span>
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
              {chat.detail.state === 'error' ? (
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

              <div
                className="chat-timeline"
                ref={chat.timelineRef}
                onScroll={chat.handleTimelineScroll}
                data-testid="chat-timeline"
              >
                {chat.detail.parts.length === 0 ? (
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
                  <ChatTimeline
                    parts={chat.detail.parts}
                    agentName={chat.sessionAgentName}
                    projectPath={activeProject?.path ?? null}
                    sessionState={chat.detail.state}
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
                )}
              </div>

              {chat.detail.parts.length === 0 ? (
                <div
                  className="chat-starters"
                  data-testid="prompt-starters"
                  aria-label="Prompt starters"
                >
                  <span className="chat-starters__label">Try</span>
                  {PROMPT_STARTERS.map((starter) => (
                    <button
                      key={starter.label}
                      type="button"
                      className="chat-starter"
                      title={starter.prompt}
                      disabled={!chat.canUseProject || chat.detail?.state !== 'ready'}
                      onClick={() => chat.handleInsertPrompt(starter.prompt)}
                    >
                      {starter.label}
                    </button>
                  ))}
                </div>
              ) : null}

              <ChatComposer
                key={chat.detail.id}
                sessionId={chat.detail.id}
                state={chat.detail.state}
                agentName={chat.sessionAgentName}
                projectId={activeProject?.id ?? null}
                projectPath={activeProject?.exists ? activeProject.path : null}
                guidance={chat.guidance}
                sending={chat.sending}
                stopping={chat.stopping}
                error={chat.composerError}
                draftOverride={chat.draftOverride}
                queued={chat.activeQueue}
                permissionMode={chat.detail.permissionMode ?? 'ask'}
                permissionBusy={chat.permissionModeBusy}
                roles={chat.rolePresets}
                selectedRoleId={chat.selectedRoleId}
                onSelectRole={(roleId) => void chat.handleSelectRole(roleId)}
                onChangePermissionMode={(mode) => void chat.handlePermissionModeChange(mode)}
                onSend={chat.sendText}
                onQueue={chat.handleQueueMessage}
                onRemoveQueued={chat.handleRemoveQueued}
                onCancel={chat.handleCancel}
                onDismissError={chat.handleDismissError}
              />
            </>
          ) : (
            <div className="chat-panel__placeholder">
              <div className="chat-welcome__glyph" aria-hidden="true">
                <Icon name="message" size={22} />
              </div>
              <h3>Select a chat</h3>
              <p>Choose a conversation from the list, or start a new chat with the agent.</p>
              {chat.composerError ? (
                <div className="chat-composer__error" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{chat.composerError}</span>
                </div>
              ) : null}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
