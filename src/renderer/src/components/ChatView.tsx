import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  ChatConfigOptionView,
  ChatEvent,
  ChangesPart,
  ChatPermissionMode,
  ChatSessionDetail,
  ChatSessionState,
  ChatSessionSummary,
  ChatSessionUsage,
  FeatureAgentConfig,
  McpServerView,
  PermissionAuditEntry,
  Project
} from '@shared/contracts'
import { agentDisplayName, BUILTIN_ROBLOX_MCP_ID, isAgentId } from '@shared/contracts'
import { EffortSelect, ModelSelect } from './AgentModelPicker'
import { ChatComposer, getChatDraft } from './ChatComposer'
import type { DraftOverride } from './ChatComposer'
import { ChatTimeline } from './ChatTimeline'
import { StudioDrawer } from './StudioDrawer'
import { useConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import { chatStateLabel, chatStateTone } from '../lib/chat'
import { formatRelativeTime } from '../lib/format'
import '../styles/chat-enhancements.css'

interface ChatViewProps {
  activeProject: Project | null
  agent: AgentDetection | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  featureAgentConfig?: FeatureAgentConfig
  defaultModelByAgent?: Record<string, string>
  defaultEffortByAgent?: Record<string, string>
  mcpServers?: McpServerView[]
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onGoSettings: () => void
  onOpenCodeFile?: (relativePath: string) => void
  autoStartProjectId?: string | null
  onAutoStartConsumed?: () => void
  initialDraftText?: string | null
  onInitialDraftConsumed?: () => void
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
    configOptions: detail.configOptions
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

function auditBadge(entry: PermissionAuditEntry): {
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
    }
  }
  return next
}

const STUDIO_DRAWER_STORAGE_KEY = 'placewright:chat-studio-drawer'

const PROMPT_STARTERS = [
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

// Preserved across ChatView mounts (Code/Git/Studio navigation) so returning to
// Chat restores the previously selected conversation for each project.
const selectedSessionByProject = new Map<string, string>()

export function ChatView({
  activeProject,
  agent,
  agents,
  activeAgentId,
  featureAgentConfig,
  defaultModelByAgent,
  defaultEffortByAgent,
  mcpServers = [],
  onSelectAgent,
  onSetFeatureAgent,
  onGoProjects,
  onGoSettings,
  onOpenCodeFile,
  autoStartProjectId,
  onAutoStartConsumed,
  initialDraftText,
  onInitialDraftConsumed
}: ChatViewProps) {
  const projectId = activeProject?.id ?? ''
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([])
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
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
  const [guidance, setGuidance] = useState<string | null>(null)
  const [guidanceLoaded, setGuidanceLoaded] = useState(false)
  const [guidanceOpen, setGuidanceOpen] = useState(false)
  const [guidanceError, setGuidanceError] = useState<string | null>(null)
  const [studioDrawerOpen, setStudioDrawerOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STUDIO_DRAWER_STORAGE_KEY) === 'true'
    } catch {
      return false
    }
  })
  const [sessionFilter, setSessionFilter] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [headerAction, setHeaderAction] = useState<'rename' | 'pin' | 'export' | null>(null)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)
  const [configBusyId, setConfigBusyId] = useState<string | null>(null)
  const [permissionModeBusy, setPermissionModeBusy] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditEntries, setAuditEntries] = useState<PermissionAuditEntry[]>([])
  const [auditError, setAuditError] = useState<string | null>(null)
  const [queuedBySession, setQueuedBySession] = useState<Record<string, string[]>>({})
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const selectedRef = useRef<string | null>(null)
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
  const rafRef = useRef<number | null>(null)
  const skipNextLoadSessionIdRef = useRef<string | null>(null)
  const draftNonceRef = useRef(0)
  const timelineRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const headerActionRef = useRef<'rename' | 'pin' | 'export' | null>(null)
  const configBusyRef = useRef<string | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const auditRequestRef = useRef(0)
  const queuedRef = useRef<Record<string, string[]>>({})
  const cancelRequestedRef = useRef<string | null>(null)
  const turnStateRef = useRef<{
    sessionId: string
    state: ChatSessionState
    error: string | null
  } | null>(null)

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
    try {
      window.localStorage.setItem(STUDIO_DRAWER_STORAGE_KEY, studioDrawerOpen ? 'true' : 'false')
    } catch {
      // Local storage can be unavailable in hardened environments.
    }
  }, [studioDrawerOpen])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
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
    headerActionRef.current = null
    configBusyRef.current = null
    auditRequestRef.current += 1
    queuedRef.current = {}
    cancelRequestedRef.current = null
    turnStateRef.current = null
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }

    setSessions([])
    setSelectedSessionId(null)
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
    setRenaming(false)
    setRenameValue('')
    setHeaderAction(null)
    setSessionNotice(null)
    setConfigBusyId(null)
    setAuditOpen(false)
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
        const result = await window.placewright.chat.listSessions(projectId)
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
        const result = await window.placewright.chat.getSession(sessionId)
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
    setGuidanceOpen(false)

    if (!projectId || !activeProject?.exists) {
      setGuidanceLoaded(true)
      return
    }

    setGuidanceLoaded(false)
    let cancelled = false
    void (async () => {
      try {
        const result = await window.placewright.chat.getGuidance(projectId)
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
    const unsubscribe = window.placewright.chat.onEvent((event) => {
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
          setRenaming(false)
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

  useEffect(() => {
    const element = timelineRef.current
    if (element && stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [detail?.id, detail?.parts])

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

  useEffect(() => {
    if (!initialDraftText || !selectedSessionId) {
      return
    }
    draftNonceRef.current += 1
    setDraftOverride({ text: initialDraftText, nonce: draftNonceRef.current })
    onInitialDraftConsumed?.()
  }, [initialDraftText, selectedSessionId, onInitialDraftConsumed])
  const changesLocked =
    detail !== null &&
    (detail.state === 'starting' || detail.state === 'running' || detail.state === 'cancelling')
  const activeProjectLabel = useMemo(() => activeProject?.name ?? '', [activeProject?.name])
  const newChatAgentId = featureAgentConfig?.agentId ?? activeAgentId
  const newChatAgent =
    agents.find((candidate) => candidate.id === newChatAgentId) ?? agent
  const newChatModelId =
    featureAgentConfig?.modelId ??
    defaultModelByAgent?.[newChatAgentId] ??
    null
  const newChatEffort =
    featureAgentConfig?.effort ??
    defaultEffortByAgent?.[newChatAgentId] ??
    null
  const activeAgentName = newChatAgent?.name ?? agentDisplayName(newChatAgentId)
  const newChatAgentReady = newChatAgent?.status === 'ready'
  const sessionAgent = detail
    ? (agents.find((candidate) => candidate.id === detail.agentId) ?? null)
    : null
  const sessionAgentName = detail
    ? (sessionAgent?.name ?? agentDisplayName(detail.agentId))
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
  const activeQueue = detail ? (queuedBySession[detail.id] ?? []) : []

  function handleTimelineScroll(): void {
    const element = timelineRef.current
    if (!element) return
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96
  }

  async function handleNewChat(): Promise<void> {
    if (
      !activeProject ||
      !activeProject.exists ||
      !(newChatAgentReady || agentReady) ||
      creatingRef.current
    ) {
      return
    }
    const projectIdAtStart = projectIdRef.current
    creatingRef.current = true
    setCreating(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.createSession(activeProject.id, {
        agentId: newChatAgentId,
        modelId: newChatModelId,
        effort: newChatEffort
      })
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setComposerError(result.error)
        return
      }
      const created = result.value
      stickToBottomRef.current = true
      setSessions((previous) => upsertSession(previous, toSummary(created)))
      selectedRef.current = created.id
      selectedSessionByProject.set(projectIdAtStart, created.id)
      skipNextLoadSessionIdRef.current = created.id
      pendingEventsRef.current = []
      clearBufferedDeltas()
      detailRef.current = created
      detailLoadingRef.current = true
      pendingPermissionIdRef.current = null
      changeActionRef.current = null
      restartingRef.current = false
      setSelectedSessionId(created.id)
      setDetail(created)
      setDetailLoading(true)
      setChangeErrors({})
      setComposerError(null)
      setDraftOverride(null)
      setRenaming(false)
      setRenameValue('')
      setHeaderAction(null)
      headerActionRef.current = null
      cancelRequestedRef.current = null
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      if (projectIdRef.current === projectIdAtStart) {
        creatingRef.current = false
        setCreating(false)
      }
    }
  }
  handleNewChatRef.current = handleNewChat

  const handleSelectSession = useCallback((sessionId: string) => {
    if (sessionId === selectedRef.current) {
      return
    }
    const projectIdAtStart = projectIdRef.current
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
    detailRef.current = null
    pendingPermissionIdRef.current = null
    changeActionRef.current = null
    sessionActionRef.current = null
    restartingRef.current = false
    headerActionRef.current = null
    configBusyRef.current = null
    cancelRequestedRef.current = null
    setSelectedSessionId(sessionId)
    setDetail(null)
    setDetailLoading(true)
    setComposerError(null)
    setChangeErrors({})
    setChangeAction(null)
    setPendingPermissionId(null)
    setSessionAction(null)
    setRestarting(false)
    setDraftOverride(null)
    setRenaming(false)
    setRenameValue('')
    setHeaderAction(null)
    setConfigBusyId(null)
    setSessionNotice(null)
  }, [])

  const sendText = useCallback(async (text: string): Promise<boolean> => {
    const sessionId = selectedRef.current
    const projectIdAtStart = projectIdRef.current
    const content = text.trim()
    if (!sessionId || !content || sendingRef.current) {
      return false
    }
    sendingRef.current = true
    setSending(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.sendMessage(sessionId, content)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
        return false
      }
      if (!result.ok) {
        setComposerError(result.error)
        return false
      }
      return true
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
      return false
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }, [])

  const handleQueueMessage = useCallback((text: string): void => {
    const sessionId = selectedRef.current
    const content = text.trim()
    if (!sessionId || !content) {
      return
    }
    const next = [...(queuedRef.current[sessionId] ?? []), content]
    queuedRef.current = { ...queuedRef.current, [sessionId]: next }
    setQueuedBySession(queuedRef.current)
  }, [])

  const handleRemoveQueued = useCallback((index: number): void => {
    const sessionId = selectedRef.current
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
      const result = await window.placewright.chat.cancelTurn(sessionId)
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
        const result = await window.placewright.chat.respondPermission(permissionId, optionId)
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
            ? `Revert ${targets.length} pending change${targets.length === 1 ? '' : 's'}?\n\n${
                hasAdded ? 'New files created in this turn will be deleted. ' : ''
              }Modified or deleted files will be restored to their state before this turn.`
            : targets[0].status === 'added'
              ? `Revert added file "${targets[0].path}"?\n\nThe file will be deleted from the project.`
              : `Revert changes to "${targets[0].path}"?\n\nThe file will be restored to its state before this turn.`
        const confirmed = await confirm({
          title: path === null ? 'Revert pending changes?' : 'Revert file change?',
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
        const result = await window.placewright.chat.decideChanges(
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
      const result = await window.placewright.chat.restartSession(sessionId)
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
      const result = await window.placewright.chat.closeSession(sessionId)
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

  const handleDeleteSession = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (!current || sessionActionRef.current) {
      return
    }
    const sessionId = current.id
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
    if (
      selectedRef.current !== sessionId ||
      projectIdRef.current !== projectIdAtStart ||
      detailRef.current?.id !== sessionId ||
      sessionActionRef.current
    ) {
      return
    }

    sessionActionRef.current = 'delete'
    setSessionAction('delete')
    setComposerError(null)
    try {
      const result = await window.placewright.chat.deleteSession(sessionId)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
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
      sessionActionRef.current = null
      setSessionAction(null)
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
      setRenaming(false)
      setRenameValue('')
      setHeaderAction(null)
      setConfigBusyId(null)
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      if (sessionActionRef.current === 'delete' && selectedRef.current === sessionId) {
        sessionActionRef.current = null
        setSessionAction(null)
      }
    }
  }, [clearBufferedDeltas, confirm])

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
    setSessionNotice(message)
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setSessionNotice(null)
    }, 6000)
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
      const result = await window.placewright.chat.setConfigOption(sessionId, option.id, value)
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
    const current = detailRef.current
    if (!current || permissionModeBusy || current.permissionMode === mode) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    setPermissionModeBusy(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.setPermissionMode(sessionId, mode)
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
      const label =
        mode === 'ask'
          ? 'Ask every time'
          : mode === 'auto-read'
            ? 'Auto reads'
            : mode === 'auto-edit'
              ? 'Auto edits'
              : 'Allow all'
      showSessionNotice(`Permission mode set to ${label}.`)
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      setPermissionModeBusy(false)
    }
  }

  function handleStartRename(): void {
    const current = detailRef.current
    if (!current || headerActionRef.current) {
      return
    }
    setRenameValue(current.title)
    setRenaming(true)
  }

  async function handleSubmitRename(): Promise<void> {
    const current = detailRef.current
    if (!current || !beginHeaderAction('rename')) {
      return
    }
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === current.title) {
      setRenaming(false)
      endHeaderAction('rename')
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    setComposerError(null)
    try {
      const result = await window.placewright.chat.renameSession(sessionId, trimmed)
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
      setRenaming(false)
      showSessionNotice(`Renamed to "${summary.title}".`)
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      endHeaderAction('rename')
    }
  }

  async function handleTogglePin(): Promise<void> {
    const current = detailRef.current
    if (!current || !beginHeaderAction('pin')) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    const nextPinned = !current.pinned
    setComposerError(null)
    try {
      const result = await window.placewright.chat.setSessionPinned(sessionId, nextPinned)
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
      showSessionNotice(summary.pinned ? 'Chat pinned to top.' : 'Chat unpinned.')
    } catch (caught) {
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
        setComposerError(errorMessage(caught))
      }
    } finally {
      endHeaderAction('pin')
    }
  }

  async function handleExportSession(): Promise<void> {
    const current = detailRef.current
    if (!current || !beginHeaderAction('export')) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
    setComposerError(null)
    try {
      const result = await window.placewright.chat.exportSession(sessionId)
      if (selectedRef.current !== sessionId || projectIdRef.current !== projectIdAtStart) {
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
      if (selectedRef.current === sessionId && projectIdRef.current === projectIdAtStart) {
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
      const result = await window.placewright.chat.listPermissionAudit(projectIdToLoad, 100)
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

  function handleToggleAudit(): void {
    if (auditOpen) {
      setAuditOpen(false)
      return
    }
    setAuditOpen(true)
    void loadPermissionAudit(projectId)
  }

  const handleToggleStudioDrawer = useCallback(() => {
    setStudioDrawerOpen((open) => !open)
  }, [])

  const handleCloseStudioDrawer = useCallback(() => {
    setStudioDrawerOpen(false)
  }, [])

  const handleInsertPrompt = useCallback((text: string) => {
    const sessionId = selectedRef.current
    const existing = sessionId ? getChatDraft(sessionId) : ''
    const trimmed = existing.trimEnd()
    const next = trimmed.length > 0 ? `${trimmed}\n\n${text}` : text
    draftNonceRef.current += 1
    setDraftOverride({ text: next, nonce: draftNonceRef.current })
  }, [])

  function handleOpenGuidance(): void {
    if (guidance) {
      setGuidanceOpen(true)
    }
  }

  function handleInsertGuidance(): void {
    if (!guidance) {
      return
    }
    const sessionId = selectedRef.current
    const existing = sessionId ? getChatDraft(sessionId) : ''
    const next = existing.trim().length > 0 ? `${guidance.trimEnd()}\n\n${existing}` : guidance
    draftNonceRef.current += 1
    setDraftOverride({ text: next, nonce: draftNonceRef.current })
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
          <div className="chat-agent-select">
            <span>New chats</span>
            <select
              value={newChatAgentId}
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
              disabled={agentOptions.length === 0}
            >
              {agentOptions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                  {candidate.status === 'ready' ? '' : ' (not ready)'}
                </option>
              ))}
            </select>
            <ModelSelect
              agentId={newChatAgentId}
              modelId={newChatModelId}
              projectId={activeProject?.id}
              disabled={!newChatAgentReady}
              ariaLabel="Model for new chats"
              testId="chat-new-model-select"
              placeholder="Default model"
              className="chat-config__select"
              onChange={(nextModel) => {
                onSetFeatureAgent?.({
                  agentId: featureAgentConfig?.agentId ?? newChatAgentId,
                  modelId: nextModel,
                  effort: featureAgentConfig?.effort ?? null
                })
              }}
              style={{ maxWidth: 170 }}
            />
            <EffortSelect
              agentId={newChatAgentId}
              effort={newChatEffort}
              projectId={activeProject?.id}
              disabled={!newChatAgentReady}
              hideWhenUnsupported
              ariaLabel="Effort for new chats"
              testId="chat-new-effort-select"
              placeholder="Default effort"
              className="chat-config__select"
              onChange={(nextEffort) => {
                onSetFeatureAgent?.({
                  agentId: featureAgentConfig?.agentId ?? newChatAgentId,
                  modelId: featureAgentConfig?.modelId ?? null,
                  effort: nextEffort
                })
              }}
              style={{ maxWidth: 135 }}
            />
          </div>
          {activeProject ? (
            <div className="project-context" title={activeProject.path}>
              <Icon name="folder" size={16} />
              <div className="project-context__text">
                <span>{activeProjectLabel}</span>
                <code>{activeProject.path}</code>
              </div>
            </div>
          ) : null}
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--secondary btn--small chat-guidance-toggle ${
                guidance ? 'has-guidance' : ''
              }`}
              aria-label="Guidance"
              aria-expanded={guidanceOpen}
              title={
                guidance
                  ? 'View project guidance (AGENTS.md)'
                  : 'No AGENTS.md found in this project'
              }
              onClick={() => setGuidanceOpen((open) => !open)}
            >
              <Icon name="file" size={15} />
              <span>Guidance</span>
              <span className={`chat-guidance-toggle__badge ${guidance ? 'is-present' : ''}`}>
                {guidanceBadge}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className={`btn btn--secondary btn--small chat-guidance-toggle ${
              !robloxMcpMissing && activeReadyMcp.length > 0 ? 'has-guidance' : ''
            }`}
            data-testid="chat-mcp-indicator"
            aria-label={`MCP servers: ${mcpBadgeText}`}
            title={mcpTitle}
            onClick={onGoSettings}
          >
            <Icon name="plug" size={15} />
            <span>MCP</span>
            <span
              className={`chat-guidance-toggle__badge ${
                robloxMcpMissing
                  ? 'is-warning'
                  : activeReadyMcp.length > 0
                    ? 'is-present'
                    : ''
              }`}
            >
              {mcpBadgeText}
            </span>
          </button>
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--secondary btn--small chat-audit-toggle ${
                auditOpen ? 'is-active' : ''
              }`}
              aria-label="Audit"
              aria-expanded={auditOpen}
              title="Review past permission decisions"
              onClick={handleToggleAudit}
            >
              <Icon name="shield" size={15} />
              <span>Audit</span>
            </button>
          ) : null}
          {activeProject && activeProject.exists ? (
            <button
              type="button"
              className={`btn btn--secondary btn--small chat-studio-toggle ${
                studioDrawerOpen ? 'is-active' : ''
              }`}
              data-testid="toggle-studio-drawer"
              aria-pressed={studioDrawerOpen}
              aria-controls="chat-studio-drawer"
              title={studioDrawerOpen ? 'Hide Studio drawer' : 'Open Studio drawer'}
              onClick={handleToggleStudioDrawer}
            >
              <Icon name="panelRight" size={15} />
              <span>Studio</span>
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleNewChat()}
            disabled={!canCreateChat || creating}
            title={
              agentReady
                ? 'Start a new chat'
                : `${activeAgentName} is not ready. Configure an agent in Agent & Settings.`
            }
          >
            <Icon name={creating ? 'refresh' : 'plus'} size={16} />
            {creating ? 'Creating…' : 'New chat'}
          </button>
        </div>
      </header>

      {guidanceOpen && activeProject && activeProject.exists ? (
        <section className="chat-guidance-panel card" aria-label="Project guidance">
          <div className="chat-guidance-panel__head">
            <div className="chat-guidance-panel__titles">
              <p className="eyebrow">Project guidance</p>
              <h2>AGENTS.md</h2>
            </div>
            <div className="chat-guidance-panel__actions">
              <button
                type="button"
                className="btn btn--primary btn--small"
                onClick={handleInsertGuidance}
                disabled={!guidance || !detail || !canUseProject}
              >
                <Icon name="plus" size={14} />
                Insert into message
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => onOpenCodeFile?.('AGENTS.md')}
                disabled={!guidance}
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
                onClick={() => setGuidanceOpen(false)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </div>
          {!guidanceLoaded ? (
            <p className="chat-guidance-panel__empty">Loading guidance…</p>
          ) : guidance ? (
            <pre className="chat-guidance-panel__content">{guidance}</pre>
          ) : (
            <p className="chat-guidance-panel__empty">
              {guidanceError ??
                'No AGENTS.md found in this project. Add AGENTS.md to give the agent project-specific guidance.'}
            </p>
          )}
        </section>
      ) : null}

      {auditOpen && activeProject && activeProject.exists ? (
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
                {auditEntries.length} recorded decision{auditEntries.length === 1 ? '' : 's'} for{' '}
                {activeProjectLabel}
              </p>
            </div>
            <div className="chat-audit-panel__actions">
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => void loadPermissionAudit(projectId)}
                disabled={auditLoading}
                aria-busy={auditLoading}
              >
                <Icon name="refresh" size={14} />
                Refresh
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => setAuditOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
          {auditLoading && auditEntries.length === 0 ? (
            <p className="chat-audit-panel__empty">Loading permission audit…</p>
          ) : auditError ? (
            <p className="chat-audit-panel__empty chat-audit-panel__empty--error" role="alert">
              {auditError}
            </p>
          ) : auditEntries.length === 0 ? (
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
                  {auditEntries.map((entry) => {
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
      ) : !sessionsLoaded ? (
        <div className="chat-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Loading chats…</p>
        </div>
      ) : sessions.length === 0 ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="message" size={22} />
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
            disabled={!canCreateChat || creating}
            title={
              agentReady
                ? 'Start a new chat'
                : `${activeAgentName} is not ready. Configure an agent in Agent & Settings.`
            }
          >
            <Icon name="plus" size={17} />
            {creating ? 'Creating chat…' : 'New chat'}
          </button>
          <div className="chat-empty__agent">
            <span
              className={`status-dot status-dot--${agent?.status === 'ready' ? 'success' : 'warning'}`}
            />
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
        <div className={`chat-layout ${studioDrawerOpen ? 'has-studio-drawer' : ''}`}>
          <aside className="chat-sessions card" aria-label="Chat sessions">
            <div className="chat-sessions__head">
              <span>Chats</span>
              <span className="chat-sessions__count">{visibleSessions.length}</span>
            </div>
            <div className="chat-sessions__filter">
              <Icon name="search" size={13} />
              <input
                type="search"
                className="chat-sessions__filter-input"
                placeholder="Filter chats…"
                aria-label="Filter chats"
                value={sessionFilter}
                onChange={(event) => setSessionFilter(event.target.value)}
              />
            </div>
            <div className="chat-sessions__list">
              {visibleSessions.length === 0 ? (
                <p className="chat-sessions__empty">
                  No chats match &ldquo;{sessionFilter.trim()}&rdquo;.
                </p>
              ) : (
                visibleSessions.map((session) => (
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
                ))
              )}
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
                    {renaming ? (
                      <div className="chat-rename">
                        <input
                          type="text"
                          className="chat-rename__input"
                          aria-label="Chat title"
                          value={renameValue}
                          autoFocus
                          maxLength={200}
                          disabled={headerAction === 'rename'}
                          onChange={(event) => setRenameValue(event.target.value)}
                          onFocus={(event) => event.currentTarget.select()}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void handleSubmitRename()
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              setRenaming(false)
                              setRenameValue(detail.title)
                            }
                          }}
                          onBlur={() => {
                            if (headerActionRef.current !== 'rename') {
                              setRenaming(false)
                            }
                          }}
                        />
                      </div>
                    ) : (
                      <h2>{detail.title}</h2>
                    )}
                    <div className="chat-panel__sub">
                      <StatusPill tone={chatStateTone(detail.state)} dot>
                        {chatStateLabel(detail.state)}
                      </StatusPill>
                      <StatusPill tone="neutral">{sessionAgentName}</StatusPill>
                      <span className="chat-panel__path" title={activeProject.path}>
                        {activeProject.name} · {activeProject.path}
                      </span>
                    </div>
                    {detail.configOptions.length > 0 || usageDisplay ? (
                      <div className="chat-panel__controls" data-testid="chat-controls">
                        {detail.configOptions.map((option) => (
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
                              disabled={configBusyId !== null}
                              onChange={(event) =>
                                void handleConfigChange(option, event.target.value)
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
                        {usageDisplay ? (
                          <span
                            className="chat-usage"
                            data-testid="usage-chip"
                            title={usageDisplay.title}
                          >
                            {usageDisplay.text}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="chat-panel__actions">
                    {!renaming ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--small"
                        onClick={handleStartRename}
                        disabled={headerAction !== null || sessionAction !== null}
                        title="Rename this chat"
                      >
                        Rename
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void handleTogglePin()}
                      disabled={headerAction !== null || sessionAction !== null}
                      title={detail.pinned ? 'Unpin this chat' : 'Pin this chat to the top'}
                    >
                      {detail.pinned ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void handleExportSession()}
                      disabled={headerAction !== null || sessionAction !== null}
                      title="Export this chat as Markdown"
                    >
                      {headerAction === 'export' ? 'Exporting…' : 'Export'}
                    </button>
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

                {sessionNotice ? (
                  <div className="chat-quiet-notice" role="status">
                    <Icon name="check" size={14} />
                    <span>{sessionNotice}</span>
                  </div>
                ) : null}

                {detail.state === 'detached' ? (
                  <div className="chat-history-banner chat-history-banner--reconnect">
                    <Icon name="info" size={15} />
                    <span>
                      This transcript is from an earlier session. Reconnect the agent to keep
                      chatting in this chat.
                    </span>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small chat-reconnect-btn"
                      onClick={() => void handleRestartSession()}
                      disabled={restarting}
                    >
                      <Icon name={restarting ? 'refresh' : 'plug'} size={14} />
                      {restarting ? 'Reconnecting…' : 'Reconnect agent'}
                    </button>
                  </div>
                ) : null}
                {detail.state === 'error' ? (
                  <div
                    className="chat-history-banner chat-history-banner--danger chat-history-banner--reconnect"
                    role="alert"
                  >
                    <Icon name="alert" size={15} />
                    <span>{detail.error ?? 'The agent disconnected. Reconnect to continue.'}</span>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small chat-reconnect-btn"
                      onClick={() => void handleRestartSession()}
                      disabled={restarting}
                    >
                      <Icon name={restarting ? 'refresh' : 'plug'} size={14} />
                      {restarting ? 'Reconnecting…' : 'Reconnect agent'}
                    </button>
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
                        <Icon name="terminal" size={20} />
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
                    </div>
                  ) : (
                    <ChatTimeline
                      parts={detail.parts}
                      agentName={sessionAgentName}
                      projectPath={activeProject?.path ?? null}
                      sessionState={detail.state}
                      pendingPermissionId={pendingPermissionId}
                      onRespondPermission={handleRespondPermission}
                      changesLocked={changesLocked}
                      changeBusy={changeAction !== null}
                      changeErrors={changeErrors}
                      onChangeAction={handleChangeAction}
                      onEditMessage={handleEditMessage}
                      onRetryMessage={handleRetryMessage}
                      projectId={activeProject?.id ?? null}
                    />
                  )}
                </div>

                {detail.parts.length === 0 ? (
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
                        disabled={!canUseProject || detail.state !== 'ready'}
                        onClick={() => handleInsertPrompt(starter.prompt)}
                      >
                        {starter.label}
                      </button>
                    ))}
                  </div>
                ) : null}

                <ChatComposer
                  key={detail.id}
                  sessionId={detail.id}
                  state={detail.state}
                  agentName={sessionAgentName}
                  projectId={activeProject?.id ?? null}
                  projectPath={activeProject?.exists ? activeProject.path : null}
                  guidance={guidance}
                  sending={sending}
                  stopping={stopping}
                  error={composerError}
                  draftOverride={draftOverride}
                  queued={activeQueue}
                  permissionMode={detail.permissionMode ?? 'ask'}
                  permissionBusy={permissionModeBusy}
                  onChangePermissionMode={(mode) => void handlePermissionModeChange(mode)}
                  onSend={sendText}
                  onQueue={handleQueueMessage}
                  onRemoveQueued={handleRemoveQueued}
                  onCancel={handleCancel}
                  onDismissError={handleDismissError}
                />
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

          {studioDrawerOpen ? (
            <StudioDrawer
              project={activeProject}
              guidance={guidance}
              onClose={handleCloseStudioDrawer}
              onInsertPrompt={handleInsertPrompt}
              onOpenGuidance={handleOpenGuidance}
            />
          ) : null}
        </div>
      )}
      {confirmDialog}
    </div>
  )
}
