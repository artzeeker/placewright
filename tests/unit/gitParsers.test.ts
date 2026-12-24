import { describe, expect, it } from 'vitest'
import {
  parseCommitLog,
  parseGitHubRemoteUrl,
  parsePorcelainStatus,
  parseRefListing,
  parseRemotesVerbose,
  sanitizeRemoteUrl
} from '../../src/main/git/gitParsers'

describe('Git parsers', () => {
  it('parses porcelain v1 -z status including staged, unstaged, untracked, conflicts, and renames', () => {
    const output = [
      'M  staged.luau',
      ' M unstaged.luau',
      'MM both.luau',
      'A  added.luau',
      ' D deleted.luau',
      '?? new file.txt',
      'UU conflict.luau',
      'R  new-name.luau',
      'old-name.luau',
      ''
    ].join('\0')

    const entries = parsePorcelainStatus(output)
    expect(entries.map((entry) => entry.path)).toEqual([
      'added.luau',
      'both.luau',
      'conflict.luau',
      'deleted.luau',
      'new file.txt',
      'new-name.luau',
      'staged.luau',
      'unstaged.luau'
    ])

    const both = entries.find((entry) => entry.path === 'both.luau')
    expect(both).toMatchObject({
      status: 'modified',
      staged: true,
      unstaged: true,
      indexStatus: 'M',
      workTreeStatus: 'M',
      conflicted: false
    })
    expect(entries.find((entry) => entry.path === 'new file.txt')).toMatchObject({
      status: 'untracked',
      staged: false,
      unstaged: true
    })
    expect(entries.find((entry) => entry.path === 'conflict.luau')).toMatchObject({
      status: 'conflicted',
      conflicted: true,
      staged: false,
      unstaged: true
    })
    expect(entries.find((entry) => entry.path === 'new-name.luau')).toMatchObject({
      status: 'renamed',
      originalPath: 'old-name.luau',
      staged: true,
      unstaged: false
    })
    expect(entries.find((entry) => entry.path === 'deleted.luau')).toMatchObject({
      status: 'deleted',
      staged: false,
      unstaged: true
    })
  })

  it('parses grouped remotes and sanitizes embedded credentials', () => {
    const remotes = parseRemotesVerbose(
      [
        'origin\thttps://user:secret@github.com/owner/repo.git (fetch)',
        'origin\thttps://user:secret@github.com/owner/repo.git (push)',
        'upstream\tgit@github.com:owner/upstream.git (fetch)',
        'upstream\tgit@github.com:owner/upstream.git (push)',
        ''
      ].join('\n')
    )

    expect(remotes).toEqual([
      {
        name: 'origin',
        fetchUrl: 'https://user:secret@github.com/owner/repo.git',
        pushUrl: 'https://user:secret@github.com/owner/repo.git'
      },
      {
        name: 'upstream',
        fetchUrl: 'git@github.com:owner/upstream.git',
        pushUrl: 'git@github.com:owner/upstream.git'
      }
    ])
    expect(sanitizeRemoteUrl(remotes[0].fetchUrl)).toBe(
      'https://***@github.com/owner/repo.git'
    )
    expect(
      sanitizeRemoteUrl('https://ghp_1234567890abcdefghij@github.com/o/r.git')
    ).toBe('https://***@github.com/o/r.git')
  })

  it('parses GitHub HTTPS, SSH, and scp-style remote URLs only', () => {
    for (const [input, slug] of [
      ['https://github.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo', 'owner/repo'],
      ['git@github.com:owner/repo.git', 'owner/repo'],
      ['ssh://git@github.com/owner/repo.git', 'owner/repo'],
      ['https://user:token@github.com/owner/repo.git', 'owner/repo']
    ]) {
      expect(parseGitHubRemoteUrl(input)).toMatchObject({
        slug,
        webUrl: 'https://github.com/owner/repo'
      })
    }
    for (const input of [
      'https://gitlab.com/owner/repo.git',
      'C:\\repos\\local.git',
      'https://github.com/owner',
      'https://github.com/owner/..'
    ]) {
      expect(parseGitHubRemoteUrl(input)).toBeNull()
    }
  })

  it('parses commit log records, refs, and multiline subjects safely', () => {
    const first = [
      'a'.repeat(40),
      'aaaaaaa',
      `${'b'.repeat(40)} ${'c'.repeat(40)}`,
      'Test User',
      'test@example.com',
      '2026-01-02T03:04:05+00:00',
      '2026-01-02T03:05:05+00:00',
      'Merge feature branch'
    ].join('\x1f')
    const second = [
      'b'.repeat(40),
      'bbbbbbb',
      '',
      'Test User',
      'test@example.com',
      '2026-01-01T00:00:00+00:00',
      '2026-01-01T00:00:00+00:00',
      'Initial commit'
    ].join('\x1f')
    const parsed = parseCommitLog(`${first}\x1e\n${second}\x1e`)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      shortHash: 'aaaaaaa',
      parents: ['b'.repeat(40), 'c'.repeat(40)],
      subject: 'Merge feature branch'
    })
    expect(parsed[1].parents).toEqual([])

    const refs = parseRefListing(
      [
        `refs/heads/main\t${'a'.repeat(40)}\t\t*`,
        `refs/remotes/origin/main\t${'a'.repeat(40)}\t\t `,
        `refs/remotes/origin/HEAD\t${'a'.repeat(40)}\t\t `,
        `refs/tags/v1\t${'d'.repeat(40)}\t${'a'.repeat(40)}\t `,
        ''
      ].join('\n')
    )
    expect(refs).toEqual([
      { hash: 'a'.repeat(40), ref: { name: 'main', kind: 'branch', current: true } },
      { hash: 'a'.repeat(40), ref: { name: 'origin/main', kind: 'remote', current: false } },
      { hash: 'a'.repeat(40), ref: { name: 'v1', kind: 'tag', current: false } }
    ])
  })
})
