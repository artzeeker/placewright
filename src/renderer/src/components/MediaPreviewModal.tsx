import { useEffect, useState } from 'react'
import type { ChatMediaKind, Project } from '@shared/contracts'
import { classifyMediaPath } from '../lib/chatRichContent'
import { FileTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'

function baseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

interface MediaPreviewModalProps {
  project: Project
  path: string
  onClose: () => void
}

export function MediaPreviewModal({
  project,
  path,
  onClose
}: MediaPreviewModalProps): React.JSX.Element {
  const fileName = baseName(path)
  const declaredKind: ChatMediaKind = classifyMediaPath(path) ?? 'image'
  const [zoom, setZoom] = useState(false)
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    objectUrl: string | null
    kind: ChatMediaKind
    mimeType: string
    size: number
    error: string | null
  }>({
    status: 'loading',
    objectUrl: null,
    kind: declaredKind,
    mimeType: '',
    size: 0,
    error: null
  })

  useEffect(() => {
    let active = true
    let createdUrl: string | null = null
    setState({
      status: 'loading',
      objectUrl: null,
      kind: declaredKind,
      mimeType: '',
      size: 0,
      error: null
    })
    setZoom(false)

    void (async () => {
      try {
        const result = await window.roblue.chat.readMedia(project.id, path)
        if (!active) return
        if (!result.ok) {
          setState({
            status: 'error',
            objectUrl: null,
            kind: declaredKind,
            mimeType: '',
            size: 0,
            error: result.error
          })
          return
        }
        const payload = result.value
        const blob = new Blob([payload.bytes.slice()], { type: payload.mimeType })
        createdUrl = URL.createObjectURL(blob)
        if (!active) {
          URL.revokeObjectURL(createdUrl)
          createdUrl = null
          return
        }
        setState({
          status: 'ready',
          objectUrl: createdUrl,
          kind: payload.kind,
          mimeType: payload.mimeType,
          size: payload.size,
          error: null
        })
      } catch (caught) {
        if (!active) return
        setState({
          status: 'error',
          objectUrl: null,
          kind: declaredKind,
          mimeType: '',
          size: 0,
          error: caught instanceof Error ? caught.message : 'Could not load media file.'
        })
      }
    })()

    return () => {
      active = false
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [declaredKind, path, project.id])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (
        document.querySelector('[role="alertdialog"]') ||
        document.querySelector('[data-testid="quick-open-dialog"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <section
      className="media-preview-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Media preview: ${fileName}`}
      data-testid="media-preview-modal"
      data-kind={state.kind}
    >
      <header className="media-preview-modal__head">
        <div className="media-preview-modal__title">
          <FileTypeIcon path={path} size={15} />
          <div>
            <strong title={path}>{fileName}</strong>
            <span>
              {state.kind}
              {state.size > 0 ? ` · ${formatBytes(state.size)}` : ''}
            </span>
          </div>
        </div>
        <div className="media-preview-modal__actions">
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => void window.roblue.chat.revealMedia(project.id, path)}
          >
            <Icon name="folder" size={13} />
            Show in Folder
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close media preview"
            title="Close (Esc / Ctrl+W)"
            data-testid="media-preview-close"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>
      <div className="media-preview-modal__stage" data-testid="media-preview-stage">
        {state.status === 'loading' ? (
          <div className="media-preview-modal__state" role="status">
            <span className="spinner" aria-hidden="true" />
            <p>Loading {fileName}…</p>
          </div>
        ) : state.status === 'error' || !state.objectUrl ? (
          <div className="media-preview-modal__state media-preview-modal__state--error" role="alert">
            <Icon name="alert" size={20} />
            <p>{state.error ?? 'Could not preview this media file.'}</p>
          </div>
        ) : state.kind === 'image' ? (
          <img
            src={state.objectUrl}
            alt={fileName}
            className={zoom ? 'is-zoomed' : ''}
            onClick={() => setZoom((value) => !value)}
          />
        ) : state.kind === 'video' ? (
          <video src={state.objectUrl} controls autoPlay preload="metadata" />
        ) : (
          <div className="media-preview-modal__audio">
            <div className="media-preview-modal__audio-icon" aria-hidden="true">
              <Icon name="volume" size={28} />
            </div>
            <strong title={path}>{fileName}</strong>
            <audio src={state.objectUrl} controls autoPlay preload="metadata" />
          </div>
        )}
      </div>
    </section>
  )
}
