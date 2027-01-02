import { memo, useEffect, useRef, useState } from 'react'
import type { ChatSessionUsage } from '@shared/contracts'
import type { ContextMeterView } from '../lib/chatCommands'

interface ChatContextPopoverProps {
  usage: ChatSessionUsage | null
  usageDisplay: { text: string; title: string } | null
  contextMeter: ContextMeterView | null
}

function formatCompact(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`
  }
  return value.toLocaleString('en-US')
}

export const ChatContextPopover = memo(function ChatContextPopover({
  usage,
  usageDisplay,
  contextMeter
}: ChatContextPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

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

  const percent = contextMeter?.percent ?? 0
  const tone = contextMeter?.tone ?? 'normal'
  const circumference = 2 * Math.PI * 7.5
  const dash = `${((percent / 100) * circumference).toFixed(2)} ${circumference.toFixed(2)}`
  const hasRatio =
    usage !== null &&
    typeof usage.contextUsed === 'number' &&
    typeof usage.contextSize === 'number' &&
    usage.contextSize > 0

  return (
    <div className="chat-context-wrap" ref={wrapRef}>
      {open ? (
        <div
          className="chat-context-popover"
          role="dialog"
          aria-label="Context usage"
          data-testid="composer-context-popover"
        >
          <div className="chat-context-popover__head">
            <span className="chat-context-popover__title">Context</span>
            <span className="chat-context-popover__stats">
              {hasRatio && usage ? (
                <>
                  <span className="chat-context-popover__ratio">
                    {formatCompact(usage.contextUsed!)} / {formatCompact(usage.contextSize!)}
                  </span>
                  <strong className="chat-context-popover__pct">{percent}%</strong>
                </>
              ) : usageDisplay ? (
                <span className="chat-context-popover__ratio">{usageDisplay.text}</span>
              ) : (
                <span className="chat-context-popover__ratio">0%</span>
              )}
            </span>
          </div>

          <div
            className="chat-context-popover__bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div
              className={`chat-context-popover__bar-fill chat-context-popover__bar-fill--${tone}`}
              style={{ width: `${percent}%` }}
            />
          </div>

          <p className="chat-context-popover__note">
            {usage
              ? 'Estimated from the last response.'
              : 'Context usage will appear after the first response.'}
          </p>
          {usage && (usage.inputTokens !== null || usage.outputTokens !== null) ? (
            <p className="chat-context-popover__meta">
              {usage.inputTokens !== null ? `In ${formatCompact(usage.inputTokens)}` : ''}
              {usage.inputTokens !== null && usage.outputTokens !== null ? ' · ' : ''}
              {usage.outputTokens !== null ? `Out ${formatCompact(usage.outputTokens)}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        className={`chat-composer__icon-btn chat-context-btn chat-context-btn--${tone} ${
          open ? 'is-open' : ''
        }`}
        data-testid="composer-context-btn"
        aria-label="Context usage"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={contextMeter?.title ?? usageDisplay?.title ?? 'Context usage'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <svg
          className="chat-context-btn__ring"
          viewBox="0 0 20 20"
          width="17"
          height="17"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7.5" className="chat-context-btn__track" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            className="chat-context-btn__fill"
            strokeDasharray={dash}
          />
        </svg>
      </button>
    </div>
  )
})
