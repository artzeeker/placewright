import { useEffect, useMemo, useState } from 'react'
import type { ChangeFileEntry } from '@shared/contracts'
import { buildSideBySideDiff, buildUnifiedDiff } from '@shared/sideBySide'
import { classifyMediaPath } from '../lib/chatRichContent'
import { Icon } from './Icon'

export type DiffViewMode = 'unified' | 'split'

const DIFF_VIEW_MODE_KEY = 'roblue:diff-view-mode'
const INITIAL_ROW_LIMIT = 400
const ROW_BATCH_SIZE = 400

export function readStoredDiffViewMode(): DiffViewMode {
  try {
    return window.localStorage.getItem(DIFF_VIEW_MODE_KEY) === 'split' ? 'split' : 'unified'
  } catch {
    return 'unified'
  }
}

export function persistDiffViewMode(mode: DiffViewMode): void {
  try {
    window.localStorage.setItem(DIFF_VIEW_MODE_KEY, mode)
  } catch {
    // Diff preference persistence is best-effort.
  }
}

export function DiffModeToggle({
  mode,
  onChange
}: {
  mode: DiffViewMode
  onChange: (mode: DiffViewMode) => void
}): React.JSX.Element {
  return (
    <div className="diff-mode-toggle" role="group" aria-label="Diff layout">
      <button
        type="button"
        data-testid="diff-mode-unified"
        className={`workspace-seg-btn ${mode === 'unified' ? 'is-active' : ''}`}
        aria-pressed={mode === 'unified'}
        onClick={() => onChange('unified')}
      >
        Unified
      </button>
      <button
        type="button"
        data-testid="diff-mode-split"
        className={`workspace-seg-btn ${mode === 'split' ? 'is-active' : ''}`}
        aria-pressed={mode === 'split'}
        onClick={() => onChange('split')}
      >
        Side-by-Side
      </button>
    </div>
  )
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function DiffImagePreview({
  projectId,
  file
}: {
  projectId: string
  file: ChangeFileEntry
}): React.JSX.Element {
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    objectUrl: string | null
    size: number
    fileName: string
    error: string | null
  }>({
    status: 'loading',
    objectUrl: null,
    size: 0,
    fileName: file.path.split(/[\\/]/).pop() ?? file.path,
    error: null
  })
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    let active = true
    let createdUrl: string | null = null
    setDimensions(null)
    setState({
      status: 'loading',
      objectUrl: null,
      size: 0,
      fileName: file.path.split(/[\\/]/).pop() ?? file.path,
      error: null
    })

    void (async () => {
      try {
        const result = await window.roblue.chat.readMedia(projectId, file.path)
        if (!active) return
        if (!result.ok || result.value.kind !== 'image') {
          setState({
            status: 'error',
            objectUrl: null,
            size: 0,
            fileName: file.path.split(/[\\/]/).pop() ?? file.path,
            error: result.ok ? 'Unsupported image format.' : result.error
          })
          return
        }
        const blob = new Blob([result.value.bytes.slice()], { type: result.value.mimeType })
        createdUrl = URL.createObjectURL(blob)
        if (!active) {
          URL.revokeObjectURL(createdUrl)
          createdUrl = null
          return
        }
        setState({
          status: 'ready',
          objectUrl: createdUrl,
          size: result.value.size,
          fileName: result.value.fileName,
          error: null
        })
      } catch (caught) {
        if (!active) return
        setState({
          status: 'error',
          objectUrl: null,
          size: 0,
          fileName: file.path.split(/[\\/]/).pop() ?? file.path,
          error: caught instanceof Error ? caught.message : 'Could not preview image.'
        })
      }
    })()

    return () => {
      active = false
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [projectId, file.path])

  if (state.status === 'loading') {
    return (
      <div className="side-diff side-diff--empty diff-image-preview--loading" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>Loading image preview…</p>
      </div>
    )
  }

  if (state.status === 'error' || !state.objectUrl) {
    return (
      <div className="side-diff side-diff--empty">
        <p>{state.error ?? 'Binary image preview unavailable.'}</p>
      </div>
    )
  }

  return (
    <div className="diff-image-preview" data-testid="diff-image-preview">
      <div className="diff-image-preview__stage">
        <img
          src={state.objectUrl}
          alt={file.path}
          onLoad={(event) => {
            const img = event.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setDimensions({ width: img.naturalWidth, height: img.naturalHeight })
            }
          }}
        />
      </div>
      <div className="diff-image-preview__meta">
        <span className="diff-image-preview__name" title={file.path}>
          {state.fileName}
        </span>
        {dimensions ? (
          <span className="diff-image-preview__stat">
            {dimensions.width} × {dimensions.height} px
          </span>
        ) : null}
        <span className="diff-image-preview__stat">{formatFileSize(state.size)}</span>
        <button
          type="button"
          className="btn btn--ghost btn--small diff-image-preview__reveal"
          onClick={() => void window.roblue.chat.revealMedia(projectId, file.path)}
        >
          <Icon name="folder" size={12} />
          Show in Folder
        </button>
      </div>
    </div>
  )
}

export function SideBySideDiff({
  file,
  mode = 'unified',
  projectId = null
}: {
  file: ChangeFileEntry
  mode?: DiffViewMode
  projectId?: string | null
}): React.JSX.Element {
  const isImagePreviewable = Boolean(
    file.binary &&
      file.status !== 'deleted' &&
      projectId &&
      classifyMediaPath(file.path) === 'image'
  )
  const splitDiff = useMemo(
    () =>
      !isImagePreviewable && mode === 'split'
        ? buildSideBySideDiff(file.diff, file.binary)
        : null,
    [file.binary, file.diff, isImagePreviewable, mode]
  )
  const unifiedDiff = useMemo(
    () =>
      !isImagePreviewable && mode === 'unified'
        ? buildUnifiedDiff(file.diff, file.binary)
        : null,
    [file.binary, file.diff, isImagePreviewable, mode]
  )
  const [visibleRows, setVisibleRows] = useState(INITIAL_ROW_LIMIT)

  useEffect(() => {
    setVisibleRows(INITIAL_ROW_LIMIT)
  }, [file.path, file.diff, mode])

  if (isImagePreviewable && projectId) {
    return <DiffImagePreview projectId={projectId} file={file} />
  }

  if (mode === 'unified' && unifiedDiff) {
    if (unifiedDiff.rows.length === 0) {
      return (
        <div
          className="side-diff side-diff--empty unified-diff"
          data-testid="unified-diff"
          data-diff-mode="unified"
        >
          <p>{unifiedDiff.note ?? 'No diff preview is available for this change.'}</p>
        </div>
      )
    }

    const renderedRows = unifiedDiff.rows.slice(0, visibleRows)
    const remaining = unifiedDiff.rows.length - renderedRows.length

    return (
      <div
        className="unified-diff"
        role="table"
        aria-label={`Unified diff for ${file.path}`}
        data-testid="unified-diff"
        data-diff-mode="unified"
      >
        <div className="unified-diff__body" role="rowgroup">
          {renderedRows.map((row, index) => {
            if (row.kind === 'hunk') {
              return (
                <div className="unified-diff__hunk" role="row" key={`uhunk-${index}`}>
                  <div className="unified-diff__hunk-label" role="cell">
                    {row.header}
                  </div>
                </div>
              )
            }
            const sign = row.kind === 'add' ? '+' : row.kind === 'delete' ? '-' : ' '
            return (
              <div
                className={`unified-diff__row unified-diff__row--${row.kind}`}
                role="row"
                key={`urow-${index}`}
                data-row-kind={row.kind}
              >
                <span className="unified-diff__num" role="cell">
                  {row.oldNumber ?? ''}
                </span>
                <span className="unified-diff__num" role="cell">
                  {row.newNumber ?? ''}
                </span>
                <span className="unified-diff__sign" aria-hidden="true">
                  {sign}
                </span>
                <code className="unified-diff__code" role="cell">
                  {row.text === '' ? '\u00a0' : row.text}
                </code>
              </div>
            )
          })}
        </div>
        {remaining > 0 ? (
          <div className="side-diff__more-wrap">
            <button
              type="button"
              className="btn btn--secondary btn--small side-diff__more"
              onClick={() =>
                setVisibleRows((count) => Math.min(count + ROW_BATCH_SIZE, unifiedDiff.rows.length))
              }
            >
              Show more lines
            </button>
            <span className="side-diff__more-note">{remaining} more lines</span>
          </div>
        ) : null}
        {unifiedDiff.note ? <p className="side-diff__note">{unifiedDiff.note}</p> : null}
      </div>
    )
  }

  const diff = splitDiff ?? buildSideBySideDiff(file.diff, file.binary)

  if (diff.rows.length === 0) {
    return (
      <div
        className="side-diff side-diff--empty"
        data-testid="side-by-side-diff"
        data-diff-mode="split"
      >
        <p>{diff.note ?? 'No side-by-side preview is available for this change.'}</p>
      </div>
    )
  }

  const renderedRows = diff.rows.slice(0, visibleRows)
  const remaining = diff.rows.length - renderedRows.length

  return (
    <div
      className="side-diff"
      role="table"
      aria-label={`Side-by-side diff for ${file.path}`}
      data-testid="side-by-side-diff"
      data-diff-mode="split"
    >
      <div className="side-diff__heads" role="row">
        <div role="columnheader">Before</div>
        <div role="columnheader">After</div>
      </div>
      <div className="side-diff__body" role="rowgroup">
        {renderedRows.map((row, index) => {
          if (row.kind === 'hunk') {
            return (
              <div className="side-diff__hunk" role="row" key={`hunk-${index}`}>
                <div className="side-diff__hunk-label" role="cell">
                  {row.header}
                </div>
              </div>
            )
          }
          const oldSign = row.kind === 'change' || row.kind === 'delete' ? '-' : ' '
          const newSign = row.kind === 'change' || row.kind === 'add' ? '+' : ' '
          return (
            <div
              className={`side-diff__row side-diff__row--${row.kind}`}
              role="row"
              key={`row-${index}`}
              data-row-kind={row.kind}
            >
              <div className="side-diff__cell side-diff__cell--old" role="cell">
                <span className="side-diff__num">{row.oldNumber ?? ''}</span>
                <span className="side-diff__sign" aria-hidden="true">
                  {oldSign}
                </span>
                <code>{row.oldText === '' ? '\u00a0' : row.oldText}</code>
              </div>
              <div className="side-diff__cell side-diff__cell--new" role="cell">
                <span className="side-diff__num">{row.newNumber ?? ''}</span>
                <span className="side-diff__sign" aria-hidden="true">
                  {newSign}
                </span>
                <code>{row.newText === '' ? '\u00a0' : row.newText}</code>
              </div>
            </div>
          )
        })}
      </div>
      {remaining > 0 ? (
        <div className="side-diff__more-wrap">
          <button
            type="button"
            className="btn btn--secondary btn--small side-diff__more"
            onClick={() =>
              setVisibleRows((count) => Math.min(count + ROW_BATCH_SIZE, diff.rows.length))
            }
          >
            Show more lines
          </button>
          <span className="side-diff__more-note">{remaining} more lines</span>
        </div>
      ) : null}
      {diff.note ? <p className="side-diff__note">{diff.note}</p> : null}
    </div>
  )
}
