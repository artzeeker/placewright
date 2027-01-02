import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import { getStudioCache } from '../lib/studioCache'
import {
  DEFAULT_COMPETITOR_TILES,
  FORMAT_SPECS,
  renderCroppedPngDataUrl,
  type CompetitorTile,
  type LuminanceContrastReport,
  type ThumbnailFormat
} from '../lib/thumbnailCanvas'
import '../styles/market-tester.css'

interface ThumbnailTesterModalProps {
  projectId: string
  projectName?: string
  initialImageDataUrl?: string | null
  onCapture3d?: () => string | null
  onClose: () => void
}

type SurfaceMode = 'desktop' | 'mobile' | 'side-by-side'

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

export function ThumbnailTesterModal({
  projectId,
  projectName,
  initialImageDataUrl = null,
  onCapture3d,
  onClose
}: ThumbnailTesterModalProps): React.JSX.Element {
  const [sourceDataUrl, setSourceDataUrl] = useState<string | null>(
    initialImageDataUrl
  )
  const [format, setFormat] = useState<ThumbnailFormat>('thumbnail')
  const [surface, setSurface] = useState<SurfaceMode>('side-by-side')
  const [zoom, setZoom] = useState(1)
  const [panX, setPanX] = useState(0)
  const [panY, setPanY] = useState(0)
  const [title, setTitle] = useState(projectName || 'My Roblox Game')
  const [safeZones, setSafeZones] = useState(true)
  const [grayscale, setGrayscale] = useState(false)
  const [squintBlur, setSquintBlur] = useState(false)
  const [slotIndex, setSlotIndex] = useState(1)
  const [competitors, setCompetitors] = useState<CompetitorTile[]>(
    DEFAULT_COMPETITOR_TILES
  )
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null)
  const [contrast, setContrast] = useState<LuminanceContrastReport | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const loadedImageRef = useRef<HTMLImageElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    void window.roblue.market
      .getSnapshot()
      .then((res) => {
        if (!cancelled && res.ok && res.value.games.length >= 4) {
          const tiles: CompetitorTile[] = res.value.games.slice(0, 8).map((game, idx) => ({
            id: game.universeId,
            title: game.name,
            playingLabel: formatCompact(game.playing),
            likeLabel: game.likeRatio !== null ? `${game.likeRatio}%` : '—',
            imageDataUrl: game.thumbnailDataUrl,
            accentIndex: idx % 5
          }))
          setCompetitors(tiles)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!sourceDataUrl) {
      loadedImageRef.current = null
      setPreviewDataUrl(null)
      setContrast(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      loadedImageRef.current = img
      try {
        const rendered = renderCroppedPngDataUrl(img, { format, zoom, panX, panY })
        setPreviewDataUrl(rendered.dataUrl)
        setContrast(rendered.contrast)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not render crop preview.')
      }
    }
    img.onerror = () => {
      if (!cancelled) setError('Could not decode the selected image.')
    }
    img.src = sourceDataUrl
    return () => {
      cancelled = true
    }
  }, [sourceDataUrl, format, zoom, panX, panY])

  const mixedTiles = useMemo(() => {
    const candidate: CompetitorTile = {
      id: '__candidate__',
      title: title.trim() || 'Your Game',
      playingLabel: 'NEW',
      likeLabel: '100%',
      imageDataUrl: previewDataUrl,
      accentIndex: 0
    }
    const base = competitors.slice(0, 5)
    const clampedSlot = Math.max(0, Math.min(base.length, slotIndex))
    return [...base.slice(0, clampedSlot), candidate, ...base.slice(clampedSlot)]
  }, [competitors, title, previewDataUrl, slotIndex])

  const handleFilePicked = (file: File | undefined): void => {
    if (!file) return
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      setError('Select a PNG, JPEG, or WebP image file.')
      return
    }
    setError(null)
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSourceDataUrl(reader.result)
        setZoom(1)
        setPanX(0)
        setPanY(0)
      }
    }
    reader.readAsDataURL(file)
  }

  const handleUseStudioScreenshot = (): void => {
    const cached = getStudioCache(projectId)?.screenshot?.dataUrl ?? null
    if (!cached) {
      setError('No cached Studio screenshot found. Capture one in the Studio tab first.')
      return
    }
    setError(null)
    setSourceDataUrl(cached)
  }

  const handleExportPng = async (): Promise<void> => {
    const img = loadedImageRef.current
    if (!img || saving) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const rendered = renderCroppedPngDataUrl(img, { format, zoom, panX, panY })
      const safeSlug = (title.trim() || 'roblue')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'roblue'
      const suggested =
        format === 'icon'
          ? `${safeSlug}-icon-512x512.png`
          : `${safeSlug}-thumb-1920x1080.png`
      const res = await window.roblue.studio.saveScreenshot(
        projectId,
        rendered.dataUrl,
        suggested
      )
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (res.value.saved) {
        setNotice(
          `Saved ${rendered.width}×${rendered.height} PNG${res.value.path ? ` to ${res.value.path}` : ''}.`
        )
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Export failed.')
    } finally {
      setSaving(false)
    }
  }

  const renderGrid = (mode: 'desktop' | 'mobile'): React.JSX.Element => {
    const gridClass =
      mode === 'desktop'
        ? format === 'icon'
          ? 'thumb-grid thumb-grid--desktop-icon'
          : 'thumb-grid thumb-grid--desktop-thumb'
        : format === 'icon'
          ? 'thumb-grid thumb-grid--mobile-icon'
          : 'thumb-grid thumb-grid--mobile-thumb'

    return (
      <div className={gridClass}>
        {mixedTiles.map((tile) => {
          const isCandidate = tile.id === '__candidate__'
          const mediaClasses = [
            'thumb-card__media',
            `thumb-card__media--${format}`,
            grayscale ? 'is-grayscale' : '',
            squintBlur ? 'is-blur' : ''
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <div key={`${mode}-${tile.id}`} className={`thumb-card ${isCandidate ? 'is-candidate' : ''}`}>
              <div className={mediaClasses}>
                {tile.imageDataUrl ? (
                  <img src={tile.imageDataUrl} alt={tile.title} />
                ) : (
                  <div className={`thumb-card__synth thumb-card__synth--${tile.accentIndex}`}>
                    {tile.title}
                  </div>
                )}
                {isCandidate && safeZones ? <div className="thumb-card__safe-zone" /> : null}
              </div>
              <span className="thumb-card__title" title={tile.title}>
                {tile.title}
              </span>
              <span className="thumb-card__stats">
                {tile.playingLabel} playing · {tile.likeLabel} likes
              </span>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div
      className="thumb-backdrop"
      role="dialog"
      aria-label="Thumbnail & Icon Competitor Grid Tester"
      data-testid="thumbnail-tester-modal"
      onClick={onClose}
    >
      <div className="thumb-modal" onClick={(e) => e.stopPropagation()}>
        <header className="thumb-modal__head">
          <div className="thumb-modal__title">
            <Icon name="camera" size={18} />
            <h2>Thumbnail &amp; Icon Competitor Grid Tester</h2>
          </div>
          <div className="thumb-modal__actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onClose}
              aria-label="Close Thumbnail Tester"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="thumb-layout">
          <aside className="thumb-controls">
            <div className="thumb-field">
              <span>Format</span>
              <div className="assets-btn-row">
                <button
                  type="button"
                  className={`assets-chip ${format === 'icon' ? 'is-active' : ''}`}
                  onClick={() => setFormat('icon')}
                >
                  Icon 1:1
                </button>
                <button
                  type="button"
                  className={`assets-chip ${format === 'thumbnail' ? 'is-active' : ''}`}
                  onClick={() => setFormat('thumbnail')}
                >
                  Thumb 16:9
                </button>
              </div>
            </div>

            <div className="thumb-field">
              <span>Candidate Image Source</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(e) => handleFilePicked(e.target.files?.[0])}
              />
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="folderPlus" size={13} />
                Upload PNG / JPG / WebP
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={handleUseStudioScreenshot}
              >
                <Icon name="studio" size={13} />
                Use Studio Screenshot
              </button>
              {onCapture3d ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    const snap = onCapture3d()
                    if (snap) setSourceDataUrl(snap)
                    else setError('Could not capture 3D viewport render.')
                  }}
                >
                  <Icon name="cube" size={13} />
                  Capture 3D Viewport
                </button>
              ) : null}
              <div
                className="thumb-dropzone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  handleFilePicked(e.dataTransfer.files?.[0])
                }}
              >
                Or drop image file here
              </div>
            </div>

            <div className="thumb-field">
              <label htmlFor="thumb-title-input">Preview Game Title</label>
              <input
                id="thumb-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="thumb-field">
              <label htmlFor="thumb-zoom">Zoom ({zoom.toFixed(2)}×)</label>
              <input
                id="thumb-zoom"
                type="range"
                min={1}
                max={3.5}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
              />
            </div>

            <div className="thumb-field">
              <label htmlFor="thumb-panx">Pan X ({Math.round(panX * 100)}%)</label>
              <input
                id="thumb-panx"
                type="range"
                min={-1}
                max={1}
                step={0.02}
                value={panX}
                onChange={(e) => setPanX(Number(e.target.value))}
              />
            </div>

            <div className="thumb-field">
              <label htmlFor="thumb-pany">Pan Y ({Math.round(panY * 100)}%)</label>
              <input
                id="thumb-pany"
                type="range"
                min={-1}
                max={1}
                step={0.02}
                value={panY}
                onChange={(e) => setPanY(Number(e.target.value))}
              />
            </div>

            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                setZoom(1)
                setPanX(0)
                setPanY(0)
              }}
            >
              Reset Crop
            </button>

            <div className="thumb-toggles">
              <label>
                <input
                  type="checkbox"
                  checked={safeZones}
                  onChange={(e) => setSafeZones(e.target.checked)}
                />
                Safe Zones
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={grayscale}
                  onChange={(e) => setGrayscale(e.target.checked)}
                />
                Grayscale
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={squintBlur}
                  onChange={(e) => setSquintBlur(e.target.checked)}
                />
                Squint Blur
              </label>
            </div>

            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setSlotIndex((prev) => (prev + 1) % 6)}
            >
              <Icon name="refresh" size={12} />
              Shuffle Position (#{slotIndex + 1})
            </button>

            {contrast ? (
              <div className="store-safety-box">
                <StatusPill
                  tone={
                    contrast.rating === 'strong'
                      ? 'success'
                      : contrast.rating === 'moderate'
                        ? 'warning'
                        : 'danger'
                  }
                >
                  {`Contrast: ${contrast.rating.toUpperCase()} (${contrast.contrastStdDev})`}
                </StatusPill>
                <p>{contrast.message}</p>
              </div>
            ) : null}
          </aside>

          <main className="thumb-preview">
            {error ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={14} />
                <span>{error}</span>
              </div>
            ) : null}
            {notice ? (
              <div className="notice notice--info" role="status">
                <Icon name="check" size={14} />
                <span>{notice}</span>
              </div>
            ) : null}

            <div className="thumb-surface-bar">
              <div className="assets-btn-row">
                {([
                  ['side-by-side', 'Side-by-Side'],
                  ['desktop', 'Desktop Discover'],
                  ['mobile', 'Mobile Discover']
                ] as Array<[SurfaceMode, string]>).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`assets-chip ${surface === id ? 'is-active' : ''}`}
                    onClick={() => setSurface(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="store-card__votes">
                Export target: {FORMAT_SPECS[format].label}
              </span>
            </div>

            {surface === 'desktop' ? (
              renderGrid('desktop')
            ) : surface === 'mobile' ? (
              renderGrid('mobile')
            ) : (
              <div className="thumb-side-by-side">
                <div>
                  <p className="thumb-card__stats">Desktop Discover</p>
                  {renderGrid('desktop')}
                </div>
                <div>
                  <p className="thumb-card__stats">Mobile Discover</p>
                  {renderGrid('mobile')}
                </div>
              </div>
            )}
          </main>
        </div>

        <footer className="thumb-modal__foot">
          <span className="store-card__votes">
            Local-only framing &amp; export — nothing is uploaded to Roblox automatically.
          </span>
          <div className="assets-btn-row">
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={!sourceDataUrl || saving}
              onClick={() => void handleExportPng()}
              data-testid="thumb-export-btn"
            >
              <Icon name="download" size={13} />
              {saving ? 'Exporting…' : `Export PNG (${FORMAT_SPECS[format].width}×${FORMAT_SPECS[format].height})`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
