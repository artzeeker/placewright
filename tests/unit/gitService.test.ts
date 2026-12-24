import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { GitService } from '../../src/main/git/gitService'
import { ProjectService } from '../../src/main/projects/projectService'

vi.setConfig({ testTimeout: 30_000 })

function rawGit(
  cwd: string,
  args: string[],
  options: { input?: string; env?: NodeJS.ProcessEnv } = {}
): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    input: options.input,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }
  })
}

function fakeGitHubEnv(
  root: string,
  flags: Record<string, string> = {}
): { env: NodeJS.ProcessEnv; ghPath: string; logPath: string } {
  const logPath = path.join(root, `fake-gh-${Math.random().toString(16).slice(2)}.log`)
  const scriptPath = path.join(root, 'fake-gh.mjs')
  const launcher =
    process.platform === 'win32'
      ? path.join(root, 'fake-gh.cmd')
      : path.join(root, 'fake-gh.sh')
  const body = `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
const log = process.env.FAKE_GH_LOG
if (log) appendFileSync(log, JSON.stringify(args) + '\\n')
if (args[0] === '--version') { console.log('gh version 2.99.0 (2026-fake)'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') {
  if (process.env.FAKE_GH_AUTH === '0') {
    console.error('github.com\\n  X You are not logged into any GitHub hosts. To log in, run: gh auth login')
    process.exit(1)
  }
  console.log('github.com\\n  ✓ Logged in to github.com account testuser (keyring)')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'view') {
  if (process.env.FAKE_GH_REPO_VIEW_ERROR) {
    console.error(process.env.FAKE_GH_REPO_VIEW_ERROR)
    process.exit(1)
  }
  console.log(JSON.stringify({
    defaultBranchRef: { name: process.env.FAKE_GH_DEFAULT_BRANCH || 'main' },
    nameWithOwner: 'owner/repo',
    url: 'https://github.com/owner/repo'
  }))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'list') {
  console.log(process.env.FAKE_GH_EXISTING_PR || '[]')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'create') {
  if (process.env.FAKE_GH_PR_ERROR) {
    console.error(process.env.FAKE_GH_PR_ERROR)
    process.exit(1)
  }
  console.log('https://github.com/owner/repo/pull/42')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'create') {
  if (process.env.FAKE_GH_CREATE_ERROR) {
    console.error(process.env.FAKE_GH_CREATE_ERROR)
    process.exit(1)
  }
  console.log('https://github.com/testuser/demo-fake')
  process.exit(0)
}
console.error('unexpected gh args: ' + args.join(' '))
process.exit(1)
`
  writeFileSync(scriptPath, body)
  if (process.platform === 'win32') {
    writeFileSync(
      launcher,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
    )
  } else {
    writeFileSync(
      launcher,
      `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`
    )
    execFileSync('chmod', ['+x', launcher])
  }
  return {
    env: { ...process.env, FAKE_GH_LOG: logPath, ...flags },
    ghPath: launcher,
    logPath
  }
}

describe('GitService', () => {
  let tempRoot: string
  let projectDir: string
  let database: AppDatabase
  let projectService: ProjectService
  let service: GitService
  let projectId: string

  function writeProjectFile(relativePath: string, content: string): void {
    const full = path.join(projectDir, ...relativePath.split('/'))
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }

  function createRepo(branch = 'main'): void {
    rawGit(projectDir, ['init', '-b', branch])
    rawGit(projectDir, ['config', 'user.name', 'Test User'])
    rawGit(projectDir, ['config', 'user.email', 'test@example.com'])
  }

  function commitAll(message: string): string {
    rawGit(projectDir, ['add', '-A'])
    rawGit(projectDir, ['commit', '-m', message])
    return rawGit(projectDir, ['rev-parse', 'HEAD']).trim()
  }

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-git-test-'))
    projectDir = path.join(tempRoot, 'Git Project')
    mkdirSync(projectDir, { recursive: true })
    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    projectService = new ProjectService(new ProjectRepository(database.connection))
    projectId = projectService.register(projectDir).id
    service = new GitService({ projectService })
  })

  afterEach(() => {
    try {
      database.close()
    } catch {
      // Already closed.
    }
    try {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows can briefly lock Git object files; temp folders are ephemeral.
    }
  })

  it('reports a non-repository accurately and initializes one on request', async () => {
    const before = await service.getStatus(projectId)
    expect(before.git.available).toBe(true)
    expect(before.status.isRepo).toBe(false)
    expect(before.status.message).toMatch(/not a Git repository/i)

    const after = await service.init(projectId)
    expect(after.status.isRepo).toBe(true)
    expect(after.status.hasCommits).toBe(false)
    expect(after.status.clean).toBe(true)
    expect(after.status.branch).toBeTruthy()

    const history = await service.getHistory(projectId)
    expect(history.commits).toEqual([])
    expect(history.hasMore).toBe(false)
  })

  it('stages and unstages files, then commits staged changes including Unicode paths and multiline messages', async () => {
    createRepo()
    writeProjectFile('src/hello.luau', 'print("hello")\n')
    writeProjectFile('เกม/บันทึก.txt', 'สวัสดี\n')

    const untracked = await service.getStatus(projectId)
    expect(untracked.status.isRepo).toBe(true)
    expect(untracked.status.files.every((file) => file.status === 'untracked')).toBe(true)
    expect(untracked.status.stagedCount).toBe(0)

    const stagedOne = await service.stagePaths(projectId, ['src/hello.luau'])
    expect(stagedOne.status.stagedCount).toBe(1)
    expect(stagedOne.status.files.find((file) => file.path === 'src/hello.luau')).toMatchObject({
      status: 'added',
      staged: true,
      unstaged: false
    })

    const unstaged = await service.unstagePaths(projectId, ['src/hello.luau'])
    expect(unstaged.status.stagedCount).toBe(0)
    expect(
      unstaged.status.files.find((file) => file.path === 'src/hello.luau')?.status
    ).toBe('untracked')

    await service.stagePaths(projectId, ['src/hello.luau', 'เกม/บันทึก.txt'])
    await expect(service.commit(projectId, '   ')).rejects.toThrow(/required/i)

    const committed = await service.commit(projectId, 'Add starter files\n\nIncludes Thai path')
    expect(committed.status.clean).toBe(true)
    expect(committed.status.hasCommits).toBe(true)
    expect(committed.status.headHash).toMatch(/^[0-9a-f]{40}$/)

    const history = await service.getHistory(projectId)
    expect(history.commits).toHaveLength(1)
    expect(history.commits[0]).toMatchObject({
      subject: 'Add starter files',
      authorName: 'Test User',
      authorEmail: 'test@example.com'
    })
    expect(history.commits[0].refs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'main', kind: 'branch', current: true })
      ])
    )

    const detail = await service.getCommitDetail(projectId, history.commits[0].hash)
    expect(detail.body).toBe('Add starter files\n\nIncludes Thai path')
    expect(detail.patch).toContain('src/hello.luau')
    expect(detail.patch).toContain('เกม/บันทึก.txt')
    expect(detail.truncated).toBe(false)
  })

  it('unstages staged files before the first commit', async () => {
    createRepo()
    writeProjectFile('first.txt', 'hello\n')
    await service.stagePaths(projectId, ['first.txt'])
    const before = await service.getStatus(projectId)
    expect(before.status.hasCommits).toBe(false)
    expect(before.status.stagedCount).toBe(1)

    const after = await service.unstagePaths(projectId, ['first.txt'])
    expect(after.status.stagedCount).toBe(0)
    expect(after.status.files[0]).toMatchObject({
      path: 'first.txt',
      status: 'untracked',
      staged: false
    })
  })

  it('creates, switches, lists, and safely deletes branches while rejecting invalid names', async () => {
    createRepo()
    writeProjectFile('a.txt', 'a\n')
    commitAll('Initial')

    await expect(service.createBranch(projectId, '-bad', true)).rejects.toThrow(/invalid/i)
    await expect(service.createBranch(projectId, 'bad name', true)).rejects.toThrow(/invalid/i)
    await expect(service.createBranch(projectId, '..', true)).rejects.toThrow(/invalid/i)
    await expect(service.createBranch(projectId, 'HEAD', true)).rejects.toThrow(/invalid/i)

    const created = await service.createBranch(projectId, 'feature/demo', true)
    expect(created.status.branch).toBe('feature/demo')

    const detached = await service.createBranch(projectId, 'side', false)
    expect(detached.status.branch).toBe('feature/demo')

    const branches = await service.getBranches(projectId)
    expect(branches.branches.map((branch) => [branch.name, branch.current])).toEqual(
      expect.arrayContaining([
        ['feature/demo', true],
        ['main', false],
        ['side', false]
      ])
    )

    await expect(service.deleteBranch(projectId, 'feature/demo')).rejects.toThrow(
      /currently checked out/i
    )
    const switched = await service.switchBranch(projectId, 'main')
    expect(switched.status.branch).toBe('main')

    const deletedSide = await service.deleteBranch(projectId, 'side')
    expect(deletedSide.status.branch).toBe('main')
    expect((await service.getBranches(projectId)).branches.some((b) => b.name === 'side')).toBe(
      false
    )

    // An unmerged branch must not be force-deleted.
    await service.switchBranch(projectId, 'feature/demo')
    writeProjectFile('feature.txt', 'feature\n')
    await service.stagePaths(projectId, ['feature.txt'])
    await service.commit(projectId, 'Feature commit')
    await service.switchBranch(projectId, 'main')
    await expect(service.deleteBranch(projectId, 'feature/demo')).rejects.toThrow(
      /not fully merged/i
    )
  })

  it('builds history with parent topology, refs, limit detection, and commit detail', async () => {
    createRepo()
    writeProjectFile('base.txt', 'base\n')
    const baseHash = commitAll('Base commit')

    await service.createBranch(projectId, 'feature', true)
    writeProjectFile('feature.txt', 'feature\n')
    const featureHash = commitAll('Feature commit')
    await service.switchBranch(projectId, 'main')
    writeProjectFile('main.txt', 'main\n')
    const mainHash = commitAll('Main commit')
    rawGit(projectDir, ['merge', '--no-ff', 'feature', '-m', 'Merge feature branch'])
    const mergeHash = rawGit(projectDir, ['rev-parse', 'HEAD']).trim()
    rawGit(projectDir, ['tag', 'v1.0'])

    const history = await service.getHistory(projectId, 10)
    expect(history.hasMore).toBe(false)
    const merge = history.commits.find((commit) => commit.hash === mergeHash)
    expect(merge?.parents.sort()).toEqual([mainHash, featureHash].sort())
    expect(merge?.refs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'main', kind: 'branch', current: true }),
        expect.objectContaining({ name: 'v1.0', kind: 'tag' })
      ])
    )
    expect(history.commits.some((commit) => commit.hash === baseHash)).toBe(true)

    const limited = await service.getHistory(projectId, 2)
    expect(limited.commits).toHaveLength(2)
    expect(limited.hasMore).toBe(true)

    const detail = await service.getCommitDetail(projectId, featureHash.slice(0, 8))
    expect(detail.commit.subject).toBe('Feature commit')
    expect(detail.patch).toContain('feature.txt')
    await expect(service.getCommitDetail(projectId, 'deadbeef')).rejects.toThrow(/not found/i)
    await expect(service.getCommitDetail(projectId, '--help')).rejects.toThrow(/invalid/i)
  })

  it('manages remotes, sanitizes credentials, pushes, fetches, and pulls fast-forward only', async () => {
    createRepo()
    writeProjectFile('readme.txt', 'v1\n')
    commitAll('Initial')

    const secretRemote = await service.addRemote(
      projectId,
      'origin',
      'https://user:super-secret@github.com/owner/repo.git'
    )
    expect(secretRemote.remotes[0].fetchUrl).toBe(
      'https://***@github.com/owner/repo.git'
    )
    expect(JSON.stringify(secretRemote)).not.toContain('super-secret')
    await expect(
      service.addRemote(projectId, 'origin', 'https://github.com/owner/other.git')
    ).rejects.toThrow(/already exists/i)
    await expect(
      service.addRemote(projectId, '-bad', 'https://github.com/owner/repo.git')
    ).rejects.toThrow(/remote name/i)
    await expect(service.addRemote(projectId, 'bad', '--upload-pack=evil')).rejects.toThrow(
      /remote URL/i
    )
    await service.removeRemote(projectId, 'origin')
    expect((await service.getRemotes(projectId)).remotes).toEqual([])

    const bareDir = path.join(tempRoot, 'origin.git')
    mkdirSync(bareDir)
    const barePath = path.join(bareDir, 'repo.git')
    rawGit(tempRoot, ['init', '--bare', barePath])
    expect(existsSync(barePath)).toBe(true)

    await service.addRemote(projectId, 'origin', barePath)
    const pushed = await service.push(projectId, 'origin', 'main')
    expect(pushed.status.status.upstream).toBe('origin/main')
    expect(pushed.status.status.ahead).toBe(0)
    expect(pushed.status.status.behind).toBe(0)

    const cloneDir = path.join(tempRoot, 'clone')
    rawGit(tempRoot, ['clone', barePath, cloneDir])
    rawGit(cloneDir, ['config', 'user.name', 'Other User'])
    rawGit(cloneDir, ['config', 'user.email', 'other@example.com'])
    writeFileSync(path.join(cloneDir, 'readme.txt'), 'v2 from remote\n')
    rawGit(cloneDir, ['add', '-A'])
    rawGit(cloneDir, ['commit', '-m', 'Remote update'])
    rawGit(cloneDir, ['push', 'origin', 'main'])

    const fetched = await service.fetch(projectId, 'origin')
    expect(fetched.status.status.behind).toBe(1)
    expect(fetched.status.status.ahead).toBe(0)

    const pulled = await service.pull(projectId)
    expect(pulled.status.status.behind).toBe(0)
    expect(readFileSync(path.join(projectDir, 'readme.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(
      'v2 from remote\n'
    )

    // Diverged history is refused with guidance instead of an unexpected merge.
    writeProjectFile('local.txt', 'local\n')
    await service.stagePaths(projectId, ['local.txt'])
    await service.commit(projectId, 'Local change')
    writeFileSync(path.join(cloneDir, 'readme.txt'), 'v3 from remote\n')
    rawGit(cloneDir, ['add', '-A'])
    rawGit(cloneDir, ['commit', '-m', 'Diverging remote update'])
    rawGit(cloneDir, ['push', 'origin', 'main'])
    await service.fetch(projectId, 'origin')
    await expect(service.pull(projectId)).rejects.toThrow(/fast-forward|diverged/i)
  })

  it('surfaces merge conflicts, blocks commit until resolution, and commits the resolved merge', async () => {
    createRepo()
    writeProjectFile('shared.txt', 'base\n')
    commitAll('Base')
    await service.createBranch(projectId, 'feature', true)
    writeFileSync(path.join(projectDir, 'shared.txt'), 'feature version\n')
    rawGit(projectDir, ['add', '-A'])
    rawGit(projectDir, ['commit', '-m', 'Feature changes shared.txt'])
    await service.switchBranch(projectId, 'main')
    writeFileSync(path.join(projectDir, 'shared.txt'), 'main version\n')
    rawGit(projectDir, ['add', '-A'])
    rawGit(projectDir, ['commit', '-m', 'Main changes shared.txt'])

    let mergeFailed = false
    try {
      rawGit(projectDir, ['merge', 'feature'])
    } catch {
      mergeFailed = true
    }
    expect(mergeFailed).toBe(true)

    const conflicted = await service.getStatus(projectId)
    expect(conflicted.status.operation).toBe('merge')
    expect(conflicted.status.conflictedCount).toBe(1)
    expect(conflicted.status.files.find((file) => file.path === 'shared.txt')).toMatchObject({
      status: 'conflicted',
      conflicted: true
    })
    await expect(service.commit(projectId, 'Resolve merge')).rejects.toThrow(/conflict/i)
    await expect(service.pull(projectId)).rejects.toThrow(/finish or abort the in-progress merge/i)

    writeFileSync(path.join(projectDir, 'shared.txt'), 'resolved version\n')
    const resolved = await service.stagePaths(projectId, ['shared.txt'])
    expect(resolved.status.conflictedCount).toBe(0)
    expect(resolved.status.operation).toBe('merge')
    expect(resolved.status.stagedCount).toBe(1)

    const committed = await service.commit(projectId, 'Merge feature into main')
    expect(committed.status.clean).toBe(true)
    expect(committed.status.operation).toBeNull()
    const history = await service.getHistory(projectId)
    expect(history.commits[0].parents).toHaveLength(2)
  })

  it('detects GitHub CLI status, GitHub remotes, URL validation, and pull request flow via CLI reuse', async () => {
    createRepo()
    writeProjectFile('app.txt', 'v1\n')
    commitAll('Initial')
    const barePath = path.join(tempRoot, 'github-local.git')
    rawGit(tempRoot, ['init', '--bare', barePath])
    rawGit(projectDir, [
      'config',
      `url.${barePath.replace(/\\/g, '/')}.pushInsteadOf`,
      'https://github.com/owner/repo.git'
    ])
    rawGit(projectDir, ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'])

    const fake = fakeGitHubEnv(tempRoot)
    service = new GitService({
      projectService,
      env: fake.env,
      ghPath: fake.ghPath
    })

    const status = await service.getGitHubStatus(projectId)
    expect(status.gh).toMatchObject({
      available: true,
      authenticated: true,
      version: '2.99.0',
      account: 'testuser',
      host: 'github.com'
    })
    expect(status.repo).toMatchObject({
      slug: 'owner/repo',
      owner: 'owner',
      name: 'repo',
      webUrl: 'https://github.com/owner/repo',
      remoteName: 'origin'
    })
    expect(status.message).toBeNull()

    await expect(service.createPullRequest(projectId)).rejects.toThrow(/base branch/i)

    await service.createBranch(projectId, 'feature/demo', true)
    writeProjectFile('feature.txt', 'feature\n')
    await service.stagePaths(projectId, ['feature.txt'])
    await service.commit(projectId, 'Add feature for PR')

    const created = await service.createPullRequest(projectId)
    expect(created).toMatchObject({
      created: true,
      url: 'https://github.com/owner/repo/pull/42',
      number: 42,
      branch: 'feature/demo',
      base: 'main'
    })
    expect(created.status.status.upstream).toBe('origin/feature/demo')
    const logged = readFileSync(fake.logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])
    expect(logged).toContainEqual([
      'pr',
      'create',
      '--repo',
      'owner/repo',
      '--base',
      'main',
      '--head',
      'feature/demo',
      '--fill'
    ])

    const existingFake = fakeGitHubEnv(tempRoot, {
      FAKE_GH_EXISTING_PR: JSON.stringify([
        {
          number: 7,
          url: 'https://github.com/owner/repo/pull/7',
          title: 'Existing PR',
          baseRefName: 'main',
          headRefName: 'feature/demo'
        }
      ])
    })
    const existingService = new GitService({
      projectService,
      env: existingFake.env,
      ghPath: existingFake.ghPath
    })
    const existing = await existingService.createPullRequest(projectId)
    expect(existing).toMatchObject({
      created: false,
      url: 'https://github.com/owner/repo/pull/7',
      number: 7,
      title: 'Existing PR'
    })

    const unauthFake = fakeGitHubEnv(tempRoot, { FAKE_GH_AUTH: '0' })
    const unauthService = new GitService({
      projectService,
      env: unauthFake.env,
      ghPath: unauthFake.ghPath
    })
    const unauthStatus = await unauthService.getGitHubStatus(projectId)
    expect(unauthStatus.gh).toMatchObject({
      available: true,
      authenticated: false
    })
    expect(unauthStatus.gh.message).toMatch(/not signed in/i)
    await expect(unauthService.createPullRequest(projectId)).rejects.toThrow(/not signed in/i)

    expect(
      await service.resolveGitHubOpenUrl(
        projectId,
        'https://github.com/owner/repo/pull/42'
      )
    ).toBe('https://github.com/owner/repo/pull/42')
    await expect(
      service.resolveGitHubOpenUrl(projectId, 'https://github.com/other/repo/pull/1')
    ).rejects.toThrow(/must point to this project/i)
    await expect(
      service.resolveGitHubOpenUrl(projectId, 'https://example.com/owner/repo')
    ).rejects.toThrow(/github\.com/i)
  })

  it('publishes a repository without remotes through the GitHub CLI', async () => {
    createRepo()
    writeProjectFile('readme.txt', 'hello\n')
    commitAll('Initial')
    const fake = fakeGitHubEnv(tempRoot)
    service = new GitService({
      projectService,
      env: fake.env,
      ghPath: fake.ghPath
    })

    const result = await service.publishRepository(projectId, {
      name: 'demo-fake',
      visibility: 'private',
      description: 'Test repository'
    })
    expect(result).toMatchObject({
      url: 'https://github.com/testuser/demo-fake',
      repository: 'testuser/demo-fake'
    })
    const logged = readFileSync(fake.logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])
    expect(logged).toContainEqual([
      'repo',
      'create',
      'demo-fake',
      '--source',
      '.',
      '--remote',
      'origin',
      '--push',
      '--private',
      '--description=Test repository'
    ])

    await expect(
      service.publishRepository(projectId, {
        name: 'bad name',
        visibility: 'public'
      })
    ).rejects.toThrow(/repository name/i)
    await expect(
      service.publishRepository(projectId, {
        name: 'valid-name',
        visibility: 'internal' as never
      })
    ).rejects.toThrow(/visibility/i)
  })
})
