import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent
} from 'react'
import type {
  AgentDetection,
  AgentId,
  ChatAvailableCommand,
  ChatConfigOptionView,
  ChatImageAttachment,
  ChatPermissionMode,
  ChatSessionState,
  ChatSessionUsage,
  FeatureAgentConfig,
  FileNode,
  PlanPart,
  RolePresetSummary
} from '@shared/contracts'
import { ChatBackgroundCommands } from './ChatBackgroundCommands'
import { ChatContextPopover } from './ChatContextPopover'
import { ChatModelPopover } from './ChatModelPopover'
import { ChatPermissionPopover } from './ChatPermissionPopover'
import { ChatTasksDock } from './ChatTasksDock'
import { Icon } from './Icon'
import {
  findSlashCommand,
  isBuiltinSlashCommand,
  mergeAndFilterSlashCommands,
  toWorkspaceMentionPath,
  type ContextMeterView,
  type SlashCommandItem,
  type SlashCommandMatch,
  type UnifiedBackgroundCommand
} from '../lib/chatCommands'
import { extractClipboardImages, MAX_CHAT_IMAGES, normalizeImageFile } from '../lib/chatImages'
import { getStudioCache, patchStudioCache } from '../lib/studioCache'
import { pushToast } from '../lib/toast'

export interface DraftOverride {
  text: string
  nonce: number
}

const draftCache = new Map<string, string>()
const draftImagesCache = new Map<string, ChatImageAttachment[]>()
const fileListCache = new Map<string, string[]>()
const fileListRequests = new Map<string, Promise<string[]>>()

export const DRAFT_SESSION_KEY = '__draft__'

export function getChatDraft(sessionId: string): string {
  return draftCache.get(sessionId) ?? ''
}

export function clearChatDraft(sessionId: string): void {
  draftCache.delete(sessionId)
  draftImagesCache.delete(sessionId)
}

function getChatDraftImages(sessionId: string): ChatImageAttachment[] {
  return draftImagesCache.get(sessionId) ?? []
}

function setChatDraftImages(sessionId: string, images: ChatImageAttachment[]): void {
  if (images.length > 0) {
    draftImagesCache.set(sessionId, images)
  } else {
    draftImagesCache.delete(sessionId)
  }
}

function setChatDraft(sessionId: string, text: string): void {
  if (text.length > 0) {
    draftCache.set(sessionId, text)
  } else {
    draftCache.delete(sessionId)
  }
}

function flattenFileTree(nodes: FileNode[], out: string[]): void {
  for (const node of nodes) {
    if (node.kind === 'file') {
      out.push(node.path)
    } else if (node.children) {
      flattenFileTree(node.children, out)
    }
  }
}

async function loadProjectFiles(projectId: string): Promise<string[]> {
  const cached = fileListCache.get(projectId)
  if (cached) {
    return cached
  }
  const pending = fileListRequests.get(projectId)
  if (pending) {
    return pending
  }
  const request = (async () => {
    try {
      const [result, assetsResult] = await Promise.all([
        window.roblue.files.list(projectId),
        window.roblue.assets?.list
          ? window.roblue.assets.list(projectId).catch(() => null)
          : Promise.resolve(null)
      ])
      const paths: string[] = []
      if (result.ok) {
        flattenFileTree(result.value.nodes, paths)
      }
      paths.sort((left, right) => left.localeCompare(right))
      if (assetsResult?.ok) {
        for (const asset of assetsResult.value) {
          paths.push(`asset:${asset.slug}`)
        }
      }
      fileListCache.set(projectId, paths)
      return paths
    } catch {
      return []
    } finally {
      fileListRequests.delete(projectId)
    }
  })()
  fileListRequests.set(projectId, request)
  return request
}

interface MentionState {
  start: number
  end: number
  query: string
}

function findMention(value: string, caret: number): MentionState | null {
  const safeCaret = Math.max(0, Math.min(caret, value.length))
  const before = value.slice(0, safeCaret)
  const match = /(^|\s)@([^\s@]*)$/.exec(before)
  if (!match) {
    return null
  }
  const query = match[2]
  return { start: safeCaret - query.length - 1, end: safeCaret, query }
}

function matchProjectFiles(files: string[], query: string): string[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) {
    return files.slice(0, 8)
  }
  const prefix: string[] = []
  const other: string[] = []
  for (const file of files) {
    const lower = file.toLowerCase()
    const base = lower.slice(lower.lastIndexOf('/') + 1)
    if (lower.startsWith(normalized) || base.startsWith(normalized)) {
      prefix.push(file)
      if (prefix.length >= 8) {
        break
      }
    } else if (lower.includes(normalized)) {
      other.push(file)
    }
  }
  return [...prefix, ...other].slice(0, 8)
}

function codeFence(text: string): string {
  const fence = text.includes('```') ? '~~~' : '```'
  return `${fence}\n${text}\n${fence}`
}

interface ChatComposerProps {
  sessionId: string
  state: ChatSessionState
  agentName: string
  projectId: string | null
  projectPath: string | null
  guidance: string | null
  sending: boolean
  stopping: boolean
  error: string | null
  draftOverride?: DraftOverride | null
  focusNonce?: number
  queued: string[]
  permissionMode: ChatPermissionMode
  permissionBusy?: boolean
  roles?: RolePresetSummary[]
  selectedRoleId?: string | null
  agentOptions: AgentDetection[]
  newChatAgentId: AgentId
  newChatAgentReady: boolean
  newChatModelId: string | null
  newChatEffort: string | null
  sessionAgentId?: AgentId | null
  sessionLocked?: boolean
  featureAgentConfig?: FeatureAgentConfig
  configOptions?: ChatConfigOptionView[]
  configBusyId?: string | null
  onConfigChange?: (option: ChatConfigOptionView, value: string) => void
  onSwitchSessionAgent?: (
    agentId: AgentId,
    modelId: string | null,
    effort: string | null
  ) => void
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onSelectRole?: (roleId: string | null) => void
  onChangePermissionMode: (mode: ChatPermissionMode) => void
  onSend: (text: string, images?: ChatImageAttachment[]) => Promise<boolean>
  onQueue: (text: string) => void
  onRemoveQueued: (index: number) => void
  onEditQueued?: (index: number) => void
  onClearQueued?: () => void
  onCancel: () => void
  onDismissError: () => void
  plan?: PlanPart | null
  tasksExpanded?: boolean
  onToggleTasks?: () => void
  backgroundCommands?: UnifiedBackgroundCommand[]
  onKillBackgroundCommand?: (commandId: string) => void
  onDismissBackgroundCommand?: (commandId: string) => void
  availableCommands?: ChatAvailableCommand[]
  onRunSlashCommand?: (commandName: string) => boolean
  usage?: ChatSessionUsage | null
  usageDisplay?: { text: string; title: string } | null
  contextMeter?: ContextMeterView | null
  lastUserPrompt?: string | null
}

function previewQueued(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim()
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized
}

function placeholderFor(
  state: ChatSessionState,
  agentName: string,
  sending: boolean
): string {
  if (sending || state === 'starting' || state === 'running') {
    return `Queue a follow-up for ${agentName}…`
  }
  switch (state) {
    case 'ready':
    case 'detached':
      return `Ask ${agentName} anything…`
    case 'error':
      return 'Agent disconnected — reconnect to continue'
    default:
      return 'Connecting to the agent…'
  }
}

export const ChatComposer = memo(function ChatComposer({
  sessionId,
  state,
  agentName,
  projectId,
  projectPath,
  guidance,
  sending,
  stopping,
  error,
  draftOverride = null,
  focusNonce = 0,
  queued,
  permissionMode,
  permissionBusy = false,
  roles = [],
  selectedRoleId = null,
  agentOptions,
  newChatAgentId,
  newChatAgentReady,
  newChatModelId,
  newChatEffort,
  sessionAgentId = null,
  sessionLocked = false,
  featureAgentConfig,
  configOptions = [],
  configBusyId = null,
  onConfigChange,
  onSwitchSessionAgent,
  onSelectAgent,
  onSetFeatureAgent,
  onSelectRole,
  onChangePermissionMode,
  onSend,
  onQueue,
  onRemoveQueued,
  onEditQueued,
  onClearQueued,
  onCancel,
  onDismissError,
  plan = null,
  tasksExpanded = false,
  onToggleTasks,
  backgroundCommands = [],
  onKillBackgroundCommand,
  onDismissBackgroundCommand,
  availableCommands = [],
  onRunSlashCommand,
  usage = null,
  usageDisplay = null,
  contextMeter = null,
  lastUserPrompt = null
}: ChatComposerProps) {
  const [input, setInput] = useState<string>(() => getChatDraft(sessionId))
  const [images, setImages] = useState<ChatImageAttachment[]>(() => getChatDraftImages(sessionId))
  const [dragOver, setDragOver] = useState(false)
  const [mention, setMention] = useState<MentionState | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [slash, setSlash] = useState<SlashCommandMatch | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [projectFiles, setProjectFiles] = useState<string[] | null>(() =>
    projectId ? (fileListCache.get(projectId) ?? null) : null
  )
  const [filesLoading, setFilesLoading] = useState(false)
  const [toolHint, setToolHint] = useState<string | null>(null)
  const [attachingConsole, setAttachingConsole] = useState(false)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [queueExpanded, setQueueExpanded] = useState(true)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const plusWrapRef = useRef<HTMLDivElement>(null)
  const previousSessionIdRef = useRef(sessionId)
  const appliedOverrideRef = useRef<number | null>(null)
  const lastFocusNonceRef = useRef(focusNonce)
  const submitLockRef = useRef(false)
  const inputRef = useRef(input)
  inputRef.current = input
  const imagesRef = useRef(images)
  imagesRef.current = images
  const mountedRef = useRef(true)
  const hintTimerRef = useRef<number | null>(null)
  const escArmTimerRef = useRef<number | null>(null)
  const escArmedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current)
        hintTimerRef.current = null
      }
      if (escArmTimerRef.current !== null) {
        window.clearTimeout(escArmTimerRef.current)
        escArmTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  useEffect(() => {
    if (focusNonce !== lastFocusNonceRef.current) {
      lastFocusNonceRef.current = focusNonce
      requestAnimationFrame(() => textareaRef.current?.focus())
    }
  }, [focusNonce])

  useEffect(() => {
    if (!plusMenuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (
        plusWrapRef.current &&
        event.target instanceof Node &&
        !plusWrapRef.current.contains(event.target)
      ) {
        setPlusMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPlusMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [plusMenuOpen])

  useEffect(() => {
    const previous = previousSessionIdRef.current
    if (previous === sessionId) {
      return
    }
    previousSessionIdRef.current = sessionId
    // Preserve any text and images typed while promoting a draft into its new session ID.
    if (previous === DRAFT_SESSION_KEY && sessionId !== DRAFT_SESSION_KEY) {
      const liveText = inputRef.current
      if (liveText.length > 0) {
        setChatDraft(sessionId, liveText)
      }
      const liveImages = imagesRef.current
      if (liveImages.length > 0) {
        setChatDraftImages(sessionId, liveImages)
      }
      clearChatDraft(DRAFT_SESSION_KEY)
      return
    }
    setInput(getChatDraft(sessionId))
    const nextImages = getChatDraftImages(sessionId)
    setImages(nextImages)
    imagesRef.current = nextImages
    setMention(null)
    setMentionIndex(0)
    setSlash(null)
    setSlashIndex(0)
    setToolHint(null)
    setPlusMenuOpen(false)
  }, [sessionId])

  // Auto-grow the textarea up to 200px and snap cleanly back when cleared.
  useLayoutEffect(() => {
    const element = textareaRef.current
    if (!element) {
      return
    }
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [input])

  useEffect(() => {
    setProjectFiles(projectId ? (fileListCache.get(projectId) ?? null) : null)
    setMention(null)
    setMentionIndex(0)
  }, [projectId])

  useEffect(() => {
    if (!draftOverride || appliedOverrideRef.current === draftOverride.nonce) {
      return
    }
    appliedOverrideRef.current = draftOverride.nonce
    setInput(draftOverride.text)
    setChatDraft(sessionId, draftOverride.text)
    setMention(null)
    setMentionIndex(0)
    setSlash(null)
    setSlashIndex(0)
    requestAnimationFrame(() => {
      const element = textareaRef.current
      if (!element) {
        return
      }
      element.focus()
      const end = element.value.length
      element.setSelectionRange(end, end)
    })
  }, [draftOverride, sessionId])

  const mentionOpen = mention !== null

  useEffect(() => {
    if (!mentionOpen || !projectId) {
      return
    }
    const cached = fileListCache.get(projectId)
    if (cached) {
      setProjectFiles(cached)
      setFilesLoading(false)
      return
    }
    let cancelled = false
    setFilesLoading(true)
    void loadProjectFiles(projectId).then((paths) => {
      if (cancelled) {
        return
      }
      setProjectFiles(paths)
      setFilesLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [mentionOpen, projectId])

  const filteredFiles = useMemo(
    () => (mention && projectFiles ? matchProjectFiles(projectFiles, mention.query) : []),
    [mention, projectFiles]
  )
  const activeMentionIndex =
    filteredFiles.length === 0 ? 0 : Math.min(mentionIndex, filteredFiles.length - 1)

  const isBusyTurn = sending || state === 'starting' || state === 'running'
  const hasTasksDock = Boolean(plan && plan.entries.length > 0)
  const filteredSlashCommands = useMemo(
    () =>
      slash
        ? mergeAndFilterSlashCommands(availableCommands, slash.query, {
            hasQueue: queued.length > 0,
            isRunning: state === 'running',
            hasTasks: hasTasksDock
          })
        : [],
    [availableCommands, hasTasksDock, queued.length, slash, state]
  )
  const activeSlashIndex =
    filteredSlashCommands.length === 0
      ? 0
      : Math.min(slashIndex, filteredSlashCommands.length - 1)

  const canType = projectPath !== null && state !== 'error' && state !== 'cancelling'
  const canSend =
    canType &&
    !isBusyTurn &&
    (state === 'ready' || state === 'detached') &&
    (input.trim().length > 0 || images.length > 0)
  const canQueue = canType && isBusyTurn && input.trim().length > 0

  async function addImageFiles(files: File[]): Promise<void> {
    if (!canType || files.length === 0) {
      return
    }
    const available = MAX_CHAT_IMAGES - imagesRef.current.length
    if (available <= 0) {
      pushToast({ message: `Up to ${MAX_CHAT_IMAGES} images can be attached per message.`, tone: 'warning' })
      return
    }
    const slice = files.slice(0, available)
    const added: ChatImageAttachment[] = []
    for (let i = 0; i < slice.length; i += 1) {
      try {
        const attachment = await normalizeImageFile(
          slice[i],
          `Image #${imagesRef.current.length + added.length + 1}`
        )
        added.push(attachment)
      } catch (err) {
        pushToast({
          message: err instanceof Error ? err.message : 'Could not attach image.',
          tone: 'danger'
        })
      }
    }
    if (added.length > 0 && mountedRef.current) {
      const next = [...imagesRef.current, ...added].slice(0, MAX_CHAT_IMAGES)
      imagesRef.current = next
      setImages(next)
      setChatDraftImages(sessionId, next)
    }
    if (files.length > available) {
      pushToast({ message: `Attached first ${available} image(s) (limit ${MAX_CHAT_IMAGES}).`, tone: 'warning' })
    }
  }

  function removeImage(id: string): void {
    const next = imagesRef.current.filter((img) => img.id !== id)
    imagesRef.current = next
    setImages(next)
    setChatDraftImages(sessionId, next)
  }

  function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>): void {
    const pastedImages = extractClipboardImages(event.clipboardData)
    if (pastedImages.length === 0) {
      return
    }
    const hasText = Boolean(event.clipboardData?.getData('text/plain'))
    if (!hasText) {
      event.preventDefault()
    }
    void addImageFiles(pastedImages)
  }

  function handleDragOver(event: ReactDragEvent<HTMLDivElement>): void {
    if (!canType) {
      return
    }
    const hasFiles = Array.from(event.dataTransfer?.items ?? []).some(
      (item) => item.kind === 'file'
    )
    if (hasFiles) {
      event.preventDefault()
      if (!dragOver) {
        setDragOver(true)
      }
    }
  }

  function handleDragLeave(event: ReactDragEvent<HTMLDivElement>): void {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false)
    }
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>): void {
    setDragOver(false)
    const droppedImages = extractClipboardImages(event.dataTransfer)
    const allFiles = Array.from(event.dataTransfer?.files ?? [])
    const nonImageFiles = allFiles.filter((file) => !file.type.startsWith('image/'))
    if (droppedImages.length === 0 && nonImageFiles.length === 0) {
      return
    }
    event.preventDefault()
    if (droppedImages.length > 0) {
      void addImageFiles(droppedImages)
    }
    if (nonImageFiles.length > 0) {
      const mentions: string[] = []
      for (const file of nonImageFiles) {
        const fsPath = window.roblue.files.getPathForFile?.(file) ?? null
        const target = toWorkspaceMentionPath(fsPath || file.name, projectPath)
        if (target) {
          mentions.push(`@${target}`)
        }
      }
      if (mentions.length > 0) {
        const current = inputRef.current.trimEnd()
        applyDraft(
          current ? `${current} ${mentions.join(' ')} ` : `${mentions.join(' ')} `,
          `Referenced ${mentions.length} file${mentions.length === 1 ? '' : 's'}.`
        )
      }
    }
  }

  function showToolHint(message: string): void {
    setToolHint(message)
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current)
    }
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null
      if (mountedRef.current) {
        setToolHint(null)
      }
    }, 4500)
  }

  function syncMentionFromCaret(): void {
    const element = textareaRef.current
    if (!element) {
      return
    }
    const caret = element.selectionStart ?? element.value.length
    const nextSlash = findSlashCommand(element.value, caret)
    setSlash((previous) => {
      if (previous === null) {
        return previous
      }
      if (nextSlash === null) {
        return null
      }
      if (
        previous.start === nextSlash.start &&
        previous.query === nextSlash.query &&
        previous.end === nextSlash.end
      ) {
        return previous
      }
      return nextSlash
    })
    const next = nextSlash ? null : findMention(element.value, caret)
    setMention((previous) => {
      if (previous === null) {
        return previous
      }
      if (next === null) {
        return null
      }
      if (
        previous.start === next.start &&
        previous.query === next.query &&
        previous.end === next.end
      ) {
        return previous
      }
      return next
    })
  }

  function handleChange(value: string): void {
    setInput(value)
    setChatDraft(sessionId, value)
    const caret = textareaRef.current?.selectionStart ?? value.length
    const nextSlash = findSlashCommand(value, caret)
    setSlash(nextSlash)
    setSlashIndex(0)
    setMention(nextSlash ? null : findMention(value, caret))
    setMentionIndex(0)
    setToolHint(null)
  }

  function selectSlashCommand(item: SlashCommandItem): void {
    if (item.source === 'workspace') {
      setInput('')
      inputRef.current = ''
      setChatDraft(sessionId, '')
      setSlash(null)
      setSlashIndex(0)
      onRunSlashCommand?.(item.name)
      requestAnimationFrame(() => textareaRef.current?.focus())
      return
    }
    const next = `/${item.name} `
    applyDraft(next)
    setSlash(null)
    setSlashIndex(0)
  }

  function applyDraft(next: string, message?: string): void {
    setInput(next)
    inputRef.current = next
    setChatDraft(sessionId, next)
    setMention(null)
    setMentionIndex(0)
    if (message) {
      showToolHint(message)
    }
    requestAnimationFrame(() => {
      const element = textareaRef.current
      if (!element) {
        return
      }
      element.focus()
      const end = element.value.length
      element.setSelectionRange(end, end)
    })
  }

  function appendToDraft(addition: string, message: string): void {
    const existing = inputRef.current.trimEnd()
    applyDraft(existing.length > 0 ? `${existing}\n\n${addition}` : addition, message)
  }

  function insertMentionFile(path: string): void {
    const element = textareaRef.current
    const value = inputRef.current
    const caret = element?.selectionStart ?? value.length
    const active = mention ?? findMention(value, caret)
    if (!active) {
      return
    }
    const token = `@${path} `
    const next = `${value.slice(0, active.start)}${token}${value.slice(active.end)}`
    applyDraft(next)
    requestAnimationFrame(() => {
      const node = textareaRef.current
      if (!node) {
        return
      }
      const position = active.start + token.length
      node.setSelectionRange(position, position)
    })
  }

  function handleMentionButton(): void {
    if (!canType || !projectId) {
      return
    }
    const element = textareaRef.current
    const value = inputRef.current
    const start = element?.selectionStart ?? value.length
    const end = element?.selectionEnd ?? start
    const existing = findMention(value, start)
    if (existing) {
      setMention(existing)
      setMentionIndex(0)
      requestAnimationFrame(() => textareaRef.current?.focus())
      return
    }
    const before = value.slice(0, start)
    const insertion = before.length > 0 && !/\s$/.test(before) ? ' @' : '@'
    const next = `${before}${insertion}${value.slice(end)}`
    setInput(next)
    inputRef.current = next
    setChatDraft(sessionId, next)
    const caret = start + insertion.length
    setMention({ start: caret - 1, end: caret, query: '' })
    setMentionIndex(0)
    requestAnimationFrame(() => {
      const node = textareaRef.current
      if (!node) {
        return
      }
      node.focus()
      node.setSelectionRange(caret, caret)
    })
  }

  async function handleAttachConsole(): Promise<void> {
    if (!canType || attachingConsole) {
      return
    }
    let consoleText = projectId ? getStudioCache(projectId).consoleText : ''
    if (projectId && !consoleText.trim()) {
      const cache = getStudioCache(projectId)
      const status = cache.status
      const activeStudio = status
        ? (status.studios.find((studio) => studio.id === cache.selectedStudioId) ??
          status.studios[0] ??
          null)
        : null
      const ready = Boolean(
        status && status.mcp.state === 'connected' && status.mcp.supported && activeStudio
      )
      if (ready && activeStudio) {
        setAttachingConsole(true)
        try {
          const result = await window.roblue.studio.console(projectId, activeStudio.id)
          if (result.ok && result.value.text.trim()) {
            consoleText = result.value.text
            patchStudioCache(projectId, { consoleText })
          }
        } catch {
          // Fall through to the quiet empty-console hint.
        } finally {
          if (mountedRef.current) {
            setAttachingConsole(false)
          }
        }
      }
    }
    if (!mountedRef.current) {
      return
    }
    const trimmed = consoleText.replace(/\r\n/g, '\n').trim()
    if (!trimmed) {
      showToolHint('No console output yet. Open Studio and run a playtest, then attach it here.')
      return
    }
    const excerpt = trimmed.length > 6000 ? trimmed.slice(trimmed.length - 6000) : trimmed
    appendToDraft(`Studio console output:\n\n${codeFence(excerpt)}`, 'Console output attached.')
  }

  function handleGuidanceShortcut(): void {
    if (!canType || !guidance) {
      return
    }
    appendToDraft(
      'Follow the project guidance in AGENTS.md when making changes.',
      'AGENTS.md guidance reminder added.'
    )
  }

  async function handleSend(): Promise<void> {
    const content = inputRef.current.trim()
    const attached = imagesRef.current
    if ((!content && attached.length === 0) || !canSend || submitLockRef.current) {
      return
    }
    submitLockRef.current = true
    // Clear synchronously for instant 0ms feedback and keep focus on composer.
    setInput('')
    inputRef.current = ''
    setImages([])
    imagesRef.current = []
    setChatDraft(sessionId, '')
    setChatDraftImages(sessionId, [])
    setMention(null)
    setMentionIndex(0)
    requestAnimationFrame(() => textareaRef.current?.focus())
    try {
      const accepted = await onSend(content, attached.length > 0 ? attached : undefined)
      if (!accepted && mountedRef.current && !inputRef.current && imagesRef.current.length === 0) {
        setInput(content)
        inputRef.current = content
        setImages(attached)
        imagesRef.current = attached
        setChatDraft(sessionId, content)
        setChatDraftImages(sessionId, attached)
      }
    } finally {
      submitLockRef.current = false
    }
  }

  function handleQueue(): void {
    const content = input.trim()
    if (!content || !canQueue) {
      return
    }
    onQueue(content)
    setInput('')
    setChatDraft(sessionId, '')
    setMention(null)
    setMentionIndex(0)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (slash) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (filteredSlashCommands.length > 0) {
          setSlashIndex((activeSlashIndex + 1) % filteredSlashCommands.length)
        }
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (filteredSlashCommands.length > 0) {
          setSlashIndex(
            (activeSlashIndex - 1 + filteredSlashCommands.length) % filteredSlashCommands.length
          )
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlash(null)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        if (filteredSlashCommands.length > 0) {
          event.preventDefault()
          selectSlashCommand(filteredSlashCommands[activeSlashIndex])
          return
        }
        setSlash(null)
      }
    }
    if (mention) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (filteredFiles.length > 0) {
          setMentionIndex((activeMentionIndex + 1) % filteredFiles.length)
        }
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (filteredFiles.length > 0) {
          setMentionIndex((activeMentionIndex - 1 + filteredFiles.length) % filteredFiles.length)
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMention(null)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault()
        if (filteredFiles.length > 0) {
          insertMentionFile(filteredFiles[activeMentionIndex])
        } else {
          setMention(null)
        }
        return
      }
    }
    if (
      event.key === 'Escape' &&
      state === 'running' &&
      !plusMenuOpen &&
      !stopping
    ) {
      event.preventDefault()
      if (escArmedRef.current) {
        escArmedRef.current = false
        if (escArmTimerRef.current !== null) {
          window.clearTimeout(escArmTimerRef.current)
          escArmTimerRef.current = null
        }
        onCancel()
      } else {
        escArmedRef.current = true
        showToolHint('Press Esc again to stop the agent.')
        if (escArmTimerRef.current !== null) {
          window.clearTimeout(escArmTimerRef.current)
        }
        escArmTimerRef.current = window.setTimeout(() => {
          escArmTimerRef.current = null
          escArmedRef.current = false
        }, 1800)
      }
      return
    }
    if (
      event.key === 'ArrowUp' &&
      !input &&
      images.length === 0 &&
      lastUserPrompt &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      applyDraft(lastUserPrompt)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      const trimmed = inputRef.current.trim()
      if (trimmed.startsWith('/') && !trimmed.includes(' ') && isBuiltinSlashCommand(trimmed)) {
        const name = trimmed.slice(1).toLowerCase()
        if (onRunSlashCommand?.(name)) {
          event.preventDefault()
          setInput('')
          inputRef.current = ''
          setChatDraft(sessionId, '')
          setSlash(null)
          return
        }
      }
      event.preventDefault()
      if (isBusyTurn) {
        if (canQueue) {
          handleQueue()
        }
      } else if (canSend) {
        void handleSend()
      }
    }
  }

  const activeRole = useMemo(
    () => (selectedRoleId ? (roles.find((role) => role.id === selectedRoleId) ?? null) : null),
    [roles, selectedRoleId]
  )
  const showTasksDock = hasTasksDock && Boolean(onToggleTasks)
  const showUpperDock = showTasksDock || queued.length > 0
  const hasVisibleAgentControls = agentOptions.length > 0 || configOptions.length > 0
  void newChatAgentReady
  void newChatModelId
  void newChatEffort

  const inlineStatus =
    toolHint ??
    (sending || state === 'starting'
      ? `Starting ${agentName}…`
      : state === 'cancelling'
        ? 'Waiting for the agent to cancel…'
        : state === 'error'
          ? 'Agent disconnected — reconnect to continue.'
          : null)

  return (
    <div className="chat-composer">
      {error ? (
        <div className="chat-composer__error" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
          <button type="button" aria-label="Dismiss error" onClick={onDismissError}>
            <Icon name="close" size={13} />
          </button>
        </div>
      ) : null}
      {backgroundCommands.length > 0 ? (
        <ChatBackgroundCommands
          commands={backgroundCommands}
          onKill={(commandId) => onKillBackgroundCommand?.(commandId)}
          onDismiss={(commandId) => onDismissBackgroundCommand?.(commandId)}
          onCancelTurn={onCancel}
        />
      ) : null}
      {slash ? (
        <div
          className="file-mention slash-menu"
          role="listbox"
          aria-label="Slash commands"
          data-testid="slash-command-popover"
        >
          <div className="file-mention__head">
            <span>Commands</span>
            <span className="file-mention__hint">
              {slash.query ? `/${slash.query}` : '↑↓ navigate · Enter run'}
            </span>
          </div>
          <div className="file-mention__list">
            {filteredSlashCommands.length > 0 ? (
              filteredSlashCommands.map((item, index) => (
                <button
                  key={`${item.source}:${item.name}`}
                  type="button"
                  role="option"
                  aria-selected={index === activeSlashIndex}
                  data-testid={`slash-command-item-${item.name}`}
                  className={`file-mention__item slash-menu__item ${index === activeSlashIndex ? 'is-active' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setSlashIndex(index)}
                  onClick={() => selectSlashCommand(item)}
                >
                  <span className="slash-menu__name">/{item.name}</span>
                  <span className="slash-menu__desc">{item.description}</span>
                  {item.inputHint ? (
                    <span className="slash-menu__hint">{item.inputHint}</span>
                  ) : null}
                  <span className={`slash-menu__badge slash-menu__badge--${item.source}`}>
                    {item.source === 'agent' ? 'Agent' : 'App'}
                  </span>
                </button>
              ))
            ) : (
              <div className="file-mention__empty">No matching commands</div>
            )}
          </div>
        </div>
      ) : null}
      {mention && !slash ? (
        <div
          className="file-mention"
          role="listbox"
          aria-label="Project files"
          data-testid="file-mention-popover"
        >
          <div className="file-mention__head">
            <span>Mention file</span>
            <span className="file-mention__hint">
              {filesLoading ? 'Loading…' : mention.query ? `@${mention.query}` : 'Type to filter'}
            </span>
          </div>
          <div className="file-mention__list">
            {filteredFiles.length > 0 ? (
              filteredFiles.map((path, index) => (
                <button
                  key={path}
                  type="button"
                  role="option"
                  aria-selected={index === activeMentionIndex}
                  data-testid="file-mention-item"
                  className={`file-mention__item ${index === activeMentionIndex ? 'is-active' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setMentionIndex(index)}
                  onClick={() => insertMentionFile(path)}
                >
                  <Icon name="file" size={13} />
                  <span className="file-mention__path">{path}</span>
                </button>
              ))
            ) : (
              <div className="file-mention__empty">
                {filesLoading ? 'Loading project files…' : 'No matching files'}
              </div>
            )}
          </div>
        </div>
      ) : null}
      {showUpperDock ? (
        <div className="chat-upper-dock" data-testid="chat-upper-dock">
          {showTasksDock && onToggleTasks ? (
            <ChatTasksDock
              plan={plan}
              expanded={tasksExpanded}
              embedded
              onToggle={onToggleTasks}
            />
          ) : null}
          {queued.length > 0 ? (
            <div
              className={`chat-queue-dock ${showTasksDock ? 'has-divider' : ''}`}
              data-testid="queued-messages"
              aria-label="Queued messages"
            >
              <div className="chat-queue-dock__head">
                <button
                  type="button"
                  className="chat-queue-dock__toggle"
                  aria-expanded={queueExpanded}
                  onClick={() => setQueueExpanded((prev) => !prev)}
                >
                  <span className="chat-queue-dock__title">Queued</span>
                  {queued.length > 1 ? (
                    <span className="chat-queue-dock__count">{queued.length}</span>
                  ) : null}
                  <Icon
                    name={queueExpanded ? 'chevronUp' : 'chevronDown'}
                    size={12}
                    className="chat-queue-dock__chevron"
                  />
                </button>
                {queued.length > 1 && onClearQueued ? (
                  <button
                    type="button"
                    className="chat-queue__clear"
                    onClick={onClearQueued}
                  >
                    Clear all
                  </button>
                ) : null}
              </div>
              {queueExpanded ? (
                <div className="chat-queue-dock__list">
                  {queued.map((message, index) => (
                    <div
                      className="chat-queue-dock__row"
                      data-testid="queued-message"
                      key={`${index}:${message}`}
                    >
                      <Icon name="queueList" size={13} className="chat-queue-dock__icon" />
                      <span className="chat-queue-dock__preview" title={message}>
                        {previewQueued(message)}
                      </span>
                      <div className="chat-queue-dock__actions">
                        {onEditQueued ? (
                          <button
                            type="button"
                            className="chat-queue__action"
                            title="Edit queued message"
                            aria-label="Edit queued message"
                            onClick={() => onEditQueued(index)}
                          >
                            Edit
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="chat-queue__remove"
                          title="Remove queued message"
                          aria-label="Remove queued message"
                          onClick={() => onRemoveQueued(index)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div
        className={`chat-composer__box ${dragOver ? 'is-drag-over' : ''} ${showUpperDock ? 'has-upper-dock' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          data-testid="composer-image-input"
          onChange={(event) => {
            const selected = event.target.files ? Array.from(event.target.files) : []
            event.target.value = ''
            void addImageFiles(selected)
          }}
        />
        {images.length > 0 ? (
          <div className="chat-composer__images" data-testid="composer-image-list">
            {images.map((img, index) => (
              <div
                key={img.id}
                className="chat-composer__image-card"
                data-testid="composer-image-item"
              >
                <img src={img.dataUrl} alt={img.label ?? `Image #${index + 1}`} />
                <span className="chat-composer__image-badge">#{index + 1}</span>
                <button
                  type="button"
                  className="chat-composer__image-remove"
                  aria-label={`Remove image #${index + 1}`}
                  title="Remove image"
                  onClick={() => removeImage(img.id)}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onSelect={syncMentionFromCaret}
          onBlur={() => {
            setMention(null)
            setSlash(null)
          }}
          placeholder={placeholderFor(state, agentName, sending)}
          rows={1}
          disabled={!canType}
          aria-label={`Message ${agentName}`}
        />
        <div className="chat-composer__bar">
          <div className="chat-composer__bar-left">
            <div className="chat-composer__plus-wrap" ref={plusWrapRef}>
              <button
                type="button"
                className={`chat-composer__icon-btn chat-composer__plus-btn ${plusMenuOpen ? 'is-open' : ''}`}
                data-testid="composer-plus-btn"
                aria-label="Add context"
                aria-haspopup="menu"
                aria-expanded={plusMenuOpen}
                title="Add context (image, file, console, role)"
                disabled={!canType && !attachingConsole}
                onClick={() => setPlusMenuOpen((open) => !open)}
              >
                <Icon name="plus" size={16} />
              </button>
              {plusMenuOpen ? (
                <div
                  className="chat-composer__plus-menu"
                  role="menu"
                  aria-label="Add context"
                  data-testid="composer-plus-menu"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-composer__plus-item"
                    disabled={!canType}
                    onClick={() => {
                      setPlusMenuOpen(false)
                      fileInputRef.current?.click()
                    }}
                  >
                    <Icon name="camera" size={13} />
                    <span>Attach image…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-composer__plus-item"
                    disabled={!canType || !projectId}
                    onClick={() => {
                      setPlusMenuOpen(false)
                      handleMentionButton()
                    }}
                  >
                    <Icon name="file" size={13} />
                    <span>Mention file (@)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-composer__plus-item"
                    disabled={!canType || attachingConsole}
                    onClick={() => {
                      setPlusMenuOpen(false)
                      void handleAttachConsole()
                    }}
                  >
                    <Icon name="terminal" size={13} />
                    <span>{attachingConsole ? 'Reading console…' : 'Attach Studio console'}</span>
                  </button>
                  {guidance ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="chat-composer__plus-item"
                      disabled={!canType}
                      onClick={() => {
                        setPlusMenuOpen(false)
                        handleGuidanceShortcut()
                      }}
                    >
                      <Icon name="sparkles" size={13} />
                      <span>Insert AGENTS.md guidance</span>
                    </button>
                  ) : null}
                  {roles.length > 0 && onSelectRole ? (
                    <>
                      <div className="chat-composer__plus-sep" role="separator" />
                      <div className="chat-composer__plus-heading">Specialist role</div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!selectedRoleId}
                        className="chat-composer__plus-item"
                        onClick={() => {
                          setPlusMenuOpen(false)
                          onSelectRole(null)
                        }}
                      >
                        <Icon name="sparkles" size={13} />
                        <span className="chat-composer__plus-item-label">General</span>
                        {!selectedRoleId ? <Icon name="check" size={12} /> : null}
                      </button>
                      {roles.map((role) => {
                        const active = role.id === selectedRoleId
                        return (
                          <button
                            key={role.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className="chat-composer__plus-item"
                            title={role.shortDescription}
                            onClick={() => {
                              setPlusMenuOpen(false)
                              onSelectRole(role.id)
                            }}
                          >
                            <Icon name="sparkles" size={13} />
                            <span className="chat-composer__plus-item-label">{role.label}</span>
                            {active ? <Icon name="check" size={12} /> : null}
                          </button>
                        )
                      })}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>

            <ChatPermissionPopover
              mode={permissionMode}
              disabled={permissionBusy}
              onChange={onChangePermissionMode}
            />

            {activeRole && onSelectRole ? (
              <button
                type="button"
                className="chat-composer__role-chip"
                data-testid="composer-active-role"
                title={`${activeRole.shortDescription} — click to clear`}
                onClick={() => onSelectRole(null)}
              >
                <Icon name="sparkles" size={11} />
                <span>{activeRole.label}</span>
                <Icon name="close" size={10} />
              </button>
            ) : null}
          </div>

          <div className="chat-composer__bar-right">
            {hasVisibleAgentControls ? (
              <ChatModelPopover
                agents={agentOptions}
                activeAgentId={newChatAgentId}
                modelId={newChatModelId}
                effort={newChatEffort}
                projectId={projectId}
                sessionAgentId={sessionAgentId}
                sessionLocked={sessionLocked}
                featureAgentConfig={featureAgentConfig}
                configOptions={configOptions}
                configBusyId={configBusyId}
                onConfigChange={onConfigChange}
                onSwitchSessionAgent={onSwitchSessionAgent}
                onSelectAgent={onSelectAgent}
                onSetFeatureAgent={onSetFeatureAgent}
              />
            ) : null}

            <ChatContextPopover
              usage={usage}
              usageDisplay={usageDisplay}
              contextMeter={contextMeter}
            />

            {state === 'running' ? (
              <>
                {canQueue ? (
                  <button
                    type="button"
                    className="chat-composer__submit chat-composer__submit--queue"
                    aria-label="Queue"
                    title="Queue follow-up message"
                    onClick={handleQueue}
                  >
                    <Icon name="arrowUp" size={15} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="chat-composer__submit chat-composer__submit--stop"
                  aria-label="Stop"
                  title="Stop agent turn"
                  onClick={onCancel}
                  disabled={stopping}
                >
                  <Icon name="stop" size={12} />
                </button>
              </>
            ) : state === 'cancelling' ? (
              <button
                type="button"
                className="chat-composer__submit chat-composer__submit--stop"
                aria-label="Cancelling"
                title="Cancelling…"
                disabled
              >
                <Icon name="stop" size={12} />
              </button>
            ) : sending || state === 'starting' ? (
              <>
                {canQueue ? (
                  <button
                    type="button"
                    className="chat-composer__submit chat-composer__submit--queue"
                    aria-label="Queue"
                    title="Queue follow-up message"
                    onClick={handleQueue}
                  >
                    <Icon name="arrowUp" size={15} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="chat-composer__submit chat-composer__submit--stop"
                  aria-label="Starting"
                  title="Starting agent…"
                  disabled
                >
                  <Icon name="refresh" size={14} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="chat-composer__submit"
                aria-label="Send"
                title="Send message (Enter)"
                onClick={() => void handleSend()}
                disabled={!canSend}
              >
                <Icon name="arrowUp" size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      {inlineStatus ? (
        <div className="chat-composer__hint" role="status">
          {inlineStatus}
        </div>
      ) : null}
    </div>
  )
})
