import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { GitHubApiClient } from '../../src/main/git/githubApiClient'
import { GitHubAuthService } from '../../src/main/git/githubAuthService'
import { GitService } from '../../src/main/git/gitService'
import { execFileCapture } from '../../src/main/git/gitRunner'
import { Logger } from '../../src/main/logging/logger'
import { ProjectService } from '../../src/main/projects/projectService'
import { SecretVault } from '../../src/main/security/secretVault'
import { SettingsService } from '../../src/main/settings/settingsService'

describe('GitHubAuthService & GitService built-in GitHub integration', () => {
  let tempRoot: string
  let db: AppDatabase
  let settingsService: SettingsService
  let projectService: ProjectService
  let vault: SecretVault
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-gh-auth-'))
    db = new AppDatabase(path.join(tempRoot, 'app.db'))
    settingsService = new SettingsService(new SettingsRepository(db.connection))
    projectService = new ProjectService(new ProjectRepository(db.connection))
    vault = new SecretVault(path.join(tempRoot, 'secrets.vault.json'), {
      encryptionProvider: null,
      allowTestFallback: true
    })
    logger = new Logger(path.join(tempRoot, 'test.log'))
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // Ignore already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('completes OAuth Device Flow (start -> pending -> authorized) and stores token in vault', async () => {
    let pollCount = 0
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.endsWith('/login/device/code')) {
        return new Response(
          JSON.stringify({
            device_code: 'dev-code-123',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/login/oauth/access_token')) {
        pollCount += 1
        if (pollCount === 1) {
          return new Response(JSON.stringify({ error: 'authorization_pending' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          })
        }
        return new Response(JSON.stringify({ access_token: 'gho_test_token_9999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url.includes('/user/emails')) {
        return new Response(
          JSON.stringify([{ email: 'dev@example.com', primary: true, verified: true }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/user')) {
        return new Response(
          JSON.stringify({ login: 'octodev', name: 'Octo Dev', email: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('not found', { status: 404 })
    })

    const auth = new GitHubAuthService({
      vault,
      settingsService,
      logger,
      fetchFn: mockFetch
    })

    const start = await auth.startDeviceFlow('client-id-abc')
    expect(start.userCode).toBe('ABCD-1234')
    expect(start.verificationUri).toBe('https://github.com/login/device')

    const pending = await auth.pollDeviceFlow(start.deviceCode)
    expect(pending.status).toBe('pending')

    const authorized = await auth.pollDeviceFlow(start.deviceCode)
    expect(authorized.status).toBe('authorized')
    expect(authorized.authStatus).toMatchObject({
      authenticated: true,
      account: 'octodev',
      email: 'dev@example.com',
      source: 'oauth'
    })
    expect(auth.getToken()).toBe('gho_test_token_9999')

    const signedOut = await auth.signOut()
    expect(signedOut.authenticated).toBe(false)
    expect(auth.getToken()).toBeNull()
  })

  it('verifies PAT before saving, rejects invalid PAT, and reports auth status cleanly', async () => {
    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      const headers = new Headers(init?.headers)
      if (headers.get('Authorization') === 'Bearer ghp_bad_token') {
        return new Response(JSON.stringify({ message: 'Bad credentials' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(
        JSON.stringify({
          login: 'pat-user',
          name: 'PAT User',
          email: 'pat@example.com'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })

    const auth = new GitHubAuthService({
      vault,
      settingsService,
      logger,
      fetchFn: mockFetch
    })

    await expect(auth.setPersonalAccessToken('ghp_bad_token')).rejects.toThrow()
    expect(auth.getToken()).toBeNull()

    const saved = await auth.setPersonalAccessToken('ghp_valid_123456')
    expect(saved).toMatchObject({
      authenticated: true,
      account: 'pat-user',
      source: 'pat'
    })
    expect(saved.maskedTokenHint).toBe('••••3456')
  })

  it('uses built-in GitHub auth in GitService for getGhStatus, autoConfigureIdentity, publishRepository, and createPullRequest', async () => {
    const repoDir = path.join(tempRoot, 'my-game')
    const bareRemote = path.join(tempRoot, 'remote.git')
    mkdirSync(repoDir, { recursive: true })
    mkdirSync(bareRemote, { recursive: true })
    writeFileSync(path.join(repoDir, 'README.md'), 'hello\n')

    await execFileCapture('git', ['init', '--bare', '-b', 'main', bareRemote])
    await execFileCapture('git', ['init', '-b', 'main', repoDir])
    await execFileCapture('git', ['-C', repoDir, 'add', '.'])
    await execFileCapture('git', [
      '-C',
      repoDir,
      '-c',
      'user.name=Init',
      '-c',
      'user.email=init@example.com',
      'commit',
      '-m',
      'initial commit'
    ])

    const project = projectService.register(repoDir)

    const apiMock: Pick<
      GitHubApiClient,
      | 'getCurrentUser'
      | 'getPrimaryEmail'
      | 'getRepository'
      | 'createRepository'
      | 'listOpenPullRequests'
      | 'createPullRequest'
    > = {
      getCurrentUser: vi.fn(async () => ({
        login: 'builder',
        name: 'Builder Dev',
        email: 'builder@example.com'
      })),
      getPrimaryEmail: vi.fn(async () => 'builder@example.com'),
      getRepository: vi.fn(async () => ({
        fullName: 'builder/my-game',
        htmlUrl: 'https://github.com/builder/my-game',
        cloneUrl: bareRemote,
        defaultBranch: 'main',
        private: true
      })),
      createRepository: vi.fn(async () => ({
        fullName: 'builder/my-game',
        htmlUrl: 'https://github.com/builder/my-game',
        cloneUrl: bareRemote,
        defaultBranch: 'main',
        private: true
      })),
      listOpenPullRequests: vi.fn(async () => []),
      createPullRequest: vi.fn(async () => ({
        number: 42,
        title: 'Add lobby',
        htmlUrl: 'https://github.com/builder/my-game/pull/42',
        state: 'open',
        baseRef: 'main',
        headRef: 'feat/lobby'
      }))
    }

    const auth = new GitHubAuthService({
      vault,
      settingsService,
      logger,
      apiClient: apiMock as unknown as GitHubApiClient
    })
    await auth.setPersonalAccessToken('ghp_live_token_7777')

    const emptyGlobalConfig = path.join(tempRoot, 'empty.gitconfig')
    writeFileSync(emptyGlobalConfig, '')
    const gitService = new GitService({
      projectService,
      githubAuth: auth,
      env: {
        ...process.env,
        HOME: tempRoot,
        USERPROFILE: tempRoot,
        GIT_CONFIG_GLOBAL: emptyGlobalConfig,
        GIT_CONFIG_NOSYSTEM: '1'
      },
      // Explicitly disable gh CLI so this test proves zero gh dependency.
      ghPath: path.join(tempRoot, 'missing-gh.exe')
    })

    const ghStatus = await gitService.getGitHubStatus(project.id)
    expect(ghStatus.gh).toMatchObject({
      available: true,
      authenticated: true,
      account: 'builder',
      authSource: 'pat'
    })

    const configured = await gitService.autoConfigureIdentityFromGitHub(repoDir)
    expect(configured).toBe(true)
    const nameRes = await execFileCapture('git', ['-C', repoDir, 'config', '--local', 'user.name'])
    const emailRes = await execFileCapture('git', ['-C', repoDir, 'config', '--local', 'user.email'])
    expect(nameRes.stdout.trim()).toBe('Builder Dev')
    expect(emailRes.stdout.trim()).toBe('builder@example.com')

    const published = await gitService.publishRepository(project.id, {
      name: 'my-game',
      visibility: 'private',
      description: 'Test repo'
    })
    expect(published.url).toBe('https://github.com/builder/my-game')
    expect(apiMock.createRepository).toHaveBeenCalledTimes(1)

    // Verify no ephemeral GIT_ASKPASS script lingers in os.tmpdir() after push.
    const leftoverScripts = readdirSync(os.tmpdir()).filter((f) =>
      f.startsWith(`pw-askpass-${process.pid}-`)
    )
    expect(leftoverScripts).toEqual([])

    // Replace origin with a GitHub URL so findGitHubRepo matches, then keep local push target.
    await execFileCapture('git', ['-C', repoDir, 'checkout', '-b', 'feat/lobby'])
    writeFileSync(path.join(repoDir, 'lobby.luau'), 'return {}\n')
    await execFileCapture('git', ['-C', repoDir, 'add', '.'])
    await execFileCapture('git', ['-C', repoDir, 'commit', '-m', 'Add lobby'])
    await execFileCapture('git', [
      '-C',
      repoDir,
      'remote',
      'set-url',
      'origin',
      'https://github.com/builder/my-game.git'
    ])
    // Configure pushInsteadOf so git push actually hits our local bare remote instead of GitHub.
    await execFileCapture('git', [
      '-C',
      repoDir,
      'config',
      '--local',
      `url.${bareRemote}.pushInsteadOf`,
      'https://github.com/builder/my-game.git'
    ])

    const pr = await gitService.createPullRequest(project.id, {
      title: 'Add lobby',
      body: 'Adds starter lobby',
      base: 'main'
    })
    expect(pr).toMatchObject({
      created: true,
      number: 42,
      url: 'https://github.com/builder/my-game/pull/42'
    })
    expect(apiMock.createPullRequest).toHaveBeenCalledTimes(1)
    expect(existsSync(path.join(repoDir, 'lobby.luau'))).toBe(true)
  }, 20_000)
})
