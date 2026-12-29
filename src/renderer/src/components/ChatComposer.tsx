import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type {
  ChatPermissionMode,
  ChatSessionState,
  FileNode,
  RolePresetSummary
} from '@shared/contracts'
import { Icon } from './Icon'
import { getStudioCache, patchStudioCache } from '../lib/studioCache'

export interface DraftOverride {
  text: string
  nonce: number
}

const draftCache = new Map<string, string>()
const fileListCache = new Map<string, string[]>()
const fileListRequests = new Map<string, Promise<string[]>>()

export function getChatDraft(sessionId: string): string {
  return draftCache.get(sessionId) ?? ''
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
  queued: string[]
  permissionMode: ChatPermissionMode
  permissionBusy?: boolean
  roles?: RolePresetSummary[]
  selectedRoleId?: string | null
  onSelectRole?: (roleId: string | null) => void
  onChangePermissionMode: (mode: ChatPermissionMode) => void
  onSend: (text: string) => Promise<boolean>
  onQueue: (text: string) => void
  onRemoveQueued: (index: number) => void
  onCancel: () => void
  onDismissError: () => void
}

function previewQueued(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim()
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized
}

function placeholderFor(state: ChatSessionState, agentName: string): string {
  switch (state) {
    case 'ready':
      return `Ask ${agentName} to plan, explain, or change something…`
    case 'detached':
      return 'History only — reconnect the agent to continue'
    case 'error':
      return 'Agent disconnected — reconnect or create a new chat'
    case 'running':
      return `Agent is working — queue a follow-up for ${agentName}…`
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
  queued,
  permissionMode,
  permissionBusy = false,
  roles = [],
  selectedRoleId = null,
  onSelectRole,
  onChangePermissionMode,
  onSend,
  onQueue,
  onRemoveQueued,
  onCancel,
  onDismissError
}: ChatComposerProps) {
  const [input, setInput] = useState<string>(() => getChatDraft(sessionId))
  const [mention, setMention] = useState<MentionState | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [projectFiles, setProjectFiles] = useState<string[] | null>(() =>
    projectId ? (fileListCache.get(projectId) ?? null) : null
  )
  const [filesLoading, setFilesLoading] = useState(false)
  const [toolHint, setToolHint] = useState<string | null>(null)
  const [attachingConsole, setAttachingConsole] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previousSessionIdRef = useRef(sessionId)
  const appliedOverrideRef = useRef<number | null>(null)
  const submitLockRef = useRef(false)
  const inputRef = useRef(input)
  inputRef.current = input
  const mountedRef = useRef(true)
  const hintTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current)
        hintTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) {
      return
    }
    previousSessionIdRef.current = sessionId
    setInput(getChatDraft(sessionId))
    setMention(null)
    setMentionIndex(0)
    setToolHint(null)
  }, [sessionId])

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

  // Load the project file list lazily the first time a mention is active.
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

  const isRunning = state === 'running' || state === 'cancelling'
  const canType = projectPath !== null && ((state === 'ready' && !sending) || state === 'running')
  const canSend = canType && state === 'ready' && input.trim().length > 0
  const canQueue = canType && state === 'running' && input.trim().length > 0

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
    const next = findMention(element.value, element.selectionStart ?? element.value.length)
    setMention((previous) => {
      // Open the popover only from typing or the @file button; caret/focus
      // changes may refine or dismiss it, never reopen a dismissed mention.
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
    setMention(findMention(value, caret))
    setMentionIndex(0)
    setToolHint(null)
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
    const content = input.trim()
    if (!content || !canSend || submitLockRef.current) {
      return
    }
    submitLockRef.current = true
    try {
      const accepted = await onSend(content)
      if (accepted) {
        setInput('')
        setChatDraft(sessionId, '')
        setMention(null)
        setMentionIndex(0)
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
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (state === 'running') {
        if (canQueue) {
          handleQueue()
        }
      } else if (canSend) {
        void handleSend()
      }
    }
  }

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
      {queued.length > 0 ? (
        <div className="chat-queue" data-testid="queued-messages" aria-label="Queued messages">
          <div className="chat-queue__list">
            {queued.map((message, index) => (
              <span
                className="chat-queue__pill"
                data-testid="queued-message"
                key={`${index}:${message}`}
              >
                <span className="chat-queue__preview" title={message}>
                  {index === 0 ? 'Queued next: ' : 'Queued: '}"{previewQueued(message)}"
                </span>
                <button
                  type="button"
                  className="chat-queue__remove"
                  title="Remove queued message"
                  onClick={() => onRemoveQueued(index)}
                >
                  Remove
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {mention ? (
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
      <div className="chat-composer__box">
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onSelect={syncMentionFromCaret}
          onBlur={() => setMention(null)}
          placeholder={placeholderFor(state, agentName)}
          rows={1}
          disabled={!canType}
          aria-label={`Message ${agentName}`}
        />
        {state === 'running' ? (
          <>
            <button
              type="button"
              className="btn btn--primary chat-composer__send chat-composer__queue"
              onClick={handleQueue}
              disabled={!canQueue}
            >
              <Icon name="plus" size={14} />
              Queue
            </button>
            <button
              type="button"
              className="btn btn--secondary chat-composer__send"
              onClick={onCancel}
              disabled={stopping}
            >
              <Icon name="stop" size={14} />
              Stop
            </button>
          </>
        ) : isRunning ? (
          <button
            type="button"
            className="btn btn--secondary chat-composer__send"
            onClick={onCancel}
            disabled={stopping || state === 'cancelling'}
          >
            <Icon name="stop" size={14} />
            {state === 'cancelling' ? 'Cancelling…' : 'Stop'}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn--primary chat-composer__send"
            onClick={() => void handleSend()}
            disabled={!canSend || sending}
          >
            <Icon name={sending ? 'refresh' : 'send'} size={15} />
            {sending ? 'Starting…' : 'Send'}
          </button>
        )}
      </div>
      <div className="chat-composer__tools" role="toolbar" aria-label="Composer tools">
        <button
          type="button"
          className="chat-composer__tool"
          onClick={handleMentionButton}
          disabled={!canType || !projectId}
          title="Mention a project file"
        >
          @file
        </button>
        <button
          type="button"
          className="chat-composer__tool"
          onClick={() => void handleAttachConsole()}
          disabled={!canType || attachingConsole}
          title="Attach Studio console output to your message"
        >
          {attachingConsole ? 'Reading console…' : 'Attach console'}
        </button>
        {guidance ? (
          <button
            type="button"
            className="chat-composer__tool"
            onClick={handleGuidanceShortcut}
            disabled={!canType}
            title="Insert an AGENTS.md guidance reminder"
          >
            AGENTS.md
          </button>
        ) : null}
        {roles.length > 0 && onSelectRole ? (
          <label
            className="chat-composer__permission"
            title="Select a specialist Roblox role preset for this chat"
          >
            <Icon name="sparkles" size={12} />
            <select
              className="chat-composer__permission-select"
              aria-label="Specialist role"
              data-testid="chat-role-select"
              value={selectedRoleId ?? ''}
              disabled={state === 'detached'}
              onChange={(event) => onSelectRole(event.target.value || null)}
            >
              <option value="">General</option>
              {roles.map((role) => (
                <option key={role.id} value={role.id} title={role.shortDescription}>
                  {role.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label
          className="chat-composer__permission"
          title="Control whether tool calls pause for approval in this chat"
        >
          <Icon name="shield" size={12} />
          <select
            className="chat-composer__permission-select"
            aria-label="Permission mode"
            data-testid="chat-permission-mode-select"
            value={permissionMode}
            disabled={state === 'detached' || permissionBusy}
            onChange={(event) =>
              onChangePermissionMode(event.target.value as ChatPermissionMode)
            }
          >
            <option value="ask">Ask every time</option>
            <option value="auto-read">Auto reads</option>
            <option value="auto-edit">Auto edits</option>
            <option value="full-auto">Allow all</option>
          </select>
        </label>
        {toolHint ? (
          <span className="chat-composer__tool-hint" role="status">
            {toolHint}
          </span>
        ) : null}
      </div>
      <div className="chat-composer__hint">
        {state === 'ready' && projectPath ? (
          <>
            Working in <code>{projectPath}</code> · Enter to send, Shift+Enter for a new line
          </>
        ) : state === 'detached' ? (
          'History only — reconnect the agent or create a new chat to continue.'
        ) : state === 'error' ? (
          'Agent disconnected — reconnect or create a new chat to continue.'
        ) : state === 'running' ? (
          'Agent is working. Queue a follow-up or Stop to cancel the current turn.'
        ) : state === 'starting' ? (
          `Starting ${agentName}…`
        ) : state === 'cancelling' ? (
          'Waiting for the agent to cancel…'
        ) : null}
      </div>
    </div>
  )
})
