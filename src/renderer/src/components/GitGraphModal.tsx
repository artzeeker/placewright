import { useEffect, useMemo, useState } from 'react'
import type { GitCommitSummary } from '@shared/contracts'
import type { GitWorkspaceController } from '../hooks/useGitWorkspace'
import { CommitGraph } from './CommitGraph'
import { FileTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'
import { layoutCommitGraph } from '../lib/gitGraph'
import { copyTextToClipboard } from '../lib/streamText'

interface GitGraphModalProps {
  git: GitWorkspaceController
  onClose: () => void
}

interface PatchFileSummary {
  path: string
  additions: number
  deletions: number
}

function formatCommitDate(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  return date.toLocaleString('en-US', {
    month: 'numeric',
    day: 'numeric',
    year: '2-digit',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function parsePatchFiles(patch: string): PatchFileSummary[] {
  const files: PatchFileSummary[] = []
  const byPath = new Map<string, PatchFileSummary>()
  let current: PatchFileSummary | null = null
  for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (header) {
      const next = header[2]
      current = byPath.get(next) ?? { path: next, additions: 0, deletions: 0 }
      if (!byPath.has(next)) {
        byPath.set(next, current)
        files.push(current)
      }
      continue
    }
    if (!current) continue
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) current.additions += 1
    else if (line.startsWith('-')) current.deletions += 1
  }
  return files
}

export function GitGraphModal({
  git,
  onClose
}: GitGraphModalProps): React.JSX.Element {
  const [branchFilter, setBranchFilter] = useState('all')
  const [hashCopied, setHashCopied] = useState(false)
  const commits = useMemo(() => git.history?.commits ?? [], [git.history?.commits])
  const branches = useMemo(() => git.branches ?? [], [git.branches])

  const visibleCommits = useMemo(() => {
    if (branchFilter === 'all') return commits
    const branch = branches.find((entry) => entry.name === branchFilter)
    if (!branch?.lastCommitHash) return commits
    const byHash = new Map(commits.map((commit) => [commit.hash, commit]))
    const reachable = new Set<string>()
    const stack = [branch.lastCommitHash]
    while (stack.length > 0) {
      const hash = stack.pop()!
      if (reachable.has(hash)) continue
      reachable.add(hash)
      const commit = byHash.get(hash)
      if (!commit) continue
      for (const parent of commit.parents) {
        if (!reachable.has(parent)) stack.push(parent)
      }
    }
    return commits.filter((commit) => reachable.has(commit.hash))
  }, [branchFilter, branches, commits])

  const layout = useMemo(() => layoutCommitGraph(visibleCommits), [visibleCommits])
  const rowByHash = useMemo(
    () => new Map(layout.rows.map((row) => [row.hash, row])),
    [layout.rows]
  )

  const commitDetail = git.commitDetail
  const selectedCommit: GitCommitSummary | null = useMemo(() => {
    if (commitDetail?.commit) return commitDetail.commit
    return commits.find((commit) => commit.hash === git.selectedCommitHash) ?? null
  }, [commitDetail, commits, git.selectedCommitHash])

  const detailPatch = commitDetail?.patch ?? ''
  const patchFiles = useMemo(
    () => parsePatchFiles(detailPatch),
    [detailPatch]
  )

  useEffect(() => {
    if (visibleCommits.length === 0) return
    const current = git.selectedCommitHash
    if (!current || !visibleCommits.some((commit) => commit.hash === current)) {
      git.handleSelectCommit(visibleCommits[0].hash, false)
    }
  }, [git, visibleCommits])

  useEffect(() => {
    setHashCopied(false)
  }, [selectedCommit?.hash])

  useEffect(() => {
    if (!hashCopied) return undefined
    const timer = window.setTimeout(() => setHashCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [hashCopied])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (
        document.querySelector('[role="alertdialog"]') ||
        document.querySelector('[data-testid="quick-open-dialog"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <section
      className="git-graph-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Git graph"
      data-testid="git-graph-modal"
    >
      <header className="git-graph-modal__head">
        <div className="git-graph-modal__title">
          <Icon name="git" size={15} />
          <strong>Graph</strong>
        </div>
        <div className="git-graph-modal__tools">
          <select
            className="git-graph-modal__filter"
            aria-label="Branch filter"
            data-testid="git-graph-branch-filter"
            value={branchFilter}
            onChange={(event) => setBranchFilter(event.target.value)}
          >
            <option value="all">All branches</option>
            {branches.map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={git.handleRefresh}
            disabled={git.busy}
          >
            <Icon name="refresh" size={13} />
            Refresh
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close graph"
            title="Close (Esc / Ctrl+W)"
            data-testid="git-graph-close"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      <div className="git-graph-modal__body">
        <div className="git-graph-modal__main">
          {git.historyLoading && !git.history ? (
            <div className="git-graph-modal__state" role="status">
              <span className="spinner" aria-hidden="true" />
              <p>Loading commits…</p>
            </div>
          ) : visibleCommits.length === 0 ? (
            <div className="git-graph-modal__state" data-testid="git-graph-empty">
              <Icon name="git" size={24} />
              <p>No commits yet.</p>
            </div>
          ) : (
            <div className="git-graph-table" data-testid="git-graph-list">
              <div className="git-graph-table__head" role="row">
                <span>Branch / Tag</span>
                <span>Graph</span>
                <span>Message</span>
                <span>Author</span>
                <span>Date</span>
              </div>
              <div className="git-graph-table__scroll">
                {visibleCommits.map((commit) => {
                  const row = rowByHash.get(commit.hash)
                  if (!row) return null
                  const selected = commit.hash === git.selectedCommitHash
                  return (
                    <button
                      key={commit.hash}
                      type="button"
                      className={`git-graph-row ${selected ? 'is-selected' : ''}`}
                      data-testid="graph-commit-row"
                      data-hash={commit.hash}
                      onClick={() => git.handleSelectCommit(commit.hash, false)}
                    >
                      <span className="git-graph-row__refs">
                        {commit.refs.slice(0, 2).map((ref) => (
                          <span
                            key={`${ref.kind}-${ref.name}`}
                            className={`git-graph-ref git-graph-ref--${ref.kind}`}
                            title={ref.name}
                          >
                            {ref.name}
                          </span>
                        ))}
                      </span>
                      <span className="git-graph-row__graph">
                        <CommitGraph row={row} maxLanes={layout.maxLanes} />
                      </span>
                      <span className="git-graph-row__message" title={commit.subject}>
                        {commit.subject}
                      </span>
                      <span className="git-graph-row__author" title={commit.authorName}>
                        {commit.authorName}
                      </span>
                      <span className="git-graph-row__date">
                        {formatCommitDate(commit.committedAt)}
                      </span>
                    </button>
                  )
                })}
                {git.history?.hasMore ? (
                  <button
                    type="button"
                    className="btn btn--secondary btn--small git-graph-modal__more"
                    onClick={git.handleLoadMoreHistory}
                    disabled={git.busy || git.historyLoading}
                  >
                    Load more
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </div>

        <aside className="git-graph-detail" data-testid="git-graph-detail">
          {git.commitDetailLoading && !git.commitDetail ? (
            <div className="git-graph-modal__state" role="status">
              <span className="spinner" aria-hidden="true" />
              <p>Loading commit…</p>
            </div>
          ) : git.commitDetailError ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={15} />
              <span>{git.commitDetailError}</span>
            </div>
          ) : selectedCommit ? (
            <>
              <div className="git-graph-detail__head">
                <h2>{selectedCommit.subject}</h2>
                <div className="git-graph-detail__actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    data-testid="graph-open-diff"
                    disabled={!selectedCommit.hash}
                    onClick={() => git.handleSelectCommit(selectedCommit.hash, true)}
                  >
                    <Icon name="columns" size={12} />
                    Open diff
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => {
                      void copyTextToClipboard(selectedCommit.hash).then((ok) => {
                        if (ok) setHashCopied(true)
                      })
                    }}
                    title={selectedCommit.hash}
                  >
                    <Icon name={hashCopied ? 'check' : 'copy'} size={12} />
                    {hashCopied ? 'Copied' : 'Copy hash'}
                  </button>
                </div>
              </div>

              <dl className="git-graph-detail__meta">
                <div>
                  <dt>Author</dt>
                  <dd>
                    {selectedCommit.authorName}
                    {selectedCommit.authorEmail ? (
                      <span className="git-graph-detail__sub">
                        &lt;{selectedCommit.authorEmail}&gt;
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt>Date</dt>
                  <dd>
                    {new Date(selectedCommit.committedAt).toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt>Commit</dt>
                  <dd>
                    <code>{selectedCommit.hash}</code>
                  </dd>
                </div>
                {selectedCommit.parents.length > 0 ? (
                  <div>
                    <dt>Parents</dt>
                    <dd className="git-graph-detail__parents">
                      {selectedCommit.parents.map((parent) => (
                        <code key={parent}>{parent.slice(0, 7)}</code>
                      ))}
                    </dd>
                  </div>
                ) : null}
              </dl>

              {git.commitDetail?.body ? (
                <pre className="git-graph-detail__body">{git.commitDetail.body}</pre>
              ) : null}

              <div className="git-graph-detail__files">
                <div className="git-graph-detail__section-title">
                  Files
                  <span>{patchFiles.length}</span>
                </div>
                {patchFiles.length === 0 ? (
                  <p className="field-hint">No file changes in this commit.</p>
                ) : (
                  patchFiles.map((file) => (
                    <div className="git-graph-file" key={file.path} title={file.path}>
                      <FileTypeIcon path={file.path} size={13} />
                      <span className="git-graph-file__path">{file.path}</span>
                      <span className="git-graph-file__stats">
                        <span className="diff-stat diff-stat--add">+{file.additions}</span>
                        <span className="diff-stat diff-stat--del">-{file.deletions}</span>
                      </span>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="git-graph-modal__state">
              <Icon name="git" size={22} />
              <p>Select a commit to inspect.</p>
            </div>
          )}
        </aside>
      </div>
    </section>
  )
}
