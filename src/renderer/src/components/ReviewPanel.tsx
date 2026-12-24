import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeFileEntry,
  ChangesPart,
  ChatSessionState,
  Project
} from '@shared/contracts'
import { Icon } from './Icon'
import { SideBySideDiff } from './SideBySideDiff'
import { StatusPill } from './StatusPill'
import { useConfirmDialog } from './ConfirmDialog'
import {
  changeDecisionLabel,
  changeDecisionTone,
  changeStatusLabel,
  changeStatusTone
} from '../lib/chat'

interface ReviewEntry {
  sessionId: string
  sessionTitle: string
  sessionState: ChatSessionState
  part: ChangesPart
}

interface SelectedFile {
  sessionId: string
  partId: string
  path: string
}

interface SessionMeta {
  title: string
  state: ChatSessionState
}

interface ReviewPanelProps {
  project: Project
  onGoChat: () => void
  onFilesChanged?: () => void
  onOpenInEditor?: (relativePath: string) => void
}

function sortEntries(entries: ReviewEntry[]): ReviewEntry[] {
  return [...entries].sort((left, right) =>
    right.part.createdAt.localeCompare(left.part.createdAt)
  )
}

async function fetchReviewEntries(projectId: string): Promise<ReviewEntry[]> {
  const result = await window.placewright.chat.listChanges(projectId)
  if (!result.ok) {
    throw new Error(result.error)
  }
  return sortEntries(result.value)
}

function sessionIsRunning(state: ChatSessionState): boolean {
  return state === 'starting' || state === 'running' || state === 'cancelling'
}

function revertConfirmation(targets: ChangeFileEntry[], singlePath: string | null): string {
  const hasAdded = targets.some((file) => file.status === 'added')
  if (singlePath === null) {
    return `Revert ${targets.length} pending change${targets.length === 1 ? '' : 's'}?\n\n${
      hasAdded ? 'New files created in this turn will be deleted. ' : ''
    }Modified or deleted files will be restored to their state before this turn.`
  }
  return targets[0].status === 'added'
    ? `Revert added file "${singlePath}"?\n\nThe file will be deleted from the project.`
    : `Revert changes to "${singlePath}"?\n\nThe file will be restored to its state before this turn.`
}

export function ReviewPanel({
  project,
  onGoChat,
  onFilesChanged,
  onOpenInEditor
}: ReviewPanelProps): React.JSX.Element {
  const [entries, setEntries] = useState<ReviewEntry[]>([])
  const [selected, setSelected] = useState<SelectedFile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)

  const { confirm, dialog } = useConfirmDialog()
  const projectIdRef = useRef(project.id)
  projectIdRef.current = project.id
  const lastFetchProjectRef = useRef<string | null>(null)
  const sessionMetaRef = useRef<Map<string, SessionMeta>>(new Map())
  const onFilesChangedRef = useRef(onFilesChanged)
  onFilesChangedRef.current = onFilesChanged

  // Single push subscription: patch session metadata and change parts in place
  // instead of refetching the whole list on every accept/revert or turn update.
  useEffect(() => {
    return window.placewright.chat.onEvent((event) => {
      const currentProjectId = projectIdRef.current
      if (event.type === 'session_updated') {
        const session = event.session
        if (session.projectId !== currentProjectId) {
          return
        }
        sessionMetaRef.current.set(session.id, {
          title: session.title,
          state: session.state
        })
        setEntries((previous) => {
          let changed = false
          const next = previous.map((entry) => {
            if (entry.sessionId !== session.id) {
              return entry
            }
            if (
              entry.sessionTitle === session.title &&
              entry.sessionState === session.state
            ) {
              return entry
            }
            changed = true
            return {
              ...entry,
              sessionTitle: session.title,
              sessionState: session.state
            }
          })
          return changed ? next : previous
        })
        return
      }

      if (event.type === 'session_removed') {
        sessionMetaRef.current.delete(event.sessionId)
        setEntries((previous) => {
          const next = previous.filter((entry) => entry.sessionId !== event.sessionId)
          return next.length === previous.length ? previous : next
        })
        setSelected((previous) =>
          previous?.sessionId === event.sessionId ? null : previous
        )
        return
      }

      if (
        (event.type === 'part_created' || event.type === 'part_updated') &&
        event.part.kind === 'changes'
      ) {
        const sessionId = event.sessionId
        const part = event.part
        const meta = sessionMetaRef.current.get(sessionId)
        if (!meta) {
          // Unknown session (e.g. a brand new turn started after this panel
          // mounted): fall back to one refresh so it can be discovered.
          setRefreshTick((tick) => tick + 1)
          return
        }
        setEntries((previous) => {
          const index = previous.findIndex(
            (entry) => entry.sessionId === sessionId && entry.part.id === part.id
          )
          if (index >= 0) {
            const existing = previous[index]
            if (
              existing.part === part &&
              existing.sessionTitle === meta.title &&
              existing.sessionState === meta.state
            ) {
              return previous
            }
            const next = previous.slice()
            next[index] = {
              ...existing,
              part,
              sessionTitle: meta.title,
              sessionState: meta.state
            }
            return sortEntries(next)
          }
          return sortEntries([
            ...previous,
            {
              sessionId,
              sessionTitle: meta.title,
              sessionState: meta.state,
              part
            }
          ])
        })
      }
    })
  }, [])

  useEffect(() => {
    if (lastFetchProjectRef.current !== project.id) {
      lastFetchProjectRef.current = project.id
      sessionMetaRef.current.clear()
      setEntries([])
      setSelected(null)
      setError(null)
      setActionError(null)
      setBusyKey(null)
    }
    let cancelled = false
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const next = await fetchReviewEntries(project.id)
        if (cancelled) {
          return
        }
        const meta = sessionMetaRef.current
        for (const entry of next) {
          if (!meta.has(entry.sessionId)) {
            meta.set(entry.sessionId, {
              title: entry.sessionTitle,
              state: entry.sessionState
            })
          }
        }
        setEntries(next)
        setSelected((previous) => {
          if (
            previous &&
            next.some(
              (entry) =>
                entry.sessionId === previous.sessionId &&
                entry.part.id === previous.partId &&
                entry.part.files.some((file) => file.path === previous.path)
            )
          ) {
            return previous
          }
          const firstEntry = next[0]
          const firstFile = firstEntry?.part.files[0]
          return firstEntry && firstFile
            ? {
                sessionId: firstEntry.sessionId,
                partId: firstEntry.part.id,
                path: firstFile.path
              }
            : null
        })
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load agent changes.')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [project.id, refreshTick])

  const selectedEntry = useMemo(
    () =>
      selected
        ? entries.find(
            (entry) =>
              entry.sessionId === selected.sessionId && entry.part.id === selected.partId
          )
        : undefined,
    [entries, selected]
  )
  const selectedFile = selectedEntry?.part.files.find(
    (file) => file.path === selected?.path
  )
  const selectedLocked = selectedEntry ? sessionIsRunning(selectedEntry.sessionState) : false

  async function handleDecide(
    entry: ReviewEntry,
    action: 'accept' | 'revert',
    singlePath: string | null
  ): Promise<void> {
    if (busyKey !== null || sessionIsRunning(entry.sessionState)) {
      return
    }
    const pendingFiles = entry.part.files.filter((file) => file.decision === 'pending')
    const targets =
      singlePath === null
        ? pendingFiles
        : pendingFiles.filter((file) => file.path === singlePath)
    if (targets.length === 0) {
      return
    }
    if (action === 'revert') {
      const confirmed = await confirm({
        title: singlePath === null ? 'Revert changes?' : 'Revert file?',
        message: revertConfirmation(targets, singlePath),
        confirmLabel: 'Revert',
        tone: 'danger'
      })
      if (!confirmed) {
        return
      }
    }

    const projectIdAtStart = project.id
    if (projectIdRef.current !== projectIdAtStart) {
      return
    }
    setBusyKey(`${entry.part.id}:${action}:${singlePath ?? '*'}`)
    setActionError(null)
    try {
      const result = await window.placewright.chat.decideChanges(
        entry.sessionId,
        entry.part.turnId,
        action,
        singlePath === null ? null : [singlePath]
      )
      if (projectIdRef.current !== projectIdAtStart) {
        return
      }
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      const updated = result.value
      setEntries((previous) => {
        const existing = previous.find(
          (item) => item.sessionId === entry.sessionId && item.part.id === updated.id
        )
        if (!existing) {
          return previous
        }
        return previous.map((item) =>
          item.sessionId === entry.sessionId && item.part.id === updated.id
            ? { ...item, part: updated }
            : item
        )
      })
      onFilesChangedRef.current?.()
    } catch (caught) {
      if (projectIdRef.current === projectIdAtStart) {
        setActionError(caught instanceof Error ? caught.message : 'The review action failed.')
      }
    } finally {
      if (projectIdRef.current === projectIdAtStart) {
        setBusyKey(null)
      }
    }
  }

  const busy = busyKey !== null

  return (
    <div className="review-panel" data-testid="review-panel">
      <div className="review-panel__head">
        <div>
          <h2>Agent changes</h2>
          <p>Review each turn side by side, then accept or revert individual files or the turn.</p>
        </div>
        <button
          type="button"
          className="btn btn--secondary btn--small"
          onClick={() => setRefreshTick((tick) => tick + 1)}
          disabled={loading || busy}
        >
          <Icon name="refresh" size={14} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {actionError ? (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert" size={16} />
          <span>{actionError}</span>
          <button
            type="button"
            className="global-error__close"
            aria-label="Dismiss review error"
            onClick={() => setActionError(null)}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className="review-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Loading agent changes…</p>
        </div>
      ) : error && entries.length === 0 ? (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      ) : entries.length === 0 ? (
        <div className="review-empty" data-testid="review-empty">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="columns" size={26} />
          </div>
          <h3>No agent changes to review yet</h3>
          <p>
            Ask an agent in Chat to edit files. Each turn&apos;s changes appear here with a
            side-by-side before/after diff you can accept or revert.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoChat}>
            <Icon name="message" size={16} />
            Open Chat
          </button>
        </div>
      ) : (
        <div className="review-content">
          <div className="review-list" data-testid="review-list">
            {error ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{error}</span>
              </div>
            ) : null}
            {entries.map((entry) => {
              const pending = entry.part.files.filter((file) => file.decision === 'pending')
              const locked = sessionIsRunning(entry.sessionState)
              return (
                <section
                  className="review-set"
                  key={`${entry.sessionId}:${entry.part.id}`}
                  data-testid="review-set"
                >
                  <div className="review-set__head">
                    <div className="review-set__title">
                      <strong>{entry.sessionTitle}</strong>
                      <span>
                        {new Date(entry.part.createdAt).toLocaleString()} ·{' '}
                        {pending.length > 0 ? `${pending.length} pending` : 'All reviewed'}
                      </span>
                    </div>
                    {pending.length > 0 && !locked ? (
                      <div className="review-actions">
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() => void handleDecide(entry, 'accept', null)}
                          disabled={busy}
                        >
                          Accept all
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => void handleDecide(entry, 'revert', null)}
                          disabled={busy}
                        >
                          Revert all
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {locked ? (
                    <p className="review-set__lock">
                      <Icon name="info" size={14} />
                      This session is busy. Refresh after the current turn finishes to review.
                    </p>
                  ) : null}

                  <div className="review-files">
                    {entry.part.files.map((file) => {
                      const isSelected =
                        selected?.sessionId === entry.sessionId &&
                        selected.partId === entry.part.id &&
                        selected.path === file.path
                      return (
                        <div className="review-file-row" key={file.path}>
                          <button
                            type="button"
                            className={`review-file ${isSelected ? 'is-selected' : ''}`}
                            aria-pressed={isSelected}
                            data-testid={`review-file-${file.path}`}
                            data-path={file.path}
                            onClick={() =>
                              setSelected({
                                sessionId: entry.sessionId,
                                partId: entry.part.id,
                                path: file.path
                              })
                            }
                          >
                            <span
                              className={`review-file__status review-file__status--${file.status}`}
                            >
                              {changeStatusLabel(file.status)}
                            </span>
                            <span className="review-file__path">{file.path}</span>
                            <span className="review-file__stats">
                              <span className="diff-stat diff-stat--add">+{file.additions}</span>
                              <span className="diff-stat diff-stat--del">-{file.deletions}</span>
                            </span>
                            <StatusPill tone={changeDecisionTone(file.decision)}>
                              {changeDecisionLabel(file.decision)}
                            </StatusPill>
                          </button>
                          {file.status !== 'deleted' && onOpenInEditor ? (
                            <button
                              type="button"
                              className="btn btn--ghost btn--small review-file__open"
                              title={`Open ${file.path} in editor`}
                              onClick={() => onOpenInEditor(file.path)}
                            >
                              Open in Editor
                            </button>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>

          <div
            className="review-detail"
            data-testid="review-detail"
            data-path={selectedFile?.path ?? ''}
          >
            {selectedEntry && selectedFile ? (
              <>
                <div className="review-detail__head">
                  <div className="review-detail__title">
                    <strong>{selectedFile.path}</strong>
                    <div className="review-detail__pills">
                      <StatusPill tone={changeStatusTone(selectedFile.status)}>
                        {changeStatusLabel(selectedFile.status)}
                      </StatusPill>
                      <StatusPill tone={changeDecisionTone(selectedFile.decision)}>
                        {changeDecisionLabel(selectedFile.decision)}
                      </StatusPill>
                      <span className="diff-stat diff-stat--add">
                        +{selectedFile.additions}
                      </span>
                      <span className="diff-stat diff-stat--del">
                        -{selectedFile.deletions}
                      </span>
                    </div>
                  </div>
                  {selectedFile.decision === 'pending' && !selectedLocked ? (
                    <div className="review-actions">
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleDecide(selectedEntry, 'accept', selectedFile.path)}
                        disabled={busy}
                      >
                        <Icon name="check" size={14} />
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--small"
                        onClick={() => void handleDecide(selectedEntry, 'revert', selectedFile.path)}
                        disabled={busy}
                      >
                        Revert
                      </button>
                    </div>
                  ) : null}
                </div>
                <div className="review-detail__diff">
                  <SideBySideDiff file={selectedFile} />
                </div>
              </>
            ) : (
              <div className="review-detail__placeholder">
                <Icon name="columns" size={24} />
                <p>Select a changed file to view its side-by-side diff.</p>
              </div>
            )}
          </div>
        </div>
      )}
      {dialog}
    </div>
  )
}
