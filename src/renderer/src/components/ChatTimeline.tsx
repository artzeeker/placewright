import { useState } from 'react'
import type {
  AgentMessagePart,
  ChangeFileEntry,
  ChangesPart,
  ErrorPart,
  PermissionPart,
  ThinkingPart,
  TimelinePart,
  ToolCallPart,
  UserMessagePart
} from '@shared/contracts'
import { Icon } from './Icon'
import { MarkdownMessage } from './MarkdownMessage'
import { StatusPill } from './StatusPill'
import {
  changeDecisionLabel,
  changeDecisionTone,
  changeStatusLabel,
  changeStatusTone,
  isAllowPermissionOption,
  toolIconName,
  toolKindLabel,
  toolStatusLabel,
  toolStatusTone
} from '../lib/chat'

interface ChatTimelineProps {
  parts: TimelinePart[]
  agentName: string
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string) => void
  changesLocked: boolean
  changeBusy: boolean
  changeErrors: Record<string, string>
  onChangeAction: (
    part: ChangesPart,
    action: 'accept' | 'revert',
    path: string | null
  ) => void
}

function UserMessage({ part }: { part: UserMessagePart }) {
  return (
    <div className="chat-msg chat-msg--user">
      <div className="chat-msg__bubble">
        <div className="chat-msg__text">{part.text}</div>
      </div>
    </div>
  )
}

function AgentMessage({ part, agentName }: { part: AgentMessagePart; agentName: string }) {
  return (
    <div className="chat-msg chat-msg--agent">
      <div className="chat-msg__avatar" aria-hidden="true">
        <Icon name="spark" size={14} />
      </div>
      <div className="chat-msg__body">
        <div className="chat-msg__label">{agentName}</div>
        <MarkdownMessage text={part.text} />
      </div>
    </div>
  )
}

function ThinkingBlock({ part }: { part: ThinkingPart }) {
  return (
    <details className="chat-thinking">
      <summary>
        <Icon name="spark" size={14} />
        <span>Reasoning</span>
      </summary>
      <div className="chat-thinking__body">{part.text}</div>
    </details>
  )
}

function ToolCallCard({ part }: { part: ToolCallPart }) {
  const hasDetails = Boolean(
    part.rawInputPreview || part.rawOutputPreview || part.contentText || part.locations.length
  )

  return (
    <div className={`chat-tool ${part.status === 'in_progress' ? 'is-running' : ''}`}>
      <div className="chat-tool__head">
        <div className="chat-tool__icon" aria-hidden="true">
          <Icon name={toolIconName(part.toolKind)} size={16} />
        </div>
        <div className="chat-tool__titles">
          <div className="chat-tool__title">{part.title}</div>
          <div className="chat-tool__meta">
            <span>{toolKindLabel(part.toolKind)}</span>
            {part.toolName ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="mono-inline">{part.toolName}</span>
              </>
            ) : null}
          </div>
        </div>
        <StatusPill tone={toolStatusTone(part.status)}>
          {toolStatusLabel(part.status)}
        </StatusPill>
      </div>

      {hasDetails ? (
        <details className="chat-tool__details">
          <summary>Details</summary>
          <div className="chat-tool__details-body">
            {part.locations.length > 0 ? (
              <div className="chat-tool__locations">
                {part.locations.map((location) => (
                  <code key={location}>{location}</code>
                ))}
              </div>
            ) : null}
            {part.rawInputPreview ? (
              <div className="chat-tool__block">
                <span className="chat-tool__block-label">Input</span>
                <pre>{part.rawInputPreview}</pre>
              </div>
            ) : null}
            {part.contentText ? (
              <div className="chat-tool__block">
                <span className="chat-tool__block-label">Output</span>
                <pre>{part.contentText}</pre>
              </div>
            ) : null}
            {part.rawOutputPreview ? (
              <div className="chat-tool__block">
                <span className="chat-tool__block-label">Raw output</span>
                <pre>{part.rawOutputPreview}</pre>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  )
}

function PermissionCard({
  part,
  pendingPermissionId,
  onRespondPermission
}: {
  part: PermissionPart
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string) => void
}) {
  const pending = part.status === 'pending'
  const responding = pendingPermissionId === part.permissionId

  return (
    <div className={`chat-permission ${pending ? 'is-pending' : ''}`}>
      <div className="chat-permission__head">
        <div className="chat-permission__icon" aria-hidden="true">
          <Icon name={pending ? 'shield' : part.decision === 'allow' ? 'check' : 'alert'} size={17} />
        </div>
        <div className="chat-permission__titles">
          <div className="chat-permission__eyebrow">
            {pending ? 'Permission required' : 'Permission request'}
          </div>
          <div className="chat-permission__title">{part.title}</div>
        </div>
        {pending ? (
          <StatusPill tone="warning" dot>
            Waiting
          </StatusPill>
        ) : (
          <StatusPill
            tone={part.decision === 'allow' ? 'success' : part.decision === 'reject' ? 'danger' : 'neutral'}
          >
            {part.decision === 'allow'
              ? 'Allowed'
              : part.decision === 'reject'
                ? 'Rejected'
              : part.decision === 'cancelled'
                  ? 'Cancelled'
                  : 'Resolved'}
          </StatusPill>
        )}
      </div>

      {part.resolvedAt && part.selectedOptionName ? (
        <div className="chat-permission__summary">
          Selected: <strong>{part.selectedOptionName}</strong>
        </div>
      ) : null}

      {part.options.length > 0 && pending ? (
        <div className="chat-permission__actions">
          {part.options.map((option) => {
            const allow = isAllowPermissionOption(option.kind)
            return (
              <button
                key={option.optionId}
                type="button"
                className={`btn btn--small ${allow ? 'btn--primary-soft' : 'btn--danger-soft'}`}
                disabled={responding || pendingPermissionId !== null}
                onClick={() => onRespondPermission(part.permissionId, option.optionId)}
              >
                {option.name}
              </button>
            )
          })}
        </div>
      ) : null}

      {part.rawInputPreview ? (
        <details className="chat-permission__raw" open={pending}>
          <summary>Request details</summary>
          <pre>{part.rawInputPreview}</pre>
        </details>
      ) : null}
    </div>
  )
}

function ErrorBlock({ part }: { part: ErrorPart }) {
  return (
    <div className="chat-error-part" role="alert">
      <div className="chat-error-part__icon" aria-hidden="true">
        <Icon name="alert" size={17} />
      </div>
      <div>
        <div className="chat-error-part__title">Agent error</div>
        <p className="chat-error-part__message">{part.message}</p>
        {part.hint ? <p className="chat-error-part__hint">{part.hint}</p> : null}
      </div>
    </div>
  )
}

function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n')
  return (
    <pre className="change-diff" aria-label="File diff">
      {lines.map((line, index) => {
        let className = 'change-diff__line'
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('===')) {
          className += ' change-diff__line--meta'
        } else if (line.startsWith('@@')) {
          className += ' change-diff__line--hunk'
        } else if (line.startsWith('+')) {
          className += ' change-diff__line--add'
        } else if (line.startsWith('-')) {
          className += ' change-diff__line--del'
        }
        return (
          <span className={className} key={`${index}-${line.slice(0, 12)}`}>
            {line || '\u00a0'}
          </span>
        )
      })}
    </pre>
  )
}

function changeIcon(status: ChangeFileEntry['status']): 'plus' | 'pencil' | 'trash' {
  if (status === 'added') return 'plus'
  if (status === 'deleted') return 'trash'
  return 'pencil'
}

function ChangesCard({
  part,
  locked,
  busy,
  error,
  onAction
}: {
  part: ChangesPart
  locked: boolean
  busy: boolean
  error: string | undefined
  onAction: (action: 'accept' | 'revert', path: string | null) => void
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const pendingCount = part.files.filter((file) => file.decision === 'pending').length
  const additions = part.files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = part.files.reduce((sum, file) => sum + file.deletions, 0)

  function toggleDiff(filePath: string): void {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(filePath)) {
        next.delete(filePath)
      } else {
        next.add(filePath)
      }
      return next
    })
  }

  return (
    <div className="chat-changes" data-testid="changes-part">
      <div className="chat-changes__head">
        <div className="chat-changes__icon" aria-hidden="true">
          <Icon name="file" size={17} />
        </div>
        <div className="chat-changes__titles">
          <div className="chat-changes__eyebrow">Changes in this turn</div>
          <div className="chat-changes__title">
            {part.files.length} file{part.files.length === 1 ? '' : 's'} changed
          </div>
          <div className="chat-changes__stats">
            <span className="diff-stat diff-stat--add">+{additions}</span>
            <span className="diff-stat diff-stat--del">−{deletions}</span>
            <span>{pendingCount > 0 ? `${pendingCount} pending review` : 'All reviewed'}</span>
          </div>
        </div>
        {pendingCount > 0 ? (
          <div className="chat-changes__bulk">
            <button
              type="button"
              className="btn btn--small btn--primary-soft"
              disabled={locked || busy}
              onClick={() => onAction('accept', null)}
            >
              Accept all
            </button>
            <button
              type="button"
              className="btn btn--small btn--danger-soft"
              disabled={locked || busy}
              onClick={() => onAction('revert', null)}
            >
              Revert all
            </button>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="chat-changes__error" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="chat-changes__list">
        {part.files.map((file) => {
          const isExpanded = expanded.has(file.path)
          const pending = file.decision === 'pending'
          return (
            <div
              className="change-file"
              key={file.path}
              data-testid="change-file"
              data-path={file.path}
            >
              <div className="change-file__row">
                <div className="change-file__icon" aria-hidden="true">
                  <Icon name={changeIcon(file.status)} size={15} />
                </div>
                <div className="change-file__main">
                  <div className="change-file__path-row">
                    <code className="change-file__path" title={file.path}>
                      {file.path}
                    </code>
                    <StatusPill tone={changeStatusTone(file.status)}>
                      {changeStatusLabel(file.status)}
                    </StatusPill>
                    {!file.binary ? (
                      <span className="change-file__stats">
                        <span className="diff-stat diff-stat--add">+{file.additions}</span>
                        <span className="diff-stat diff-stat--del">−{file.deletions}</span>
                      </span>
                    ) : null}
                    <StatusPill tone={changeDecisionTone(file.decision)}>
                      {changeDecisionLabel(file.decision)}
                    </StatusPill>
                  </div>
                </div>
                <div className="change-file__actions">
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => toggleDiff(file.path)}
                    aria-expanded={isExpanded}
                  >
                    {isExpanded ? 'Hide diff' : 'View diff'}
                  </button>
                  {pending ? (
                    <>
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        disabled={locked || busy}
                        onClick={() => onAction('accept', file.path)}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger-soft btn--small"
                        disabled={locked || busy}
                        onClick={() => onAction('revert', file.path)}
                      >
                        Revert
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
              {isExpanded ? <DiffView diff={file.diff} /> : null}
            </div>
          )
        })}
      </div>

      {pendingCount > 0 && locked ? (
        <p className="chat-changes__hint">
          Accept and revert actions are available when the agent is idle.
        </p>
      ) : null}
    </div>
  )
}

export function ChatTimeline({
  parts,
  agentName,
  pendingPermissionId,
  onRespondPermission,
  changesLocked,
  changeBusy,
  changeErrors,
  onChangeAction
}: ChatTimelineProps) {
  return (
    <div className="chat-parts">
      {parts.map((part) => {
        switch (part.kind) {
          case 'user_message':
            return <UserMessage key={part.id} part={part} />
          case 'agent_message':
            return <AgentMessage key={part.id} part={part} agentName={agentName} />
          case 'thinking':
            return <ThinkingBlock key={part.id} part={part} />
          case 'tool_call':
            return <ToolCallCard key={part.id} part={part} />
          case 'permission':
            return (
              <PermissionCard
                key={part.id}
                part={part}
                pendingPermissionId={pendingPermissionId}
                onRespondPermission={onRespondPermission}
              />
            )
          case 'error':
            return <ErrorBlock key={part.id} part={part} />
          case 'changes':
            return (
              <ChangesCard
                key={part.id}
                part={part}
                locked={changesLocked}
                busy={changeBusy}
                error={changeErrors[part.id]}
                onAction={(action, path) => onChangeAction(part, action, path)}
              />
            )
          default:
            return null
        }
      })}
    </div>
  )
}
