export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastInput {
  message: string
  tone?: ToastTone
  durationMs?: number
}

export interface ToastItem {
  id: number
  revision: number
  message: string
  tone: ToastTone
  durationMs: number
  createdAt: number
}

export const DEFAULT_TOAST_DURATION_MS: Record<ToastTone, number> = {
  info: 4000,
  success: 4000,
  warning: 5500,
  danger: 8000
}

export const MAX_VISIBLE_TOASTS = 4

type Listener = () => void

let nextToastId = 1
let snapshot: readonly ToastItem[] = []
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function pushToast(input: ToastInput | string): number {
  const normalized: ToastInput = typeof input === 'string' ? { message: input } : input
  const message = normalized.message.trim()
  if (!message) {
    return -1
  }

  const tone: ToastTone = normalized.tone ?? 'info'
  const durationMs =
    normalized.durationMs === undefined ? DEFAULT_TOAST_DURATION_MS[tone] : normalized.durationMs
  const now = Date.now()

  const existingIndex = snapshot.findIndex((item) => item.tone === tone && item.message === message)
  if (existingIndex !== -1) {
    const existing = snapshot[existingIndex]
    const updated: ToastItem = {
      ...existing,
      revision: existing.revision + 1,
      durationMs,
      createdAt: now
    }
    const next = [...snapshot.slice(0, existingIndex), ...snapshot.slice(existingIndex + 1), updated]
    snapshot = next
    emit()
    return existing.id
  }

  const id = nextToastId++
  const created: ToastItem = {
    id,
    revision: 0,
    message,
    tone,
    durationMs,
    createdAt: now
  }
  const next = [...snapshot, created]
  snapshot = next.length > MAX_VISIBLE_TOASTS ? next.slice(-MAX_VISIBLE_TOASTS) : next
  emit()
  return id
}

export function dismissToast(id: number): void {
  const index = snapshot.findIndex((item) => item.id === id)
  if (index === -1) {
    return
  }
  snapshot = [...snapshot.slice(0, index), ...snapshot.slice(index + 1)]
  emit()
}

export function clearToasts(): void {
  if (snapshot.length === 0) {
    return
  }
  snapshot = []
  emit()
}

export function getToasts(): readonly ToastItem[] {
  return snapshot
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
