import { useEffect, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  ChangeFileEntry,
  FeatureAgentConfig,
  GitBranchInfo,
  GitFileEntry,
  GitHistory,
  GitHubPublishInput,
  GitHubPullRequestInput,
  GitHubPullRequestResult,
  GitHubStatusResult,
  GitOperationState,
  GitRemoteInfo,
  GitStashEntry,
  GitStatus,
  GitStatusResult,
  GitWorkingTreeDiff,
  IpcResult,
  Project,
  SceneSyncStatus
} from '@shared/contracts'
import { formatRelativeTime } from '../lib/format'
import {
  featureBlockedMessage,
  isFeatureEnabled,
  useProjectEnvironment
} from '../lib/environment'
import { useConfirmDialog } from './ConfirmDialog'
import { GitBranchesPanel } from './GitBranchesPanel'
import { GitHubPanel } from './GitHubPanel'
import { GitHistoryPanel } from './GitHistoryPanel'
import { GitRemotesPanel } from './GitRemotesPanel'
import { Icon } from './Icon'
import { SideBySideDiff } from './SideBySideDiff'
import { StatusPill } from './StatusPill'
import '../styles/git-enhancements.css'

type GitTab = 'history' | 'branches' | 'remotes' | 'github'
type ChangeSection = 'staged' | 'unstaged'

interface GitViewProps {
  project: Project | null
  agents?: AgentDetection[]
  activeAgentId?: AgentId
  featureAgentConfig?: FeatureAgentConfig
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onProjectsChanged?: () => void
  onOpenCodeFile?: (relativePath: string) => void
}

interface GitDraft {
  commitMessage: string
  activeTab: GitTab
}

interface HistoryLimitState {
  projectId: string
  limit: number
}

interface DiffTarget {
  path: string
  staged: boolean
}

type PerformResult<T> = { ok: true; value: T } | { ok: false; error: string }

const HISTORY_PAGE_SIZE = 80
const HISTORY_MAX = 500

// Preserve per-project drafts while GitView is unmounted during view switches.
const gitDrafts = new Map<string, GitDraft>()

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

const TABS: Array<{ id: GitTab; label: string; icon: 'git' | 'plug' | 'globe' }> = [
  { id: 'history', label: 'History', icon: 'git' },
  { id: 'branches', label: 'Branches', icon: 'git' },
  { id: 'remotes', label: 'Remotes', icon: 'plug' },
  { id: 'github', label: 'GitHub', icon: 'globe' }
]

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function kindFromStatusCode(code: string | null): GitFileEntry['status'] | null {
  switch (code) {
    case 'A':
      return 'added'
    case 'M':
      return 'modified'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    case 'U':
      return 'conflicted'
    case '?':
      return 'untracked'
    default:
      return null
  }
}

/**
 * A file can be staged and unstaged at the same time (e.g. `AD`, `MD`, `RM`).
 * Show the status that applies to the list being rendered instead of always
 * sharing the index-derived entry status.
 */
function sectionStatus(entry: GitFileEntry, section: ChangeSection): GitFileEntry['status'] {
  if (entry.conflicted) return 'conflicted'
  const code = section === 'staged' ? entry.indexStatus : entry.workTreeStatus
  return (code ? kindFromStatusCode(code) : null) ?? entry.status
}

function canCommitStatus(status: GitStatus, amend = false): boolean {
  if (status.conflictedCount > 0) return false
  if (status.operation && status.operation !== 'merge') return false
  if (amend) return status.hasCommits
  if (status.stagedCount === 0 && status.operation !== 'merge') return false
  return true
}

function commitHintFor(status: GitStatus, amend = false): string {
  if (status.conflictedCount > 0) {
    if (status.operation && status.operation !== 'merge') {
      return `Resolve conflicts, stage them, then Continue or Abort the ${OPERATION_LABELS[status.operation].toLowerCase()}.`
    }
    return 'Resolve conflicts before committing.'
  }
  if (status.operation && status.operation !== 'merge') {
    const label = OPERATION_LABELS[status.operation].toLowerCase()
    return `Use Continue or Abort to finish the ${label} instead of committing.`
  }
  if (status.operation === 'merge') {
    return status.stagedCount === 0
      ? 'No conflicts remain — commit to finish the merge.'
      : `${status.stagedCount} staged file${
          status.stagedCount === 1 ? '' : 's'
        } — commit to finish the merge.`
  }
  if (amend) {
    return status.stagedCount > 0
      ? `${status.stagedCount} staged file${
          status.stagedCount === 1 ? '' : 's'
        } will be added to the last commit.`
      : 'Update the last commit message (stage files first to add changes).'
  }
  if (status.stagedCount === 0) return 'Stage files to enable commit.'
  return `${status.stagedCount} staged file${status.stagedCount === 1 ? '' : 's'}`
}

function operationGuidance(
  operation: Exclude<GitOperationState, null>,
  conflictedCount: number,
  stagedCount: number
): string {
  switch (operation) {
    case 'merge':
      if (conflictedCount > 0) {
        return 'Resolve conflicted files in Code, stage them here, then commit to finish the merge.'
      }
      return stagedCount > 0
        ? 'All conflicts are resolved. Commit to finish the merge, or abort the merge.'
        : 'All conflicts are resolved. Commit to finish the merge (even with nothing staged), or abort the merge.'
    case 'rebase':
      return conflictedCount > 0
        ? 'Resolve conflicted files in Code and stage them here, then click Continue to apply the next commit. Do not commit while rebasing; Abort cancels the rebase.'
        : 'No conflicts remain. Click Continue to apply the next commit in the rebase, or Abort to cancel it. Do not commit while rebasing.'
    case 'cherry-pick':
      return conflictedCount > 0
        ? 'Resolve conflicted files in Code and stage them here, then click Continue to finish the cherry-pick, or Abort to cancel it.'
        : 'Cherry-pick paused. Click Continue to finish it, or Abort to cancel it.'
    case 'revert':
      return conflictedCount > 0
        ? 'Resolve conflicted files in Code and stage them here, then click Continue to finish the revert, or Abort to cancel it.'
        : 'Revert paused. Click Continue to finish it, or Abort to cancel it.'
    case 'bisect':
      return 'Use "git bisect" in a terminal to mark commits or reset the bisect.'
  }
}

function isIdentityError(message: string): boolean {
  return /Author identity unknown|Committer identity unknown|Please tell me who you are|unable to auto-detect email address|Empty ident name|user\.name|user\.email/i.test(
    message
  )
}

function upstreamRemoteFor(remotes: GitRemoteInfo[], status: GitStatus | null): string | null {
  const upstream = status?.upstream
  if (!upstream) return null
  const branch = status?.branch ?? null
  if (branch) {
    const exact = remotes.find((remote) => upstream === `${remote.name}/${branch}`)
    if (exact) return exact.name
  }
  const matches = remotes
    .filter((remote) => upstream === remote.name || upstream.startsWith(`${remote.name}/`))
    .sort((a, b) => b.name.length - a.name.length)
  return matches[0]?.name ?? null
}

function pickDefaultRemote(
  remotes: GitRemoteInfo[],
  previous: string,
  status: GitStatus | null,
  preferPrevious: boolean
): string {
  if (remotes.length === 0) return ''
  if (preferPrevious && previous && remotes.some((remote) => remote.name === previous)) {
    return previous
  }
  const upstreamRemote = upstreamRemoteFor(remotes, status)
  if (upstreamRemote && remotes.some((remote) => remote.name === upstreamRemote)) {
    return upstreamRemote
  }
  if (previous && remotes.some((remote) => remote.name === previous)) {
    return previous
  }
  return remotes.find((remote) => remote.name === 'origin')?.name ?? remotes[0]?.name ?? ''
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
  const actionLabel =
    section === 'staged' ? 'Unstage' : entry.conflicted ? 'Mark resolved' : 'Stage'
  const canOpenCode =
    Boolean(onOpenCode) &&
    displayStatus !== 'deleted' &&
    entry.workTreeStatus !== 'D'
  const canDiscard = section === 'unstaged' && !entry.conflicted
  const untracked = entry.status === 'untracked' || entry.workTreeStatus === '?'
  return (
    <div
      className={`git-file git-file--${statusClass} ${
        diffOpen ? 'git-file--diff-open' : ''
      }`}
      data-testid={`git-file-${section}-${entry.path}`}
      data-path={entry.path}
    >
      <span className={`git-file__badge git-file__badge--${statusClass}`}>
        {FILE_STATUS_LABELS[displayStatus]}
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
      <div className="git-file__actions">
        <button
          type="button"
          className={`btn btn--ghost btn--small git-file__action ${
            diffOpen ? 'is-active' : ''
          }`}
          onClick={() => onToggleDiff(entry, section)}
          aria-label={`${diffOpen ? 'Hide' : 'Show'} diff for ${entry.path}`}
          aria-expanded={diffOpen}
          title={diffOpen ? 'Hide diff preview' : 'Preview changes'}
        >
          Diff
        </button>
        {canOpenCode && onOpenCode ? (
          <button
            type="button"
            className="btn btn--ghost btn--small git-file__action git-file__action--icon"
            onClick={() => onOpenCode(entry.path)}
            aria-label={`Open in Code: ${entry.path}`}
            title="Open in Code"
          >
            <Icon name="code" size={13} />
          </button>
        ) : null}
        {canDiscard ? (
          <button
            type="button"
            className="btn btn--ghost btn--small git-file__action git-file__action--danger"
            onClick={() => onDiscard(entry)}
            disabled={busy}
            aria-label={`Discard ${entry.path}`}
            title={untracked ? 'Delete untracked file' : 'Discard unstaged changes'}
          >
            Discard
          </button>
        ) : null}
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
    </div>
  )
}

export function GitView({
  project,
  agents = [],
  activeAgentId = '',
  featureAgentConfig,
  onSetFeatureAgent,
  onGoProjects,
  onProjectsChanged,
  onOpenCodeFile
}: GitViewProps): React.JSX.Element {
  const [statusState, setStatusState] = useState<{
    projectId: string
    value: GitStatusResult
  } | null>(null)
  const [historyState, setHistoryState] = useState<{
    projectId: string
    value: GitHistory
  } | null>(null)
  const [branchesState, setBranchesState] = useState<{
    projectId: string
    value: GitBranchInfo[]
  } | null>(null)
  const [remotesState, setRemotesState] = useState<{
    projectId: string
    value: GitRemoteInfo[]
  } | null>(null)
  const [githubState, setGithubState] = useState<{
    projectId: string
    value: GitHubStatusResult
  } | null>(null)
  const [stashesState, setStashesState] = useState<{
    projectId: string
    value: GitStashEntry[]
  } | null>(null)
  const [tab, setTab] = useState<GitTab>('history')
  const [historyLimitState, setHistoryLimitState] = useState<HistoryLimitState>(() => ({
    projectId: project?.id ?? '',
    limit: HISTORY_PAGE_SIZE
  }))
  const [refreshTick, setRefreshTick] = useState(0)
  const [loading, setLoading] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [selectedRemote, setSelectedRemote] = useState('')
  const [lastPullRequest, setLastPullRequest] = useState<GitHubPullRequestResult | null>(
    null
  )
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null)
  const [diffData, setDiffData] = useState<GitWorkingTreeDiff | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [diffReloadKey, setDiffReloadKey] = useState(0)
  const [showIdentityForm, setShowIdentityForm] = useState(false)
  const [identityName, setIdentityName] = useState('')
  const [identityEmail, setIdentityEmail] = useState('')
  const [amendLastCommit, setAmendLastCommit] = useState(false)
  const [stashesOpen, setStashesOpen] = useState(true)
  const [stashFormOpen, setStashFormOpen] = useState(false)
  const [stashMessage, setStashMessage] = useState('')
  const [stashIncludeUntracked, setStashIncludeUntracked] = useState(false)
  const [sceneStatus, setSceneStatus] = useState<SceneSyncStatus | null>(null)
  const [sceneBusy, setSceneBusy] = useState(false)

  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const busyRef = useRef(false)
  const busyTokenRef = useRef(0)
  const activeProjectIdRef = useRef<string | null>(project?.id ?? null)
  const projectEpochRef = useRef(0)
  const mountedRef = useRef(true)
  const manualRemoteRef = useRef(false)

  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const envState = useProjectEnvironment(projectId)
  const envStatus = envState.projectId === projectId ? envState.status : null
  const aiReady = isFeatureEnabled(envStatus, 'chat')
  const aiBlockedMessage = featureBlockedMessage(envStatus, 'chat')

  useEffect(() => {
    if (!projectId || !projectExists) {
      setSceneStatus(null)
      return
    }
    let cancelled = false
    void window.placewright.scene
      .status(projectId)
      .then((res) => {
        if (!cancelled && res.ok) {
          setSceneStatus(res.value)
        }
      })
      .catch(() => undefined)
    const unsubscribe = window.placewright.scene.onUpdated((event) => {
      if (event.projectId === projectId && mountedRef.current) {
        setSceneStatus(event.status)
        if (event.reason === 'studio-saved') {
          triggerRefresh()
        }
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [projectId, projectExists])

  const statusResult =
    statusState && statusState.projectId === projectId ? statusState.value : null
  const history = historyState && historyState.projectId === projectId ? historyState.value : null
  const branches =
    branchesState && branchesState.projectId === projectId ? branchesState.value : []
  const remotes = remotesState && remotesState.projectId === projectId ? remotesState.value : []
  const github = githubState && githubState.projectId === projectId ? githubState.value : null
  const stashes =
    stashesState && stashesState.projectId === projectId ? stashesState.value : []
  const status = statusResult?.status ?? null
  const busy = busyAction !== null
  const effectiveHistoryLimit =
    historyLimitState.projectId === projectId ? historyLimitState.limit : HISTORY_PAGE_SIZE
  const activeRemote = pickDefaultRemote(remotes, selectedRemote, status, true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Reset per-project state and restore any cached draft for the new project.
  useEffect(() => {
    const nextProjectId = project?.id ?? ''
    activeProjectIdRef.current = nextProjectId || null
    projectEpochRef.current += 1
    busyTokenRef.current += 1
    busyRef.current = false
    manualRemoteRef.current = false
    const draft = nextProjectId ? gitDrafts.get(nextProjectId) : undefined
    setStatusState(null)
    setHistoryState(null)
    setBranchesState(null)
    setRemotesState(null)
    setGithubState(null)
    setStashesState(null)
    setTab(draft?.activeTab ?? 'history')
    setHistoryLimitState((previous) =>
      previous.projectId === nextProjectId && previous.limit === HISTORY_PAGE_SIZE
        ? previous
        : { projectId: nextProjectId, limit: HISTORY_PAGE_SIZE }
    )
    setLoading(Boolean(nextProjectId && project?.exists))
    setHistoryLoading(false)
    setError(null)
    setActionError(null)
    setNotice(null)
    setBusyAction(null)
    setCommitMessage(draft?.commitMessage ?? '')
    setSelectedRemote('')
    setLastPullRequest(null)
    setDiffTarget(null)
    setDiffData(null)
    setDiffLoading(false)
    setDiffError(null)
    setDiffReloadKey(0)
    setShowIdentityForm(false)
    setIdentityName('')
    setIdentityEmail('')
    setAmendLastCommit(false)
    setStashesOpen(true)
    setStashFormOpen(false)
    setStashMessage('')
    setStashIncludeUntracked(false)
  }, [project?.exists, project?.id])

  // Load status, branches, remotes, and GitHub CLI status. History has its own effect.
  useEffect(() => {
    if (!projectId || !projectExists) return
    const epoch = projectEpochRef.current
    let cancelled = false
    const active = (): boolean =>
      !cancelled &&
      mountedRef.current &&
      activeProjectIdRef.current === projectId &&
      projectEpochRef.current === epoch
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const statusRes = await window.placewright.git.status(projectId)
        if (!active()) return
        if (!statusRes.ok) {
          setStatusState(null)
          setError(statusRes.error)
          return
        }
        setStatusState({ projectId, value: statusRes.value })
        if (!statusRes.value.status.isRepo) {
          setHistoryState(null)
          setBranchesState(null)
          setRemotesState(null)
          setGithubState(null)
          setStashesState(null)
          setSelectedRemote('')
          setDiffTarget(null)
          return
        }

        const [branchesRes, remotesRes, githubRes, stashesRes] = await Promise.all([
          window.placewright.git.branches(projectId),
          window.placewright.git.remotes(projectId),
          window.placewright.git.githubStatus(projectId),
          window.placewright.git.stashList(projectId)
        ])
        if (!active()) return
        const failures: string[] = []
        if (branchesRes.ok) {
          setBranchesState({ projectId, value: branchesRes.value.branches })
        } else {
          failures.push(branchesRes.error)
        }
        if (remotesRes.ok) {
          setRemotesState({ projectId, value: remotesRes.value.remotes })
          setSelectedRemote((previous) =>
            pickDefaultRemote(
              remotesRes.value.remotes,
              previous,
              statusRes.value.status,
              manualRemoteRef.current
            )
          )
        } else {
          failures.push(remotesRes.error)
        }
        if (githubRes.ok) {
          setGithubState({ projectId, value: githubRes.value })
        } else {
          failures.push(githubRes.error)
        }
        if (stashesRes.ok) {
          setStashesState({ projectId, value: stashesRes.value })
        } else {
          failures.push(stashesRes.error)
        }
        if (failures.length > 0) {
          setError(failures[0])
        }
      } catch (caught) {
        if (active()) {
          setError(errorMessage(caught))
        }
      } finally {
        if (active()) {
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, projectExists, refreshTick])

  // History is fetched independently so pagination never re-runs all other IPC calls.
  useEffect(() => {
    if (!projectId || !projectExists || statusResult?.status.isRepo !== true) return
    const epoch = projectEpochRef.current
    let cancelled = false
    const active = (): boolean =>
      !cancelled &&
      mountedRef.current &&
      activeProjectIdRef.current === projectId &&
      projectEpochRef.current === epoch
    const limit = effectiveHistoryLimit
    setHistoryLoading(true)

    void (async () => {
      try {
        const result = await window.placewright.git.history(projectId, limit)
        if (!active()) return
        if (!result.ok) {
          setError((previous) => previous ?? result.error)
          return
        }
        setHistoryState({ projectId, value: result.value })
      } catch (caught) {
        if (active()) {
          setError((previous) => previous ?? errorMessage(caught))
        }
      } finally {
        if (active()) {
          setHistoryLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    projectId,
    projectExists,
    statusResult?.status.isRepo,
    refreshTick,
    effectiveHistoryLimit
  ])

  // Fetch the selected working-tree / staged file diff.
  useEffect(() => {
    if (!projectId || !diffTarget) {
      setDiffData(null)
      setDiffError(null)
      setDiffLoading(false)
      return
    }
    const target = diffTarget
    const epoch = projectEpochRef.current
    let cancelled = false
    const active = (): boolean =>
      !cancelled &&
      mountedRef.current &&
      activeProjectIdRef.current === projectId &&
      projectEpochRef.current === epoch
    setDiffLoading(true)
    setDiffError(null)
    setDiffData(null)

    void (async () => {
      try {
        const result = await window.placewright.git.workingTreeDiff(
          projectId,
          target.path,
          target.staged
        )
        if (!active()) return
        if (!result.ok) {
          setDiffError(result.error)
          return
        }
        setDiffData(result.value)
      } catch (caught) {
        if (active()) {
          setDiffError(errorMessage(caught))
        }
      } finally {
        if (active()) {
          setDiffLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, diffTarget, diffReloadKey])

  useEffect(() => {
    if (!diffTarget) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[data-testid="confirm-dialog"]')) return
      setDiffTarget(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [diffTarget])

  function isActiveProject(id: string): boolean {
    return mountedRef.current && activeProjectIdRef.current === id
  }

  function storeDraft(next: Partial<GitDraft>): void {
    if (!projectId) return
    const existing = gitDrafts.get(projectId)
    gitDrafts.set(projectId, {
      commitMessage: next.commitMessage ?? existing?.commitMessage ?? '',
      activeTab: next.activeTab ?? existing?.activeTab ?? tab
    })
  }

  function updateCommitMessage(value: string): void {
    setCommitMessage(value)
    storeDraft({ commitMessage: value, activeTab: tab })
  }

  function selectTab(nextTab: GitTab): void {
    setTab(nextTab)
    storeDraft({ commitMessage, activeTab: nextTab })
  }

  async function perform<T>(
    key: string,
    task: () => Promise<IpcResult<T>>
  ): Promise<PerformResult<T> | null> {
    if (busyRef.current) return null
    const startedProjectId = projectId
    const startedEpoch = projectEpochRef.current
    if (!isActiveProject(startedProjectId)) return null
    const token = busyTokenRef.current + 1
    busyTokenRef.current = token
    busyRef.current = true
    setBusyAction(key)
    setActionError(null)
    setNotice(null)
    const active = (): boolean =>
      mountedRef.current &&
      activeProjectIdRef.current === startedProjectId &&
      projectEpochRef.current === startedEpoch
    try {
      const result = await task()
      if (!active()) return null
      if (!result.ok) {
        setActionError(result.error)
        return { ok: false, error: result.error }
      }
      return { ok: true, value: result.value }
    } catch (caught) {
      if (!active()) return null
      const message = errorMessage(caught)
      setActionError(message)
      return { ok: false, error: message }
    } finally {
      if (busyTokenRef.current === token) {
        busyRef.current = false
        if (active()) {
          setBusyAction(null)
        }
      }
    }
  }

  function triggerRefresh(): void {
    setRefreshTick((tick) => tick + 1)
  }

  function handleRefresh(): void {
    setActionError(null)
    triggerRefresh()
  }

  function handleLoadMoreHistory(): void {
    if (!projectId) return
    if (effectiveHistoryLimit >= HISTORY_MAX) return
    setHistoryLimitState({
      projectId,
      limit: Math.min(effectiveHistoryLimit + HISTORY_PAGE_SIZE, HISTORY_MAX)
    })
  }

  async function handleInit(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const result = await perform('init', () => window.placewright.git.init(pid))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setNotice('Git repository initialized.')
    onProjectsChanged?.()
    triggerRefresh()
  }

  async function handleStage(paths: string[]): Promise<void> {
    const pid = projectId
    if (!pid || paths.length === 0) return
    const result = await perform('stage', () => window.placewright.git.stage(pid, paths))
    if (!result?.ok || !isActiveProject(pid)) return
    // Stage returns the fresh status; do not re-run history/branches/remotes/gh.
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget && paths.includes(diffTarget.path)) {
      setDiffReloadKey((key) => key + 1)
    }
  }

  async function handleUnstage(paths: string[]): Promise<void> {
    const pid = projectId
    if (!pid || paths.length === 0) return
    const result = await perform('unstage', () => window.placewright.git.unstage(pid, paths))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget && paths.includes(diffTarget.path)) {
      setDiffReloadKey((key) => key + 1)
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

  async function handleReopenInStudio(): Promise<void> {
    if (!projectId || sceneBusy) return
    setSceneBusy(true)
    setActionError(null)
    try {
      const res = await window.placewright.scene.openInStudio(projectId)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      if (mountedRef.current) {
        setSceneStatus(res.value.status)
        setNotice(res.value.message)
      }
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setSceneBusy(false)
    }
  }

  async function handleDismissReload(): Promise<void> {
    if (!projectId || sceneBusy) return
    try {
      const res = await window.placewright.scene.dismissReload(projectId)
      if (res.ok && mountedRef.current) {
        setSceneStatus(res.value)
      }
    } catch {
      // Ignore dismiss failure.
    }
  }

  async function handleAiDraft(): Promise<void> {
    const pid = projectId
    if (!pid || busy) return
    const gitAgentId = featureAgentConfig?.agentId ?? (activeAgentId || undefined)
    const gitModelId = featureAgentConfig?.modelId ?? undefined
    const result = await perform('ai-draft', () =>
      window.placewright.git.aiDraftCommit(pid, {
        stageAllIfUnstaged: true,
        ...(gitAgentId ? { agentId: gitAgentId } : {}),
        ...(gitModelId !== undefined ? { modelId: gitModelId } : {})
      })
    )
    if (!result || !result.ok || !isActiveProject(pid)) return
    updateCommitMessage(result.value.message)
    setNotice(`Drafted commit message using ${result.value.agentName}.`)
  }

  async function handleAiCommit(): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    if (!pid || !currentStatus || busy) return
    if (currentStatus.conflictedCount > 0) {
      setActionError('Resolve merge conflicts before running AI Commit.')
      return
    }
    const gitAgentId = featureAgentConfig?.agentId ?? (activeAgentId || undefined)
    const gitModelId = featureAgentConfig?.modelId ?? undefined
    const draftRes = await perform('ai-draft', () =>
      window.placewright.git.aiDraftCommit(pid, {
        stageAllIfUnstaged: true,
        ...(gitAgentId ? { agentId: gitAgentId } : {}),
        ...(gitModelId !== undefined ? { modelId: gitModelId } : {})
      })
    )
    if (!draftRes || !draftRes.ok || !isActiveProject(pid)) return
    const draft = draftRes.value
    const confirmed = await confirm({
      title: 'Confirm AI commit',
      message: draft.message,
      detail: `${draft.stagedOnly ? 'Staged files' : 'Will stage & commit'} (${draft.filesIncluded.length}): ${draft.filesIncluded.slice(0, 8).join(', ')}${draft.filesIncluded.length > 8 ? '…' : ''}`,
      confirmLabel: draft.stagedOnly ? 'Commit staged' : 'Stage all & commit',
      cancelLabel: 'Use as draft'
    })
    if (!confirmed) {
      updateCommitMessage(draft.message)
      return
    }
    const amend =
      amendLastCommit && currentStatus.hasCommits && currentStatus.conflictedCount === 0
    const commitRes = await perform('commit', () =>
      window.placewright.git.aiCommit(pid, {
        message: draft.message,
        stageAll: !draft.stagedOnly,
        amend
      })
    )
    if (!commitRes) return
    if (!commitRes.ok) {
      if (isActiveProject(pid) && isIdentityError(commitRes.error)) {
        setShowIdentityForm(true)
      }
      return
    }
    if (!isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: commitRes.value })
    updateCommitMessage('')
    setDiffTarget(null)
    if (amend) setAmendLastCommit(false)
    setNotice(`AI commit created with ${draft.agentName}.`)
    triggerRefresh()
  }

  async function handleCommit(): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    if (!pid || !currentStatus) return
    const amend =
      amendLastCommit && currentStatus.hasCommits && currentStatus.conflictedCount === 0
    if (!canCommitStatus(currentStatus, amend) || !commitMessage.trim()) return
    const message = commitMessage
    const result = await perform('commit', () =>
      window.placewright.git.commit(pid, message, amend ? { amend: true } : undefined)
    )
    if (!result) return
    if (!result.ok) {
      if (isActiveProject(pid) && isIdentityError(result.error)) {
        setShowIdentityForm(true)
      }
      return
    }
    if (!isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    updateCommitMessage('')
    setDiffTarget(null)
    if (amend) {
      setAmendLastCommit(false)
    }
    setNotice(amend ? 'Last commit amended.' : 'Commit created.')
    triggerRefresh()
  }

  async function refreshStashes(pid: string): Promise<void> {
    try {
      const result = await window.placewright.git.stashList(pid)
      if (result.ok && isActiveProject(pid)) {
        setStashesState({ projectId: pid, value: result.value })
      }
    } catch {
      // Stash listing is best-effort; explicit stash actions surface their own errors.
    }
  }

  async function handleStashPush(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const message = stashMessage.trim()
    const includeUntracked = stashIncludeUntracked
    const result = await perform('stash-push', () =>
      window.placewright.git.stashPush(pid, message || undefined, includeUntracked)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setStashFormOpen(false)
    setStashMessage('')
    setStashIncludeUntracked(false)
    setDiffTarget(null)
    setNotice('Stashed changes.')
    await refreshStashes(pid)
  }

  async function handleStashPop(stash: GitStashEntry): Promise<void> {
    const pid = projectId
    if (!pid) return
    const result = await perform('stash-pop', () =>
      window.placewright.git.stashPop(pid, stash.ref)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    setNotice(`Restored ${stash.ref}.`)
    await refreshStashes(pid)
  }

  async function handleStashDrop(stash: GitStashEntry): Promise<void> {
    const pid = projectId
    if (!pid) return
    const confirmed = await confirm({
      title: 'Drop stash?',
      message: `Drop ${stash.ref}${stash.message ? ` ("${stash.message}")` : ''}?`,
      detail: 'This permanently discards the stashed changes and cannot be undone.',
      confirmLabel: 'Drop stash',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('stash-drop', () =>
      window.placewright.git.stashDrop(pid, stash.ref)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStashesState({ projectId: pid, value: result.value })
    setNotice(`Dropped ${stash.ref}.`)
  }

  async function handleCreateBranch(name: string, switchTo: boolean): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('branch-create', () =>
      window.placewright.git.createBranch(pid, name, switchTo)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value })
    if (switchTo) {
      setLastPullRequest(null)
      manualRemoteRef.current = false
    }
    setNotice(switchTo ? `Created and switched to branch ${name}.` : `Created branch ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleSwitchBranch(name: string): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('branch-switch', () =>
      window.placewright.git.switchBranch(pid, name)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value })
    setLastPullRequest(null)
    manualRemoteRef.current = false
    setNotice(`Switched to ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleDeleteBranch(name: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    const confirmed = await confirm({
      title: 'Delete branch?',
      message: `Delete branch "${name}"?`,
      detail:
        'This uses safe delete (git branch -d). Only fully merged branches are removed; unmerged branches are refused.',
      confirmLabel: 'Delete branch',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('branch-delete', () =>
      window.placewright.git.deleteBranch(pid, name)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setLastPullRequest(null)
    manualRemoteRef.current = false
    setNotice(`Deleted branch ${name}.`)
    triggerRefresh()
  }

  async function handleAddRemote(name: string, url: string): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('remote-add', () =>
      window.placewright.git.addRemote(pid, name, url)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    const nextRemotes = result.value.remotes
    setRemotesState({ projectId: pid, value: nextRemotes })
    setSelectedRemote((previous) =>
      pickDefaultRemote(
        nextRemotes,
        previous,
        statusResult?.status ?? null,
        manualRemoteRef.current
      )
    )
    setNotice(`Added remote ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleRemoveRemote(name: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    const confirmed = await confirm({
      title: 'Remove remote?',
      message: `Remove remote "${name}"?`,
      detail:
        'Remote-tracking branches for this remote may be removed from your local repository. This does not delete the remote repository.',
      confirmLabel: 'Remove remote',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('remote-remove', () =>
      window.placewright.git.removeRemote(pid, name)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    const nextRemotes = result.value.remotes
    setRemotesState({ projectId: pid, value: nextRemotes })
    setSelectedRemote((previous) =>
      pickDefaultRemote(
        nextRemotes,
        previous,
        statusResult?.status ?? null,
        manualRemoteRef.current
      )
    )
    if (github?.repo?.remoteName === name) {
      setLastPullRequest(null)
    }
    setNotice(`Removed remote ${name}.`)
    triggerRefresh()
  }

  async function handleFetch(): Promise<void> {
    const pid = projectId
    const remote = activeRemote
    if (!pid || !remote) return
    const result = await perform('fetch', () =>
      window.placewright.git.fetch(pid, remote)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    setNotice(`Fetched from ${remote}.`)
    triggerRefresh()
  }

  async function handlePull(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const result = await perform('pull', () => window.placewright.git.pull(pid))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    setNotice('Pulled latest changes (fast-forward only).')
    triggerRefresh()
  }

  async function handlePush(): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    const remote = activeRemote
    if (!pid || !remote || !currentStatus?.branch) return
    const branch = currentStatus.branch
    const result = await perform('push', () =>
      window.placewright.git.push(pid, remote, branch)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    setNotice(`Pushed ${branch} to ${remote}.`)
    triggerRefresh()
  }

  async function handleCreatePullRequest(input?: GitHubPullRequestInput): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    const repo = github?.repo
    if (!pid || !repo || !currentStatus?.branch) return
    const branch = currentStatus.branch
    const detailParts: string[] = []
    if (input?.title) detailParts.push(`Title: ${input.title}`)
    if (input?.base) detailParts.push(`Base: ${input.base}`)
    if (input?.draft) detailParts.push('Draft pull request')
    if (input?.body) {
      const preview =
        input.body.length > 160 ? `${input.body.slice(0, 157)}…` : input.body
      detailParts.push(`Description: ${preview}`)
    }
    const confirmed = await confirm({
      title: 'Create pull request?',
      message: `Push branch "${branch}" to ${repo.remoteName} and create a pull request on ${repo.slug}?`,
      detail: `${
        detailParts.length > 0 ? `${detailParts.join(' · ')}. ` : ''
      }This publishes your commits to GitHub and uses your commit messages for the pull request.`,
      confirmLabel: 'Create pull request',
      tone: 'primary'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('github-pr', () =>
      window.placewright.git.createPullRequest(pid, input)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    setLastPullRequest(result.value)
    setNotice(
      result.value.created
        ? `Pull request created${result.value.number ? ` #${result.value.number}` : ''}.`
        : 'An open pull request already exists for this branch.'
    )
    triggerRefresh()
  }

  async function handlePublish(input: GitHubPublishInput): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const confirmed = await confirm({
      title: 'Publish repository to GitHub?',
      message: `Create ${input.visibility} GitHub repository "${input.name}" from this project and push the current branch?`,
      detail: 'This publishes your commits to GitHub.',
      confirmLabel: 'Publish to GitHub',
      tone: 'primary'
    })
    if (!confirmed || !isActiveProject(pid)) return false
    const result = await perform('github-publish', () =>
      window.placewright.git.publishRepository(pid, input)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value.status })
    setLastPullRequest(null)
    setNotice(`Published to ${result.value.url}.`)
    triggerRefresh()
    return true
  }

  async function handleOpenGitHub(url: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    try {
      const result = await window.placewright.git.openGitHub(pid, url)
      if (!result.ok && isActiveProject(pid)) {
        setActionError(result.error)
      }
    } catch (caught) {
      if (isActiveProject(pid)) {
        setActionError(errorMessage(caught))
      }
    }
  }

  async function handleContinueOperation(): Promise<void> {
    const pid = projectId
    const operation = statusResult?.status.operation
    if (!pid || !operation) return
    const label = OPERATION_LABELS[operation]
    const result = await perform('continue', () =>
      window.placewright.git.continueOperation(pid)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    setNotice(`${label} continued.`)
    triggerRefresh()
  }

  async function handleAbortOperation(): Promise<void> {
    const pid = projectId
    const operation = statusResult?.status.operation
    if (!pid || !operation) return
    const label = OPERATION_LABELS[operation]
    const confirmed = await confirm({
      title: `Abort ${label.toLowerCase()}?`,
      message: `Abort the in-progress ${label.toLowerCase()}?`,
      detail:
        'Any conflict resolutions or progress made during the operation will be discarded. This cannot be undone.',
      confirmLabel: `Abort ${label.toLowerCase()}`,
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('abort', () =>
      window.placewright.git.abortOperation(pid)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    setNotice(`${label} aborted.`)
    triggerRefresh()
  }

  async function handleSaveIdentity(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const name = identityName.trim()
    const email = identityEmail.trim()
    if (!name || !email) {
      setActionError('Enter a Git author name and email.')
      return
    }
    const result = await perform('identity', () =>
      window.placewright.git.setIdentity(pid, name, email)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setShowIdentityForm(false)
    setNotice(`Git identity saved as ${name} <${email}>.`)
  }

  async function handleDiscard(entry: GitFileEntry): Promise<void> {
    const pid = projectId
    if (!pid) return
    const untracked = entry.status === 'untracked' || entry.workTreeStatus === '?'
    const confirmed = await confirm({
      title: untracked ? 'Delete untracked file?' : 'Discard changes?',
      message: untracked
        ? `Permanently delete untracked file "${entry.path}"?`
        : `Discard unstaged changes to "${entry.path}"?`,
      detail: untracked
        ? 'This file is not tracked by Git. Deleting it removes it from disk and cannot be undone.'
        : entry.staged
          ? 'This reverts the working-tree edits back to the staged version. Your staged snapshot is kept.'
          : 'This reverts the file to the last committed version. Unstaged edits will be lost and cannot be undone.',
      confirmLabel: untracked ? 'Delete file' : 'Discard changes',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('discard', () =>
      window.placewright.git.discard(pid, [entry.path])
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget?.path === entry.path) {
      setDiffTarget(null)
    }
    setNotice(
      untracked
        ? `Deleted untracked file ${entry.path}.`
        : `Discarded changes to ${entry.path}.`
    )
  }

  function handleToggleDiff(entry: GitFileEntry, section: ChangeSection): void {
    const staged = section === 'staged'
    setDiffTarget((previous) => {
      if (previous && previous.path === entry.path && previous.staged === staged) {
        return null
      }
      return { path: entry.path, staged }
    })
  }

  const stagedFiles = status?.files.filter((file) => file.staged) ?? []
  const unstagedFiles = status?.files.filter((file) => file.unstaged) ?? []
  const amendAvailable = Boolean(status?.hasCommits && status.conflictedCount === 0)
  const amendActive = amendLastCommit && amendAvailable
  const canCommitNow = status ? canCommitStatus(status, amendActive) : false
  const canSubmitCommit = Boolean(status) && !busy && commitMessage.trim() !== '' && canCommitNow
  const commitButtonLabel =
    busyAction === 'commit'
      ? amendActive
        ? 'Amending…'
        : 'Committing…'
      : amendActive
        ? 'Amend last commit'
        : 'Commit staged changes'
  const visiblePullRequest =
    lastPullRequest && status && lastPullRequest.branch === status.branch
      ? lastPullRequest
      : null
  const diffFile: ChangeFileEntry | null = diffData
    ? {
        path: diffData.path,
        status: 'modified',
        decision: 'pending',
        diff: diffData.diff,
        additions: 0,
        deletions: 0,
        binary: diffData.binary,
        beforeHash: null,
        afterHash: null
      }
    : null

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
                      value={activeRemote}
                      onChange={(event) => {
                        manualRemoteRef.current = true
                        setSelectedRemote(event.target.value)
                      }}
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
                    disabled={busy || !activeRemote}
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
                      !activeRemote ||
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
                      <div className="git-operation-banner__content">
                        <span>
                          <strong>{OPERATION_LABELS[status.operation]} in progress.</strong>{' '}
                          {operationGuidance(
                            status.operation,
                            status.conflictedCount,
                            status.stagedCount
                          )}
                        </span>
                        {status.operation !== 'bisect' ? (
                          <div className="git-operation-banner__actions">
                            <button
                              type="button"
                              className="btn btn--primary btn--small"
                              onClick={() => void handleContinueOperation()}
                              disabled={busy || status.conflictedCount > 0}
                              title={
                                status.conflictedCount > 0
                                  ? 'Resolve and stage all conflicts before continuing.'
                                  : `Continue ${OPERATION_LABELS[
                                      status.operation
                                    ].toLowerCase()}`
                              }
                              data-testid="git-operation-continue"
                            >
                              {busyAction === 'continue' ? 'Continuing…' : 'Continue'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--danger-soft btn--small"
                              onClick={() => void handleAbortOperation()}
                              disabled={busy}
                              title={`Abort ${OPERATION_LABELS[
                                status.operation
                              ].toLowerCase()}`}
                              data-testid="git-operation-abort"
                            >
                              {busyAction === 'abort' ? 'Aborting…' : 'Abort'}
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
                                diffOpen={
                                  diffTarget?.path === entry.path && diffTarget.staged
                                }
                                onAction={(path) => void handleUnstage([path])}
                                onToggleDiff={handleToggleDiff}
                                onDiscard={(file) => void handleDiscard(file)}
                                onOpenCode={onOpenCodeFile}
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
                                diffOpen={
                                  diffTarget?.path === entry.path && !diffTarget.staged
                                }
                                onAction={(path) => void handleStage([path])}
                                onToggleDiff={handleToggleDiff}
                                onDiscard={(file) => void handleDiscard(file)}
                                onOpenCode={onOpenCodeFile}
                              />
                            ))
                          )}
                        </section>
                      </>
                    )}
                  </div>

                  {sceneStatus?.needsStudioReload ? (
                    <div
                      className="notice notice--warning"
                      role="status"
                      data-testid="git-scene-reload"
                      style={{ marginBottom: '10px', flexDirection: 'column', alignItems: 'flex-start', gap: '8px' }}
                    >
                      <span>
                        Git updated <code>{sceneStatus.placeFileRelativePath ?? 'place/*.rbxlx'}</code>.
                        Reopen it in Roblox Studio to view the updated scene.
                      </span>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() => void handleReopenInStudio()}
                          disabled={sceneBusy || busy}
                          data-testid="git-reopen-studio"
                        >
                          <Icon name="studio" size={13} />
                          {sceneBusy ? 'Opening…' : 'Reopen in Studio'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => void handleDismissReload()}
                          disabled={sceneBusy || busy}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <form
                    className="git-commit-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void handleCommit()
                    }}
                  >
                    <div className="git-commit-form__head">
                      <label htmlFor="git-commit-message">Commit message</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {agents.length > 0 && onSetFeatureAgent ? (
                          <select
                            aria-label="Agent for Git AI commit"
                            data-testid="git-agent-select"
                            className="assets-select"
                            style={{ height: 24, fontSize: 11, maxWidth: 135 }}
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
                        ) : null}
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => void handleAiDraft()}
                          disabled={
                            busy ||
                            !aiReady ||
                            status.files.length === 0 ||
                            status.conflictedCount > 0
                          }
                          title={
                            !aiReady
                              ? (aiBlockedMessage ?? 'Configure an AI agent first.')
                              : 'Draft a Conventional Commit message with your active AI agent'
                          }
                          data-testid="git-ai-draft"
                        >
                          {busyAction === 'ai-draft' ? 'Drafting…' : 'AI Draft'}
                        </button>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => void handleAiCommit()}
                          disabled={
                            busy ||
                            !aiReady ||
                            status.files.length === 0 ||
                            status.conflictedCount > 0
                          }
                          title={
                            !aiReady
                              ? (aiBlockedMessage ?? 'Configure an AI agent first.')
                              : 'Draft message, review changes, and commit with AI'
                          }
                          data-testid="git-ai-commit"
                        >
                          AI Commit
                        </button>
                        <button
                          type="button"
                          className="link-btn git-identity-toggle"
                          aria-expanded={showIdentityForm}
                          aria-controls="git-identity-form"
                          onClick={() => setShowIdentityForm((visible) => !visible)}
                        >
                          Git identity
                        </button>
                      </div>
                    </div>
                    <textarea
                      id="git-commit-message"
                      rows={3}
                      value={commitMessage}
                      onChange={(event) => updateCommitMessage(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                          event.preventDefault()
                          void handleCommit()
                        }
                      }}
                      placeholder="Describe your changes… (Ctrl+Enter to commit)"
                      disabled={busy}
                    />
                    <label
                      className={`git-amend-toggle ${
                        amendAvailable ? '' : 'is-disabled'
                      }`}
                      title={
                        !status.hasCommits
                          ? 'Create a commit before amending.'
                          : status.conflictedCount > 0
                            ? 'Resolve conflicts before amending.'
                            : 'Replace the last commit with staged changes and this message.'
                      }
                    >
                      <input
                        type="checkbox"
                        checked={amendActive}
                        onChange={(event) => setAmendLastCommit(event.target.checked)}
                        disabled={busy || !amendAvailable}
                      />
                      Amend last commit
                    </label>
                    <div className="git-commit-form__footer">
                      <span className="git-hint">{commitHintFor(status, amendActive)}</span>
                      <button
                        type="submit"
                        className="btn btn--primary btn--small"
                        disabled={!canSubmitCommit}
                      >
                        {commitButtonLabel}
                      </button>
                    </div>
                  </form>
                  {showIdentityForm ? (
                    <form
                      id="git-identity-form"
                      className="git-identity-card"
                      data-testid="git-identity-form"
                      onSubmit={(event) => {
                        event.preventDefault()
                        void handleSaveIdentity()
                      }}
                    >
                      <div className="git-identity-card__head">
                        <strong>Git identity</strong>
                        <span>Saved to this repository&apos;s local Git config (user.name / user.email).</span>
                      </div>
                      <div className="git-identity-card__row">
                        <div className="git-identity-card__field">
                          <label htmlFor="git-identity-name">Author name</label>
                          <input
                            id="git-identity-name"
                            type="text"
                            value={identityName}
                            onChange={(event) => setIdentityName(event.target.value)}
                            placeholder="Ada Lovelace"
                            autoComplete="name"
                            disabled={busy}
                          />
                        </div>
                        <div className="git-identity-card__field">
                          <label htmlFor="git-identity-email">Author email</label>
                          <input
                            id="git-identity-email"
                            type="email"
                            value={identityEmail}
                            onChange={(event) => setIdentityEmail(event.target.value)}
                            placeholder="ada@example.com"
                            autoComplete="email"
                            disabled={busy}
                          />
                        </div>
                      </div>
                      <div className="git-identity-card__actions">
                        <span className="git-hint">Used when creating commits.</span>
                        <button
                          type="submit"
                          className="btn btn--primary btn--small"
                          disabled={busy || !identityName.trim() || !identityEmail.trim()}
                        >
                          {busyAction === 'identity' ? 'Saving…' : 'Save identity'}
                        </button>
                      </div>
                    </form>
                  ) : null}
                  <section
                    className="git-stashes"
                    data-testid="git-stashes"
                    aria-label="Stashes"
                  >
                    <div className="git-stashes__head">
                      <button
                        type="button"
                        className="git-stashes__toggle"
                        aria-expanded={stashesOpen}
                        aria-controls="git-stashes-list"
                        onClick={() => setStashesOpen((open) => !open)}
                      >
                        <Icon
                          name={stashesOpen ? 'chevronDown' : 'chevronRight'}
                          size={13}
                        />
                        <span>
                          Stashes <span className="git-stashes__count">({stashes.length})</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => setStashFormOpen((open) => !open)}
                        disabled={busy}
                        aria-expanded={stashFormOpen}
                        aria-controls="git-stash-form"
                      >
                        Stash changes
                      </button>
                    </div>
                    {stashFormOpen ? (
                      <form
                        id="git-stash-form"
                        className="git-stash-form"
                        data-testid="git-stash-form"
                        onSubmit={(event) => {
                          event.preventDefault()
                          void handleStashPush()
                        }}
                      >
                        <input
                          type="text"
                          aria-label="Stash message"
                          placeholder="Stash message (optional)"
                          value={stashMessage}
                          onChange={(event) => setStashMessage(event.target.value)}
                          disabled={busy}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <label className="git-stash-form__check">
                          <input
                            type="checkbox"
                            checked={stashIncludeUntracked}
                            onChange={(event) =>
                              setStashIncludeUntracked(event.target.checked)
                            }
                            disabled={busy}
                          />
                          Include untracked
                        </label>
                        <div className="git-stash-form__actions">
                          <button
                            type="button"
                            className="btn btn--ghost btn--small"
                            onClick={() => {
                              setStashFormOpen(false)
                              setStashMessage('')
                              setStashIncludeUntracked(false)
                            }}
                            disabled={busy}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="btn btn--primary btn--small"
                            disabled={busy}
                          >
                            {busyAction === 'stash-push' ? 'Stashing…' : 'Save stash'}
                          </button>
                        </div>
                      </form>
                    ) : null}
                    {stashesOpen ? (
                      <div
                        id="git-stashes-list"
                        className="git-stash-list"
                        data-testid="git-stash-list"
                      >
                        {stashes.length === 0 ? (
                          <p className="git-hint">No stashes saved.</p>
                        ) : (
                          stashes.map((stash) => (
                            <div
                              key={stash.ref}
                              className="git-stash-row"
                              data-testid={`git-stash-row-${stash.index}`}
                            >
                              <div className="git-stash-row__body">
                                <span className="git-stash-row__ref">{stash.ref}</span>
                                <span
                                  className="git-stash-row__message"
                                  title={stash.message || undefined}
                                >
                                  {stash.message || 'WIP'}
                                </span>
                                <span className="git-stash-row__date">
                                  {formatRelativeTime(stash.date)}
                                </span>
                              </div>
                              <div className="git-stash-row__actions">
                                <button
                                  type="button"
                                  className="btn btn--ghost btn--small"
                                  onClick={() => void handleStashPop(stash)}
                                  disabled={busy}
                                  title={`Pop ${stash.ref}`}
                                >
                                  Pop
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--ghost btn--small git-stash-row__drop"
                                  onClick={() => void handleStashDrop(stash)}
                                  disabled={busy}
                                  title={`Drop ${stash.ref}`}
                                >
                                  Drop
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}
                  </section>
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
                        onClick={() => selectTab(item.id)}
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
                        loading={historyLoading || (loading && !history)}
                        busy={busy}
                        githubRepo={github?.repo ?? null}
                        onLoadMore={handleLoadMoreHistory}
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
                        lastPullRequest={visiblePullRequest}
                        onCreatePullRequest={(input) => void handleCreatePullRequest(input)}
                        onPublish={handlePublish}
                        onOpenGitHub={(url) => void handleOpenGitHub(url)}
                        onGoRemotes={() => selectTab('remotes')}
                        onGitHubAuthChanged={() => triggerRefresh()}
                      />
                    )}
                  </div>
                </section>
              </div>

              {diffTarget ? (
                <aside
                  className="git-diff-drawer"
                  role="dialog"
                  aria-modal="false"
                  aria-label={`Diff preview for ${diffTarget.path}`}
                  data-testid="git-diff-preview"
                >
                  <header className="git-diff-drawer__head">
                    <div className="git-diff-drawer__title">
                      <span className="git-diff-drawer__eyebrow">
                        {diffTarget.staged ? 'Staged changes' : 'Working tree changes'}
                      </span>
                      <strong className="git-diff-drawer__path">{diffTarget.path}</strong>
                    </div>
                    <div className="git-diff-drawer__controls">
                      {diffData?.binary ? <StatusPill tone="warning">Binary</StatusPill> : null}
                      {diffData?.truncated ? (
                        <StatusPill tone="warning">Truncated</StatusPill>
                      ) : null}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Close diff preview"
                        title="Close diff preview"
                        onClick={() => setDiffTarget(null)}
                      >
                        <Icon name="close" size={15} />
                      </button>
                    </div>
                  </header>
                  <div className="git-diff-drawer__body">
                    {diffLoading ? (
                      <div className="git-diff-drawer__state" role="status">
                        <span className="spinner" aria-hidden="true" />
                        <p>Loading diff…</p>
                      </div>
                    ) : diffError ? (
                      <div className="notice notice--danger" role="alert">
                        <Icon name="alert" size={15} />
                        <span>{diffError}</span>
                      </div>
                    ) : diffData && diffFile ? (
                      diffData.binary ? (
                        <SideBySideDiff file={diffFile} />
                      ) : !diffData.diff.trim() ? (
                        <div
                          className="git-diff-drawer__state"
                          data-testid="git-diff-empty"
                        >
                          <Icon name="file" size={22} />
                          <p>
                            No textual changes to preview
                            {diffTarget.staged ? ' in the staged snapshot' : ''}.
                          </p>
                        </div>
                      ) : (
                        <>
                          <SideBySideDiff file={diffFile} />
                          {diffData.truncated ? (
                            <p className="git-diff-drawer__note">
                              Diff truncated — showing the beginning of the change.
                            </p>
                          ) : null}
                        </>
                      )
                    ) : null}
                  </div>
                </aside>
              ) : null}
            </>
          )}
        </>
      ) : null}
      {confirmDialog}
    </div>
  )
}
