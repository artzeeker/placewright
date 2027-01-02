import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  ChangesPart,
  ChatConfigOptionView,
  ChatEvent,
  ChatImageAttachment,
  ChatPermissionMode,
  ChatSessionDetail,
  ChatSessionState,
  ChatSessionSummary,
  ChatSessionUsage,
  FeatureAgentConfig,
  McpServerView,
  PermissionAuditEntry,
  PlanPart,
  PlaybookChapterSummary,
  Project,
  ProjectMapPreview,
  ProjectPlaybookConfig,
  RolePresetSummary,
  UserMessagePart
} from '@shared/contracts'
import { agentDisplayName, BUILTIN_ROBLOX_MCP_ID } from '@shared/contracts'
import { clearChatDraft, DRAFT_SESSION_KEY, getChatDraft } from '../components/ChatComposer'
import type { DraftOverride } from '../components/ChatComposer'
import { useConfirmDialog } from '../components/ConfirmDialog'
import {
  buildUnifiedBackgroundCommands,
  computeContextMeter
} from '../lib/chatCommands'
import { pushToast } from '../lib/toast'

export { DRAFT_SESSION_KEY }

export type ChatToolModalTab = 'playbook' | 'guidance' | 'audit'

export interface OptimisticTurn {
  clientId: string
  sessionId: string
  userPart: UserMessagePart
  basePartCount: number
  phase: 'creating' | 'connecting' | 'sending'
  startedAt: number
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
    error: detail.error,
    pinned: detail.pinned,
    permissionMode: detail.permissionMode,
    modelId: detail.modelId,
    effort: detail.effort,
    usage: detail.usage,
    configOptions: detail.configOptions,
    availableCommands: detail.availableCommands,
    backgroundCommands: detail.backgroundCommands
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
  return sortSessions(next)
}

function sortSessions(sessions: ChatSessionSummary[]): ChatSessionSummary[] {
  return [...sessions].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1
    }
    const updated = right.updatedAt.localeCompare(left.updatedAt)
    if (updated !== 0) {
      return updated
    }
    return right.createdAt.localeCompare(left.createdAt)
  })
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${millions >= 10 ? Math.round(millions) : Number(millions.toFixed(1))}m`
  }
  if (value >= 10_000) {
    const thousands = value / 1_000
    return `${thousands >= 100 ? Math.round(thousands) : Number(thousands.toFixed(1))}k`
  }
  return value.toLocaleString('en-US')
}

function isNumeric(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function describeUsage(usage: ChatSessionUsage | null): { text: string; title: string } | null {
  if (!usage) {
    return null
  }
  const details: string[] = []
  if (isNumeric(usage.inputTokens)) {
    details.push(`Input ${usage.inputTokens.toLocaleString('en-US')}`)
  }
  if (isNumeric(usage.outputTokens)) {
    details.push(`Output ${usage.outputTokens.toLocaleString('en-US')}`)
  }
  if (isNumeric(usage.totalTokens)) {
    details.push(`Total ${usage.totalTokens.toLocaleString('en-US')}`)
  }
  if (isNumeric(usage.contextUsed)) {
    details.push(`Context ${usage.contextUsed.toLocaleString('en-US')}`)
  }
  if (isNumeric(usage.contextSize)) {
    details.push(`Context size ${usage.contextSize.toLocaleString('en-US')}`)
  }

  let text: string | null = null
  if (isNumeric(usage.contextUsed) && isNumeric(usage.contextSize) && usage.contextSize > 0) {
    text = `${formatTokenCount(usage.contextUsed)} / ${formatTokenCount(usage.contextSize)} tokens`
  } else if (isNumeric(usage.totalTokens)) {
    text = `${formatTokenCount(usage.totalTokens)} tokens`
  } else if (isNumeric(usage.inputTokens) && isNumeric(usage.outputTokens)) {
    text = `${formatTokenCount(usage.inputTokens)} in · ${formatTokenCount(usage.outputTokens)} out tokens`
  } else if (isNumeric(usage.inputTokens)) {
    text = `${formatTokenCount(usage.inputTokens)} input tokens`
  } else if (isNumeric(usage.outputTokens)) {
    text = `${formatTokenCount(usage.outputTokens)} output tokens`
  } else if (isNumeric(usage.contextUsed)) {
    text = `${formatTokenCount(usage.contextUsed)} context tokens`
  } else if (isNumeric(usage.contextSize)) {
    text = `${formatTokenCount(usage.contextSize)} context limit`
  }
  if (!text) {
    return null
  }
  return { text, title: details.length > 0 ? details.join(' · ') : text }
}

export function auditBadge(entry: PermissionAuditEntry): {
  label: string
  tone: 'success' | 'danger' | 'neutral' | 'warning'
} {
  switch (entry.scope) {
    case 'allow_always':
      return { label: 'Allowed · Session', tone: 'success' }
    case 'allow_once':
      return { label: 'Allowed · Once', tone: 'success' }
    case 'reject_always':
      return { label: 'Rejected · Session', tone: 'danger' }
    case 'reject_once':
      return { label: 'Rejected · Once', tone: 'danger' }
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' }
    case 'reject':
    default:
      return entry.decision === 'allow'
        ? { label: 'Allowed', tone: 'success' }
        : entry.decision === 'cancelled'
          ? { label: 'Cancelled', tone: 'neutral' }
          : { label: 'Rejected', tone: 'danger' }
  }
}

function applyDelta(detail: ChatSessionDetail, partId: string, delta: string): ChatSessionDetail {
  let changed = false
  const parts = detail.parts.map((part) => {
    if (part.id !== partId) {
      return part
    }
    if (part.kind === 'agent_message' || part.kind === 'thinking') {
      changed = true
      return { ...part, text: part.text + delta }
    }
    return part
  })
  return changed ? { ...detail, parts } : detail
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
    return applyDelta(detail, event.partId, event.delta)
  }

  if (event.type === 'part_updated') {
    return {
      ...detail,
      parts: detail.parts.map((part) => (part.id === event.part.id ? event.part : part))
    }
  }

  if (event.type === 'session_rewound') {
    return event.detail
  }

  return detail
}

function replayBufferedEvents(
  detail: ChatSessionDetail,
  events: ChatEvent[],
  sessionId: string
): ChatSessionDetail {
  let next = detail
  for (const event of events) {
    if (event.type === 'session_updated') {
      if (event.session.id !== sessionId) {
        continue
      }
      if (next.updatedAt > event.session.updatedAt) {
        continue
      }
      next = { ...next, ...event.session }
      continue
    }
    if (event.type === 'session_removed') {
      continue
    }
    if (event.sessionId !== sessionId) {
      continue
    }
    if (event.type === 'part_created') {
      // Dedupe parts already present in the getSession snapshot.
      if (next.parts.some((part) => part.id === event.part.id)) {
        continue
      }
      next = {
        ...next,
        parts: [...next.parts, event.part].sort((left, right) => left.seq - right.seq)
      }
      continue
    }
    if (event.type === 'part_updated') {
      const existing = next.parts.find((part) => part.id === event.part.id)
      if (!existing) {
        next = {
          ...next,
          parts: [...next.parts, event.part].sort((left, right) => left.seq - right.seq)
        }
        continue
      }
      // Dedupe updates already reflected in the snapshot by timestamp.
      if (existing.updatedAt >= event.part.updatedAt) {
        continue
      }
      next = {
        ...next,
        parts: next.parts.map((part) => (part.id === event.part.id ? event.part : part))
      }
      continue
    }
    if (event.type === 'part_delta') {
      next = applyDelta(next, event.partId, event.delta)
      continue
    }
    if (event.type === 'background_commands_updated') {
      next = { ...next, backgroundCommands: event.commands }
    }
  }
  return next
}

export const PROMPT_STARTERS = [
  {
    label: 'Double-jump physics',
    prompt:
      'Add responsive double-jump physics with coyote time and put tunable settings in a shared config module.'
  },
  {
    label: 'Coin shop UI',
    prompt:
      'Create a clean Coin Shop ScreenGui with a speed boost upgrade and server-side purchase validation.'
  },
  {
    label: 'Checkpoint save',
    prompt:
      'Implement an obby checkpoint system that tracks stage progress and saves player stages safely.'
  },
  {
    label: 'Fix Studio errors',
    prompt:
      'Inspect the project scripts for runtime bugs or Luau type issues and explain any fixes before changing unrelated code.'
  },
  {
    label: 'Review Luau structure',
    prompt:
      'Review the current Luau project layout and suggest the cleanest next gameplay module to add.'
  },
  {
    label: 'Review & commit',
    prompt:
      'Review my current git status and diff, summarize the code and scene changes, stage the relevant files, and create a clear Conventional Commit.'
  }
] as const

// Preserved across WorkspaceView mounts (Assets/Studio navigation) so returning
// to Workspace restores the previously selected conversation for each project.
const selectedSessionByProject = new Map<string, string>()

export interface UseChatWorkspaceOptions {
  activeProject: Project | null
  agent: AgentDetection | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  featureAgentConfig?: FeatureAgentConfig
  defaultModelByAgent?: Record<string, string>
  defaultEffortByAgent?: Record<string, string>
  mcpServers?: McpServerView[]
  onTurnFinished?: () => void
  onActivateChat?: () => void
  autoStartProjectId?: string | null
  onAutoStartConsumed?: () => void
  initialDraftText?: string | null
  onInitialDraftConsumed?: () => void
}

export function useChatWorkspace({
  activeProject,
  agent,
  agents,
  activeAgentId,
  featureAgentConfig,
  defaultModelByAgent,
  defaultEffortByAgent,
  mcpServers = [],
  onTurnFinished,
  onActivateChat,
  autoStartProjectId,
  onAutoStartConsumed,
  initialDraftText,
  onInitialDraftConsumed
}: UseChatWorkspaceOptions) {
  const projectId = activeProject?.id ?? ''
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([])
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [draftNewChat, setDraftNewChat] = useState(false)
  const [draftPermissionMode, setDraftPermissionMode] = useState<ChatPermissionMode>('ask')
  const [optimisticTurn, setOptimisticTurn] = useState<OptimisticTurn | null>(null)
  const [liveStreamPartIds, setLiveStreamPartIds] = useState<ReadonlySet<string>>(() => new Set())
  const [composerInstanceKey, setComposerInstanceKey] = useState(0)
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false)
  const [detail, setDetail] = useState<ChatSessionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [creating, setCreating] = useState(false)
  const [sessionAction, setSessionAction] = useState<'close' | 'delete' | null>(null)
  const [pendingPermissionId, setPendingPermissionId] = useState<string | null>(null)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [changeAction, setChangeAction] = useState<string | null>(null)
  const [changeErrors, setChangeErrors] = useState<Record<string, string>>({})
  const [draftOverride, setDraftOverride] = useState<DraftOverride | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [rewinding, setRewinding] = useState(false)
  const [guidance, setGuidance] = useState<string | null>(null)
  const [guidanceLoaded, setGuidanceLoaded] = useState(false)
  const [guidanceError, setGuidanceError] = useState<string | null>(null)
  const [playbookChapters, setPlaybookChapters] = useState<PlaybookChapterSummary[]>([])
  const [rolePresets, setRolePresets] = useState<RolePresetSummary[]>([])
  const [playbookConfig, setPlaybookConfig] = useState<ProjectPlaybookConfig | null>(null)
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null)
  const [projectMapPreview, setProjectMapPreview] = useState<ProjectMapPreview | null>(null)
  const [mappingProject, setMappingProject] = useState(false)
  const [applyingMap, setApplyingMap] = useState(false)
  const [playbookError, setPlaybookError] = useState<string | null>(null)
  const [activeToolModal, setActiveToolModal] = useState<ChatToolModalTab | null>(null)
  const [sessionFilter, setSessionFilter] = useState('')
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [focusComposerNonce, setFocusComposerNonce] = useState(0)
  const [headerAction, setHeaderAction] = useState<'rename' | 'pin' | 'export' | null>(null)
  const [configBusyId, setConfigBusyId] = useState<string | null>(null)
  const [permissionModeBusy, setPermissionModeBusy] = useState(false)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditEntries, setAuditEntries] = useState<PermissionAuditEntry[]>([])
  const [auditError, setAuditError] = useState<string | null>(null)
  const [queuedBySession, setQueuedBySession] = useState<Record<string, string[]>>({})
  const guidanceOpen = activeToolModal === 'guidance'
  const playbookOpen = activeToolModal === 'playbook'
  const auditOpen = activeToolModal === 'audit'
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const selectedRef = useRef<string | null>(null)
  const draftNewChatRef = useRef(false)
  const draftPermissionModeRef = useRef<ChatPermissionMode>('ask')
  const optimisticTurnRef = useRef<OptimisticTurn | null>(null)
  const liveStreamPartIdsRef = useRef<Set<string>>(new Set())
  const sendEpochRef = useRef(0)
  const sessionsRef = useRef<ChatSessionSummary[]>([])
  sessionsRef.current = sessions
  const projectIdRef = useRef('')
  const detailRef = useRef<ChatSessionDetail | null>(null)
  const detailLoadingRef = useRef(false)
  const creatingRef = useRef(false)
  const handleNewChatRef = useRef<() => Promise<void>>(async () => undefined)
  const sendingRef = useRef(false)
  const stoppingRef = useRef(false)
  const pendingPermissionIdRef = useRef<string | null>(null)
  const changeActionRef = useRef<string | null>(null)
  const sessionActionRef = useRef<'close' | 'delete' | null>(null)
  const restartingRef = useRef(false)
  const pendingEventsRef = useRef<ChatEvent[]>([])
  const bufferedDeltasRef = useRef<Map<string, string>>(new Map())
  const renamingSessionIdRef = useRef<string | null>(null)
  renamingSessionIdRef.current = renamingSessionId
  const newChatConfigRef = useRef<{
    agentId: AgentId
    modelId: string | null
    effort: string | null
  }>({ agentId: activeAgentId, modelId: null, effort: null })
  const rafRef = useRef<number | null>(null)
  const skipNextLoadSessionIdRef = useRef<string | null>(null)
  const draftNonceRef = useRef(0)
  const timelineRef = useRef<HTMLDivElement>(null)
  const timelineContentRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const isAwayFromBottomRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const programmaticScrollRef = useRef(false)
  const programmaticScrollRafRef = useRef<number | null>(null)
  const headerActionRef = useRef<'rename' | 'pin' | 'export' | null>(null)
  const configBusyRef = useRef<string | null>(null)
  const auditRequestRef = useRef(0)
  const queuedRef = useRef<Record<string, string[]>>({})
  const cancelRequestedRef = useRef<string | null>(null)
  const turnStateRef = useRef<{
    sessionId: string
    state: ChatSessionState
    error: string | null
  } | null>(null)

  const onTurnFinishedRef = useRef(onTurnFinished)
  onTurnFinishedRef.current = onTurnFinished
  const onActivateChatRef = useRef(onActivateChat)
  onActivateChatRef.current = onActivateChat

  useEffect(() => {
    selectedRef.current = selectedSessionId
  }, [selectedSessionId])

  useEffect(() => {
    projectIdRef.current = projectId
  }, [projectId])

  useEffect(() => {
    detailRef.current = detail
  }, [detail])

  useEffect(() => {
    detailLoadingRef.current = detailLoading
  }, [detailLoading])

  useEffect(() => {
    creatingRef.current = creating
  }, [creating])

  useEffect(() => {
    sendingRef.current = sending
  }, [sending])

  useEffect(() => {
    stoppingRef.current = stopping
  }, [stopping])

  useEffect(() => {
    pendingPermissionIdRef.current = pendingPermissionId
  }, [pendingPermissionId])

  useEffect(() => {
    changeActionRef.current = changeAction
  }, [changeAction])

  useEffect(() => {
    sessionActionRef.current = sessionAction
  }, [sessionAction])

  useEffect(() => {
    restartingRef.current = restarting
  }, [restarting])

  useEffect(() => {
    return () => {
      if (programmaticScrollRafRef.current !== null) {
        cancelAnimationFrame(programmaticScrollRafRef.current)
        programmaticScrollRafRef.current = null
      }
    }
  }, [])

  const clearBufferedDeltas = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    bufferedDeltasRef.current = new Map()
  }, [])

  // Flush all queued streaming deltas in a single detail update.
  const flushDeltas = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const deltas = bufferedDeltasRef.current
    if (deltas.size === 0) {
      return
    }
    bufferedDeltasRef.current = new Map()
    setDetail((previous) => {
      if (!previous) {
        return previous
      }
      let next = previous
      for (const [partId, delta] of deltas) {
        next = applyDelta(next, partId, delta)
      }
      return next
    })
  }, [])

  // Load the session list for the active project and restore the last chat.
  useEffect(() => {
    projectIdRef.current = projectId
    selectedRef.current = null
    draftNewChatRef.current = false
    draftPermissionModeRef.current = 'ask'
    optimisticTurnRef.current = null
    liveStreamPartIdsRef.current = new Set()
    sendEpochRef.current += 1
    isAwayFromBottomRef.current = false
    stickToBottomRef.current = true
    lastScrollTopRef.current = 0
    detailRef.current = null
    detailLoadingRef.current = false
    pendingEventsRef.current = []
    skipNextLoadSessionIdRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    bufferedDeltasRef.current = new Map()
    pendingPermissionIdRef.current = null
    changeActionRef.current = null
    sessionActionRef.current = null
    restartingRef.current = false
    creatingRef.current = false
    sendingRef.current = false
    headerActionRef.current = null
    configBusyRef.current = null
    auditRequestRef.current += 1
    queuedRef.current = {}
    cancelRequestedRef.current = null
    turnStateRef.current = null

    setSessions([])
    setSelectedSessionId(null)
    setDraftNewChat(false)
    setDraftPermissionMode('ask')
    setOptimisticTurn(null)
    setLiveStreamPartIds(new Set())
    setIsAwayFromBottom(false)
    setSending(false)
    setDetail(null)
    setDetailLoading(false)
    setComposerError(null)
    setChangeAction(null)
    setChangeErrors({})
    setDraftOverride(null)
    setPendingPermissionId(null)
    setSessionAction(null)
    setRestarting(false)
    setCreating(false)
    setSessionsLoaded(false)
    setSessionFilter('')
    setRenamingSessionId(null)
    setRenameValue('')
    setHeaderAction(null)
    setConfigBusyId(null)
    setActiveToolModal(null)
    setAuditLoading(false)
    setAuditEntries([])
    setAuditError(null)
    setQueuedBySession({})

    if (!projectId) {
      setSessionsLoaded(true)
      return
    }

    let cancelled = false
    void (async () => {
      try {
        const result = await window.roblue.chat.listSessions(projectId)
        if (cancelled || projectIdRef.current !== projectId) {
          return
        }
        if (result.ok) {
          const sorted = sortSessions(result.value)
          setSessions(sorted)
          const saved = selectedSessionByProject.get(projectId)
          const nextId =
            saved && sorted.some((session) => session.id === saved)
              ? saved
              : (sorted[0]?.id ?? null)
          if (nextId) {
            selectedRef.current = nextId
            selectedSessionByProject.set(projectId, nextId)
            pendingEventsRef.current = []
            detailLoadingRef.current = true
            setDetailLoading(true)
            setSelectedSessionId(nextId)
          } else {
            selectedSessionByProject.delete(projectId)
          }
        } else {
          setComposerError(result.error)
        }
      } catch (caught) {
        if (!cancelled && projectIdRef.current === projectId) {
          setComposerError(errorMessage(caught))
        }
      } finally {
        if (!cancelled && projectIdRef.current === projectId) {
          setSessionsLoaded(true)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId])

  // Load the selected session, buffering and replaying events that arrive while
  // the snapshot request is in flight so streaming deltas are never dropped.
  useEffect(() => {
    const sessionId = selectedSessionId
    clearBufferedDeltas()

    if (!sessionId) {
      detailLoadingRef.current = false
      detailRef.current = null
      pendingEventsRef.current = []
      setDetail(null)
      setDetailLoading(false)
      return
    }

    if (skipNextLoadSessionIdRef.current === sessionId) {
      skipNextLoadSessionIdRef.current = null
      const current = detailRef.current
      const buffered = pendingEventsRef.current
      pendingEventsRef.current = []
      if (current && current.id === sessionId) {
        const merged =
          buffered.length > 0 ? replayBufferedEvents(current, buffered, sessionId) : current
        detailRef.current = merged
        setDetail(merged)
      }
      detailLoadingRef.current = false
      setDetailLoading(false)
      return
    }

    let cancelled = false
    detailLoadingRef.current = true
    setDetailLoading(true)
    setComposerError(null)
    setChangeErrors({})
    stickToBottomRef.current = true

    void (async () => {
      const projectIdAtStart = projectIdRef.current
      try {
        const result = await window.roblue.chat.getSession(sessionId)
        if (
          cancelled ||
          selectedRef.current !== sessionId ||
          projectIdRef.current !== projectIdAtStart
        ) {
          return
        }
        if (result.ok) {
          let loaded = result.value
          const buffered = pendingEventsRef.current
          pendingEventsRef.current = []
          if (buffered.length > 0) {
            loaded = replayBufferedEvents(loaded, buffered, sessionId)
          }
          detailRef.current = loaded
          setDetail(loaded)
        } else {
          detailRef.current = null
          pendingEventsRef.current = []
          setDetail(null)
          setComposerError(result.error)
        }
      } catch (caught) {
        if (
          !cancelled &&
          selectedRef.current === sessionId &&
          projectIdRef.current === projectIdAtStart
        ) {
          setComposerError(errorMessage(caught))
        }
      } finally {
        if (
          !cancelled &&
          selectedRef.current === sessionId &&
          projectIdRef.current === projectIdAtStart
        ) {
          detailLoadingRef.current = false
          setDetailLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [selectedSessionId, clearBufferedDeltas])

  // Read project guidance (AGENTS.md) whenever the active project changes.
  useEffect(() => {
    setGuidance(null)
    setGuidanceError(null)
    setActiveToolModal((current) => (current === 'guidance' ? null : current))

    if (!projectId || !activeProject?.exists) {
      setGuidanceLoaded(true)
      return
    }

    setGuidanceLoaded(false)
    let cancelled = false
    void (async () => {
      try {
        const result = await window.roblue.chat.getGuidance(projectId)
        if (cancelled || projectIdRef.current !== projectId) {
          return
        }
        if (result.ok) {
          setGuidance(result.value)
        } else {
          setGuidanceError(result.error)
        }
      } catch (caught) {
        if (!cancelled && projectIdRef.current === projectId) {
          setGuidanceError(errorMessage(caught))
        }
      } finally {
        if (!cancelled && projectIdRef.current === projectId) {
          setGuidanceLoaded(true)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, activeProject?.exists])

  useEffect(() => {
    const unsubscribe = window.roblue.chat.onEvent((event) => {
      if (event.type === 'session_removed') {
        setSessions((previous) => previous.filter((session) => session.id !== event.sessionId))
        if (queuedRef.current[event.sessionId]) {
          const nextQueues = { ...queuedRef.current }
          delete nextQueues[event.sessionId]
          queuedRef.current = nextQueues
          setQueuedBySession(nextQueues)
        }
        if (selectedRef.current === event.sessionId) {
          const removedProjectId = projectIdRef.current
          if (
            removedProjectId &&
            selectedSessionByProject.get(removedProjectId) === event.sessionId
          ) {
            selectedSessionByProject.delete(removedProjectId)
          }
          selectedRef.current = null
          detailRef.current = null
          detailLoadingRef.current = false
          pendingEventsRef.current = []
          clearBufferedDeltas()
          pendingPermissionIdRef.current = null
          changeActionRef.current = null
          sessionActionRef.current = null
          restartingRef.current = false
          headerActionRef.current = null
          configBusyRef.current = null
          cancelRequestedRef.current = null
          setSelectedSessionId(null)
          setDetail(null)
          setDetailLoading(false)
          setDraftOverride(null)
          setPendingPermissionId(null)
          setChangeAction(null)
          setSessionAction(null)
          setRestarting(false)
          setRenamingSessionId(null)
          setRenameValue('')
          setHeaderAction(null)
          setConfigBusyId(null)
        }
        return
      }

      if (event.type === 'session_updated') {
        const summary = event.session
        if (summary.projectId !== projectIdRef.current) {
          return
        }
        setSessions((previous) => upsertSession(previous, summary))
        if (summary.state === 'ready') {
          onTurnFinishedRef.current?.()
        }
        if (selectedRef.current !== summary.id) {
          return
        }
        if (detailLoadingRef.current) {
          pendingEventsRef.current.push(event)
          return
        }
        flushDeltas()
        setDetail((previous) => {
          if (!previous || previous.id !== summary.id) {
            return previous
          }
          if (previous.updatedAt > summary.updatedAt) {
            return previous
          }
          return { ...previous, ...summary }
        })
        return
      }

      if (event.sessionId !== selectedRef.current) {
        return
      }
      if (detailLoadingRef.current) {
        pendingEventsRef.current.push(event)
        return
      }

      if (event.type === 'part_delta') {
        const buffered = bufferedDeltasRef.current
        buffered.set(event.partId, (buffered.get(event.partId) ?? '') + event.delta)
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null
            flushDeltas()
          })
        }
        return
      }

      // Flush pending deltas before a structural/session event so ordering is exact.
      flushDeltas()
      if (event.type === 'session_rewound') {
        clearBufferedDeltas()
        optimisticTurnRef.current = null
        liveStreamPartIdsRef.current = new Set()
        detailRef.current = event.detail
        setOptimisticTurn(null)
        setLiveStreamPartIds(new Set())
        setDetail(event.detail)
        setSessions((previous) => upsertSession(previous, toSummary(event.detail)))
        return
      }
      if (event.type === 'background_commands_updated') {
        setDetail((previous) =>
          previous && previous.id === event.sessionId
            ? { ...previous, backgroundCommands: event.commands }
            : previous
        )
        return
      }
      if (event.type === 'part_created') {
        if (
          event.part.kind === 'user_message' &&
          optimisticTurnRef.current?.sessionId === event.sessionId
        ) {
          optimisticTurnRef.current = null
          setOptimisticTurn(null)
        }
        if (event.part.kind === 'agent_message') {
          liveStreamPartIdsRef.current.add(event.part.id)
          setLiveStreamPartIds(new Set(liveStreamPartIdsRef.current))
        }
      }
      setDetail((previous) =>
        previous && previous.id === event.sessionId ? applyPartEvent(previous, event) : previous
      )
    })

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe()
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [clearBufferedDeltas, flushDeltas])

  const canUseProject = Boolean(activeProject?.exists)
  const agentReady = agent?.status === 'ready'
  const canCreateChat = canUseProject && agentReady

  useEffect(() => {
    if (
      !autoStartProjectId ||
      !activeProject?.exists ||
      activeProject.id !== autoStartProjectId ||
      !sessionsLoaded
    ) {
      return
    }
    onAutoStartConsumed?.()
    if (sessions.length === 0 && agentReady && !creatingRef.current) {
      void handleNewChatRef.current()
    }
  }, [
    autoStartProjectId,
    activeProject?.exists,
    activeProject?.id,
    sessionsLoaded,
    sessions.length,
    agentReady,
    onAutoStartConsumed
  ])

  const changesLocked =
    detail !== null &&
    (detail.state === 'starting' || detail.state === 'running' || detail.state === 'cancelling')
  const activeProjectLabel = useMemo(() => activeProject?.name ?? '', [activeProject?.name])
  const newChatAgentId = featureAgentConfig?.agentId ?? activeAgentId
  const newChatAgent =
    agents.find((candidate) => candidate.id === newChatAgentId) ?? agent
  const newChatModelId =
    featureAgentConfig?.modelId ?? defaultModelByAgent?.[newChatAgentId] ?? null
  const newChatEffort =
    featureAgentConfig?.effort ?? defaultEffortByAgent?.[newChatAgentId] ?? null
  newChatConfigRef.current = {
    agentId: newChatAgentId,
    modelId: newChatModelId,
    effort: newChatEffort
  }
  const activeAgentName = newChatAgent?.name ?? agentDisplayName(newChatAgentId)
  const newChatAgentReady = newChatAgent?.status === 'ready'

  useEffect(() => {
    if (!initialDraftText) {
      return
    }
    if (!selectedSessionId && !draftNewChat) {
      if (!activeProject?.exists || !(newChatAgentReady || agentReady)) {
        return
      }
      void handleNewChatRef.current()
    }
    onActivateChatRef.current?.()
    draftNonceRef.current += 1
    setDraftOverride({ text: initialDraftText, nonce: draftNonceRef.current })
    onInitialDraftConsumed?.()
  }, [
    initialDraftText,
    selectedSessionId,
    draftNewChat,
    activeProject?.exists,
    newChatAgentReady,
    agentReady,
    onInitialDraftConsumed
  ])
  const effectiveDetailAgentId = detail
    ? detail.parts.length === 0
      ? newChatAgentId
      : detail.agentId
    : newChatAgentId
  const effectiveDetailModelId = detail
    ? detail.parts.length === 0
      ? newChatModelId
      : (detail.modelId ?? null)
    : newChatModelId
  const effectiveDetailEffort = detail
    ? detail.parts.length === 0
      ? newChatEffort
      : (detail.effort ?? null)
    : newChatEffort
  const sessionAgent = detail
    ? (agents.find((candidate) => candidate.id === effectiveDetailAgentId) ?? null)
    : null
  const sessionAgentName = detail
    ? (sessionAgent?.name ?? agentDisplayName(effectiveDetailAgentId))
    : activeAgentName
  const agentOptions = agents.length > 0 ? agents : agent ? [agent] : []
  const guidanceBadge = !guidanceLoaded ? '…' : guidance ? 'AGENTS.md' : 'No AGENTS.md'
  const robloxMcp = mcpServers.find((server) => server.id === BUILTIN_ROBLOX_MCP_ID) ?? null
  const activeReadyMcp = mcpServers.filter(
    (server) => server.enabled && server.status === 'ready'
  )
  const robloxMcpMissing = Boolean(robloxMcp && robloxMcp.status !== 'ready')
  const mcpBadgeText = robloxMcpMissing
    ? 'Roblox MCP missing'
    : `${activeReadyMcp.length} active`
  const mcpTitle = robloxMcpMissing
    ? (robloxMcp?.statusMessage ??
      'Roblox Studio MCP is required. Open Agent & Settings to configure it.')
    : activeReadyMcp.length > 0
      ? `Shared MCP servers: ${activeReadyMcp.map((server) => server.name).join(', ')}`
      : 'No active MCP servers. Open Agent & Settings to configure MCP.'
  const visibleSessions = useMemo(() => {
    const query = sessionFilter.trim().toLowerCase()
    const sorted = sortSessions(sessions)
    if (!query) {
      return sorted
    }
    return sorted.filter((session) => session.title.toLowerCase().includes(query))
  }, [sessions, sessionFilter])
  const usageDisplay = describeUsage(detail?.usage ?? null)
  const activeQueueKey = detail?.id ?? (draftNewChat ? DRAFT_SESSION_KEY : null)
  const activeQueue = activeQueueKey ? (queuedBySession[activeQueueKey] ?? []) : []

  const displayParts = useMemo(() => {
    const baseParts = detail?.parts ?? []
    const currentKey = detail?.id ?? (draftNewChat ? DRAFT_SESSION_KEY : null)
    if (!optimisticTurn || !currentKey || optimisticTurn.sessionId !== currentKey) {
      return baseParts
    }
    const alreadyConfirmed = baseParts
      .slice(optimisticTurn.basePartCount)
      .some((part) => part.kind === 'user_message')
    if (alreadyConfirmed) {
      return baseParts
    }
    return [...baseParts, optimisticTurn.userPart]
  }, [detail?.id, detail?.parts, draftNewChat, optimisticTurn])

  const activePlan = useMemo<PlanPart | null>(() => {
    for (let i = displayParts.length - 1; i >= 0; i -= 1) {
      const part = displayParts[i]
      if (part.kind === 'plan' && part.entries.length > 0) {
        return part
      }
    }
    return null
  }, [displayParts])

  const backgroundCommands = useMemo(
    () => buildUnifiedBackgroundCommands(detail?.backgroundCommands ?? [], displayParts),
    [detail?.backgroundCommands, displayParts]
  )

  const contextMeter = useMemo(
    () => computeContextMeter(detail?.usage ?? null),
    [detail?.usage]
  )

  const lastUserMessageText = useMemo<string | null>(() => {
    for (let i = displayParts.length - 1; i >= 0; i -= 1) {
      const part = displayParts[i]
      if (part.kind === 'user_message' && part.text.trim()) {
        return part.text
      }
    }
    return null
  }, [displayParts])

  const availableCommands = detail?.availableCommands ?? []

  const scrollTimelineToBottom = useCallback(() => {
    const element = timelineRef.current
    if (!element || !stickToBottomRef.current) {
      return
    }
    programmaticScrollRef.current = true
    element.scrollTop = element.scrollHeight
    lastScrollTopRef.current = element.scrollTop
    if (programmaticScrollRafRef.current !== null) {
      cancelAnimationFrame(programmaticScrollRafRef.current)
    }
    programmaticScrollRafRef.current = requestAnimationFrame(() => {
      programmaticScrollRef.current = false
      programmaticScrollRafRef.current = null
    })
  }, [])

  const handleTimelineWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY >= 0) {
      return
    }
    const element = timelineRef.current
    if (!element || element.scrollHeight <= element.clientHeight + 4) {
      return
    }
    stickToBottomRef.current = false
    if (!isAwayFromBottomRef.current) {
      isAwayFromBottomRef.current = true
      setIsAwayFromBottom(true)
    }
  }, [])

  const handleTimelineScroll = useCallback(() => {
    const element = timelineRef.current
    if (!element) {
      return
    }
    const currentTop = element.scrollTop
    const distanceFromBottom = element.scrollHeight - currentTop - element.clientHeight
    const atBottom = distanceFromBottom <= 32
    if (atBottom) {
      stickToBottomRef.current = true
      if (isAwayFromBottomRef.current) {
        isAwayFromBottomRef.current = false
        setIsAwayFromBottom(false)
      }
    } else if (!programmaticScrollRef.current && currentTop < lastScrollTopRef.current - 2) {
      // Only disengage auto-follow when the user actually moves scrollTop upward,
      // never because streaming content increased scrollHeight before layout settled.
      stickToBottomRef.current = false
      if (!isAwayFromBottomRef.current) {
        isAwayFromBottomRef.current = true
        setIsAwayFromBottom(true)
      }
    }
    lastScrollTopRef.current = currentTop
  }, [])

  const handleJumpToBottom = useCallback(() => {
    stickToBottomRef.current = true
    if (isAwayFromBottomRef.current) {
      isAwayFromBottomRef.current = false
      setIsAwayFromBottom(false)
    }
    const element = timelineRef.current
    if (element) {
      programmaticScrollRef.current = true
      element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
      lastScrollTopRef.current = element.scrollTop
      if (programmaticScrollRafRef.current !== null) {
        cancelAnimationFrame(programmaticScrollRafRef.current)
      }
      programmaticScrollRafRef.current = requestAnimationFrame(() => {
        programmaticScrollRef.current = false
        programmaticScrollRafRef.current = null
      })
    }
  }, [])

  const hasTimelineParts = displayParts.length > 0
  useEffect(() => {
    const scroller = timelineRef.current
    if (!scroller || typeof ResizeObserver === 'undefined') {
      return
    }
    const content = timelineContentRef.current
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        scrollTimelineToBottom()
      }
    })
    observer.observe(scroller)
    if (content) {
      observer.observe(content)
    }
    return () => {
      observer.disconnect()
    }
  }, [detail?.id, draftNewChat, hasTimelineParts, scrollTimelineToBottom])

  useEffect(() => {
    scrollTimelineToBottom()
  }, [detail?.id, detail?.parts, optimisticTurn, scrollTimelineToBottom])

  async function handleNewChat(): Promise<void> {
    if (
      !activeProject ||
      !activeProject.exists ||
      !(newChatAgentReady || agentReady)
    ) {
      return
    }
    onActivateChatRef.current?.()
    if (draftNewChatRef.current) {
      setFocusComposerNonce((n) => n + 1)
      return
    }
    // Zero-DB client-side draft mode: switching away discards it cleanly.
    sendEpochRef.current += 1
    selectedRef.current = null
    draftNewChatRef.current = true
    detailRef.current = null
    detailLoadingRef.current = false
    pendingEventsRef.current = []
    skipNextLoadSessionIdRef.current = null
    clearBufferedDeltas()
    optimisticTurnRef.current = null
    liveStreamPartIdsRef.current = new Set()
    pendingPermissionIdRef.current = null
    changeActionRef.current = null
    sessionActionRef.current = null
    restartingRef.current = false
    headerActionRef.current = null
    configBusyRef.current = null
    cancelRequestedRef.current = null
    sendingRef.current = false
    stickToBottomRef.current = true
    isAwayFromBottomRef.current = false
    lastScrollTopRef.current = 0
    setDraftNewChat(true)
    setSelectedSessionId(null)
    setDetail(null)
    setDetailLoading(false)
    setOptimisticTurn(null)
    setLiveStreamPartIds(new Set())
    setIsAwayFromBottom(false)
    setSending(false)
    setChangeErrors({})
    setChangeAction(null)
    setPendingPermissionId(null)
    setSessionAction(null)
    setRestarting(false)
    setComposerError(null)
    setDraftOverride(null)
    setRenamingSessionId(null)
    setRenameValue('')
    setHeaderAction(null)
    setConfigBusyId(null)
    setComposerInstanceKey((key) => key + 1)
    setFocusComposerNonce((n) => n + 1)
  }
  handleNewChatRef.current = handleNewChat

  const handleCloseActiveChat = useCallback((): void => {
    sendEpochRef.current += 1
    clearChatDraft(DRAFT_SESSION_KEY)
    const activePid = projectIdRef.current
    if (activePid) {
      selectedSessionByProject.delete(activePid)
    }
    selectedRef.current = null
    draftNewChatRef.current = false
    detailRef.current = null
    detailLoadingRef.current = false
    pendingEventsRef.current = []
    skipNextLoadSessionIdRef.current = null
    clearBufferedDeltas()
    optimisticTurnRef.current = null
    liveStreamPartIdsRef.current = new Set()
    pendingPermissionIdRef.current = null
    changeActionRef.current = null
    sessionActionRef.current = null
    restartingRef.current = false
    headerActionRef.current = null
    configBusyRef.current = null
    cancelRequestedRef.current = null
    sendingRef.current = false
    isAwayFromBottomRef.current = false
    stickToBottomRef.current = true
    lastScrollTopRef.current = 0
    setSelectedSessionId(null)
    setDetail(null)
    setDetailLoading(false)
    setDraftNewChat(false)
    setOptimisticTurn(null)
    setLiveStreamPartIds(new Set())
    setIsAwayFromBottom(false)
    setSending(false)
    setDraftOverride(null)
    setComposerError(null)
    setChangeErrors({})
    setChangeAction(null)
    setPendingPermissionId(null)
    setSessionAction(null)
    setRestarting(false)
    setRenamingSessionId(null)
    setRenameValue('')
    setHeaderAction(null)
    setConfigBusyId(null)
    setComposerInstanceKey((key) => key + 1)
  }, [clearBufferedDeltas])

  const handleSelectSession = useCallback((sessionId: string) => {
    // Always surface the Chat center tab, even when clicking the already-selected session.
    onActivateChatRef.current?.()
    const wasDraft = draftNewChatRef.current
    if (wasDraft) {
      draftNewChatRef.current = false
      setDraftNewChat(false)
      clearChatDraft(DRAFT_SESSION_KEY)
    }
    if (sessionId === selectedRef.current && !wasDraft) {
      return
    }
    const projectIdAtStart = projectIdRef.current
    sendEpochRef.current += 1
    selectedRef.current = sessionId
    if (projectIdAtStart) {
      selectedSessionByProject.set(projectIdAtStart, sessionId)
    }
    skipNextLoadSessionIdRef.current = null
    pendingEventsRef.current = []
    detailLoadingRef.current = true
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    bufferedDeltasRef.current = new Map()
    optimisticTurnRef.current = null
    liveStreamPartIdsRef.current = new Set()
    isAwayFromBottomRef.current = false
    stickToBottomRef.current = true
    lastScrollTopRef.current = 0
    detailRef.current = null
    pendingPermissionIdRef.current = null
    changeActionRef.current = null
    sessionActionRef.current = null
    restartingRef.current = false
    headerActionRef.current = null
    configBusyRef.current = null
    cancelRequestedRef.current = null
    sendingRef.current = false
    setSelectedSessionId(sessionId)
    setDetail(null)
    setDetailLoading(true)
    setOptimisticTurn(null)
    setLiveStreamPartIds(new Set())
    setIsAwayFromBottom(false)
    setSending(false)
    setComposerError(null)
    setChangeErrors({})
    setChangeAction(null)
    setPendingPermissionId(null)
    setSessionAction(null)
    setRestarting(false)
    setDraftOverride(null)
    setRenamingSessionId(null)
    setRenameValue('')
    setHeaderAction(null)
    setConfigBusyId(null)
    setComposerInstanceKey((key) => key + 1)
  }, [])

  const selectedRoleIdRef = useRef<string | null>(null)
  selectedRoleIdRef.current = selectedRoleId
  const rolePresetsRef = useRef<RolePresetSummary[]>([])
  rolePresetsRef.current = rolePresets

  useEffect(() => {
    if (!window.roblue.playbook?.list) return
    let cancelled = false
    void window.roblue.playbook
      .list()
      .then((res) => {
        if (!cancelled && res.ok) {
          setPlaybookChapters(res.value.chapters)
          setRolePresets(res.value.roles)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setPlaybookConfig(null)
    setActiveToolModal((current) => (current === 'playbook' ? null : current))
    setProjectMapPreview(null)
    setPlaybookError(null)
    setSelectedRoleId(null)
    if (!projectId || !window.roblue.playbook?.getProjectConfig) {
      return
    }
    let cancelled = false
    void window.roblue.playbook
      .getProjectConfig(projectId)
      .then((res) => {
        if (!cancelled && res.ok) {
          setPlaybookConfig(res.value)
          setSelectedRoleId(res.value.defaultRoleId)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [projectId])

  const sendText = useCallback(
    async (text: string, images?: ChatImageAttachment[]): Promise<boolean> => {
      const existingSessionId = selectedRef.current
      const isDraft = draftNewChatRef.current && !existingSessionId
      const projectIdAtStart = projectIdRef.current
      const content = text.trim()
      const attachedImages = images && images.length > 0 ? images : []
      if (
        (!existingSessionId && !isDraft) ||
        (!content && attachedImages.length === 0) ||
        sendingRef.current ||
        !projectIdAtStart
      ) {
        return false
      }
      const epoch = sendEpochRef.current
      const now = new Date().toISOString()
      const clientId = `optimistic-${Date.now()}`
      const roleId = selectedRoleIdRef.current
      const roleLabel = roleId
        ? (rolePresetsRef.current.find((role) => role.id === roleId)?.label ?? undefined)
        : undefined
      const basePartCount =
        detailRef.current?.id === existingSessionId ? detailRef.current.parts.length : 0
      const initialKey = existingSessionId ?? DRAFT_SESSION_KEY
      const userPart: UserMessagePart = {
        id: clientId,
        sessionId: initialKey,
        seq: basePartCount + 1,
        kind: 'user_message',
        text: content,
        ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
        ...(roleId ? { roleId } : {}),
        ...(roleLabel ? { roleLabel } : {}),
        createdAt: now,
        updatedAt: now
      }
    const optimistic: OptimisticTurn = {
      clientId,
      sessionId: initialKey,
      userPart,
      basePartCount,
      phase: isDraft
        ? 'creating'
        : detailRef.current?.state === 'detached'
          ? 'connecting'
          : 'sending',
      startedAt: Date.now()
    }
    optimisticTurnRef.current = optimistic
    setOptimisticTurn(optimistic)
    stickToBottomRef.current = true
    if (isAwayFromBottomRef.current) {
      isAwayFromBottomRef.current = false
      setIsAwayFromBottom(false)
    }
    sendingRef.current = true
    setSending(true)
    setComposerError(null)

    let targetSessionId = existingSessionId
    try {
      const cfg = newChatConfigRef.current
      if (isDraft) {
        creatingRef.current = true
        setCreating(true)
        const createResult = await window.roblue.chat.createSession(projectIdAtStart, {
          agentId: cfg.agentId,
          modelId: cfg.modelId,
          effort: cfg.effort
        })
        creatingRef.current = false
        setCreating(false)
        if (projectIdRef.current !== projectIdAtStart || sendEpochRef.current !== epoch) {
          return false
        }
        if (!createResult.ok) {
          if (optimisticTurnRef.current?.clientId === clientId) {
            optimisticTurnRef.current = null
            setOptimisticTurn(null)
          }
          setComposerError(createResult.error)
          return false
        }
        let created = createResult.value
        const pendingPermissionMode = draftPermissionModeRef.current
        if (pendingPermissionMode !== 'ask') {
          try {
            const pmResult = await window.roblue.chat.setPermissionMode(
              created.id,
              pendingPermissionMode
            )
            if (pmResult.ok) {
              created = { ...created, ...pmResult.value }
            }
          } catch {
            // Keep default permission mode if setting it fails.
          }
          if (projectIdRef.current !== projectIdAtStart || sendEpochRef.current !== epoch) {
            return false
          }
        }
        const draftQueue = queuedRef.current[DRAFT_SESSION_KEY]
        if (draftQueue && draftQueue.length > 0) {
          const nextQueues = { ...queuedRef.current }
          delete nextQueues[DRAFT_SESSION_KEY]
          nextQueues[created.id] = [...draftQueue, ...(nextQueues[created.id] ?? [])]
          queuedRef.current = nextQueues
          setQueuedBySession(nextQueues)
        }
        const promotedOptimistic: OptimisticTurn = {
          ...optimistic,
          sessionId: created.id,
          userPart: { ...optimistic.userPart, sessionId: created.id },
          phase: 'connecting'
        }
        optimisticTurnRef.current = promotedOptimistic
        skipNextLoadSessionIdRef.current = created.id
        selectedRef.current = created.id
        selectedSessionByProject.set(projectIdAtStart, created.id)
        detailRef.current = created
        detailLoadingRef.current = false
        draftNewChatRef.current = false
        targetSessionId = created.id
        setOptimisticTurn(promotedOptimistic)
        setSessions((previous) => upsertSession(previous, toSummary(created)))
        setDraftNewChat(false)
        setSelectedSessionId(created.id)
        setDetail(created)
        setDetailLoading(false)
        clearChatDraft(DRAFT_SESSION_KEY)
      }

      if (!targetSessionId) {
        return false
      }

      const isEmptySession =
        isDraft ||
        (detailRef.current?.id === targetSessionId && detailRef.current.parts.length === 0)
      const sendOptions: {
        roleId?: string | null
        agentId?: AgentId | null
        modelId?: string | null
        effort?: string | null
        images?: ChatImageAttachment[]
      } = {}
      if (roleId) {
        sendOptions.roleId = roleId
      }
      if (isEmptySession) {
        sendOptions.agentId = cfg.agentId
        sendOptions.modelId = cfg.modelId
        sendOptions.effort = cfg.effort
      }
      if (attachedImages.length > 0) {
        sendOptions.images = attachedImages
      }
      const result =
        Object.keys(sendOptions).length > 0
          ? await window.roblue.chat.sendMessage(targetSessionId, content, sendOptions)
          : await window.roblue.chat.sendMessage(targetSessionId, content)
      if (
        selectedRef.current !== targetSessionId ||
        projectIdRef.current !== projectIdAtStart ||
        sendEpochRef.current !== epoch
      ) {
        return false
      }
      if (!result.ok) {
        if (optimisticTurnRef.current?.clientId === clientId) {
          optimisticTurnRef.current = null
          setOptimisticTurn(null)
        }
        setComposerError(result.error)
        return false
      }
      return true
    } catch (caught) {
      if (
        (selectedRef.current === targetSessionId ||
          (isDraft && draftNewChatRef.current)) &&
        projectIdRef.current === projectIdAtStart &&
        sendEpochRef.current === epoch
      ) {
        if (optimisticTurnRef.current?.clientId === clientId) {
          optimisticTurnRef.current = null
          setOptimisticTurn(null)
        }
        setComposerError(errorMessage(caught))
      }
      return false
    } finally {
      creatingRef.current = false
      if (projectIdRef.current === projectIdAtStart) {
        setCreating(false)
      }
      if (
        optimisticTurnRef.current?.clientId === clientId &&
        targetSessionId &&
        detailRef.current?.id === targetSessionId &&
        detailRef.current.parts
          .slice(basePartCount)
          .some((part) => part.kind === 'user_message')
      ) {
        optimisticTurnRef.current = null
        setOptimisticTurn(null)
      }
      if (sendEpochRef.current === epoch) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }, [])

  const handleQueueMessage = useCallback((text: string): void => {
    const sessionId = selectedRef.current ?? (draftNewChatRef.current ? DRAFT_SESSION_KEY : null)
    const content = text.trim()
    if (!sessionId || !content) {
      return
    }
    const next = [...(queuedRef.current[sessionId] ?? []), content]
    queuedRef.current = { ...queuedRef.current, [sessionId]: next }
    setQueuedBySession(queuedRef.current)
  }, [])

  const handleRemoveQueued = useCallback((index: number): void => {
    const sessionId = selectedRef.current ?? (draftNewChatRef.current ? DRAFT_SESSION_KEY : null)
    if (!sessionId) {
      return
    }
    const current = queuedRef.current[sessionId] ?? []
    if (index < 0 || index >= current.length) {
      return
    }
    const next = current.filter((_, itemIndex) => itemIndex !== index)
    queuedRef.current = { ...queuedRef.current, [sessionId]: next }
    setQueuedBySession(queuedRef.current)
  }, [])

  const handleEditQueued = useCallback((index: number): void => {
    const sessionId = selectedRef.current ?? (draftNewChatRef.current ? DRAFT_SESSION_KEY : null)
    if (!sessionId) {
      return
    }
    const current = queuedRef.current[sessionId] ?? []
    const target = current[index]
    if (target === undefined) {
      return
    }
    const next = current.filter((_, itemIndex) => itemIndex !== index)
    queuedRef.current = { ...queuedRef.current, [sessionId]: next }
    setQueuedBySession(queuedRef.current)
    draftNonceRef.current += 1
    setDraftOverride({ text: target, nonce: draftNonceRef.current })
  }, [])

  const handleClearQueue = useCallback((): void => {
    const sessionId = selectedRef.current ?? (draftNewChatRef.current ? DRAFT_SESSION_KEY : null)
    if (!sessionId || !(queuedRef.current[sessionId]?.length)) {
      return
    }
    queuedRef.current = { ...queuedRef.current, [sessionId]: [] }
    setQueuedBySession(queuedRef.current)
  }, [])

  const handleKillBackgroundCommand = useCallback(async (commandId: string): Promise<void> => {
    const sessionId = selectedRef.current
    if (!sessionId) {
      return
    }
    try {
      const result = await window.roblue.chat.killBackgroundCommand(sessionId, commandId)
      if (!result.ok) {
        pushToast({ message: result.error, tone: 'danger' })
      }
    } catch (caught) {
      pushToast({ message: errorMessage(caught), tone: 'danger' })
    }
  }, [])

  const handleDismissBackgroundCommand = useCallback(async (commandId: string): Promise<void> => {
    const sessionId = selectedRef.current
    if (!sessionId) {
      return
    }
    try {
      const result = await window.roblue.chat.dismissBackgroundCommand(sessionId, commandId)
      if (!result.ok) {
        pushToast({ message: result.error, tone: 'warning' })
      }
    } catch (caught) {
      pushToast({ message: errorMessage(caught), tone: 'warning' })
    }
  }, [])

  // Drain queued follow-ups only when a turn finishes cleanly. Cancelled or
  // failed turns keep the queue visible so the user stays in control.
  useEffect(() => {
    const sessionId = detail?.id ?? null
    const state = detail?.state ?? null
    const previous = turnStateRef.current
    if (sessionId && state) {
      turnStateRef.current = { sessionId, state, error: detail?.error ?? null }
    } else {
      turnStateRef.current = null
    }
    if (!sessionId || !state) {
      return
    }
    if (state === 'running' && previous?.state !== 'cancelling') {
      cancelRequestedRef.current = null
    }
    if (state === 'error') {
      cancelRequestedRef.current = null
    }
    if (!previous || previous.sessionId !== sessionId) {
      return
    }
    const finishedTurn = previous.state === 'running' || previous.state === 'cancelling'
    if (!finishedTurn || state !== 'ready') {
      return
    }
    const cancelled = cancelRequestedRef.current === sessionId || previous.state === 'cancelling'
    cancelRequestedRef.current = null
    if (cancelled || Boolean(detail?.error)) {
      return
    }
    const current = queuedRef.current[sessionId] ?? []
    if (current.length === 0) {
      return
    }
    const [next, ...rest] = current
    if (!next || !next.trim()) {
      return
    }
    queuedRef.current = { ...queuedRef.current, [sessionId]: rest }
    setQueuedBySession(queuedRef.current)
    void sendText(next).then((accepted) => {
      if (accepted) {
        return
      }
      queuedRef.current = {
        ...queuedRef.current,
        [sessionId]: [next, ...(queuedRef.current[sessionId] ?? [])]
      }
      setQueuedBySession(queuedRef.current)
    })
  }, [detail, sendText])

  const handleCancel = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (!current || stoppingRef.current) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    cancelRequestedRef.current = sessionId
    stoppingRef.current = true
    setStopping(true)
    setComposerError(null)
    try {
      const result = await window.roblue.chat.cancelTurn(sessionId)
      if (
        !result.ok &&
        selectedRef.current === sessionId &&
        projectIdRef.current === projectIdAtStart
      ) {
        setComposerError(result.error)
      }
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      stoppingRef.current = false
      setStopping(false)
    }
  }, [])

  const handleRespondPermission = useCallback(
    async (permissionId: string, optionId: string | null): Promise<void> => {
      if (pendingPermissionIdRef.current !== null) {
        return
      }
      const sessionId = selectedRef.current
      const projectIdAtStart = projectIdRef.current
      pendingPermissionIdRef.current = permissionId
      setPendingPermissionId(permissionId)
      setComposerError(null)
      try {
        const result = await window.roblue.chat.respondPermission(permissionId, optionId)
        if (
          !result.ok &&
          selectedRef.current === sessionId &&
          projectIdRef.current === projectIdAtStart
        ) {
          setComposerError(result.error)
        }
      } catch (caught) {
        if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
          setComposerError(errorMessage(caught))
        }
      } finally {
        if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
          pendingPermissionIdRef.current = null
          setPendingPermissionId(null)
        }
      }
    },
    []
  )

  const handleChangeAction = useCallback(
    async (part: ChangesPart, action: 'accept' | 'revert', path: string | null): Promise<void> => {
      const current = detailRef.current
      if (!current || changeActionRef.current) {
        return
      }
      const sessionId = current.id
      const projectIdAtStart = projectIdRef.current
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
            ? `Revert ${targets.length} change${targets.length === 1 ? '' : 's'}?\n\n${
                hasAdded ? 'New files created in this turn will be deleted. ' : ''
              }Modified or deleted files will be restored to their state before this turn.`
            : targets[0].status === 'added'
              ? `Revert added file "${targets[0].path}"?\n\nThe file will be deleted from the project.`
              : `Revert changes to "${targets[0].path}"?\n\nThe file will be restored to its state before this turn.`
        const confirmed = await confirm({
          title: path === null ? 'Revert turn changes?' : 'Revert file change?',
          message,
          confirmLabel: 'Revert',
          cancelLabel: 'Keep changes',
          tone: 'danger'
        })
        if (!confirmed) {
          return
        }
        if (
          selectedRef.current !== sessionId ||
          projectIdRef.current !== projectIdAtStart ||
          detailRef.current?.id !== sessionId
        ) {
          return
        }
      }

      if (changeActionRef.current) {
        return
      }
      const actionKey = `${part.turnId}:${action}:${path ?? '*'}`
      changeActionRef.current = actionKey
      setChangeAction(actionKey)
      setChangeErrors((previous) => {
        if (!(part.id in previous)) return previous
        const next = { ...previous }
        delete next[part.id]
        return next
      })

      try {
        const result = await window.roblue.chat.decideChanges(
          sessionId,
          part.turnId,
          action,
          path === null ? null : [path]
        )
        if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
          return
        }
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
        if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
          setChangeErrors((previous) => ({ ...previous, [part.id]: errorMessage(caught) }))
        }
      } finally {
        if (changeActionRef.current === actionKey) {
          changeActionRef.current = null
          setChangeAction(null)
        }
      }
    },
    [confirm]
  )

  const handleRestartSession = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (!current || restartingRef.current) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    restartingRef.current = true
    setRestarting(true)
    setComposerError(null)
    try {
      const result = await window.roblue.chat.restartSession(sessionId)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const updated = result.value
      detailRef.current = updated
      setDetail(updated)
      setSessions((previous) => upsertSession(previous, toSummary(updated)))
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        restartingRef.current = false
        setRestarting(false)
      }
    }
  }, [])

  const handleCloseSession = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (!current || sessionActionRef.current) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    const confirmed = await confirm({
      title: 'Close this chat?',
      message:
        'Close this chat?\n\nAny task in progress will be stopped. The transcript stays available in local history.',
      confirmLabel: 'Close chat',
      tone: 'primary'
    })
    if (!confirmed) {
      return
    }
    if (
      selectedRef.current !== sessionId ||
      projectIdRef.current !== projectIdAtStart ||
      detailRef.current?.id !== sessionId ||
      sessionActionRef.current
    ) {
      return
    }

    sessionActionRef.current = 'close'
    setSessionAction('close')
    setComposerError(null)
    try {
      const result = await window.roblue.chat.closeSession(sessionId)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
      }
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      if (sessionActionRef.current === 'close' && selectedRef.current === sessionId) {
        sessionActionRef.current = null
        setSessionAction(null)
      }
    }
  }, [confirm])

  const handleDeleteSession = useCallback(async (targetSessionId?: string): Promise<void> => {
    const sessionId = targetSessionId ?? detailRef.current?.id ?? null
    if (!sessionId || sessionActionRef.current) {
      return
    }
    const projectIdAtStart = projectIdRef.current
    const confirmed = await confirm({
      title: 'Delete this chat?',
      message: 'Delete this chat and its local transcript?\n\nProject files are not affected.',
      confirmLabel: 'Delete chat',
      tone: 'danger'
    })
    if (!confirmed) {
      return
    }
    if (projectIdRef.current !== projectIdAtStart || sessionActionRef.current) {
      return
    }

    sessionActionRef.current = 'delete'
    setSessionAction('delete')
    setComposerError(null)
    try {
      const result = await window.roblue.chat.deleteSession(sessionId)
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      setSessions((previous) => previous.filter((session) => session.id !== sessionId))
      if (queuedRef.current[sessionId]) {
        const nextQueues = { ...queuedRef.current }
        delete nextQueues[sessionId]
        queuedRef.current = nextQueues
        setQueuedBySession(nextQueues)
      }
      if (selectedSessionByProject.get(projectIdAtStart) === sessionId) {
        selectedSessionByProject.delete(projectIdAtStart)
      }
      if (renamingSessionIdRef.current === sessionId) {
        setRenamingSessionId(null)
        setRenameValue('')
      }
      sessionActionRef.current = null
      setSessionAction(null)
      if (selectedRef.current === sessionId) {
        selectedRef.current = null
        detailRef.current = null
        detailLoadingRef.current = false
        pendingEventsRef.current = []
        clearBufferedDeltas()
        pendingPermissionIdRef.current = null
        changeActionRef.current = null
        restartingRef.current = false
        headerActionRef.current = null
        configBusyRef.current = null
        cancelRequestedRef.current = null
        setSelectedSessionId(null)
        setDetail(null)
        setDetailLoading(false)
        setDraftOverride(null)
        setPendingPermissionId(null)
        setChangeAction(null)
        setRestarting(false)
        setHeaderAction(null)
        setConfigBusyId(null)
      }
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      if (sessionActionRef.current === 'delete') {
        sessionActionRef.current = null
        setSessionAction(null)
      }
    }
  }, [clearBufferedDeltas, confirm])

  const handleRewindAndResend = useCallback(
    async (input: {
      partId: string
      newText: string
      images?: ChatImageAttachment[]
      rollbackChanges: boolean
    }): Promise<boolean> => {
      const sessionId = selectedRef.current
      const projectIdAtStart = projectIdRef.current
      if (!sessionId || !projectIdAtStart || rewinding || sendingRef.current) {
        return false
      }
      const trimmed = input.newText.trim()
      const attachedImages = input.images && input.images.length > 0 ? input.images : undefined
      if (!trimmed && !attachedImages) {
        return false
      }
      setRewinding(true)
      setComposerError(null)
      try {
        const result = await window.roblue.chat.rewindSession({
          sessionId,
          partId: input.partId,
          rollbackChanges: input.rollbackChanges
        })
        if (projectIdRef.current !== projectIdAtStart || selectedRef.current !== sessionId) {
          return false
        }
        if (!result.ok) {
          pushToast({ message: result.error, tone: 'danger' })
          return false
        }
        clearBufferedDeltas()
        optimisticTurnRef.current = null
        liveStreamPartIdsRef.current = new Set()
        detailRef.current = result.value.detail
        setOptimisticTurn(null)
        setLiveStreamPartIds(new Set())
        setDetail(result.value.detail)
        setSessions((previous) => upsertSession(previous, toSummary(result.value.detail)))
        if (result.value.rolledBackPaths.length > 0) {
          onTurnFinishedRef.current?.()
          pushToast({
            message: `Rolled back ${result.value.rolledBackPaths.length} file${
              result.value.rolledBackPaths.length === 1 ? '' : 's'
            }.`,
            tone: 'info'
          })
        }
        return await sendText(trimmed, attachedImages)
      } catch (caught) {
        pushToast({ message: errorMessage(caught), tone: 'danger' })
        return false
      } finally {
        setRewinding(false)
      }
    },
    [clearBufferedDeltas, rewinding, sendText]
  )

  const handleEditMessage = useCallback((text: string) => {
    draftNonceRef.current += 1
    setDraftOverride({ text, nonce: draftNonceRef.current })
  }, [])

  const handleRetryMessage = useCallback(
    (text: string) => {
      const current = detailRef.current
      if (!current) {
        return
      }
      if (current.state !== 'ready' && current.state !== 'error') {
        return
      }
      void sendText(text)
    },
    [sendText]
  )

  const handleDismissError = useCallback(() => setComposerError(null), [])

  function showSessionNotice(message: string): void {
    pushToast({ message, tone: 'success' })
  }

  function beginHeaderAction(action: 'rename' | 'pin' | 'export'): boolean {
    if (headerActionRef.current) {
      return false
    }
    headerActionRef.current = action
    setHeaderAction(action)
    return true
  }

  function endHeaderAction(action: 'rename' | 'pin' | 'export'): void {
    if (headerActionRef.current === action) {
      headerActionRef.current = null
      setHeaderAction(null)
    }
  }

  async function handleConfigChange(option: ChatConfigOptionView, value: string): Promise<void> {
    const current = detailRef.current
    if (!current || configBusyRef.current || value === option.currentValue) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    configBusyRef.current = option.id
    setConfigBusyId(option.id)
    setComposerError(null)
    try {
      const result = await window.roblue.chat.setConfigOption(sessionId, option.id, value)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const updated = result.value
      detailRef.current = updated
      setDetail(updated)
      setSessions((previous) => upsertSession(previous, toSummary(updated)))
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      configBusyRef.current = null
      setConfigBusyId(null)
    }
  }

  async function handleSwitchSessionAgent(
    agentId: AgentId,
    modelId: string | null,
    effort: string | null
  ): Promise<void> {
    const current = detailRef.current
    if (!current || configBusyRef.current) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    configBusyRef.current = 'switch-agent'
    setConfigBusyId('switch-agent')
    setComposerError(null)
    try {
      const result = await window.roblue.chat.switchAgent(sessionId, {
        agentId,
        modelId,
        effort
      })
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const updated = result.value
      detailRef.current = updated
      setDetail(updated)
      setSessions((previous) => upsertSession(previous, toSummary(updated)))
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      configBusyRef.current = null
      setConfigBusyId(null)
    }
  }

  async function handlePermissionModeChange(mode: ChatPermissionMode): Promise<void> {
    if (draftNewChatRef.current && !detailRef.current) {
      draftPermissionModeRef.current = mode
      setDraftPermissionMode(mode)
      return
    }
    const current = detailRef.current
    if (!current || permissionModeBusy || current.permissionMode === mode) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    setPermissionModeBusy(true)
    setComposerError(null)
    try {
      const result = await window.roblue.chat.setPermissionMode(sessionId, mode)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const summary = result.value
      setSessions((previous) => upsertSession(previous, summary))
      setDetail((previous) =>
        previous && previous.id === summary.id ? { ...previous, ...summary } : previous
      )
      const label = mode === 'ask' ? 'Ask for approval' : 'Full access'
      showSessionNotice(`Permission mode set to ${label}.`)
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      setPermissionModeBusy(false)
    }
  }

  function findTargetSession(targetSessionId?: string): ChatSessionSummary | null {
    const id = targetSessionId ?? detailRef.current?.id ?? null
    if (!id) return null
    const fromList = sessionsRef.current.find((session) => session.id === id)
    if (fromList) return fromList
    return detailRef.current?.id === id ? toSummary(detailRef.current) : null
  }

  function handleStartRename(targetSessionId?: string): void {
    const target = findTargetSession(targetSessionId)
    if (!target || headerActionRef.current) {
      return
    }
    setRenameValue(target.title)
    setRenamingSessionId(target.id)
  }

  function handleCancelRename(): void {
    setRenamingSessionId(null)
    setRenameValue('')
  }

  async function handleSubmitRename(): Promise<void> {
    const target = findTargetSession(renamingSessionIdRef.current ?? undefined)
    if (!target || !beginHeaderAction('rename')) {
      return
    }
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === target.title) {
      setRenamingSessionId(null)
      endHeaderAction('rename')
      return
    }
    const sessionId = target.id
    const projectIdAtStart = projectIdRef.current
    setComposerError(null)
    try {
      const result = await window.roblue.chat.renameSession(sessionId, trimmed)
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const summary = result.value
      setSessions((previous) => upsertSession(previous, summary))
      setDetail((previous) =>
        previous && previous.id === summary.id ? { ...previous, ...summary } : previous
      )
      setRenamingSessionId(null)
      showSessionNotice(`Renamed to "${summary.title}".`)
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      endHeaderAction('rename')
    }
  }

  async function handleTogglePin(targetSessionId?: string): Promise<void> {
    const target = findTargetSession(targetSessionId)
    if (!target || !beginHeaderAction('pin')) {
      return
    }
    const sessionId = target.id
    const projectIdAtStart = projectIdRef.current
    const nextPinned = !target.pinned
    setComposerError(null)
    try {
      const result = await window.roblue.chat.setSessionPinned(sessionId, nextPinned)
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const summary = result.value
      setSessions((previous) => upsertSession(previous, summary))
      setDetail((previous) =>
        previous && previous.id === summary.id ? { ...previous, ...summary } : previous
      )
      showSessionNotice(summary.pinned ? 'Chat pinned to top.' : 'Chat unpinned.')
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      endHeaderAction('pin')
    }
  }

  async function handleExportSession(targetSessionId?: string): Promise<void> {
    const target = findTargetSession(targetSessionId)
    if (!target || !beginHeaderAction('export')) {
      return
    }
    const sessionId = target.id
    const projectIdAtStart = projectIdRef.current
    setComposerError(null)
    try {
      const result = await window.roblue.chat.exportSession(sessionId)
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      if (result.value.saved && result.value.path) {
        showSessionNotice(`Exported to ${result.value.path}`)
      } else {
        showSessionNotice('Export cancelled.')
      }
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      endHeaderAction('export')
    }
  }

  async function loadPermissionAudit(projectIdToLoad: string): Promise<void> {
    if (!projectIdToLoad) {
      return
    }
    const requestId = auditRequestRef.current + 1
    auditRequestRef.current = requestId
    setAuditLoading(true)
    setAuditError(null)
    try {
      const result = await window.roblue.chat.listPermissionAudit(projectIdToLoad, 100)
      if (auditRequestRef.current !== requestId || projectIdRef.current !== projectIdToLoad) {
        return
      }
      if (result.ok) {
        setAuditEntries(result.value)
      } else {
        setAuditError(result.error)
      }
    } catch (caught) {
      if (auditRequestRef.current === requestId && projectIdRef.current === projectIdToLoad) {
        setAuditError(errorMessage(caught))
      }
    } finally {
      if (auditRequestRef.current === requestId && projectIdRef.current === projectIdToLoad) {
        setAuditLoading(false)
      }
    }
  }

  const openToolModal = useCallback(
    (tab: ChatToolModalTab): void => {
      setProjectMapPreview(null)
      setActiveToolModal(tab)
      if (tab === 'audit') {
        void loadPermissionAudit(projectIdRef.current)
      }
    },
    []
  )

  const closeToolModal = useCallback((): void => {
    setActiveToolModal(null)
    setProjectMapPreview(null)
  }, [])

  const setGuidanceOpen = useCallback((value: boolean | ((prev: boolean) => boolean)): void => {
    setActiveToolModal((current) => {
      const next = typeof value === 'function' ? value(current === 'guidance') : value
      return next ? 'guidance' : current === 'guidance' ? null : current
    })
  }, [])

  const setPlaybookOpen = useCallback((value: boolean | ((prev: boolean) => boolean)): void => {
    setActiveToolModal((current) => {
      const next = typeof value === 'function' ? value(current === 'playbook') : value
      return next ? 'playbook' : current === 'playbook' ? null : current
    })
  }, [])

  const setAuditOpen = useCallback((value: boolean | ((prev: boolean) => boolean)): void => {
    setActiveToolModal((current) => {
      const next = typeof value === 'function' ? value(current === 'audit') : value
      return next ? 'audit' : current === 'audit' ? null : current
    })
  }, [])

  function handleToggleAudit(): void {
    if (activeToolModal === 'audit') {
      closeToolModal()
      return
    }
    openToolModal('audit')
  }

  const handleInsertPrompt = useCallback((text: string) => {
    if (!selectedRef.current && !draftNewChatRef.current) {
      void handleNewChatRef.current()
    }
    const sessionId = selectedRef.current ?? DRAFT_SESSION_KEY
    const existing = getChatDraft(sessionId)
    const trimmed = existing.trimEnd()
    const next = trimmed.length > 0 ? `${trimmed}\n\n${text}` : text
    draftNonceRef.current += 1
    setDraftOverride({ text: next, nonce: draftNonceRef.current })
  }, [])

  const handleStartDraftWithPrompt = useCallback((prompt: string) => {
    void handleNewChatRef.current()
    draftNonceRef.current += 1
    setDraftOverride({ text: prompt, nonce: draftNonceRef.current })
  }, [])

  function handleInsertGuidance(): void {
    if (!guidance) {
      return
    }
    if (!selectedRef.current && !draftNewChatRef.current) {
      void handleNewChatRef.current()
    }
    const sessionId = selectedRef.current ?? DRAFT_SESSION_KEY
    const existing = getChatDraft(sessionId)
    const next = existing.trim().length > 0 ? `${guidance.trimEnd()}\n\n${existing}` : guidance
    draftNonceRef.current += 1
    setDraftOverride({ text: next, nonce: draftNonceRef.current })
  }

  const handleSelectRole = useCallback(
    async (roleId: string | null): Promise<void> => {
      setSelectedRoleId(roleId)
      if (!projectId || !window.roblue.playbook?.setProjectConfig) {
        return
      }
      try {
        const res = await window.roblue.playbook.setProjectConfig(projectId, {
          defaultRoleId: roleId
        })
        if (res.ok && projectIdRef.current === projectId) {
          setPlaybookConfig(res.value)
        }
      } catch {
        // Keep transient selection even if persistence fails.
      }
    },
    [projectId]
  )

  const handleTogglePlaybookChapter = useCallback(
    async (chapterId: string): Promise<void> => {
      if (!projectId || !window.roblue.playbook?.setProjectConfig) return
      setPlaybookError(null)
      const current = playbookConfig?.enabledChapterIds ?? []
      const next = current.includes(chapterId)
        ? current.filter((id) => id !== chapterId)
        : [...current, chapterId]
      try {
        const res = await window.roblue.playbook.setProjectConfig(projectId, {
          enabledChapterIds: next
        })
        if (res.ok) {
          setPlaybookConfig(res.value)
        } else {
          setPlaybookError(res.error)
        }
      } catch (caught) {
        setPlaybookError(errorMessage(caught))
      }
    },
    [playbookConfig?.enabledChapterIds, projectId]
  )

  const handleToggleAutoMatch = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!projectId || !window.roblue.playbook?.setProjectConfig) return
      setPlaybookError(null)
      try {
        const res = await window.roblue.playbook.setProjectConfig(projectId, {
          autoMatch: enabled
        })
        if (res.ok) {
          setPlaybookConfig(res.value)
        } else {
          setPlaybookError(res.error)
        }
      } catch (caught) {
        setPlaybookError(errorMessage(caught))
      }
    },
    [projectId]
  )

  const handleMapExistingGame = useCallback(async (): Promise<void> => {
    if (!projectId || mappingProject || !window.roblue.playbook?.mapProject) return
    setPlaybookError(null)
    setMappingProject(true)
    try {
      const res = await window.roblue.playbook.mapProject(projectId)
      if (!res.ok) {
        setPlaybookError(res.error)
        return
      }
      if (projectIdRef.current === projectId) {
        setProjectMapPreview(res.value)
      }
    } catch (caught) {
      setPlaybookError(errorMessage(caught))
    } finally {
      setMappingProject(false)
    }
  }, [mappingProject, projectId])

  const handleApplyProjectMap = useCallback(async (): Promise<void> => {
    if (
      !projectId ||
      !projectMapPreview ||
      applyingMap ||
      !window.roblue.playbook?.applyProjectMap
    ) {
      return
    }
    setPlaybookError(null)
    setApplyingMap(true)
    try {
      const res = await window.roblue.playbook.applyProjectMap(
        projectId,
        projectMapPreview.mergedAgentsMd
      )
      if (!res.ok) {
        setPlaybookError(res.error)
        return
      }
      if (projectIdRef.current === projectId) {
        setGuidance(projectMapPreview.mergedAgentsMd)
        setGuidanceLoaded(true)
        setProjectMapPreview(null)
        showSessionNotice('Updated AGENTS.md with project architecture map.')
      }
    } catch (caught) {
      setPlaybookError(errorMessage(caught))
    } finally {
      setApplyingMap(false)
    }
  }, [applyingMap, projectId, projectMapPreview])

  const playbookBadgeText =
    (playbookConfig?.enabledChapterIds.length ?? 0) > 0
      ? `${playbookConfig?.enabledChapterIds.length} on`
      : playbookConfig?.autoMatch === false
        ? 'Off'
        : 'Auto'

  return {
    projectId,
    sessions,
    sessionsLoaded,
    selectedSessionId,
    draftNewChat,
    draftPermissionMode,
    optimisticTurn,
    liveStreamPartIds,
    composerInstanceKey,
    isAwayFromBottom,
    displayParts,
    detail,
    detailLoading,
    sending,
    stopping,
    creating,
    sessionAction,
    pendingPermissionId,
    composerError,
    setComposerError,
    changeAction,
    changeErrors,
    draftOverride,
    restarting,
    rewinding,
    guidance,
    guidanceLoaded,
    activeToolModal,
    openToolModal,
    closeToolModal,
    guidanceOpen,
    setGuidanceOpen,
    guidanceError,
    playbookChapters,
    rolePresets,
    playbookConfig,
    playbookOpen,
    setPlaybookOpen,
    playbookBadgeText,
    selectedRoleId,
    projectMapPreview,
    setProjectMapPreview,
    mappingProject,
    applyingMap,
    playbookError,
    setPlaybookError,
    sessionFilter,
    setSessionFilter,
    renamingSessionId,
    renameValue,
    setRenameValue,
    focusComposerNonce,
    headerAction,
    configBusyId,
    permissionModeBusy,
    auditOpen,
    setAuditOpen,
    auditLoading,
    auditEntries,
    auditError,
    timelineRef,
    timelineContentRef,
    stickToBottomRef,
    headerActionRef,
    canUseProject,
    agentReady,
    canCreateChat,
    changesLocked,
    activeProjectLabel,
    newChatAgentId,
    newChatAgent,
    newChatModelId,
    newChatEffort,
    effectiveDetailAgentId,
    effectiveDetailModelId,
    effectiveDetailEffort,
    activeAgentName,
    newChatAgentReady,
    sessionAgent,
    sessionAgentName,
    agentOptions,
    guidanceBadge,
    robloxMcpMissing,
    activeReadyMcp,
    mcpBadgeText,
    mcpTitle,
    visibleSessions,
    usageDisplay,
    contextMeter,
    activePlan,
    backgroundCommands,
    availableCommands,
    lastUserMessageText,
    activeQueue,
    handleTimelineScroll,
    handleTimelineWheel,
    scrollTimelineToBottom,
    handleJumpToBottom,
    handleNewChat,
    handleStartDraftWithPrompt,
    handleCloseActiveChat,
    handleSelectSession,
    sendText,
    handleQueueMessage,
    handleRemoveQueued,
    handleEditQueued,
    handleClearQueue,
    handleKillBackgroundCommand,
    handleDismissBackgroundCommand,
    handleCancel,
    handleRespondPermission,
    handleChangeAction,
    handleRestartSession,
    handleCloseSession,
    handleDeleteSession,
    handleEditMessage,
    handleRewindAndResend,
    handleRetryMessage,
    handleDismissError,
    handleConfigChange,
    handleSwitchSessionAgent,
    handlePermissionModeChange,
    handleStartRename,
    handleCancelRename,
    handleSubmitRename,
    handleTogglePin,
    handleExportSession,
    loadPermissionAudit,
    handleToggleAudit,
    handleInsertPrompt,
    handleInsertGuidance,
    handleSelectRole,
    handleTogglePlaybookChapter,
    handleToggleAutoMatch,
    handleMapExistingGame,
    handleApplyProjectMap,
    confirmDialog
  }
}

export type ChatWorkspaceController = ReturnType<typeof useChatWorkspace>
