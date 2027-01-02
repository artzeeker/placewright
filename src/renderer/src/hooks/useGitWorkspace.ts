import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentId,
  ChangeFileEntry,
  FeatureAgentConfig,
  GitBranchInfo,
  GitCommitDetail,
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
import {
  featureBlockedMessage,
  isFeatureEnabled,
  useProjectEnvironment
} from '../lib/environment'
import { useConfirmDialog } from '../components/ConfirmDialog'
import { pushToast } from '../lib/toast'

export type GitPaneTab = 'changes' | 'history' | 'branches' | 'remotes' | 'github'
export type ChangeSection = 'staged' | 'unstaged'

interface GitDraft {
  commitMessage: string
  activeTab: GitPaneTab
}

interface HistoryLimitState {
  projectId: string
  limit: number
}

export interface DiffTarget {
  path: string
  staged: boolean
}

type PerformResult<T> = { ok: true; value: T } | { ok: false; error: string }

const HISTORY_PAGE_SIZE = 80
const HISTORY_MAX = 500

const gitDrafts = new Map<string, GitDraft>()

export const OPERATION_LABELS: Record<Exclude<GitOperationState, null>, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  bisect: 'Bisect'
}

export const FILE_STATUS_LABELS: Record<GitFileEntry['status'], string> = {
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  typechange: 'Type',
  untracked: 'Untracked',
  conflicted: 'Conflicted'
}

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

export function sectionStatus(entry: GitFileEntry, section: ChangeSection): GitFileEntry['status'] {
  if (entry.conflicted) return 'conflicted'
  const code = section === 'staged' ? entry.indexStatus : entry.workTreeStatus
  return (code ? kindFromStatusCode(code) : null) ?? entry.status
}

export function canCommitStatus(status: GitStatus, amend = false): boolean {
  if (status.conflictedCount > 0) return false
  if (status.operation && status.operation !== 'merge') return false
  if (amend) return status.hasCommits
  if (status.stagedCount === 0 && status.operation !== 'merge') return false
  return true
}

export function commitHintFor(status: GitStatus, amend = false): string {
  if (status.conflictedCount > 0) {
    if (status.operation && status.operation !== 'merge') {
      return `Resolve conflicts, then Continue or Abort.`
    }
    return 'Resolve conflicts before committing.'
  }
  if (status.operation && status.operation !== 'merge') {
    return `Use Continue or Abort to finish.`
  }
  if (status.operation === 'merge') {
    return status.stagedCount === 0
      ? 'Commit to finish merge.'
      : `${status.stagedCount} staged — commit to finish merge.`
  }
  if (amend) {
    return status.stagedCount > 0
      ? `${status.stagedCount} staged will amend last commit.`
      : 'Update last commit message.'
  }
  if (status.stagedCount === 0) return 'Stage files to commit.'
  return `${status.stagedCount} staged`
}

export function operationGuidance(
  operation: Exclude<GitOperationState, null>,
  conflictedCount: number
): string {
  switch (operation) {
    case 'merge':
      return conflictedCount > 0
        ? 'Resolve conflicts in Editor, stage them, then commit.'
        : 'Conflicts resolved. Commit to finish merge, or abort.'
    case 'rebase':
      return conflictedCount > 0
        ? 'Resolve conflicts, stage them, then Continue.'
        : 'Click Continue to apply next commit, or Abort.'
    case 'cherry-pick':
      return conflictedCount > 0
        ? 'Resolve conflicts, stage them, then Continue.'
        : 'Click Continue to finish, or Abort.'
    case 'revert':
      return conflictedCount > 0
        ? 'Resolve conflicts, stage them, then Continue.'
        : 'Click Continue to finish, or Abort.'
    case 'bisect':
      return 'Use "git bisect" in a terminal.'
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

export interface UseGitWorkspaceOptions {
  project: Project | null
  activeAgentId?: AgentId
  featureAgentConfig?: FeatureAgentConfig
  onProjectsChanged?: () => void
  onDiffOpened?: (kind: 'working' | 'commit') => void
  onGitSummaryChange?: (summary: { branch: string | null; dirtyCount: number }) => void
}

export function useGitWorkspace({
  project,
  activeAgentId = '',
  featureAgentConfig,
  onProjectsChanged,
  onDiffOpened,
  onGitSummaryChange
}: UseGitWorkspaceOptions) {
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
  const [tab, setTab] = useState<GitPaneTab>('changes')
  const [historyLimitState, setHistoryLimitState] = useState<HistoryLimitState>(() => ({
    projectId: project?.id ?? '',
    limit: HISTORY_PAGE_SIZE
  }))
  const [refreshTick, setRefreshTick] = useState(0)
  const [loading, setLoading] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [selectedRemote, setSelectedRemote] = useState('')
  const [lastPullRequest, setLastPullRequest] = useState<GitHubPullRequestResult | null>(null)
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null)
  const [diffData, setDiffData] = useState<GitWorkingTreeDiff | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [diffReloadKey, setDiffReloadKey] = useState(0)
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null)
  const [commitDetail, setCommitDetail] = useState<GitCommitDetail | null>(null)
  const [commitDetailLoading, setCommitDetailLoading] = useState(false)
  const [commitDetailError, setCommitDetailError] = useState<string | null>(null)
  const [showIdentityForm, setShowIdentityForm] = useState(false)
  const [identityName, setIdentityName] = useState('')
  const [identityEmail, setIdentityEmail] = useState('')
  const [amendLastCommit, setAmendLastCommit] = useState(false)
  const [stashesOpen, setStashesOpen] = useState(false)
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
  const statusResultRef = useRef<GitStatusResult | null>(null)
  const onDiffOpenedRef = useRef(onDiffOpened)
  onDiffOpenedRef.current = onDiffOpened
  const onGitSummaryChangeRef = useRef(onGitSummaryChange)
  onGitSummaryChangeRef.current = onGitSummaryChange

  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const envState = useProjectEnvironment(projectId)
  const envStatus = envState.projectId === projectId ? envState.status : null
  const aiReady = isFeatureEnabled(envStatus, 'chat')
  const aiBlockedMessage = featureBlockedMessage(envStatus, 'chat')

  const triggerRefresh = useCallback((): void => {
    setRefreshTick((tick) => tick + 1)
  }, [])

  useEffect(() => {
    if (!projectId || !projectExists) {
      setSceneStatus(null)
      return
    }
    let cancelled = false
    void window.roblue.scene
      .status(projectId)
      .then((res) => {
        if (!cancelled && res.ok) {
          setSceneStatus(res.value)
        }
      })
      .catch(() => undefined)
    const unsubscribe = window.roblue.scene.onUpdated((event) => {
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
  }, [projectId, projectExists, triggerRefresh])

  const statusResult =
    statusState && statusState.projectId === projectId ? statusState.value : null
  statusResultRef.current = statusResult

  const notifyNotice = useCallback((message: string): void => {
    pushToast({ message, tone: 'success' })
  }, [])

  const notifyActionError = useCallback((message: string): void => {
    pushToast({ message, tone: 'danger' })
  }, [])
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
    if (!status) {
      return
    }
    onGitSummaryChangeRef.current?.({
      branch: status.isRepo ? status.branch : null,
      dirtyCount: status.isRepo ? status.files.length : 0
    })
  }, [status])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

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
    setTab(draft?.activeTab ?? 'changes')
    setHistoryLimitState((previous) =>
      previous.projectId === nextProjectId && previous.limit === HISTORY_PAGE_SIZE
        ? previous
        : { projectId: nextProjectId, limit: HISTORY_PAGE_SIZE }
    )
    setLoading(Boolean(nextProjectId && project?.exists))
    setHistoryLoading(false)
    setError(null)
    setBusyAction(null)
    setCommitMessage(draft?.commitMessage ?? '')
    setSelectedRemote('')
    setLastPullRequest(null)
    setDiffTarget(null)
    setDiffData(null)
    setDiffLoading(false)
    setDiffError(null)
    setDiffReloadKey(0)
    setSelectedCommitHash(null)
    setCommitDetail(null)
    setCommitDetailLoading(false)
    setCommitDetailError(null)
    setShowIdentityForm(false)
    setIdentityName('')
    setIdentityEmail('')
    setAmendLastCommit(false)
    setStashesOpen(false)
    setStashFormOpen(false)
    setStashMessage('')
    setStashIncludeUntracked(false)
  }, [project?.exists, project?.id])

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
        const statusRes = await window.roblue.git.status(projectId)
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
          setSelectedCommitHash(null)
          return
        }

        const [branchesRes, remotesRes, githubRes, stashesRes] = await Promise.all([
          window.roblue.git.branches(projectId),
          window.roblue.git.remotes(projectId),
          window.roblue.git.githubStatus(projectId),
          window.roblue.git.stashList(projectId)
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
          if (statusResultRef.current) {
            notifyActionError(failures[0])
          } else {
            setError(failures[0])
          }
        }
      } catch (caught) {
        if (active()) {
          const message = errorMessage(caught)
          if (statusResultRef.current) {
            notifyActionError(message)
          } else {
            setError(message)
          }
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
  }, [projectId, projectExists, refreshTick, notifyActionError])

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
        const result = await window.roblue.git.history(projectId, limit)
        if (!active()) return
        if (!result.ok) {
          if (statusResultRef.current) {
            notifyActionError(result.error)
          } else {
            setError((previous) => previous ?? result.error)
          }
          return
        }
        setHistoryState({ projectId, value: result.value })
      } catch (caught) {
        if (active()) {
          const message = errorMessage(caught)
          if (statusResultRef.current) {
            notifyActionError(message)
          } else {
            setError((previous) => previous ?? message)
          }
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
  }, [projectId, projectExists, statusResult?.status.isRepo, refreshTick, effectiveHistoryLimit, notifyActionError])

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
        const result = await window.roblue.git.workingTreeDiff(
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
    if (!projectId || !selectedCommitHash) {
      setCommitDetail(null)
      setCommitDetailLoading(false)
      setCommitDetailError(null)
      return
    }
    const epoch = projectEpochRef.current
    let cancelled = false
    const active = (): boolean =>
      !cancelled &&
      mountedRef.current &&
      activeProjectIdRef.current === projectId &&
      projectEpochRef.current === epoch
    setCommitDetail(null)
    setCommitDetailLoading(true)
    setCommitDetailError(null)

    void (async () => {
      try {
        const result = await window.roblue.git.commitDetail(projectId, selectedCommitHash)
        if (!active()) return
        if (!result.ok) {
          setCommitDetailError(result.error)
          return
        }
        setCommitDetail(result.value)
      } catch (caught) {
        if (active()) {
          setCommitDetailError(
            caught instanceof Error ? caught.message : 'Could not load commit details.'
          )
        }
      } finally {
        if (active()) {
          setCommitDetailLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, selectedCommitHash])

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

  function selectTab(nextTab: GitPaneTab): void {
    setTab(nextTab)
    storeDraft({ commitMessage, activeTab: nextTab })
  }

  function handleSelectCommit(hash: string, openInCenter = true): void {
    setSelectedCommitHash(hash)
    if (openInCenter) {
      onDiffOpenedRef.current?.('commit')
    }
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
    const active = (): boolean =>
      mountedRef.current &&
      activeProjectIdRef.current === startedProjectId &&
      projectEpochRef.current === startedEpoch
    try {
      const result = await task()
      if (!active()) return null
      if (!result.ok) {
        notifyActionError(result.error)
        return { ok: false, error: result.error }
      }
      return { ok: true, value: result.value }
    } catch (caught) {
      if (!active()) return null
      const message = errorMessage(caught)
      notifyActionError(message)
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

  function handleRefresh(): void {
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
    const result = await perform('init', () => window.roblue.git.init(pid))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    notifyNotice('Git repository initialized.')
    onProjectsChanged?.()
    triggerRefresh()
  }

  async function handleStage(paths: string[]): Promise<void> {
    const pid = projectId
    if (!pid || paths.length === 0) return
    const result = await perform('stage', () => window.roblue.git.stage(pid, paths))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget && paths.includes(diffTarget.path)) {
      if (!diffTarget.staged) {
        const updated = result.value.status.files.find((file) => file.path === diffTarget.path)
        if (updated && updated.staged && !updated.unstaged) {
          setDiffTarget({ path: diffTarget.path, staged: true })
          return
        }
      }
      setDiffReloadKey((key) => key + 1)
    }
  }

  async function handleUnstage(paths: string[]): Promise<void> {
    const pid = projectId
    if (!pid || paths.length === 0) return
    const result = await perform('unstage', () => window.roblue.git.unstage(pid, paths))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget && paths.includes(diffTarget.path)) {
      if (diffTarget.staged) {
        const updated = result.value.status.files.find((file) => file.path === diffTarget.path)
        if (updated && updated.unstaged && !updated.staged) {
          setDiffTarget({ path: diffTarget.path, staged: false })
          return
        }
      }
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
    try {
      const res = await window.roblue.scene.openInStudio(projectId)
      if (!res.ok) {
        notifyActionError(res.error)
        return
      }
      if (mountedRef.current) {
        setSceneStatus(res.value.status)
        notifyNotice(res.value.message)
      }
    } catch (caught) {
      notifyActionError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setSceneBusy(false)
    }
  }

  async function handleDismissReload(): Promise<void> {
    if (!projectId || sceneBusy) return
    try {
      const res = await window.roblue.scene.dismissReload(projectId)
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
      window.roblue.git.aiDraftCommit(pid, {
        stageAllIfUnstaged: true,
        ...(gitAgentId ? { agentId: gitAgentId } : {}),
        ...(gitModelId !== undefined ? { modelId: gitModelId } : {})
      })
    )
    if (!result || !result.ok || !isActiveProject(pid)) return
    updateCommitMessage(result.value.message)
    notifyNotice(`Drafted commit message using ${result.value.agentName}.`)
  }

  async function handleAiCommit(): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    if (!pid || !currentStatus || busy) return
    if (currentStatus.conflictedCount > 0) {
      notifyActionError('Resolve merge conflicts before running AI Commit.')
      return
    }
    const gitAgentId = featureAgentConfig?.agentId ?? (activeAgentId || undefined)
    const gitModelId = featureAgentConfig?.modelId ?? undefined
    const draftRes = await perform('ai-draft', () =>
      window.roblue.git.aiDraftCommit(pid, {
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
      window.roblue.git.aiCommit(pid, {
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
    notifyNotice(`AI commit created with ${draft.agentName}.`)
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
      window.roblue.git.commit(pid, message, amend ? { amend: true } : undefined)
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
    notifyNotice(amend ? 'Last commit amended.' : 'Commit created.')
    triggerRefresh()
  }

  async function refreshStashes(pid: string): Promise<void> {
    try {
      const result = await window.roblue.git.stashList(pid)
      if (result.ok && isActiveProject(pid)) {
        setStashesState({ projectId: pid, value: result.value })
      }
    } catch {
      // Stash listing is best-effort.
    }
  }

  async function handleStashPush(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const message = stashMessage.trim()
    const includeUntracked = stashIncludeUntracked
    const result = await perform('stash-push', () =>
      window.roblue.git.stashPush(pid, message || undefined, includeUntracked)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setStashFormOpen(false)
    setStashMessage('')
    setStashIncludeUntracked(false)
    setDiffTarget(null)
    notifyNotice('Stashed changes.')
    await refreshStashes(pid)
  }

  async function handleStashPop(stash: GitStashEntry): Promise<void> {
    const pid = projectId
    if (!pid) return
    const result = await perform('stash-pop', () =>
      window.roblue.git.stashPop(pid, stash.ref)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    notifyNotice(`Restored ${stash.ref}.`)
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
      window.roblue.git.stashDrop(pid, stash.ref)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStashesState({ projectId: pid, value: result.value })
    notifyNotice(`Dropped ${stash.ref}.`)
  }

  async function handleCreateBranch(name: string, switchTo: boolean): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('branch-create', () =>
      window.roblue.git.createBranch(pid, name, switchTo)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value })
    if (switchTo) {
      setLastPullRequest(null)
      manualRemoteRef.current = false
    }
    notifyNotice(switchTo ? `Created and switched to ${name}.` : `Created branch ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleSwitchBranch(name: string): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('branch-switch', () =>
      window.roblue.git.switchBranch(pid, name)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value })
    setLastPullRequest(null)
    manualRemoteRef.current = false
    notifyNotice(`Switched to ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleDeleteBranch(name: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    const confirmed = await confirm({
      title: 'Delete branch?',
      message: `Delete branch "${name}"?`,
      detail: 'Uses safe delete (git branch -d). Unmerged branches are refused.',
      confirmLabel: 'Delete branch',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('branch-delete', () =>
      window.roblue.git.deleteBranch(pid, name)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setLastPullRequest(null)
    manualRemoteRef.current = false
    notifyNotice(`Deleted branch ${name}.`)
    triggerRefresh()
  }

  async function handleAddRemote(name: string, url: string): Promise<boolean> {
    const pid = projectId
    if (!pid) return false
    const result = await perform('remote-add', () =>
      window.roblue.git.addRemote(pid, name, url)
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
    notifyNotice(`Added remote ${name}.`)
    triggerRefresh()
    return true
  }

  async function handleRemoveRemote(name: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    const confirmed = await confirm({
      title: 'Remove remote?',
      message: `Remove remote "${name}"?`,
      detail: 'This does not delete the remote repository.',
      confirmLabel: 'Remove remote',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('remote-remove', () =>
      window.roblue.git.removeRemote(pid, name)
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
    notifyNotice(`Removed remote ${name}.`)
    triggerRefresh()
  }

  async function handleFetch(): Promise<void> {
    const pid = projectId
    const remote = activeRemote
    if (!pid || !remote) return
    const result = await perform('fetch', () => window.roblue.git.fetch(pid, remote))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    notifyNotice(`Fetched from ${remote}.`)
    triggerRefresh()
  }

  async function handlePull(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const result = await perform('pull', () => window.roblue.git.pull(pid))
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    notifyNotice('Pulled latest changes.')
    triggerRefresh()
  }

  async function handlePush(): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    const remote = activeRemote
    if (!pid || !remote || !currentStatus?.branch) return
    const branch = currentStatus.branch
    const result = await perform('push', () =>
      window.roblue.git.push(pid, remote, branch)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    notifyNotice(`Pushed ${branch} to ${remote}.`)
    triggerRefresh()
  }

  async function handleCreatePullRequest(input?: GitHubPullRequestInput): Promise<void> {
    const pid = projectId
    const currentStatus = statusResult?.status
    const repo = github?.repo
    if (!pid || !repo || !currentStatus?.branch) return
    const branch = currentStatus.branch
    const confirmed = await confirm({
      title: 'Create pull request?',
      message: `Push branch "${branch}" to ${repo.remoteName} and open a PR on ${repo.slug}?`,
      confirmLabel: 'Create pull request',
      tone: 'primary'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('github-pr', () =>
      window.roblue.git.createPullRequest(pid, input)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value.status })
    setLastPullRequest(result.value)
    notifyNotice(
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
      message: `Create ${input.visibility} repo "${input.name}" and push current branch?`,
      confirmLabel: 'Publish to GitHub',
      tone: 'primary'
    })
    if (!confirmed || !isActiveProject(pid)) return false
    const result = await perform('github-publish', () =>
      window.roblue.git.publishRepository(pid, input)
    )
    if (!result?.ok || !isActiveProject(pid)) return false
    setStatusState({ projectId: pid, value: result.value.status })
    setLastPullRequest(null)
    notifyNotice(`Published to ${result.value.url}.`)
    triggerRefresh()
    return true
  }

  async function handleOpenGitHub(url: string): Promise<void> {
    const pid = projectId
    if (!pid) return
    try {
      const result = await window.roblue.git.openGitHub(pid, url)
      if (!result.ok && isActiveProject(pid)) {
        notifyActionError(result.error)
      }
    } catch (caught) {
      if (isActiveProject(pid)) {
        notifyActionError(errorMessage(caught))
      }
    }
  }

  async function handleContinueOperation(): Promise<void> {
    const pid = projectId
    const operation = statusResult?.status.operation
    if (!pid || !operation) return
    const label = OPERATION_LABELS[operation]
    const result = await perform('continue', () =>
      window.roblue.git.continueOperation(pid)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    notifyNotice(`${label} continued.`)
    triggerRefresh()
  }

  async function handleAbortOperation(): Promise<void> {
    const pid = projectId
    const operation = statusResult?.status.operation
    if (!pid || !operation) return
    const label = OPERATION_LABELS[operation]
    const confirmed = await confirm({
      title: `Abort ${label.toLowerCase()}?`,
      message: `Discard progress made during the ${label.toLowerCase()}?`,
      confirmLabel: `Abort ${label.toLowerCase()}`,
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('abort', () =>
      window.roblue.git.abortOperation(pid)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    setDiffTarget(null)
    notifyNotice(`${label} aborted.`)
    triggerRefresh()
  }

  async function handleSaveIdentity(): Promise<void> {
    const pid = projectId
    if (!pid) return
    const name = identityName.trim()
    const email = identityEmail.trim()
    if (!name || !email) {
      notifyActionError('Enter a Git author name and email.')
      return
    }
    const result = await perform('identity', () =>
      window.roblue.git.setIdentity(pid, name, email)
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setShowIdentityForm(false)
    notifyNotice(`Git identity saved as ${name} <${email}>.`)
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
      confirmLabel: untracked ? 'Delete file' : 'Discard changes',
      tone: 'danger'
    })
    if (!confirmed || !isActiveProject(pid)) return
    const result = await perform('discard', () =>
      window.roblue.git.discard(pid, [entry.path])
    )
    if (!result?.ok || !isActiveProject(pid)) return
    setStatusState({ projectId: pid, value: result.value })
    if (diffTarget?.path === entry.path) {
      setDiffTarget(null)
    }
    notifyNotice(
      untracked ? `Deleted ${entry.path}.` : `Discarded changes to ${entry.path}.`
    )
  }

  function handleToggleDiff(entry: GitFileEntry, section: ChangeSection): void {
    const staged = section === 'staged'
    setDiffTarget({ path: entry.path, staged })
    onDiffOpenedRef.current?.('working')
  }

  function handleSelectDiff(path: string, staged: boolean): void {
    setDiffTarget({ path, staged })
  }

  function handleClearDiff(): void {
    setDiffTarget(null)
  }

  function handleClearCommitDetail(): void {
    setSelectedCommitHash(null)
    setCommitDetail(null)
    setCommitDetailError(null)
    setCommitDetailLoading(false)
  }

  function handleSelectRemote(remote: string): void {
    manualRemoteRef.current = true
    setSelectedRemote(remote)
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

  return {
    projectId,
    statusResult,
    status,
    history,
    branches,
    remotes,
    github,
    stashes,
    tab,
    selectTab,
    loading,
    historyLoading,
    error,
    setError,
    busy,
    busyAction,
    activeRemote,
    handleSelectRemote,
    commitMessage,
    updateCommitMessage,
    stagedFiles,
    unstagedFiles,
    amendAvailable,
    amendActive,
    setAmendLastCommit,
    canSubmitCommit,
    commitButtonLabel,
    visiblePullRequest,
    diffTarget,
    diffData,
    diffFile,
    diffLoading,
    diffError,
    selectedCommitHash,
    commitDetail,
    commitDetailLoading,
    commitDetailError,
    handleSelectCommit,
    showIdentityForm,
    setShowIdentityForm,
    identityName,
    setIdentityName,
    identityEmail,
    setIdentityEmail,
    stashesOpen,
    setStashesOpen,
    stashFormOpen,
    setStashFormOpen,
    stashMessage,
    setStashMessage,
    stashIncludeUntracked,
    setStashIncludeUntracked,
    sceneStatus,
    sceneBusy,
    aiReady,
    aiBlockedMessage,
    triggerRefresh,
    handleRefresh,
    handleLoadMoreHistory,
    handleInit,
    handleStage,
    handleUnstage,
    handleStageAll,
    handleUnstageAll,
    handleReopenInStudio,
    handleDismissReload,
    handleAiDraft,
    handleAiCommit,
    handleCommit,
    handleStashPush,
    handleStashPop,
    handleStashDrop,
    handleCreateBranch,
    handleSwitchBranch,
    handleDeleteBranch,
    handleAddRemote,
    handleRemoveRemote,
    handleFetch,
    handlePull,
    handlePush,
    handleCreatePullRequest,
    handlePublish,
    handleOpenGitHub,
    handleContinueOperation,
    handleAbortOperation,
    handleSaveIdentity,
    handleDiscard,
    handleToggleDiff,
    handleSelectDiff,
    handleClearDiff,
    handleClearCommitDetail,
    confirmDialog
  }
}

export type GitWorkspaceController = ReturnType<typeof useGitWorkspace>
