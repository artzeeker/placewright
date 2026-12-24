export type SideBySideRowKind = 'hunk' | 'context' | 'change' | 'add' | 'delete'

export interface SideBySideRow {
  kind: SideBySideRowKind
  header?: string
  oldNumber: number | null
  newNumber: number | null
  oldText: string
  newText: string
}

export interface SideBySideDiff {
  rows: SideBySideRow[]
  truncated: boolean
  note: string | null
}

interface DraftLine {
  text: string
}

/**
 * Converts a unified diff (as stored on a P2 changes part) into paired rows for
 * a side-by-side before/after review surface.
 */
export function buildSideBySideDiff(
  unifiedDiff: string,
  binary = false
): SideBySideDiff {
  if (binary) {
    return {
      rows: [],
      truncated: false,
      note: unifiedDiff.trim() || 'Binary or large file — side-by-side preview unavailable.'
    }
  }

  const lines = unifiedDiff.replace(/\r\n/g, '\n').split('\n')
  // Unified diffs end with a newline (and truncation markers add another).
  // Bare trailing empty strings are artifacts of splitting, not context rows.
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  const rows: SideBySideRow[] = []
  let oldLine = 0
  let newLine = 0
  let sawHunk = false
  let sawTruncated = false
  let ignoringMalformedHunk = false
  let deletions: DraftLine[] = []
  let additions: DraftLine[] = []

  const flushChanges = (): void => {
    const count = Math.max(deletions.length, additions.length)
    for (let index = 0; index < count; index += 1) {
      const deletion = deletions[index]
      const addition = additions[index]
      const kind: SideBySideRowKind =
        deletion !== undefined && addition !== undefined
          ? 'change'
          : deletion !== undefined
            ? 'delete'
            : 'add'
      rows.push({
        kind,
        oldNumber: deletion !== undefined ? oldLine++ : null,
        newNumber: addition !== undefined ? newLine++ : null,
        oldText: deletion?.text ?? '',
        newText: addition?.text ?? ''
      })
    }
    deletions = []
    additions = []
  }

  for (const line of lines) {
    if (!sawHunk) {
      if (
        line.startsWith('===') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.trim() === ''
      ) {
        continue
      }
    }

    if (line.startsWith('@@')) {
      flushChanges()
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
      if (!match) {
        ignoringMalformedHunk = true
        continue
      }
      ignoringMalformedHunk = false
      oldLine = Number(match[1])
      newLine = Number(match[2])
      sawHunk = true
      rows.push({
        kind: 'hunk',
        header: line,
        oldNumber: null,
        newNumber: null,
        oldText: '',
        newText: ''
      })
      continue
    }

    if (!sawHunk) {
      if (line.startsWith('… diff truncated')) {
        sawTruncated = true
      }
      continue
    }

    if (line.startsWith('\\')) {
      continue
    }

    if (!ignoringMalformedHunk) {
      if (line.startsWith('-')) {
        deletions.push({ text: line.slice(1) })
        continue
      }

      if (line.startsWith('+')) {
        additions.push({ text: line.slice(1) })
        continue
      }

      if (line.startsWith(' ')) {
        flushChanges()
        const text = line.slice(1)
        rows.push({
          kind: 'context',
          oldNumber: oldLine++,
          newNumber: newLine++,
          oldText: text,
          newText: text
        })
        continue
      }
    }

    // Prefixed code lines are handled above before this exact sentinel check,
    // so real code that mentions "diff truncated" is never dropped.
    if (line.startsWith('… diff truncated')) {
      flushChanges()
      sawTruncated = true
      continue
    }

    if (ignoringMalformedHunk) {
      continue
    }

    if (line === '') {
      flushChanges()
      rows.push({
        kind: 'context',
        oldNumber: oldLine++,
        newNumber: newLine++,
        oldText: '',
        newText: ''
      })
    }
  }

  flushChanges()

  if (!sawHunk) {
    return {
      rows: [],
      truncated: sawTruncated,
      note: unifiedDiff.trim() || 'No diff preview is available.'
    }
  }

  return {
    rows,
    truncated: sawTruncated,
    note: sawTruncated ? 'Diff truncated — showing available lines.' : null
  }
}
