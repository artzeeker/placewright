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

interface GitHistoryPanelProps {
  projectId: string
  history: GitHistory | null
  loading: boolean
  busy: boolean
  githubRepo: GitHubRepoInfo | null
  onLoadMore: () => void
  onOpenGitHub: (url: string) => void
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
  const [selectedHash, setSelectedHash] = useState<string | null>(null)
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const layout = useMemo(
    () => layoutCommitGraph(history?.commits ?? []),
    [history?.commits]
  )
  const rowByHash = useMemo(
    () => new Map(layout.rows.map((row) => [row.hash, row])),
    [layout.rows]
  )

  useEffect(() => {
    setSelectedHash(null)
    setDetail(null)
    setDetailError(null)
  }, [projectId])

  useEffect(() => {
    if (!history) {
      return
    }
    setSelectedHash((previous) => {
      if (previous && history.commits.some((commit) => commit.hash === previous)) {
        return previous
      }
      return history.commits[0]?.hash ?? null
    })
  }, [history])

  useEffect(() => {
    if (!selectedHash) {
      setDetail(null)
      setDetailLoading(false)
      setDetailError(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    void (async () => {
      try {
        const result = await window.placewright.git.commitDetail(projectId, selectedHash)
        if (cancelled) return
        if (!result.ok) {
          setDetail(null)
          setDetailError(result.error)
          return
        }
        setDetail(result.value)
      } catch (caught) {
        if (!cancelled) {
          setDetail(null)
          setDetailError(
            caught instanceof Error ? caught.message : 'Could not load commit details.'
          )
        }
      } finally {
        if (!cancelled) setDetailLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, selectedHash])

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
              const isSelected = selectedHash === commit.hash
              return (
                <button
                  type="button"
                  key={commit.hash}
                  className={`commit-row ${isSelected ? 'is-selected' : ''}`}
                  aria-pressed={isSelected}
                  data-testid="commit-row"
                  data-hash={commit.hash}
                  onClick={() => setSelectedHash(commit.hash)}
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
            {history.hasMore ? (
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
            ) : detailError ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{detailError}</span>
              </div>
            ) : detail ? (
              <>
                <div className="commit-detail__head">
                  <div className="commit-detail__titles">
                    <strong>{detail.commit.subject}</strong>
                    <span className="commit-detail__meta">
                      <code title={detail.commit.hash}>{detail.commit.hash}</code>
                      <span>
                        {detail.commit.authorName} &lt;{detail.commit.authorEmail}&gt;
                      </span>
                      <span title={detail.commit.committedAt}>
                        {new Date(detail.commit.committedAt).toLocaleString()}
                      </span>
                    </span>
                    {detail.commit.refs.length > 0 ? (
                      <span className="commit-row__refs">
                        {detail.commit.refs.map((ref) => (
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
                        onOpenGitHub(`${githubRepo.webUrl}/commit/${detail.commit.hash}`)
                      }
                    >
                      <Icon name="external" size={13} />
                      Open on GitHub
                    </button>
                  ) : null}
                </div>
                {detail.body && detail.body !== detail.commit.subject ? (
                  <pre className="commit-detail__body">{detail.body}</pre>
                ) : null}
                <div className="commit-detail__patch-wrap">
                  <pre className="commit-patch" data-testid="commit-patch">
                    {detail.patch.trim() || 'No patch content available for this commit.'}
                  </pre>
                  {detail.truncated ? (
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
