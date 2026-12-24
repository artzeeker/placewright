import type {
  ChangeDecision,
  ChangeFileStatus,
  ChatSessionState
} from '@shared/contracts'
import type { IconName } from '../components/Icon'
import type { Tone } from '../components/StatusPill'

export function chatStateLabel(state: ChatSessionState): string {
  switch (state) {
    case 'ready':
      return 'Ready'
    case 'starting':
      return 'Starting agent…'
    case 'running':
      return 'Working'
    case 'cancelling':
      return 'Cancelling…'
    case 'detached':
      return 'History only'
    case 'error':
      return 'Disconnected'
    default:
      return state
  }
}

export function chatStateTone(state: ChatSessionState): Tone {
  switch (state) {
    case 'ready':
      return 'success'
    case 'starting':
    case 'cancelling':
      return 'warning'
    case 'running':
      return 'accent'
    case 'detached':
      return 'neutral'
    case 'error':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function toolKindLabel(kind: string | null): string {
  switch (kind) {
    case 'read':
      return 'Read'
    case 'edit':
      return 'Edit'
    case 'delete':
      return 'Delete'
    case 'move':
      return 'Move'
    case 'search':
      return 'Search'
    case 'execute':
      return 'Command'
    case 'think':
      return 'Think'
    case 'fetch':
      return 'Fetch'
    case 'switch_mode':
      return 'Mode'
    default:
      return 'Tool'
  }
}

export function toolIconName(kind: string | null): IconName {
  switch (kind) {
    case 'read':
      return 'file'
    case 'edit':
      return 'pencil'
    case 'delete':
      return 'trash'
    case 'search':
      return 'search'
    case 'execute':
      return 'terminal'
    case 'think':
      return 'spark'
    default:
      return 'plug'
  }
}

export function toolStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return 'Pending'
    case 'in_progress':
      return 'Running'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'cancelled':
    case 'canceled':
      return 'Cancelled'
    default:
      return status || 'Pending'
  }
}

export function toolStatusTone(status: string): Tone {
  switch (status) {
    case 'in_progress':
      return 'accent'
    case 'completed':
      return 'success'
    case 'failed':
      return 'danger'
    case 'cancelled':
    case 'canceled':
      return 'neutral'
    case 'pending':
    default:
      return 'neutral'
  }
}

export function isAllowPermissionOption(kind: string): boolean {
  return kind === 'allow_once' || kind === 'allow_always'
}

export function changeStatusLabel(status: ChangeFileStatus): string {
  switch (status) {
    case 'added':
      return 'Added'
    case 'modified':
      return 'Modified'
    case 'deleted':
      return 'Deleted'
    default:
      return status
  }
}

export function changeStatusTone(status: ChangeFileStatus): Tone {
  switch (status) {
    case 'added':
      return 'success'
    case 'modified':
      return 'accent'
    case 'deleted':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function changeDecisionLabel(decision: ChangeDecision): string {
  switch (decision) {
    case 'pending':
      return 'Pending'
    case 'accepted':
      return 'Accepted'
    case 'reverted':
      return 'Reverted'
    default:
      return decision
  }
}

export function changeDecisionTone(decision: ChangeDecision): Tone {
  switch (decision) {
    case 'pending':
      return 'warning'
    case 'accepted':
      return 'success'
    case 'reverted':
      return 'neutral'
    default:
      return 'neutral'
  }
}
