import { useMemo } from 'react'
import type { ChangeFileEntry } from '@shared/contracts'
import { buildSideBySideDiff } from '@shared/sideBySide'

export function SideBySideDiff({ file }: { file: ChangeFileEntry }): React.JSX.Element {
  const diff = useMemo(
    () => buildSideBySideDiff(file.diff, file.binary),
    [file.binary, file.diff]
  )

  if (diff.rows.length === 0) {
    return (
      <div className="side-diff side-diff--empty" data-testid="side-by-side-diff">
        <p>{diff.note ?? 'No side-by-side preview is available for this change.'}</p>
      </div>
    )
  }

  return (
    <div className="side-diff" data-testid="side-by-side-diff">
      <div className="side-diff__heads" aria-hidden="true">
        <div>Before</div>
        <div>After</div>
      </div>
      <div
        className="side-diff__body"
        role="table"
        aria-label={`Side-by-side diff for ${file.path}`}
      >
        {diff.rows.map((row, index) => {
          if (row.kind === 'hunk') {
            return (
              <div
                className="side-diff__hunk"
                role="row"
                key={`hunk-${index}`}
              >
                {row.header}
              </div>
            )
          }
          const oldSign =
            row.kind === 'change' || row.kind === 'delete' ? '-' : ' '
          const newSign = row.kind === 'change' || row.kind === 'add' ? '+' : ' '
          return (
            <div
              className={`side-diff__row side-diff__row--${row.kind}`}
              role="row"
              key={`row-${index}`}
              data-row-kind={row.kind}
            >
              <div className="side-diff__cell side-diff__cell--old">
                <span className="side-diff__num">{row.oldNumber ?? ''}</span>
                <span className="side-diff__sign" aria-hidden="true">
                  {oldSign}
                </span>
                <code>{row.oldText === '' ? '\u00a0' : row.oldText}</code>
              </div>
              <div className="side-diff__cell side-diff__cell--new">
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
      {diff.note ? <p className="side-diff__note">{diff.note}</p> : null}
    </div>
  )
}
