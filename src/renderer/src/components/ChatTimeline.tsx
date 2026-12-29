import { memo, useEffect, useRef, useState } from 'react'
import type {
  AgentMessagePart,
  ChangeFileEntry,
  ChangesPart,
  ChatSessionState,
  ErrorPart,
  PermissionPart,
  PlanPart,
  StudioCockpitStatus,
  ThinkingPart,
  TimelinePart,
  ToolCallPart,
  UserMessagePart
} from '@shared/contracts'
import { Icon } from './Icon'
import { MarkdownMessage } from './MarkdownMessage'
import { StatusPill } from './StatusPill'
import {
  getStudioCache,
  patchStudioCache,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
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
  projectPath: string | null
  projectId: string | null
  sessionState: ChatSessionState
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string | null) => void
  changesLocked: boolean
  changeBusy: boolean
  changeErrors: Record<string, string>
  onChangeAction: (part: ChangesPart, action: 'accept' | 'revert', path: string | null) => void
  onEditMessage: (text: string) => void
  onRetryMessage: (text: string) => void
}

function mergeStudioStatus(projectId: string, status: StudioCockpitStatus): void {
  const current = getStudioCache(projectId)
  const selectedStudioId =
    current.selectedStudioId &&
    status.studios.some((studio) => studio.id === current.selectedStudioId)
      ? current.selectedStudioId
      : (status.studios[0]?.id ?? null)
  patchStudioCache(projectId, { status, selectedStudioId })
}

interface PermissionScopeBadge {
  key: 'session' | 'once'
  label: string
}

function permissionScope(kind: string): PermissionScopeBadge | null {
  if (kind === 'allow_always') {
    return { key: 'session', label: 'Session' }
  }
  if (kind === 'allow_once') {
    return { key: 'once', label: 'Once' }
  }
  return null
}

const UserMessage = memo(function UserMessage({
  part,
  canEdit,
  canRetry,
  onEditMessage,
  onRetryMessage
}: {
  part: UserMessagePart
  canEdit: boolean
  canRetry: boolean
  onEditMessage: (text: string) => void
  onRetryMessage: (text: string) => void
}) {
  const hasPlaybookMeta = Boolean(part.roleLabel || part.playbookChapters?.length)
  return (
    <div className="chat-msg chat-msg--user">
      <div className="chat-msg__stack">
        {hasPlaybookMeta ? (
          <div className="chat-turn-badges" data-testid="turn-playbook-badges">
            {part.roleLabel ? (
              <span className="chat-turn-badge chat-turn-badge--role">{part.roleLabel}</span>
            ) : null}
            {part.playbookChapters?.map((chapterTitle) => (
              <span key={chapterTitle} className="chat-turn-badge">
                {chapterTitle}
              </span>
            ))}
          </div>
        ) : null}
        <div className="chat-msg__bubble">
          <div className="chat-msg__text">{part.text}</div>
        </div>
        {canEdit || canRetry ? (
          <div className="chat-msg__actions">
            {canEdit ? (
              <button
                type="button"
                className="chat-msg__action"
                onClick={() => onEditMessage(part.text)}
              >
                Edit
              </button>
            ) : null}
            {canRetry ? (
              <button
                type="button"
                className="chat-msg__action"
                onClick={() => onRetryMessage(part.text)}
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
})

const AgentMessage = memo(function AgentMessage({
  part,
  agentName
}: {
  part: AgentMessagePart
  agentName: string
}) {
  return (
    <div className="chat-msg chat-msg--agent">
      <div className="chat-msg__avatar" aria-hidden="true">
        <Icon name="cpu" size={13} />
      </div>
      <div className="chat-msg__body">
        <div className="chat-msg__label">{agentName}</div>
        <MarkdownMessage text={part.text} />
      </div>
    </div>
  )
})

const ThinkingCard = memo(function ThinkingCard({ part }: { part: ThinkingPart }) {
  return (
    <details className="chat-thinking">
      <summary>
        <Icon name="cpu" size={13} />
        <span>Reasoning</span>
      </summary>
      <div className="chat-thinking__body">{part.text}</div>
    </details>
  )
})

type PlanStatusKey = 'completed' | 'in_progress' | 'pending'

function planStatusKey(status: string): PlanStatusKey {
  if (status === 'completed' || status === 'in_progress') {
    return status
  }
  return 'pending'
}

function planStatusLabel(status: PlanStatusKey): string {
  switch (status) {
    case 'completed':
      return 'Completed'
    case 'in_progress':
      return 'In progress'
    default:
      return 'Pending'
  }
}

const PlanCard = memo(function PlanCard({ part }: { part: PlanPart }) {
  const total = part.entries.length
  const completed = part.entries.filter((entry) => entry.status === 'completed').length

  return (
    <section className="chat-plan" data-testid="plan-card" aria-label="Plan">
      <div className="chat-plan__head">
        <div className="chat-plan__title">Plan</div>
        <span className="chat-plan__progress">
          {completed} / {total} completed
        </span>
      </div>
      {total === 0 ? (
        <p className="chat-plan__empty">No plan entries yet.</p>
      ) : (
        <ol className="chat-plan__entries">
          {part.entries.map((entry, index) => {
            const status = planStatusKey(entry.status)
            const priority = entry.priority?.trim()
            return (
              <li
                key={`${part.id}:${index}`}
                className={`chat-plan__entry chat-plan__entry--${status}`}
              >
                <span
                  className={`chat-plan__dot chat-plan__dot--${status}`}
                  role="img"
                  aria-label={planStatusLabel(status)}
                  title={planStatusLabel(status)}
                />
                <span className="chat-plan__content">{entry.content}</span>
                {priority ? <span className="chat-plan__priority">{priority}</span> : null}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
})

const ToolCallCard = memo(function ToolCallCard({ part }: { part: ToolCallPart }) {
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
        <StatusPill tone={toolStatusTone(part.status)}>{toolStatusLabel(part.status)}</StatusPill>
      </div>

      {hasDetails ? (
        <details className="chat-tool__details">
          <summary>Details</summary>
          <div className="chat-tool__details-body">
            {part.locations.length > 0 ? (
              <div className="chat-tool__locations">
                {part.locations.map((location, index) => (
                  <code key={`${location}:${index}`}>{location}</code>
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
})

const PermissionCard = memo(function PermissionCard({
  part,
  projectPath,
  pendingPermissionId,
  onRespondPermission
}: {
  part: PermissionPart
  projectPath: string | null
  pendingPermissionId: string | null
  onRespondPermission: (permissionId: string, optionId: string | null) => void
}) {
  const pending = part.status === 'pending'
  const responding = pendingPermissionId === part.permissionId
  const hasSessionScope = part.options.some((option) => option.kind === 'allow_always')

  return (
    <div className={`chat-permission ${pending ? 'is-pending' : ''}`}>
      <div className="chat-permission__head">
        <div className="chat-permission__icon" aria-hidden="true">
          <Icon
            name={pending ? 'shield' : part.decision === 'allow' ? 'check' : 'alert'}
            size={17}
          />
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
            tone={
              part.decision === 'allow'
                ? 'success'
                : part.decision === 'reject'
                  ? 'danger'
                  : 'neutral'
            }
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

      <div className="chat-permission__context">
        {projectPath ? (
          <div className="chat-permission__context-row">
            <span className="chat-permission__context-label">Working directory</span>
            <code className="chat-permission__cwd" title={projectPath}>
              {projectPath}
            </code>
          </div>
        ) : null}
        <div className="chat-permission__context-row">
          <span className="chat-permission__context-label">Tool scope</span>
          <span className="chat-permission__context-value">
            {hasSessionScope
              ? 'Session-wide option available for this tool call'
              : 'This tool call only'}
          </span>
        </div>
        {part.toolCallId ? (
          <div className="chat-permission__context-row">
            <span className="chat-permission__context-label">Tool call</span>
            <code className="chat-permission__tool-call">{part.toolCallId}</code>
          </div>
        ) : null}
      </div>

      {part.resolvedAt && part.selectedOptionName ? (
        <div className="chat-permission__summary">
          Selected: <strong>{part.selectedOptionName}</strong>
        </div>
      ) : null}

      {pending ? (
        <div className="chat-permission__actions">
          {part.options.map((option) => {
            const allow = isAllowPermissionOption(option.kind)
            const scope = permissionScope(option.kind)
            return (
              <div
                key={option.optionId}
                className={`chat-permission__option ${scope ? `chat-permission__option--${scope.key}` : ''}`}
              >
                <button
                  type="button"
                  className={`btn btn--small ${
                    allow ? 'btn--primary-soft' : 'btn--danger-soft'
                  } ${scope?.key === 'session' ? 'chat-permission__option-button--session' : ''}`}
                  disabled={responding || pendingPermissionId !== null}
                  onClick={() => onRespondPermission(part.permissionId, option.optionId)}
                >
                  {option.name}
                </button>
                {scope ? (
                  <span
                    className={`chat-permission__scope-badge chat-permission__scope-badge--${scope.key}`}
                    title={
                      scope.key === 'session'
                        ? 'Allows this tool for the rest of the session'
                        : 'Allows this tool once'
                    }
                  >
                    {scope.label}
                  </span>
                ) : null}
              </div>
            )
          })}
          <button
            type="button"
            className="btn btn--ghost btn--small chat-permission__cancel"
            disabled={responding || pendingPermissionId !== null}
            onClick={() => onRespondPermission(part.permissionId, null)}
          >
            Cancel
          </button>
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
})

const ErrorCard = memo(function ErrorCard({
  part,
  retryText,
  onRetryMessage
}: {
  part: ErrorPart
  retryText: string | null
  onRetryMessage: (text: string) => void
}) {
  return (
    <div className="chat-error-part" role="alert">
      <div className="chat-error-part__icon" aria-hidden="true">
        <Icon name="alert" size={17} />
      </div>
      <div className="chat-error-part__body">
        <div className="chat-error-part__title">Agent error</div>
        <p className="chat-error-part__message">{part.message}</p>
        {part.hint ? <p className="chat-error-part__hint">{part.hint}</p> : null}
        {retryText ? (
          <div className="chat-error-part__actions">
            <button
              type="button"
              className="btn btn--secondary btn--small chat-error-part__retry"
              onClick={() => onRetryMessage(retryText)}
            >
              <Icon name="refresh" size={13} />
              Retry last message
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
})

const DiffView = memo(function DiffView({ diff }: { diff: string }) {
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
})

function changeIcon(status: ChangeFileEntry['status']): 'plus' | 'pencil' | 'trash' {
  if (status === 'added') return 'plus'
  if (status === 'deleted') return 'trash'
  return 'pencil'
}

const ChangesCard = memo(function ChangesCard({
  part,
  locked,
  busy,
  error,
  onChangeAction,
  studioReady,
  studioPlaying,
  playtestBusy,
  onRunPlaytest
}: {
  part: ChangesPart
  locked: boolean
  busy: boolean
  error: string | undefined
  onChangeAction: (part: ChangesPart, action: 'accept' | 'revert', path: string | null) => void
  studioReady: boolean
  studioPlaying: boolean
  playtestBusy: boolean
  onRunPlaytest: () => void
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
          <div className="chat-changes__eyebrow">
            <span
              className={`chat-changes__dot ${
                pendingCount > 0 ? 'chat-changes__dot--pending' : 'chat-changes__dot--accepted'
              }`}
              aria-hidden="true"
            />
            Changes in this turn
          </div>
          <div className="chat-changes__title">
            {part.files.length} file{part.files.length === 1 ? '' : 's'} changed
          </div>
          <div className="chat-changes__stats">
            <span className="diff-stat diff-stat--add">+{additions}</span>
            <span className="diff-stat diff-stat--del">−{deletions}</span>
            <span>{pendingCount > 0 ? `${pendingCount} pending review` : 'All reviewed'}</span>
          </div>
        </div>
        <div className="chat-changes__actions">
          {studioReady ? (
            <button
              type="button"
              className="btn btn--ghost btn--small chat-changes__playtest"
              data-testid="changes-run-playtest"
              disabled={playtestBusy}
              title={
                studioPlaying
                  ? 'Stop the playtest running in Roblox Studio'
                  : 'Run a playtest in Roblox Studio to try these changes'
              }
              onClick={onRunPlaytest}
            >
              <Icon name={studioPlaying ? 'stop' : 'play'} size={13} />
              {playtestBusy ? 'Working…' : studioPlaying ? 'Stop Playtest' : 'Run Playtest'}
            </button>
          ) : null}
          {pendingCount > 0 ? (
            <div className="chat-changes__bulk">
              <button
                type="button"
                className="btn btn--small btn--primary"
                disabled={locked || busy}
                onClick={() => onChangeAction(part, 'accept', null)}
              >
                Accept all
              </button>
              <button
                type="button"
                className="btn btn--small btn--secondary"
                disabled={locked || busy}
                onClick={() => onChangeAction(part, 'revert', null)}
              >
                Revert all
              </button>
            </div>
          ) : null}
        </div>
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
                        onClick={() => onChangeAction(part, 'accept', file.path)}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--small change-file__revert"
                        disabled={locked || busy}
                        onClick={() => onChangeAction(part, 'revert', file.path)}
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
})

export const ChatTimeline = memo(function ChatTimeline({
  parts,
  agentName,
  projectPath,
  projectId,
  sessionState,
  pendingPermissionId,
  onRespondPermission,
  changesLocked,
  changeBusy,
  changeErrors,
  onChangeAction,
  onEditMessage,
  onRetryMessage
}: ChatTimelineProps) {
  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache | null
  }>(() => ({
    projectId: projectId ?? '',
    cache: projectId ? getStudioCache(projectId) : null
  }))
  const [playtestBusy, setPlaytestBusy] = useState(false)
  const playtestBusyRef = useRef(false)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId

  useEffect(() => {
    const id = projectId ?? ''
    playtestBusyRef.current = false
    setPlaytestBusy(false)
    if (!id) {
      setCacheState({ projectId: '', cache: null })
      return
    }
    setCacheState({ projectId: id, cache: getStudioCache(id) })
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
  }, [projectId])

  const studioCache =
    cacheState.projectId === (projectId ?? '')
      ? cacheState.cache
      : projectId
        ? getStudioCache(projectId)
        : null
  const studioStatus = studioCache?.status ?? null
  const activeStudio = studioStatus
    ? (studioStatus.studios.find((studio) => studio.id === studioCache?.selectedStudioId) ??
      studioStatus.studios[0] ??
      null)
    : null
  const studioReady = Boolean(
    studioStatus &&
    studioStatus.mcp.state === 'connected' &&
    studioStatus.mcp.supported &&
    activeStudio
  )
  const studioPlaying = Boolean(activeStudio?.isPlaying)

  async function handleRunPlaytest(): Promise<void> {
    const targetProjectId = projectId
    if (!targetProjectId || !activeStudio || !studioReady || playtestBusyRef.current) {
      return
    }
    const targetStudioId = activeStudio.id
    const isStart = !activeStudio.isPlaying
    playtestBusyRef.current = true
    setPlaytestBusy(true)
    try {
      const result = await window.roblue.studio.setPlay(
        targetProjectId,
        targetStudioId,
        isStart
      )
      if (result.ok && projectIdRef.current === targetProjectId) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // The Studio cockpit surfaces action failures.
    } finally {
      playtestBusyRef.current = false
      if (projectIdRef.current === targetProjectId) {
        setPlaytestBusy(false)
      }
    }
  }

  const canRetryMessage = sessionState === 'ready' || sessionState === 'error'
  let lastUserText: string | null = null

  return (
    <div className="chat-parts">
      {parts.map((part) => {
        switch (part.kind) {
          case 'user_message':
            lastUserText = part.text
            return (
              <UserMessage
                key={part.id}
                part={part}
                canEdit={canRetryMessage}
                canRetry={canRetryMessage}
                onEditMessage={onEditMessage}
                onRetryMessage={onRetryMessage}
              />
            )
          case 'agent_message':
            return <AgentMessage key={part.id} part={part} agentName={agentName} />
          case 'thinking':
            return <ThinkingCard key={part.id} part={part} />
          case 'plan':
            return <PlanCard key={part.id} part={part} />
          case 'tool_call':
            return <ToolCallCard key={part.id} part={part} />
          case 'permission':
            return (
              <PermissionCard
                key={part.id}
                part={part}
                projectPath={projectPath}
                pendingPermissionId={pendingPermissionId}
                onRespondPermission={onRespondPermission}
              />
            )
          case 'error':
            return (
              <ErrorCard
                key={part.id}
                part={part}
                retryText={canRetryMessage ? lastUserText : null}
                onRetryMessage={onRetryMessage}
              />
            )
          case 'changes':
            return (
              <ChangesCard
                key={part.id}
                part={part}
                locked={changesLocked}
                busy={changeBusy}
                error={changeErrors[part.id]}
                onChangeAction={onChangeAction}
                studioReady={studioReady}
                studioPlaying={studioPlaying}
                playtestBusy={playtestBusy}
                onRunPlaytest={() => void handleRunPlaytest()}
              />
            )
          default:
            return null
        }
      })}
    </div>
  )
})
