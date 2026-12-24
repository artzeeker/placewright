import { describe, expect, it } from 'vitest'
import {
  parseCommitLog,
  parseGitHubRemoteUrl,
  parsePorcelainStatus,
  parsePorcelainStatusV2,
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

  it('parses porcelain v2 branch headers, renamed/copied paths, submodules, and skips invisible entries', () => {
    const hash = 'a'.repeat(40)
    const output = [
      `# branch.oid ${hash}`,
      '# branch.head feature/demo',
      '# branch.upstream origin/feature/demo',
      '# branch.ab +2 -1',
      '? notes/new file.txt',
      '1 M. N... 100644 100644 100644 aaaa bbbb staged.luau',
      '1 .M N... 100644 100644 100644 aaaa bbbb unstaged.luau',
      '1 MM N... 100644 100644 100644 aaaa bbbb both.luau',
      '2 R. N... 100644 100644 100644 aaaa bbbb R100 new-name.luau',
      'old-name.luau',
      '2 C. N... 100644 100644 100644 aaaa bbbb C100 copy.luau',
      'source.luau',
      'u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflicted.luau',
      '1 .M S..U 160000 160000 160000 aaaa bbbb libs/sub',
      '1 .. N... 100644 100644 100644 aaaa bbbb invisible.luau',
      '1 .. S.M. 160000 160000 160000 aaaa bbbb libs/sub-dirty',
      '! ignored.txt',
      ''
    ].join('\0')

    const parsed = parsePorcelainStatusV2(output)
    expect(parsed).toMatchObject({
      branch: 'feature/demo',
      detached: false,
      headHash: hash,
      hasCommits: true,
      upstream: 'origin/feature/demo',
      ahead: 2,
      behind: 1
    })
    expect(parsed.files.map((entry) => entry.path)).toEqual([
      'both.luau',
      'conflicted.luau',
      'copy.luau',
      'libs/sub',
      'libs/sub-dirty',
      'new-name.luau',
      'notes/new file.txt',
      'staged.luau',
      'unstaged.luau'
    ])
    expect(parsed.files.find((entry) => entry.path === 'invisible.luau')).toBeUndefined()
    expect(parsed.files.find((entry) => entry.path === 'staged.luau')).toMatchObject({
      status: 'modified',
      indexStatus: 'M',
      workTreeStatus: null,
      staged: true,
      unstaged: false
    })
    expect(parsed.files.find((entry) => entry.path === 'unstaged.luau')).toMatchObject({
      status: 'modified',
      indexStatus: null,
      workTreeStatus: 'M',
      staged: false,
      unstaged: true
    })
    expect(parsed.files.find((entry) => entry.path === 'both.luau')).toMatchObject({
      status: 'modified',
      indexStatus: 'M',
      workTreeStatus: 'M',
      staged: true,
      unstaged: true
    })
    expect(parsed.files.find((entry) => entry.path === 'conflicted.luau')).toMatchObject({
      status: 'conflicted',
      conflicted: true,
      staged: false,
      unstaged: true
    })
    expect(parsed.files.find((entry) => entry.path === 'new-name.luau')).toMatchObject({
      status: 'renamed',
      originalPath: 'old-name.luau',
      indexStatus: 'R',
      staged: true,
      unstaged: false
    })
    expect(parsed.files.find((entry) => entry.path === 'copy.luau')).toMatchObject({
      status: 'copied',
      originalPath: 'source.luau',
      indexStatus: 'C',
      staged: true,
      unstaged: false
    })
    expect(parsed.files.find((entry) => entry.path === 'notes/new file.txt')).toMatchObject({
      status: 'untracked',
      staged: false,
      unstaged: true
    })
    expect(parsed.files.find((entry) => entry.path === 'libs/sub')).toMatchObject({
      status: 'modified',
      staged: false,
      unstaged: true,
      workTreeStatus: 'M'
    })
    expect(parsed.files.find((entry) => entry.path === 'libs/sub-dirty')).toMatchObject({
      status: 'modified',
      staged: false,
      unstaged: true,
      workTreeStatus: 'M'
    })
  })

  it('parses detached HEAD and initial porcelain v2 branch headers', () => {
    const detached = parsePorcelainStatusV2(
      [
        `# branch.oid ${'b'.repeat(40)}`,
        '# branch.head (detached)',
        ''
      ].join('\0')
    )
    expect(detached).toMatchObject({
      branch: null,
      detached: true,
      hasCommits: true,
      headHash: 'b'.repeat(40),
      ahead: 0,
      behind: 0,
      files: []
    })

    const initial = parsePorcelainStatusV2(
      ['# branch.oid (initial)', '# branch.head main', ''].join('\0')
    )
    expect(initial).toMatchObject({
      branch: 'main',
      detached: false,
      hasCommits: false,
      headHash: null,
      files: []
    })
  })

  it('parses grouped remotes and sanitizes embedded credentials and token query parameters', () => {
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
    // Greedy authority matching redacts everything up to the last `@`.
    expect(
      sanitizeRemoteUrl('https://user@name:secret@github.com/o/r.git')
    ).toBe('https://***@github.com/o/r.git')
    expect(
      sanitizeRemoteUrl(
        'https://user:ghp_1234567890abcdefghij@github.com/o/r.git?token=abc123&access_token=zzz&foo=1'
      )
    ).toBe(
      'https://***@github.com/o/r.git?token=***&access_token=***&foo=1'
    )
    // SCP-style remotes have no userinfo URL authority to hide.
    expect(sanitizeRemoteUrl('git@github.com:owner/repo.git')).toBe(
      'git@github.com:owner/repo.git'
    )
  })

  it('parses valid GitHub HTTPS, SSH, git, and scp-style remote URLs only', () => {
    for (const [input, slug] of [
      ['https://github.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo', 'owner/repo'],
      ['http://github.com/owner/repo.git', 'owner/repo'],
      ['https://www.github.com/owner/repo.git', 'owner/repo'],
      ['git@github.com:owner/repo.git', 'owner/repo'],
      ['ssh://git@github.com/owner/repo.git', 'owner/repo'],
      ['ssh://git@github.com:22/owner/repo.git', 'owner/repo'],
      ['ssh://git@ssh.github.com:443/owner/repo.git', 'owner/repo'],
      ['git://github.com/owner/repo.git', 'owner/repo'],
      ['https://user:token@github.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo.git/', 'owner/repo'],
      ['https://github.com/Owner-1/repo.name.git', 'Owner-1/repo.name']
    ]) {
      expect(parseGitHubRemoteUrl(input)).toMatchObject({
        slug,
        webUrl: `https://github.com/${slug}`
      })
    }
    for (const input of [
      'https://gitlab.com/owner/repo.git',
      'ssh://git@gitlab.com/owner/repo.git',
      'ssh://git@github.com.evil.example/owner/repo.git',
      'git://github.com/owner',
      'C:\\repos\\local.git',
      'https://github.com/owner',
      'https://github.com/owner/..',
      'https://github.com/owner/repo/extra',
      'https://github.com/-owner/repo.git',
      'https://github.com/owner/-repo.git',
      'https://github.com/owner/repo.git?token=secret',
      'https://github.com/owner/repo.git#readme',
      'git@gitlab.com:owner/repo.git',
      'ext::sh -c whoami',
      '',
      'https://github.com/owner/repo%2fevil'
    ]) {
      expect(parseGitHubRemoteUrl(input), input).toBeNull()
    }
  })

  it('parses commit log records, refs, and multiline or separator-containing subjects safely', () => {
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
    const third = [
      'c'.repeat(40),
      'ccccccc',
      '',
      'Test User',
      'test@example.com',
      '2026-01-03T00:00:00+00:00',
      '2026-01-03T00:00:00+00:00',
      'Subject with \x1f separator'
    ].join('\x1f')
    const parsed = parseCommitLog(`${first}\x1e\n${second}\x1e\n${third}\x1e\n`)
    expect(parsed).toHaveLength(3)
    expect(parsed[0]).toMatchObject({
      shortHash: 'aaaaaaa',
      parents: ['b'.repeat(40), 'c'.repeat(40)],
      subject: 'Merge feature branch'
    })
    expect(parsed[1].parents).toEqual([])
    expect(parsed[2].subject).toBe('Subject with \x1f separator')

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
