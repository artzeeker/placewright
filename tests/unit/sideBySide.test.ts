import { describe, expect, it } from 'vitest'
import { buildSideBySideDiff, buildUnifiedDiff } from '@shared/sideBySide'

describe('buildSideBySideDiff', () => {
  it('pairs modified lines and aligns line numbers in a hunk', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/src/init.luau',
        '+++ b/src/init.luau',
        '@@ -1,4 +1,4 @@',
        ' local version = 1',
        '-print(version)',
        '+print("updated", version)',
        ' local keep = true',
        ' print("done")',
        ''
      ].join('\n')
    )

    expect(result.truncated).toBe(false)
    expect(result.note).toBeNull()
    expect(result.rows).toEqual([
      {
        kind: 'hunk',
        header: '@@ -1,4 +1,4 @@',
        oldNumber: null,
        newNumber: null,
        oldText: '',
        newText: ''
      },
      { kind: 'context', oldNumber: 1, newNumber: 1, oldText: 'local version = 1', newText: 'local version = 1' },
      { kind: 'change', oldNumber: 2, newNumber: 2, oldText: 'print(version)', newText: 'print("updated", version)' },
      { kind: 'context', oldNumber: 3, newNumber: 3, oldText: 'local keep = true', newText: 'local keep = true' },
      { kind: 'context', oldNumber: 4, newNumber: 4, oldText: 'print("done")', newText: 'print("done")' }
    ])
  })

  it('handles added and deleted files with zero-line hunk starts', () => {
    const added = buildSideBySideDiff(
      ['--- /dev/null', '+++ b/notes.luau', '@@ -0,0 +1,2 @@', '+local a = 1', '+local b = 2', ''].join('\n')
    )
    expect(
      added.rows
        .filter((row) => row.kind === 'add')
        .map((row) => [row.oldNumber, row.newNumber, row.oldText, row.newText])
    ).toEqual([
      [null, 1, '', 'local a = 1'],
      [null, 2, '', 'local b = 2']
    ])

    const deleted = buildSideBySideDiff(
      ['--- a/obsolete.luau', '+++ /dev/null', '@@ -1,2 +0,0 @@', '--- remove me', '-return nil', ''].join('\n')
    )
    expect(
      deleted.rows
        .filter((row) => row.kind === 'delete')
        .map((row) => [row.oldNumber, row.newNumber, row.oldText, row.newText])
    ).toEqual([
      [1, null, '-- remove me', ''],
      [2, null, 'return nil', '']
    ])
  })

  it('handles unbalanced change blocks and content lines starting with dashes', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/file.luau',
        '+++ b/file.luau',
        '@@ -10,4 +10,3 @@',
        ' context',
        '--- comment removed',
        '-old one',
        '-old two',
        '+new one',
        ' tail',
        ''
      ].join('\n')
    )

    expect(result.rows.slice(1)).toEqual([
      { kind: 'context', oldNumber: 10, newNumber: 10, oldText: 'context', newText: 'context' },
      { kind: 'change', oldNumber: 11, newNumber: 11, oldText: '-- comment removed', newText: 'new one' },
      { kind: 'delete', oldNumber: 12, newNumber: null, oldText: 'old one', newText: '' },
      { kind: 'delete', oldNumber: 13, newNumber: null, oldText: 'old two', newText: '' },
      { kind: 'context', oldNumber: 14, newNumber: 12, oldText: 'tail', newText: 'tail' }
    ])
  })

  it('returns a note instead of rows for binary changes', () => {
    const result = buildSideBySideDiff(
      'Binary or large file changed — preview unavailable.',
      true
    )
    expect(result.rows).toEqual([])
    expect(result.note).toContain('Binary')
  })

  it('marks truncated diffs and ignores the truncation marker', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/file.luau',
        '+++ b/file.luau',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
        '… diff truncated (120 characters omitted)',
        ''
      ].join('\n')
    )
    expect(result.truncated).toBe(true)
    expect(result.note).toMatch(/truncated/i)
    expect(result.rows.some((row) => row.oldText.includes('truncated'))).toBe(false)
    expect(result.rows.some((row) => row.kind === 'change')).toBe(true)
  })

  it('returns a fallback note when no hunk is present', () => {
    const result = buildSideBySideDiff('not a unified diff')
    expect(result.rows).toEqual([])
    expect(result.note).toBe('not a unified diff')
  })

  it('keeps real code lines that mention diff truncated', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/file.luau',
        '+++ b/file.luau',
        '@@ -1,3 +1,3 @@',
        ' local keeping = true',
        '-print("diff truncated")',
        '+print("not diff truncated")',
        ' -- diff truncated note',
        ''
      ].join('\n')
    )

    expect(result.truncated).toBe(false)
    expect(result.note).toBeNull()
    expect(result.rows.slice(1)).toEqual([
      {
        kind: 'context',
        oldNumber: 1,
        newNumber: 1,
        oldText: 'local keeping = true',
        newText: 'local keeping = true'
      },
      {
        kind: 'change',
        oldNumber: 2,
        newNumber: 2,
        oldText: 'print("diff truncated")',
        newText: 'print("not diff truncated")'
      },
      {
        kind: 'context',
        oldNumber: 3,
        newNumber: 3,
        oldText: '-- diff truncated note',
        newText: '-- diff truncated note'
      }
    ])
  })

  it('ignores malformed hunk headers without corrupting line numbers', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/file.luau',
        '+++ b/file.luau',
        '@@ -1,2 +1,2 @@',
        ' first',
        '@@ -5,2 +5,',
        '-broken removal',
        '+broken addition',
        '@@ -10,1 +10,1 @@',
        '-ten',
        '+eleven',
        ''
      ].join('\n')
    )

    expect(result.truncated).toBe(false)
    expect(result.rows).toEqual([
      {
        kind: 'hunk',
        header: '@@ -1,2 +1,2 @@',
        oldNumber: null,
        newNumber: null,
        oldText: '',
        newText: ''
      },
      {
        kind: 'context',
        oldNumber: 1,
        newNumber: 1,
        oldText: 'first',
        newText: 'first'
      },
      {
        kind: 'hunk',
        header: '@@ -10,1 +10,1 @@',
        oldNumber: null,
        newNumber: null,
        oldText: '',
        newText: ''
      },
      {
        kind: 'change',
        oldNumber: 10,
        newNumber: 10,
        oldText: 'ten',
        newText: 'eleven'
      }
    ])
    expect(result.rows.some((row) => row.oldText.includes('broken'))).toBe(false)
  })

  it('does not turn trailing empty diff lines into phantom context rows', () => {
    const result = buildSideBySideDiff(
      [
        '--- a/file.luau',
        '+++ b/file.luau',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
        '',
        '',
        ''
      ].join('\n')
    )

    expect(result.rows.map((row) => row.kind)).toEqual(['hunk', 'change'])
  })
})

describe('buildUnifiedDiff', () => {
  it('preserves vertical order and old/new line numbers across hunks', () => {
    const result = buildUnifiedDiff(
      [
        '=== file.luau ===',
        '--- a/src/init.luau',
        '+++ b/src/init.luau',
        '@@ -1,3 +1,4 @@',
        ' local a = 1',
        '-print(a)',
        '+print("a", a)',
        '+local b = 2',
        ' return a',
        '@@ -10,1 +11,1 @@',
        '-old',
        '+new',
        '\\ No newline at end of file',
        ''
      ].join('\n')
    )

    expect(result.truncated).toBe(false)
    expect(result.note).toBeNull()
    expect(result.rows).toEqual([
      { kind: 'hunk', header: '@@ -1,3 +1,4 @@', oldNumber: null, newNumber: null, text: '' },
      { kind: 'context', oldNumber: 1, newNumber: 1, text: 'local a = 1' },
      { kind: 'delete', oldNumber: 2, newNumber: null, text: 'print(a)' },
      { kind: 'add', oldNumber: null, newNumber: 2, text: 'print("a", a)' },
      { kind: 'add', oldNumber: null, newNumber: 3, text: 'local b = 2' },
      { kind: 'context', oldNumber: 3, newNumber: 4, text: 'return a' },
      { kind: 'hunk', header: '@@ -10,1 +11,1 @@', oldNumber: null, newNumber: null, text: '' },
      { kind: 'delete', oldNumber: 10, newNumber: null, text: 'old' },
      { kind: 'add', oldNumber: null, newNumber: 11, text: 'new' }
    ])
  })

  it('handles binary notes, truncation sentinels, and missing hunks', () => {
    const binary = buildUnifiedDiff('Binary asset changed.', true)
    expect(binary.rows).toEqual([])
    expect(binary.note).toContain('Binary')

    const truncated = buildUnifiedDiff(
      ['--- a/a.luau', '+++ b/a.luau', '@@ -1,1 +1,1 @@', '-a', '+b', '… diff truncated (50 omitted)', ''].join('\n')
    )
    expect(truncated.truncated).toBe(true)
    expect(truncated.note).toMatch(/truncated/i)
    expect(truncated.rows.some((row) => row.text.includes('truncated'))).toBe(false)

    const noHunk = buildUnifiedDiff('raw text only')
    expect(noHunk.rows).toEqual([])
    expect(noHunk.note).toBe('raw text only')
  })

  it('does not treat trailing empty lines as phantom context rows', () => {
    const result = buildUnifiedDiff(
      ['--- a/a.luau', '+++ b/a.luau', '@@ -1,1 +1,1 @@', '-a', '+b', '', ''].join('\n')
    )
    expect(result.rows.map((row) => row.kind)).toEqual(['hunk', 'delete', 'add'])
  })
})
