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
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  const rows: SideBySideRow[] = []
  let oldLine = 0
  let newLine = 0
  let sawHunk = false
  let sawTruncated = false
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
        continue
      }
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

    if (line.includes('diff truncated')) {
      flushChanges()
      sawTruncated = true
      continue
    }

    if (!sawHunk) {
      continue
    }

    if (line.startsWith('\\')) {
      continue
    }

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
