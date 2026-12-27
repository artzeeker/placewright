import { randomUUID } from 'node:crypto'
import { chmod, lstat, open, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  type GitBranchInfo,
  type GitBranchesResult,
  type GitBinaryStatus,
  type GitCommitDetail,
  type GitCommitOptions,
  type GitCommitRef,
  type GitCommitSummary,
  type GitHubCliStatus,
  type GitHubPublishInput,
  type GitHubPublishResult,
  type GitHubPullRequestInput,
  type GitHubPullRequestResult,
  type GitHubRepoInfo,
  type GitHubStatusResult,
  type GitHistory,
  type GitOperationResult,
  type GitOperationState,
  type GitRemoteInfo,
  type GitRemotesResult,
  type GitStashEntry,
  type GitStatus,
  type GitStatusResult,
  type Project
} from '@shared/contracts'
import type { ProjectService } from '../projects/projectService'
import { redactText } from '../logging/logger'
import {
  execFileCapture,
  resolveGhExecutable,
  resolveGitExecutable,
  terminateActiveExecProcesses,
  type ExecOptions,
  type ExecResult
} from './gitRunner'
import type { GitHubAuthService } from './githubAuthService'
import {
  normalizeProjectPathForComparison,
  parseCommitLog,
  parseGitHubRemoteUrl,
  parsePorcelainStatusV2,
  parseRefListing,
  parseRemotesVerbose,
  sanitizeRemoteUrl,
  type GitHubRemoteIdentity,
  type RawRemote
} from './gitParsers'

export interface GitServiceOptions {
  projectService: ProjectService
  githubAuth?: GitHubAuthService
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  gitPath?: string | null
  ghPath?: string | null
}

export interface CreatePullRequestInput extends GitHubPullRequestInput {
  title?: string
  body?: string
  draft?: boolean
}

export interface GitWorkingTreeDiff {
  path: string
  staged: boolean
  diff: string
  truncated: boolean
  binary: boolean
}

const LOG_FORMAT =
  '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1e'
const COMMIT_DETAIL_FORMAT = `${LOG_FORMAT}%B`
const REF_LIST_FORMAT = '%(refname)%09%(objectname)%09%(*objectname)%09%(HEAD)'
const GIT_NOT_FOUND_MESSAGE =
  'Git was not found. Install Git for Windows and ensure git.exe is on PATH or in the default install folder.'
const GH_NOT_FOUND_MESSAGE =
  'GitHub CLI (gh) was not found. Install GitHub CLI and run "gh auth login" in a terminal to enable GitHub actions.'
const COMMIT_HASH_PATTERN = /^[0-9a-fA-F]{4,64}$/
const MAX_PATHSPEC_ENTRIES = 20_000
const MAX_PATH_LENGTH = 4096
const DIFF_MAX_OUTPUT_CHARS = 400_000
const MAX_UNTRACKED_PREVIEW_BYTES = 256 * 1024
const BINARY_SNIFF_BYTES = 8000
const GH_AUTH_CACHE_TTL_MS = 15_000
const OPERATION_LABEL: Record<Exclude<GitOperationState, null>, string> = {
  merge: 'merge',
  rebase: 'rebase',
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
  bisect: 'bisect'
}
const CONTINUE_COMMANDS: Record<Exclude<GitOperationState, null>, string[]> = {
  merge: ['merge', '--continue'],
  rebase: ['rebase', '--continue'],
  'cherry-pick': ['cherry-pick', '--continue'],
  revert: ['revert', '--continue'],
  bisect: []
}
const ABORT_COMMANDS: Record<Exclude<GitOperationState, null>, string[]> = {
  merge: ['merge', '--abort'],
  rebase: ['rebase', '--abort'],
  'cherry-pick': ['cherry-pick', '--abort'],
  revert: ['revert', '--abort'],
  bisect: []
}
const CONTINUE_EDITOR_ENV: NodeJS.ProcessEnv = {
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no'
}
const STASH_REF_PATTERN = /^stash@\{\d+\}$/
const WINDOWS_RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const INVALID_FOLDER_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/

function parseStashList(output: string): GitStashEntry[] {
  const entries: GitStashEntry[] = []
  for (const rawLine of output.replace(/\r\n/g, '\n').split('\n')) {
    if (!rawLine.trim()) {
      continue
    }
    const parts = rawLine.split('\x1f')
    const ref = parts[0]?.trim() ?? ''
    if (!ref) {
      continue
    }
    const indexMatch = /^stash@\{(\d+)\}$/.exec(ref)
    entries.push({
      ref,
      index: indexMatch ? Number(indexMatch[1]) : entries.length,
      message: (parts[1] ?? '').trim(),
      date: (parts[2] ?? '').trim()
    })
  }
  return entries
}

function deriveCloneFolderName(url: string): string {
  let candidate = ''
  const isSchemeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(url)
  const isScpAddress =
    !isSchemeUrl && /^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s]+$/.test(url)
  if (isScpAddress) {
    const afterColon = url.slice(url.indexOf(':') + 1)
    candidate = afterColon.split(/[\\/]/).filter(Boolean).pop() ?? ''
  } else {
    try {
      const parsed = new URL(url)
      candidate = parsed.pathname.split(/[\\/]/).filter(Boolean).pop() ?? ''
      if (candidate) {
        try {
          candidate = decodeURIComponent(candidate)
        } catch {
          // Keep the raw path segment when it is not valid percent-encoding.
        }
      }
    } catch {
      candidate = url.split(/[\\/]/).filter(Boolean).pop() ?? ''
    }
  }
  return candidate.replace(/\.git$/i, '').replace(/[. ]+$/g, '')
}

function validateCloneFolderName(raw: string): string {
  const name = raw.trim()
  if (!name) {
    throw new Error('Folder name is required.')
  }
  if (name.length > 128) {
    throw new Error('Folder name is too long (max 128 characters).')
  }
  if (name === '.' || name === '..' || name.includes('..')) {
    throw new Error('Folder name is invalid: path traversal is not allowed.')
  }
  if (name.includes('/') || name.includes('\\')) {
    throw new Error('Folder name must not contain path separators.')
  }
  if (INVALID_FOLDER_NAME_CHARS.test(name)) {
    throw new Error('Folder name contains characters that are not allowed.')
  }
  if (/[. ]$/.test(name)) {
    throw new Error('Folder name cannot end with a period or space.')
  }
  if (WINDOWS_RESERVED_NAME_PATTERN.test(name)) {
    throw new Error(`Folder name is reserved on Windows: ${name}`)
  }
  return name
}

function emptyStatus(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    isRepo: false,
    nestedRepo: false,
    repoRoot: null,
    message: null,
    branch: null,
    detached: false,
    headHash: null,
    hasCommits: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    operation: null,
    files: [],
    clean: true,
    stagedCount: 0,
    unstagedCount: 0,
    conflictedCount: 0,
    ...overrides
  }
}

function redactGitText(text: string): string {
  return redactText(text)
    .replace(/\/\/[^/\s]+@/g, '//***@')
    .replace(/([?&](?:access_token|token)=)[^&#\s]*/gi, '$1***')
    .replace(
      /\b(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
      '***'
    )
}

function summarizeOutput(result: ExecResult): string {
  const text = redactGitText(`${result.stdout}\n${result.stderr}`)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length > 2000 ? text.slice(-2000) : text
}

function formatGitFailure(action: string, result: ExecResult): string {
  if (result.timedOut) {
    return `Git ${action} timed out. Check your network connection and try again.`
  }
  const raw = redactGitText(`${result.stderr}\n${result.stdout}`).trim().slice(-1800)
  const message =
    raw || `Git ${action} failed${result.code !== null ? ` (exit ${result.code})` : ''}.`
  let guidance = ''

  if (
    /Unable to create '.*index\.lock'|Another git process seems to be running|index\.lock'?:?\s*File exists/i.test(
      raw
    )
  ) {
    guidance =
      '\n\nAnother Git process is using this repository or a stale .git/index.lock file exists. Wait for other Git operations to finish, close external Git tools, and try again. If no Git process is running, remove .git/index.lock manually.'
  } else if (
    /Author identity unknown|Committer identity unknown|Please tell me who you are|unable to auto-detect email address/i.test(
      raw
    )
  ) {
    guidance =
      '\n\nGit has no author identity configured. Set user.name and user.email in Git settings or run "git config --global user.name" and "git config --global user.email" in a terminal, then try again.'
  } else if (
    /Authentication failed|could not read Username|terminal prompts disabled|Permission denied \(publickey|publickey|repository not found|access denied|requested URL returned error: 40[13]/i.test(
      raw
    )
  ) {
    guidance =
      '\n\nGit could not authenticate to the remote. For GitHub, sign in with "gh auth login" and run "gh auth setup-git", or use Git Credential Manager; then try again.'
  } else if (
    /not possible to fast-forward|diverging branches|cannot pull with rebase|have diverged/i.test(
      raw
    )
  ) {
    guidance =
      '\n\nThe local branch and its upstream have diverged. Placewright pulls with fast-forward only; reconcile the commits manually before pulling again.'
  } else if (
    /CONFLICT|Automatic merge failed|fix conflicts|unmerged paths/i.test(raw)
  ) {
    guidance =
      '\n\nThere are unresolved conflicts. Edit the conflicted files in Code, stage them, and commit.'
  } else if (/not fully merged/i.test(raw)) {
    guidance =
      '\n\nThe branch has commits that are not merged. Merge it before deleting; Placewright does not force-delete branches.'
  }

  return `${message}${guidance}`
}

function formatGhFailure(action: string, result: ExecResult): string {
  if (result.timedOut) {
    return `GitHub CLI ${action} timed out. Check your network connection and try again.`
  }
  const raw = redactGitText(`${result.stderr}\n${result.stdout}`).trim().slice(-1800)
  let message =
    raw || `GitHub CLI ${action} failed${result.code !== null ? ` (exit ${result.code})` : ''}.`
  if (
    /not logged into any GitHub hosts|authentication|gh auth login|HTTP 401|Bad credentials|requires authentication/i.test(
      raw
    )
  ) {
    message +=
      '\n\nGitHub CLI is not signed in or lacks access. Run "gh auth login" in a terminal, then try again.'
  } else if (/could not resolve host|dial tcp|network|timeout|timed out/i.test(raw)) {
    message += '\n\nCheck your network connection and try again.'
  }
  return message
}

function validatePathList(paths: unknown): string[] {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error('Select at least one changed file.')
  }
  if (paths.length > MAX_PATHSPEC_ENTRIES) {
    throw new Error(
      `Too many files selected at once (max ${MAX_PATHSPEC_ENTRIES}). Select fewer files and try again.`
    )
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const candidate of paths) {
    if (
      typeof candidate !== 'string' ||
      candidate.length === 0 ||
      candidate.length > MAX_PATH_LENGTH ||
      candidate.includes('\0')
    ) {
      throw new Error('File path is invalid.')
    }
    if (!seen.has(candidate)) {
      seen.add(candidate)
      result.push(candidate)
    }
  }
  return result
}

function validateIdentityName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Git author name must be a string.')
  }
  const name = raw.trim()
  if (!name) {
    throw new Error('Git author name is required.')
  }
  if (name.length > 100) {
    throw new Error('Git author name is too long (max 100 characters).')
  }
  if (/[\0\r\n<>]/.test(name)) {
    throw new Error('Git author name contains invalid characters.')
  }
  return name
}

function validateIdentityEmail(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Git author email must be a string.')
  }
  const email = raw.trim()
  if (!email) {
    throw new Error('Git author email is required.')
  }
  if (
    email.length > 254 ||
    /[\0\r\n]/.test(email) ||
    !/^[^\s@<>]+@[^\s@<>]+$/.test(email)
  ) {
    throw new Error('Git author email is invalid.')
  }
  return email
}

function trimTrailingUrlPunctuation(url: string): string {
  return url.replace(/[.,;:!?)\]}>'"]+$/g, '')
}

function extractPullRequestUrl(
  text: string
): { url: string; number: number } | null {
  const match =
    /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/(\d+)/i.exec(
      text
    )
  if (!match) {
    return null
  }
  return { url: trimTrailingUrlPunctuation(match[0]), number: Number(match[1]) }
}

function extractRepositoryUrl(text: string): GitHubRemoteIdentity | null {
  const match =
    /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.exec(text)
  if (!match) {
    return null
  }
  return parseGitHubRemoteUrl(trimTrailingUrlPunctuation(match[0]))
}

function parseGhAuthText(
  text: string
): { host: string; account: string } | null {
  const entries: Array<{ host: string; account: string; active: boolean }> = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const loginMatch = /Logged in to (\S+) (?:account|as) (\S+)/i.exec(line)
    if (loginMatch) {
      entries.push({
        host: loginMatch[1],
        account: loginMatch[2],
        active: false
      })
      continue
    }
    const activeMatch = /Active account:\s*(true|false)/i.exec(line)
    if (activeMatch && entries.length > 0) {
      entries[entries.length - 1].active =
        activeMatch[1].toLowerCase() === 'true'
    }
  }
  if (entries.length === 0) {
    return null
  }
  const chosen = entries.find((entry) => entry.active) ?? entries[0]
  return { host: chosen.host, account: chosen.account }
}

function isBinaryDiff(diff: string): boolean {
  return /^(?:Binary files .+ differ|GIT binary patch)$/m.test(diff)
}

function refSort(left: GitCommitRef, right: GitCommitRef): number {
  const rank = (ref: GitCommitRef): number =>
    ref.kind === 'branch' ? (ref.current ? 0 : 1) : ref.kind === 'tag' ? 2 : 3
  const difference = rank(left) - rank(right)
  return difference !== 0 ? difference : left.name.localeCompare(right.name)
}

export class GitService {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private gitPath: string | null
  private ghPath: string | null
  private gitBinaryStatus: Promise<GitBinaryStatus> | null = null
  private ghVersionCache: { ghPath: string; version: string | null } | null = null
  private ghAuthCache: {
    ghPath: string
    status: GitHubCliStatus
    expiresAt: number
  } | null = null
  private readonly mutationQueues = new Map<string, Promise<void>>()

  constructor(private readonly options: GitServiceOptions) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.gitPath = resolveGitExecutable(
      this.env,
      this.platform,
      options.gitPath
    )
    this.ghPath = resolveGhExecutable(this.env, this.platform, options.ghPath)
  }

  async shutdown(): Promise<void> {
    await terminateActiveExecProcesses()
  }

  invalidateGhStatusCache(): void {
    this.ghAuthCache = null
  }

  async getStatus(projectId: string): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    const git = await this.getGitBinaryStatus()
    if (!git.available) {
      return {
        git,
        status: emptyStatus({ message: git.message ?? GIT_NOT_FOUND_MESSAGE })
      }
    }

    const root = await this.inspectRoot(project)
    if (!root.ok) {
      return {
        git,
        status: emptyStatus({
          nestedRepo: root.nested,
          repoRoot: root.root,
          message: root.message
        })
      }
    }

    return { git, status: await this.readStatus(project) }
  }

  async init(projectId: string): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      const git = await this.getGitBinaryStatus()
      if (!git.available) {
        throw new Error(git.message ?? GIT_NOT_FOUND_MESSAGE)
      }
      const root = await this.inspectRoot(project)
      if (root.ok) {
        return { git, status: await this.readStatus(project) }
      }
      if (root.nested) {
        throw new Error(root.message ?? 'This folder is inside another Git repository.')
      }
      const result = await this.runGit(project.path, ['init'])
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('init', result))
      }
      return { git, status: await this.readStatus(project) }
    })
  }

  async stagePaths(projectId: string, rawPaths: unknown): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const paths = validatePathList(rawPaths)
      const before = await this.readStatus(project)
      const entries = new Map(before.files.map((entry) => [entry.path, entry]))
      const expanded = new Set<string>()
      for (const target of paths) {
        const entry = entries.get(target)
        if (!entry) {
          throw new Error(
            `File is no longer in the working tree status: ${target}. Refresh and try again.`
          )
        }
        expanded.add(entry.path)
      }

      const result = await this.runGit(
        project.path,
        ['add', '--pathspec-from-file=-', '--pathspec-file-nul'],
        {
          input: [...expanded].join('\0'),
          envExtra: { GIT_LITERAL_PATHSPECS: '1' }
        }
      )
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('stage', result))
      }
      return this.statusResult(project)
    })
  }

  async unstagePaths(projectId: string, rawPaths: unknown): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const paths = validatePathList(rawPaths)
      const before = await this.readStatus(project)
      const entries = new Map(before.files.map((entry) => [entry.path, entry]))
      const expanded = new Set<string>()
      for (const target of paths) {
        const entry = entries.get(target)
        if (!entry) {
          throw new Error(
            `File is no longer in the working tree status: ${target}. Refresh and try again.`
          )
        }
        expanded.add(entry.path)
        if (entry.originalPath && entry.indexStatus === 'R') {
          expanded.add(entry.originalPath)
        }
      }

      const args = before.hasCommits
        ? ['restore', '--staged', '--pathspec-from-file=-', '--pathspec-file-nul']
        : [
            'rm',
            '--cached',
            '-r',
            '--ignore-unmatch',
            '--pathspec-from-file=-',
            '--pathspec-file-nul'
          ]
      const result = await this.runGit(project.path, args, {
        input: [...expanded].join('\0'),
        envExtra: { GIT_LITERAL_PATHSPECS: '1' }
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('unstage', result))
      }
      return this.statusResult(project)
    })
  }

  async commit(
    projectId: string,
    rawMessage: unknown,
    options: GitCommitOptions = {}
  ): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      if (typeof rawMessage !== 'string') {
        throw new Error('Commit message must be a string.')
      }
      const message = rawMessage.replace(/\r\n/g, '\n').trim()
      if (!message) {
        throw new Error('Commit message is required.')
      }
      if (message.length > 10_000) {
        throw new Error('Commit message is too long (max 10,000 characters).')
      }
      if (message.includes('\0')) {
        throw new Error('Commit message contains invalid characters.')
      }

      const amend = options?.amend === true
      const before = await this.readStatus(project)
      if (before.conflictedCount > 0) {
        throw new Error('Resolve all conflicts and stage the resolved files before committing.')
      }
      const canCommitMerge =
        before.operation === 'merge' && before.conflictedCount === 0
      if (amend && !before.hasCommits) {
        throw new Error('There are no commits to amend yet. Create a commit first.')
      }
      if (!amend && before.stagedCount === 0 && !canCommitMerge) {
        throw new Error('No staged changes to commit. Stage files first.')
      }

      const result = await this.runGit(
        project.path,
        amend ? ['commit', '--amend', '-F', '-'] : ['commit', '-F', '-'],
        { input: `${message}\n`, timeoutMs: 60_000 }
      )
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('commit', result))
      }
      return this.statusResult(project)
    })
  }

  async getHistory(projectId: string, rawLimit: unknown = 80): Promise<GitHistory> {
    const project = await this.requireRepo(projectId)
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(500, Math.max(1, Math.trunc(rawLimit)))
        : 80

    const head = await this.runGit(project.path, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    if (head.code !== 0 || !head.stdout.trim()) {
      return { commits: [], hasMore: false, limit }
    }

    const logResult = await this.runGit(
      project.path,
      [
        'log',
        '--topo-order',
        `--max-count=${limit + 1}`,
        `--format=${LOG_FORMAT}`,
        '--branches',
        '--remotes',
        '--tags',
        'HEAD'
      ],
      { maxOutputChars: 4_000_000, timeoutMs: 30_000 }
    )
    if (logResult.timedOut || logResult.code !== 0) {
      throw new Error(formatGitFailure('log', logResult))
    }
    if (logResult.stdoutTruncated) {
      throw new Error(
        'Git history output was too large to read completely. Try loading fewer commits.'
      )
    }

    const records = parseCommitLog(logResult.stdout)
    const refsResult = await this.runGit(project.path, [
      'for-each-ref',
      `--format=${REF_LIST_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ])
    const refsByHash = new Map<string, GitCommitRef[]>()
    if (refsResult.code === 0) {
      if (refsResult.stdoutTruncated) {
        throw new Error(
          'Git ref listing output was too large to read completely.'
        )
      }
      for (const entry of parseRefListing(refsResult.stdout)) {
        const current = refsByHash.get(entry.hash) ?? []
        current.push(entry.ref)
        refsByHash.set(entry.hash, current)
      }
    }

    const hasMore = records.length > limit
    const commits: GitCommitSummary[] = records.slice(0, limit).map((record) => ({
      ...record,
      refs: [...(refsByHash.get(record.hash) ?? [])].sort(refSort)
    }))
    return { commits, hasMore, limit }
  }

  async getCommitDetail(projectId: string, rawHash: unknown): Promise<GitCommitDetail> {
    const project = await this.requireRepo(projectId)
    if (typeof rawHash !== 'string' || !COMMIT_HASH_PATTERN.test(rawHash)) {
      throw new Error('Invalid commit hash.')
    }
    const verified = await this.runGit(project.path, [
      'rev-parse',
      '--verify',
      `${rawHash}^{commit}`
    ])
    if (verified.code !== 0 || !verified.stdout.trim()) {
      throw new Error('Commit not found.')
    }
    const fullHash = verified.stdout.trim()

    const logResult = await this.runGit(project.path, [
      'show',
      '-s',
      `--format=${COMMIT_DETAIL_FORMAT}`,
      fullHash
    ])
    if (logResult.code !== 0) {
      throw new Error(formatGitFailure('show commit', logResult))
    }
    const showOutput = logResult.stdout.replace(/\r\n/g, '\n')
    const separatorIndex = showOutput.indexOf('\x1e')
    const metaOutput =
      separatorIndex >= 0 ? showOutput.slice(0, separatorIndex + 1) : showOutput
    const record = parseCommitLog(metaOutput)[0]
    if (!record) {
      throw new Error('Commit not found.')
    }
    const body =
      separatorIndex >= 0 ? showOutput.slice(separatorIndex + 1).trim() : ''

    const refsResult = await this.runGit(project.path, [
      'for-each-ref',
      '--points-at',
      fullHash,
      `--format=${REF_LIST_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ])
    const refs =
      refsResult.code === 0
        ? parseRefListing(refsResult.stdout).map((entry) => entry.ref).sort(refSort)
        : []

    const patchArgs = [
      'show',
      '--format=',
      '--no-ext-diff',
      '--no-color',
      '--stat',
      '--patch',
      '--find-renames'
    ]
    if (record.parents.length > 1) {
      patchArgs.push('-m', '--first-parent')
    }
    patchArgs.push(fullHash)
    const patchResult = await this.runGit(
      project.path,
      patchArgs,
      { maxOutputChars: 200_000, timeoutMs: 30_000 }
    )
    if (patchResult.timedOut || patchResult.code !== 0) {
      throw new Error(formatGitFailure('show commit', patchResult))
    }

    return {
      commit: { ...record, refs },
      body,
      patch: patchResult.stdout.replace(/\r\n/g, '\n'),
      truncated: patchResult.stdoutTruncated || patchResult.outputTruncated
    }
  }

  async getBranches(projectId: string): Promise<GitBranchesResult> {
    const project = await this.requireRepo(projectId)
    const result = await this.runGit(project.path, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname)%09%(committerdate:iso-strict)%09%(subject)',
      'refs/heads'
    ])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('list branches', result))
    }
    if (result.stdoutTruncated) {
      throw new Error(
        'Git branch listing output was too large to read completely.'
      )
    }

    const symbolic = await this.runGit(project.path, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const currentName = symbolic.code === 0 ? symbolic.stdout.trim() : null

    const branches: GitBranchInfo[] = []
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line) continue
      const parts = line.split('\t')
      if (parts.length < 7) continue
      const [headMarker, name, upstream, track, hash, date, ...subjectParts] = parts
      const aheadMatch = /ahead\s+(\d+)/.exec(track)
      const behindMatch = /behind\s+(\d+)/.exec(track)
      branches.push({
        name,
        current: headMarker === '*' || (currentName !== null && name === currentName),
        upstream: upstream || null,
        ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
        behind: behindMatch ? Number(behindMatch[1]) : 0,
        lastCommitHash: hash || null,
        lastCommitSubject: subjectParts.join('\t') || null,
        lastCommitDate: date || null
      })
    }

    if (currentName && !branches.some((branch) => branch.name === currentName)) {
      branches.unshift({
        name: currentName,
        current: true,
        upstream: null,
        ahead: 0,
        behind: 0,
        lastCommitHash: null,
        lastCommitSubject: null,
        lastCommitDate: null
      })
    }
    return { branches }
  }

  async createBranch(
    projectId: string,
    rawName: unknown,
    switchTo: unknown
  ): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = await this.validateBranchName(project.path, rawName)
      const args =
        switchTo === true
          ? ['switch', '-c', name]
          : ['branch', '--', name]
      const result = await this.runGit(project.path, args)
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('create branch', result))
      }
      return this.statusResult(project)
    })
  }

  async switchBranch(projectId: string, rawName: unknown): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = await this.validateBranchName(project.path, rawName)
      const exists = await this.runGit(project.path, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${name}`
      ])
      if (exists.code !== 0) {
        throw new Error(`Local branch not found: ${name}`)
      }
      const result = await this.runGit(project.path, ['switch', '--', name])
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('switch branch', result))
      }
      return this.statusResult(project)
    })
  }

  async deleteBranch(projectId: string, rawName: unknown): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = await this.validateBranchName(project.path, rawName)
      const symbolic = await this.runGit(project.path, ['symbolic-ref', '--short', '-q', 'HEAD'])
      if (symbolic.code === 0 && symbolic.stdout.trim() === name) {
        throw new Error('Cannot delete the currently checked out branch.')
      }
      const exists = await this.runGit(project.path, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${name}`
      ])
      if (exists.code !== 0) {
        throw new Error(`Local branch not found: ${name}`)
      }
      const result = await this.runGit(project.path, ['branch', '-d', '--', name])
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('delete branch', result))
      }
      return this.statusResult(project)
    })
  }

  async getRemotes(projectId: string): Promise<GitRemotesResult> {
    const project = await this.requireRepo(projectId)
    const raw = await this.readRawRemotes(project.path)
    return { remotes: raw.map((remote) => this.toRemoteInfo(remote)) }
  }

  async addRemote(
    projectId: string,
    rawName: unknown,
    rawUrl: unknown
  ): Promise<GitRemotesResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = await this.validateRemoteName(project.path, rawName)
      const url = this.validateRemoteUrlForUse(rawUrl)
      const current = await this.readRawRemotes(project.path)
      if (current.some((remote) => remote.name === name)) {
        throw new Error(`Remote already exists: ${name}`)
      }
      const result = await this.runGit(project.path, [
        'remote',
        'add',
        '--',
        name,
        url
      ])
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('add remote', result))
      }
      const updated = await this.readRawRemotes(project.path)
      return { remotes: updated.map((remote) => this.toRemoteInfo(remote)) }
    })
  }

  async removeRemote(projectId: string, rawName: unknown): Promise<GitRemotesResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = await this.validateRemoteName(project.path, rawName)
      const current = await this.readRawRemotes(project.path)
      if (!current.some((remote) => remote.name === name)) {
        throw new Error(`Remote not found: ${name}`)
      }
      const result = await this.runGit(project.path, [
        'remote',
        'remove',
        '--',
        name
      ])
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('remove remote', result))
      }
      const updated = await this.readRawRemotes(project.path)
      return { remotes: updated.map((remote) => this.toRemoteInfo(remote)) }
    })
  }

  async fetch(projectId: string, rawRemote: unknown): Promise<GitOperationResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const remote = await this.validateExistingRemote(project.path, rawRemote)
      const result = await this.runGitWithAuth(project.path, ['fetch', '--', remote], {
        timeoutMs: 120_000,
        maxOutputChars: 200_000
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('fetch', result))
      }
      return { status: await this.statusResult(project), output: summarizeOutput(result) }
    })
  }

  async pull(projectId: string): Promise<GitOperationResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const status = await this.readStatus(project)
      if (!status.hasCommits) {
        throw new Error('There are no commits to pull yet.')
      }
      if (status.detached || !status.branch) {
        throw new Error('Cannot pull while HEAD is detached. Switch to a local branch first.')
      }
      if (status.operation) {
        throw new Error(
          `Finish or abort the in-progress ${OPERATION_LABEL[status.operation]} before pulling.`
        )
      }
      if (!status.upstream) {
        throw new Error(
          'The current branch has no upstream. Push the branch first to set an upstream, then pull.'
        )
      }
      const result = await this.runGitWithAuth(project.path, ['pull', '--ff-only'], {
        timeoutMs: 120_000,
        maxOutputChars: 200_000
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('pull', result))
      }
      return { status: await this.statusResult(project), output: summarizeOutput(result) }
    })
  }

  async push(
    projectId: string,
    rawRemote: unknown,
    rawBranch: unknown
  ): Promise<GitOperationResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const remote = await this.validateExistingRemote(project.path, rawRemote)
      const branch = await this.validateBranchName(project.path, rawBranch)
      const exists = await this.runGit(project.path, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${branch}`
      ])
      if (exists.code !== 0) {
        throw new Error(`Local branch not found: ${branch}`)
      }
      const result = await this.runGitWithAuth(
        project.path,
        ['push', '--set-upstream', '--', remote, `refs/heads/${branch}`],
        { timeoutMs: 120_000, maxOutputChars: 200_000 }
      )
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('push', result))
      }
      return { status: await this.statusResult(project), output: summarizeOutput(result) }
    })
  }

  async getGitHubStatus(
    projectId: string,
    rawRefresh?: unknown
  ): Promise<GitHubStatusResult> {
    const project = this.requireProject(projectId)
    const refresh =
      rawRefresh === true ||
      (typeof rawRefresh === 'object' &&
        rawRefresh !== null &&
        (rawRefresh as { refresh?: unknown }).refresh === true)
    if (refresh) {
      this.invalidateGhStatusCache()
    }
    const [git, gh] = await Promise.all([
      this.getGitBinaryStatus(),
      this.getGhStatus()
    ])
    if (!git.available) {
      return {
        gh,
        repo: null,
        message: git.message ?? GIT_NOT_FOUND_MESSAGE
      }
    }
    const root = await this.inspectRoot(project)
    if (!root.ok) {
      return {
        gh,
        repo: null,
        message: root.message ?? 'Open a Git repository to connect GitHub.'
      }
    }
    const rawRemotes = await this.readRawRemotes(project.path)
    const repo = this.findGitHubRepo(rawRemotes)
    if (!repo) {
      return {
        gh,
        repo: null,
        message:
          'No GitHub remote is configured for this project. Add a GitHub remote or publish the repository.'
      }
    }
    return { gh, repo, message: null }
  }

  async resolveGitHubOpenUrl(projectId: string, rawUrl: unknown): Promise<string> {
    const project = await this.requireRepo(projectId)
    if (typeof rawUrl !== 'string' || rawUrl.length > 2048) {
      throw new Error('Invalid GitHub URL.')
    }
    if (/%2e%2e|%2f|%5c/i.test(rawUrl)) {
      throw new Error('Invalid GitHub URL.')
    }
    const rawRemotes = await this.readRawRemotes(project.path)
    const repo = this.findGitHubRepo(rawRemotes)
    if (!repo) {
      throw new Error('No GitHub remote is configured for this project.')
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new Error('Invalid GitHub URL.')
    }
    if (/%2e%2e|%2f|%5c/i.test(parsed.pathname)) {
      throw new Error('Invalid GitHub URL.')
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'github.com' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port !== ''
    ) {
      throw new Error('Only https://github.com links for this project are allowed.')
    }
    const prefix = `/${repo.owner}/${repo.name}`.toLowerCase()
    const pathname = parsed.pathname.toLowerCase()
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      throw new Error('The URL must point to this project GitHub repository.')
    }
    return parsed.toString()
  }

  async createPullRequest(
    projectId: string,
    input: CreatePullRequestInput = {}
  ): Promise<GitHubPullRequestResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const rawInput: CreatePullRequestInput =
        input && typeof input === 'object' ? input : {}
      const gh = await this.getGhStatus()
      if (!gh.available) {
        throw new Error(gh.message ?? GH_NOT_FOUND_MESSAGE)
      }
      if (!gh.authenticated) {
        throw new Error(gh.message ?? 'GitHub CLI is not signed in.')
      }
      const rawRemotes = await this.readRawRemotes(project.path)
      const repo = this.findGitHubRepo(rawRemotes)
      if (!repo) {
        throw new Error('No GitHub remote is configured for this project.')
      }
      const remoteName = await this.validateRemoteName(
        project.path,
        repo.remoteName
      )

      const status = await this.readStatus(project)
      if (!status.hasCommits) {
        throw new Error('Make a commit before creating a pull request.')
      }
      if (status.detached || !status.branch) {
        throw new Error('Switch to a local feature branch before creating a pull request.')
      }
      const branch = await this.validateBranchName(project.path, status.branch)

      const builtInToken = this.options.githubAuth?.getToken() ?? null
      if (builtInToken && this.options.githubAuth) {
        const api = this.options.githubAuth.apiClient
        const repoData = await api.getRepository(builtInToken, repo.owner, repo.name)
        const defaultBranch = await this.validateBranchName(
          project.path,
          repoData.defaultBranch
        )
        let base = defaultBranch
        if (rawInput.base !== undefined && rawInput.base !== null) {
          if (typeof rawInput.base !== 'string') {
            throw new Error('Branch name must be a string.')
          }
          if (rawInput.base.trim()) {
            base = await this.validateBranchName(project.path, rawInput.base)
          }
        }
        if (branch === base) {
          throw new Error(
            `You are on the base branch "${branch}". Create and switch to a feature branch before creating a pull request.`
          )
        }
        const title = this.validatePullRequestTitle(rawInput.title)
        const body = this.validatePullRequestBody(rawInput.body)
        if (rawInput.draft !== undefined && typeof rawInput.draft !== 'boolean') {
          throw new Error('Draft must be a boolean.')
        }
        const draft = rawInput.draft === true

        const existing = await api.listOpenPullRequests(
          builtInToken,
          repo.owner,
          repo.name,
          branch
        )
        if (existing.length > 0) {
          const first = existing[0]
          const verifiedUrl = await this.resolveGitHubOpenUrl(projectId, first.htmlUrl)
          return {
            created: false,
            url: verifiedUrl,
            number: first.number || null,
            title: first.title || null,
            branch,
            base: first.baseRef || base,
            status: await this.statusResult(project)
          }
        }

        const pushResult = await this.runGitWithAuth(
          project.path,
          ['push', '--set-upstream', '--', remoteName, `refs/heads/${branch}`],
          { timeoutMs: 120_000, maxOutputChars: 200_000 }
        )
        if (pushResult.timedOut || pushResult.code !== 0) {
          throw new Error(formatGitFailure('push branch before creating pull request', pushResult))
        }

        const lastCommit = await this.runGit(project.path, ['log', '-1', '--pretty=%s'])
        const resolvedTitle = title || lastCommit.stdout.trim() || branch
        const created = await api.createPullRequest(
          builtInToken,
          repo.owner,
          repo.name,
          {
            title: resolvedTitle,
            body: body ?? '',
            head: branch,
            base,
            draft
          }
        )
        const url = await this.resolveGitHubOpenUrl(projectId, created.htmlUrl)
        return {
          created: true,
          url,
          number: created.number || null,
          title: created.title || resolvedTitle,
          branch,
          base: created.baseRef || base,
          status: await this.statusResult(project)
        }
      }

      const repoView = await this.runGh(
        project.path,
        [
          'repo',
          'view',
          '--json',
          'defaultBranchRef,nameWithOwner,url',
          '--',
          repo.slug
        ],
        { timeoutMs: 30_000 }
      )
      if (repoView.code !== 0) {
        throw new Error(formatGhFailure('view repository', repoView))
      }
      let defaultBranchRaw: string
      try {
        const parsed = JSON.parse(repoView.stdout) as {
          defaultBranchRef?: { name?: unknown }
        }
        if (
          typeof parsed.defaultBranchRef?.name !== 'string' ||
          !parsed.defaultBranchRef.name.trim()
        ) {
          throw new Error('missing default branch')
        }
        defaultBranchRaw = parsed.defaultBranchRef.name
      } catch {
        throw new Error('GitHub CLI returned an unexpected repository response.')
      }
      const defaultBranch = await this.validateBranchName(
        project.path,
        defaultBranchRaw
      )

      let base = defaultBranch
      if (rawInput.base !== undefined && rawInput.base !== null) {
        if (typeof rawInput.base !== 'string') {
          throw new Error('Branch name must be a string.')
        }
        if (rawInput.base.trim()) {
          base = await this.validateBranchName(project.path, rawInput.base)
        }
      }
      if (branch === base) {
        throw new Error(
          `You are on the base branch "${branch}". Create and switch to a feature branch before creating a pull request.`
        )
      }

      const title = this.validatePullRequestTitle(rawInput.title)
      const body = this.validatePullRequestBody(rawInput.body)
      if (rawInput.draft !== undefined && typeof rawInput.draft !== 'boolean') {
        throw new Error('Draft must be a boolean.')
      }
      const draft = rawInput.draft === true

      const existingResult = await this.runGh(
        project.path,
        [
          'pr',
          'list',
          '--repo',
          repo.slug,
          '--head',
          branch,
          '--state',
          'open',
          '--json',
          'number,url,title,baseRefName,headRefName'
        ],
        { timeoutMs: 30_000 }
      )
      if (existingResult.code !== 0) {
        throw new Error(formatGhFailure('list pull requests', existingResult))
      }
      let existing: Array<{
        number?: number
        url?: string
        title?: string
        baseRefName?: string
      }>
      try {
        const parsed = JSON.parse(existingResult.stdout)
        existing = Array.isArray(parsed) ? parsed : []
      } catch {
        throw new Error('GitHub CLI returned an unexpected pull request response.')
      }
      if (existing.length > 0) {
        const first = existing[0]
        if (typeof first.url !== 'string') {
          throw new Error('GitHub CLI returned a pull request without a URL.')
        }
        const verifiedUrl = await this.resolveGitHubOpenUrl(
          projectId,
          first.url
        )
        this.invalidateGhStatusCache()
        return {
          created: false,
          url: verifiedUrl,
          number: typeof first.number === 'number' ? first.number : null,
          title: typeof first.title === 'string' ? first.title : null,
          branch,
          base: typeof first.baseRefName === 'string' ? first.baseRefName : base,
          status: await this.statusResult(project)
        }
      }

      const pushResult = await this.runGit(
        project.path,
        [
          'push',
          '--set-upstream',
          '--',
          remoteName,
          `refs/heads/${branch}`
        ],
        { timeoutMs: 120_000, maxOutputChars: 200_000 }
      )
      if (pushResult.timedOut || pushResult.code !== 0) {
        throw new Error(formatGitFailure('push branch before creating pull request', pushResult))
      }

      const createArgs = [
        'pr',
        'create',
        '--repo',
        repo.slug,
        '--base',
        base,
        '--head',
        branch
      ]
      let createInput: string | undefined
      if (title || body) {
        if (!title) {
          createArgs.push('--fill')
        }
        if (title) {
          createArgs.push('--title', title)
        }
        createArgs.push('--body-file', '-')
        createInput = body ?? ''
        if (draft) {
          createArgs.push('--draft')
        }
      } else {
        createArgs.push('--fill')
        if (draft) {
          createArgs.push('--draft')
        }
      }

      const createResult = await this.runGh(
        project.path,
        createArgs,
        { timeoutMs: 120_000, input: createInput }
      ).finally(() => this.invalidateGhStatusCache())
      if (createResult.code !== 0) {
        throw new Error(formatGhFailure('create pull request', createResult))
      }
      const text = `${createResult.stdout}\n${createResult.stderr}`
      const parsedUrl = extractPullRequestUrl(text)
      if (!parsedUrl) {
        throw new Error('GitHub CLI did not return a pull request URL.')
      }
      const url = await this.resolveGitHubOpenUrl(projectId, parsedUrl.url)
      return {
        created: true,
        url,
        number: parsedUrl.number,
        title: title ?? null,
        branch,
        base,
        status: await this.statusResult(project)
      }
    })
  }

  async publishRepository(
    projectId: string,
    rawInput: GitHubPublishInput
  ): Promise<GitHubPublishResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      if (!rawInput || typeof rawInput !== 'object') {
        throw new Error('Repository details are required.')
      }
      const name = typeof rawInput.name === 'string' ? rawInput.name.trim() : ''
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
        throw new Error(
          'Repository name must start with a letter or number and contain only letters, numbers, dots, dashes, or underscores.'
        )
      }
      if (rawInput.visibility !== 'private' && rawInput.visibility !== 'public') {
        throw new Error('Visibility must be private or public.')
      }
      const description =
        typeof rawInput.description === 'string' ? rawInput.description.trim() : ''
      if (description.length > 350 || /[\r\n\0]/.test(description)) {
        throw new Error('Description must be a single line of at most 350 characters.')
      }

      const gh = await this.getGhStatus()
      if (!gh.available) {
        throw new Error(gh.message ?? GH_NOT_FOUND_MESSAGE)
      }
      if (!gh.authenticated) {
        throw new Error(gh.message ?? 'GitHub CLI is not signed in.')
      }

      const existingRemotes = await this.readRawRemotes(project.path)
      if (existingRemotes.length > 0) {
        throw new Error(
          'This project already has a remote. Publish is only available for projects without remotes.'
        )
      }
      const status = await this.readStatus(project)
      if (!status.hasCommits) {
        throw new Error('Make an initial commit before publishing to GitHub.')
      }
      if (status.detached || !status.branch) {
        throw new Error('Switch to a local branch before publishing to GitHub.')
      }

      const builtInToken = this.options.githubAuth?.getToken() ?? null
      if (builtInToken && this.options.githubAuth) {
        const created = await this.options.githubAuth.apiClient.createRepository(
          builtInToken,
          {
            name,
            private: rawInput.visibility !== 'public',
            description: description || undefined
          }
        )
        await this.autoConfigureIdentityFromGitHub(project.path).catch(() => undefined)
        const addRemoteRes = await this.runGit(project.path, [
          'remote',
          'add',
          'origin',
          created.cloneUrl
        ])
        if (addRemoteRes.code !== 0) {
          throw new Error(formatGitFailure('add origin remote', addRemoteRes))
        }
        const branch = await this.validateBranchName(project.path, status.branch)
        const pushRes = await this.runGitWithAuth(
          project.path,
          ['push', '--set-upstream', 'origin', `refs/heads/${branch}`],
          { timeoutMs: 120_000, maxOutputChars: 200_000 }
        )
        if (pushRes.timedOut || pushRes.code !== 0) {
          throw new Error(formatGitFailure('push to newly created repository', pushRes))
        }
        this.invalidateGhStatusCache()
        return {
          url: created.htmlUrl,
          repository: created.fullName,
          status: await this.statusResult(project)
        }
      }

      const args = [
        'repo',
        'create',
        name,
        '--source',
        '.',
        '--remote',
        'origin',
        '--push',
        rawInput.visibility === 'public' ? '--public' : '--private'
      ]
      if (description) {
        args.push(`--description=${description}`)
      }
      const result = await this.runGh(project.path, args, {
        timeoutMs: 120_000
      }).finally(() => this.invalidateGhStatusCache())
      if (result.code !== 0) {
        throw new Error(formatGhFailure('create repository', result))
      }

      const text = `${result.stdout}\n${result.stderr}`
      const rawAfter = await this.readRawRemotes(project.path).catch(() => [])
      const remoteRepo = this.findGitHubRepo(rawAfter)
      const scrapedRepo = extractRepositoryUrl(text)
      const url = remoteRepo?.webUrl ?? scrapedRepo?.webUrl ?? null
      if (!url) {
        throw new Error(
          'The repository was created, but no GitHub remote URL was found. Refresh the Git panel.'
        )
      }
      return {
        url,
        repository:
          remoteRepo?.slug ??
          scrapedRepo?.slug ??
          url.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, ''),
        status: await this.statusResult(project)
      }
    })
  }

  async getWorkingTreeDiff(
    projectId: string,
    relativePath: string,
    staged: boolean
  ): Promise<GitWorkingTreeDiff> {
    const project = await this.requireRepo(projectId)
    if (typeof staged !== 'boolean') {
      throw new Error('staged must be a boolean.')
    }
    const target = this.resolveProjectRelativePath(project.path, relativePath)
    const result = await this.runGit(
      project.path,
      [
        'diff',
        '--no-ext-diff',
        '--no-color',
        ...(staged ? ['--cached'] : []),
        '--',
        target.relative
      ],
      {
        maxOutputChars: DIFF_MAX_OUTPUT_CHARS,
        timeoutMs: 30_000,
        envExtra: { GIT_LITERAL_PATHSPECS: '1' }
      }
    )
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('diff', result))
    }
    let diff = result.stdout.replace(/\r\n/g, '\n')
    let truncated = result.stdoutTruncated || result.outputTruncated
    let binary = isBinaryDiff(diff)
    if (!diff && !staged) {
      const untracked = await this.isUntrackedPath(project.path, target.relative)
      if (untracked) {
        const preview = await this.readUntrackedPreview(project.path, target)
        if (preview) {
          diff = preview.diff
          truncated = preview.truncated
          binary = preview.binary
        }
      }
    }
    return {
      path: target.relative,
      staged,
      diff,
      truncated,
      binary
    }
  }

  async discardPaths(
    projectId: string,
    rawPaths: unknown
  ): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const paths = validatePathList(rawPaths)
      const before = await this.readStatus(project)
      const entries = new Map(before.files.map((entry) => [entry.path, entry]))
      const tracked: string[] = []
      const untracked: Array<{ relative: string; absolute: string }> = []
      for (const rawTarget of paths) {
        const resolvedTarget = this.resolveProjectRelativePath(
          project.path,
          rawTarget
        )
        const entry =
          entries.get(resolvedTarget.relative) ?? entries.get(rawTarget)
        if (!entry) {
          throw new Error(
            `File is no longer in the working tree status: ${rawTarget}. Refresh and try again.`
          )
        }
        if (entry.status === 'untracked') {
          untracked.push(resolvedTarget)
          continue
        }
        if (entry.conflicted) {
          throw new Error(
            `Cannot discard changes for conflicted file ${entry.path}. Resolve the conflict or abort the in-progress operation first.`
          )
        }
        if (entry.unstaged) {
          tracked.push(entry.path)
        }
      }

      if (tracked.length > 0) {
        const trackedArgBytes = tracked.reduce(
          (total, entry) => total + entry.length + 1,
          0
        )
        const useStdinPathspec =
          tracked.length > 500 || trackedArgBytes > 20_000
        const result = await this.runGit(
          project.path,
          useStdinPathspec
            ? [
                'restore',
                '--worktree',
                '--pathspec-from-file=-',
                '--pathspec-file-nul'
              ]
            : ['restore', '--worktree', '--', ...tracked],
          {
            ...(useStdinPathspec ? { input: tracked.join('\0') } : {}),
            envExtra: { GIT_LITERAL_PATHSPECS: '1' }
          }
        )
        if (result.timedOut || result.code !== 0) {
          throw new Error(formatGitFailure('discard changes', result))
        }
      }
      for (const target of untracked) {
        await this.unlinkUntrackedFile(project.path, target)
      }
      return this.statusResult(project)
    })
  }

  async setIdentity(
    projectId: string,
    rawName: string,
    rawEmail: string
  ): Promise<void> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const name = validateIdentityName(rawName)
      const email = validateIdentityEmail(rawEmail)
      const nameResult = await this.runGit(project.path, [
        'config',
        '--local',
        '--',
        'user.name',
        name
      ])
      if (nameResult.timedOut || nameResult.code !== 0) {
        throw new Error(formatGitFailure('set user.name', nameResult))
      }
      const emailResult = await this.runGit(project.path, [
        'config',
        '--local',
        '--',
        'user.email',
        email
      ])
      if (emailResult.timedOut || emailResult.code !== 0) {
        throw new Error(formatGitFailure('set user.email', emailResult))
      }
    })
  }

  async continueOperation(projectId: string): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const before = await this.readStatus(project)
      const operation = before.operation
      if (!operation) {
        throw new Error('No Git operation is in progress to continue.')
      }
      if (operation === 'bisect') {
        throw new Error(
          'Continuing a bisect is not supported here. Use git bisect in a terminal.'
        )
      }
      if (operation === 'merge' && before.conflictedCount > 0) {
        throw new Error(
          'Resolve all conflicts and stage the resolved files before continuing the merge.'
        )
      }
      const args = CONTINUE_COMMANDS[operation]
      const result = await this.runGit(project.path, args, {
        timeoutMs: 60_000,
        envExtra: CONTINUE_EDITOR_ENV
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(
          formatGitFailure(`continue ${OPERATION_LABEL[operation]}`, result)
        )
      }
      return this.statusResult(project)
    })
  }

  async abortOperation(projectId: string): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const before = await this.readStatus(project)
      const operation = before.operation
      if (!operation) {
        throw new Error('No Git operation is in progress to abort.')
      }
      if (operation === 'bisect') {
        throw new Error(
          'Aborting a bisect is not supported here. Use "git bisect reset" in a terminal.'
        )
      }
      const args = ABORT_COMMANDS[operation]
      const result = await this.runGit(project.path, args, {
        timeoutMs: 60_000,
        envExtra: CONTINUE_EDITOR_ENV
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(
          formatGitFailure(`abort ${OPERATION_LABEL[operation]}`, result)
        )
      }
      return this.statusResult(project)
    })
  }

  async listStashes(projectId: string): Promise<GitStashEntry[]> {
    const project = await this.requireRepo(projectId)
    const result = await this.runGit(project.path, [
      'stash',
      'list',
      '--format=%gd%x1f%gs%x1f%aI'
    ])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('list stashes', result))
    }
    return parseStashList(result.stdout)
  }

  async stashPush(
    projectId: string,
    message?: string,
    includeUntracked?: boolean
  ): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const args = ['stash', 'push']
      if (includeUntracked === true) {
        args.push('-u')
      }
      if (message !== undefined && message !== null) {
        if (typeof message !== 'string') {
          throw new Error('Stash message must be a string.')
        }
        const cleaned = message.replace(/\r\n/g, '\n').trim()
        if (cleaned.length > 1000) {
          throw new Error('Stash message is too long (max 1,000 characters).')
        }
        if (cleaned.includes('\0')) {
          throw new Error('Stash message contains invalid characters.')
        }
        if (cleaned) {
          args.push('-m', cleaned)
        }
      }
      const result = await this.runGit(project.path, args, {
        timeoutMs: 60_000
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('stash', result))
      }
      return this.statusResult(project)
    })
  }

  async stashPop(projectId: string, ref?: string): Promise<GitStatusResult> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const args = ['stash', 'pop']
      if (ref !== undefined && ref !== null) {
        args.push(this.validateStashRef(ref))
      }
      const result = await this.runGit(project.path, args, {
        timeoutMs: 60_000
      })
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('pop stash', result))
      }
      return this.statusResult(project)
    })
  }

  async stashDrop(projectId: string, ref: string): Promise<GitStashEntry[]> {
    const project = this.requireProject(projectId)
    return this.withProjectMutationLock(project.path, async () => {
      await this.requireRepo(projectId)
      const validated = this.validateStashRef(ref)
      const result = await this.runGit(
        project.path,
        ['stash', 'drop', validated],
        { timeoutMs: 30_000 }
      )
      if (result.timedOut || result.code !== 0) {
        throw new Error(formatGitFailure('drop stash', result))
      }
      return this.listStashes(projectId)
    })
  }

  async cloneRepository(
    rawUrl: unknown,
    parentDir: string,
    rawFolderName?: string
  ): Promise<{ targetPath: string; output: string }> {
    const url = this.validateRemoteUrlForUse(rawUrl)
    if (typeof parentDir !== 'string' || parentDir.trim() === '') {
      throw new Error('Clone parent folder is required.')
    }
    const trimmedParent = parentDir.trim()
    if (!path.isAbsolute(trimmedParent)) {
      throw new Error('Clone parent folder must be an absolute path.')
    }
    const resolvedParent = path.resolve(trimmedParent)
    let parentInfo
    try {
      parentInfo = await stat(resolvedParent)
    } catch {
      throw new Error(`Clone parent folder not found: ${resolvedParent}`)
    }
    if (!parentInfo.isDirectory()) {
      throw new Error(`Clone parent path is not a directory: ${resolvedParent}`)
    }

    let folderName: string
    if (rawFolderName !== undefined && rawFolderName !== null) {
      if (typeof rawFolderName !== 'string') {
        throw new Error('Folder name must be a string.')
      }
      folderName = validateCloneFolderName(rawFolderName)
    } else {
      folderName = validateCloneFolderName(deriveCloneFolderName(url) || 'repository')
    }

    const targetPath = path.join(resolvedParent, folderName)
    if (path.dirname(targetPath) !== resolvedParent) {
      throw new Error('Folder name is invalid.')
    }

    let targetExists = true
    try {
      await lstat(targetPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        targetExists = false
      } else {
        throw new Error(
          `Could not inspect target folder: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
    if (targetExists) {
      throw new Error(`Target folder already exists: ${targetPath}`)
    }

    const result = await this.runGitWithAuth(
      resolvedParent,
      ['clone', '--', url, targetPath],
      { timeoutMs: 120_000, maxOutputChars: 200_000 }
    )
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('clone', result))
    }
    return { targetPath, output: summarizeOutput(result) }
  }

  private validateStashRef(rawRef: unknown): string {
    if (typeof rawRef !== 'string' || !STASH_REF_PATTERN.test(rawRef.trim())) {
      throw new Error('Invalid stash reference. Use a ref like stash@{0}.')
    }
    return rawRef.trim()
  }

  private async withProjectMutationLock<T>(
    projectPath: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const key = normalizeProjectPathForComparison(projectPath, this.platform)
    const previous = this.mutationQueues.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const queued = previous.then(() => current)
    this.mutationQueues.set(key, queued)
    try {
      await previous
      return await operation()
    } finally {
      release()
      if (this.mutationQueues.get(key) === queued) {
        this.mutationQueues.delete(key)
      }
    }
  }

  private validatePullRequestTitle(raw: unknown): string | null {
    if (raw === undefined || raw === null) {
      return null
    }
    if (typeof raw !== 'string') {
      throw new Error('Pull request title must be a string.')
    }
    if (/[\r\n\0]/.test(raw)) {
      throw new Error('Pull request title must be a single line.')
    }
    const title = raw.trim()
    if (!title) {
      return null
    }
    if (title.length > 256) {
      throw new Error('Pull request title is too long (max 256 characters).')
    }
    return title
  }

  private validatePullRequestBody(raw: unknown): string | null {
    if (raw === undefined || raw === null) {
      return null
    }
    if (typeof raw !== 'string') {
      throw new Error('Pull request description must be a string.')
    }
    if (raw.includes('\0')) {
      throw new Error('Pull request description contains invalid characters.')
    }
    const body = raw.replace(/\r\n/g, '\n')
    if (body.length > 65_536) {
      throw new Error(
        'Pull request description is too long (max 65,536 characters).'
      )
    }
    return body.trim() ? body : null
  }

  private resolveProjectRelativePath(
    projectRoot: string,
    rawPath: unknown
  ): { relative: string; absolute: string } {
    if (typeof rawPath !== 'string') {
      throw new Error('File path must be a string.')
    }
    if (
      rawPath.length === 0 ||
      rawPath.length > MAX_PATH_LENGTH ||
      rawPath.includes('\0')
    ) {
      throw new Error('File path is invalid.')
    }
    if (
      /^(?:\\\\|\/\/)/.test(rawPath) ||
      /^[A-Za-z]:/.test(rawPath) ||
      rawPath.startsWith('/') ||
      rawPath.startsWith('\\')
    ) {
      throw new Error('File path must be relative to the project folder.')
    }
    const resolvedRoot = path.resolve(projectRoot)
    const absolute = path.resolve(resolvedRoot, rawPath)
    const relative = path.relative(resolvedRoot, absolute)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('File path must stay inside the project folder.')
    }
    const gitRelative = relative.split(path.sep).join('/')
    if (gitRelative === '.git' || gitRelative.startsWith('.git/')) {
      throw new Error('File path must not point inside the .git directory.')
    }
    return { relative: gitRelative, absolute }
  }

  private isPathInsideRoot(root: string, candidate: string): boolean {
    const normalizedRoot = normalizeProjectPathForComparison(root, this.platform)
    const normalizedCandidate = normalizeProjectPathForComparison(
      candidate,
      this.platform
    )
    if (normalizedCandidate === normalizedRoot) {
      return true
    }
    const prefix = normalizedRoot.endsWith(path.sep)
      ? normalizedRoot
      : `${normalizedRoot}${path.sep}`
    return normalizedCandidate.startsWith(prefix)
  }

  private async isUntrackedPath(
    cwd: string,
    relativePath: string
  ): Promise<boolean> {
    const result = await this.runGit(
      cwd,
      ['ls-files', '--error-unmatch', '--', relativePath],
      {
        envExtra: { GIT_LITERAL_PATHSPECS: '1' },
        timeoutMs: 10_000
      }
    )
    if (result.timedOut) {
      return false
    }
    return result.code !== 0
  }

  private async readUntrackedPreview(
    projectRoot: string,
    target: { relative: string; absolute: string }
  ): Promise<{ diff: string; truncated: boolean; binary: boolean } | null> {
    let stats
    try {
      stats = await lstat(target.absolute)
    } catch {
      return null
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return null
    }
    let realRoot: string
    try {
      realRoot = await realpath(projectRoot)
    } catch {
      realRoot = path.resolve(projectRoot)
    }
    let realFile: string
    try {
      realFile = await realpath(target.absolute)
    } catch {
      return null
    }
    if (!this.isPathInsideRoot(realRoot, realFile)) {
      return null
    }

    const readLimit = Math.min(stats.size, MAX_UNTRACKED_PREVIEW_BYTES)
    let buffer: Buffer
    try {
      const handle = await open(target.absolute, 'r')
      try {
        const chunk = Buffer.alloc(readLimit)
        const { bytesRead } = await handle.read(chunk, 0, readLimit, 0)
        buffer = chunk.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return { diff: '', truncated: false, binary: true }
    }

    const text = buffer.toString('utf8').replace(/\r\n/g, '\n')
    const rawLines = text.split('\n')
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop()
    }
    const mode = (stats.mode & 0o111) !== 0 ? '100755' : '100644'
    const header = [
      `diff --git a/${target.relative} b/${target.relative}`,
      `new file mode ${mode}`,
      '--- /dev/null',
      `+++ b/${target.relative}`
    ]
    const addedLines: string[] = []
    let size = header.join('\n').length
    let truncated = stats.size > buffer.length
    for (const line of rawLines) {
      const addition = `+${line}\n`
      if (size + addition.length > DIFF_MAX_OUTPUT_CHARS) {
        truncated = true
        break
      }
      addedLines.push(`+${line}`)
      size += addition.length
    }
    const diffLines = [...header]
    if (addedLines.length > 0) {
      diffLines.push(
        `@@ -0,0 +1,${addedLines.length} @@`,
        ...addedLines
      )
    }
    return {
      diff: `${diffLines.join('\n')}\n`,
      truncated,
      binary: false
    }
  }

  private async unlinkUntrackedFile(
    projectRoot: string,
    target: { relative: string; absolute: string }
  ): Promise<void> {
    let stats
    try {
      stats = await lstat(target.absolute)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return
      }
      throw new Error(`Could not inspect untracked file: ${target.relative}`)
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(
        `Refusing to delete ${target.relative}: symbolic links and non-regular files cannot be discarded; only regular untracked files are allowed.`
      )
    }
    let realRoot: string
    try {
      realRoot = await realpath(projectRoot)
    } catch {
      realRoot = path.resolve(projectRoot)
    }
    let realFile: string
    try {
      realFile = await realpath(target.absolute)
    } catch {
      realFile = target.absolute
    }
    if (!this.isPathInsideRoot(realRoot, realFile)) {
      throw new Error(
        `Refusing to delete ${target.relative}: it resolves outside the project folder.`
      )
    }
    try {
      await unlink(target.absolute)
    } catch (error) {
      throw new Error(
        `Could not delete untracked file ${target.relative}: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }

  private requireProject(projectId: string): Project {
    const project = this.options.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  private resolveGitPath(): string | null {
    if (!this.gitPath) {
      this.gitPath = resolveGitExecutable(
        this.env,
        this.platform,
        this.options.gitPath
      )
    }
    return this.gitPath
  }

  private resolveGhPath(): string | null {
    if (!this.ghPath) {
      this.ghPath = resolveGhExecutable(
        this.env,
        this.platform,
        this.options.ghPath
      )
    }
    return this.ghPath
  }

  private async getGitBinaryStatus(): Promise<GitBinaryStatus> {
    if (this.gitBinaryStatus) {
      const cached = await this.gitBinaryStatus
      if (cached.available) {
        return cached
      }
      this.gitBinaryStatus = null
      return cached
    }
    const pending = this.computeGitBinaryStatus()
    this.gitBinaryStatus = pending
    const status = await pending
    if (!status.available) {
      this.gitBinaryStatus = null
    }
    return status
  }

  private async computeGitBinaryStatus(): Promise<GitBinaryStatus> {
    const gitPath = this.resolveGitPath()
    if (!gitPath) {
      return {
        available: false,
        version: null,
        path: null,
        message: GIT_NOT_FOUND_MESSAGE
      }
    }
    const result = await execFileCapture(gitPath, ['--version'], {
      env: this.env,
      timeoutMs: 5000
    })
    if (result.code !== 0) {
      return {
        available: false,
        version: null,
        path: gitPath,
        message: 'Git was found but could not be executed. Check your Git installation.'
      }
    }
    const match = /git version\s+(\S+)/i.exec(result.stdout.trim())
    return {
      available: true,
      version: match?.[1] ?? result.stdout.trim().slice(0, 80),
      path: gitPath,
      message: null
    }
  }

  private withManagedEnv(
    base: NodeJS.ProcessEnv,
    overrides: NodeJS.ProcessEnv
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...base }
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) continue
      if (this.platform === 'win32') {
        const lower = key.toLowerCase()
        for (const existing of Object.keys(env)) {
          if (existing.toLowerCase() === lower && existing !== key) {
            delete env[existing]
          }
        }
      }
      env[key] = value
    }
    return env
  }

  private ghEnvironment(): NodeJS.ProcessEnv {
    return this.withManagedEnv(this.env, {
      GH_PAGER: 'cat',
      GH_PROMPT_DISABLED: '1',
      NO_COLOR: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat'
    })
  }

  private async getGhVersion(
    ghPath: string
  ): Promise<string | null | undefined> {
    if (this.ghVersionCache && this.ghVersionCache.ghPath === ghPath) {
      return this.ghVersionCache.version
    }
    const versionResult = await execFileCapture(ghPath, ['--version'], {
      env: this.ghEnvironment(),
      timeoutMs: 8000
    })
    if (versionResult.code !== 0) {
      return undefined
    }
    const versionMatch = /gh version\s+(\S+)/i.exec(versionResult.stdout.trim())
    const version = versionMatch?.[1] ?? null
    this.ghVersionCache = { ghPath, version }
    return version
  }

  async autoConfigureIdentityFromGitHub(projectPath: string): Promise<boolean> {
    if (!this.options.githubAuth) return false
    const existingName = await this.runGit(projectPath, ['config', 'user.name']).catch(() => null)
    const existingEmail = await this.runGit(projectPath, ['config', 'user.email']).catch(() => null)
    if (existingName?.stdout.trim() && existingEmail?.stdout.trim()) {
      return false
    }
    const status = await this.options.githubAuth.getStatus(false)
    if (!status.authenticated || !status.account) {
      return false
    }
    const desiredName = status.name?.trim() || status.account
    const desiredEmail =
      status.email?.trim() || `${status.account}@users.noreply.github.com`
    if (!existingName?.stdout.trim()) {
      await this.runGit(projectPath, ['config', '--local', 'user.name', desiredName])
    }
    if (!existingEmail?.stdout.trim()) {
      await this.runGit(projectPath, ['config', '--local', 'user.email', desiredEmail])
    }
    return true
  }

  private async runGitWithAuth(
    cwd: string,
    args: string[],
    options: {
      timeoutMs?: number
      input?: string
      envExtra?: NodeJS.ProcessEnv
      maxOutputChars?: number
    } = {}
  ): Promise<ExecResult> {
    const token = this.options.githubAuth?.getToken() ?? null
    if (!token) {
      return this.runGit(cwd, args, options)
    }
    const scriptExt = this.platform === 'win32' ? 'cmd' : 'sh'
    const scriptPath = path.join(
      os.tmpdir(),
      `pw-askpass-${process.pid}-${randomUUID().slice(0, 8)}.${scriptExt}`
    )
    const scriptBody =
      this.platform === 'win32'
        ? '@echo off\r\necho %~1 | findstr /I "username" >nul\r\nif %ERRORLEVEL%==0 (\r\n  echo x-access-token\r\n) else (\r\n  echo %PLACEWRIGHT_GIT_ASKPASS_TOKEN%\r\n)\r\n'
        : '#!/bin/sh\ncase "$1" in\n  *Username*|*username*) echo "x-access-token" ;;\n  *) printf "%s\\n" "$PLACEWRIGHT_GIT_ASKPASS_TOKEN" ;;\nesac\n'
    await writeFile(scriptPath, scriptBody, { encoding: 'utf8' })
    if (this.platform !== 'win32') {
      await chmod(scriptPath, 0o700).catch(() => undefined)
    }
    try {
      return await this.runGit(cwd, args, {
        ...options,
        envExtra: {
          ...options.envExtra,
          GIT_ASKPASS: scriptPath,
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
          PLACEWRIGHT_GIT_ASKPASS_TOKEN: token
        }
      })
    } finally {
      await unlink(scriptPath).catch(() => undefined)
    }
  }

  private async getGhStatus(): Promise<GitHubCliStatus> {
    if (this.options.githubAuth) {
      const token = this.options.githubAuth.getToken()
      if (token) {
        const authStatus = await this.options.githubAuth.getStatus(false)
        if (authStatus.authenticated) {
          return {
            available: true,
            version: 'Built-in GitHub API',
            authenticated: true,
            account: authStatus.account,
            host: 'github.com',
            authSource: authStatus.source,
            message: null
          }
        }
      }
    }
    const ghPath = this.resolveGhPath()
    if (!ghPath) {
      return {
        available: false,
        version: null,
        authenticated: false,
        account: null,
        host: null,
        authSource: 'none',
        message: GH_NOT_FOUND_MESSAGE
      }
    }
    if (
      this.ghAuthCache &&
      this.ghAuthCache.ghPath === ghPath &&
      this.ghAuthCache.expiresAt > Date.now()
    ) {
      return { ...this.ghAuthCache.status }
    }
    const version = await this.getGhVersion(ghPath)
    if (version === undefined) {
      this.ghAuthCache = null
      return {
        available: false,
        version: null,
        authenticated: false,
        account: null,
        host: null,
        message: 'GitHub CLI was found but could not be executed. Check your gh installation.'
      }
    }
    const env = this.ghEnvironment()
    let authResult = await execFileCapture(
      ghPath,
      ['auth', 'status', '--hostname', 'github.com', '--active'],
      { env, timeoutMs: 10_000 }
    )
    if (
      authResult.code !== 0 &&
      !authResult.timedOut &&
      /unknown flag|unknown shorthand flag|flag provided but not defined|accepts \d+ arg|invalid argument|unexpected argument/i.test(
        `${authResult.stdout}\n${authResult.stderr}`
      )
    ) {
      authResult = await execFileCapture(ghPath, ['auth', 'status'], {
        env,
        timeoutMs: 10_000
      })
    }

    let status: GitHubCliStatus
    if (authResult.timedOut) {
      status = {
        available: true,
        version,
        authenticated: false,
        account: null,
        host: null,
        message:
          'Checking GitHub CLI authentication timed out. Run "gh auth status" in a terminal.'
      }
    } else if (authResult.code !== 0) {
      status = {
        available: true,
        version,
        authenticated: false,
        account: null,
        host: null,
        message:
          'GitHub CLI is not signed in. Run "gh auth login" in a terminal, then click Refresh.'
      }
    } else {
      const authText = `${authResult.stdout}\n${authResult.stderr}`
      const parsed = parseGhAuthText(authText)
      status = {
        available: true,
        version,
        authenticated: true,
        account: parsed?.account ?? null,
        host: parsed?.host ?? 'github.com',
        authSource: 'gh-cli',
        message: null
      }
    }
    this.ghAuthCache = {
      ghPath,
      status,
      expiresAt: Date.now() + GH_AUTH_CACHE_TTL_MS
    }
    return { ...status }
  }

  private async runGit(
    cwd: string,
    args: string[],
    options: {
      timeoutMs?: number
      input?: string
      envExtra?: NodeJS.ProcessEnv
      maxOutputChars?: number
    } = {}
  ): Promise<ExecResult> {
    const gitPath = this.resolveGitPath()
    if (!gitPath) {
      throw new Error(GIT_NOT_FOUND_MESSAGE)
    }
    const env = this.withManagedEnv(this.env, {
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
      LANG: 'C',
      ...options.envExtra
    })
    return execFileCapture(
      gitPath,
      [
        '-c',
        'core.quotepath=false',
        '-c',
        'color.ui=false',
        '-c',
        'protocol.ext.allow=never',
        '--no-pager',
        ...args
      ],
      {
        cwd,
        env,
        timeoutMs: options.timeoutMs ?? 20_000,
        input: options.input,
        maxOutputChars: options.maxOutputChars
      } satisfies ExecOptions
    )
  }

  private async runGh(
    cwd: string,
    args: string[],
    options: { timeoutMs?: number; input?: string } = {}
  ): Promise<ExecResult> {
    const ghPath = this.resolveGhPath()
    if (!ghPath) {
      throw new Error(GH_NOT_FOUND_MESSAGE)
    }
    return execFileCapture(ghPath, args, {
      cwd,
      env: this.ghEnvironment(),
      timeoutMs: options.timeoutMs ?? 120_000,
      input: options.input,
      maxOutputChars: 500_000
    })
  }

  private async inspectRoot(project: Project): Promise<{
    ok: boolean
    nested: boolean
    root: string | null
    message: string | null
  }> {
    if (!this.resolveGitPath()) {
      return {
        ok: false,
        nested: false,
        root: null,
        message: GIT_NOT_FOUND_MESSAGE
      }
    }
    const result = await this.runGit(project.path, ['rev-parse', '--show-toplevel'])
    if (result.timedOut) {
      return {
        ok: false,
        nested: false,
        root: null,
        message: 'Timed out while inspecting the Git repository.'
      }
    }
    if (result.code !== 0) {
      return {
        ok: false,
        nested: false,
        root: null,
        message: 'This folder is not a Git repository yet.'
      }
    }
    const reported = result.stdout.trim()
    if (!reported) {
      return {
        ok: false,
        nested: false,
        root: null,
        message: 'This folder is not a Git repository yet.'
      }
    }

    let realRoot: string
    let realProject: string
    try {
      realRoot = await realpath(path.resolve(reported))
    } catch {
      realRoot = path.resolve(reported)
    }
    try {
      realProject = await realpath(project.path)
    } catch {
      realProject = path.resolve(project.path)
    }

    if (
      normalizeProjectPathForComparison(realRoot, this.platform) !==
      normalizeProjectPathForComparison(realProject, this.platform)
    ) {
      return {
        ok: false,
        nested: true,
        root: realRoot,
        message: `This folder is inside a Git repository at ${realRoot}. Open that repository root as the Placewright project to manage Git here.`
      }
    }
    return { ok: true, nested: false, root: realProject, message: null }
  }

  private async requireRepo(projectId: string): Promise<Project> {
    const project = this.requireProject(projectId)
    const git = await this.getGitBinaryStatus()
    if (!git.available) {
      throw new Error(git.message ?? GIT_NOT_FOUND_MESSAGE)
    }
    const root = await this.inspectRoot(project)
    if (!root.ok) {
      throw new Error(root.message ?? 'This folder is not a Git repository.')
    }
    return project
  }

  private async statusResult(project: Project): Promise<GitStatusResult> {
    const git = await this.getGitBinaryStatus()
    const status = await this.readStatus(project)
    return { git, status }
  }

  private async readStatus(project: Project): Promise<GitStatus> {
    const cwd = project.path
    const [statusResult, gitDirResult] = await Promise.all([
      this.runGit(cwd, [
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--untracked-files=all'
      ]),
      this.runGit(cwd, ['rev-parse', '--absolute-git-dir'])
    ])
    if (statusResult.timedOut || statusResult.code !== 0) {
      throw new Error(formatGitFailure('status', statusResult))
    }
    if (statusResult.stdoutTruncated) {
      throw new Error(
        'Git status output was too large to read completely. Reduce the number of changed files, then try again.'
      )
    }
    const parsed = parsePorcelainStatusV2(statusResult.stdout)
    const gitDir =
      gitDirResult.code === 0 && gitDirResult.stdout.trim()
        ? path.resolve(gitDirResult.stdout.trim())
        : path.join(cwd, '.git')
    const operation = await this.detectOperationFromDir(gitDir)
    const files = parsed.files
    const stagedCount = files.filter((file) => file.staged).length
    const unstagedCount = files.filter((file) => file.unstaged).length
    const conflictedCount = files.filter((file) => file.conflicted).length

    let repoRoot: string
    try {
      repoRoot = await realpath(cwd)
    } catch {
      repoRoot = path.resolve(cwd)
    }

    return {
      isRepo: true,
      nestedRepo: false,
      repoRoot,
      message: null,
      branch: parsed.branch,
      detached: parsed.detached || (parsed.headHash !== null && parsed.branch === null),
      headHash: parsed.headHash,
      hasCommits: parsed.hasCommits,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      operation,
      files,
      clean: files.length === 0,
      stagedCount,
      unstagedCount,
      conflictedCount
    }
  }

  private async detectOperationFromDir(
    gitDir: string
  ): Promise<GitOperationState> {
    let entries: string[]
    try {
      entries = await readdir(gitDir)
    } catch {
      return null
    }
    const names = new Set(entries)
    if (names.has('MERGE_HEAD')) return 'merge'
    if (names.has('rebase-merge') || names.has('rebase-apply')) return 'rebase'
    if (names.has('CHERRY_PICK_HEAD')) return 'cherry-pick'
    if (names.has('REVERT_HEAD')) return 'revert'
    if (names.has('BISECT_LOG')) return 'bisect'
    return null
  }

  private async readRawRemotes(cwd: string): Promise<RawRemote[]> {
    const result = await this.runGit(cwd, ['remote', '-v'])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('list remotes', result))
    }
    if (result.stdoutTruncated) {
      throw new Error(
        'Git remote listing output was too large to read completely.'
      )
    }
    return parseRemotesVerbose(result.stdout)
  }

  private toRemoteInfo(remote: RawRemote): GitRemoteInfo {
    return {
      name: remote.name,
      fetchUrl: sanitizeRemoteUrl(remote.fetchUrl),
      pushUrl: sanitizeRemoteUrl(remote.pushUrl)
    }
  }

  private findGitHubRepo(remotes: RawRemote[]): GitHubRepoInfo | null {
    const candidates = remotes
      .map((remote) => {
        const parsed =
          parseGitHubRemoteUrl(remote.pushUrl) ??
          parseGitHubRemoteUrl(remote.fetchUrl)
        return parsed ? { remote, parsed } : null
      })
      .filter((candidate): candidate is { remote: RawRemote; parsed: NonNullable<ReturnType<typeof parseGitHubRemoteUrl>> } => candidate !== null)
    if (candidates.length === 0) {
      return null
    }
    const chosen =
      candidates.find((candidate) => candidate.remote.name === 'origin') ?? candidates[0]
    return {
      remoteName: chosen.remote.name,
      owner: chosen.parsed.owner,
      name: chosen.parsed.name,
      slug: chosen.parsed.slug,
      webUrl: chosen.parsed.webUrl,
      fetchUrl: sanitizeRemoteUrl(chosen.remote.fetchUrl),
      pushUrl: sanitizeRemoteUrl(chosen.remote.pushUrl)
    }
  }

  private async validateBranchName(cwd: string, rawName: unknown): Promise<string> {
    if (typeof rawName !== 'string') {
      throw new Error('Branch name must be a string.')
    }
    const name = rawName.trim()
    if (!name) {
      throw new Error('Branch name is required.')
    }
    if (name.length > 200) {
      throw new Error('Branch name is too long (max 200 characters).')
    }
    if (
      name === 'HEAD' ||
      name.startsWith('-') ||
      /[\0-\x20~^:?*[\\\]]/.test(name) ||
      name.includes('..') ||
      name.includes('@{') ||
      name.endsWith('.') ||
      name.endsWith('/') ||
      name.includes('//')
    ) {
      throw new Error(`Invalid branch name: ${name}`)
    }
    const result = await this.runGit(cwd, ['check-ref-format', '--branch', name])
    if (result.code !== 0) {
      throw new Error(`Invalid branch name: ${name}`)
    }
    return name
  }

  private async validateRemoteName(cwd: string, rawName: unknown): Promise<string> {
    if (typeof rawName !== 'string') {
      throw new Error('Remote name must be a string.')
    }
    const name = rawName.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name.endsWith('.lock')) {
      throw new Error(
        'Remote name must start with a letter or number and contain only letters, numbers, dots, dashes, or underscores.'
      )
    }
    const format = await this.runGit(cwd, [
      'check-ref-format',
      `refs/remotes/${name}/probe`
    ])
    if (format.code !== 0) {
      throw new Error(`Invalid remote name: ${name}`)
    }
    return name
  }

  private validateRemoteUrl(rawUrl: unknown): string {
    if (typeof rawUrl !== 'string') {
      throw new Error('Remote URL must be a string.')
    }
    const url = rawUrl.trim()
    if (!url || url.length > 2048) {
      throw new Error('Remote URL is required (max 2048 characters).')
    }
    if (/[\0\r\n]/.test(url) || url.startsWith('-')) {
      throw new Error('Remote URL is invalid.')
    }
    const firstSlash = url.indexOf('/')
    const beforeFirstSlash = firstSlash >= 0 ? url.slice(0, firstSlash) : url
    if (beforeFirstSlash.includes('::')) {
      throw new Error(
        'Remote URL is invalid: Git remote helpers (including ext:: and fd:: URLs) are not allowed.'
      )
    }
    if (/^(https?|ssh|git|file):\/\//i.test(url)) {
      if (/\s/.test(url)) {
        throw new Error('Remote URL cannot contain whitespace.')
      }
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new Error('Remote URL is invalid.')
      }
      if (
        parsed.hostname.startsWith('-') ||
        parsed.username.startsWith('-')
      ) {
        throw new Error(
          'Remote URL is invalid: hostnames and usernames cannot start with "-".'
        )
      }
      if (parsed.protocol === 'file:') {
        const host = parsed.hostname.toLowerCase()
        if (host && host !== 'localhost') {
          throw new Error(
            'Remote URL must not use a UNC or remote-host file URL.'
          )
        }
        if (/^(\\\\|\/\/)/.test(url)) {
          throw new Error('Remote URL must not be a UNC network path.')
        }
      } else if (!parsed.hostname) {
        throw new Error('Remote URL must include a hostname.')
      }
      return url
    }
    if (/^[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s]+$/.test(url)) {
      return url
    }
    if (/^[^/\s]*@[^/\s]*:/.test(url)) {
      throw new Error(
        'Remote URL is invalid. SCP-style addresses must look like git@host:owner/repo.git.'
      )
    }
    if (/^(\\\\|\/\/)/.test(url)) {
      throw new Error('Remote URL must not be a UNC network path.')
    }
    if (path.isAbsolute(url)) {
      return url
    }
    throw new Error(
      'Remote URL must be an http(s), ssh, git, or file URL, an scp-style address, or an absolute path.'
    )
  }

  private validateRemoteUrlForUse(rawUrl: unknown): string {
    const url = this.validateRemoteUrl(rawUrl)
    if (/^https?:\/\//i.test(url)) {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new Error('Remote URL is invalid.')
      }
      if (parsed.username || parsed.password) {
        throw new Error(
          'Remote URLs must not contain embedded usernames or passwords. Authenticate with Git Credential Manager or run "gh auth setup-git" instead of storing credentials in .git/config.'
        )
      }
    }
    return url
  }

  private async validateExistingRemote(cwd: string, rawRemote: unknown): Promise<string> {
    const name = await this.validateRemoteName(cwd, rawRemote)
    const remotes = await this.readRawRemotes(cwd)
    if (!remotes.some((remote) => remote.name === name)) {
      throw new Error(`Remote not found: ${name}`)
    }
    return name
  }
}
