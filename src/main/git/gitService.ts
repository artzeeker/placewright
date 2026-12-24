import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  type GitBranchInfo,
  type GitBranchesResult,
  type GitBinaryStatus,
  type GitCommitDetail,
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
  type ExecOptions,
  type ExecResult
} from './gitRunner'
import {
  normalizeProjectPathForComparison,
  parseCommitLog,
  parseGitHubRemoteUrl,
  parsePorcelainStatusV2,
  parseRefListing,
  parseRemotesVerbose,
  sanitizeRemoteUrl,
  type RawRemote
} from './gitParsers'

export interface GitServiceOptions {
  projectService: ProjectService
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  gitPath?: string | null
  ghPath?: string | null
}

const LOG_FORMAT =
  '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1e'
const REF_LIST_FORMAT = '%(refname)%09%(objectname)%09%(*objectname)%09%(HEAD)'
const GIT_NOT_FOUND_MESSAGE =
  'Git was not found. Install Git for Windows and ensure git.exe is on PATH or in the default install folder.'
const GH_NOT_FOUND_MESSAGE =
  'GitHub CLI (gh) was not found. Install GitHub CLI and run "gh auth login" in a terminal to enable GitHub actions.'
const COMMIT_HASH_PATTERN = /^[0-9a-fA-F]{4,64}$/
const OPERATION_LABEL: Record<Exclude<GitOperationState, null>, string> = {
  merge: 'merge',
  rebase: 'rebase',
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
  bisect: 'bisect'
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
    .replace(/\/\/[^/\s:@]+(?::[^/\s@]*)?@/g, '//***@')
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
  let message = raw || `Git ${action} failed${result.code !== null ? ` (exit ${result.code})` : ''}.`
  let guidance = ''

  if (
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
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 1000) {
    throw new Error('Select at least one changed file.')
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const candidate of paths) {
    if (
      typeof candidate !== 'string' ||
      candidate.length === 0 ||
      candidate.length > 4096 ||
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

function refSort(left: GitCommitRef, right: GitCommitRef): number {
  const rank = (ref: GitCommitRef): number =>
    ref.kind === 'branch' ? (ref.current ? 0 : 1) : ref.kind === 'tag' ? 2 : 3
  const difference = rank(left) - rank(right)
  return difference !== 0 ? difference : left.name.localeCompare(right.name)
}

export class GitService {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly gitPath: string | null
  private readonly ghPath: string | null
  private gitBinaryStatus: Promise<GitBinaryStatus> | null = null

  constructor(
    private readonly options: GitServiceOptions
  ) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.gitPath = resolveGitExecutable(this.env, this.platform, options.gitPath)
    this.ghPath = resolveGhExecutable(this.env, this.platform, options.ghPath)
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
  }

  async stagePaths(projectId: string, rawPaths: unknown): Promise<GitStatusResult> {
    const project = await this.requireRepo(projectId)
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
      if (entry.originalPath) {
        expanded.add(entry.originalPath)
      }
    }

    const result = await this.runGit(
      project.path,
      ['add', '--', ...expanded],
      { envExtra: { GIT_LITERAL_PATHSPECS: '1' } }
    )
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('stage', result))
    }
    return this.statusResult(project)
  }

  async unstagePaths(projectId: string, rawPaths: unknown): Promise<GitStatusResult> {
    const project = await this.requireRepo(projectId)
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
      if (entry.originalPath) {
        expanded.add(entry.originalPath)
      }
    }

    const args = before.hasCommits
      ? ['restore', '--staged', '--', ...expanded]
      : ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...expanded]
    const result = await this.runGit(project.path, args, {
      envExtra: { GIT_LITERAL_PATHSPECS: '1' }
    })
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('unstage', result))
    }
    return this.statusResult(project)
  }

  async commit(projectId: string, rawMessage: unknown): Promise<GitStatusResult> {
    const project = await this.requireRepo(projectId)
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

    const before = await this.readStatus(project)
    if (before.conflictedCount > 0) {
      throw new Error('Resolve all conflicts and stage the resolved files before committing.')
    }
    if (before.stagedCount === 0) {
      throw new Error('No staged changes to commit. Stage files first.')
    }

    const result = await this.runGit(
      project.path,
      ['commit', '-F', '-'],
      { input: `${message}\n`, timeoutMs: 60_000 }
    )
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('commit', result))
    }
    return this.statusResult(project)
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
      `--format=${LOG_FORMAT}`,
      fullHash
    ])
    if (logResult.code !== 0) {
      throw new Error(formatGitFailure('show commit', logResult))
    }
    const record = parseCommitLog(logResult.stdout)[0]
    if (!record) {
      throw new Error('Commit not found.')
    }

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

    const bodyResult = await this.runGit(project.path, [
      'show',
      '-s',
      '--format=%B',
      fullHash
    ])
    const patchResult = await this.runGit(
      project.path,
      [
        'show',
        '--format=',
        '--no-ext-diff',
        '--no-color',
        '--stat',
        '--patch',
        '--find-renames',
        fullHash
      ],
      { maxOutputChars: 200_000, timeoutMs: 30_000 }
    )
    if (patchResult.timedOut || patchResult.code !== 0) {
      throw new Error(formatGitFailure('show commit', patchResult))
    }

    return {
      commit: { ...record, refs },
      body: bodyResult.code === 0 ? bodyResult.stdout.replace(/\r\n/g, '\n').trim() : '',
      patch: patchResult.stdout.replace(/\r\n/g, '\n'),
      truncated: patchResult.outputTruncated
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
    const project = await this.requireRepo(projectId)
    const name = await this.validateBranchName(project.path, rawName)
    const args =
      switchTo === true
        ? ['switch', '-c', name]
        : ['branch', name]
    const result = await this.runGit(project.path, args)
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('create branch', result))
    }
    return this.statusResult(project)
  }

  async switchBranch(projectId: string, rawName: unknown): Promise<GitStatusResult> {
    const project = await this.requireRepo(projectId)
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
    const result = await this.runGit(project.path, ['switch', name])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('switch branch', result))
    }
    return this.statusResult(project)
  }

  async deleteBranch(projectId: string, rawName: unknown): Promise<GitStatusResult> {
    const project = await this.requireRepo(projectId)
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
    const project = await this.requireRepo(projectId)
    const name = await this.validateRemoteName(project.path, rawName)
    const url = this.validateRemoteUrl(rawUrl)
    const current = await this.readRawRemotes(project.path)
    if (current.some((remote) => remote.name === name)) {
      throw new Error(`Remote already exists: ${name}`)
    }
    const result = await this.runGit(project.path, ['remote', 'add', name, url])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('add remote', result))
    }
    const updated = await this.readRawRemotes(project.path)
    return { remotes: updated.map((remote) => this.toRemoteInfo(remote)) }
  }

  async removeRemote(projectId: string, rawName: unknown): Promise<GitRemotesResult> {
    const project = await this.requireRepo(projectId)
    const name = await this.validateRemoteName(project.path, rawName)
    const current = await this.readRawRemotes(project.path)
    if (!current.some((remote) => remote.name === name)) {
      throw new Error(`Remote not found: ${name}`)
    }
    const result = await this.runGit(project.path, ['remote', 'remove', name])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('remove remote', result))
    }
    const updated = await this.readRawRemotes(project.path)
    return { remotes: updated.map((remote) => this.toRemoteInfo(remote)) }
  }

  async fetch(projectId: string, rawRemote: unknown): Promise<GitOperationResult> {
    const project = await this.requireRepo(projectId)
    const remote = await this.validateExistingRemote(project.path, rawRemote)
    const result = await this.runGit(project.path, ['fetch', remote], {
      timeoutMs: 120_000,
      maxOutputChars: 200_000
    })
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('fetch', result))
    }
    return { status: await this.statusResult(project), output: summarizeOutput(result) }
  }

  async pull(projectId: string): Promise<GitOperationResult> {
    const project = await this.requireRepo(projectId)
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
    const result = await this.runGit(project.path, ['pull', '--ff-only'], {
      timeoutMs: 120_000,
      maxOutputChars: 200_000
    })
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('pull', result))
    }
    return { status: await this.statusResult(project), output: summarizeOutput(result) }
  }

  async push(
    projectId: string,
    rawRemote: unknown,
    rawBranch: unknown
  ): Promise<GitOperationResult> {
    const project = await this.requireRepo(projectId)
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
    const result = await this.runGit(
      project.path,
      ['push', '--set-upstream', remote, branch],
      { timeoutMs: 120_000, maxOutputChars: 200_000 }
    )
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('push', result))
    }
    return { status: await this.statusResult(project), output: summarizeOutput(result) }
  }

  async getGitHubStatus(projectId: string): Promise<GitHubStatusResult> {
    const project = this.requireProject(projectId)
    const [gitStatus, gh] = await Promise.all([
      this.getStatus(projectId),
      this.getGhStatus()
    ])
    if (!gitStatus.status.isRepo) {
      return {
        gh,
        repo: null,
        message: gitStatus.status.message ?? 'Open a Git repository to connect GitHub.'
      }
    }
    if (!gitStatus.git.available) {
      return {
        gh,
        repo: null,
        message: gitStatus.git.message ?? GIT_NOT_FOUND_MESSAGE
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
    input: GitHubPullRequestInput = {}
  ): Promise<GitHubPullRequestResult> {
    const project = await this.requireRepo(projectId)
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

    const status = await this.readStatus(project)
    if (!status.hasCommits) {
      throw new Error('Make a commit before creating a pull request.')
    }
    if (status.detached || !status.branch) {
      throw new Error('Switch to a local feature branch before creating a pull request.')
    }
    const branch = status.branch

    const repoView = await this.runGh(
      project.path,
      ['repo', 'view', repo.slug, '--json', 'defaultBranchRef,nameWithOwner,url'],
      { timeoutMs: 30_000 }
    )
    if (repoView.code !== 0) {
      throw new Error(formatGhFailure('view repository', repoView))
    }
    let defaultBranch: string
    try {
      const parsed = JSON.parse(repoView.stdout) as {
        defaultBranchRef?: { name?: string }
      }
      if (!parsed.defaultBranchRef?.name) {
        throw new Error('missing default branch')
      }
      defaultBranch = parsed.defaultBranchRef.name
    } catch {
      throw new Error('GitHub CLI returned an unexpected repository response.')
    }

    const base = input.base?.trim()
      ? await this.validateBranchName(project.path, input.base)
      : defaultBranch
    if (branch === base || branch === defaultBranch) {
      throw new Error(
        `You are on the base branch "${branch}". Create and switch to a feature branch before creating a pull request.`
      )
    }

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
      return {
        created: false,
        url: first.url,
        number: typeof first.number === 'number' ? first.number : null,
        title: typeof first.title === 'string' ? first.title : null,
        branch,
        base: typeof first.baseRefName === 'string' ? first.baseRefName : base,
        status: await this.statusResult(project)
      }
    }

    const pushResult = await this.runGit(
      project.path,
      ['push', '--set-upstream', repo.remoteName, branch],
      { timeoutMs: 120_000, maxOutputChars: 200_000 }
    )
    if (pushResult.timedOut || pushResult.code !== 0) {
      throw new Error(formatGitFailure('push branch before creating pull request', pushResult))
    }

    const createResult = await this.runGh(
      project.path,
      [
        'pr',
        'create',
        '--repo',
        repo.slug,
        '--base',
        base,
        '--head',
        branch,
        '--fill'
      ],
      { timeoutMs: 120_000 }
    )
    if (createResult.code !== 0) {
      throw new Error(formatGhFailure('create pull request', createResult))
    }
    const text = `${createResult.stdout}\n${createResult.stderr}`
    const urlMatch = /https:\/\/github\.com\/[^\s]+\/pull\/(\d+)/i.exec(text)
    if (!urlMatch) {
      throw new Error('GitHub CLI did not return a pull request URL.')
    }
    return {
      created: true,
      url: urlMatch[0],
      number: Number(urlMatch[1]),
      title: null,
      branch,
      base,
      status: await this.statusResult(project)
    }
  }

  async publishRepository(
    projectId: string,
    rawInput: GitHubPublishInput
  ): Promise<GitHubPublishResult> {
    const project = await this.requireRepo(projectId)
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
    const result = await this.runGh(project.path, args, { timeoutMs: 120_000 })
    if (result.code !== 0) {
      throw new Error(formatGhFailure('create repository', result))
    }

    const text = `${result.stdout}\n${result.stderr}`
    const urlMatch = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.exec(text)
    const rawAfter = await this.readRawRemotes(project.path).catch(() => [])
    const remoteRepo = this.findGitHubRepo(rawAfter)
    const url = urlMatch?.[0] ?? remoteRepo?.webUrl ?? null
    if (!url) {
      throw new Error(
        'The repository was created, but no GitHub remote URL was found. Refresh the Git panel.'
      )
    }
    return {
      url,
      repository:
        remoteRepo?.slug ?? url.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, ''),
      status: await this.statusResult(project)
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

  private async getGitBinaryStatus(): Promise<GitBinaryStatus> {
    if (!this.gitBinaryStatus) {
      this.gitBinaryStatus = this.computeGitBinaryStatus()
    }
    return this.gitBinaryStatus
  }

  private async computeGitBinaryStatus(): Promise<GitBinaryStatus> {
    if (!this.gitPath) {
      return {
        available: false,
        version: null,
        path: null,
        message: GIT_NOT_FOUND_MESSAGE
      }
    }
    const result = await execFileCapture(this.gitPath, ['--version'], {
      env: this.env,
      timeoutMs: 5000
    })
    if (result.code !== 0) {
      return {
        available: false,
        version: null,
        path: this.gitPath,
        message: 'Git was found but could not be executed. Check your Git installation.'
      }
    }
    const match = /git version\s+(\S+)/i.exec(result.stdout.trim())
    return {
      available: true,
      version: match?.[1] ?? result.stdout.trim().slice(0, 80),
      path: this.gitPath,
      message: null
    }
  }

  private ghEnvironment(): NodeJS.ProcessEnv {
    return {
      ...this.env,
      GH_PAGER: 'cat',
      GH_PROMPT_DISABLED: '1',
      NO_COLOR: '1',
      GIT_TERMINAL_PROMPT: '0'
    }
  }

  private async getGhStatus(): Promise<GitHubCliStatus> {
    if (!this.ghPath) {
      return {
        available: false,
        version: null,
        authenticated: false,
        account: null,
        host: null,
        message: GH_NOT_FOUND_MESSAGE
      }
    }
    const versionResult = await execFileCapture(this.ghPath, ['--version'], {
      env: this.ghEnvironment(),
      timeoutMs: 8000
    })
    if (versionResult.code !== 0) {
      return {
        available: false,
        version: null,
        authenticated: false,
        account: null,
        host: null,
        message: 'GitHub CLI was found but could not be executed. Check your gh installation.'
      }
    }
    const versionMatch = /gh version\s+(\S+)/i.exec(versionResult.stdout.trim())
    const authResult = await execFileCapture(this.ghPath, ['auth', 'status'], {
      env: this.ghEnvironment(),
      timeoutMs: 10_000
    })
    if (authResult.timedOut) {
      return {
        available: true,
        version: versionMatch?.[1] ?? null,
        authenticated: false,
        account: null,
        host: null,
        message: 'Checking GitHub CLI authentication timed out. Run "gh auth status" in a terminal.'
      }
    }
    if (authResult.code !== 0) {
      return {
        available: true,
        version: versionMatch?.[1] ?? null,
        authenticated: false,
        account: null,
        host: null,
        message:
          'GitHub CLI is not signed in. Run "gh auth login" in a terminal, then click Refresh.'
      }
    }
    const authText = `${authResult.stdout}\n${authResult.stderr}`
    const authMatch = /Logged in to ([^\s]+) account ([^\s]+)/i.exec(authText)
    return {
      available: true,
      version: versionMatch?.[1] ?? null,
      authenticated: true,
      account: authMatch?.[2] ?? null,
      host: authMatch?.[1] ?? 'github.com',
      message: null
    }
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
    if (!this.gitPath) {
      throw new Error(GIT_NOT_FOUND_MESSAGE)
    }
    const env: NodeJS.ProcessEnv = {
      ...this.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
      LANG: 'C',
      ...options.envExtra
    }
    return execFileCapture(
      this.gitPath,
      ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args],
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
    options: { timeoutMs?: number } = {}
  ): Promise<ExecResult> {
    if (!this.ghPath) {
      throw new Error(GH_NOT_FOUND_MESSAGE)
    }
    return execFileCapture(this.ghPath, args, {
      cwd,
      env: this.ghEnvironment(),
      timeoutMs: options.timeoutMs ?? 120_000,
      maxOutputChars: 500_000
    })
  }

  private async inspectRoot(project: Project): Promise<{
    ok: boolean
    nested: boolean
    root: string | null
    message: string | null
  }> {
    if (!this.gitPath) {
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
    const parsed = parsePorcelainStatusV2(statusResult.stdout)
    const gitDir =
      gitDirResult.code === 0 && gitDirResult.stdout.trim()
        ? path.resolve(gitDirResult.stdout.trim())
        : path.join(cwd, '.git')
    const operation = this.detectOperationFromDir(gitDir)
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

  private detectOperationFromDir(gitDir: string): GitOperationState {
    const exists = (name: string): boolean => existsSync(path.join(gitDir, name))
    if (exists('MERGE_HEAD')) return 'merge'
    if (exists('rebase-merge') || exists('rebase-apply')) return 'rebase'
    if (exists('CHERRY_PICK_HEAD')) return 'cherry-pick'
    if (exists('REVERT_HEAD')) return 'revert'
    if (exists('BISECT_LOG')) return 'bisect'
    return null
  }

  private async readRawRemotes(cwd: string): Promise<RawRemote[]> {
    const result = await this.runGit(cwd, ['remote', '-v'])
    if (result.timedOut || result.code !== 0) {
      throw new Error(formatGitFailure('list remotes', result))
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
    if (
      /^(https?|ssh|git|file):\/\//i.test(url) ||
      /^[^@\s]+@[^:\s]+:.+/.test(url)
    ) {
      if (/\s/.test(url)) {
        throw new Error('Remote URL cannot contain whitespace.')
      }
      return url
    }
    if (path.isAbsolute(url)) {
      return url
    }
    throw new Error(
      'Remote URL must be an http(s), ssh, git, or file URL, an scp-style address, or an absolute path.'
    )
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
