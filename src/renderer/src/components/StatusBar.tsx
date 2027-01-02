import { useEffect, useRef, useState } from 'react'
import type { AppInfo, AppUpdateStatus } from '@shared/contracts'
import type { StudioChromeState } from '../hooks/useStudioChromeState'
import { Icon } from './Icon'
import type { AppView, SettingsTab } from './TopTabBar'

interface StatusBarProps {
  view: AppView
  inProject: boolean
  gitBranch: string | null
  gitDirtyCount: number
  codeDirty: boolean
  mcpReadyCount: number
  mcpTotalCount: number
  appInfo: AppInfo | null
  updateStatus: AppUpdateStatus | null
  updateBusy?: boolean
  studioChrome: StudioChromeState
  studioOpen?: boolean
  contextOpen?: boolean
  mcpOpen?: boolean
  onOpenStudio: () => void
  onOpenContext?: () => void
  onOpenMcp: () => void
  onOpenSettings: (tab?: SettingsTab) => void
  onOpenEnvironment: () => void
  onOpenGit: () => void
  onOpenEditor: () => void
  onCheckForUpdates: () => void
  onDownloadUpdate: () => void
  onInstallUpdate: () => void
  onToggleLeftPane: () => void
  onToggleRightPane: () => void
}

export function StatusBar({
  view,
  inProject,
  gitBranch,
  gitDirtyCount,
  codeDirty,
  mcpReadyCount,
  mcpTotalCount,
  appInfo,
  updateStatus,
  updateBusy = false,
  studioChrome,
  studioOpen = false,
  contextOpen = false,
  mcpOpen = false,
  onOpenStudio,
  onOpenContext,
  onOpenMcp,
  onOpenSettings,
  onOpenEnvironment,
  onOpenGit,
  onOpenEditor,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onToggleLeftPane,
  onToggleRightPane
}: StatusBarProps): React.JSX.Element {
  const [updatePopoverOpen, setUpdatePopoverOpen] = useState(false)
  const versionWrapRef = useRef<HTMLDivElement>(null)
  const {
    environmentStatus,
    environmentLabel,
    environmentTitle,
    studioReady,
    isPlaying
  } = studioChrome

  useEffect(() => {
    if (!updatePopoverOpen) {
      return undefined
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (
        versionWrapRef.current &&
        event.target instanceof Node &&
        !versionWrapRef.current.contains(event.target)
      ) {
        setUpdatePopoverOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setUpdatePopoverOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [updatePopoverOpen])

  const phase = updateStatus?.phase ?? 'idle'
  const currentVersion = updateStatus?.currentVersion ?? appInfo?.version ?? null
  const availableVersion = updateStatus?.availableVersion ?? null
  const pct = updateStatus?.downloadPercent ?? 0
  const supported = updateStatus?.supported ?? false
  const isChecking = phase === 'checking'
  const isDownloading = phase === 'downloading'
  const isDownloaded = phase === 'downloaded'
  const isAvailable = phase === 'available'
  const isError = phase === 'error'

  const versionButtonClass = [
    'statusbar__version',
    isDownloaded ? 'statusbar__version--ready' : '',
    isAvailable || isDownloading ? 'statusbar__version--accent' : '',
    isChecking ? 'statusbar__version--checking' : '',
    isError ? 'statusbar__version--warning' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const versionTitle = isDownloaded
    ? `Roblue ${availableVersion ? `v${availableVersion}` : 'update'} is ready — click to restart & install`
    : isDownloading
      ? `Downloading update… ${pct}%`
      : isAvailable
        ? `Roblue ${availableVersion ? `v${availableVersion}` : 'update'} available — click to update`
        : isChecking
          ? 'Checking for updates…'
          : currentVersion
            ? `Roblue v${currentVersion} — Click to check for updates`
            : 'Check for updates'

  const handleVersionClick = (): void => {
    const nextOpen = !updatePopoverOpen
    setUpdatePopoverOpen(nextOpen)
    if (
      nextOpen &&
      supported &&
      !updateBusy &&
      (phase === 'idle' || phase === 'not-available' || phase === 'error')
    ) {
      onCheckForUpdates()
    }
  }

  return (
    <footer className="statusbar" data-testid="app-status-bar" aria-label="Status bar">
      <div className="statusbar__left">
        {inProject && gitBranch ? (
          <button
            type="button"
            className="statusbar__item"
            data-testid="statusbar-git"
            title={`Git branch: ${gitBranch}${gitDirtyCount > 0 ? ` (${gitDirtyCount} changed)` : ''}`}
            onClick={onOpenGit}
          >
            <Icon name="git" size={11} />
            <span className="statusbar__label">{gitBranch}</span>
            {gitDirtyCount > 0 ? <span className="statusbar__count">{gitDirtyCount}</span> : null}
          </button>
        ) : null}

        {inProject ? (
          <button
            type="button"
            className={`statusbar__item ${studioReady ? 'statusbar__item--live' : ''} ${
              studioOpen ? 'is-active' : ''
            }`}
            data-testid="statusbar-studio"
            aria-expanded={studioOpen}
            title={
              isPlaying
                ? 'Roblox Studio is playtesting — open Studio & Rojo'
                : studioReady
                  ? 'Roblox Studio connected — open Studio & Rojo'
                  : 'Roblox Studio is offline — open Studio & Rojo'
            }
            onClick={onOpenStudio}
          >
            <span
              className={`status-dot status-dot--${
                isPlaying ? 'warning' : studioReady ? 'success' : 'neutral'
              }`}
              aria-hidden="true"
            />
            <span>{isPlaying ? 'Playing' : studioReady ? 'Studio' : 'Studio offline'}</span>
          </button>
        ) : null}

        {inProject ? (
          <button
            type="button"
            className={`statusbar__item ${
              environmentStatus && !environmentStatus.ready ? 'statusbar__item--warning' : ''
            }`}
            aria-label={`Project environment: ${environmentTitle}`}
            title={environmentTitle}
            onClick={onOpenEnvironment}
            data-testid="topbar-environment"
          >
            <span
              className={`status-dot status-dot--${
                !environmentStatus ? 'neutral' : environmentStatus.ready ? 'success' : 'warning'
              }`}
              aria-hidden="true"
            />
            <span>{environmentLabel}</span>
          </button>
        ) : null}
      </div>

      <div className="statusbar__right">
        {inProject && codeDirty ? (
          <button
            type="button"
            className="statusbar__item statusbar__item--warning"
            data-testid="statusbar-unsaved"
            title="Resume unsaved editor changes"
            onClick={onOpenEditor}
          >
            <span className="status-dot status-dot--warning" aria-hidden="true" />
            <span>Unsaved</span>
          </button>
        ) : null}

        {inProject && onOpenContext ? (
          <button
            type="button"
            className={`statusbar__item ${contextOpen ? 'is-active' : ''}`}
            data-testid="statusbar-context"
            aria-expanded={contextOpen}
            title="Workspace context (Playbook, Guidance, Permission Audit)"
            onClick={onOpenContext}
          >
            <Icon name="sparkles" size={11} />
            <span>Context</span>
          </button>
        ) : null}

        {mcpTotalCount > 0 || inProject ? (
          <button
            type="button"
            className={`statusbar__item ${mcpOpen ? 'is-active' : ''}`}
            data-testid="statusbar-mcp"
            aria-expanded={mcpOpen}
            title="Inspect MCP servers"
            onClick={onOpenMcp}
          >
            <Icon name="plug" size={11} />
            <span>MCP {mcpReadyCount}</span>
          </button>
        ) : null}

        {view === 'workspace' ? (
          <>
            <span className="statusbar__sep" aria-hidden="true" />
            <button
              type="button"
              className="statusbar__icon-btn"
              aria-label="Toggle Chats pane"
              title="Toggle Chats pane"
              onClick={onToggleLeftPane}
            >
              <Icon name="panelLeft" size={12} />
            </button>
            <button
              type="button"
              className="statusbar__icon-btn"
              aria-label="Toggle Explorer and Git pane"
              title="Toggle Explorer and Git pane (Ctrl+B)"
              onClick={onToggleRightPane}
            >
              <Icon name="panelRight" size={12} />
            </button>
          </>
        ) : null}

        {currentVersion || updateStatus ? (
          <div className="statusbar__version-wrap" ref={versionWrapRef}>
            <button
              type="button"
              className={versionButtonClass}
              data-testid="statusbar-version"
              aria-expanded={updatePopoverOpen}
              aria-haspopup="dialog"
              title={versionTitle}
              onClick={handleVersionClick}
            >
              {isDownloaded ? (
                <>
                  <span className="status-dot status-dot--success" aria-hidden="true" />
                  <span>Update ready</span>
                </>
              ) : isDownloading ? (
                <>
                  <Icon name="download" size={11} />
                  <span>Updating {pct}%</span>
                </>
              ) : isAvailable ? (
                <>
                  <Icon name="download" size={11} />
                  <span>{availableVersion ? `v${availableVersion} available` : 'Update available'}</span>
                </>
              ) : isChecking ? (
                <>
                  <Icon name="refresh" size={11} className="statusbar__spin" />
                  <span>Checking…</span>
                </>
              ) : isError ? (
                <>
                  <span className="status-dot status-dot--warning" aria-hidden="true" />
                  <span>v{currentVersion ?? '—'}</span>
                </>
              ) : (
                <span>v{currentVersion ?? '—'}</span>
              )}
            </button>

            {updatePopoverOpen ? (
              <div
                className="statusbar-update-popover"
                role="dialog"
                aria-label="App updates"
                data-testid="statusbar-update-popover"
              >
                <div className="statusbar-update-popover__head">
                  <strong>Roblue v{currentVersion ?? '—'}</strong>
                  <span className="statusbar-update-popover__phase">
                    {isDownloaded
                      ? 'Ready to install'
                      : isDownloading
                        ? `${pct}%`
                        : isAvailable
                          ? 'Update available'
                          : isChecking
                            ? 'Checking…'
                            : isError
                              ? 'Check failed'
                              : !supported
                                ? 'Dev / Manual'
                                : 'Up to date'}
                  </span>
                </div>

                <p className="statusbar-update-popover__body">
                  {isDownloaded
                    ? `Version ${availableVersion ? `v${availableVersion}` : 'update'} is downloaded and ready to install.`
                    : isDownloading
                      ? `Downloading ${availableVersion ? `v${availableVersion}` : 'update'}… ${pct}%`
                      : isAvailable
                        ? `Version ${availableVersion ? `v${availableVersion}` : 'update'} is available to download.`
                        : isChecking
                          ? 'Checking for the latest Roblue release…'
                          : isError
                            ? (updateStatus?.error ?? 'Could not check for updates.')
                            : !supported
                              ? (updateStatus?.reason ?? 'Auto-updates are unavailable in this build.')
                              : 'You are running the latest version.'}
                </p>

                {isDownloading ? (
                  <div className="statusbar-update-popover__progress" aria-hidden="true">
                    <div
                      className="statusbar-update-popover__progress-fill"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                ) : null}

                {updateStatus?.releaseNotes && (isAvailable || isDownloaded) ? (
                  <pre className="statusbar-update-popover__notes">
                    {updateStatus.releaseNotes.slice(0, 280)}
                  </pre>
                ) : null}

                <div className="statusbar-update-popover__actions">
                  {isDownloaded ? (
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      disabled={updateBusy}
                      onClick={() => {
                        setUpdatePopoverOpen(false)
                        onInstallUpdate()
                      }}
                    >
                      Restart &amp; update
                    </button>
                  ) : isAvailable ? (
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      disabled={updateBusy}
                      onClick={() => onDownloadUpdate()}
                    >
                      Download &amp; install
                    </button>
                  ) : isDownloading ? (
                    <button type="button" className="btn btn--secondary btn--small" disabled>
                      Downloading… {pct}%
                    </button>
                  ) : isChecking ? (
                    <button type="button" className="btn btn--secondary btn--small" disabled>
                      Checking…
                    </button>
                  ) : supported ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      disabled={updateBusy}
                      onClick={() => onCheckForUpdates()}
                    >
                      {phase === 'idle' ? 'Check for updates' : 'Check again'}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="statusbar-update-popover__link"
                    onClick={() => {
                      setUpdatePopoverOpen(false)
                      onOpenSettings('updates')
                    }}
                  >
                    Settings…
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </footer>
  )
}
