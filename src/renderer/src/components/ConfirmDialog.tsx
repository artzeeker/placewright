import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

export interface ConfirmDialogOptions {
  title: string
  message: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
}

interface PendingConfirm extends ConfirmDialogOptions {
  resolve: (confirmed: boolean) => void
}

interface ConfirmDialogProps {
  pending: PendingConfirm | null
  onDecision: (confirmed: boolean) => void
}

export function ConfirmDialog({ pending, onDecision }: ConfirmDialogProps) {
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null)
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!pending) {
      return
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusTarget = pending.tone === 'danger' ? cancelButtonRef.current : confirmButtonRef.current
    focusTarget?.focus()

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onDecision(false)
        return
      }
      if (event.key === 'Tab') {
        const focusables = [cancelButtonRef.current, confirmButtonRef.current].filter(
          (element): element is HTMLButtonElement => element !== null
        )
        if (focusables.length < 2) {
          return
        }
        const activeIndex = focusables.indexOf(document.activeElement as HTMLButtonElement)
        event.preventDefault()
        const nextIndex = event.shiftKey
          ? (activeIndex <= 0 ? focusables.length - 1 : activeIndex - 1)
          : (activeIndex + 1) % focusables.length
        focusables[nextIndex]?.focus()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previousFocusRef.current?.focus?.()
    }
  }, [pending, onDecision])

  if (!pending) {
    return null
  }

  return (
    <div
      className="confirm-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onDecision(false)
        }
      }}
    >
      <div
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        data-testid="confirm-dialog"
      >
        <h3 id="confirm-dialog-title" className="confirm-dialog__title">
          {pending.title}
        </h3>
        <p id="confirm-dialog-message" className="confirm-dialog__message">
          {pending.message}
        </p>
        {pending.detail && <p className="confirm-dialog__detail">{pending.detail}</p>}
        <div className="confirm-dialog__actions">
          <button
            ref={cancelButtonRef}
            type="button"
            className="btn"
            data-testid="confirm-dialog-cancel"
            onClick={() => onDecision(false)}
          >
            {pending.cancelLabel ?? 'Cancel'}
          </button>
          <button
            ref={confirmButtonRef}
            type="button"
            className={pending.tone === 'danger' ? 'btn btn--danger' : 'btn btn--primary'}
            data-testid="confirm-dialog-confirm"
            onClick={() => onDecision(true)}
          >
            {pending.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function useConfirmDialog(): {
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>
  dialog: ReactElement
} {
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const pendingRef = useRef<PendingConfirm | null>(null)
  pendingRef.current = pending

  const handleDecision = useCallback((confirmed: boolean) => {
    const current = pendingRef.current
    if (!current) {
      return
    }
    pendingRef.current = null
    setPending(null)
    current.resolve(confirmed)
  }, [])

  const confirm = useCallback((options: ConfirmDialogOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      if (pendingRef.current) {
        pendingRef.current.resolve(false)
      }
      const next: PendingConfirm = { ...options, resolve }
      pendingRef.current = next
      setPending(next)
    })
  }, [])

  return {
    confirm,
    dialog: <ConfirmDialog pending={pending} onDecision={handleDecision} />
  }
}
