import { useEffect, useMemo, useState } from 'react'
import type {
  GitCommitDetail,
  GitHubRepoInfo,
  GitHistory
} from '@shared/contracts'
import { CommitGraph } from './CommitGraph'
import { Icon } from './Icon'
import { formatRelativeTime } from '../lib/format'
import { layoutCommitGraph } from '../lib/gitGraph'

const HISTORY_CAP = 500

interface GitHistoryPanelProps {
  projectId: string
  history: GitHistory | null
  loading: boolean
  busy: boolean
  githubRepo: GitHubRepoInfo | null
  onLoadMore: () => void
  onOpenGitHub: (url: string) => void
}

interface SelectedCommit {
  projectId: string
  hash: string
}

interface DetailState {
  projectId: string
  hash: string
  detail: GitCommitDetail
}

interface DetailErrorState {
  projectId: string
  hash: string
  message: string
}

function patchLineClass(line: string): string {
  if (line.startsWith('@@')) return 'commit-patch__line--hunk'
  if (
    line.startsWith('diff --git') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode') ||
    line.startsWith('old mode') ||
    line.startsWith('new mode') ||
    line.startsWith('similarity index') ||
    line.startsWith('rename from') ||
    line.startsWith('rename to') ||
    line.startsWith('Binary files')
  ) {
    return 'commit-patch__line--meta'
  }
  if (line.startsWith('+')) return 'commit-patch__line--add'
  if (line.startsWith('-')) return 'commit-patch__line--del'
  return 'commit-patch__line--context'
}

export function GitHistoryPanel({
  projectId,
  history,
  loading,
  busy,
  githubRepo,
  onLoadMore,
  onOpenGitHub
}: GitHistoryPanelProps): React.JSX.Element {
  const [selected, setSelected] = useState<SelectedCommit | null>(null)
  const [detail, setDetail] = useState<DetailState | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<DetailErrorState | null>(null)

  const layout = useMemo(
    () => layoutCommitGraph(history?.commits ?? []),
    [history?.commits]
  )
  const rowByHash = useMemo(
    () => new Map(layout.rows.map((row) => [row.hash, row])),
    [layout.rows]
  )
  const activeSelected =
    selected && selected.projectId === projectId ? selected.hash : null
  const activeDetail =
    detail &&
    detail.projectId === projectId &&
    detail.hash === activeSelected
      ? detail.detail
      : null
  const activeDetailError =
    detailError &&
    detailError.projectId === projectId &&
    detailError.hash === activeSelected
      ? detailError.message
      : null

  const patchLines = useMemo(() => {
    const patch = activeDetail?.patch ?? ''
    if (!patch.trim()) return []
    const lines = patch.replace(/\r\n/g, '\n').split('\n')
    while (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop()
    }
    return lines
  }, [activeDetail?.patch])

  useEffect(() => {
    setSelected(null)
    setDetail(null)
    setDetailLoading(false)
    setDetailError(null)
  }, [projectId])

  useEffect(() => {
    if (!history) return
    setSelected((previous) => {
      if (
        previous &&
        previous.projectId === projectId &&
        history.commits.some((commit) => commit.hash === previous.hash)
      ) {
        return previous
      }
      const firstHash = history.commits[0]?.hash
      return firstHash ? { projectId, hash: firstHash } : null
    })
  }, [history, projectId])

  useEffect(() => {
    if (!activeSelected) {
      setDetail(null)
      setDetailLoading(false)
      setDetailError(null)
      return
    }
    let cancelled = false
    setDetail(null)
    setDetailLoading(true)
    setDetailError(null)
    void (async () => {
      try {
        const result = await window.placewright.git.commitDetail(projectId, activeSelected)
        if (cancelled) return
        if (!result.ok) {
          setDetailError({ projectId, hash: activeSelected, message: result.error })
          return
        }
        setDetail({ projectId, hash: activeSelected, detail: result.value })
      } catch (caught) {
        if (!cancelled) {
          setDetailError({
            projectId,
            hash: activeSelected,
            message:
              caught instanceof Error ? caught.message : 'Could not load commit details.'
          })
        }
      } finally {
        if (!cancelled) setDetailLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, activeSelected])

  const reachedHistoryCap =
    history !== null && history.commits.length >= HISTORY_CAP

  return (
    <div className="git-panel git-history-panel" data-testid="git-history">
      <div className="git-panel__head">
        <div>
          <h2>History</h2>
          <p>Commit graph across local branches, remote-tracking branches, and tags.</p>
        </div>
      </div>

      {loading && !history ? (
        <div className="git-panel__loading" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Loading commits…</p>
        </div>
      ) : !history || history.commits.length === 0 ? (
        <div className="git-panel__empty" data-testid="history-empty">
          <Icon name="git" size={26} />
          <h3>No commits yet</h3>
          <p>Stage files and create the first commit on the left. History and the graph will appear here.</p>
        </div>
      ) : (
        <div className="git-history__layout">
          <div className="commit-list" data-testid="commit-list">
            {history.commits.map((commit) => {
              const row = rowByHash.get(commit.hash)
              if (!row) return null
              const isSelected = activeSelected === commit.hash
              return (
                <button
                  type="button"
                  key={commit.hash}
                  className={`commit-row ${isSelected ? 'is-selected' : ''}`}
                  aria-pressed={isSelected}
                  data-testid="commit-row"
                  data-hash={commit.hash}
                  onClick={() => setSelected({ projectId, hash: commit.hash })}
                >
                  <CommitGraph row={row} maxLanes={layout.maxLanes} />
                  <span className="commit-row__body">
                    <span className="commit-row__subject">{commit.subject}</span>
                    <span className="commit-row__meta">
                      <code>{commit.shortHash}</code>
                      <span>{commit.authorName}</span>
                      <span title={commit.committedAt}>
                        {formatRelativeTime(commit.committedAt)}
                      </span>
                    </span>
                    {commit.refs.length > 0 ? (
                      <span className="commit-row__refs">
                        {commit.refs.map((ref) => (
                          <span
                            key={`${ref.kind}-${ref.name}`}
                            className={`ref-badge ref-badge--${ref.kind} ${
                              ref.current ? 'is-current' : ''
                            }`}
                            title={
                              ref.kind === 'branch'
                                ? ref.current
                                  ? 'Current branch (HEAD)'
                                  : 'Local branch'
                                : ref.kind === 'tag'
                                  ? 'Tag'
                                  : 'Remote-tracking branch'
                            }
                          >
                            {ref.name}
                            {ref.kind === 'branch' && ref.current ? (
                              <span className="ref-badge__head">HEAD</span>
                            ) : null}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                </button>
              )
            })}
            {reachedHistoryCap ? (
              <div className="commit-list__more commit-list__cap" data-testid="history-cap">
                <span>Showing latest {HISTORY_CAP} commits</span>
              </div>
            ) : history.hasMore ? (
              <div className="commit-list__more">
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={onLoadMore}
                  disabled={loading || busy}
                >
                  {loading ? 'Loading…' : 'Load more commits'}
                </button>
              </div>
            ) : null}
          </div>

          <div className="commit-detail" data-testid="commit-detail">
            {detailLoading ? (
              <div className="git-panel__loading" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>Loading commit…</p>
              </div>
            ) : activeDetailError ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{activeDetailError}</span>
              </div>
            ) : activeDetail ? (
              <>
                <div className="commit-detail__head">
                  <div className="commit-detail__titles">
                    <strong>{activeDetail.commit.subject}</strong>
                    <span className="commit-detail__meta">
                      <code title={activeDetail.commit.hash}>{activeDetail.commit.hash}</code>
                      <span>
                        {activeDetail.commit.authorName} &lt;{activeDetail.commit.authorEmail}&gt;
                      </span>
                      <span title={activeDetail.commit.committedAt}>
                        {new Date(activeDetail.commit.committedAt).toLocaleString()}
                      </span>
                    </span>
                    {activeDetail.commit.refs.length > 0 ? (
                      <span className="commit-row__refs">
                        {activeDetail.commit.refs.map((ref) => (
                          <span
                            key={`detail-${ref.kind}-${ref.name}`}
                            className={`ref-badge ref-badge--${ref.kind} ${
                              ref.current ? 'is-current' : ''
                            }`}
                          >
                            {ref.name}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </div>
                  {githubRepo ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() =>
                        onOpenGitHub(`${githubRepo.webUrl}/commit/${activeDetail.commit.hash}`)
                      }
                    >
                      <Icon name="external" size={13} />
                      Open on GitHub
                    </button>
                  ) : null}
                </div>
                {activeDetail.body && activeDetail.body !== activeDetail.commit.subject ? (
                  <pre className="commit-detail__body">{activeDetail.body}</pre>
                ) : null}
                <div className="commit-detail__patch-wrap">
                  <pre className="commit-patch" data-testid="commit-patch">
                    {patchLines.length > 0 ? (
                      patchLines.map((line, index) => (
                        <span
                          key={index}
                          className={`commit-patch__line ${patchLineClass(line)}`}
                        >
                          {line === '' ? '\u00a0' : line}
                        </span>
                      ))
                    ) : (
                      <span className="commit-patch__line commit-patch__line--meta">
                        No patch content available for this commit.
                      </span>
                    )}
                  </pre>
                  {activeDetail.truncated ? (
                    <p className="git-panel__note">
                      Patch truncated to keep the interface responsive.
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="git-panel__empty">
                <Icon name="git" size={22} />
                <p>Select a commit to inspect its message, refs, and patch.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
