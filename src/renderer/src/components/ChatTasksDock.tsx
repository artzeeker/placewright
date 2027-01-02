import { memo } from 'react'
import type { PlanPart } from '@shared/contracts'
import { Icon } from './Icon'

interface ChatTasksDockProps {
  plan: PlanPart | null
  expanded: boolean
  embedded?: boolean
  onToggle: () => void
}

type TaskStatusKey = 'completed' | 'in_progress' | 'pending'

function taskStatusKey(status: string): TaskStatusKey {
  if (status === 'completed' || status === 'in_progress') {
    return status
  }
  return 'pending'
}

export const ChatTasksDock = memo(function ChatTasksDock({
  plan,
  expanded,
  embedded = false,
  onToggle
}: ChatTasksDockProps): React.JSX.Element | null {
  if (!plan || plan.entries.length === 0) {
    return null
  }

  const total = plan.entries.length
  const completed = plan.entries.filter((entry) => entry.status === 'completed').length
  const activeEntry = plan.entries.find((entry) => entry.status === 'in_progress') ?? null
  const progressPct = Math.round((completed / total) * 100)
  const allDone = completed === total

  return (
    <div
      className={`chat-tasks-dock ${embedded ? 'is-embedded' : ''} ${
        expanded ? 'is-expanded' : ''
      } ${allDone ? 'is-done' : ''}`}
      data-testid="chat-tasks-dock"
    >
      <button
        type="button"
        className="chat-tasks-dock__toggle"
        data-testid="chat-tasks-toggle"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <Icon name="listChecks" size={14} className="chat-tasks-dock__icon" />
        <span className="chat-tasks-dock__label">Tasks</span>
        {!expanded && activeEntry ? (
          <span className="chat-tasks-dock__active" title={activeEntry.content}>
            {activeEntry.content}
          </span>
        ) : null}
        <span className="chat-tasks-dock__count" data-testid="chat-tasks-count">
          {completed}/{total}
        </span>
        <Icon
          name={expanded ? 'chevronDown' : 'chevronUp'}
          size={12}
          className="chat-tasks-dock__chevron"
        />
      </button>

      {expanded ? (
        <div className="chat-tasks-dock__body" data-testid="chat-tasks-list">
          <ol className="chat-tasks-dock__list">
            {plan.entries.map((entry, index) => {
              const status = taskStatusKey(entry.status)
              const priority = entry.priority?.trim()
              return (
                <li
                  key={`${plan.id}:${index}`}
                  className={`chat-tasks-dock__item chat-tasks-dock__item--${status}`}
                >
                  <span
                    className={`chat-tasks-dock__status chat-tasks-dock__status--${status}`}
                    aria-label={
                      status === 'completed'
                        ? 'Completed'
                        : status === 'in_progress'
                          ? 'In progress'
                          : 'Pending'
                    }
                  >
                    {status === 'completed' ? (
                      <Icon name="check" size={10} />
                    ) : status === 'in_progress' ? (
                      <span className="chat-tasks-dock__spinner" />
                    ) : null}
                  </span>
                  <span className="chat-tasks-dock__text">{entry.content}</span>
                  {priority ? (
                    <span className="chat-tasks-dock__priority">{priority}</span>
                  ) : null}
                </li>
              )
            })}
          </ol>
        </div>
      ) : null}

      <div className="chat-tasks-dock__progress" aria-hidden="true">
        <div
          className={`chat-tasks-dock__progress-fill ${allDone ? 'is-done' : ''}`}
          style={{ width: `${progressPct}%` }}
        />
      </div>
    </div>
  )
})
