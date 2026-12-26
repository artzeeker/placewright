import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { GitService } from '../../src/main/git/gitService'
import {
  resolveGhExecutable,
  resolveGitExecutable
} from '../../src/main/git/gitRunner'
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
import { execFileSync } from 'node:child_process'
const args = process.argv.slice(2)
const log = process.env.FAKE_GH_LOG
if (log) appendFileSync(log, JSON.stringify(args) + '\\n')
if (args[0] === '--version') { console.log('gh version 2.99.0 (2026-fake)'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') {
  if (process.env.FAKE_GH_AUTH_LEGACY === '1') {
    if (args.includes('--hostname') || args.includes('--active')) {
      console.error('unknown flag: --active')
      process.exit(1)
    }
    console.log('github.com\\n  ✓ Logged in to github.com account otheruser (keyring)\\n  - Active account: false\\n  ✓ Logged in to github.com account testuser (keyring)\\n  - Active account: true')
    process.exit(0)
  }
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
  console.log(process.env.FAKE_GH_PR_URL || 'https://github.com/owner/repo/pull/42')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'create') {
  if (process.env.FAKE_GH_CREATE_ERROR) {
    console.error(process.env.FAKE_GH_CREATE_ERROR)
    process.exit(1)
  }
  const name = args[2]
  if (process.env.FAKE_GH_CREATE_ADD_REMOTE === '1') {
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/testuser/' + name + '.git'], { cwd: process.cwd(), stdio: 'ignore' })
  }
  console.log(process.env.FAKE_GH_CREATE_URL || ('https://github.com/testuser/' + name))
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
    const mergeDetail = await service.getCommitDetail(projectId, mergeHash)
    expect(mergeDetail.commit.parents).toHaveLength(2)
    expect(mergeDetail.body).toBe('Merge feature branch')
    expect(mergeDetail.patch).toContain('feature.txt')
    await expect(service.getCommitDetail(projectId, 'deadbeef')).rejects.toThrow(/not found/i)
    await expect(service.getCommitDetail(projectId, '--help')).rejects.toThrow(/invalid/i)
  })

  it('manages remotes, sanitizes credentials, pushes, fetches, and pulls fast-forward only', async () => {
    createRepo()
    writeProjectFile('readme.txt', 'v1\n')
    commitAll('Initial')

    const credentialError = await service
      .addRemote(projectId, 'origin', 'https://user:super-secret@github.com/owner/repo.git')
      .then(
        () => null,
        (error: unknown) => error
      )
    expect(credentialError).toBeInstanceOf(Error)
    expect((credentialError as Error).message).toMatch(
      /Git Credential Manager|gh auth setup-git/
    )
    expect((credentialError as Error).message).not.toContain('super-secret')

    for (const badUrl of [
      'ext::sh -c whoami',
      'fd::0',
      'file://server/share/repo.git',
      '\\\\server\\share\\repo.git',
      'ssh://-host/owner/repo.git',
      'ssh://-user@github.com/owner/repo.git',
      'git@-host:owner/repo.git',
      '-user@github.com:owner/repo.git',
      'user:pass@github.com:owner/repo.git',
      'https://-evil.example/owner/repo.git',
      '--upload-pack=evil'
    ]) {
      await expect(service.addRemote(projectId, 'origin', badUrl), badUrl).rejects.toThrow(
        /remote URL/i
      )
    }

    rawGit(projectDir, [
      'remote',
      'add',
      'leaky',
      'https://user:super-secret@github.com/owner/leaky.git'
    ])
    const sanitized = await service.getRemotes(projectId)
    expect(sanitized.remotes.find((remote) => remote.name === 'leaky')).toMatchObject({
      fetchUrl: 'https://***@github.com/owner/leaky.git',
      pushUrl: 'https://***@github.com/owner/leaky.git'
    })
    expect(JSON.stringify(sanitized)).not.toContain('super-secret')
    await service.removeRemote(projectId, 'leaky')

    const sshRemote = await service.addRemote(
      projectId,
      'ssh-origin',
      'ssh://git@github.com:22/owner/repo.git'
    )
    expect(sshRemote.remotes.map((remote) => remote.name)).toContain('ssh-origin')
    await service.removeRemote(projectId, 'ssh-origin')

    const added = await service.addRemote(
      projectId,
      'origin',
      'https://github.com/owner/repo.git'
    )
    expect(added.remotes).toEqual([
      {
        name: 'origin',
        fetchUrl: 'https://github.com/owner/repo.git',
        pushUrl: 'https://github.com/owner/repo.git'
      }
    ])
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
    rawGit(tempRoot, ['init', '--bare', '-b', 'main', barePath])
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
    rawGit(tempRoot, ['init', '--bare', '-b', 'main', barePath])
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

    const readGhLog = (): string[][] =>
      readFileSync(fake.logPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as string[])
    const getStatusSpy = vi.spyOn(service, 'getStatus')
    const cached = await service.getGitHubStatus(projectId)
    expect(cached.gh).toMatchObject({ authenticated: true, account: 'testuser' })
    expect(getStatusSpy).not.toHaveBeenCalled()
    getStatusSpy.mockRestore()
    expect(readGhLog().filter((args) => args[0] === 'auth')).toHaveLength(1)
    await service.getGitHubStatus(projectId, true)
    expect(readGhLog().filter((args) => args[0] === 'auth')).toHaveLength(2)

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
    for (const encodedTraversal of [
      'https://github.com/owner/repo/%2e%2e/other',
      'https://github.com/owner/repo/%2fother',
      'https://github.com/owner/repo/%5cother'
    ]) {
      await expect(
        service.resolveGitHubOpenUrl(projectId, encodedTraversal),
        encodedTraversal
      ).rejects.toThrow(/invalid/i)
    }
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

  it('prefers the configured GitHub remote URL and trims scraped URL punctuation when publishing', async () => {
    createRepo()
    writeProjectFile('readme.txt', 'hello\n')
    commitAll('Initial')
    const remoteFake = fakeGitHubEnv(tempRoot, {
      FAKE_GH_CREATE_ADD_REMOTE: '1',
      FAKE_GH_CREATE_URL: 'https://github.com/other/wrong'
    })
    service = new GitService({
      projectService,
      env: remoteFake.env,
      ghPath: remoteFake.ghPath
    })
    const withRemote = await service.publishRepository(projectId, {
      name: 'demo-fake',
      visibility: 'private'
    })
    expect(withRemote).toMatchObject({
      url: 'https://github.com/testuser/demo-fake',
      repository: 'testuser/demo-fake'
    })

    const otherDir = path.join(tempRoot, 'Publish Trailing')
    mkdirSync(otherDir, { recursive: true })
    const otherProjectId = projectService.register(otherDir).id
    rawGit(otherDir, ['init', '-b', 'main'])
    rawGit(otherDir, ['config', 'user.name', 'Test User'])
    rawGit(otherDir, ['config', 'user.email', 'test@example.com'])
    writeFileSync(path.join(otherDir, 'readme.txt'), 'hello\n')
    rawGit(otherDir, ['add', '-A'])
    rawGit(otherDir, ['commit', '-m', 'Initial'])
    const punctuationFake = fakeGitHubEnv(tempRoot, {
      FAKE_GH_CREATE_URL: 'https://github.com/testuser/demo-fake.'
    })
    const punctuationService = new GitService({
      projectService,
      env: punctuationFake.env,
      ghPath: punctuationFake.ghPath
    })
    const scraped = await punctuationService.publishRepository(otherProjectId, {
      name: 'demo-fake',
      visibility: 'public'
    })
    expect(scraped).toMatchObject({
      url: 'https://github.com/testuser/demo-fake',
      repository: 'testuser/demo-fake'
    })
  })

  it('stages RM and RD renames without re-adding removed original paths', async () => {
    createRepo()
    writeProjectFile('old-name.txt', 'line one\nline two\nline three\nline four\n')
    commitAll('Add old name')

    rawGit(projectDir, ['mv', 'old-name.txt', 'new-name.txt'])
    writeFileSync(
      path.join(projectDir, 'new-name.txt'),
      'line one\nline two\nline three\nline changed\n'
    )
    const beforeRm = await service.getStatus(projectId)
    expect(beforeRm.status.files.find((file) => file.path === 'new-name.txt')).toMatchObject({
      status: 'renamed',
      originalPath: 'old-name.txt',
      indexStatus: 'R',
      workTreeStatus: 'M',
      staged: true,
      unstaged: true
    })
    const afterRm = await service.stagePaths(projectId, ['new-name.txt'])
    expect(afterRm.status.files.find((file) => file.path === 'new-name.txt')).toMatchObject({
      status: 'renamed',
      originalPath: 'old-name.txt',
      indexStatus: 'R',
      staged: true,
      unstaged: false
    })
    const committed = await service.commit(projectId, 'Rename old name')
    expect(committed.status.clean).toBe(true)

    rawGit(projectDir, ['mv', 'new-name.txt', 'deleted-after-rename.txt'])
    rmSync(path.join(projectDir, 'deleted-after-rename.txt'))
    const beforeRd = await service.getStatus(projectId)
    expect(
      beforeRd.status.files.find((file) => file.path === 'deleted-after-rename.txt')
    ).toMatchObject({
      status: 'renamed',
      originalPath: 'new-name.txt',
      indexStatus: 'R',
      workTreeStatus: 'D',
      staged: true,
      unstaged: true
    })
    const afterRd = await service.stagePaths(projectId, ['deleted-after-rename.txt'])
    // Staging the worktree deletion removes the renamed path from the index,
    // leaving only the staged deletion of the original HEAD path.
    expect(afterRd.status.stagedCount).toBe(1)
    expect(afterRd.status.files.find((file) => file.path === 'new-name.txt')).toMatchObject({
      status: 'deleted',
      indexStatus: 'D',
      staged: true,
      unstaged: false
    })
  })

  it('unstages copied entries without touching the copy source', async () => {
    createRepo()
    rawGit(projectDir, ['config', 'diff.renames', 'copies'])
    writeProjectFile('source.txt', 'content\n')
    commitAll('Add source')

    writeProjectFile('copy.txt', 'content\n')
    rawGit(projectDir, ['add', 'copy.txt'])
    writeProjectFile('source.txt', 'changed content\n')
    rawGit(projectDir, ['add', 'source.txt'])

    const before = await service.getStatus(projectId)
    expect(before.status.files.find((file) => file.path === 'copy.txt')).toMatchObject({
      status: 'copied',
      indexStatus: 'C',
      originalPath: 'source.txt',
      staged: true
    })

    const after = await service.unstagePaths(projectId, ['copy.txt'])
    expect(after.status.files.find((file) => file.path === 'source.txt')).toMatchObject({
      status: 'modified',
      indexStatus: 'M',
      staged: true
    })
    expect(after.status.files.find((file) => file.path === 'copy.txt')).toMatchObject({
      status: 'untracked',
      staged: false
    })
  })

  it('commits a resolved merge even when no staged changes remain', async () => {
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

    // Resolve to the version already in HEAD so the index matches HEAD while
    // MERGE_HEAD is still pending: zero staged files, zero conflicts.
    writeFileSync(path.join(projectDir, 'shared.txt'), 'main version\n')
    const resolved = await service.stagePaths(projectId, ['shared.txt'])
    expect(resolved.status.operation).toBe('merge')
    expect(resolved.status.conflictedCount).toBe(0)
    expect(resolved.status.stagedCount).toBe(0)

    const committed = await service.commit(projectId, 'Merge feature branch')
    expect(committed.status.operation).toBeNull()
    expect(committed.status.clean).toBe(true)
    const parents = rawGit(projectDir, ['rev-list', '--parents', '-n', '1', 'HEAD'])
      .trim()
      .split(/\s+/)
    expect(parents).toHaveLength(3)
  })

  it('aborts and continues merge operations and rejects when none is in progress', async () => {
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

    await expect(service.abortOperation(projectId)).rejects.toThrow(/no git operation/i)
    await expect(service.continueOperation(projectId)).rejects.toThrow(/no git operation/i)

    let mergeFailed = false
    try {
      rawGit(projectDir, ['merge', 'feature'])
    } catch {
      mergeFailed = true
    }
    expect(mergeFailed).toBe(true)
    const aborted = await service.abortOperation(projectId)
    expect(aborted.status.operation).toBeNull()
    expect(aborted.status.conflictedCount).toBe(0)
    expect(
      readFileSync(path.join(projectDir, 'shared.txt'), 'utf8').replace(/\r\n/g, '\n')
    ).toBe('main version\n')

    mergeFailed = false
    try {
      rawGit(projectDir, ['merge', 'feature'])
    } catch {
      mergeFailed = true
    }
    expect(mergeFailed).toBe(true)
    await expect(service.continueOperation(projectId)).rejects.toThrow(/conflict/i)
    writeFileSync(path.join(projectDir, 'shared.txt'), 'resolved version\n')
    await service.stagePaths(projectId, ['shared.txt'])
    const continued = await service.continueOperation(projectId)
    expect(continued.status.operation).toBeNull()
    expect(continued.status.clean).toBe(true)
    const history = await service.getHistory(projectId)
    expect(history.commits[0].parents).toHaveLength(2)
  })

  it('sets local Git identity and validates names and emails', async () => {
    createRepo()
    await service.setIdentity(projectId, 'New Author', 'new@example.com')
    expect(rawGit(projectDir, ['config', '--local', 'user.name']).trim()).toBe('New Author')
    expect(rawGit(projectDir, ['config', '--local', 'user.email']).trim()).toBe(
      'new@example.com'
    )
    await expect(service.setIdentity(projectId, '   ', 'new@example.com')).rejects.toThrow(
      /name is required/i
    )
    await expect(service.setIdentity(projectId, 'Name', 'not-an-email')).rejects.toThrow(
      /email is invalid/i
    )
  })

  it('validates pull request inputs and supports custom titles, descriptions, and drafts', async () => {
    createRepo()
    writeProjectFile('app.txt', 'v1\n')
    commitAll('Initial')
    const barePath = path.join(tempRoot, 'github-validate.git')
    rawGit(tempRoot, ['init', '--bare', '-b', 'main', barePath])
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

    await expect(service.createPullRequest(projectId, { base: 'main' })).rejects.toThrow(
      /base branch/i
    )
    const fromDefaultBranch = await service.createPullRequest(projectId, { base: 'develop' })
    expect(fromDefaultBranch).toMatchObject({
      created: true,
      branch: 'main',
      base: 'develop'
    })

    await service.createBranch(projectId, 'feature/pr', true)
    writeProjectFile('feature.txt', 'feature\n')
    await service.stagePaths(projectId, ['feature.txt'])
    await service.commit(projectId, 'Feature for PR')

    await expect(
      service.createPullRequest(projectId, { base: '--upload-pack=evil' })
    ).rejects.toThrow(/invalid branch/i)
    await expect(
      service.createPullRequest(projectId, { title: 123 as never })
    ).rejects.toThrow(/title must be a string/i)
    await expect(
      service.createPullRequest(projectId, { title: 'Two\nLines' })
    ).rejects.toThrow(/single line/i)
    await expect(
      service.createPullRequest(projectId, { draft: 'yes' as never })
    ).rejects.toThrow(/draft must be a boolean/i)

    const custom = await service.createPullRequest(projectId, {
      title: 'Add feature',
      body: 'Detailed description',
      draft: true
    })
    expect(custom).toMatchObject({
      created: true,
      url: 'https://github.com/owner/repo/pull/42',
      title: 'Add feature',
      branch: 'feature/pr',
      base: 'main'
    })
    const logged = readFileSync(fake.logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])
    const createCall = logged.find(
      (args) => args[0] === 'pr' && args[1] === 'create' && args.includes('--title')
    )
    expect(createCall).toBeDefined()
    expect(createCall).toEqual(
      expect.arrayContaining([
        '--repo',
        'owner/repo',
        '--base',
        'main',
        '--head',
        'feature/pr',
        '--title',
        'Add feature',
        '--body-file',
        '-',
        '--draft'
      ])
    )
    expect(createCall).not.toContain('--fill')

    const badDefaultFake = fakeGitHubEnv(tempRoot, {
      FAKE_GH_DEFAULT_BRANCH: '--upload-pack=evil'
    })
    const badDefaultService = new GitService({
      projectService,
      env: badDefaultFake.env,
      ghPath: badDefaultFake.ghPath
    })
    await expect(
      badDefaultService.createPullRequest(projectId, { base: 'main' })
    ).rejects.toThrow(/invalid branch/i)

    const badPrFake = fakeGitHubEnv(tempRoot, {
      FAKE_GH_PR_URL: 'https://github.com/other/repo/pull/9'
    })
    const badPrService = new GitService({
      projectService,
      env: badPrFake.env,
      ghPath: badPrFake.ghPath
    })
    await expect(badPrService.createPullRequest(projectId)).rejects.toThrow(
      /must point to this project/i
    )
  })

  it('caches GitHub auth status, refreshes explicitly, and parses legacy gh auth output', async () => {
    createRepo()
    writeProjectFile('app.txt', 'v1\n')
    commitAll('Initial')
    const fake = fakeGitHubEnv(tempRoot)
    service = new GitService({
      projectService,
      env: fake.env,
      ghPath: fake.ghPath
    })
    const readLog = (logPath: string): string[][] =>
      readFileSync(logPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as string[])

    await service.getGitHubStatus(projectId)
    await service.getGitHubStatus(projectId)
    expect(readLog(fake.logPath).filter((args) => args[0] === 'auth')).toHaveLength(1)
    expect(readLog(fake.logPath).filter((args) => args[0] === '--version')).toHaveLength(1)

    await service.getGitHubStatus(projectId, true)
    expect(readLog(fake.logPath).filter((args) => args[0] === 'auth')).toHaveLength(2)
    expect(readLog(fake.logPath).filter((args) => args[0] === '--version')).toHaveLength(1)

    const legacyFake = fakeGitHubEnv(tempRoot, { FAKE_GH_AUTH_LEGACY: '1' })
    const legacyService = new GitService({
      projectService,
      env: legacyFake.env,
      ghPath: legacyFake.ghPath
    })
    const legacyStatus = await legacyService.getGitHubStatus(projectId)
    expect(legacyStatus.gh).toMatchObject({
      available: true,
      authenticated: true,
      account: 'testuser',
      host: 'github.com'
    })
    const legacyAuthCalls = readLog(legacyFake.logPath).filter(
      (args) => args[0] === 'auth'
    )
    expect(legacyAuthCalls).toHaveLength(2)
    expect(legacyAuthCalls[0]).toEqual(
      expect.arrayContaining(['--hostname', 'github.com', '--active'])
    )
    expect(legacyAuthCalls[1]).toEqual(['auth', 'status'])
  })

  it('reports working tree diffs for modified, staged, untracked, and binary files', async () => {
    createRepo()
    writeProjectFile('tracked.txt', 'line one\n')
    commitAll('Base')
    writeProjectFile('tracked.txt', 'line one changed\n')

    const unstaged = await service.getWorkingTreeDiff(projectId, 'tracked.txt', false)
    expect(unstaged).toMatchObject({
      path: 'tracked.txt',
      staged: false,
      binary: false,
      truncated: false
    })
    expect(unstaged.diff).toContain('-line one')
    expect(unstaged.diff).toContain('+line one changed')
    expect((await service.getWorkingTreeDiff(projectId, 'tracked.txt', true)).diff).toBe('')

    await service.stagePaths(projectId, ['tracked.txt'])
    const stagedDiff = await service.getWorkingTreeDiff(projectId, 'tracked.txt', true)
    expect(stagedDiff).toMatchObject({ path: 'tracked.txt', staged: true })
    expect(stagedDiff.diff).toContain('+line one changed')
    expect((await service.getWorkingTreeDiff(projectId, 'tracked.txt', false)).diff).toBe('')

    writeProjectFile('notes/new.txt', 'hello\nworld\n')
    const untracked = await service.getWorkingTreeDiff(projectId, 'notes/new.txt', false)
    expect(untracked).toMatchObject({
      path: 'notes/new.txt',
      staged: false,
      binary: false,
      truncated: false
    })
    expect(untracked.diff).toContain(`diff --git a/notes/new.txt b/notes/new.txt`)
    expect(untracked.diff).toContain('+hello')
    expect(untracked.diff).toContain('+world')

    writeFileSync(path.join(projectDir, 'blob.bin'), Buffer.from([0, 1, 2, 3, 4]))
    const untrackedBinary = await service.getWorkingTreeDiff(projectId, 'blob.bin', false)
    expect(untrackedBinary).toMatchObject({ binary: true, diff: '' })

    writeFileSync(path.join(projectDir, 'image.bin'), Buffer.from([0, 1, 2, 3]))
    rawGit(projectDir, ['add', 'image.bin'])
    rawGit(projectDir, ['commit', '-m', 'Add binary image'])
    writeFileSync(path.join(projectDir, 'image.bin'), Buffer.from([0, 9, 8, 7]))
    const trackedBinary = await service.getWorkingTreeDiff(projectId, 'image.bin', false)
    expect(trackedBinary.binary).toBe(true)

    await expect(
      service.getWorkingTreeDiff(projectId, '../outside.txt', false)
    ).rejects.toThrow(/stay inside|relative/i)
    await expect(
      service.getWorkingTreeDiff(projectId, 'C:\\Windows\\win.ini', false)
    ).rejects.toThrow(/relative/i)
  })

  it('discards tracked worktree changes and deletes untracked files safely', async () => {
    createRepo()
    writeProjectFile('tracked.txt', 'base\n')
    commitAll('Base')
    writeProjectFile('tracked.txt', 'changed\n')
    writeProjectFile('nested/new.txt', 'untracked\n')

    const before = await service.getStatus(projectId)
    expect(before.status.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['tracked.txt', 'nested/new.txt'])
    )

    const afterTracked = await service.discardPaths(projectId, ['tracked.txt'])
    expect(
      readFileSync(path.join(projectDir, 'tracked.txt'), 'utf8').replace(/\r\n/g, '\n')
    ).toBe('base\n')
    expect(afterTracked.status.files.find((file) => file.path === 'tracked.txt')).toBeUndefined()
    expect(existsSync(path.join(projectDir, 'nested/new.txt'))).toBe(true)

    const afterUntracked = await service.discardPaths(projectId, ['nested/new.txt'])
    expect(existsSync(path.join(projectDir, 'nested/new.txt'))).toBe(false)
    expect(afterUntracked.status.clean).toBe(true)

    await expect(service.discardPaths(projectId, ['missing.txt'])).rejects.toThrow(
      /no longer in the working tree status/i
    )
    await expect(service.discardPaths(projectId, ['../outside.txt'])).rejects.toThrow(
      /relative|inside/i
    )
  })

  it('refuses to discard untracked symbolic links', async () => {
    createRepo()
    writeProjectFile('base.txt', 'x\n')
    commitAll('Base')
    const outside = path.join(tempRoot, 'outside.txt')
    writeFileSync(outside, 'secret\n')
    try {
      symlinkSync(outside, path.join(projectDir, 'link.txt'), 'file')
    } catch {
      return
    }
    const status = await service.getStatus(projectId)
    if (!status.status.files.some((file) => file.path === 'link.txt')) {
      return
    }
    await expect(service.discardPaths(projectId, ['link.txt'])).rejects.toThrow(
      /regular untracked files|symlink/i
    )
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(path.join(projectDir, 'link.txt'))).toBe(true)
  })

  it('serializes mutating Git operations per project with a FIFO queue', async () => {
    createRepo()
    writeProjectFile('change.txt', 'change\n')
    const barePath = path.join(tempRoot, 'queue-origin.git')
    rawGit(tempRoot, ['init', '--bare', '-b', 'main', barePath])
    rawGit(projectDir, ['remote', 'add', 'origin', barePath])

    const logPath = path.join(tempRoot, 'fake-git.log')
    const wrapperScript = path.join(tempRoot, 'fake-git.mjs')
    const wrapperLauncher =
      process.platform === 'win32'
        ? path.join(tempRoot, 'fake-git.cmd')
        : path.join(tempRoot, 'fake-git.sh')
    const realGit =
      process.platform === 'win32'
        ? execFileSync('where', ['git'], { encoding: 'utf8' })
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean)!
        : execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(
      wrapperScript,
      `import { appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const log = process.env.FAKE_GIT_LOG
if (log) appendFileSync(log, JSON.stringify({ phase: 'start', args }) + '\\n')
if (args.includes('fetch')) await new Promise((resolve) => setTimeout(resolve, 400))
const result = spawnSync(process.env.FAKE_REAL_GIT, args, { stdio: 'inherit', env: process.env, windowsHide: true })
if (log) appendFileSync(log, JSON.stringify({ phase: 'end', args, code: result.status }) + '\\n')
process.exit(result.status === null ? 1 : result.status)
`
    )
    if (process.platform === 'win32') {
      writeFileSync(
        wrapperLauncher,
        `@echo off\r\n"${process.execPath}" "${wrapperScript}" %*\r\n`
      )
    } else {
      writeFileSync(
        wrapperLauncher,
        `#!/bin/sh\nexec "${process.execPath}" "${wrapperScript}" "$@"\n`
      )
      execFileSync('chmod', ['+x', wrapperLauncher])
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      FAKE_GIT_LOG: logPath,
      FAKE_REAL_GIT: realGit,
      PLACEWRIGHT_GIT_PATH: wrapperLauncher
    }
    service = new GitService({ projectService, env })

    const readEntries = (): Array<{ phase: string; args: string[] }> => {
      if (!existsSync(logPath)) return []
      return readFileSync(logPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { phase: string; args: string[] })
    }

    const fetchPromise = service.fetch(projectId, 'origin')
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (
        readEntries().some(
          (entry) => entry.phase === 'start' && entry.args.includes('fetch')
        )
      ) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const stagePromise = service.stagePaths(projectId, ['change.txt'])
    const [fetched, staged] = await Promise.all([fetchPromise, stagePromise])
    expect(fetched.status.status.isRepo).toBe(true)
    expect(staged.status.stagedCount).toBe(1)

    const entries = readEntries()
    const fetchStartIndex = entries.findIndex(
      (entry) => entry.phase === 'start' && entry.args.includes('fetch')
    )
    const fetchEndIndex = entries.findIndex(
      (entry) => entry.phase === 'end' && entry.args.includes('fetch')
    )
    const stageAddIndex = entries.findIndex(
      (entry) => entry.phase === 'start' && entry.args.includes('add')
    )
    expect(fetchStartIndex).toBeGreaterThanOrEqual(0)
    expect(fetchEndIndex).toBeGreaterThan(fetchStartIndex)
    expect(stageAddIndex).toBeGreaterThan(fetchEndIndex)
    const duringFetch = entries.slice(fetchStartIndex + 1, fetchEndIndex)
    expect(duringFetch.every((entry) => entry.args.includes('fetch'))).toBe(true)
  })

  it('re-resolves Git and gh executables that become available after a failed check', async () => {
    createRepo()
    const sparseEnv: NodeJS.ProcessEnv = { PATH: '' }
    if (process.platform === 'win32') {
      sparseEnv.ProgramFiles = ''
      sparseEnv['ProgramFiles(x86)'] = ''
      sparseEnv.LOCALAPPDATA = ''
    }
    const flaky = new GitService({ projectService, env: sparseEnv })
    expect((await flaky.getStatus(projectId)).git.available).toBe(false)
    expect((await flaky.getGitHubStatus(projectId)).gh.available).toBe(false)

    const fake = fakeGitHubEnv(tempRoot)
    sparseEnv.PLACEWRIGHT_GH_PATH = fake.ghPath
    const ghRecovered = await flaky.getGitHubStatus(projectId)
    expect(ghRecovered.gh).toMatchObject({
      available: true,
      authenticated: true,
      account: 'testuser'
    })

    sparseEnv.PATH = process.env.PATH ?? process.env.Path ?? ''
    if (process.platform === 'win32') {
      sparseEnv.ProgramFiles = process.env.ProgramFiles ?? ''
      sparseEnv['ProgramFiles(x86)'] = process.env['ProgramFiles(x86)'] ?? ''
      sparseEnv.LOCALAPPDATA = process.env.LOCALAPPDATA ?? ''
    }
    const recovered = await flaky.getStatus(projectId)
    expect(recovered.git.available).toBe(true)
  })

  it('prefers .exe shims over .cmd/.bat and honors executable env overrides', () => {
    const scriptDir = path.join(tempRoot, 'bin-script')
    const exeDir = path.join(tempRoot, 'bin-exe')
    mkdirSync(scriptDir, { recursive: true })
    mkdirSync(exeDir, { recursive: true })
    if (process.platform === 'win32') {
      writeFileSync(path.join(scriptDir, 'gh.cmd'), '@echo off\r\n')
      writeFileSync(path.join(exeDir, 'gh.exe'), '')
      writeFileSync(path.join(scriptDir, 'git.cmd'), '@echo off\r\n')
      writeFileSync(path.join(exeDir, 'git.exe'), '')

      const bothOnPath = {
        PATH: `${scriptDir}${path.delimiter}${exeDir}`
      } as NodeJS.ProcessEnv
      expect(resolveGhExecutable(bothOnPath, 'win32')).toBe(
        path.resolve(exeDir, 'gh.exe')
      )
      expect(resolveGitExecutable(bothOnPath, 'win32')).toBe(
        path.resolve(exeDir, 'git.exe')
      )

      const cmdOnlyPath = { PATH: scriptDir } as NodeJS.ProcessEnv
      expect(resolveGhExecutable(cmdOnlyPath, 'win32')).toBe(
        path.resolve(scriptDir, 'gh.cmd')
      )
      expect(resolveGitExecutable(cmdOnlyPath, 'win32')).toBe(
        path.resolve(scriptDir, 'git.cmd')
      )

      const overrideEnv = {
        PATH: `${scriptDir}${path.delimiter}${exeDir}`,
        PLACEWRIGHT_GH_PATH: path.join(scriptDir, 'gh.cmd')
      } as NodeJS.ProcessEnv
      expect(resolveGhExecutable(overrideEnv, 'win32')).toBe(
        path.resolve(scriptDir, 'gh.cmd')
      )
    }

    const scriptOverride = path.join(tempRoot, 'fake-gh.mjs')
    writeFileSync(scriptOverride, '')
    expect(
      resolveGhExecutable(
        { PATH: '', PLACEWRIGHT_GH_PATH: scriptOverride } as NodeJS.ProcessEnv,
        'linux'
      )
    ).toBe(path.resolve(scriptOverride))
    expect(
      resolveGitExecutable(
        { PATH: '', PLACEWRIGHT_GIT_PATH: scriptOverride } as NodeJS.ProcessEnv,
        'linux'
      )
    ).toBe(path.resolve(scriptOverride))
  })

  it('terminates in-flight Git child processes on shutdown and supports script overrides', async () => {
    createRepo()
    const hangScript = path.join(tempRoot, 'hang.mjs')
    writeFileSync(hangScript, 'setTimeout(() => { process.exit(0) }, 30000)\n')
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PLACEWRIGHT_GIT_PATH: hangScript
    }
    service = new GitService({ projectService, env })
    const startedAt = Date.now()
    const statusPromise = service.getStatus(projectId)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await service.shutdown()
    const result = await statusPromise
    expect(result.git.available).toBe(false)
    expect(Date.now() - startedAt).toBeLessThan(6000)
  })

  it('amends the last commit, rewords without staged changes, and requires an existing commit', async () => {
    createRepo()
    await expect(
      service.commit(projectId, 'Amend nothing', { amend: true })
    ).rejects.toThrow(/no commits/i)

    writeProjectFile('a.txt', 'one\n')
    commitAll('Initial')
    const initialHash = rawGit(projectDir, ['rev-parse', 'HEAD']).trim()

    writeProjectFile('a.txt', 'two\n')
    await expect(service.commit(projectId, 'Nothing staged')).rejects.toThrow(
      /no staged/i
    )

    await service.stagePaths(projectId, ['a.txt'])
    const amended = await service.commit(projectId, 'Amended message', {
      amend: true
    })
    expect(amended.status.clean).toBe(true)
    expect(amended.status.headHash).not.toBe(initialHash)

    let history = await service.getHistory(projectId)
    expect(history.commits).toHaveLength(1)
    expect(history.commits[0].subject).toBe('Amended message')

    const reworded = await service.commit(projectId, 'Reworded only', {
      amend: true
    })
    expect(reworded.status.clean).toBe(true)
    history = await service.getHistory(projectId)
    expect(history.commits).toHaveLength(1)
    expect(history.commits[0].subject).toBe('Reworded only')
  })

  it('pushes, lists, pops, and drops stashes while validating stash references', async () => {
    createRepo()
    writeProjectFile('tracked.txt', 'base\n')
    commitAll('Initial')

    writeFileSync(path.join(projectDir, 'tracked.txt'), 'changed\n')
    writeProjectFile('untracked.txt', 'new file\n')
    const pushed = await service.stashPush(projectId, 'Work in progress', true)
    expect(pushed.status.clean).toBe(true)
    expect(existsSync(path.join(projectDir, 'untracked.txt'))).toBe(false)

    let stashes = await service.listStashes(projectId)
    expect(stashes).toHaveLength(1)
    expect(stashes[0]).toMatchObject({ ref: 'stash@{0}', index: 0 })
    expect(stashes[0].message).toContain('Work in progress')
    expect(Number.isNaN(Date.parse(stashes[0].date))).toBe(false)

    const popped = await service.stashPop(projectId, 'stash@{0}')
    expect(popped.status.clean).toBe(false)
    expect(
      readFileSync(path.join(projectDir, 'tracked.txt'), 'utf8').replace(/\r\n/g, '\n')
    ).toBe('changed\n')
    expect(
      readFileSync(path.join(projectDir, 'untracked.txt'), 'utf8').replace(
        /\r\n/g,
        '\n'
      )
    ).toBe('new file\n')
    expect(await service.listStashes(projectId)).toEqual([])

    writeFileSync(path.join(projectDir, 'tracked.txt'), 'second change\n')
    await service.stashPush(projectId, 'Second stash')
    writeFileSync(path.join(projectDir, 'tracked.txt'), 'third change\n')
    await service.stashPush(projectId, 'Third stash')
    stashes = await service.listStashes(projectId)
    expect(stashes.map((stash) => stash.ref)).toEqual(['stash@{0}', 'stash@{1}'])
    expect(stashes[0].message).toContain('Third stash')
    expect(stashes[1].message).toContain('Second stash')

    const remaining = await service.stashDrop(projectId, 'stash@{1}')
    expect(remaining).toHaveLength(1)
    expect(remaining[0].message).toContain('Third stash')

    for (const badRef of [
      'stash@{0}; rm -rf .',
      'HEAD',
      'stash@{x}',
      'refs/stash'
    ]) {
      await expect(service.stashPop(projectId, badRef), badRef).rejects.toThrow(
        /invalid stash/i
      )
      await expect(service.stashDrop(projectId, badRef), badRef).rejects.toThrow(
        /invalid stash/i
      )
    }

    writeProjectFile('scratch.txt', 'scratch\n')
    const pushedTrackedOnly = await service.stashPush(projectId)
    expect(pushedTrackedOnly.status.clean).toBe(false)
    expect(existsSync(path.join(projectDir, 'scratch.txt'))).toBe(true)
  })

  it('clones repositories with safe folder names and rejects unsafe URLs, names, and targets', async () => {
    const sourceDir = path.join(tempRoot, 'source-repo')
    mkdirSync(sourceDir)
    rawGit(sourceDir, ['init', '-b', 'main'])
    rawGit(sourceDir, ['config', 'user.name', 'Test User'])
    rawGit(sourceDir, ['config', 'user.email', 'test@example.com'])
    writeFileSync(path.join(sourceDir, 'readme.txt'), 'clone me\n')
    rawGit(sourceDir, ['add', '-A'])
    rawGit(sourceDir, ['commit', '-m', 'Source commit'])

    const clonesDir = path.join(tempRoot, 'clones')
    mkdirSync(clonesDir)
    const custom = await service.cloneRepository(sourceDir, clonesDir, 'My Clone')
    expect(custom.targetPath).toBe(path.join(clonesDir, 'My Clone'))
    expect(existsSync(path.join(custom.targetPath, 'readme.txt'))).toBe(true)
    expect(custom.output.length).toBeGreaterThan(0)
    expect(
      rawGit(custom.targetPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    ).toBe('main')

    const derived = await service.cloneRepository(sourceDir, clonesDir)
    expect(derived.targetPath).toBe(path.join(clonesDir, 'source-repo'))

    await expect(
      service.cloneRepository(sourceDir, clonesDir, 'My Clone')
    ).rejects.toThrow(/already exists/i)

    for (const badName of [
      '../escape',
      'a/b',
      'a\\b',
      '..',
      '.',
      'CON',
      'con.txt',
      'aux',
      'bad:name',
      '',
      'trailing.'
    ]) {
      await expect(
        service.cloneRepository(sourceDir, clonesDir, badName),
        badName
      ).rejects.toThrow(/folder name/i)
    }

    for (const badUrl of [
      'ext::sh -c whoami',
      'fd::0',
      'https://user:super-secret@github.com/owner/repo.git',
      '--upload-pack=evil',
      'file://server/share/repo.git'
    ]) {
      const error = await service
        .cloneRepository(badUrl, clonesDir, 'Unsafe')
        .then(
          () => null,
          (caught: unknown) => caught
        )
      expect(error, badUrl).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(/remote URL/i)
      expect((error as Error).message).not.toContain('super-secret')
    }
    expect(existsSync(path.join(clonesDir, 'Unsafe'))).toBe(false)

    await expect(
      service.cloneRepository(
        sourceDir,
        path.join(tempRoot, 'missing-parent'),
        'X'
      )
    ).rejects.toThrow(/parent folder not found/i)

    const fileParent = path.join(tempRoot, 'not-a-dir.txt')
    writeFileSync(fileParent, 'x')
    await expect(
      service.cloneRepository(sourceDir, fileParent, 'X')
    ).rejects.toThrow(/not a directory/i)

    await expect(
      service.cloneRepository(sourceDir, 'relative/path', 'X')
    ).rejects.toThrow(/absolute/i)
  })
})
