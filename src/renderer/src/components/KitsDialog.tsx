import { useEffect, useMemo, useState } from 'react'
import type {
  GameKitCategory,
  GameKitInstallPreview,
  GameKitInstallResult,
  GameKitSummary,
  Project
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'

interface KitsDialogProps {
  project: Project
  onClose: () => void
  onInstalled: (result: GameKitInstallResult) => void
  onOpenCodeFile?: (relativePath: string) => void
}

const CATEGORIES: Array<{ id: 'all' | GameKitCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'persistence', label: 'Persistence' },
  { id: 'economy', label: 'Economy' },
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'ui', label: 'UI' },
  { id: 'vfx', label: 'VFX' }
]

export function KitsDialog({
  project,
  onClose,
  onInstalled,
  onOpenCodeFile
}: KitsDialogProps): React.JSX.Element {
  const [kits, setKits] = useState<GameKitSummary[]>([])
  const [category, setCategory] = useState<'all' | GameKitCategory>('all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [preview, setPreview] = useState<GameKitInstallPreview | null>(null)
  const [overwriteConflicts, setOverwriteConflicts] = useState(false)
  const [runChecks, setRunChecks] = useState(true)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<GameKitInstallResult | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void window.roblue.kits
      .list(project.id)
      .then((res) => {
        if (cancelled) return
        if (res.ok) {
          setKits(res.value)
        } else {
          setError(res.error)
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load kits.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [project.id])

  useEffect(() => {
    if (selectedIds.length === 0) {
      setPreview(null)
      return
    }
    let cancelled = false
    void window.roblue.kits
      .preview(project.id, selectedIds)
      .then((res) => {
        if (!cancelled && res.ok) {
          setPreview(res.value)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [project.id, selectedIds])

  const visibleKits = useMemo(
    () => (category === 'all' ? kits : kits.filter((kit) => kit.category === category)),
    [category, kits]
  )

  function toggleKit(kitId: string): void {
    setResult(null)
    setSelectedIds((current) =>
      current.includes(kitId) ? current.filter((id) => id !== kitId) : [...current, kitId]
    )
  }

  async function handleInstall(): Promise<void> {
    if (selectedIds.length === 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await window.roblue.kits.install({
        projectId: project.id,
        kitIds: selectedIds,
        overwriteConflicts,
        runChecks
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setResult(res.value)
      onInstalled(res.value)
      const refreshed = await window.roblue.kits.list(project.id)
      if (refreshed.ok) {
        setKits(refreshed.value)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kit installation failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop kits-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Luau Game Kits"
      data-testid="kits-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal card kits-dialog">
        <header className="kits-dialog__head">
          <div>
            <p className="eyebrow">Modular Luau registry</p>
            <h2>Drop-in Game Kits</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close Game Kits"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="kits-dialog__filters" role="tablist" aria-label="Kit categories">
          {CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={category === item.id}
              className={`kits-filter-chip ${category === item.id ? 'is-active' : ''}`}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error ? (
          <div className="notice notice--danger" role="alert">
            <Icon name="alert" size={15} />
            <span>{error}</span>
          </div>
        ) : null}

        {loading ? (
          <p className="kits-dialog__empty">Loading game kits…</p>
        ) : (
          <div className="kits-dialog__grid">
            {visibleKits.map((kit) => {
              const selected = selectedIds.includes(kit.id)
              return (
                <label
                  key={kit.id}
                  data-testid={`kit-card-${kit.id}`}
                  className={`kits-card ${selected ? 'is-selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggleKit(kit.id)}
                    disabled={busy}
                  />
                  <div className="kits-card__body">
                    <div className="kits-card__title-row">
                      <strong>{kit.name}</strong>
                      {kit.installed ? (
                        <StatusPill tone="success">Installed</StatusPill>
                      ) : (
                        <span className="kits-card__cat">{kit.category}</span>
                      )}
                    </div>
                    <p>{kit.description}</p>
                    <div className="kits-card__meta">
                      <span>{kit.files.length} file{kit.files.length === 1 ? '' : 's'}</span>
                      {kit.dependencies.length > 0 ? (
                        <span>Requires: {kit.dependencies.join(', ')}</span>
                      ) : null}
                    </div>
                  </div>
                </label>
              )
            })}
          </div>
        )}

        {preview && !result ? (
          <section className="kits-preview" aria-label="Install preview">
            <div className="kits-preview__head">
              <strong>
                Install preview ({preview.resolvedKitIds.length} kit
                {preview.resolvedKitIds.length === 1 ? '' : 's'})
              </strong>
              {preview.conflictCount > 0 ? (
                <StatusPill tone="warning">
                  {preview.conflictCount} conflict{preview.conflictCount === 1 ? '' : 's'}
                </StatusPill>
              ) : null}
            </div>
            <ul className="kits-preview__files">
              {preview.files.map((file) => (
                <li key={file.relativePath}>
                  <code>{file.relativePath}</code>
                  <StatusPill
                    tone={
                      file.status === 'new'
                        ? 'accent'
                        : file.status === 'identical'
                          ? 'success'
                          : 'warning'
                    }
                  >
                    {file.status}
                  </StatusPill>
                </li>
              ))}
            </ul>
            <div className="kits-preview__options">
              {preview.conflictCount > 0 ? (
                <label className="kits-check">
                  <input
                    type="checkbox"
                    checked={overwriteConflicts}
                    onChange={(event) => setOverwriteConflicts(event.target.checked)}
                  />
                  <span>Overwrite conflicting files</span>
                </label>
              ) : null}
              <label className="kits-check">
                <input
                  type="checkbox"
                  checked={runChecks}
                  onChange={(event) => setRunChecks(event.target.checked)}
                />
                <span>Run Selene check after install</span>
              </label>
            </div>
          </section>
        ) : null}

        {result ? (
          <section className="kits-result" data-testid="kits-install-result">
            <div className="kits-preview__head">
              <strong>
                Installed {result.writtenFiles.length} file
                {result.writtenFiles.length === 1 ? '' : 's'}
                {result.skippedFiles.length > 0 ? ` (${result.skippedFiles.length} skipped)` : ''}
              </strong>
              {result.seleneResult ? (
                <StatusPill
                  tone={
                    !result.seleneResult.available
                      ? 'neutral'
                      : result.seleneResult.diagnostics.length === 0
                        ? 'success'
                        : 'warning'
                  }
                >
                  {!result.seleneResult.available
                    ? 'Selene unavailable'
                    : `${result.seleneResult.diagnostics.length} lint issue(s)`}
                </StatusPill>
              ) : null}
            </div>
            {result.writtenFiles.length > 0 && onOpenCodeFile ? (
              <div className="kits-result__links">
                {result.writtenFiles.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => {
                      onOpenCodeFile(filePath)
                      onClose()
                    }}
                  >
                    <Icon name="code" size={12} />
                    <span>{filePath}</span>
                  </button>
                ))}
              </div>
            ) : null}
            <ul className="kits-result__notes">
              {result.setupNotes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          </section>
        ) : null}

        <footer className="kits-dialog__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn--primary"
            data-testid="kits-install-btn"
            disabled={selectedIds.length === 0 || busy}
            onClick={() => void handleInstall()}
          >
            <Icon name="plus" size={14} />
            {busy ? 'Installing…' : `Install selected (${selectedIds.length})`}
          </button>
        </footer>
      </div>
    </div>
  )
}
