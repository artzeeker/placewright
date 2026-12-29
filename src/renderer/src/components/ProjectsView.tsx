import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Project } from '@shared/contracts'
import { Icon } from './Icon'
import { InfoTip } from './InfoTip'
import { StatusPill } from './StatusPill'
import { formatRelativeTime } from '../lib/format'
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
    void window.roblue.setup
      .getDefaultProjectsDir()
      .then((res) => {
        if (mountedRef.current && res.ok && res.value) {
          setParentDir((current) => current || res.value)
        }
      })
      .catch(() => undefined)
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
      const result = await window.roblue.projects.pickFolder()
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
      const result = await window.roblue.git.clone({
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
            <h2>Clone repository</h2>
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
              <label htmlFor="clone-repo-url" className="label-with-tip">
                Repository URL
                <InfoTip
                  text="Use an HTTPS or SSH URL (e.g. git@github.com:owner/repo.git). Embedded HTTP passwords are not allowed."
                  label="Repository URL format"
                  align="left"
                />
              </label>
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
              <p className="field-hint">Folder that will contain the repository.</p>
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
  busyAction: string | null
  onAdd: () => void
  onNewProject: () => void
  onOpen: (project: Project) => void
  onRemove: (project: Project) => void
  onReveal: (project: Project) => void
  onRelocateProject?: (project: Project) => void
  onClonedProject?: (project: Project) => void
  onOpenMarket?: () => void
}

export function ProjectsView({
  projects,
  activeProjectId,
  busyAction,
  onAdd,
  onNewProject,
  onOpen,
  onRemove,
  onReveal,
  onRelocateProject,
  onClonedProject,
  onOpenMarket
}: ProjectsViewProps) {
  const adding = busyAction === 'add'
  const [, setStudioRevision] = useState(0)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [filterQuery, setFilterQuery] = useState('')

  // Studio captures and Rojo lifecycle updates land in the shared studio cache;
  // refresh the lightweight card thumbnails and live dots when that happens.
  useEffect(() => subscribeStudioCache(() => setStudioRevision((revision) => revision + 1)), [])

  const normalizedFilter = filterQuery.trim().toLowerCase()
  const visibleProjects = normalizedFilter
    ? projects.filter(
        (project) =>
          project.name.toLowerCase().includes(normalizedFilter) ||
          project.path.toLowerCase().includes(normalizedFilter)
      )
    : projects

  return (
    <div className="view projects-view starter-view" data-testid="starter-view">
      <header className="page-header starter-header">
        <div>
          <h1>Projects</h1>
        </div>
        <div className="page-header__actions">
          {projects.length >= 6 ? (
            <div className="starter-search">
              <Icon name="search" size={13} />
              <input
                type="search"
                aria-label="Filter projects"
                placeholder="Filter projects…"
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.target.value)}
                spellCheck={false}
              />
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => onAdd()}
            disabled={adding || busyAction !== null}
          >
            <Icon name={adding ? 'refresh' : 'folder'} size={15} />
            {adding ? 'Opening…' : 'Add project'}
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => setCloneOpen(true)}
            disabled={busyAction !== null}
          >
            <Icon name="git" size={14} />
            Clone repo
          </button>
          {onOpenMarket ? (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => onOpenMarket()}
              data-testid="open-market-btn"
            >
              <Icon name="globe" size={14} />
              Market
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => onNewProject()}
            disabled={busyAction !== null}
          >
            <Icon name="folderPlus" size={15} />
            New project
          </button>
        </div>
      </header>

      {projects.length === 0 ? (
        <section className="empty-state projects-empty">
          <div className="empty-state__art" aria-hidden="true">
            <Icon name="folderPlus" size={24} />
          </div>
          <h2>No projects yet</h2>
          <p className="empty-state__copy">Create or open a Roblox project folder.</p>
          <div className="empty-state__actions">
            <button
              type="button"
              className="btn btn--primary btn--large"
              onClick={() => onNewProject()}
              disabled={busyAction !== null}
            >
              <Icon name="folderPlus" size={17} />
              New project
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--large"
              onClick={() => onAdd()}
              disabled={adding || busyAction !== null}
            >
              <Icon name="folder" size={17} />
              {adding ? 'Opening folder picker…' : 'Add existing folder'}
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--large"
              onClick={() => setCloneOpen(true)}
              disabled={busyAction !== null}
            >
              <Icon name="git" size={16} />
              Clone repo
            </button>
          </div>
        </section>
      ) : visibleProjects.length === 0 ? (
        <section className="empty-state projects-empty">
          <p className="empty-state__copy">No projects match &ldquo;{filterQuery.trim()}&rdquo;.</p>
          <button type="button" className="btn btn--secondary" onClick={() => setFilterQuery('')}>
            Clear filter
          </button>
        </section>
      ) : (
        <section className="project-list starter-grid" aria-label="Registered projects">
          {visibleProjects.map((project) => {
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
                className={`project-card ${isActive ? 'is-active' : ''} ${
                  project.exists ? 'project-card--clickable' : 'project-card--missing'
                } ${opening ? 'is-opening' : ''}`}
                data-testid="project-card"
                tabIndex={project.exists ? 0 : undefined}
                aria-busy={opening || undefined}
                onClick={() => {
                  if (project.exists && busyAction === null) {
                    onOpen(project)
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    event.target === event.currentTarget &&
                    project.exists &&
                    busyAction === null &&
                    (event.key === 'Enter' || event.key === ' ')
                  ) {
                    event.preventDefault()
                    onOpen(project)
                  }
                }}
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
                      'Studio'
                    ) : (
                      <>
                        {rojoRunning ? (
                          <span
                            className="status-dot status-dot--success project-card__rojo-dot"
                            aria-hidden="true"
                          />
                        ) : null}
                        {project.isGitRepo ? 'Git' : 'Local'}
                      </>
                    )}
                  </span>
                </div>

                <div className="project-card__body">
                  <div className="project-card__heading">
                    <h3 title={project.name}>{project.name}</h3>
                    {isActive ? <StatusPill tone="accent">Last opened</StatusPill> : null}
                    {!project.exists ? <StatusPill tone="danger">Missing</StatusPill> : null}
                  </div>
                  <p className="project-card__path" title={project.path}>
                    {project.path}
                  </p>
                  <p className="project-card__meta">
                    {project.exists ? '' : 'Folder missing · '}
                    {formatRelativeTime(project.lastOpenedAt)}
                  </p>
                </div>

                <div
                  className="project-card__actions"
                  onClick={(event) => event.stopPropagation()}
                >
                  {opening ? <StatusPill tone="accent">Opening…</StatusPill> : null}
                  <div className="project-card__secondary-actions">
                  <button
                    type="button"
                    className="icon-btn project-card__relocate-icon"
                    title="Show folder in Explorer"
                    aria-label={`Reveal ${project.name}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onReveal(project)
                    }}
                    disabled={!project.exists || busyAction !== null}
                  >
                    <Icon name={revealing ? 'refresh' : 'external'} size={14} />
                  </button>
                  {onRelocateProject && !project.exists ? (
                    <button
                      type="button"
                      className="btn btn--small btn--secondary project-card__relocate"
                      onClick={(event) => {
                        event.stopPropagation()
                        onRelocateProject(project)
                      }}
                      disabled={busyAction !== null}
                      title="Choose the folder's new location"
                    >
                      <Icon name={relocating ? 'refresh' : 'folder'} size={14} />
                      {relocating ? 'Relocating…' : 'Relocate…'}
                    </button>
                  ) : null}
                  {onRelocateProject && project.exists ? (
                    <button
                      type="button"
                      className="icon-btn project-card__relocate-icon"
                      title="Relocate folder…"
                      aria-label={`Relocate folder for ${project.name}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        onRelocateProject(project)
                      }}
                      disabled={busyAction !== null}
                    >
                      <Icon name={relocating ? 'refresh' : 'folder'} size={14} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--ghost btn--small project-card__remove"
                    title="Remove from workspace (files stay on disk)"
                    onClick={(event) => {
                      event.stopPropagation()
                      onRemove(project)
                    }}
                    disabled={busyAction !== null}
                  >
                    <Icon name={removing ? 'refresh' : 'trash'} size={14} />
                    {removing ? 'Removing…' : 'Remove'}
                  </button>
                  </div>
                </div>
              </article>
            )
          })}
        </section>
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
