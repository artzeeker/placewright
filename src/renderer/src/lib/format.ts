import type { AgentSource, AgentStatus } from '@shared/contracts'
import type { Tone } from '../components/StatusPill'

export function formatRelativeTime(iso: string | null): string {
  if (!iso) {
    return 'Never'
  }

  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) {
    return 'Unknown'
  }

  const diff = Math.max(0, Date.now() - time)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < minute) {
    return 'Just now'
  }
  if (diff < hour) {
    return `${Math.floor(diff / minute)} min ago`
  }
  if (diff < day) {
    return `${Math.floor(diff / hour)} hr ago`
  }
  if (diff < 7 * day) {
    return `${Math.floor(diff / day)} d ago`
  }
  return new Date(time).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

export function agentStatusLabel(status: AgentStatus | undefined): string {
  switch (status) {
    case 'ready':
      return 'Ready'
    case 'not-found':
      return 'Not found'
    case 'invalid':
      return 'Invalid path'
    case 'error':
      return 'Needs attention'
    default:
      return 'Checking…'
  }
}

export function agentStatusTone(status: AgentStatus | undefined): Tone {
  switch (status) {
    case 'ready':
      return 'success'
    case 'not-found':
      return 'warning'
    case 'invalid':
    case 'error':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function agentSourceLabel(source: AgentSource | undefined): string {
  switch (source) {
    case 'path':
      return 'System PATH'
    case 'default':
      return 'Default install location'
    case 'override':
      return 'Custom path'
    default:
      return '—'
  }
}
