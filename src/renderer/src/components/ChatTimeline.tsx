import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentMessagePart,
  ChangeFileEntry,
  ChangesPart,
  ChatImageAttachment,
  ChatSessionState,
  ErrorPart,
  PermissionPart,
  StudioCockpitStatus,
  ThinkingPart,
  TimelinePart,
  ToolCallPart,
  UserMessagePart
} from '@shared/contracts'
import { FileTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'
import { MarkdownMessage, type ChatMediaLightboxItem } from './MarkdownMessage'
import { StatusPill } from './StatusPill'
import { extractClipboardImages, MAX_CHAT_IMAGES, normalizeImageFile } from '../lib/chatImages'
import { extractToolTargetSummary, parseWorkspaceFileHref } from '../lib/chatRichContent'
import { formatRelativeTime } from '../lib/format'
import { computeNextRevealLength, copyTextToClipboard } from '../lib/streamText'
import { pushToast } from '../lib/toast'
import {
  getStudioCache,
  patchStudioCache,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
import {
  isAllowPermissionOption,
  toolIconName,
  toolKindLabel,
  toolStatusLabel,
  toolStatusTone
} from '../lib/chat'

interface ChatTimelineProps {
  parts: TimelinePart[]
  agentName: string
  projectPath: string | null
  projectId: string | null
  sessionState: ChatSessionState
  sending?: boolean
  rewinding?: boolean
  optimisticPhase?: 'creating' | 'connecting' | 'sending' | null
  liveStreamPartIds?: ReadonlySet<string>
  onStreamTick?: () => void
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string | null) => void
  changeErrors: Record<string, string>
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenChangeDiff?: (sessionId: string, partId: string, filePath: string) => void
  onRewindAndResend: (input: {
    partId: string
    newText: string
    images?: ChatImageAttachment[]
    rollbackChanges: boolean
  }) => Promise<boolean>
  onRetryMessage: (text: string) => void
}

function mergeStudioStatus(projectId: string, status: StudioCockpitStatus): void {
  const current = getStudioCache(projectId)
  const selectedStudioId =
    current.selectedStudioId &&
    status.studios.some((studio) => studio.id === current.selectedStudioId)
      ? current.selectedStudioId
      : (status.studios[0]?.id ?? null)
  patchStudioCache(projectId, { status, selectedStudioId })
}

interface PermissionScopeBadge {
  key: 'session' | 'once'
  label: string
}

function permissionScope(kind: string): PermissionScopeBadge | null {
  if (kind === 'allow_always') {
    return { key: 'session', label: 'Session' }
  }
  if (kind === 'allow_once') {
    return { key: 'once', label: 'Once' }
  }
  return null
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function useCopyFeedback(text: string): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])
  const copy = (): void => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        return
      }
      setCopied(true)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setCopied(false)
      }, 1500)
    })
  }
  return { copied, copy }
}

interface RollbackSummary {
  fileCount: number
  turnCount: number
  hasUnavailableBaseline: boolean
}

const UserMessage = memo(function UserMessage({
  part,
  isOptimistic,
  canEdit,
  canRetry,
  isEditing,
  rewinding,
  rollbackSummary,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onRetryMessage,
  onPreviewImage
}: {
  part: UserMessagePart
  isOptimistic: boolean
  canEdit: boolean
  canRetry: boolean
  isEditing: boolean
  rewinding: boolean
  rollbackSummary: RollbackSummary
  onStartEdit: (partId: string) => void
  onCancelEdit: () => void
  onSubmitEdit: (input: {
    partId: string
    newText: string
    images?: ChatImageAttachment[]
    rollbackChanges: boolean
  }) => Promise<boolean>
  onRetryMessage: (text: string) => void
  onPreviewImage: (image: ChatImageAttachment, label: string) => void
}) {
  const hasPlaybookMeta = Boolean(part.roleLabel || part.playbookChapters?.length)
  const { copied, copy } = useCopyFeedback(part.text)
  const [editText, setEditText] = useState(part.text)
  const [editImages, setEditImages] = useState<ChatImageAttachment[]>(part.images ?? [])
  const [rollbackChanges, setRollbackChanges] = useState(rollbackSummary.fileCount > 0)
  const editAreaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (isEditing) {
      setEditText(part.text)
      setEditImages(part.images ?? [])
      setRollbackChanges(rollbackSummary.fileCount > 0)
      requestAnimationFrame(() => {
        const el = editAreaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      })
    }
  }, [isEditing, part.images, part.text, rollbackSummary.fileCount])

  useLayoutEffect(() => {
    if (!isEditing) return
    const el = editAreaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [editText, isEditing])

  async function handleEditPaste(
    event: React.ClipboardEvent<HTMLTextAreaElement>
  ): Promise<void> {
    const pasted = extractClipboardImages(event.clipboardData)
    if (pasted.length === 0) return
    const hasText = Boolean(event.clipboardData?.getData('text/plain'))
    if (!hasText) event.preventDefault()
    const available = MAX_CHAT_IMAGES - editImages.length
    if (available <= 0) {
      pushToast({ message: `Up to ${MAX_CHAT_IMAGES} images allowed.`, tone: 'warning' })
      return
    }
    const added: ChatImageAttachment[] = []
    for (const file of pasted.slice(0, available)) {
      try {
        added.push(await normalizeImageFile(file))
      } catch (err) {
        pushToast({
          message: err instanceof Error ? err.message : 'Could not attach image.',
          tone: 'danger'
        })
      }
    }
    if (added.length > 0) {
      setEditImages((prev) => [...prev, ...added].slice(0, MAX_CHAT_IMAGES))
    }
  }

  async function submitEdit(): Promise<void> {
    const trimmed = editText.trim()
    if ((!trimmed && editImages.length === 0) || rewinding) return
    const ok = await onSubmitEdit({
      partId: part.id,
      newText: trimmed,
      images: editImages.length > 0 ? editImages : undefined,
      rollbackChanges: rollbackSummary.fileCount > 0 ? rollbackChanges : false
    })
    if (ok) {
      onCancelEdit()
    }
  }

  if (isEditing) {
    return (
      <div className="chat-msg chat-msg--user chat-msg--editing" data-testid="chat-msg-edit">
        <div className="chat-msg-edit">
          {editImages.length > 0 ? (
            <div className="chat-composer__images">
              {editImages.map((img, index) => (
                <div key={img.id} className="chat-composer__image-card">
                  <img src={img.dataUrl} alt={img.label ?? `Image #${index + 1}`} />
                  <span className="chat-composer__image-badge">#{index + 1}</span>
                  <button
                    type="button"
                    className="chat-composer__image-remove"
                    aria-label={`Remove image #${index + 1}`}
                    onClick={() =>
                      setEditImages((prev) => prev.filter((item) => item.id !== img.id))
                    }
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <textarea
            ref={editAreaRef}
            className="chat-msg-edit__input"
            data-testid="chat-msg-edit-input"
            value={editText}
            disabled={rewinding}
            rows={2}
            aria-label="Edit message"
            onChange={(event) => setEditText(event.target.value)}
            onPaste={(event) => void handleEditPaste(event)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onCancelEdit()
                return
              }
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void submitEdit()
              }
            }}
          />
          {rollbackSummary.fileCount > 0 || rollbackSummary.hasUnavailableBaseline ? (
            <div className="chat-msg-edit__rollback">
              {rollbackSummary.fileCount > 0 ? (
                <label className="chat-msg-edit__checkbox">
                  <input
                    type="checkbox"
                    data-testid="chat-edit-rollback-checkbox"
                    checked={rollbackChanges}
                    disabled={rewinding}
                    onChange={(event) => setRollbackChanges(event.target.checked)}
                  />
                  <span>
                    Roll back file changes ({rollbackSummary.fileCount} file
                    {rollbackSummary.fileCount === 1 ? '' : 's'} from {rollbackSummary.turnCount}{' '}
                    turn{rollbackSummary.turnCount === 1 ? '' : 's'})
                  </span>
                </label>
              ) : null}
              {rollbackSummary.hasUnavailableBaseline ? (
                <span className="chat-msg-edit__note">
                  Some older already-accepted turns have no saved baseline.
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="chat-msg-edit__footer">
            <span className="chat-msg-edit__hint">
              Rewinds chat to this message and restarts.
            </span>
            <div className="chat-msg-edit__actions">
              <button
                type="button"
                className="btn btn--ghost btn--small"
                disabled={rewinding}
                onClick={onCancelEdit}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary btn--small"
                data-testid="chat-edit-submit"
                disabled={rewinding || (!editText.trim() && editImages.length === 0)}
                onClick={() => void submitEdit()}
              >
                {rewinding ? 'Restarting…' : 'Save & Restart'}
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={`chat-msg chat-msg--user ${isOptimistic ? 'chat-msg--optimistic' : ''}`}>
      <div className="chat-msg__stack">
        {hasPlaybookMeta ? (
          <div className="chat-turn-badges" data-testid="turn-playbook-badges">
            {part.roleLabel ? (
              <span className="chat-turn-badge chat-turn-badge--role">{part.roleLabel}</span>
            ) : null}
            {part.playbookChapters?.map((chapterTitle) => (
              <span key={chapterTitle} className="chat-turn-badge">
                {chapterTitle}
              </span>
            ))}
          </div>
        ) : null}
        <div className="chat-msg__bubble">
          {part.images && part.images.length > 0 ? (
            <div className="chat-msg__images" data-testid="user-message-images">
              {part.images.map((img, index) => (
                <button
                  key={img.id}
                  type="button"
                  className="chat-msg__image-btn"
                  title={img.label ?? `Image #${index + 1}`}
                  onClick={() => onPreviewImage(img, img.label ?? `Image #${index + 1}`)}
                >
                  <img src={img.dataUrl} alt={img.label ?? `Image #${index + 1}`} />
                  <span className="chat-composer__image-badge">#{index + 1}</span>
                </button>
              ))}
            </div>
          ) : null}
          {part.text ? <div className="chat-msg__text">{part.text}</div> : null}
        </div>
        <div className="chat-msg__actions">
          <button
            type="button"
            className={`chat-msg__action ${copied ? 'is-copied' : ''}`}
            onClick={copy}
            aria-label={copied ? 'Message copied' : 'Copy message'}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          {canEdit && !isOptimistic ? (
            <button
              type="button"
              className="chat-msg__action"
              onClick={() => onStartEdit(part.id)}
            >
              Edit
            </button>
          ) : null}
          {canRetry ? (
            <button
              type="button"
              className="chat-msg__action"
              onClick={() => onRetryMessage(part.text)}
            >
              Retry
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
})

const AgentMessage = memo(function AgentMessage({
  part,
  projectId,
  projectPath,
  isLiveCreated,
  isTurnActive,
  isTailPart,
  isCancelling,
  onStreamTick,
  onOpenCodeFile,
  onOpenMediaLightbox,
  onRegenerate
}: {
  part: AgentMessagePart
  projectId: string | null
  projectPath: string | null
  isLiveCreated: boolean
  isTurnActive: boolean
  isTailPart: boolean
  isCancelling: boolean
  onStreamTick?: () => void
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenMediaLightbox: (item: ChatMediaLightboxItem) => void
  onRegenerate?: () => void
}) {
  const [displayedLen, setDisplayedLen] = useState<number>(() =>
    isLiveCreated && !prefersReducedMotion() ? 0 : part.text.length
  )
  const textRef = useRef(part.text)
  textRef.current = part.text
  const displayedLenRef = useRef(displayedLen)
  displayedLenRef.current = displayedLen
  const onStreamTickRef = useRef(onStreamTick)
  onStreamTickRef.current = onStreamTick
  const rafRef = useRef<number | null>(null)
  const lastFrameRef = useRef<number>(0)
  const { copied, copy } = useCopyFeedback(part.text)

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [])

  useLayoutEffect(() => {
    if (isLiveCreated) {
      onStreamTickRef.current?.()
    }
  }, [displayedLen, isLiveCreated])

  useEffect(() => {
    const snapImmediate =
      !isLiveCreated ||
      isCancelling ||
      prefersReducedMotion() ||
      (typeof document !== 'undefined' && document.hidden)
    if (snapImmediate) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      if (displayedLenRef.current !== part.text.length) {
        displayedLenRef.current = part.text.length
        setDisplayedLen(part.text.length)
      }
      return
    }

    if (part.text.length < displayedLenRef.current) {
      displayedLenRef.current = part.text.length
      setDisplayedLen(part.text.length)
      return
    }

    if (part.text.length <= displayedLenRef.current || rafRef.current !== null) {
      return
    }

    lastFrameRef.current = performance.now()
    const step = (now: number): void => {
      const target = textRef.current
      if (typeof document !== 'undefined' && document.hidden) {
        displayedLenRef.current = target.length
        setDisplayedLen(target.length)
        rafRef.current = null
        return
      }
      const dt = now - lastFrameRef.current
      lastFrameRef.current = now
      const next = computeNextRevealLength(target, displayedLenRef.current, dt)
      displayedLenRef.current = next
      setDisplayedLen(next)
      if (next < target.length) {
        rafRef.current = requestAnimationFrame(step)
      } else {
        rafRef.current = null
      }
    }
    rafRef.current = requestAnimationFrame(step)
  }, [part.text, isCancelling, isLiveCreated])

  const displayedText =
    displayedLen >= part.text.length ? part.text : part.text.slice(0, displayedLen)
  const isRevealing = displayedLen < part.text.length
  const isActivelyStreaming = isRevealing || (isTurnActive && isTailPart)

  const hasImages = Boolean(part.images && part.images.length > 0)

  return (
    <div className="chat-msg chat-msg--agent">
      <div className={`chat-msg__body ${isActivelyStreaming ? 'is-streaming' : ''}`}>
        {displayedText.length > 0 ? (
          <MarkdownMessage
            text={displayedText}
            streaming={isRevealing}
            projectId={projectId}
            projectPath={projectPath}
            onOpenCodeFile={onOpenCodeFile}
            onOpenMediaLightbox={onOpenMediaLightbox}
          />
        ) : !hasImages ? (
          <span className="chat-stream-caret" aria-hidden="true" />
        ) : null}
        {hasImages ? (
          <div className="chat-agent-images" data-testid="agent-message-images">
            {part.images!.map((img, idx) => {
              const label = img.label?.trim() || `Image #${idx + 1}`
              return (
                <span key={img.id} className="chat-media-card chat-media-image">
                  <button
                    type="button"
                    className="chat-media-image__btn"
                    title={`Preview ${label}`}
                    onClick={() => onOpenMediaLightbox({ kind: 'image', src: img.dataUrl, label })}
                  >
                    <img src={img.dataUrl} alt={label} />
                  </button>
                </span>
              )
            })}
          </div>
        ) : null}
        {!isActivelyStreaming && (displayedText.length > 0 || hasImages) ? (
          <div className="chat-msg__footer">
            {displayedText.length > 0 ? (
              <button
                type="button"
                className={`chat-msg__action chat-msg__copy-btn ${copied ? 'is-copied' : ''}`}
                onClick={copy}
                aria-label={copied ? 'Response copied' : 'Copy response'}
              >
                <Icon name={copied ? 'check' : 'file'} size={11} />
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            ) : null}
            {onRegenerate ? (
              <button
                type="button"
                className="chat-msg__action chat-msg__copy-btn"
                onClick={onRegenerate}
                aria-label="Regenerate response"
              >
                <Icon name="refresh" size={11} />
                <span>Retry</span>
              </button>
            ) : null}
            <span
              className="chat-msg__time"
              title={new Date(part.createdAt).toLocaleString()}
            >
              {formatRelativeTime(part.createdAt)}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  )
})

const ThinkingCard = memo(function ThinkingCard({
  part,
  isLive
}: {
  part: ThinkingPart
  isLive: boolean
}) {
  const [open, setOpen] = useState(isLive)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [thoughtSeconds, setThoughtSeconds] = useState<number | null>(null)
  const userToggledRef = useRef(false)
  const wasLiveRef = useRef(isLive)
  const startedAtRef = useRef<number | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isLive) {
      if (startedAtRef.current === null) {
        startedAtRef.current = Date.now()
      }
      if (!userToggledRef.current) {
        setOpen(true)
      }
      const interval = window.setInterval(() => {
        if (startedAtRef.current !== null) {
          setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000))
        }
      }, 1000)
      wasLiveRef.current = true
      return () => window.clearInterval(interval)
    }

    if (wasLiveRef.current) {
      wasLiveRef.current = false
      if (startedAtRef.current !== null) {
        const secs = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
        setThoughtSeconds(secs)
      }
      if (!userToggledRef.current) {
        setOpen(false)
      }
    }
    return undefined
  }, [isLive])

  useEffect(() => {
    if (isLive && open && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    }
  }, [isLive, open, part.text])

  const preview = part.text.replace(/\s+/g, ' ').trim()
  const snippet = preview.length > 96 ? `…${preview.slice(-95)}` : preview
  const label = isLive
    ? 'Thinking…'
    : thoughtSeconds !== null
      ? `Thought for ${thoughtSeconds}s`
      : 'Reasoning'

  return (
    <details
      className={`chat-thinking ${isLive ? 'is-live' : ''}`}
      open={open}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open
        if (nextOpen !== open) {
          userToggledRef.current = true
          setOpen(nextOpen)
        }
      }}
    >
      <summary>
        <Icon name="chevronRight" size={12} className="chat-thinking__chevron" />
        {isLive ? <span className="chat-thinking__pulse" aria-hidden="true" /> : null}
        <span className="chat-thinking__label">{label}</span>
        {isLive && elapsedSec >= 1 ? (
          <span className="chat-thinking__elapsed">{elapsedSec}s</span>
        ) : null}
        {!open && snippet ? <span className="chat-thinking__preview">{snippet}</span> : null}
      </summary>
      <div className="chat-thinking__body" ref={bodyRef}>
        {part.text}
      </div>
    </details>
  )
})

const ChatActivityIndicator = memo(function ChatActivityIndicator({
  label
}: {
  label: string
}) {
  const [elapsedSec, setElapsedSec] = useState(0)
  useEffect(() => {
    const start = Date.now()
    setElapsedSec(0)
    const interval = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => window.clearInterval(interval)
  }, [label])

  return (
    <div className="chat-activity" role="status" aria-live="polite" data-testid="chat-activity">
      <div className="chat-activity__body">
        <span className="chat-activity__dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="chat-activity__label">{label}</span>
        {elapsedSec >= 2 ? (
          <span className="chat-activity__elapsed">{elapsedSec}s</span>
        ) : null}
      </div>
    </div>
  )
})

const ToolCallStep = memo(function ToolCallStep({
  part,
  projectPath,
  onOpenCodeFile,
  onOpenMediaLightbox
}: {
  part: ToolCallPart
  projectPath: string | null
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenMediaLightbox: (item: ChatMediaLightboxItem) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const isRunning = part.status === 'in_progress' || part.status === 'pending'

  useEffect(() => {
    if (!isRunning) {
      return undefined
    }
    const start = Date.now()
    setElapsedSec(0)
    const interval = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => window.clearInterval(interval)
  }, [isRunning, part.id])

  const target = useMemo(
    () =>
      extractToolTargetSummary({
        toolName: part.toolName,
        title: part.title,
        locations: part.locations,
        rawInputPreview: part.rawInputPreview
      }),
    [part.locations, part.rawInputPreview, part.title, part.toolName]
  )

  const parsedTargetFile = useMemo(() => {
    if (!target.filePath || !onOpenCodeFile) {
      return null
    }
    return parseWorkspaceFileHref(target.primary ?? target.filePath, projectPath)
  }, [onOpenCodeFile, projectPath, target.filePath, target.primary])

  const hasDetails = Boolean(
    part.rawInputPreview || part.rawOutputPreview || part.contentText || part.locations.length
  )
  const tone = toolStatusTone(part.status)
  const targetAlreadyInTitle = Boolean(
    target.primary && part.title.toLowerCase().includes(target.primary.toLowerCase())
  )

  return (
    <div
      className={`chat-tool chat-tool--${tone} ${part.status === 'in_progress' ? 'is-running' : ''}`}
    >
      <div className="chat-tool__row">
        <span className={`chat-tool__node chat-tool__node--${tone}`} aria-hidden="true">
          {isRunning ? (
            <span className="chat-tool__spinner" />
          ) : part.status === 'failed' ? (
            <Icon name="alert" size={10} />
          ) : part.status === 'completed' ? (
            <Icon name="check" size={10} />
          ) : (
            <span className="chat-tool__dot" />
          )}
        </span>

        <span className="chat-tool__lead-icon" aria-hidden="true">
          {target.filePath ? (
            <FileTypeIcon path={target.filePath} size={13} />
          ) : (
            <Icon name={toolIconName(part.toolKind)} size={13} />
          )}
        </span>

        <span className="chat-tool__title" title={`${toolKindLabel(part.toolKind)}: ${part.title}`}>
          {part.title}
        </span>

        {!targetAlreadyInTitle && target.primary ? (
          parsedTargetFile && onOpenCodeFile ? (
            <button
              type="button"
              className="chat-tool__target chat-tool__target--link"
              title={`Open ${parsedTargetFile.relativePath}`}
              onClick={() => onOpenCodeFile(parsedTargetFile.relativePath, parsedTargetFile.line)}
            >
              {target.primary}
            </button>
          ) : (
            <span className="chat-tool__target" title={target.primary}>
              {target.primary}
            </span>
          )
        ) : null}

        <span className="chat-tool__right">
          {isRunning && elapsedSec >= 1 ? (
            <span className="chat-tool__elapsed">{elapsedSec}s</span>
          ) : null}
          <span className={`chat-tool__status chat-tool__status--${tone}`}>
            {toolStatusLabel(part.status)}
          </span>
          {hasDetails ? (
            <button
              type="button"
              className="chat-tool__details-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? 'Hide tool details' : 'Show tool details'}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
            </button>
          ) : null}
        </span>
      </div>

      {part.images && part.images.length > 0 ? (
        <div className="chat-tool__images" data-testid="tool-call-images">
          {part.images.map((img, idx) => {
            const label = img.label?.trim() || `${part.title} #${idx + 1}`
            return (
              <span key={img.id} className="chat-media-card chat-media-image">
                <button
                  type="button"
                  className="chat-media-image__btn"
                  title={`Preview ${label}`}
                  onClick={() => onOpenMediaLightbox({ kind: 'image', src: img.dataUrl, label })}
                >
                  <img src={img.dataUrl} alt={label} />
                </button>
              </span>
            )
          })}
        </div>
      ) : null}

      {hasDetails && expanded ? (
        <div className="chat-tool__details-body">
          {part.locations.length > 0 ? (
            <div className="chat-tool__locations">
              {part.locations.map((location, index) => {
                const parsedLoc = onOpenCodeFile
                  ? parseWorkspaceFileHref(location, projectPath)
                  : null
                return parsedLoc && onOpenCodeFile ? (
                  <button
                    key={`${location}:${index}`}
                    type="button"
                    className="chat-file-link"
                    onClick={() => onOpenCodeFile(parsedLoc.relativePath, parsedLoc.line)}
                  >
                    <FileTypeIcon path={parsedLoc.relativePath} size={12} />
                    <span>{location}</span>
                  </button>
                ) : (
                  <code key={`${location}:${index}`}>{location}</code>
                )
              })}
            </div>
          ) : null}
          {part.rawInputPreview ? (
            <div className="chat-tool__block">
              <span className="chat-tool__block-label">Input</span>
              <pre>{part.rawInputPreview}</pre>
            </div>
          ) : null}
          {part.contentText ? (
            <div className="chat-tool__block">
              <span className="chat-tool__block-label">Output</span>
              <pre>{part.contentText}</pre>
            </div>
          ) : null}
          {part.rawOutputPreview ? (
            <div className="chat-tool__block">
              <span className="chat-tool__block-label">Raw output</span>
              <pre>{part.rawOutputPreview}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

const TOOL_CHAIN_COLLAPSE_THRESHOLD = 6

const ToolChain = memo(function ToolChain({
  parts,
  projectPath,
  onOpenCodeFile,
  onOpenMediaLightbox
}: {
  parts: ToolCallPart[]
  projectPath: string | null
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenMediaLightbox: (item: ChatMediaLightboxItem) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const hasRunning = parts.some(
    (item) => item.status === 'in_progress' || item.status === 'pending'
  )
  const shouldCollapse =
    !hasRunning && parts.length >= TOOL_CHAIN_COLLAPSE_THRESHOLD && !expanded
  const visibleParts = shouldCollapse ? parts.slice(-2) : parts
  const hiddenCount = parts.length - visibleParts.length

  return (
    <div className="chat-tool-chain" data-testid="chat-tool-chain">
      {shouldCollapse ? (
        <button
          type="button"
          className="chat-tool-chain__toggle"
          onClick={() => setExpanded(true)}
        >
          <Icon name="chevronRight" size={12} />
          <span>
            {parts.length} tool calls · Show {hiddenCount} earlier
          </span>
        </button>
      ) : !hasRunning && parts.length >= TOOL_CHAIN_COLLAPSE_THRESHOLD && expanded ? (
        <button
          type="button"
          className="chat-tool-chain__toggle"
          onClick={() => setExpanded(false)}
        >
          <Icon name="chevronDown" size={12} />
          <span>Collapse {parts.length} tool calls</span>
        </button>
      ) : null}
      {visibleParts.map((toolPart) => (
        <ToolCallStep
          key={toolPart.id}
          part={toolPart}
          projectPath={projectPath}
          onOpenCodeFile={onOpenCodeFile}
          onOpenMediaLightbox={onOpenMediaLightbox}
        />
      ))}
    </div>
  )
})

const PermissionCard = memo(function PermissionCard({
  part,
  projectPath,
  pendingPermissionId,
  onRespondPermission
}: {
  part: PermissionPart
  projectPath: string | null
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string | null) => void
}) {
  const pending = part.status === 'pending'
  const responding = pendingPermissionId === part.permissionId
  const hasSessionScope = part.options.some((option) => option.kind === 'allow_always')

  return (
    <div className={`chat-permission ${pending ? 'is-pending' : ''}`}>
      <div className="chat-permission__head">
        <div className="chat-permission__icon" aria-hidden="true">
          <Icon
            name={pending ? 'shield' : part.decision === 'allow' ? 'check' : 'alert'}
            size={17}
          />
        </div>
        <div className="chat-permission__titles">
          <div className="chat-permission__eyebrow">
            {pending ? 'Permission required' : 'Permission request'}
          </div>
          <div className="chat-permission__title">{part.title}</div>
        </div>
        {pending ? (
          <StatusPill tone="warning" dot>
            Waiting
          </StatusPill>
        ) : (
          <StatusPill
            tone={
              part.decision === 'allow'
                ? 'success'
                : part.decision === 'reject'
                  ? 'danger'
                  : 'neutral'
            }
          >
            {part.decision === 'allow'
              ? 'Allowed'
              : part.decision === 'reject'
                ? 'Rejected'
                : part.decision === 'cancelled'
                  ? 'Cancelled'
                  : 'Resolved'}
          </StatusPill>
        )}
      </div>

      <div className="chat-permission__context">
        {projectPath ? (
          <div className="chat-permission__context-row">
            <span className="chat-permission__context-label">Working directory</span>
            <code className="chat-permission__cwd" title={projectPath}>
              {projectPath}
            </code>
          </div>
        ) : null}
        <div className="chat-permission__context-row">
          <span className="chat-permission__context-label">Tool scope</span>
          <span className="chat-permission__context-value">
            {hasSessionScope
              ? 'Session-wide option available for this tool call'
              : 'This tool call only'}
          </span>
        </div>
        {part.toolCallId ? (
          <div className="chat-permission__context-row">
            <span className="chat-permission__context-label">Tool call</span>
            <code className="chat-permission__tool-call">{part.toolCallId}</code>
          </div>
        ) : null}
      </div>

      {part.resolvedAt && part.selectedOptionName ? (
        <div className="chat-permission__summary">
          Selected: <strong>{part.selectedOptionName}</strong>
        </div>
      ) : null}

      {pending ? (
        <div className="chat-permission__actions">
          {part.options.map((option) => {
            const allow = isAllowPermissionOption(option.kind)
            const scope = permissionScope(option.kind)
            return (
              <div
                key={option.optionId}
                className={`chat-permission__option ${scope ? `chat-permission__option--${scope.key}` : ''}`}
              >
                <button
                  type="button"
                  className={`btn btn--small ${
                    allow ? 'btn--primary-soft' : 'btn--danger-soft'
                  } ${scope?.key === 'session' ? 'chat-permission__option-button--session' : ''}`}
                  disabled={responding || pendingPermissionId !== null}
                  onClick={() => onRespondPermission(part.permissionId, option.optionId)}
                >
                  {option.name}
                </button>
                {scope ? (
                  <span
                    className={`chat-permission__scope-badge chat-permission__scope-badge--${scope.key}`}
                    title={
                      scope.key === 'session'
                        ? 'Allows this tool for the rest of the session'
                        : 'Allows this tool once'
                    }
                  >
                    {scope.label}
                  </span>
                ) : null}
              </div>
            )
          })}
          <button
            type="button"
            className="btn btn--ghost btn--small chat-permission__cancel"
            disabled={responding || pendingPermissionId !== null}
            onClick={() => onRespondPermission(part.permissionId, null)}
          >
            Cancel
          </button>
        </div>
      ) : null}

      {part.rawInputPreview ? (
        <details className="chat-permission__raw" open={pending}>
          <summary>Request details</summary>
          <pre>{part.rawInputPreview}</pre>
        </details>
      ) : null}
    </div>
  )
})

const ErrorCard = memo(function ErrorCard({
  part,
  retryText,
  onRetryMessage
}: {
  part: ErrorPart
  retryText: string | null
  onRetryMessage: (text: string) => void
}) {
  return (
    <div className="chat-error-part" role="alert">
      <div className="chat-error-part__icon" aria-hidden="true">
        <Icon name="alert" size={17} />
      </div>
      <div className="chat-error-part__body">
        <div className="chat-error-part__title">Agent error</div>
        <p className="chat-error-part__message">{part.message}</p>
        {part.hint ? <p className="chat-error-part__hint">{part.hint}</p> : null}
        {retryText ? (
          <div className="chat-error-part__actions">
            <button
              type="button"
              className="btn btn--secondary btn--small chat-error-part__retry"
              onClick={() => onRetryMessage(retryText)}
            >
              <Icon name="refresh" size={13} />
              Retry last message
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
})

function changeLetter(status: ChangeFileEntry['status']): string {
  if (status === 'added') return 'A'
  if (status === 'deleted') return 'D'
  return 'M'
}

const ChangesCard = memo(function ChangesCard({
  part,
  error,
  onOpenChangeDiff,
  studioReady,
  studioPlaying,
  playtestBusy,
  onRunPlaytest
}: {
  part: ChangesPart
  error: string | undefined
  onOpenChangeDiff?: (sessionId: string, partId: string, filePath: string) => void
  studioReady: boolean
  studioPlaying: boolean
  playtestBusy: boolean
  onRunPlaytest: () => void
}) {
  const pendingCount = part.files.filter((file) => file.decision === 'pending').length
  const additions = part.files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = part.files.reduce((sum, file) => sum + file.deletions, 0)

  return (
    <div className="chat-changes" data-testid="changes-part">
      <div className="chat-changes__head">
        <div className="chat-changes__summary">
          <span
            className={`chat-changes__dot ${
              pendingCount > 0 ? 'chat-changes__dot--pending' : 'chat-changes__dot--accepted'
            }`}
            aria-hidden="true"
          />
          <span className="chat-changes__title">
            {part.files.length} file{part.files.length === 1 ? '' : 's'} changed
          </span>
          <span className="chat-changes__stats">
            <span className="diff-stat diff-stat--add">+{additions}</span>
            <span className="diff-stat diff-stat--del">−{deletions}</span>
          </span>
        </div>
        <div className="chat-changes__actions">
          {studioReady ? (
            <button
              type="button"
              className="btn btn--ghost btn--small chat-changes__playtest"
              data-testid="changes-run-playtest"
              disabled={playtestBusy}
              title={
                studioPlaying
                  ? 'Stop the playtest running in Roblox Studio'
                  : 'Run a playtest in Roblox Studio to try these changes'
              }
              onClick={onRunPlaytest}
            >
              <Icon name={studioPlaying ? 'stop' : 'play'} size={12} />
              {playtestBusy ? 'Working…' : studioPlaying ? 'Stop' : 'Playtest'}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="chat-changes__error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="chat-changes__list">
        {part.files.map((file) => {
          return (
            <div
              className="change-file"
              key={file.path}
              data-testid="change-file"
              data-path={file.path}
            >
              <div className="change-file__row">
                <button
                  type="button"
                  className="change-file__trigger"
                  title={`Open diff: ${file.path}`}
                  onClick={() => onOpenChangeDiff?.(part.sessionId, part.id, file.path)}
                >
                  <span
                    className={`change-file__badge change-file__badge--${file.status}`}
                    aria-label={file.status}
                  >
                    {changeLetter(file.status)}
                  </span>
                  <code className="change-file__path">{file.path}</code>
                  {!file.binary ? (
                    <span className="change-file__stats">
                      <span className="diff-stat diff-stat--add">+{file.additions}</span>
                      <span className="diff-stat diff-stat--del">−{file.deletions}</span>
                    </span>
                  ) : null}
                  {file.decision === 'reverted' ? (
                    <span className="change-file__state">Reverted</span>
                  ) : null}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
})

type RenderGroup =
  | { kind: 'single'; part: TimelinePart; index: number }
  | { kind: 'tool_chain'; parts: ToolCallPart[]; key: string }

function groupTimelineParts(parts: TimelinePart[]): RenderGroup[] {
  const groups: RenderGroup[] = []
  let i = 0
  while (i < parts.length) {
    const part = parts[i]
    if (part.kind === 'tool_call') {
      const chain: ToolCallPart[] = [part]
      let j = i + 1
      while (j < parts.length && parts[j].kind === 'tool_call') {
        chain.push(parts[j] as ToolCallPart)
        j += 1
      }
      groups.push({ kind: 'tool_chain', parts: chain, key: `chain:${chain[0].id}` })
      i = j
      continue
    }
    groups.push({ kind: 'single', part, index: i })
    i += 1
  }
  return groups
}

export const ChatTimeline = memo(function ChatTimeline({
  parts,
  agentName: _agentName,
  projectPath,
  projectId,
  sessionState,
  sending = false,
  rewinding = false,
  optimisticPhase = null,
  liveStreamPartIds,
  onStreamTick,
  pendingPermissionId,
  onRespondPermission,
  changeErrors,
  onOpenCodeFile,
  onOpenChangeDiff,
  onRewindAndResend,
  onRetryMessage
}: ChatTimelineProps) {
  const [editingPartId, setEditingPartId] = useState<string | null>(null)
  const [lightboxMedia, setLightboxMedia] = useState<ChatMediaLightboxItem | null>(null)
  const [lightboxZoomed, setLightboxZoomed] = useState(false)
  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache | null
  }>(() => ({
    projectId: projectId ?? '',
    cache: projectId ? getStudioCache(projectId) : null
  }))
  const [playtestBusy, setPlaytestBusy] = useState(false)
  const playtestBusyRef = useRef(false)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId

  useEffect(() => {
    const id = projectId ?? ''
    playtestBusyRef.current = false
    setPlaytestBusy(false)
    if (!id) {
      setCacheState({ projectId: '', cache: null })
      return
    }
    setCacheState({ projectId: id, cache: getStudioCache(id) })
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
  }, [projectId])

  const studioCache =
    cacheState.projectId === (projectId ?? '')
      ? cacheState.cache
      : projectId
        ? getStudioCache(projectId)
        : null
  const studioStatus = studioCache?.status ?? null
  const activeStudio = studioStatus
    ? (studioStatus.studios.find((studio) => studio.id === studioCache?.selectedStudioId) ??
      studioStatus.studios[0] ??
      null)
    : null
  const studioReady = Boolean(
    studioStatus &&
    studioStatus.mcp.state === 'connected' &&
    studioStatus.mcp.supported &&
    activeStudio
  )
  const studioPlaying = Boolean(activeStudio?.isPlaying)

  async function handleRunPlaytest(): Promise<void> {
    const targetProjectId = projectId
    if (!targetProjectId || !activeStudio || !studioReady || playtestBusyRef.current) {
      return
    }
    const targetStudioId = activeStudio.id
    const isStart = !activeStudio.isPlaying
    playtestBusyRef.current = true
    setPlaytestBusy(true)
    try {
      const result = await window.roblue.studio.setPlay(
        targetProjectId,
        targetStudioId,
        isStart
      )
      if (result.ok && projectIdRef.current === targetProjectId) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // The Studio cockpit surfaces action failures.
    } finally {
      playtestBusyRef.current = false
      if (projectIdRef.current === targetProjectId) {
        setPlaytestBusy(false)
      }
    }
  }

  useEffect(() => {
    if (editingPartId && !parts.some((p) => p.id === editingPartId)) {
      setEditingPartId(null)
    }
  }, [editingPartId, parts])

  useEffect(() => {
    setLightboxZoomed(false)
    if (!lightboxMedia) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setLightboxMedia(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxMedia])

  const renderGroups = useMemo(() => groupTimelineParts(parts), [parts])

  const canRetryMessage = sessionState === 'ready' || sessionState === 'error'
  const canEditMessage =
    !sending &&
    !rewinding &&
    (sessionState === 'ready' || sessionState === 'detached' || sessionState === 'error')
  const isTurnActive =
    sending ||
    sessionState === 'starting' ||
    sessionState === 'running' ||
    sessionState === 'cancelling'
  const isCancelling = sessionState === 'cancelling'
  const lastPart = parts.length > 0 ? parts[parts.length - 1] : null
  const hasPendingPermission = parts.some(
    (part) => part.kind === 'permission' && part.status === 'pending'
  )
  const isLiveThinkingStreaming =
    lastPart?.kind === 'thinking' &&
    sessionState === 'running' &&
    lastPart.text.trim().length > 0
  const showActivity =
    isTurnActive &&
    !hasPendingPermission &&
    !isLiveThinkingStreaming &&
    !(lastPart?.kind === 'agent_message' && sessionState === 'running')
  const activityLabel =
    sessionState === 'cancelling'
      ? 'Stopping…'
      : optimisticPhase === 'creating' ||
          optimisticPhase === 'connecting' ||
          sessionState === 'starting'
        ? 'Starting…'
        : lastPart?.kind === 'tool_call' &&
            (lastPart.status === 'in_progress' || lastPart.status === 'pending')
          ? 'Running tools…'
          : 'Working…'
  const lastUserTexts: Array<string | null> = []
  const lastUserParts: Array<UserMessagePart | null> = []
  let seenUserText: string | null = null
  let seenUserPart: UserMessagePart | null = null
  for (const part of parts) {
    if (part.kind === 'user_message') {
      seenUserText = part.text
      seenUserPart = part
    }
    lastUserTexts.push(seenUserText)
    lastUserParts.push(seenUserPart)
  }

  function computeRollbackSummary(fromIndex: number): RollbackSummary {
    const paths = new Set<string>()
    let turnCount = 0
    let hasUnavailableBaseline = false
    for (let i = fromIndex; i < parts.length; i += 1) {
      const candidate = parts[i]
      if (candidate.kind !== 'changes') {
        continue
      }
      const revertible = candidate.files.filter((file) => file.decision !== 'reverted')
      if (revertible.length === 0) {
        continue
      }
      if (candidate.snapshotDir) {
        turnCount += 1
        for (const file of revertible) {
          paths.add(file.path)
        }
      } else {
        hasUnavailableBaseline = true
      }
    }
    return {
      fileCount: paths.size,
      turnCount,
      hasUnavailableBaseline
    }
  }

  return (
    <div className="chat-parts">
      {renderGroups.map((group) => {
        if (group.kind === 'tool_chain') {
          return (
            <ToolChain
              key={group.key}
              parts={group.parts}
              projectPath={projectPath}
              onOpenCodeFile={onOpenCodeFile}
              onOpenMediaLightbox={setLightboxMedia}
            />
          )
        }
        const { part, index } = group
        const isTailPart = index === parts.length - 1
        switch (part.kind) {
          case 'user_message':
            return (
              <UserMessage
                key={part.id}
                part={part}
                isOptimistic={part.id.startsWith('optimistic-')}
                canEdit={canEditMessage}
                canRetry={canRetryMessage}
                isEditing={editingPartId === part.id}
                rewinding={rewinding}
                rollbackSummary={computeRollbackSummary(index)}
                onStartEdit={setEditingPartId}
                onCancelEdit={() => setEditingPartId(null)}
                onSubmitEdit={onRewindAndResend}
                onRetryMessage={onRetryMessage}
                onPreviewImage={(img, label) =>
                  setLightboxMedia({ kind: 'image', src: img.dataUrl, label })
                }
              />
            )
          case 'agent_message': {
            const prevUser = lastUserParts[index]
            const canRegen =
              canEditMessage &&
              prevUser !== null &&
              !prevUser.id.startsWith('optimistic-') &&
              Boolean(prevUser.text.trim() || prevUser.images?.length)
            return (
              <AgentMessage
                key={part.id}
                part={part}
                projectId={projectId}
                projectPath={projectPath}
                isLiveCreated={liveStreamPartIds?.has(part.id) ?? false}
                isTurnActive={isTurnActive}
                isTailPart={isTailPart}
                isCancelling={isCancelling}
                onStreamTick={onStreamTick}
                onOpenCodeFile={onOpenCodeFile}
                onOpenMediaLightbox={setLightboxMedia}
                onRegenerate={
                  canRegen && prevUser
                    ? () =>
                        void onRewindAndResend({
                          partId: prevUser.id,
                          newText: prevUser.text,
                          images: prevUser.images,
                          rollbackChanges: false
                        })
                    : undefined
                }
              />
            )
          }
          case 'thinking':
            return (
              <ThinkingCard
                key={part.id}
                part={part}
                isLive={isTailPart && sessionState === 'running'}
              />
            )
          case 'plan':
            return null
          case 'permission':
            return (
              <PermissionCard
                key={part.id}
                part={part}
                projectPath={projectPath}
                pendingPermissionId={pendingPermissionId}
                onRespondPermission={onRespondPermission}
              />
            )
          case 'error':
            return (
              <ErrorCard
                key={part.id}
                part={part}
                retryText={canRetryMessage ? (lastUserTexts[index] ?? null) : null}
                onRetryMessage={onRetryMessage}
              />
            )
          case 'changes':
            return (
              <ChangesCard
                key={part.id}
                part={part}
                error={changeErrors[part.id]}
                onOpenChangeDiff={onOpenChangeDiff}
                studioReady={studioReady}
                studioPlaying={studioPlaying}
                playtestBusy={playtestBusy}
                onRunPlaytest={() => void handleRunPlaytest()}
              />
            )
          default:
            return null
        }
      })}
      {showActivity ? <ChatActivityIndicator label={activityLabel} /> : null}
      {lightboxMedia ? (
        <div
          className="chat-image-lightbox chat-media-lightbox"
          data-testid="chat-media-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxMedia.label}
          onClick={() => setLightboxMedia(null)}
        >
          <div className="chat-media-lightbox__bar" onClick={(event) => event.stopPropagation()}>
            <span className="chat-media-lightbox__title" title={lightboxMedia.label}>
              {lightboxMedia.label}
            </span>
            <div className="chat-media-lightbox__actions">
              {lightboxMedia.projectId && lightboxMedia.rawPath ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() =>
                    void window.roblue.chat.revealMedia(
                      lightboxMedia.projectId!,
                      lightboxMedia.rawPath!
                    )
                  }
                >
                  <Icon name="folder" size={12} />
                  Show in Folder
                </button>
              ) : null}
              <button
                type="button"
                className="icon-btn"
                aria-label="Close media preview"
                onClick={() => setLightboxMedia(null)}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          </div>
          <div
            className="chat-media-lightbox__stage"
            onClick={() => setLightboxMedia(null)}
          >
            {lightboxMedia.kind === 'video' ? (
              <video
                src={lightboxMedia.src}
                controls
                autoPlay
                className="chat-media-lightbox__video"
                onClick={(event) => event.stopPropagation()}
              />
            ) : (
              <img
                src={lightboxMedia.src}
                alt={lightboxMedia.label}
                className={lightboxZoomed ? 'is-zoomed' : undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  setLightboxZoomed((prev) => !prev)
                }}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
})
