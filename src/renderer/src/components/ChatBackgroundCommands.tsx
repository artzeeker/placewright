import { memo, useEffect, useRef, useState } from 'react'
import {
  formatElapsedSeconds,
  type UnifiedBackgroundCommand
} from '../lib/chatCommands'
import { copyTextToClipboard } from '../lib/streamText'
import { Icon } from './Icon'

interface ChatBackgroundCommandsProps {
  commands: UnifiedBackgroundCommand[]
  onKill: (commandId: string) => void
  onDismiss: (commandId: string) => void
  onCancelTurn: () => void
}

export const ChatBackgroundCommands = memo(function ChatBackgroundCommands({
  commands,
  onKill,
  onDismiss,
  onCancelTurn
}: ChatBackgroundCommandsProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState<number>(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<number | null>(null)

  const hasRunning = commands.some((cmd) => cmd.status === 'running')
  const runningCount = commands.filter((cmd) => cmd.status === 'running').length

  useEffect(() => {
    if (commands.length === 0) {
      setOpen(false)
      setExpandedId(null)
    }
  }, [commands.length])

  useEffect(() => {
    if (!hasRunning && !open) {
      return undefined
    }
    setNowMs(Date.now())
    if (!hasRunning) {
      return undefined
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasRunning, open])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!open) {
      return undefined
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (
        wrapRef.current &&
        event.target instanceof Node &&
        !wrapRef.current.contains(event.target)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (commands.length === 0) {
    return null
  }

  const label =
    runningCount > 0
      ? `${runningCount} background command${runningCount === 1 ? '' : 's'}`
      : `${commands.length} command${commands.length === 1 ? '' : 's'} finished`

  function handleToggleOpen(): void {
    setOpen((prev) => {
      const next = !prev
      if (next && commands.length === 1 && !expandedId) {
        setExpandedId(commands[0].id)
      }
      return next
    })
  }

  function handleCopyOutput(cmd: UnifiedBackgroundCommand): void {
    if (!cmd.output) return
    void copyTextToClipboard(cmd.output).then((ok) => {
      if (!ok) return
      setCopiedId(cmd.id)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedId(null)
      }, 1500)
    })
  }

  return (
    <div className="chat-bg-cmds" ref={wrapRef}>
      {open ? (
        <div
          className="chat-bg-cmds__drawer"
          role="dialog"
          aria-label="Background commands"
          data-testid="chat-bg-commands-drawer"
        >
          <div className="chat-bg-cmds__head">
            <div className="chat-bg-cmds__head-left">
              <Icon name="terminal" size={13} className="chat-bg-cmds__head-icon" />
              <span>Background commands</span>
              {runningCount > 0 ? (
                <span className="chat-bg-cmds__badge">{runningCount} running</span>
              ) : null}
            </div>
            <button
              type="button"
              className="icon-btn chat-bg-cmds__close"
              aria-label="Close background commands"
              onClick={() => setOpen(false)}
            >
              <Icon name="close" size={13} />
            </button>
          </div>

          <div className="chat-bg-cmds__list">
            {commands.map((cmd) => {
              const isExpanded = expandedId === cmd.id
              const isRunning = cmd.status === 'running'
              const statusText = isRunning
                ? 'Running'
                : cmd.status === 'killed'
                  ? 'Stopped'
                  : cmd.exitCode === 0
                    ? 'Exit 0'
                    : cmd.exitCode !== null
                      ? `Exit ${cmd.exitCode}`
                      : 'Exited'
              const statusTone = isRunning
                ? 'running'
                : cmd.status === 'exited' && cmd.exitCode === 0
                  ? 'success'
                  : 'danger'

              return (
                <div
                  key={cmd.id}
                  className={`chat-bg-cmds__item chat-bg-cmds__item--${statusTone}`}
                  data-testid="chat-bg-command-item"
                >
                  <div className="chat-bg-cmds__row">
                    <span className={`chat-bg-cmds__dot chat-bg-cmds__dot--${statusTone}`} />
                    <code className="chat-bg-cmds__cmd" title={cmd.commandLine}>
                      {cmd.commandLine}
                    </code>
                    <span className="chat-bg-cmds__elapsed">
                      {nowMs > 0
                        ? formatElapsedSeconds(cmd.startedAt, nowMs, cmd.finishedAt)
                        : '0s'}
                    </span>
                    <span className={`chat-bg-cmds__status chat-bg-cmds__status--${statusTone}`}>
                      {statusText}
                    </span>
                    <div className="chat-bg-cmds__actions">
                      <button
                        type="button"
                        className="btn btn--ghost btn--small chat-bg-cmds__action-btn"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedId((curr) => (curr === cmd.id ? null : cmd.id))
                        }
                      >
                        {isExpanded ? 'Hide' : 'Output'}
                      </button>
                      {isRunning && cmd.killable ? (
                        <button
                          type="button"
                          className="btn btn--danger-soft btn--small chat-bg-cmds__action-btn"
                          data-testid="chat-bg-command-stop"
                          onClick={() => onKill(cmd.id)}
                        >
                          Stop
                        </button>
                      ) : isRunning ? (
                        <button
                          type="button"
                          className="btn btn--danger-soft btn--small chat-bg-cmds__action-btn"
                          onClick={onCancelTurn}
                        >
                          Stop turn
                        </button>
                      ) : cmd.dismissible ? (
                        <button
                          type="button"
                          className="icon-btn chat-bg-cmds__dismiss"
                          aria-label="Dismiss command"
                          title="Dismiss"
                          onClick={() => onDismiss(cmd.id)}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {isExpanded ? (
                    <div className="chat-bg-cmds__output-wrap">
                      <div className="chat-bg-cmds__output-bar">
                        <span>
                          {cmd.cwd ? cmd.cwd : 'Command output'}
                          {cmd.truncated ? ' · truncated' : ''}
                        </span>
                        {cmd.output ? (
                          <button
                            type="button"
                            className="chat-bg-cmds__copy-btn"
                            onClick={() => handleCopyOutput(cmd)}
                          >
                            {copiedId === cmd.id ? 'Copied' : 'Copy'}
                          </button>
                        ) : null}
                      </div>
                      <pre className="chat-bg-cmds__output">
                        {cmd.output || 'Waiting for output…'}
                      </pre>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      <button
        type="button"
        className={`chat-bg-cmds__pill ${hasRunning ? 'is-running' : 'is-finished'} ${open ? 'is-open' : ''}`}
        data-testid="chat-bg-commands-pill"
        aria-expanded={open}
        onClick={handleToggleOpen}
      >
        <Icon name="terminal" size={13} className="chat-bg-cmds__icon" />
        <span className="chat-bg-cmds__pill-label">{label}</span>
        <Icon name={open ? 'chevronDown' : 'chevronUp'} size={13} className="chat-bg-cmds__chevron" />
      </button>
    </div>
  )
})
