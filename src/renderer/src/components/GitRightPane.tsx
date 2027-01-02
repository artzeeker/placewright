import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  GitFileEntry,
  Project
} from '@shared/contracts'
import {
  FILE_STATUS_LABELS,
  OPERATION_LABELS,
  commitHintFor,
  operationGuidance,
  sectionStatus,
  type ChangeSection,
  type GitPaneTab,
  type GitWorkspaceController
} from '../hooks/useGitWorkspace'
import { formatRelativeTime } from '../lib/format'
import { layoutCommitGraph } from '../lib/gitGraph'
import { CommitGraph } from './CommitGraph'
import { GitBranchesPanel } from './GitBranchesPanel'
import { GitHubPanel } from './GitHubPanel'
import { GitRemotesPanel } from './GitRemotesPanel'
import { Icon, type IconName } from './Icon'
import { StatusPill } from './StatusPill'
import '../styles/git-enhancements.css'

const PANE_TABS: Array<{ id: GitPaneTab; label: string; icon: IconName }> = [
  { id: 'changes', label: 'Changes', icon: 'file' },
  { id: 'history', label: 'History', icon: 'clock' },
  { id: 'branches', label: 'Branches', icon: 'git' },
  { id: 'remotes', label: 'Remotes', icon: 'plug' },
  { id: 'github', label: 'GitHub', icon: 'globe' }
]

const COMPACT_STATUS_CODES: Record<GitFileEntry['status'] | 'conflicted', string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'U',
  typechange: 'T',
  conflicted: '!'
}

function splitRelativePath(filePath: string): { name: string; dir: string | null } {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  if (idx <= 0) {
    return { name: normalized, dir: null }
  }
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) }
}

function GitChangeRow({
  entry,
  section,
  busy,
  diffOpen,
  onAction,
  onToggleDiff,
  onDiscard,
  onOpenCode
}: {
  entry: GitFileEntry
  section: ChangeSection
  busy: boolean
  diffOpen: boolean
  onAction: (path: string) => void
  onToggleDiff: (entry: GitFileEntry, section: ChangeSection) => void
  onDiscard: (entry: GitFileEntry) => void
  onOpenCode?: (path: string) => void
}): React.JSX.Element {
  const displayStatus = sectionStatus(entry, section)
  const statusClass = entry.conflicted ? 'conflicted' : displayStatus
  const statusLabel = FILE_STATUS_LABELS[displayStatus]
  const compactCode = entry.conflicted
    ? COMPACT_STATUS_CODES.conflicted
    : (COMPACT_STATUS_CODES[displayStatus] ?? '?')
  const { name, dir } = splitRelativePath(entry.path)
  const actionLabel =
    section === 'staged' ? 'Unstage' : entry.conflicted ? 'Mark resolved' : 'Stage'
  const canOpenCode =
    Boolean(onOpenCode) && displayStatus !== 'deleted' && entry.workTreeStatus !== 'D'
  const canDiscard = section === 'unstaged' && !entry.conflicted
  const untracked = entry.status === 'untracked' || entry.workTreeStatus === '?'
  const pathTitle = entry.originalPath ? `${entry.originalPath} → ${entry.path}` : entry.path
  return (
    <div
      className={`git-file git-file--clickable git-file--${statusClass} ${
        diffOpen ? 'git-file--diff-open' : ''
      }`}
      data-testid={`git-file-${section}-${entry.path}`}
      data-path={entry.path}
      tabIndex={0}
      aria-label={`Show diff for ${entry.path}`}
      title={pathTitle}
      onClick={() => onToggleDiff(entry, section)}
      onKeyDown={(event) => {
        if (
          event.target === event.currentTarget &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault()
          onToggleDiff(entry, section)
        }
      }}
    >
      <div className="git-file__path" title={pathTitle}>
        <span className="git-file__name">{name}</span>
        {entry.originalPath ? (
          <span className="git-file__dir">← {entry.originalPath}</span>
        ) : dir ? (
          <span className="git-file__dir">{dir}</span>
        ) : null}
      </div>
      <div className="git-file__actions" onClick={(event) => event.stopPropagation()}>
        {canOpenCode && onOpenCode ? (
          <button
            type="button"
            className="btn btn--ghost btn--small git-file__action git-file__action--icon"
            onClick={(event) => {
              event.stopPropagation()
              onOpenCode(entry.path)
            }}
            aria-label={`Open in Code: ${entry.path}`}
            title="Open in Editor"
          >
            <Icon name="code" size={12} />
          </button>
        ) : null}
        {canDiscard ? (
          <button
            type="button"
            className="btn btn--ghost btn--small git-file__action git-file__action--danger"
            onClick={(event) => {
              event.stopPropagation()
              onDiscard(entry)
            }}
            disabled={busy}
            aria-label={`Discard ${entry.path}`}
            title={untracked ? 'Delete untracked file' : 'Discard changes'}
          >
            Discard
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn--ghost btn--small git-file__action"
          onClick={(event) => {
            event.stopPropagation()
            onAction(entry.path)
          }}
          disabled={busy}
          aria-label={`${actionLabel} ${entry.path}`}
        >
          {actionLabel}
        </button>
      </div>
      <span
        className={`git-file__badge git-file__badge--${statusClass}`}
        title={statusLabel}
        aria-label={statusLabel}
      >
        {compactCode}
      </span>
    </div>
  )
}

interface GitRightPaneProps {
  project: Project
  git: GitWorkspaceController
  agents?: AgentDetection[]
  activeAgentId?: AgentId
  featureAgentConfig?: FeatureAgentConfig
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onOpenCodeFile?: (relativePath: string) => void
}

export function GitRightPane({
  project,
  git,
  agents = [],
  activeAgentId = '',
  featureAgentConfig,
  onSetFeatureAgent,
  onOpenCodeFile
}: GitRightPaneProps): React.JSX.Element {
  const { statusResult, status } = git
  const [stagedOpen, setStagedOpen] = useState(true)
  const [unstagedOpen, setUnstagedOpen] = useState(true)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [stashesModalOpen, setStashesModalOpen] = useState(false)
  const moreWrapRef = useRef<HTMLDivElement>(null)
  const graphLayout = useMemo(
    () => layoutCommitGraph(git.history?.commits ?? []),
    [git.history?.commits]
  )
  const rowByHash = useMemo(
    () => new Map(graphLayout.rows.map((row) => [row.hash, row])),
    [graphLayout.rows]
  )

  useEffect(() => {
    if (!moreMenuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (
        moreWrapRef.current &&
        event.target instanceof Node &&
        !moreWrapRef.current.contains(event.target)
      ) {
        setMoreMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMoreMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [moreMenuOpen])

  useEffect(() => {
    if (!stashesModalOpen) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setStashesModalOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [stashesModalOpen])

  if (git.loading && !statusResult) {
    return (
      <div className="git-pane__state" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>Checking Git…</p>
      </div>
    )
  }

  if (git.error && !statusResult) {
    return (
      <div className="git-pane__state">
        <p className="field-error">{git.error}</p>
        <button type="button" className="btn btn--primary btn--small" onClick={git.handleRefresh}>
          <Icon name="refresh" size={13} />
          Retry
        </button>
      </div>
    )
  }

  if (!statusResult || !status) {
    return <div className="git-pane__state" />
  }

  if (!status.isRepo) {
    return (
      <div className="git-pane__state" data-testid="git-not-repo">
        <Icon name="git" size={24} />
        <h3>
          {!statusResult.git.available
            ? 'Git unavailable'
            : status.nestedRepo
              ? 'Inside parent Git repo'
              : 'Not a Git repository'}
        </h3>
        {status.message ? <p className="field-hint">{status.message}</p> : null}
        {statusResult.git.available && !status.nestedRepo ? (
          <button
            type="button"
            className="btn btn--primary btn--small"
            onClick={() => void git.handleInit()}
            disabled={git.busy}
          >
            <Icon name="git" size={14} />
            {git.busyAction === 'init' ? 'Initializing…' : 'Initialize repository'}
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <div className="git-pane git-view">
      <div className="git-pane__toolbar" data-testid="git-toolbar">
        <div className="git-pane__branch-row">
          <span
            className={`branch-pill ${status.detached ? 'is-detached' : ''}`}
            data-testid="current-branch"
          >
            <Icon name="git" size={12} />
            <strong>{status.branch ?? (status.detached ? 'Detached HEAD' : 'No branch')}</strong>
          </span>
          {status.ahead > 0 ? <span className="git-track git-track--ahead">↑{status.ahead}</span> : null}
          {status.behind > 0 ? (
            <span className="git-track git-track--behind">↓{status.behind}</span>
          ) : null}
          <div className="git-pane__branch-actions">
            <button
              type="button"
              className="icon-btn code-explorer__icon-sm"
              aria-label="Refresh Git"
              title="Refresh Git status"
              onClick={git.handleRefresh}
              disabled={git.busy}
            >
              <Icon name="refresh" size={13} />
            </button>
            <div className="git-pane__more-wrap" ref={moreWrapRef}>
              <button
                type="button"
                className="icon-btn code-explorer__icon-sm git-pane__more-btn"
                aria-label="More Git actions"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                data-testid="git-more-btn"
                title="More Git actions"
                onClick={() => setMoreMenuOpen((open) => !open)}
              >
                <Icon name="more" size={13} />
                {git.stashes.length > 0 ? (
                  <span className="git-pane__more-dot" aria-hidden="true" />
                ) : null}
              </button>
              {moreMenuOpen ? (
                <div
                  className="git-more-menu"
                  role="menu"
                  aria-label="More Git actions"
                  data-testid="git-more-menu"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="git-more-menu__item"
                    disabled={git.busy}
                    onClick={() => {
                      setMoreMenuOpen(false)
                      git.setStashFormOpen(true)
                      setStashesModalOpen(true)
                    }}
                  >
                    <Icon name="plus" size={13} />
                    <span>Stash changes…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="git-more-menu__item"
                    onClick={() => {
                      setMoreMenuOpen(false)
                      git.setStashFormOpen(false)
                      setStashesModalOpen(true)
                    }}
                  >
                    <Icon name="database" size={13} />
                    <span>Manage stashes ({git.stashes.length})</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className="git-pane__sync-row">
          <select
            aria-label="Remote"
            className="git-pane__remote-select"
            value={git.activeRemote}
            onChange={(event) => git.handleSelectRemote(event.target.value)}
            disabled={git.remotes.length === 0 || git.busy}
          >
            {git.remotes.length === 0 ? (
              <option value="">No remotes</option>
            ) : (
              git.remotes.map((remote) => (
                <option key={remote.name} value={remote.name}>
                  {remote.name}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => void git.handleFetch()}
            disabled={git.busy || !git.activeRemote}
          >
            {git.busyAction === 'fetch' ? 'Fetching…' : 'Fetch'}
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => void git.handlePull()}
            disabled={
              git.busy || !status.upstream || status.operation !== null || status.detached
            }
          >
            {git.busyAction === 'pull' ? 'Pulling…' : 'Pull'}
          </button>
          <button
            type="button"
            className="btn btn--primary btn--small"
            onClick={() => void git.handlePush()}
            disabled={
              git.busy ||
              !git.activeRemote ||
              !status.branch ||
              !status.hasCommits ||
              status.detached
            }
          >
            {git.busyAction === 'push' ? 'Pushing…' : 'Push'}
          </button>
        </div>
      </div>

      <div className="git-pane__tabs" role="tablist" aria-label="Git sections">
        {PANE_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={git.tab === item.id}
            title={item.label}
            className={`git-pane__tab ${git.tab === item.id ? 'is-active' : ''}`}
            onClick={() => git.selectTab(item.id)}
          >
            <span className="git-pane__tab-icon">
              <Icon name={item.icon} size={13} />
              {item.id === 'changes' && status.files.length > 0 ? (
                <span className="git-pane__tab-count">{status.files.length}</span>
              ) : null}
            </span>
            <span className="git-pane__tab-label">{item.label}</span>
          </button>
        ))}
      </div>

      <div className={`git-pane__body ${git.tab === 'changes' ? 'git-pane__body--changes' : ''}`}>
        {git.tab === 'changes' ? (
          <div className="git-pane__changes">
            <div className="git-pane__changes-scroll">
              {status.operation ? (
                <div
                  className="notice notice--warning git-operation-banner"
                  data-testid="git-operation-banner"
                >
                  <div className="git-operation-banner__content">
                    <span>
                      <strong>{OPERATION_LABELS[status.operation]}.</strong>{' '}
                      {operationGuidance(status.operation, status.conflictedCount)}
                    </span>
                    {status.operation !== 'bisect' ? (
                      <div className="git-operation-banner__actions">
                        <button
                          type="button"
                          className="btn btn--primary btn--small"
                          onClick={() => void git.handleContinueOperation()}
                          disabled={git.busy || status.conflictedCount > 0}
                          data-testid="git-operation-continue"
                        >
                          {git.busyAction === 'continue' ? 'Continuing…' : 'Continue'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--danger-soft btn--small"
                          onClick={() => void git.handleAbortOperation()}
                          disabled={git.busy}
                          data-testid="git-operation-abort"
                        >
                          {git.busyAction === 'abort' ? 'Aborting…' : 'Abort'}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {status.conflictedCount > 0 ? (
                <div
                  className="notice notice--warning git-operation-banner"
                  data-testid="git-conflict-banner"
                >
                  <span>
                    <strong>
                      {status.conflictedCount} conflict{status.conflictedCount === 1 ? '' : 's'}.
                    </strong>{' '}
                    Edit, then mark resolved.
                  </span>
                </div>
              ) : null}

              <div className="git-changes" data-testid="git-changes">
                {status.files.length === 0 ? (
                  <div className="git-clean">
                    <Icon name="check" size={18} />
                    <div>
                      <strong>Working tree clean</strong>
                      <p>No uncommitted changes.</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <section className="change-group" data-testid="git-group-changes">
                      <div className="change-group__head">
                        <button
                          type="button"
                          className="change-group__toggle"
                          aria-expanded={unstagedOpen}
                          data-testid="git-toggle-changes"
                          onClick={() => setUnstagedOpen((open) => !open)}
                        >
                          <Icon name={unstagedOpen ? 'chevronDown' : 'chevronRight'} size={13} />
                          <h3>
                            Changes <span>{status.unstagedCount}</span>
                          </h3>
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={git.handleStageAll}
                          disabled={git.busy || status.unstagedCount === 0}
                        >
                          Stage all
                        </button>
                      </div>
                      {unstagedOpen ? (
                        git.unstagedFiles.length === 0 ? (
                          <p className="git-hint">No unstaged changes.</p>
                        ) : (
                          git.unstagedFiles.map((entry) => (
                            <GitChangeRow
                              key={`unstaged-${entry.path}`}
                              entry={entry}
                              section="unstaged"
                              busy={git.busy}
                              diffOpen={
                                git.diffTarget?.path === entry.path && !git.diffTarget.staged
                              }
                              onAction={(path) => void git.handleStage([path])}
                              onToggleDiff={git.handleToggleDiff}
                              onDiscard={(file) => void git.handleDiscard(file)}
                              onOpenCode={onOpenCodeFile}
                            />
                          ))
                        )
                      ) : null}
                    </section>

                    <section className="change-group" data-testid="git-group-staged">
                      <div className="change-group__head">
                        <button
                          type="button"
                          className="change-group__toggle"
                          aria-expanded={stagedOpen}
                          data-testid="git-toggle-staged"
                          onClick={() => setStagedOpen((open) => !open)}
                        >
                          <Icon name={stagedOpen ? 'chevronDown' : 'chevronRight'} size={13} />
                          <h3>
                            Staged <span>{status.stagedCount}</span>
                          </h3>
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={git.handleUnstageAll}
                          disabled={git.busy || status.stagedCount === 0}
                        >
                          Unstage all
                        </button>
                      </div>
                      {stagedOpen ? (
                        git.stagedFiles.length === 0 ? (
                          <p className="git-hint">Nothing staged.</p>
                        ) : (
                          git.stagedFiles.map((entry) => (
                            <GitChangeRow
                              key={`staged-${entry.path}`}
                              entry={entry}
                              section="staged"
                              busy={git.busy}
                              diffOpen={
                                git.diffTarget?.path === entry.path && git.diffTarget.staged
                              }
                              onAction={(path) => void git.handleUnstage([path])}
                              onToggleDiff={git.handleToggleDiff}
                              onDiscard={(file) => void git.handleDiscard(file)}
                              onOpenCode={onOpenCodeFile}
                            />
                          ))
                        )
                      ) : null}
                    </section>
                  </>
                )}
              </div>

              {git.sceneStatus?.needsStudioReload ? (
                <div
                  className="notice notice--warning git-pane__scene-reload"
                  role="status"
                  data-testid="git-scene-reload"
                >
                  <span>
                    Updated <code>{git.sceneStatus.placeFileRelativePath ?? 'place/*.rbxlx'}</code>.
                  </span>
                  <div className="git-pane__scene-actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void git.handleReopenInStudio()}
                      disabled={git.sceneBusy || git.busy}
                      data-testid="git-reopen-studio"
                    >
                      <Icon name="studio" size={12} />
                      {git.sceneBusy ? 'Opening…' : 'Reopen'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void git.handleDismissReload()}
                      disabled={git.sceneBusy || git.busy}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="git-commit-dock" data-testid="git-commit-dock">
              {git.showIdentityForm ? (
                <form
                  id="git-identity-form"
                  className="git-identity-card"
                  data-testid="git-identity-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void git.handleSaveIdentity()
                  }}
                >
                  <div className="git-identity-card__row">
                    <div className="git-identity-card__field">
                      <label htmlFor="git-identity-name">Author name</label>
                      <input
                        id="git-identity-name"
                        type="text"
                        value={git.identityName}
                        onChange={(event) => git.setIdentityName(event.target.value)}
                        placeholder="Ada Lovelace"
                        disabled={git.busy}
                      />
                    </div>
                    <div className="git-identity-card__field">
                      <label htmlFor="git-identity-email">Author email</label>
                      <input
                        id="git-identity-email"
                        type="email"
                        value={git.identityEmail}
                        onChange={(event) => git.setIdentityEmail(event.target.value)}
                        placeholder="ada@example.com"
                        disabled={git.busy}
                      />
                    </div>
                  </div>
                  <div className="git-identity-card__actions">
                    <span className="git-hint">Local repo config</span>
                    <button
                      type="submit"
                      className="btn btn--primary btn--small"
                      disabled={git.busy || !git.identityName.trim() || !git.identityEmail.trim()}
                    >
                      {git.busyAction === 'identity' ? 'Saving…' : 'Save identity'}
                    </button>
                  </div>
                </form>
              ) : null}

              <form
                className="git-commit-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void git.handleCommit()
                }}
              >
                <div className="git-commit-form__head">
                  <div className="git-commit-form__title">
                    <label htmlFor="git-commit-message">Commit</label>
                    <span className="git-commit-form__count">
                      {commitHintFor(status, git.amendActive)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`git-commit-tool-btn git-identity-toggle ${git.showIdentityForm ? 'is-active' : ''}`}
                    aria-expanded={git.showIdentityForm}
                    onClick={() => git.setShowIdentityForm((v) => !v)}
                  >
                    Identity
                  </button>
                </div>

                <div className="git-commit-card">
                  <textarea
                    id="git-commit-message"
                    rows={3}
                    value={git.commitMessage}
                    onChange={(event) => git.updateCommitMessage(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault()
                        void git.handleCommit()
                      }
                    }}
                    placeholder="Commit message… (Ctrl+Enter)"
                    disabled={git.busy}
                  />
                  <div className="git-commit-card__ai-bar">
                    {agents.length > 0 && onSetFeatureAgent ? (
                      <select
                        aria-label="Agent for Git AI commit"
                        data-testid="git-agent-select"
                        className="git-commit-agent-select"
                        value={featureAgentConfig?.agentId ?? activeAgentId}
                        onChange={(e) =>
                          onSetFeatureAgent({
                            agentId: e.target.value as AgentId,
                            modelId: null
                          })
                        }
                      >
                        {agents.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span />
                    )}
                    <div className="git-commit-card__ai-actions">
                      <button
                        type="button"
                        className="git-commit-ai-btn"
                        onClick={() => void git.handleAiDraft()}
                        disabled={
                          git.busy ||
                          !git.aiReady ||
                          status.files.length === 0 ||
                          status.conflictedCount > 0
                        }
                        title={
                          git.aiReady
                            ? 'Draft commit message with AI'
                            : (git.aiBlockedMessage ?? undefined)
                        }
                        data-testid="git-ai-draft"
                      >
                        <Icon name="sparkles" size={11} />
                        <span>{git.busyAction === 'ai-draft' ? 'Drafting…' : 'AI Draft'}</span>
                      </button>
                      <button
                        type="button"
                        className="git-commit-ai-btn git-commit-ai-btn--accent"
                        onClick={() => void git.handleAiCommit()}
                        disabled={
                          git.busy ||
                          !git.aiReady ||
                          status.files.length === 0 ||
                          status.conflictedCount > 0
                        }
                        title={
                          git.aiReady
                            ? 'Draft and commit with AI'
                            : (git.aiBlockedMessage ?? undefined)
                        }
                        data-testid="git-ai-commit"
                      >
                        <span>AI Commit</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="git-commit-form__meta">
                  <label className={`git-amend-toggle ${git.amendAvailable ? '' : 'is-disabled'}`}>
                    <input
                      type="checkbox"
                      checked={git.amendActive}
                      onChange={(event) => git.setAmendLastCommit(event.target.checked)}
                      disabled={git.busy || !git.amendAvailable}
                    />
                    Amend last commit
                  </label>
                </div>

                <button
                  type="submit"
                  className="btn btn--primary git-commit-form__submit"
                  disabled={!git.canSubmitCommit}
                >
                  {git.commitButtonLabel}
                </button>
              </form>
            </div>
          </div>
        ) : git.tab === 'history' ? (
          <div className="git-pane__history" data-testid="git-history">
            {git.historyLoading && !git.history ? (
              <div className="git-pane__state" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>Loading commits…</p>
              </div>
            ) : !git.history || git.history.commits.length === 0 ? (
              <div className="git-pane__state" data-testid="history-empty">
                <Icon name="git" size={22} />
                <p>No commits yet.</p>
              </div>
            ) : (
              <div className="commit-list commit-list--compact" data-testid="commit-list">
                {git.history.commits.map((commit) => {
                  const row = rowByHash.get(commit.hash)
                  if (!row) return null
                  const isSelected = git.selectedCommitHash === commit.hash
                  return (
                    <button
                      key={commit.hash}
                      type="button"
                      className={`commit-row ${isSelected ? 'is-selected' : ''}`}
                      data-testid="commit-row"
                      onClick={() => git.handleSelectCommit(commit.hash, true)}
                    >
                      <CommitGraph row={row} maxLanes={graphLayout.maxLanes} />
                      <span className="commit-row__content">
                        <span className="commit-row__subject-row">
                          <span className="commit-row__subject">{commit.subject}</span>
                          {commit.refs.slice(0, 2).map((ref) => (
                            <StatusPill
                              key={`${ref.kind}-${ref.name}`}
                              tone={
                                ref.current
                                  ? 'accent'
                                  : ref.kind === 'tag'
                                    ? 'warning'
                                    : 'neutral'
                              }
                            >
                              {ref.name}
                            </StatusPill>
                          ))}
                        </span>
                        <span className="commit-row__meta">
                          <code>{commit.shortHash}</code>
                          <span>{commit.authorName}</span>
                          <span>{formatRelativeTime(commit.committedAt)}</span>
                        </span>
                      </span>
                    </button>
                  )
                })}
                {git.history.hasMore ? (
                  <button
                    type="button"
                    className="btn btn--secondary btn--small commit-list__more"
                    onClick={git.handleLoadMoreHistory}
                    disabled={git.busy || git.historyLoading}
                  >
                    Load more
                  </button>
                ) : null}
              </div>
            )}
          </div>
        ) : git.tab === 'branches' ? (
          <GitBranchesPanel
            branches={git.branches}
            busy={git.busy}
            currentBranch={status.branch}
            onCreate={git.handleCreateBranch}
            onSwitch={git.handleSwitchBranch}
            onDelete={(name) => void git.handleDeleteBranch(name)}
          />
        ) : git.tab === 'remotes' ? (
          <GitRemotesPanel
            remotes={git.remotes}
            busy={git.busy}
            onAdd={git.handleAddRemote}
            onRemove={(name) => void git.handleRemoveRemote(name)}
          />
        ) : (
          <GitHubPanel
            project={project}
            status={status}
            github={git.github}
            remotes={git.remotes}
            busyAction={git.busyAction}
            lastPullRequest={git.visiblePullRequest}
            onCreatePullRequest={(input) => void git.handleCreatePullRequest(input)}
            onPublish={git.handlePublish}
            onOpenGitHub={(url) => void git.handleOpenGitHub(url)}
            onGoRemotes={() => git.selectTab('remotes')}
            onGitHubAuthChanged={() => git.triggerRefresh()}
          />
        )}
      </div>

      {stashesModalOpen ? (
        <div
          className="git-stashes-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setStashesModalOpen(false)
            }
          }}
        >
          <section
            className="git-stashes-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Stashes"
            data-testid="git-stashes-dialog"
          >
            <header className="git-stashes-dialog__head">
              <h3>
                Stashes <span className="git-stashes__count">({git.stashes.length})</span>
              </h3>
              <div className="git-stashes-dialog__actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  disabled={git.busy}
                  onClick={() => git.setStashFormOpen((open) => !open)}
                >
                  <Icon name="plus" size={12} />
                  New stash
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close stashes dialog"
                  title="Close (Esc)"
                  onClick={() => setStashesModalOpen(false)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </header>
            <div className="git-stashes-dialog__body">
              {git.stashFormOpen ? (
                <form
                  className="git-stash-form"
                  data-testid="git-stash-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void git.handleStashPush()
                  }}
                >
                  <input
                    type="text"
                    aria-label="Stash message"
                    placeholder="Stash message (optional)"
                    value={git.stashMessage}
                    onChange={(event) => git.setStashMessage(event.target.value)}
                    disabled={git.busy}
                  />
                  <label className="git-stash-form__check">
                    <input
                      type="checkbox"
                      checked={git.stashIncludeUntracked}
                      onChange={(event) => git.setStashIncludeUntracked(event.target.checked)}
                      disabled={git.busy}
                    />
                    Include untracked
                  </label>
                  <div className="git-stash-form__actions">
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => {
                        git.setStashFormOpen(false)
                        git.setStashMessage('')
                        git.setStashIncludeUntracked(false)
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn btn--primary btn--small"
                      disabled={git.busy}
                    >
                      Save stash
                    </button>
                  </div>
                </form>
              ) : null}
              <div className="git-stash-list" data-testid="git-stash-list">
                {git.stashes.length === 0 ? (
                  <p className="git-hint">No stashes.</p>
                ) : (
                  git.stashes.map((stash) => (
                    <div
                      key={stash.ref}
                      className="git-stash-row"
                      data-testid={`git-stash-row-${stash.index}`}
                    >
                      <div className="git-stash-row__body">
                        <span className="git-stash-row__ref">{stash.ref}</span>
                        <span className="git-stash-row__message">{stash.message || 'WIP'}</span>
                      </div>
                      <div className="git-stash-row__actions">
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => void git.handleStashPop(stash)}
                          disabled={git.busy}
                        >
                          Pop
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small git-stash-row__drop"
                          onClick={() => void git.handleStashDrop(stash)}
                          disabled={git.busy}
                        >
                          Drop
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}
