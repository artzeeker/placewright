import { useCallback, useEffect, useState } from 'react'
import type {
  FfmpegStatus,
  PromoFramingMode,
  PromoRenderProgressEvent,
  PromoTemplateId
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import '../styles/market-tester.css'

interface PromoStudioModalProps {
  projectId: string
  projectName: string
  onClose: () => void
}

const TEMPLATES: Array<{ id: PromoTemplateId; label: string; desc: string }> = [
  { id: 'prompt-story', label: 'Prompt Story', desc: 'Top hook banner + bottom caption over gameplay.' },
  { id: 'showcase', label: 'Showcase', desc: 'Center title pill + subtle vignette highlight.' },
  { id: 'teach-one-thing', label: 'Teach One Thing', desc: 'Tip header + clean lower safe-zone text.' }
]

export function PromoStudioModal({
  projectId,
  projectName,
  onClose
}: PromoStudioModalProps): React.JSX.Element {
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  const [clipPath, setClipPath] = useState<string | null>(null)
  const [templateId, setTemplateId] = useState<PromoTemplateId>('prompt-story')
  const [framing, setFraming] = useState<PromoFramingMode>('blur-pad')
  const [topic, setTopic] = useState(projectName)
  const [hookText, setHookText] = useState(`Check out ${projectName}`)
  const [subtitleText, setSubtitleText] = useState('Play now on Roblox')
  const [caption, setCaption] = useState('')
  const [hashtags, setHashtags] = useState('#Roblox #RobloxDev #GameDev')
  const [startSec, setStartSec] = useState('0')
  const [endSec, setEndSec] = useState('15')
  const [drafting, setDrafting] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [progress, setProgress] = useState<PromoRenderProgressEvent | null>(null)
  const [outputPath, setOutputPath] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refreshFfmpeg = useCallback(async (): Promise<void> => {
    const res = await window.roblue.media.ffmpegStatus()
    if (res.ok) setFfmpeg(res.value)
  }, [])

  useEffect(() => {
    void refreshFfmpeg()
    return window.roblue.media.onRenderProgress((event) => {
      setProgress(event)
    })
  }, [refreshFfmpeg])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !rendering && !installing) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [installing, onClose, rendering])

  const handleInstallFfmpeg = async (): Promise<void> => {
    setInstalling(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.media.installFfmpeg()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setFfmpeg(res.value)
      setNotice('ffmpeg installed and verified.')
    } finally {
      setInstalling(false)
    }
  }

  const handlePickClip = async (): Promise<void> => {
    const res = await window.roblue.media.pickClip()
    if (!res.ok) {
      setError(res.error)
      return
    }
    if (res.value) {
      setClipPath(res.value)
      setError(null)
    }
  }

  const handleDraftCopy = async (): Promise<void> => {
    setDrafting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.media.draftCopy({
        projectId,
        templateId,
        topic: topic.trim() || projectName
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setHookText(res.value.hook)
      setSubtitleText(res.value.subtitle)
      setCaption(res.value.caption)
      setHashtags(res.value.hashtags.join(' '))
      setNotice(
        res.value.source === 'ai'
          ? 'Drafted copy with AI.'
          : 'Loaded editable template copy (no Direct API key configured).'
      )
    } finally {
      setDrafting(false)
    }
  }

  const handleRender = async (): Promise<void> => {
    if (!clipPath || rendering) return
    setRendering(true)
    setError(null)
    setNotice(null)
    setOutputPath(null)
    try {
      const res = await window.roblue.media.renderPromo({
        projectId,
        clipPath,
        templateId,
        framing,
        hookText,
        subtitleText,
        startSec: Number(startSec) || 0,
        endSec: Number(endSec) || 15
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (res.value.rendered) {
        setOutputPath(res.value.outputPath)
        setNotice(res.value.message)
      } else {
        setNotice(res.value.message)
      }
    } finally {
      setRendering(false)
    }
  }

  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(`Copied ${label}.`)
    } catch {
      setError('Could not copy to clipboard.')
    }
  }

  return (
    <div
      className="market-backdrop"
      role="dialog"
      aria-label="9:16 Promo Video Studio"
      data-testid="promo-studio-modal"
      onClick={onClose}
    >
      <div className="market-modal" onClick={(e) => e.stopPropagation()}>
        <header className="market-modal__head">
          <div className="market-modal__title">
            <Icon name="play" size={18} />
            <h2>9:16 Promo Video Studio</h2>
            <StatusPill tone={ffmpeg?.available ? 'success' : 'warning'}>
              {ffmpeg?.available ? `ffmpeg ready (${ffmpeg.source})` : 'ffmpeg missing'}
            </StatusPill>
          </div>
          <div className="market-modal__actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close Promo Studio">
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="market-body">
          {ffmpeg && !ffmpeg.available ? (
            <div className="promo-setup-banner">
              <div>
                <strong>Optional managed ffmpeg required for rendering</strong>
                <p>
                  Not bundled in the base installer ({ffmpeg.downloadSizeHint} from{' '}
                  <code>{ffmpeg.downloadSource}</code>, SHA-256 verified). Or install ffmpeg on your
                  system PATH.
                </p>
              </div>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={installing}
                onClick={() => void handleInstallFfmpeg()}
              >
                <Icon name="download" size={13} />
                {installing ? 'Installing…' : 'Install ffmpeg'}
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--info" role="status">
              <Icon name="info" size={14} />
              <span>{notice}</span>
            </div>
          ) : null}

          <div className="promo-grid">
            <div className="promo-col">
              <div className="thumb-field">
                <span>1. Gameplay Clip (.mp4, .mov, .webm, .mkv)</span>
                <div className="assets-btn-row">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => void handlePickClip()}
                    data-testid="promo-pick-clip-btn"
                  >
                    <Icon name="folderPlus" size={13} />
                    Choose Clip…
                  </button>
                  <span className="store-card__votes">
                    {clipPath ? clipPath.split(/[\\/]/).pop() : 'No clip selected'}
                  </span>
                </div>
              </div>

              <div className="thumb-field">
                <span>2. Vertical 9:16 Template</span>
                <div className="promo-templates">
                  {TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className={`promo-tpl-card ${templateId === tpl.id ? 'is-active' : ''}`}
                      onClick={() => setTemplateId(tpl.id)}
                    >
                      <strong>{tpl.label}</strong>
                      <span>{tpl.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="assets-row-2">
                <div className="thumb-field">
                  <span>Framing (1080×1920)</span>
                  <div className="assets-btn-row">
                    <button
                      type="button"
                      className={`assets-chip ${framing === 'blur-pad' ? 'is-active' : ''}`}
                      onClick={() => setFraming('blur-pad')}
                    >
                      Blur Pad
                    </button>
                    <button
                      type="button"
                      className={`assets-chip ${framing === 'crop-fill' ? 'is-active' : ''}`}
                      onClick={() => setFraming('crop-fill')}
                    >
                      Crop Fill
                    </button>
                  </div>
                </div>
                <div className="assets-row-2">
                  <div className="thumb-field">
                    <label htmlFor="promo-start">Start (s)</label>
                    <input
                      id="promo-start"
                      type="text"
                      value={startSec}
                      onChange={(e) => setStartSec(e.target.value)}
                    />
                  </div>
                  <div className="thumb-field">
                    <label htmlFor="promo-end">End (s)</label>
                    <input
                      id="promo-end"
                      type="text"
                      value={endSec}
                      onChange={(e) => setEndSec(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="promo-col">
              <div className="thumb-field">
                <label htmlFor="promo-topic">Topic / Feature Highlight</label>
                <div className="assets-btn-row">
                  <input
                    id="promo-topic"
                    type="text"
                    className="assets-input"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={drafting}
                    onClick={() => void handleDraftCopy()}
                  >
                    <Icon name="sparkles" size={13} />
                    {drafting ? 'Drafting…' : 'Draft Copy'}
                  </button>
                </div>
              </div>
              <div className="thumb-field">
                <label htmlFor="promo-hook">Hook Text</label>
                <input
                  id="promo-hook"
                  type="text"
                  value={hookText}
                  onChange={(e) => setHookText(e.target.value)}
                />
              </div>
              <div className="thumb-field">
                <label htmlFor="promo-sub">Subtitle</label>
                <input
                  id="promo-sub"
                  type="text"
                  value={subtitleText}
                  onChange={(e) => setSubtitleText(e.target.value)}
                />
              </div>
              <div className="thumb-field">
                <label htmlFor="promo-caption">Post Caption</label>
                <textarea
                  id="promo-caption"
                  className="assets-textarea"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Click Draft Copy or write your caption…"
                />
              </div>
              <div className="thumb-field">
                <label htmlFor="promo-tags">Hashtags</label>
                <input
                  id="promo-tags"
                  type="text"
                  value={hashtags}
                  onChange={(e) => setHashtags(e.target.value)}
                />
              </div>
              <div className="assets-btn-row">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={!caption.trim()}
                  onClick={() => void copyText(caption, 'caption')}
                >
                  Copy Caption
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={!hashtags.trim()}
                  onClick={() => void copyText(hashtags, 'hashtags')}
                >
                  Copy Hashtags
                </button>
              </div>
            </div>
          </div>

          {progress && (rendering || progress.phase === 'done') ? (
            <div className="promo-progress">
              <div className="promo-progress__bar">
                <div
                  className="promo-progress__fill"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <span className="store-card__votes">{progress.message}</span>
            </div>
          ) : null}

          {outputPath ? (
            <div className="assets-btn-row">
              <span className="store-card__votes">Exported: <code>{outputPath}</code></span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void copyText(outputPath, 'MP4 path')}
              >
                Copy Path
              </button>
            </div>
          ) : null}
        </div>

        <footer className="thumb-modal__foot">
          <span className="store-card__votes">
            Local MP4 render only — zero social media logins or auto-posting.
          </span>
          <div className="assets-btn-row">
            {rendering ? (
              <button
                type="button"
                className="btn btn--danger btn--sm"
                onClick={() => void window.roblue.media.cancelRender()}
              >
                <Icon name="stop" size={12} />
                Cancel Render
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={!ffmpeg?.available || !clipPath || rendering}
              onClick={() => void handleRender()}
              data-testid="promo-render-btn"
            >
              <Icon name="download" size={13} />
              {rendering ? 'Rendering…' : 'Export 9:16 MP4'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
