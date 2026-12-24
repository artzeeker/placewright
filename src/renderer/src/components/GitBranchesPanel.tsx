import { useState } from 'react'
import type { GitBranchInfo } from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import { formatRelativeTime } from '../lib/format'

interface GitBranchesPanelProps {
  branches: GitBranchInfo[]
  busy: boolean
  currentBranch: string | null
  onCreate: (name: string, switchTo: boolean) => Promise<boolean>
  onSwitch: (name: string) => Promise<boolean>
  onDelete: (name: string) => void
}

export function GitBranchesPanel({
  branches,
  busy,
  currentBranch,
  onCreate,
  onSwitch,
  onDelete
}: GitBranchesPanelProps): React.JSX.Element {
  const [name, setName] = useState('')
  const [switchTo, setSwitchTo] = useState(true)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || busy) return
    const created = await onCreate(trimmed, switchTo)
    if (created) {
      setName('')
      setSwitchTo(true)
    }
  }

  return (
    <div className="git-panel git-branches-panel" data-testid="git-branches">
      <div className="git-panel__head">
        <div>
          <h2>Branches</h2>
          <p>
            Current branch: <code>{currentBranch ?? 'detached HEAD'}</code>. Switches let Git
            protect uncommitted work; conflicts are reported here.
          </p>
        </div>
      </div>

      <form className="branch-create" onSubmit={(event) => void handleSubmit(event)}>
        <label htmlFor="new-branch-name">New branch</label>
        <div className="input-group">
          <input
            id="new-branch-name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="feature/my-change"
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
          />
          <button
            type="submit"
            className="btn btn--primary btn--small"
            disabled={busy || name.trim() === ''}
          >
            <Icon name="plus" size={14} />
            Create branch
          </button>
        </div>
        <label className="checkbox-row branch-create__check">
          <input
            type="checkbox"
            checked={switchTo}
            onChange={(event) => setSwitchTo(event.target.checked)}
            disabled={busy}
          />
          <span>Switch to the new branch</span>
        </label>
        <p className="field-hint">
          Names cannot contain spaces, <code>..</code>, or characters Git rejects. Creation
          never discards uncommitted changes.
        </p>
      </form>

      <div className="branch-list" data-testid="branch-list">
        {branches.length === 0 ? (
          <div className="git-panel__empty">
            <Icon name="git" size={22} />
            <p>No local branches yet. Create the first commit to establish a branch.</p>
          </div>
        ) : (
          branches.map((branch) => (
            <div
              className={`branch-row ${branch.current ? 'is-current' : ''}`}
              key={branch.name}
              data-testid={`branch-row-${branch.name}`}
            >
              <div className="branch-row__main">
                <div className="branch-row__title">
                  <Icon name="git" size={15} />
                  <strong>{branch.name}</strong>
                  {branch.current ? <StatusPill tone="accent">Current</StatusPill> : null}
                  {branch.upstream ? (
                    <span className="branch-row__upstream">
                      <Icon name="git" size={12} />
                      {branch.upstream}
                    </span>
                  ) : (
                    <span className="branch-row__upstream branch-row__upstream--muted">
                      No upstream
                    </span>
                  )}
                  {branch.ahead > 0 || branch.behind > 0 ? (
                    <span className="branch-row__track">
                      {branch.ahead > 0 ? `↑${branch.ahead}` : ''}
                      {branch.behind > 0 ? `↓${branch.behind}` : ''}
                    </span>
                  ) : null}
                </div>
                <div className="branch-row__meta">
                  {branch.lastCommitHash ? (
                    <>
                      <code>{branch.lastCommitHash.slice(0, 7)}</code>
                      <span className="branch-row__subject">
                        {branch.lastCommitSubject ?? 'No commit subject'}
                      </span>
                      {branch.lastCommitDate ? (
                        <span title={branch.lastCommitDate}>
                          {formatRelativeTime(branch.lastCommitDate)}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span>No commits on this branch yet</span>
                  )}
                </div>
              </div>
              {!branch.current ? (
                <div className="branch-row__actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void onSwitch(branch.name)}
                    disabled={busy}
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    aria-label={`Delete branch ${branch.name}`}
                    onClick={() => onDelete(branch.name)}
                    disabled={busy}
                  >
                    <Icon name="trash" size={14} />
                    Delete
                  </button>
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
