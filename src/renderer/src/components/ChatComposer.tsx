import { memo, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { ChatSessionState } from '@shared/contracts'
import { Icon } from './Icon'

export interface DraftOverride {
  text: string
  nonce: number
}

const draftCache = new Map<string, string>()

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

interface ChatComposerProps {
  sessionId: string
  state: ChatSessionState
  agentName: string
  projectPath: string | null
  sending: boolean
  stopping: boolean
  error: string | null
  draftOverride?: DraftOverride | null
  onSend: (text: string) => Promise<boolean>
  onCancel: () => void
  onDismissError: () => void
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
      return 'Agent is working…'
    default:
      return 'Connecting to the agent…'
  }
}

export const ChatComposer = memo(function ChatComposer({
  sessionId,
  state,
  agentName,
  projectPath,
  sending,
  stopping,
  error,
  draftOverride = null,
  onSend,
  onCancel,
  onDismissError
}: ChatComposerProps) {
  const [input, setInput] = useState<string>(() => getChatDraft(sessionId))
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previousSessionIdRef = useRef(sessionId)
  const appliedOverrideRef = useRef<number | null>(null)
  const submitLockRef = useRef(false)

  useEffect(() => {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) {
      return
    }
    previousSessionIdRef.current = sessionId
    setInput(getChatDraft(sessionId))
  }, [sessionId])

  useEffect(() => {
    if (!draftOverride || appliedOverrideRef.current === draftOverride.nonce) {
      return
    }
    appliedOverrideRef.current = draftOverride.nonce
    setInput(draftOverride.text)
    setChatDraft(sessionId, draftOverride.text)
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

  const isRunning = state === 'running' || state === 'cancelling'
  const canType = projectPath !== null && state === 'ready' && !sending
  const canSend = canType && input.trim().length > 0

  function handleChange(value: string): void {
    setInput(value)
    setChatDraft(sessionId, value)
  }

  async function handleSend(): Promise<void> {
    const content = input.trim()
    if (!content || !canType || submitLockRef.current) {
      return
    }
    submitLockRef.current = true
    try {
      const accepted = await onSend(content)
      if (accepted) {
        setInput('')
        setChatDraft(sessionId, '')
      }
    } finally {
      submitLockRef.current = false
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend) {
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
      <div className="chat-composer__box">
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholderFor(state, agentName)}
          rows={1}
          disabled={!canType}
          aria-label={`Message ${agentName}`}
        />
        {isRunning ? (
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
          'Agent is working. Stop cancels the current turn.'
        ) : state === 'starting' ? (
          `Starting ${agentName}…`
        ) : state === 'cancelling' ? (
          'Waiting for the agent to cancel…'
        ) : null}
      </div>
    </div>
  )
})
