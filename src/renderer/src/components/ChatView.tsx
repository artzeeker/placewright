import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  onSelectAgent: (agentId: AgentId) => void
  onGoProjects: () => void
  onGoSettings: () => void
  onOpenCodeFile?: (relativePath: string) => void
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

const SUGGESTIONS = [
  "Explain this project's structure",
  'Suggest a first feature to build',
  'Review this folder for Roblox best practices'
]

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
  onSelectAgent,
  onGoProjects,
  onGoSettings,
  onOpenCodeFile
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
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const selectedRef = useRef<string | null>(null)
  const projectIdRef = useRef('')
  const detailRef = useRef<ChatSessionDetail | null>(null)
  const detailLoadingRef = useRef(false)
  const creatingRef = useRef(false)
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
          setSessions(result.value)
          const saved = selectedSessionByProject.get(projectId)
          const nextId =
            saved && result.value.some((session) => session.id === saved)
              ? saved
              : (result.value[0]?.id ?? null)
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
          setSelectedSessionId(null)
          setDetail(null)
          setDetailLoading(false)
          setDraftOverride(null)
          setPendingPermissionId(null)
          setChangeAction(null)
          setSessionAction(null)
          setRestarting(false)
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
  const changesLocked =
    detail !== null &&
    (detail.state === 'starting' || detail.state === 'running' || detail.state === 'cancelling')
  const activeProjectLabel = useMemo(() => activeProject?.name ?? '', [activeProject?.name])
  const activeAgentName = agent?.name ?? agentDisplayName(activeAgentId)
  const sessionAgent = detail
    ? (agents.find((candidate) => candidate.id === detail.agentId) ?? null)
    : null
  const sessionAgentName = detail
    ? (sessionAgent?.name ?? agentDisplayName(detail.agentId))
    : activeAgentName
  const agentOptions = agents.length > 0 ? agents : agent ? [agent] : []
  const guidanceBadge = !guidanceLoaded ? '…' : guidance ? 'AGENTS.md' : 'No AGENTS.md'

  function handleTimelineScroll(): void {
    const element = timelineRef.current
    if (!element) return
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96
  }

  async function handleNewChat(): Promise<void> {
    if (!activeProject || !activeProject.exists || creatingRef.current) {
      return
    }
    const projectIdAtStart = projectIdRef.current
    creatingRef.current = true
    setCreating(true)
    setComposerError(null)
    try {
      const result = await window.placewright.chat.createSession(activeProject.id)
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

  const handleCancel = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (!current || stoppingRef.current) {
      return
    }
    const sessionId = current.id
    const projectIdAtStart = projectIdRef.current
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
      setSelectedSessionId(null)
      setDetail(null)
      setDetailLoading(false)
      setDraftOverride(null)
      setPendingPermissionId(null)
      setChangeAction(null)
      setRestarting(false)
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

  function handleUseSuggestion(suggestion: string): void {
    draftNonceRef.current += 1
    setDraftOverride({ text: suggestion, nonce: draftNonceRef.current })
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
          {activeProject && activeProject.exists && sessions.length > 0 ? (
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
            disabled={!canUseProject || creating}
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
                  onSend={sendText}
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
