import { useEffect, useMemo, useState } from 'react'
import type { ChangeFileEntry } from '@shared/contracts'
import { buildSideBySideDiff } from '@shared/sideBySide'

const INITIAL_ROW_LIMIT = 400
const ROW_BATCH_SIZE = 400

export function SideBySideDiff({ file }: { file: ChangeFileEntry }): React.JSX.Element {
  const diff = useMemo(
    () => buildSideBySideDiff(file.diff, file.binary),
    [file.binary, file.diff]
  )
  const [visibleRows, setVisibleRows] = useState(INITIAL_ROW_LIMIT)

  useEffect(() => {
    setVisibleRows(INITIAL_ROW_LIMIT)
  }, [file.path, file.diff])

  if (diff.rows.length === 0) {
    return (
      <div className="side-diff side-diff--empty" data-testid="side-by-side-diff">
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
