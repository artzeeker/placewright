import path from 'node:path'
import type {
  GitCommitRef,
  GitFileEntry,
  GitFileKind
} from '@shared/contracts'

export interface RawRemote {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface GitHubRemoteIdentity {
  owner: string
  name: string
  slug: string
  webUrl: string
}

export interface RawCommitRecord {
  hash: string
  shortHash: string
  parents: string[]
  authorName: string
  authorEmail: string
  authoredAt: string
  committedAt: string
  subject: string
}

const CONFLICT_CODES = new Set([
  'DD',
  'AU',
  'UD',
  'UA',
  'DU',
  'AA',
  'UU'
])

function entryFromChars(
  filePath: string,
  indexChar: string,
  workTreeChar: string,
  originalPath: string | null
): GitFileEntry | null {
  const code = `${indexChar}${workTreeChar}`
  if (indexChar === '!' && workTreeChar === '!') {
    return null
  }
  if (CONFLICT_CODES.has(code) || indexChar === 'U' || workTreeChar === 'U') {
    return {
      path: filePath,
      originalPath,
      status: 'conflicted',
      indexStatus: indexChar === ' ' ? null : indexChar,
      workTreeStatus: workTreeChar === ' ' ? null : workTreeChar,
      staged: false,
      unstaged: true,
      conflicted: true
    }
  }
  if (indexChar === '?' && workTreeChar === '?') {
    return {
      path: filePath,
      originalPath: null,
      status: 'untracked',
      indexStatus: null,
      workTreeStatus: '?',
      staged: false,
      unstaged: true,
      conflicted: false
    }
  }

  const staged = indexChar !== ' ' && indexChar !== '?'
  const unstaged = workTreeChar !== ' ' && workTreeChar !== '?'
  const kind =
    (staged ? kindFromChar(indexChar) : null) ??
    (unstaged ? kindFromChar(workTreeChar) : null) ??
    'modified'

  return {
    path: filePath,
    originalPath,
    status: kind,
    indexStatus: staged ? indexChar : null,
    workTreeStatus: unstaged ? workTreeChar : null,
    staged,
    unstaged,
    conflicted: false
  }
}

function pathAfterFields(record: string, fieldCount: number): string | null {
  let position = 0
  for (let index = 0; index < fieldCount; index += 1) {
    const nextSpace = record.indexOf(' ', position)
    if (nextSpace < 0) {
      return null
    }
    position = nextSpace + 1
  }
  return record.slice(position)
}

export interface ParsedPorcelainV2 {
  branch: string | null
  detached: boolean
  headHash: string | null
  hasCommits: boolean
  upstream: string | null
  ahead: number
  behind: number
  files: GitFileEntry[]
}

/**
 * Parses `git status --porcelain=v2 --branch -z --untracked-files=all` in a
 * single Git invocation, avoiding separate branch/ahead/status processes.
 */
export function parsePorcelainStatusV2(output: string): ParsedPorcelainV2 {
  const tokens = output.split('\0')
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop()
  }

  let branch: string | null = null
  let detached = false
  let headHash: string | null = null
  let hasCommits = false
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const files: GitFileEntry[] = []

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token) continue

    if (token.startsWith('# ')) {
      if (token.startsWith('# branch.oid ')) {
        const value = token.slice('# branch.oid '.length).trim()
        if (value && value !== '(initial)') {
          headHash = value
          hasCommits = true
        }
      } else if (token.startsWith('# branch.head ')) {
        const value = token.slice('# branch.head '.length).trim()
        if (value === '(detached)') {
          detached = true
          branch = null
        } else if (value && value !== '(unknown)') {
          branch = value
        }
      } else if (token.startsWith('# branch.upstream ')) {
        upstream = token.slice('# branch.upstream '.length).trim() || null
      } else if (token.startsWith('# branch.ab ')) {
        const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(token)
        if (match) {
          ahead = Number(match[1])
          behind = Number(match[2])
        }
      }
      continue
    }

    if (token.startsWith('? ')) {
      files.push({
        path: token.slice(2),
        originalPath: null,
        status: 'untracked',
        indexStatus: null,
        workTreeStatus: '?',
        staged: false,
        unstaged: true,
        conflicted: false
      })
      continue
    }
    if (token.startsWith('! ')) {
      continue
    }

    const recordType = token[0]
    if (recordType === '1') {
      const xy = token.slice(2, 4).replace(/\./g, ' ')
      const filePath = pathAfterFields(token, 8)
      if (!filePath) continue
      const entry = entryFromChars(filePath, xy[0], xy[1], null)
      if (entry) files.push(entry)
    } else if (recordType === '2') {
      const xy = token.slice(2, 4).replace(/\./g, ' ')
      const filePath = pathAfterFields(token, 9)
      if (!filePath) continue
      const originalPath = tokens[index + 1] ?? null
      index += 1
      const entry = entryFromChars(filePath, xy[0], xy[1], originalPath)
      if (entry) files.push(entry)
    } else if (recordType === 'u') {
      const xy = token.slice(2, 4).replace(/\./g, ' ')
      const filePath = pathAfterFields(token, 10)
      if (!filePath) continue
      const entry = entryFromChars(filePath, xy[0], xy[1], null)
      if (entry) files.push(entry)
    }
  }

  files.sort((left, right) => left.path.localeCompare(right.path))
  return { branch, detached, headHash, hasCommits, upstream, ahead, behind, files }
}

function kindFromChar(char: string): GitFileKind | null {
  switch (char) {
    case 'M':
      return 'modified'
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    case '?':
      return 'untracked'
    default:
      return null
  }
}

/** Parses `git status --porcelain=v1 -z --untracked-files=all`. */
export function parsePorcelainStatus(output: string): GitFileEntry[] {
  if (!output) {
    return []
  }
  const tokens = output.split('\0')
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop()
  }

  const entries: GitFileEntry[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.length < 3) {
      continue
    }
    const indexChar = token[0]
    const workTreeChar = token[1]
    const filePath = token.slice(3)
    const code = `${indexChar}${workTreeChar}`

    let originalPath: string | null = null
    if (
      indexChar === 'R' ||
      indexChar === 'C' ||
      workTreeChar === 'R' ||
      workTreeChar === 'C'
    ) {
      const next = tokens[index + 1]
      if (next !== undefined) {
        originalPath = next
        index += 1
      }
    }

    if (CONFLICT_CODES.has(code) || indexChar === 'U' || workTreeChar === 'U') {
      entries.push({
        path: filePath,
        originalPath,
        status: 'conflicted',
        indexStatus: indexChar === ' ' ? null : indexChar,
        workTreeStatus: workTreeChar === ' ' ? null : workTreeChar,
        staged: false,
        unstaged: true,
        conflicted: true
      })
      continue
    }

    if (indexChar === '?' && workTreeChar === '?') {
      entries.push({
        path: filePath,
        originalPath: null,
        status: 'untracked',
        indexStatus: null,
        workTreeStatus: '?',
        staged: false,
        unstaged: true,
        conflicted: false
      })
      continue
    }
    if (indexChar === '!' && workTreeChar === '!') {
      continue
    }

    const staged = indexChar !== ' ' && indexChar !== '?'
    const unstaged = workTreeChar !== ' ' && workTreeChar !== '?'
    const kind =
      (staged ? kindFromChar(indexChar) : null) ??
      (unstaged ? kindFromChar(workTreeChar) : null) ??
      'modified'

    entries.push({
      path: filePath,
      originalPath,
      status: kind,
      indexStatus: staged ? indexChar : null,
      workTreeStatus: unstaged ? workTreeChar : null,
      staged,
      unstaged,
      conflicted: false
    })
  }

  return entries.sort((left, right) => left.path.localeCompare(right.path))
}

/** Parses `git remote -v` output into grouped remotes. */
export function parseRemotesVerbose(output: string): RawRemote[] {
  const grouped = new Map<string, RawRemote>()
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line) continue
    const match = /^([^\t]+)\t(.+) \((fetch|push)\)$/.exec(line)
    if (!match) continue
    const [, name, url, direction] = match
    const existing =
      grouped.get(name) ??
      ({
        name,
        fetchUrl: '',
        pushUrl: ''
      } satisfies RawRemote)
    if (direction === 'fetch') {
      existing.fetchUrl = url
    } else {
      existing.pushUrl = url
    }
    grouped.set(name, existing)
  }
  return [...grouped.values()]
    .map((remote) => ({
      name: remote.name,
      fetchUrl: remote.fetchUrl || remote.pushUrl,
      pushUrl: remote.pushUrl || remote.fetchUrl
    }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

export function sanitizeRemoteUrl(url: string): string {
  return url
    .replace(
      /^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/i,
      '$1***@'
    )
    .replace(
      /\b(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
      '***'
    )
}

export function parseGitHubRemoteUrl(rawUrl: string): GitHubRemoteIdentity | null {
  const url = rawUrl.trim()
  const patterns = [
    /^https?:\/\/(?:[^@/\s]+@)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
    /^(?:ssh:\/\/)?(?:[^@/\s]+@)?github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(url)
    if (!match) continue
    const owner = match[1]
    const name = match[2].replace(/\.git$/i, '')
    if (
      !owner ||
      !name ||
      owner === '.' ||
      owner === '..' ||
      name === '.' ||
      name === '..'
    ) {
      return null
    }
    return {
      owner,
      name,
      slug: `${owner}/${name}`,
      webUrl: `https://github.com/${owner}/${name}`
    }
  }
  return null
}

/** Parses `git log` records emitted with `%x1f` fields and `%x1e` terminator. */
export function parseCommitLog(output: string): RawCommitRecord[] {
  if (!output) {
    return []
  }
  const records: RawCommitRecord[] = []
  for (const rawRecord of output.split('\x1e')) {
    const record = rawRecord.replace(/^\r?\n/, '')
    if (!record.trim()) continue
    const fields = record.split('\x1f')
    if (fields.length < 8) continue
    const parents = fields[2].trim() ? fields[2].trim().split(/\s+/) : []
    records.push({
      hash: fields[0],
      shortHash: fields[1],
      parents,
      authorName: fields[3],
      authorEmail: fields[4],
      authoredAt: fields[5],
      committedAt: fields[6],
      subject: fields[7]
    })
  }
  return records
}

export function parseRefListing(output: string): Array<{ hash: string; ref: GitCommitRef }> {
  const result: Array<{ hash: string; ref: GitCommitRef }> = []
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue
    const [refname, objectName, peeledName, headMarker] = line.split('\t')
    if (!refname || !objectName) continue
    const hash = peeledName && peeledName !== '' ? peeledName : objectName
    if (refname.startsWith('refs/heads/')) {
      result.push({
        hash,
        ref: {
          name: refname.slice('refs/heads/'.length),
          kind: 'branch',
          current: headMarker === '*'
        }
      })
    } else if (refname.startsWith('refs/remotes/')) {
      const shortName = refname.slice('refs/remotes/'.length)
      if (shortName.endsWith('/HEAD')) continue
      result.push({
        hash,
        ref: { name: shortName, kind: 'remote', current: false }
      })
    } else if (refname.startsWith('refs/tags/')) {
      result.push({
        hash,
        ref: {
          name: refname.slice('refs/tags/'.length),
          kind: 'tag',
          current: false
        }
      })
    }
  }
  return result
}

export function normalizeProjectPathForComparison(
  candidate: string,
  platform: NodeJS.Platform = process.platform
): string {
  const resolved = path.resolve(candidate)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}
