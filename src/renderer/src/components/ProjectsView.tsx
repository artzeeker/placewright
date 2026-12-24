import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AgentDetection, Project } from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import { agentStatusLabel, agentStatusTone, formatRelativeTime } from '../lib/format'
import { getProjectThumbnail, getStudioCache, subscribeStudioCache } from '../lib/studioCache'
import '../styles/views-quiet-studio.css'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function CloneRepoDialog({
  onClose,
  onCloned
}: {
  onClose: () => void
  onCloned: (project: Project) => void
}): React.JSX.Element {
  const [url, setUrl] = useState('')
  const [parentDir, setParentDir] = useState('')
  const [folderName, setFolderName] = useState('')
  const [browsing, setBrowsing] = useState(false)
  const [cloning, setCloning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const focusTimer = requestAnimationFrame(() => urlInputRef.current?.focus())
    return () => {
      cancelAnimationFrame(focusTimer)
    }
  }, [])

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus()
      }
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !cloning && !browsing) {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') {
        return
      }
      const dialog = dialogRef.current
      if (!dialog) {
        return
      }
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter(
        (element) =>
          element.getClientRects().length > 0 && element.tabIndex !== -1
      )
      if (focusables.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [browsing, cloning, onClose])

  async function handleBrowse(): Promise<void> {
    if (browsing || cloning) {
      return
    }
    setError(null)
    setBrowsing(true)
    try {
      const result = await window.placewright.projects.pickFolder()
      if (!mountedRef.current) {
        return
      }
      if (!result.ok) {
        setError(result.error)
        return
      }
      if (result.value) {
        setParentDir(result.value)
      }
    } catch (caught) {
      if (mountedRef.current) {
        setError(errorMessage(caught))
      }
    } finally {
      if (mountedRef.current) {
        setBrowsing(false)
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const trimmedUrl = url.trim()
    const trimmedParent = parentDir.trim()
    const trimmedFolder = folderName.trim()
    if (cloning || !trimmedUrl || !trimmedParent) {
      return
    }
    setError(null)
    setCloning(true)
    try {
      const result = await window.placewright.git.clone({
        url: trimmedUrl,
        parentDir: trimmedParent,
        folderName: trimmedFolder || undefined
      })
      if (!mountedRef.current) {
        return
      }
      if (!result.ok) {
        setError(result.error)
        return
      }
      onCloned(result.value.project)
    } catch (caught) {
      if (mountedRef.current) {
        setError(errorMessage(caught))
      }
    } finally {
      if (mountedRef.current) {
        setCloning(false)
      }
    }
  }

  const canClone = Boolean(url.trim() && parentDir.trim()) && !cloning

  return (
    <div
      className="clone-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !cloning && !browsing) {
          onClose()
        }
      }}
    >
      <section
        ref={dialogRef}
        className="clone-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Clone repository"
        data-testid="clone-repo-dialog"
        tabIndex={-1}
      >
        <header className="clone-dialog__head">
          <div className="clone-dialog__titles">
            <p className="eyebrow">Git</p>
            <h2>Clone repository</h2>
            <p>Clone a remote repository into a local folder and open it as a project.</p>
          </div>
          <button
            type="button"
            className="icon-btn clone-dialog__close"
            aria-label="Close dialog"
            title="Close"
            onClick={onClose}
            disabled={cloning}
          >
            <Icon name="close" size={15} />
          </button>
        </header>
        <form className="clone-dialog__form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="clone-dialog__body">
            <div className="clone-field">
              <label htmlFor="clone-repo-url">Repository URL</label>
              <input
                ref={urlInputRef}
                id="clone-repo-url"
                type="text"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://github.com/owner/repo.git"
                spellCheck={false}
                autoComplete="off"
                disabled={cloning}
              />
              <p className="field-hint">
                Use an HTTPS or SSH URL (for example git@github.com:owner/repo.git). Embedded
                HTTP passwords are not allowed.
              </p>
            </div>
            <div className="clone-field">
              <label htmlFor="clone-parent-dir">Parent folder</label>
              <div className="clone-field__row">
                <input
                  id="clone-parent-dir"
                  type="text"
                  value={parentDir}
                  placeholder="Choose a folder…"
                  readOnly
                  disabled={cloning}
                />
                <button
                  type="button"
                  className="btn btn--secondary clone-field__browse"
                  onClick={() => void handleBrowse()}
                  disabled={browsing || cloning}
                >
                  <Icon name="folder" size={15} />
                  {browsing ? 'Browsing…' : 'Browse…'}
                </button>
              </div>
              <p className="field-hint">
                Choose the folder that will contain the cloned repository.
              </p>
            </div>
            <div className="clone-field">
              <label htmlFor="clone-folder-name">Folder name (optional)</label>
              <input
                id="clone-folder-name"
                type="text"
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
                placeholder="Defaults to the repository name"
                spellCheck={false}
                autoComplete="off"
                disabled={cloning}
              />
            </div>
            {error ? (
              <div
                className="notice notice--danger clone-dialog__error"
                role="alert"
                data-testid="clone-repo-error"
              >
                <Icon name="alert" size={15} />
                <span>{error}</span>
              </div>
            ) : null}
          </div>
          <footer className="clone-dialog__footer">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={onClose}
              disabled={cloning}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={!canClone}>
              {cloning ? 'Cloning…' : 'Clone'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}

interface ProjectsViewProps {
  projects: Project[]
  activeProjectId: string
  agent: AgentDetection | null
  busyAction: string | null
  onAdd: () => void
  onNewProject: () => void
  onOpen: (project: Project) => void
  onRemove: (project: Project) => void
  onReveal: (project: Project) => void
  onRelocateProject?: (project: Project) => void
  onClonedProject?: (project: Project) => void
  onOpenChat: () => void
  onGoSettings: () => void
}

export function ProjectsView({
  projects,
  activeProjectId,
  agent,
  busyAction,
  onAdd,
  onNewProject,
  onOpen,
  onRemove,
  onReveal,
  onRelocateProject,
  onClonedProject,
  onOpenChat,
  onGoSettings
}: ProjectsViewProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null
  const adding = busyAction === 'add'
  const [, setStudioRevision] = useState(0)
  const [cloneOpen, setCloneOpen] = useState(false)

  // Studio captures and Rojo lifecycle updates land in the shared studio cache;
  // refresh the lightweight card thumbnails and live dots when that happens.
  useEffect(() => subscribeStudioCache(() => setStudioRevision((revision) => revision + 1)), [])

  return (
    <div className="view projects-view">
      <header className="page-header">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>Projects</h1>
          <p className="page-subtitle">
            Local Roblox projects connected to the AI agents installed on your machine.
          </p>
        </div>
        <div className="page-header__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => onAdd()}
              disabled={adding || busyAction !== null}
          >
              <Icon name={adding ? 'refresh' : 'folder'} size={17} />
              {adding ? 'Opening…' : 'Add project'}
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setCloneOpen(true)}
              disabled={busyAction !== null}
            >
              <Icon name="git" size={16} />
              Clone repo
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => onNewProject()}
              disabled={busyAction !== null}
          >
            <Icon name="folderPlus" size={17} />
            New project
          </button>
        </div>
      </header>

      {projects.length === 0 ? (
        <section className="empty-state projects-empty">
          <div className="empty-state__art" aria-hidden="true">
            <div className="empty-state__tile empty-state__tile--back" />
            <div className="empty-state__tile empty-state__tile--mid" />
            <div className="empty-state__tile empty-state__tile--front">
              <Icon name="folderPlus" size={26} />
            </div>
          </div>
          <p className="eyebrow">No projects yet</p>
          <h2>Start with a project folder</h2>
          <p className="empty-state__copy">
            Point Placewright at a local Roblox project. It remembers the folder, detects Git, and
            uses it as the working directory when you chat with an AI agent.
          </p>
          <div className="empty-state__actions">
            <button
              type="button"
              className="btn btn--primary btn--large"
              onClick={() => onNewProject()}
              disabled={busyAction !== null}
            >
              <Icon name="folderPlus" size={18} />
              New project
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--large"
              onClick={() => onAdd()}
              disabled={adding || busyAction !== null}
            >
              <Icon name="folder" size={18} />
              {adding ? 'Opening folder picker…' : 'Add existing folder'}
            </button>
          </div>
          <p className="empty-state__hint">
            Nothing is uploaded. Removing a project from Placewright never deletes files on disk.
          </p>
        </section>
      ) : (
        <div className="projects-layout">
          <section className="project-list" aria-label="Registered projects">
            {projects.map((project) => {
              const isActive = project.id === activeProjectId
              const opening = busyAction === `open:${project.id}`
              const removing = busyAction === `remove:${project.id}`
              const revealing = busyAction === `reveal:${project.id}`
              const relocating = busyAction === `relocate:${project.id}`
              const cache = getStudioCache(project.id)
              const thumbnail =
                getProjectThumbnail(project.id) ?? cache.screenshot?.dataUrl ?? null
              const rojoRunning = cache.status?.rojo?.state === 'running'

              return (
                <article
                  key={project.id}
                  className={`project-card ${isActive ? 'is-active' : ''}`}
                  data-testid="project-card"
                >
                  <div className="project-card__thumb">
                    {thumbnail ? (
                      <img
                        className="project-card__thumb-img"
                        src={thumbnail}
                        alt={`${project.name} Studio screenshot`}
                        draggable={false}
                      />
                    ) : (
                      <div className="project-card__wire" aria-hidden="true" />
                    )}
                    <span className="project-card__thumb-tag">
                      {thumbnail ? (
                        'Last Studio shot'
                      ) : (
                        <>
                          {rojoRunning ? (
                            <span
                              className="status-dot status-dot--success project-card__rojo-dot"
                              aria-hidden="true"
                            />
                          ) : null}
                          {project.isGitRepo ? 'Git' : 'Local folder'}
                        </>
                      )}
                    </span>
                  </div>

                  <div className="project-card__body">
                    <div className="project-card__heading">
                      <h3 title={project.name}>{project.name}</h3>
                      {isActive ? <StatusPill tone="accent">Active</StatusPill> : null}
                      {!project.exists ? <StatusPill tone="danger">Folder missing</StatusPill> : null}
                      <StatusPill tone="neutral">
                        {project.isGitRepo ? 'Git repository' : 'No Git'}
                      </StatusPill>
                    </div>
                    <p className="project-card__path" title={project.path}>
                      {project.path}
                    </p>
                    <p className="project-card__meta">
                      {project.exists ? 'Last opened ' : 'Folder not found · Last opened '}
                      {formatRelativeTime(project.lastOpenedAt)}
                    </p>
                  </div>

                  <div className="project-card__actions">
                    <button
                      type="button"
                      className="btn btn--small btn--primary project-card__open"
                      onClick={() => onOpen(project)}
                      disabled={!project.exists || busyAction !== null}
                    >
                      {opening ? 'Opening…' : 'Open'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--small btn--secondary project-card__reveal"
                      title="Show folder in Explorer"
                      onClick={() => onReveal(project)}
                      disabled={!project.exists || busyAction !== null}
                    >
                      <Icon name={revealing ? 'refresh' : 'external'} size={14} />
                      {revealing ? 'Revealing…' : 'Reveal'}
                    </button>
                    {onRelocateProject && !project.exists ? (
                      <button
                        type="button"
                        className="btn btn--small btn--secondary project-card__relocate"
                        onClick={() => onRelocateProject(project)}
                        disabled={busyAction !== null}
                        title="Choose the folder's new location"
                      >
                        <Icon name={relocating ? 'refresh' : 'folder'} size={14} />
                        {relocating ? 'Relocating…' : 'Relocate folder…'}
                      </button>
                    ) : null}
                    {onRelocateProject && project.exists ? (
                      <button
                        type="button"
                        className="icon-btn project-card__relocate-icon"
                        title="Relocate folder…"
                        aria-label={`Relocate folder for ${project.name}`}
                        onClick={() => onRelocateProject(project)}
                        disabled={busyAction !== null}
                      >
                        <Icon name={relocating ? 'refresh' : 'folder'} size={15} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--ghost btn--small project-card__remove"
                      title="Remove from workspace (files stay on disk)"
                      onClick={() => onRemove(project)}
                      disabled={busyAction !== null}
                    >
                      <Icon name={removing ? 'refresh' : 'trash'} size={14} />
                      {removing ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                </article>
              )
            })}
          </section>

          <aside className="workspace-aside">
            {activeProject ? (
              <section className="card side-card">
                <p className="eyebrow">Active project</p>
                <h2>{activeProject.name}</h2>
                <dl className="side-card__facts">
                  <div>
                    <dt>Location</dt>
                    <dd className="mono-break">{activeProject.path}</dd>
                  </div>
                  <div>
                    <dt>Last opened</dt>
                    <dd>{formatRelativeTime(activeProject.lastOpenedAt)}</dd>
                  </div>
                  <div>
                    <dt>Git</dt>
                    <dd>{activeProject.isGitRepo ? 'Repository detected' : 'Not a Git repository'}</dd>
                  </div>
                </dl>
                {!activeProject.exists ? (
                  <div className="notice notice--danger">
                    <Icon name="alert" size={16} />
                    <span>The project folder is no longer at this path.</span>
                  </div>
                ) : null}
                <div className="side-card__actions">
                  <button
                    type="button"
                    className="btn btn--primary-soft"
                    onClick={() => onOpenChat()}
                    disabled={!activeProject.exists || busyAction !== null}
                  >
                    <Icon name="message" size={16} />
                    Open chat
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => onReveal(activeProject)}
                    disabled={!activeProject.exists || busyAction !== null}
                  >
                    <Icon name="external" size={16} />
                    Reveal
                  </button>
                </div>
              </section>
            ) : (
              <section className="card side-card side-card--muted">
                <div className="side-card__glyph" aria-hidden="true">
                  <Icon name="info" size={20} />
                </div>
                <h2>Choose an active project</h2>
                <p>
                  Open a project to make it your active workspace. Placewright restores it the next
                  time you launch the app.
                </p>
              </section>
            )}

            <section className="card side-card">
              <div className="side-card__agent-head">
                <div className="side-card__agent-name">
                  <span className="side-card__agent-icon" aria-hidden="true">
                    <Icon name="spark" size={16} />
                  </span>
                  <span>AI agent</span>
                </div>
                <StatusPill tone={agentStatusTone(agent?.status)} dot>
                  {agentStatusLabel(agent?.status)}
                </StatusPill>
              </div>
              <h2>{agent?.name ?? 'Agent'}</h2>
              <p className="side-card__copy">
                {agent?.status === 'ready'
                  ? 'Installed and ready. Placewright will connect through ACP when you start a chat.'
                  : 'Placewright connects to an AI agent installed on your PC. Check detection and test ACP from settings.'}
              </p>
              <button type="button" className="btn btn--secondary btn--block" onClick={() => onGoSettings()}>
                Open agent settings
                <Icon name="arrowRight" size={15} />
              </button>
            </section>

            <section className="tip-card">
              <div className="tip-card__icon" aria-hidden="true">
                <Icon name="database" size={16} />
              </div>
              <div>
                <strong>Local-first by design</strong>
                <p>
                  Project files stay where they are. Placewright only stores paths, settings, and
                  metadata in a local database.
                </p>
              </div>
            </section>
          </aside>
        </div>
      )}
      {cloneOpen ? (
        <CloneRepoDialog
          onClose={() => setCloneOpen(false)}
          onCloned={(project) => {
            setCloneOpen(false)
            onClonedProject?.(project)
          }}
        />
      ) : null}
    </div>
  )
}
