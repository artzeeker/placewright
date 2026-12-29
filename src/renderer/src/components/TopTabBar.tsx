import { useEffect, useRef, useState } from 'react'
import type { Project } from '@shared/contracts'
import type { StudioChromeState } from '../hooks/useStudioChromeState'
import { Icon } from './Icon'

export type AppView = 'starter' | 'workspace' | 'assets' | 'studio' | 'settings'
export type SettingsTab = 'general' | 'agents' | 'integrations' | 'updates'

export function TopTabBar({
  view,
  inProject,
  activeProject,
  projects,
  pendingChangesCount = 0,
  gitDirtyCount = 0,
  studioLive = false,
  updateAvailable = false,
  studioChrome,
  onNavigate,
  onBackFromSettings,
  onOpenSettings,
  onSelectProject,
  onGoStarter,
  onNewProject,
  onAddProject,
  onOpenPalette,
  onOpenEnvironment,
  onOpenCompanion
}: {
  view: AppView
  inProject: boolean
  activeProject: Project | null
  projects: Project[]
  pendingChangesCount?: number
  gitDirtyCount?: number
  studioLive?: boolean
  updateAvailable?: boolean
  studioChrome: StudioChromeState
  onNavigate: (view: AppView) => void
  onBackFromSettings: () => void
  onOpenSettings: (tab?: SettingsTab) => void
  onSelectProject: (project: Project) => void
  onGoStarter: () => void
  onNewProject: () => void
  onAddProject: () => void
  onOpenPalette: () => void
  onOpenEnvironment: () => void
  onOpenCompanion?: () => void
}): React.JSX.Element {
  const project = inProject ? activeProject : null
  const [menuOpen, setMenuOpen] = useState(false)
  const switcherRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMenuOpen(false)
  }, [project?.id])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (
        switcherRef.current &&
        event.target instanceof Node &&
        !switcherRef.current.contains(event.target)
      ) {
        setMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuOpen])

  const {
    rojoEnabled,
    rojoBlockedMessage,
    rojoForThisProject,
    rojoForOtherProject,
    rojoState,
    rojoLabel,
    rojoTitle,
    sceneStatus,
    busy,
    feedback
  } = studioChrome

  const showStarterChrome = view === 'starter' || (view === 'settings' && !inProject)
  const otherProjects = projects
    .filter((candidate) => candidate.id !== activeProject?.id)
    .slice(0, 6)
  const workspaceHasActivity = pendingChangesCount > 0 || gitDirtyCount > 0

  return (
    <header className="top-tabbar" data-testid="top-control-bar">
      <div className="top-tabbar__left">
        <span className="top-tabbar__brand-mark" aria-hidden="true">
          <img src="./icon.png" alt="" className="top-tabbar__brand-img" />
        </span>

        {showStarterChrome ? (
          <>
            <span className="top-tabbar__brand-name">Roblue</span>
            {view === 'settings' ? (
              <button
                type="button"
                className="top-tabbar__back"
                data-testid="settings-back-btn"
                onClick={onBackFromSettings}
              >
                <Icon name="chevronLeft" size={13} />
                <span>Projects</span>
              </button>
            ) : null}
          </>
        ) : (
          <div className="project-switcher" ref={switcherRef}>
            <button
              type="button"
              className={`project-switcher__trigger ${menuOpen ? 'is-open' : ''}`}
              data-testid="project-switcher"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={activeProject?.path ?? 'Switch project'}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className="project-switcher__name">{activeProject?.name ?? 'Projects'}</span>
              <Icon name="chevronDown" size={12} />
            </button>
            {menuOpen ? (
              <div className="project-menu" role="menu" aria-label="Project menu">
                {activeProject ? (
                  <div className="project-menu__head">
                    <strong>{activeProject.name}</strong>
                    <code title={activeProject.path}>{activeProject.path}</code>
                  </div>
                ) : null}
                {otherProjects.length > 0 ? (
                  <div className="project-menu__section">
                    <span className="project-menu__label">Recent</span>
                    {otherProjects.map((candidate) => (
                      <button
                        key={candidate.id}
                        type="button"
                        role="menuitem"
                        className="project-menu__item"
                        onClick={() => {
                          setMenuOpen(false)
                          onSelectProject(candidate)
                        }}
                      >
                        <Icon name="folder" size={14} />
                        <span className="project-menu__item-text">{candidate.name}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="project-menu__divider" />
                <div className="project-menu__section">
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu__item"
                    data-testid="switch-to-starter"
                    onClick={() => {
                      setMenuOpen(false)
                      onGoStarter()
                    }}
                  >
                    <Icon name="columns" size={14} />
                    <span className="project-menu__item-text">All Projects…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu__item"
                    onClick={() => {
                      setMenuOpen(false)
                      onNewProject()
                    }}
                  >
                    <Icon name="folderPlus" size={14} />
                    <span className="project-menu__item-text">New project…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu__item"
                    onClick={() => {
                      setMenuOpen(false)
                      onAddProject()
                    }}
                  >
                    <Icon name="plus" size={14} />
                    <span className="project-menu__item-text">Add folder…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="project-menu__item"
                    onClick={() => {
                      setMenuOpen(false)
                      onOpenEnvironment()
                    }}
                  >
                    <Icon name="shield" size={14} />
                    <span className="project-menu__item-text">Project environment…</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {!showStarterChrome ? (
        <nav className="top-tabbar__tabs" role="tablist" aria-label="Primary workspace tabs">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'workspace'}
            data-testid="tab-workspace"
            className={`top-tab ${view === 'workspace' ? 'is-active' : ''}`}
            onClick={() => onNavigate('workspace')}
          >
            <span>Workspace</span>
            {workspaceHasActivity ? (
              <span
                className={`top-tab__dot ${
                  pendingChangesCount > 0 ? 'top-tab__dot--pending' : 'top-tab__dot--git'
                }`}
                aria-hidden="true"
                data-testid={
                  pendingChangesCount > 0 ? 'nav-pending-changes-dot' : 'nav-git-dirty-dot'
                }
              />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'assets'}
            data-testid="tab-assets"
            className={`top-tab ${view === 'assets' ? 'is-active' : ''}`}
            onClick={() => onNavigate('assets')}
          >
            <span>Assets</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'studio'}
            data-testid="tab-studio"
            className={`top-tab ${view === 'studio' ? 'is-active' : ''}`}
            onClick={() => onNavigate('studio')}
          >
            <span>Studio</span>
            {studioLive ? (
              <span
                className="top-tab__dot top-tab__dot--live"
                aria-hidden="true"
                data-testid="nav-studio-live-dot"
              />
            ) : null}
          </button>
        </nav>
      ) : null}

      <div className="top-tabbar__right">
        {project ? (
          <>
            {feedback ? (
              <span className="topbar__feedback" role="status">
                {feedback}
              </span>
            ) : null}
            <button
              type="button"
              className={`top-tabbar__action ${rojoForThisProject ? 'is-live' : ''}`}
              aria-label={rojoForThisProject ? 'Stop Rojo server' : 'Start Rojo server'}
              title={rojoTitle}
              disabled={busy !== null || rojoForOtherProject || (!rojoForThisProject && !rojoEnabled)}
              onClick={() => void studioChrome.handleToggleRojo()}
              data-testid="topbar-rojo"
            >
              {rojoForThisProject ? (
                <span
                  className={`status-dot status-dot--${
                    rojoState === 'running' ? 'success' : 'warning'
                  }`}
                  aria-hidden="true"
                />
              ) : (
                <Icon name="terminal" size={12} />
              )}
              <span>
                {busy === 'rojo'
                  ? rojoForThisProject
                    ? 'Stopping…'
                    : 'Starting…'
                  : rojoForThisProject
                    ? rojoLabel
                    : 'Start Rojo'}
              </span>
            </button>
            <button
              type="button"
              className={`top-tabbar__action top-tabbar__action--studio ${
                sceneStatus?.needsStudioReload ? 'is-warning' : ''
              }`}
              aria-label={
                sceneStatus?.needsStudioReload
                  ? 'Reopen place in Roblox Studio'
                  : 'Open place in Roblox Studio'
              }
              title={
                !rojoEnabled
                  ? (rojoBlockedMessage ?? 'Install Rojo and the Rojo Studio plugin first.')
                  : sceneStatus?.needsStudioReload
                    ? 'Git updated place/*.rbxlx. Click to reopen in Roblox Studio.'
                    : 'Open place/*.rbxlx in Roblox Studio'
              }
              disabled={busy !== null || !rojoEnabled}
              onClick={() => void studioChrome.handleOpenStudio()}
              data-testid="topbar-open-studio"
            >
              <Icon name="studio" size={13} />
              <span>
                {busy === 'open-studio'
                  ? 'Opening…'
                  : sceneStatus?.needsStudioReload
                    ? 'Reload Studio'
                    : 'Open Studio'}
              </span>
            </button>
            <span className="top-tabbar__sep" aria-hidden="true" />
          </>
        ) : null}

        <button
          type="button"
          className="top-tabbar__icon-action"
          aria-label="Open command palette"
          title="Command palette (Ctrl+K)"
          data-testid="command-palette-trigger"
          onClick={onOpenPalette}
        >
          <Icon name="search" size={14} />
        </button>

        {onOpenCompanion ? (
          <button
            type="button"
            className="top-tabbar__icon-action"
            aria-label="Phone Companion (LAN QR)"
            title="Opt-in LAN Phone Companion"
            data-testid="topbar-companion"
            onClick={onOpenCompanion}
          >
            <Icon name="plug" size={14} />
          </button>
        ) : null}

        <button
          type="button"
          className={`top-tabbar__icon-action top-tabbar__settings ${
            view === 'settings' ? 'is-active' : ''
          }`}
          aria-label="Settings"
          title={updateAvailable ? 'Settings (update available)' : 'Settings (Ctrl+,)'}
          data-testid="topbar-settings"
          onClick={() => (view === 'settings' ? onBackFromSettings() : onOpenSettings())}
        >
          <Icon name="settings" size={14} />
          {updateAvailable ? (
            <span
              className="top-tabbar__update-dot"
              aria-label="Update available"
              data-testid="topbar-update-dot"
            />
          ) : null}
        </button>
      </div>
    </header>
  )
}
