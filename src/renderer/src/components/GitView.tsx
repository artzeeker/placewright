import { useEffect, useState } from 'react'
import type {
  GitBranchInfo,
  GitFileEntry,
  GitHistory,
  GitHubPublishInput,
  GitHubPullRequestResult,
  GitHubStatusResult,
  GitOperationState,
  GitRemoteInfo,
  GitStatusResult,
  IpcResult,
  Project
} from '@shared/contracts'
import { GitBranchesPanel } from './GitBranchesPanel'
import { GitHubPanel } from './GitHubPanel'
import { GitHistoryPanel } from './GitHistoryPanel'
import { GitRemotesPanel } from './GitRemotesPanel'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'

type GitTab = 'history' | 'branches' | 'remotes' | 'github'

interface GitViewProps {
  project: Project | null
  onGoProjects: () => void
}

const OPERATION_LABELS: Record<Exclude<GitOperationState, null>, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  bisect: 'Bisect'
}

const FILE_STATUS_LABELS: Record<GitFileEntry['status'], string> = {
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  typechange: 'Type',
  untracked: 'Untracked',
  conflicted: 'Conflicted'
}

const TABS: Array<{ id: GitTab; label: string; icon: 'git' | 'plug' | 'spark' }> = [
  { id: 'history', label: 'History', icon: 'git' },
  { id: 'branches', label: 'Branches', icon: 'git' },
  { id: 'remotes', label: 'Remotes', icon: 'plug' },
  { id: 'github', label: 'GitHub', icon: 'spark' }
]

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function GitChangeRow({
  entry,
  section,
  busy,
  onAction
}: {
  entry: GitFileEntry
  section: 'staged' | 'unstaged'
  busy: boolean
  onAction: (path: string) => void
}): React.JSX.Element {
  const statusClass = entry.conflicted ? 'conflicted' : entry.status
  const actionLabel =
    section === 'staged' ? 'Unstage' : entry.conflicted ? 'Mark resolved' : 'Stage'
  return (
    <div
      className={`git-file git-file--${statusClass}`}
      data-testid={`git-file-${section}-${entry.path}`}
      data-path={entry.path}
    >
      <span className={`git-file__badge git-file__badge--${statusClass}`}>
        {FILE_STATUS_LABELS[entry.status]}
      </span>
      <div
        className="git-file__path"
        title={entry.originalPath ? `${entry.originalPath} → ${entry.path}` : entry.path}
      >
        <span className="git-file__name">{entry.path}</span>
        {entry.originalPath ? (
          <span className="git-file__orig">from {entry.originalPath}</span>
        ) : null}
        {entry.staged && entry.unstaged ? (
          <span className="git-file__mixed">partially staged</span>
        ) : null}
      </div>
      <button
        type="button"
        className="btn btn--ghost btn--small git-file__action"
        onClick={() => onAction(entry.path)}
        disabled={busy}
        aria-label={`${actionLabel} ${entry.path}`}
      >
        {actionLabel}
      </button>
    </div>
  )
}

export function GitView({ project, onGoProjects }: GitViewProps): React.JSX.Element {
  const [statusResult, setStatusResult] = useState<GitStatusResult | null>(null)
  const [history, setHistory] = useState<GitHistory | null>(null)
  const [branches, setBranches] = useState<GitBranchInfo[]>([])
  const [remotes, setRemotes] = useState<GitRemoteInfo[]>([])
  const [github, setGithub] = useState<GitHubStatusResult | null>(null)
  const [tab, setTab] = useState<GitTab>('history')
  const [historyLimit, setHistoryLimit] = useState(80)
  const [refreshTick, setRefreshTick] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [selectedRemote, setSelectedRemote] = useState('')
  const [lastPullRequest, setLastPullRequest] = useState<GitHubPullRequestResult | null>(
    null
  )

  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false

  useEffect(() => {
    setStatusResult(null)
    setHistory(null)
    setBranches([])
    setRemotes([])
    setGithub(null)
    setTab('history')
    setHistoryLimit(80)
    setLoading(false)
    setError(null)
    setActionError(null)
    setNotice(null)
    setBusyAction(null)
    setCommitMessage('')
    setSelectedRemote('')
    setLastPullRequest(null)
  }, [project?.id])

  useEffect(() => {
    if (!projectId || !projectExists) {
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const statusRes = await window.placewright.git.status(projectId)
        if (cancelled) return
        if (!statusRes.ok) {
          setStatusResult(null)
          setError(statusRes.error)
          return
        }
        setStatusResult(statusRes.value)
        if (!statusRes.value.status.isRepo) {
          setHistory(null)
          setBranches([])
          setRemotes([])
          setGithub(null)
          setSelectedRemote('')
          return
        }

        const [historyRes, branchesRes, remotesRes, githubRes] = await Promise.all([
          window.placewright.git.history(projectId, historyLimit),
          window.placewright.git.branches(projectId),
          window.placewright.git.remotes(projectId),
          window.placewright.git.githubStatus(projectId)
        ])
        if (cancelled) return
        const failures: string[] = []
        if (historyRes.ok) {
          setHistory(historyRes.value)
        } else {
          failures.push(historyRes.error)
        }
        if (branchesRes.ok) {
          setBranches(branchesRes.value.branches)
        } else {
          failures.push(branchesRes.error)
        }
        if (remotesRes.ok) {
          setRemotes(remotesRes.value.remotes)
          setSelectedRemote((previous) => {
            if (remotesRes.value.remotes.some((remote) => remote.name === previous)) {
              return previous
            }
            return (
              remotesRes.value.remotes.find((remote) => remote.name === 'origin')?.name ??
              remotesRes.value.remotes[0]?.name ??
              ''
            )
          })
        } else {
          failures.push(remotesRes.error)
        }
        if (githubRes.ok) {
          setGithub(githubRes.value)
        } else {
          failures.push(githubRes.error)
        }
        if (failures.length > 0) {
          setError(failures[0])
        }
      } catch (caught) {
        if (!cancelled) {
          setError(errorMessage(caught))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, projectExists, refreshTick, historyLimit])

  async function perform<T>(
    key: string,
    task: () => Promise<IpcResult<T>>
  ): Promise<T | null> {
    if (busyAction !== null) {
      return null
    }
    setBusyAction(key)
    setActionError(null)
    setNotice(null)
    try {
      const result = await task()
      if (!result.ok) {
        setActionError(result.error)
        return null
      }
      return result.value
    } catch (caught) {
      setActionError(errorMessage(caught))
      return null
    } finally {
      setBusyAction(null)
    }
  }

  function triggerRefresh(): void {
    setRefreshTick((tick) => tick + 1)
  }

  function handleRefresh(): void {
    setActionError(null)
    triggerRefresh()
  }

  async function handleInit(): Promise<void> {
    if (!projectId) return
    const value = await perform('init', () => window.placewright.git.init(projectId))
    if (value) {
      setStatusResult(value)
      setNotice('Git repository initialized.')
      triggerRefresh()
    }
  }

  async function handleStage(paths: string[]): Promise<void> {
    if (!projectId || paths.length === 0) return
    const value = await perform('stage', () =>
      window.placewright.git.stage(projectId, paths)
    )
    if (value) {
      setStatusResult(value)
      triggerRefresh()
    }
  }

  async function handleUnstage(paths: string[]): Promise<void> {
    if (!projectId || paths.length === 0) return
    const value = await perform('unstage', () =>
      window.placewright.git.unstage(projectId, paths)
    )
    if (value) {
      setStatusResult(value)
      triggerRefresh()
    }
  }

  function handleStageAll(): void {
    const files = statusResult?.status.files.filter((file) => file.unstaged) ?? []
    void handleStage(files.map((file) => file.path))
  }

  function handleUnstageAll(): void {
    const files = statusResult?.status.files.filter((file) => file.staged) ?? []
    void handleUnstage(files.map((file) => file.path))
  }

  async function handleCommit(): Promise<void> {
    if (!projectId || !commitMessage.trim()) return
    const value = await perform('commit', () =>
      window.placewright.git.commit(projectId, commitMessage)
    )
    if (value) {
      setStatusResult(value)
      setCommitMessage('')
      setNotice('Commit created.')
      triggerRefresh()
    }
  }

  async function handleCreateBranch(name: string, switchTo: boolean): Promise<boolean> {
    if (!projectId) return false
    const value = await perform('branch-create', () =>
      window.placewright.git.createBranch(projectId, name, switchTo)
    )
    if (!value) return false
    setStatusResult(value)
    setNotice(switchTo ? `Created and switched to branch ${name}.` : `Created branch ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleSwitchBranch(name: string): Promise<boolean> {
    if (!projectId) return false
    const value = await perform('branch-switch', () =>
      window.placewright.git.switchBranch(projectId, name)
    )
    if (!value) return false
    setStatusResult(value)
    setNotice(`Switched to ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleDeleteBranch(name: string): Promise<void> {
    if (!projectId) return
    const confirmed = window.confirm(
      `Delete branch "${name}"?\n\nThis uses safe delete (git branch -d). Only fully merged branches are removed; unmerged branches are refused.`
    )
    if (!confirmed) return
    const value = await perform('branch-delete', () =>
      window.placewright.git.deleteBranch(projectId, name)
    )
    if (value) {
      setStatusResult(value)
      setNotice(`Deleted branch ${name}.`)
      triggerRefresh()
    }
  }

  async function handleAddRemote(name: string, url: string): Promise<boolean> {
    if (!projectId) return false
    const value = await perform('remote-add', () =>
      window.placewright.git.addRemote(projectId, name, url)
    )
    if (!value) return false
    setRemotes(value.remotes)
    setSelectedRemote((previous) => {
      if (value.remotes.some((remote) => remote.name === previous)) return previous
      return (
        value.remotes.find((remote) => remote.name === 'origin')?.name ??
        value.remotes[0]?.name ??
        ''
      )
    })
    setNotice(`Added remote ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleRemoveRemote(name: string): Promise<void> {
    if (!projectId) return
    const confirmed = window.confirm(
      `Remove remote "${name}"?\n\nRemote-tracking branches for this remote may be removed from your local repository. This does not delete the remote repository.`
    )
    if (!confirmed) return
    const value = await perform('remote-remove', () =>
      window.placewright.git.removeRemote(projectId, name)
    )
    if (value) {
      setRemotes(value.remotes)
      setSelectedRemote((previous) => {
        if (value.remotes.some((remote) => remote.name === previous)) return previous
        return (
          value.remotes.find((remote) => remote.name === 'origin')?.name ??
          value.remotes[0]?.name ??
          ''
        )
      })
      setNotice(`Removed remote ${name}.`)
      triggerRefresh()
    }
  }

  async function handleFetch(): Promise<void> {
    if (!projectId || !selectedRemote) return
    const remote = selectedRemote
    const value = await perform('fetch', () =>
      window.placewright.git.fetch(projectId, remote)
    )
    if (value) {
      setStatusResult(value.status)
      setNotice(`Fetched from ${remote}.`)
      triggerRefresh()
    }
  }

  async function handlePull(): Promise<void> {
    if (!projectId) return
    const value = await perform('pull', () => window.placewright.git.pull(projectId))
    if (value) {
      setStatusResult(value.status)
      setNotice('Pulled latest changes (fast-forward only).')
      triggerRefresh()
    }
  }

  async function handlePush(): Promise<void> {
    const status = statusResult?.status
    if (!projectId || !selectedRemote || !status?.branch) return
    const remote = selectedRemote
    const branch = status.branch
    const value = await perform('push', () =>
      window.placewright.git.push(projectId, remote, branch)
    )
    if (value) {
      setStatusResult(value.status)
      setNotice(`Pushed ${branch} to ${remote}.`)
      triggerRefresh()
    }
  }

  async function handleCreatePullRequest(): Promise<void> {
    const status = statusResult?.status
    const repo = github?.repo
    if (!projectId || !repo || !status?.branch) return
    const confirmed = window.confirm(
      `Push branch "${status.branch}" to ${repo.remoteName} and create a pull request on ${repo.slug}?\n\nThis publishes your commits to GitHub and uses your commit messages for the pull request.`
    )
    if (!confirmed) return
    const value = await perform('github-pr', () =>
      window.placewright.git.createPullRequest(projectId)
    )
    if (value) {
      setStatusResult(value.status)
      setLastPullRequest(value)
      setNotice(
        value.created
          ? `Pull request created${value.number ? ` #${value.number}` : ''}.`
          : 'An open pull request already exists for this branch.'
      )
      triggerRefresh()
    }
  }

  async function handlePublish(input: GitHubPublishInput): Promise<boolean> {
    if (!projectId) return false
    const confirmed = window.confirm(
      `Create ${input.visibility} GitHub repository "${input.name}" from this project and push the current branch?\n\nThis publishes your commits to GitHub.`
    )
    if (!confirmed) return false
    const value = await perform('github-publish', () =>
      window.placewright.git.publishRepository(projectId, input)
    )
    if (!value) return false
    setStatusResult(value.status)
    setLastPullRequest(null)
    setNotice(`Published to ${value.url}.`)
    triggerRefresh()
    return true
  }

  async function handleOpenGitHub(url: string): Promise<void> {
    if (!projectId) return
    try {
      const result = await window.placewright.git.openGitHub(projectId, url)
      if (!result.ok) {
        setActionError(result.error)
      }
    } catch (caught) {
      setActionError(errorMessage(caught))
    }
  }

  const status = statusResult?.status ?? null
  const busy = busyAction !== null
  const stagedFiles = status?.files.filter((file) => file.staged) ?? []
  const unstagedFiles = status?.files.filter((file) => file.unstaged) ?? []

  return (
    <div className="view git-view">
      <header className="page-header code-page-header">
        <div>
          <p className="eyebrow">Version control</p>
          <h1>Git</h1>
          <p className="page-subtitle">
            Stage and commit changes, inspect history and the commit graph, manage branches and
            remotes, and run GitHub actions through GitHub CLI.
          </p>
        </div>
        {project ? (
          <div className="project-context" title={project.path}>
            <Icon name="folder" size={16} />
            <div className="project-context__text">
              <span>{project.name}</span>
              <code>{project.path}</code>
            </div>
          </div>
        ) : null}
      </header>

      {!project ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="git" size={26} />
          </div>
          <p className="eyebrow">No active project</p>
          <h2>Open a project to manage Git</h2>
          <p>
            Placewright manages the Git repository in the active project folder. Open or add a
            project, then return here to stage, commit, and inspect history.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !project.exists ? (
        <div className="chat-inline-warning" role="alert">
          <Icon name="alert" size={16} />
          <span>
            Project folder not found: <code>{project.path}</code>. Reconnect the project before
            using Git.
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={onGoProjects}
          >
            Go to Projects
          </button>
        </div>
      ) : loading && !statusResult ? (
        <div className="git-loading card" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Inspecting Git repository…</p>
        </div>
      ) : error && !statusResult ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="alert" size={26} />
          </div>
          <p className="eyebrow">Git</p>
          <h2>Could not inspect Git</h2>
          <p>{error}</p>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleRefresh}
          >
            <Icon name="refresh" size={16} />
            Retry
          </button>
        </section>
      ) : statusResult && status ? (
        <>
          {error ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{error}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Git error"
                onClick={() => setError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {actionError ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{actionError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Git action error"
                onClick={() => setActionError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--info git-banner" role="status">
              <Icon name="check" size={15} />
              <span>{notice}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Git notice"
                onClick={() => setNotice(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}

          {!status.isRepo ? (
            <section className="chat-empty card" data-testid="git-not-repo">
              <div className="chat-empty__glyph" aria-hidden="true">
                <Icon name="git" size={26} />
              </div>
              <p className="eyebrow">Git</p>
              <h2>
                {!statusResult.git.available
                  ? 'Git is not available'
                  : status.nestedRepo
                    ? 'Inside another Git repository'
                    : "This project isn't a Git repository yet"}
              </h2>
              <p>
                {status.message ??
                  'Initialize a local repository to start staging, committing, and tracking history.'}
              </p>
              {statusResult.git.available && !status.nestedRepo ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void handleInit()}
                  disabled={busy}
                >
                  <Icon name="git" size={16} />
                  {busyAction === 'init' ? 'Initializing…' : 'Initialize repository'}
                </button>
              ) : null}
            </section>
          ) : (
            <>
              <section className="git-toolbar card" data-testid="git-toolbar">
                <div className="git-toolbar__branch">
                  <span
                    className={`branch-pill ${status.detached ? 'is-detached' : ''}`}
                    data-testid="current-branch"
                  >
                    <Icon name="git" size={15} />
                    <strong>
                      {status.branch ?? (status.detached ? 'Detached HEAD' : 'No branch')}
                    </strong>
                  </span>
                  {status.upstream ? (
                    <span className="git-toolbar__upstream">
                      <Icon name="git" size={12} />
                      {status.upstream}
                      {status.ahead > 0 ? (
                        <span className="git-track git-track--ahead">↑{status.ahead}</span>
                      ) : null}
                      {status.behind > 0 ? (
                        <span className="git-track git-track--behind">
                          ↓{status.behind}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="git-toolbar__upstream git-toolbar__upstream--muted">
                      No upstream
                    </span>
                  )}
                  {status.operation ? (
                    <StatusPill tone="warning" dot>
                      {OPERATION_LABELS[status.operation]} in progress
                    </StatusPill>
                  ) : null}
                </div>

                <div className="git-toolbar__sync">
                  <label className="git-remote-select">
                    <span>Remote</span>
                    <select
                      aria-label="Remote"
                      value={selectedRemote}
                      onChange={(event) => setSelectedRemote(event.target.value)}
                      disabled={remotes.length === 0 || busy}
                    >
                      {remotes.length === 0 ? (
                        <option value="">No remotes</option>
                      ) : (
                        remotes.map((remote) => (
                          <option key={remote.name} value={remote.name}>
                            {remote.name}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void handleFetch()}
                    disabled={busy || !selectedRemote}
                  >
                    <Icon name="refresh" size={14} />
                    {busyAction === 'fetch' ? 'Fetching…' : 'Fetch'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void handlePull()}
                    disabled={
                      busy ||
                      !status.upstream ||
                      status.operation !== null ||
                      status.detached
                    }
                    title={
                      !status.upstream
                        ? 'Push the branch first to set an upstream before pulling.'
                        : 'Pull with fast-forward only'
                    }
                  >
                    <Icon name="arrowDown" size={14} />
                    {busyAction === 'pull' ? 'Pulling…' : 'Pull'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => void handlePush()}
                    disabled={
                      busy ||
                      !selectedRemote ||
                      !status.branch ||
                      !status.hasCommits ||
                      status.detached
                    }
                  >
                    <Icon name="arrowUp" size={14} />
                    {busyAction === 'push' ? 'Pushing…' : 'Push'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Refresh Git"
                    title="Refresh Git status"
                    onClick={handleRefresh}
                    disabled={busy}
                  >
                    <Icon name="refresh" size={15} />
                  </button>
                </div>
              </section>

              <div className="git-layout">
                <aside className="git-sidebar card" aria-label="Git changes and commit">
                  <div className="git-sidebar__head">
                    <div>
                      <h2>Working tree</h2>
                      <p>
                        {status.clean
                          ? 'No local changes'
                          : `${status.files.length} changed file${
                              status.files.length === 1 ? '' : 's'
                            }`}
                      </p>
                    </div>
                    {status.stagedCount > 0 || status.unstagedCount > 0 ? (
                      <div className="git-sidebar__summary">
                        {status.stagedCount > 0 ? (
                          <StatusPill tone="success">{status.stagedCount} staged</StatusPill>
                        ) : null}
                        {status.unstagedCount > 0 ? (
                          <StatusPill tone="warning">
                            {status.unstagedCount} unstaged
                          </StatusPill>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {status.operation ? (
                    <div
                      className="notice notice--warning git-operation-banner"
                      data-testid="git-operation-banner"
                    >
                      <Icon name="alert" size={16} />
                      <span>
                        <strong>{OPERATION_LABELS[status.operation]} in progress.</strong>{' '}
                        {status.conflictedCount > 0
                          ? 'Resolve conflicted files in Code, stage them here, then commit. Pull and branch switches wait until it finishes.'
                          : 'Stage the resolved files and commit to finish, or abort the operation in Git externally.'}
                      </span>
                    </div>
                  ) : null}
                  {status.conflictedCount > 0 ? (
                    <div
                      className="notice notice--warning git-operation-banner"
                      data-testid="git-conflict-banner"
                    >
                      <Icon name="alert" size={16} />
                      <span>
                        <strong>
                          {status.conflictedCount} conflicted file
                          {status.conflictedCount === 1 ? '' : 's'}.
                        </strong>{' '}
                        Edit the conflicted files in Code, then use Mark resolved / Stage.
                      </span>
                    </div>
                  ) : null}

                  <div className="git-changes" data-testid="git-changes">
                    {status.files.length === 0 ? (
                      <div className="git-clean">
                        <Icon name="check" size={20} />
                        <div>
                          <strong>Working tree clean</strong>
                          <p>
                            Changes made by you or an agent will appear here. Placewright never
                            commits automatically.
                          </p>
                        </div>
                      </div>
                    ) : (
                      <>
                        <section className="change-group">
                          <div className="change-group__head">
                            <h3>
                              Staged <span>{status.stagedCount}</span>
                            </h3>
                            <button
                              type="button"
                              className="btn btn--secondary btn--small"
                              onClick={handleUnstageAll}
                              disabled={busy || status.stagedCount === 0}
                            >
                              Unstage all
                            </button>
                          </div>
                          {stagedFiles.length === 0 ? (
                            <p className="git-hint">Nothing staged yet.</p>
                          ) : (
                            stagedFiles.map((entry) => (
                              <GitChangeRow
                                key={`staged-${entry.path}`}
                                entry={entry}
                                section="staged"
                                busy={busy}
                                onAction={(path) => void handleUnstage([path])}
                              />
                            ))
                          )}
                        </section>

                        <section className="change-group">
                          <div className="change-group__head">
                            <h3>
                              Changes <span>{status.unstagedCount}</span>
                            </h3>
                            <button
                              type="button"
                              className="btn btn--secondary btn--small"
                              onClick={handleStageAll}
                              disabled={busy || status.unstagedCount === 0}
                            >
                              Stage all
                            </button>
                          </div>
                          {unstagedFiles.length === 0 ? (
                            <p className="git-hint">No unstaged changes.</p>
                          ) : (
                            unstagedFiles.map((entry) => (
                              <GitChangeRow
                                key={`unstaged-${entry.path}`}
                                entry={entry}
                                section="unstaged"
                                busy={busy}
                                onAction={(path) => void handleStage([path])}
                              />
                            ))
                          )}
                        </section>
                      </>
                    )}
                  </div>

                  <form
                    className="git-commit-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void handleCommit()
                    }}
                  >
                    <label htmlFor="git-commit-message">Commit message</label>
                    <textarea
                      id="git-commit-message"
                      rows={3}
                      value={commitMessage}
                      onChange={(event) => setCommitMessage(event.target.value)}
                      placeholder="Describe your changes…"
                      disabled={busy}
                    />
                    <div className="git-commit-form__footer">
                      <span className="git-hint">
                        {status.conflictedCount > 0
                          ? 'Resolve conflicts before committing.'
                          : status.stagedCount === 0
                            ? 'Stage files to enable commit.'
                            : `${status.stagedCount} staged file${
                                status.stagedCount === 1 ? '' : 's'
                              }`}
                      </span>
                      <button
                        type="submit"
                        className="btn btn--primary btn--small"
                        disabled={
                          busy ||
                          !commitMessage.trim() ||
                          status.stagedCount === 0 ||
                          status.conflictedCount > 0
                        }
                      >
                        {busyAction === 'commit' ? 'Committing…' : 'Commit staged changes'}
                      </button>
                    </div>
                  </form>
                </aside>

                <section className="git-main card">
                  <div className="code-tabs git-tabs" role="tablist" aria-label="Git sections">
                    {TABS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className={`code-tab ${tab === item.id ? 'is-active' : ''}`}
                        onClick={() => setTab(item.id)}
                      >
                        <Icon name={item.icon} size={15} />
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="git-tab-body">
                    {tab === 'history' ? (
                      <GitHistoryPanel
                        projectId={projectId}
                        history={history}
                        loading={loading}
                        busy={busy}
                        githubRepo={github?.repo ?? null}
                        onLoadMore={() => setHistoryLimit((limit) => limit + 80)}
                        onOpenGitHub={(url) => void handleOpenGitHub(url)}
                      />
                    ) : tab === 'branches' ? (
                      <GitBranchesPanel
                        branches={branches}
                        busy={busy}
                        currentBranch={status.branch}
                        onCreate={handleCreateBranch}
                        onSwitch={handleSwitchBranch}
                        onDelete={(name) => void handleDeleteBranch(name)}
                      />
                    ) : tab === 'remotes' ? (
                      <GitRemotesPanel
                        remotes={remotes}
                        busy={busy}
                        onAdd={handleAddRemote}
                        onRemove={(name) => void handleRemoveRemote(name)}
                      />
                    ) : (
                      <GitHubPanel
                        project={project}
                        status={status}
                        github={github}
                        remotes={remotes}
                        busyAction={busyAction}
                        lastPullRequest={lastPullRequest}
                        onCreatePullRequest={() => void handleCreatePullRequest()}
                        onPublish={handlePublish}
                        onOpenGitHub={(url) => void handleOpenGitHub(url)}
                        onGoRemotes={() => setTab('remotes')}
                      />
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  )
}
