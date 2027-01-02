import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dismissToast, getToasts, subscribeToasts, type ToastItem, type ToastTone } from '../lib/toast'
import { Icon, type IconName } from './Icon'

const MIN_RESUME_MS = 150

function iconForTone(tone: ToastTone): IconName {
  switch (tone) {
    case 'success':
      return 'check'
    case 'info':
      return 'info'
    case 'warning':
    case 'danger':
      return 'alert'
  }
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const remainingRef = useRef(toast.durationMs)
  const startedAtRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (toast.durationMs <= 0 || paused) {
      return
    }
    startedAtRef.current = Date.now()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      startedAtRef.current = null
      dismissToast(toast.id)
    }, remainingRef.current)
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      startedAtRef.current = null
    }
  }, [paused, toast.durationMs, toast.id])

  const pauseTimer = (): void => {
    if (toast.durationMs <= 0 || paused) {
      return
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (startedAtRef.current !== null) {
      const elapsed = Date.now() - startedAtRef.current
      remainingRef.current = Math.max(MIN_RESUME_MS, remainingRef.current - elapsed)
      startedAtRef.current = null
    }
    setPaused(true)
  }

  const resumeTimer = (): void => {
    if (toast.durationMs <= 0 || !paused) {
      return
    }
    setPaused(false)
  }

  return (
    <div
      className={`toast toast--${toast.tone}${paused ? ' is-paused' : ''}`}
      role={toast.tone === 'danger' ? 'alert' : 'status'}
      aria-live={toast.tone === 'danger' ? 'assertive' : 'polite'}
      data-testid="toast"
      data-tone={toast.tone}
      onMouseEnter={pauseTimer}
      onMouseLeave={resumeTimer}
      onFocus={pauseTimer}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          resumeTimer()
        }
      }}
    >
      <span className="toast__icon" aria-hidden="true">
        <Icon name={iconForTone(toast.tone)} size={14} />
      </span>
      <p className="toast__message">{toast.message}</p>
      <button
        type="button"
        className="icon-btn toast__close"
        aria-label="Dismiss notification"
        onClick={() => dismissToast(toast.id)}
      >
        <Icon name="close" size={13} />
      </button>
      {toast.durationMs > 0 ? (
        <span
          className="toast__progress"
          aria-hidden="true"
          style={{ animationDuration: `${toast.durationMs}ms` }}
        />
      ) : null}
    </div>
  )
}

export function ToastHost() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts)
  if (toasts.length === 0) {
    return null
  }
  return (
    <div className="toast-host" data-testid="toast-host" aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastCard key={`${toast.id}-${toast.revision}`} toast={toast} />
      ))}
    </div>
  )
}
