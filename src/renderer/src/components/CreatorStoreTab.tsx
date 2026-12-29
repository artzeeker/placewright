import { useCallback, useEffect, useState } from 'react'
import type {
  CreatorStoreCategory,
  CreatorStoreInspectResult,
  CreatorStoreItem,
  ScriptSafetyBadge,
  StudioAssetInsertCapabilities
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import { useConfirmDialog } from './ConfirmDialog'

interface CreatorStoreTabProps {
  projectId: string
}

const CATEGORIES: Array<{ id: CreatorStoreCategory; label: string }> = [
  { id: 'models', label: 'Models' },
  { id: 'audio', label: 'Audio' },
  { id: 'vfx', label: 'VFX' }
]

const PARENT_PATHS = [
  'game.Workspace',
  'game.ReplicatedStorage',
  'game.ServerStorage',
  'game.Lighting'
] as const

function badgeLabel(badge: ScriptSafetyBadge): string {
  switch (badge) {
    case 'no-scripts':
      return 'No Scripts'
    case 'scripts-verified':
      return 'Scripts · Verified'
    case 'scripts-inspect':
      return 'Scripts · Inspect First'
    case 'risky':
      return 'Risky Patterns'
  }
}

function badgeTone(badge: ScriptSafetyBadge): Tone {
  switch (badge) {
    case 'no-scripts':
      return 'success'
    case 'scripts-verified':
      return 'accent'
    case 'scripts-inspect':
      return 'warning'
    case 'risky':
      return 'danger'
  }
}

function severityTone(severity: 'info' | 'warning' | 'high'): Tone {
  if (severity === 'high') return 'danger'
  if (severity === 'warning') return 'warning'
  return 'neutral'
}

export function CreatorStoreTab({ projectId }: CreatorStoreTabProps): React.JSX.Element {
  const [category, setCategory] = useState<CreatorStoreCategory>('models')
  const [queryInput, setQueryInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [verifiedOnly, setVerifiedOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<CreatorStoreItem[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [totalResults, setTotalResults] = useState(0)
  const [loading, setLoading] = useState(false)
  const [warning, setWarning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [selectedItem, setSelectedItem] = useState<CreatorStoreItem | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [inspectResult, setInspectResult] = useState<CreatorStoreInspectResult | null>(null)
  const [studioCaps, setStudioCaps] = useState<StudioAssetInsertCapabilities | null>(null)
  const [selectedStudioId, setSelectedStudioId] = useState('')
  const [parentPath, setParentPath] = useState<string>('game.Workspace')
  const [inserting, setInserting] = useState(false)

  const { confirm, dialog } = useConfirmDialog()

  const runSearch = useCallback(
    async (
      nextQuery: string,
      nextCategory: CreatorStoreCategory,
      nextPage: number,
      nextVerifiedOnly: boolean
    ): Promise<void> => {
      setLoading(true)
      setError(null)
      setWarning(null)
      try {
        const res = await window.roblue.creatorStore.search({
          query: nextQuery,
          category: nextCategory,
          page: nextPage,
          limit: 12,
          verifiedOnly: nextVerifiedOnly
        })
        if (!res.ok) {
          setItems([])
          setHasMore(false)
          setTotalResults(0)
          setError(res.error)
          return
        }
        setItems(res.value.items)
        setHasMore(res.value.hasMore)
        setTotalResults(res.value.totalResults)
        setWarning(res.value.warning ?? null)
      } catch (err) {
        setItems([])
        setHasMore(false)
        setError(err instanceof Error ? err.message : 'Creator Store search failed.')
      } finally {
        setLoading(false)
      }
    },
    []
  )

  const refreshStudioCaps = useCallback(async (): Promise<void> => {
    if (!projectId) return
    try {
      const res = await window.roblue.assets.studioInsertCapabilities(projectId)
      if (res.ok) {
        setStudioCaps(res.value)
        setSelectedStudioId((prev) =>
          prev && res.value.studios.some((studio) => studio.id === prev)
            ? prev
            : (res.value.studios[0]?.id ?? '')
        )
      }
    } catch {
      // Non-fatal; user sees status in inspector drawer.
    }
  }, [projectId])

  useEffect(() => {
    void runSearch(activeQuery, category, page, verifiedOnly)
  }, [activeQuery, category, page, verifiedOnly, runSearch])

  useEffect(() => {
    void refreshStudioCaps()
  }, [refreshStudioCaps])

  const handleInspect = async (item: CreatorStoreItem): Promise<void> => {
    setSelectedItem(item)
    setInspectResult(null)
    setInspecting(true)
    setError(null)
    setNotice(null)
    void refreshStudioCaps()
    try {
      const res = await window.roblue.creatorStore.inspect(item.assetId, item)
      if (!res.ok) {
        setError(res.error)
        return
      }
      setInspectResult(res.value)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not inspect Creator Store asset.')
    } finally {
      setInspecting(false)
    }
  }

  const handleInsert = async (): Promise<void> => {
    const active = inspectResult?.item ?? selectedItem
    if (!active || !selectedStudioId || inserting) return
    const badge = inspectResult?.safety.badge ?? active.previewBadge
    const needsAck = badge === 'risky' || badge === 'scripts-inspect'
    if (needsAck) {
      const confirmed = await confirm({
        title:
          badge === 'risky'
            ? 'Insert risky Creator Store asset?'
            : 'Insert unverified scripted asset?',
        message:
          badge === 'risky'
            ? `The scanner flagged suspicious script patterns in "${active.name}" (${inspectResult?.safety.findings.length ?? 0} finding(s)). Only insert into a disposable test place and review all scripts before running Play.`
            : `"${active.name}" may contain scripts from an unverified creator or scripts whose source could not be inspected. Review scripts in Studio Explorer before running Play.`,
        confirmLabel: 'I understand, insert',
        tone: badge === 'risky' ? 'danger' : 'primary'
      })
      if (!confirmed) return
    }

    setInserting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.creatorStore.insert({
        projectId,
        studioId: selectedStudioId,
        assetId: active.assetId,
        assetName: active.name,
        category: active.category,
        parentPath,
        safetyBadge: badge,
        safetyAcknowledged: needsAck
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setNotice(res.value.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Studio insert failed.')
    } finally {
      setInserting(false)
    }
  }

  const activeSafety = inspectResult?.safety ?? null

  return (
    <div className="store-browser" data-testid="creator-store-tab">
      <div className="store-main">
        <div className="store-toolbar">
          <div className="store-categories" role="tablist" aria-label="Creator Store categories">
            {CATEGORIES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={category === entry.id}
                data-testid={`store-cat-${entry.id}`}
                className={`assets-chip ${category === entry.id ? 'is-active' : ''}`}
                onClick={() => {
                  setCategory(entry.id)
                  setPage(0)
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <form
            className="store-search-form"
            onSubmit={(e) => {
              e.preventDefault()
              setPage(0)
              setActiveQuery(queryInput.trim())
            }}
          >
            <input
              type="search"
              className="assets-input"
              placeholder={`Search free ${category}…`}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              data-testid="store-search-input"
            />
            <button
              type="submit"
              className="btn btn--primary btn--sm"
              disabled={loading}
              data-testid="store-search-btn"
            >
              <Icon name="search" size={13} />
              Search
            </button>
          </form>

          <label className="store-toggle">
            <input
              type="checkbox"
              checked={verifiedOnly}
              onChange={(e) => {
                setVerifiedOnly(e.target.checked)
                setPage(0)
              }}
              data-testid="store-verified-toggle"
            />
            <span>Verified only</span>
          </label>
        </div>

        <p className="store-privacy-note">
          Public free catalog only — no Roblox login or <code>.ROBLOSECURITY</code> cookie required.
        </p>

        {error ? (
          <div className="assets-notice assets-notice--error" role="alert">
            {error}
          </div>
        ) : null}
        {warning ? (
          <div className="assets-notice" role="status">
            {warning}
          </div>
        ) : null}
        {notice ? (
          <div className="assets-notice assets-notice--success" role="status">
            {notice}
          </div>
        ) : null}

        {loading ? (
          <div className="store-empty">
            <span className="spinner" aria-hidden="true" />
            <span>Searching Creator Store…</span>
          </div>
        ) : items.length === 0 ? (
          <div className="store-empty">
            <Icon name="search" size={24} />
            <span>No free Creator Store items matched this query.</span>
          </div>
        ) : (
          <div className="store-grid" data-testid="store-grid">
            {items.map((item) => {
              const isSelected = selectedItem?.assetId === item.assetId
              return (
                <button
                  key={item.assetId}
                  type="button"
                  className={`store-card ${isSelected ? 'is-selected' : ''}`}
                  data-testid={`store-card-${item.assetId}`}
                  onClick={() => void handleInspect(item)}
                >
                  <div className="store-card__thumb">
                    {item.thumbnailDataUrl ? (
                      <img src={item.thumbnailDataUrl} alt={item.name} />
                    ) : (
                      <Icon name={item.category === 'audio' ? 'sparkles' : 'cube'} size={24} />
                    )}
                  </div>
                  <div className="store-card__body">
                    <strong className="store-card__title" title={item.name}>
                      {item.name}
                    </strong>
                    <span className="store-card__creator">
                      {item.isVerifiedCreator ? <Icon name="shield" size={11} /> : null}
                      <span>{item.creatorName}</span>
                    </span>
                    <div className="store-card__meta">
                      <StatusPill tone={badgeTone(item.previewBadge)}>
                        {badgeLabel(item.previewBadge)}
                      </StatusPill>
                      <span className="store-card__votes">+{item.upVotes}</span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}

        <div className="store-pagination">
          <span className="store-card__votes">
            {totalResults > 0 ? `Page ${page + 1} · ${totalResults.toLocaleString()} free items` : `Page ${page + 1}`}
          </span>
          <div className="assets-btn-row">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={loading || page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={loading || !hasMore}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </div>

      <aside className="store-inspector" data-testid="store-inspector">
        {!selectedItem ? (
          <div className="store-empty">
            <Icon name="shield" size={24} />
            <span>Select an asset to scan scripts and inspect safety signals before inserting.</span>
          </div>
        ) : (
          <div className="store-inspector__content">
            <div className="store-inspector__head">
              <strong>{selectedItem.name}</strong>
              <span className="store-card__creator">
                {selectedItem.isVerifiedCreator ? <Icon name="shield" size={12} /> : null}
                <span>
                  {selectedItem.creatorName} · ID {selectedItem.assetId}
                </span>
              </span>
            </div>

            {inspecting ? (
              <div className="store-empty">
                <span className="spinner" aria-hidden="true" />
                <span>Scanning scripts…</span>
              </div>
            ) : activeSafety ? (
              <>
                <div className="store-safety-box">
                  <StatusPill tone={badgeTone(activeSafety.badge)}>
                    {badgeLabel(activeSafety.badge)}
                  </StatusPill>
                  <p>{activeSafety.summary}</p>
                  {activeSafety.note ? (
                    <p className="store-safety-note">{activeSafety.note}</p>
                  ) : null}
                </div>

                {activeSafety.findings.length > 0 ? (
                  <div className="store-findings">
                    <h4>Findings ({activeSafety.findings.length})</h4>
                    {activeSafety.findings.map((finding, idx) => (
                      <div
                        key={`${finding.ruleId}-${finding.scriptPath}-${finding.line}-${idx}`}
                        className="store-finding"
                      >
                        <div className="store-finding__head">
                          <strong>{finding.title}</strong>
                          <StatusPill tone={severityTone(finding.severity)}>
                            {finding.severity}
                          </StatusPill>
                        </div>
                        <span className="store-finding__loc">
                          {finding.scriptPath}:{finding.line}
                        </span>
                        <code className="store-finding__snippet">{finding.snippet}</code>
                        <p>{finding.explanation}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}

            <div className="store-insert-panel">
              <div className="assets-panel-title">
                <span>Insert into Studio</span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => void refreshStudioCaps()}
                >
                  <Icon name="refresh" size={12} />
                </button>
              </div>
              {studioCaps?.ready ? (
                <>
                  <div className="assets-field">
                    <label htmlFor="store-studio-select">Target Studio Window</label>
                    <select
                      id="store-studio-select"
                      className="assets-select"
                      value={selectedStudioId}
                      onChange={(e) => setSelectedStudioId(e.target.value)}
                    >
                      {studioCaps.studios.map((studio) => (
                        <option key={studio.id} value={studio.id}>
                          {studio.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="assets-field">
                    <label htmlFor="store-parent-select">Parent Container</label>
                    <select
                      id="store-parent-select"
                      className="assets-select"
                      value={parentPath}
                      onChange={(e) => setParentPath(e.target.value)}
                    >
                      {PARENT_PATHS.map((entry) => (
                        <option key={entry} value={entry}>
                          {entry}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={inspecting || inserting || !selectedStudioId}
                    onClick={() => void handleInsert()}
                    data-testid="store-insert-btn"
                  >
                    <Icon name="studio" size={13} />
                    {inserting ? 'Inserting…' : 'Insert into Studio'}
                  </button>
                </>
              ) : (
                <div className="assets-notice">
                  {studioCaps?.message ?? 'Open a place in Roblox Studio with Studio MCP enabled to insert assets.'}
                </div>
              )}
            </div>
          </div>
        )}
      </aside>
      {dialog}
    </div>
  )
}
