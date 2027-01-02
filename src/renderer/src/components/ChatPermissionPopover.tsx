import { memo, useEffect, useRef, useState } from 'react'
import type { ChatPermissionMode } from '@shared/contracts'
import { Icon, type IconName } from './Icon'

interface PermissionOptionMeta {
  value: ChatPermissionMode
  label: string
  icon: IconName
  tone?: 'danger' | 'warning'
}

const PERMISSION_OPTIONS: readonly PermissionOptionMeta[] = [
  { value: 'ask', label: 'Ask for approval', icon: 'hand' },
  { value: 'full-auto', label: 'Full access', icon: 'shieldAlert', tone: 'warning' }
]

interface ChatPermissionPopoverProps {
  mode: ChatPermissionMode
  disabled?: boolean
  onChange: (mode: ChatPermissionMode) => void
}

export const ChatPermissionPopover = memo(function ChatPermissionPopover({
  mode,
  disabled = false,
  onChange
}: ChatPermissionPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  const active =
    PERMISSION_OPTIONS.find((item) => item.value === mode) ?? PERMISSION_OPTIONS[0]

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

  return (
    <div className="chat-permission-wrap" ref={wrapRef}>
      {open ? (
        <div
          className="chat-permission-popover"
          role="menu"
          aria-label="Permission mode"
          data-testid="composer-permission-popover"
        >
          {PERMISSION_OPTIONS.map((option) => {
            const isSelected = option.value === mode
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                data-testid={`permission-option-${option.value}`}
                className={`chat-permission-popover__item ${isSelected ? 'is-active' : ''} ${
                  option.tone === 'warning' ? 'is-warning' : ''
                }`}
                onClick={() => {
                  setOpen(false)
                  if (option.value !== mode) {
                    onChange(option.value)
                  }
                }}
              >
                <span className="chat-permission-popover__dot-slot" aria-hidden="true">
                  {isSelected ? <span className="chat-permission-popover__dot" /> : null}
                </span>
                <Icon name={option.icon} size={14} className="chat-permission-popover__icon" />
                <span className="chat-permission-popover__label">{option.label}</span>
              </button>
            )
          })}
        </div>
      ) : null}
      <button
        type="button"
        className={`chat-composer__icon-btn chat-permission-btn ${
          mode === 'full-auto' ? 'is-full-auto' : ''
        } ${open ? 'is-open' : ''}`}
        data-testid="composer-permission-btn"
        aria-label="Permission mode"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Permissions: ${active.label}`}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon name={active.icon} size={15} />
      </button>
    </div>
  )
})
