import { useState } from 'react'
import type { GitRemoteInfo } from '@shared/contracts'
import { Icon } from './Icon'

interface GitRemotesPanelProps {
  remotes: GitRemoteInfo[]
  busy: boolean
  onAdd: (name: string, url: string) => Promise<boolean>
  onRemove: (name: string) => void
}

export function GitRemotesPanel({
  remotes,
  busy,
  onAdd,
  onRemove
}: GitRemotesPanelProps): React.JSX.Element {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!name.trim() || !url.trim() || busy) return
    const added = await onAdd(name.trim(), url.trim())
    if (added) {
      setName('')
      setUrl('')
    }
  }

  return (
    <div className="git-panel git-remotes-panel" data-testid="git-remotes">
      <div className="git-panel__head">
        <div>
          <h2>Remotes</h2>
          <p>
            Remotes connect this local repository to another location, such as GitHub. Fetch,
            Pull, and Push use the remote selected in the toolbar.
          </p>
        </div>
      </div>

      <div className="remotes-list" data-testid="remotes-list">
        {remotes.length === 0 ? (
          <div className="git-panel__empty" data-testid="remotes-empty">
            <Icon name="git" size={24} />
            <h3>No remotes configured</h3>
            <p>
              Add a remote below, or publish this repository to GitHub from the GitHub tab when
              GitHub CLI is signed in.
            </p>
          </div>
        ) : (
          remotes.map((remote) => (
            <div
              className="remote-row"
              key={remote.name}
              data-testid={`remote-row-${remote.name}`}
            >
              <div className="remote-row__head">
                <div className="remote-row__title">
                  <Icon name="git" size={15} />
                  <strong>{remote.name}</strong>
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  aria-label={`Remove remote ${remote.name}`}
                  onClick={() => onRemove(remote.name)}
                  disabled={busy}
                >
                  <Icon name="trash" size={14} />
                  Remove
                </button>
              </div>
              <dl className="remote-urls">
                <div>
                  <dt>Fetch URL</dt>
                  <dd>
                    <code>{remote.fetchUrl}</code>
                  </dd>
                </div>
                {remote.pushUrl !== remote.fetchUrl ? (
                  <div>
                    <dt>Push URL</dt>
                    <dd>
                      <code>{remote.pushUrl}</code>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
          ))
        )}
      </div>

      <form className="remote-form" onSubmit={(event) => void handleSubmit(event)}>
        <h3>Add remote</h3>
        <div className="remote-form__row">
          <div className="remote-form__field">
            <label htmlFor="remote-name">Remote name</label>
            <input
              id="remote-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="origin"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
          </div>
          <div className="remote-form__field remote-form__field--wide">
            <label htmlFor="remote-url">Remote URL</label>
            <input
              id="remote-url"
              type="text"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
          </div>
          <button
            type="submit"
            className="btn btn--primary btn--small"
            disabled={busy || !name.trim() || !url.trim()}
          >
            <Icon name="plus" size={14} />
            Add remote
          </button>
        </div>
        <p className="field-hint">
          Credentials are handled by Git (Credential Manager, SSH, or GitHub CLI). Placewright
          never stores or displays embedded secret values.
        </p>
      </form>
    </div>
  )
}
