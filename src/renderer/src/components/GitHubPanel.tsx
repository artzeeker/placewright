import { useEffect, useState } from 'react'
import type {
  GitHubPublishInput,
  GitHubPullRequestResult,
  GitHubStatusResult,
  GitRemoteInfo,
  GitStatus,
  Project
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'

interface GitHubPanelProps {
  project: Project
  status: GitStatus
  github: GitHubStatusResult | null
  remotes: GitRemoteInfo[]
  busyAction: string | null
  lastPullRequest: GitHubPullRequestResult | null
  onCreatePullRequest: () => void
  onPublish: (input: GitHubPublishInput) => Promise<boolean>
  onOpenGitHub: (url: string) => void
  onGoRemotes: () => void
}

function defaultRepositoryName(projectName: string): string {
  const cleaned = projectName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
  return cleaned || 'placewright-project'
}

export function GitHubPanel({
  project,
  status,
  github,
  remotes,
  busyAction,
  lastPullRequest,
  onCreatePullRequest,
  onPublish,
  onOpenGitHub,
  onGoRemotes
}: GitHubPanelProps): React.JSX.Element {
  const [publishName, setPublishName] = useState(defaultRepositoryName(project.name))
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const [description, setDescription] = useState('')
  const gh = github?.gh ?? null
  const repo = github?.repo ?? null
  const busy = busyAction !== null
  const publishing = busyAction === 'github-publish'
  const creatingPr = busyAction === 'github-pr'
  const canPublish =
    gh?.authenticated === true && status.hasCommits && !status.detached && !!publishName.trim()

  useEffect(() => {
    setPublishName(defaultRepositoryName(project.name))
    setVisibility('private')
    setDescription('')
  }, [project.id, project.name])

  async function handlePublishSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canPublish || busy) return
    await onPublish({
      name: publishName.trim(),
      visibility,
      description: description.trim()
    })
  }

  const canCreatePr =
    gh?.authenticated === true &&
    !!status.branch &&
    !status.detached &&
    status.hasCommits

  return (
    <div className="git-panel git-github-panel" data-testid="git-github">
      <div className="git-panel__head">
        <div>
          <h2>GitHub</h2>
          <p>
            GitHub actions reuse your installed GitHub CLI session. Placewright never reads or
            stores GitHub tokens.
          </p>
        </div>
      </div>

      <div className="github-gh-card" data-testid="github-gh-status">
        <div className="github-gh-card__head">
          <div className="github-gh-card__title">
            <Icon name="terminal" size={17} />
            <div>
              <strong>GitHub CLI</strong>
              <span>{gh?.available ? `gh ${gh.version ?? ''}` : 'gh CLI'}</span>
            </div>
          </div>
          {!gh?.available ? (
            <StatusPill tone="danger">Not installed</StatusPill>
          ) : gh.authenticated ? (
            <StatusPill tone="success" dot>
              Signed in{gh.account ? ` as @${gh.account}` : ''}
            </StatusPill>
          ) : (
            <StatusPill tone="warning" dot>
              Not signed in
            </StatusPill>
          )}
        </div>
        {gh?.message ? (
          <div className="notice notice--warning">
            <Icon name="info" size={15} />
            <span>{gh.message}</span>
          </div>
        ) : null}
      </div>

      {repo ? (
        <div className="github-repo" data-testid="github-repo">
          <div className="github-repo__head">
            <div className="github-repo__titles">
              <strong>{repo.slug}</strong>
              <span>
                Remote <code>{repo.remoteName}</code> · <code>{repo.webUrl}</code>
              </span>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => onOpenGitHub(repo.webUrl)}
            >
              <Icon name="external" size={14} />
              Open on GitHub
            </button>
          </div>

          <div className="github-pr">
            <h3>Pull requests</h3>
            <p className="github-pr__line">
              Current branch:{' '}
              <code>{status.branch ?? (status.detached ? 'detached HEAD' : 'none')}</code>
              {status.upstream ? (
                <>
                  {' '}
                  → upstream <code>{status.upstream}</code>
                </>
              ) : null}
            </p>
            <p className="field-hint">
              Create Pull Request pushes the current branch to <code>{repo.remoteName}</code>{' '}
              and runs <code>gh pr create --fill</code> using your commit messages. Create and
              switch to a feature branch first; an existing open PR for the branch is reused.
            </p>
            <div className="github-pr__actions">
              <button
                type="button"
                className="btn btn--primary btn--small"
                onClick={onCreatePullRequest}
                disabled={busy || !canCreatePr}
                data-testid="create-pr-button"
              >
                <Icon name="external" size={14} />
                {creatingPr ? 'Creating PR…' : 'Create Pull Request'}
              </button>
              {!gh?.authenticated ? (
                <span className="git-hint">Sign in with gh auth login to create PRs.</span>
              ) : null}
            </div>
          </div>

          {lastPullRequest ? (
            <div className="pr-result" data-testid="pr-result">
              <div className="pr-result__top">
                <StatusPill
                  tone={lastPullRequest.created ? 'success' : 'accent'}
                  dot
                >
                  {lastPullRequest.created ? 'Pull request opened' : 'Open pull request exists'}
                </StatusPill>
                <strong>
                  {lastPullRequest.number ? `#${lastPullRequest.number} ` : ''}
                  {lastPullRequest.title ?? ''}
                </strong>
              </div>
              <p>
                <code>{lastPullRequest.branch}</code> → <code>{lastPullRequest.base}</code>
              </p>
              <code className="pr-result__url">{lastPullRequest.url}</code>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => onOpenGitHub(lastPullRequest.url)}
              >
                <Icon name="external" size={14} />
                Open PR
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="github-connect">
          <div className="notice notice--info">
            <Icon name="info" size={15} />
            <span>
              {github?.message ??
                'No GitHub remote is configured for this project.'}
            </span>
          </div>

          {remotes.length > 0 ? (
            <div className="github-connect__remote-warning">
              <p>
                This project already has {remotes.length === 1 ? 'a remote' : 'remotes'} that{' '}
                {remotes.length === 1 ? 'is' : 'are'} not a GitHub URL. Update or remove the
                remote in the Remotes tab before publishing or adding a GitHub remote.
              </p>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={onGoRemotes}
              >
                <Icon name="git" size={14} />
                Open Remotes
              </button>
            </div>
          ) : (
            <form
              className="github-publish"
              data-testid="github-publish-form"
              onSubmit={(event) => void handlePublishSubmit(event)}
            >
              <h3>Publish this repository to GitHub</h3>
              <p className="field-hint">
                Creates a repository with <code>gh repo create --source . --remote origin</code>{' '}
                and pushes the current branch. Requires at least one commit.
              </p>
              <div className="github-publish__field">
                <label htmlFor="github-repo-name">Repository name</label>
                <input
                  id="github-repo-name"
                  type="text"
                  value={publishName}
                  onChange={(event) => setPublishName(event.target.value)}
                  placeholder="my-roblox-game"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                />
              </div>
              <fieldset className="github-visibility">
                <legend>Visibility</legend>
                <label className="radio-inline">
                  <input
                    type="radio"
                    name="github-visibility"
                    value="private"
                    checked={visibility === 'private'}
                    onChange={() => setVisibility('private')}
                    disabled={busy}
                  />
                  <span>Private</span>
                </label>
                <label className="radio-inline">
                  <input
                    type="radio"
                    name="github-visibility"
                    value="public"
                    checked={visibility === 'public'}
                    onChange={() => setVisibility('public')}
                    disabled={busy}
                  />
                  <span>Public</span>
                </label>
              </fieldset>
              <div className="github-publish__field">
                <label htmlFor="github-repo-description">
                  Description <span>(optional)</span>
                </label>
                <input
                  id="github-repo-description"
                  type="text"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="A short description"
                  autoComplete="off"
                  disabled={busy}
                />
              </div>
              <div className="github-publish__footer">
                <button
                  type="submit"
                  className="btn btn--primary btn--small"
                  disabled={busy || !canPublish}
                >
                  <Icon name="spark" size={14} />
                  {publishing ? 'Publishing…' : 'Publish to GitHub'}
                </button>
                {!gh?.authenticated ? (
                  <span className="git-hint">Sign in with gh auth login first.</span>
                ) : !status.hasCommits ? (
                  <span className="git-hint">Make your first commit before publishing.</span>
                ) : null}
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  )
}
