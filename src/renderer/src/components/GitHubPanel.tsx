import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  GitHubAuthStatus,
  GitHubDeviceFlowStart,
  GitHubPublishInput,
  GitHubPullRequestInput,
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
  onCreatePullRequest: (input?: GitHubPullRequestInput) => void
  onPublish: (input: GitHubPublishInput) => Promise<boolean>
  onOpenGitHub: (url: string) => void
  onGoRemotes: () => void
  onGitHubAuthChanged?: () => void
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
  onGoRemotes,
  onGitHubAuthChanged
}: GitHubPanelProps): React.JSX.Element {
  const [publishName, setPublishName] = useState(defaultRepositoryName(project.name))
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const [description, setDescription] = useState('')
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prBase, setPrBase] = useState('')
  const [prDraft, setPrDraft] = useState(false)
  const [authStatus, setAuthStatus] = useState<GitHubAuthStatus | null>(null)
  const [oauthClientId, setOauthClientId] = useState('')
  const [deviceFlow, setDeviceFlow] = useState<GitHubDeviceFlowStart | null>(null)
  const [deviceCodeCopied, setDeviceCodeCopied] = useState(false)
  const [patInput, setPatInput] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [authNotice, setAuthNotice] = useState<string | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const pollTimerRef = useRef<number | null>(null)
  const gh = github?.gh ?? null
  const repo = github?.repo ?? null
  const busy = busyAction !== null
  const publishing = busyAction === 'github-publish'
  const creatingPr = busyAction === 'github-pr'
  const canPublish =
    gh?.authenticated === true && status.hasCommits && !status.detached && !!publishName.trim()

  const stopPolling = useCallback((): void => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const loadAuthStatus = useCallback(async (refresh = false): Promise<void> => {
    try {
      const res = await window.placewright.github.authStatus(refresh)
      if (res.ok) {
        setAuthStatus(res.value)
        setOauthClientId((prev) => prev || res.value.oauthClientId)
      }
    } catch {
      // Optional built-in GitHub auth helper.
    }
  }, [])

  useEffect(() => {
    void loadAuthStatus(false)
    return () => stopPolling()
  }, [loadAuthStatus, stopPolling])

  async function handleStartDeviceFlow(): Promise<void> {
    if (authBusy) return
    stopPolling()
    setAuthError(null)
    setAuthNotice(null)
    setAuthBusy(true)
    try {
      const res = await window.placewright.github.startDeviceFlow(
        oauthClientId.trim() || undefined
      )
      if (!res.ok) {
        setAuthError(res.error)
        return
      }
      setDeviceFlow(res.value)
      const intervalMs = Math.max(5, res.value.interval || 5) * 1000
      const activeDeviceCode = res.value.deviceCode
      const activeClientId = oauthClientId.trim() || undefined
      pollTimerRef.current = window.setInterval(() => {
        void window.placewright.github
          .pollDeviceFlow(activeDeviceCode, activeClientId)
          .then((poll) => {
            if (!poll.ok) {
              stopPolling()
              setDeviceFlow(null)
              setAuthError(poll.error)
              return
            }
            if (poll.value.status === 'authorized') {
              stopPolling()
              setDeviceFlow(null)
              setAuthStatus(poll.value.authStatus ?? null)
              setAuthNotice('Signed in to GitHub.')
              onGitHubAuthChanged?.()
            } else if (
              poll.value.status === 'expired' ||
              poll.value.status === 'denied' ||
              poll.value.status === 'error'
            ) {
              stopPolling()
              setDeviceFlow(null)
              setAuthError(poll.value.error ?? 'GitHub sign-in stopped.')
            }
          })
          .catch(() => undefined)
      }, intervalMs)
    } catch (caught) {
      setAuthError(caught instanceof Error ? caught.message : 'Could not start GitHub sign-in.')
    } finally {
      setAuthBusy(false)
    }
  }

  async function handleSavePat(): Promise<void> {
    const trimmed = patInput.trim()
    if (!trimmed || authBusy) return
    stopPolling()
    setAuthError(null)
    setAuthNotice(null)
    setAuthBusy(true)
    try {
      const res = await window.placewright.github.setToken(trimmed)
      if (!res.ok) {
        setAuthError(res.error)
        return
      }
      setAuthStatus(res.value)
      setPatInput('')
      setDeviceFlow(null)
      setAuthNotice(`Saved encrypted GitHub token${res.value.account ? ` for @${res.value.account}` : ''}.`)
      onGitHubAuthChanged?.()
    } catch (caught) {
      setAuthError(caught instanceof Error ? caught.message : 'Could not save GitHub token.')
    } finally {
      setAuthBusy(false)
    }
  }

  async function handleSignOut(): Promise<void> {
    if (authBusy) return
    stopPolling()
    setAuthError(null)
    setAuthNotice(null)
    setAuthBusy(true)
    try {
      const res = await window.placewright.github.signOut()
      if (!res.ok) {
        setAuthError(res.error)
        return
      }
      setAuthStatus(res.value)
      setDeviceFlow(null)
      setAuthNotice('Signed out from built-in GitHub account.')
      onGitHubAuthChanged?.()
    } catch (caught) {
      setAuthError(caught instanceof Error ? caught.message : 'Could not sign out.')
    } finally {
      setAuthBusy(false)
    }
  }

  useEffect(() => {
    setPublishName(defaultRepositoryName(project.name))
    setVisibility('private')
    setDescription('')
    setPrTitle('')
    setPrBody('')
    setPrBase('')
    setPrDraft(false)
  }, [project.id, project.name])

  useEffect(() => {
    if (!lastPullRequest) return
    setPrTitle('')
    setPrBody('')
    setPrBase('')
    setPrDraft(false)
  }, [lastPullRequest])

  function handleCreatePullRequest(): void {
    onCreatePullRequest({
      base: prBase.trim() || undefined,
      title: prTitle.trim() || undefined,
      body: prBody.trim() || undefined,
      draft: prDraft
    })
  }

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
            Sign in with GitHub directly in Placewright (encrypted via OS keychain / DPAPI) or
            fall back to your installed GitHub CLI session.
          </p>
        </div>
      </div>

      <div className="github-gh-card" data-testid="github-account-card">
        <div className="github-gh-card__head">
          <div className="github-gh-card__title">
            <Icon name="globe" size={17} />
            <div>
              <strong>GitHub Account</strong>
              <span>
                {authStatus?.authenticated
                  ? `${authStatus.source === 'oauth' ? 'OAuth Device Flow' : 'Personal Access Token'}${
                      authStatus.maskedTokenHint ? ` · ${authStatus.maskedTokenHint}` : ''
                    }`
                  : 'Built-in sign-in (no gh CLI needed)'}
              </span>
            </div>
          </div>
          {authStatus?.authenticated ? (
            <StatusPill tone="success" dot>
              Signed in{authStatus.account ? ` as @${authStatus.account}` : ''}
            </StatusPill>
          ) : (
            <StatusPill tone="neutral" dot>
              Not signed in
            </StatusPill>
          )}
        </div>

        {authStatus?.authenticated ? (
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={authBusy}
              onClick={() => void handleSignOut()}
              data-testid="github-signout-btn"
            >
              Sign out
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                value={oauthClientId}
                onChange={(e) => setOauthClientId(e.target.value)}
                placeholder="GitHub OAuth App Client ID (optional)"
                aria-label="GitHub OAuth Client ID"
                spellCheck={false}
                autoComplete="off"
                style={{ flex: '1 1 220px', minWidth: 180 }}
                disabled={authBusy}
              />
              <button
                type="button"
                className="btn btn--primary btn--small"
                disabled={authBusy}
                onClick={() => void handleStartDeviceFlow()}
                data-testid="github-device-flow-btn"
              >
                <Icon name="external" size={14} />
                Sign in with GitHub
              </button>
            </div>

            {deviceFlow ? (
              <div className="notice notice--info" role="status" data-testid="github-device-code">
                <Icon name="info" size={15} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span>
                    Enter code <strong style={{ letterSpacing: '0.08em' }}>{deviceFlow.userCode}</strong>{' '}
                    at GitHub to finish signing in.
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(deviceFlow.userCode)
                          .then(() => {
                            setDeviceCodeCopied(true)
                            window.setTimeout(() => setDeviceCodeCopied(false), 2000)
                          })
                          .catch(() => undefined)
                      }}
                    >
                      <Icon name={deviceCodeCopied ? 'check' : 'file'} size={13} />
                      {deviceCodeCopied ? 'Copied code' : 'Copy code'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => onOpenGitHub(deviceFlow.verificationUri)}
                    >
                      <Icon name="external" size={13} />
                      Open GitHub
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => {
                        stopPolling()
                        setDeviceFlow(null)
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                type="password"
                value={patInput}
                onChange={(e) => setPatInput(e.target.value)}
                placeholder="Or paste Personal Access Token (repo, read:user)"
                aria-label="GitHub Personal Access Token"
                spellCheck={false}
                autoComplete="new-password"
                style={{ flex: '1 1 220px', minWidth: 180 }}
                disabled={authBusy}
              />
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={authBusy || !patInput.trim()}
                onClick={() => void handleSavePat()}
                data-testid="github-save-token-btn"
              >
                Save GitHub token
              </button>
            </div>
          </div>
        )}

        {authNotice ? (
          <div className="notice notice--info" role="status" style={{ marginTop: 8 }}>
            <Icon name="check" size={15} />
            <span>{authNotice}</span>
          </div>
        ) : null}
        {authError ? (
          <div className="notice notice--warning" role="alert" style={{ marginTop: 8 }}>
            <Icon name="alert" size={15} />
            <span>{authError}</span>
          </div>
        ) : null}
      </div>

      <div className="github-gh-card" data-testid="github-gh-status">
        <div className="github-gh-card__head">
          <div className="github-gh-card__title">
            <Icon name="terminal" size={17} />
            <div>
              <strong>GitHub CLI</strong>
              <span>
                {gh?.authSource === 'oauth' || gh?.authSource === 'pat'
                  ? 'Built-in GitHub account active (gh optional)'
                  : gh?.available
                    ? `gh ${gh.version ?? ''}`
                    : 'gh CLI'}
              </span>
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
              and runs <code>gh pr create</code>. Leave the optional fields blank to use your
              commit messages and the repository default branch (<code>--fill</code>). Create
              and switch to a feature branch first; an existing open PR for the branch is
              reused.
            </p>
            <details className="github-pr__customize" data-testid="pr-customize">
              <summary>
                Customize pull request <span>(optional)</span>
              </summary>
              <div className="github-pr__fields">
                <div className="github-pr__field">
                  <label htmlFor="pr-title">
                    Title <span>(optional)</span>
                  </label>
                  <input
                    id="pr-title"
                    type="text"
                    value={prTitle}
                    onChange={(event) => setPrTitle(event.target.value)}
                    placeholder="Defaults to your latest commit message"
                    autoComplete="off"
                    disabled={busy}
                  />
                </div>
                <div className="github-pr__field">
                  <label htmlFor="pr-base">
                    Base branch <span>(optional)</span>
                  </label>
                  <input
                    id="pr-base"
                    type="text"
                    value={prBase}
                    onChange={(event) => setPrBase(event.target.value)}
                    placeholder="Defaults to the repository default branch"
                    spellCheck={false}
                    autoComplete="off"
                    disabled={busy}
                  />
                </div>
                <div className="github-pr__field">
                  <label htmlFor="pr-body">
                    Description <span>(optional)</span>
                  </label>
                  <textarea
                    id="pr-body"
                    rows={3}
                    value={prBody}
                    onChange={(event) => setPrBody(event.target.value)}
                    placeholder="Add context for reviewers…"
                    disabled={busy}
                  />
                </div>
                <label className="checkbox-row github-pr__draft">
                  <input
                    type="checkbox"
                    checked={prDraft}
                    onChange={(event) => setPrDraft(event.target.checked)}
                    disabled={busy}
                  />
                  <span>Create as draft pull request</span>
                </label>
              </div>
            </details>
            <div className="github-pr__actions">
              <button
                type="button"
                className="btn btn--primary btn--small"
                onClick={handleCreatePullRequest}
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
                  <Icon name="arrowUp" size={14} />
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
