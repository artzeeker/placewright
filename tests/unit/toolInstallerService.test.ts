import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MachineEnvironmentStatus, SetupProgressEvent } from '@shared/contracts'
import { Logger } from '../../src/main/logging/logger'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { captureCommand } from '../../src/main/process/command'
import { ToolchainService } from '../../src/main/scaffold/toolchainService'
import {
  ToolInstallerService,
  validateDownloadUrl,
  validateZipEntries
} from '../../src/main/setup/toolInstallerService'
import type { MachineEnvironmentService } from '../../src/main/setup/machineEnvironmentService'
import type { ToolCatalog } from '../../src/main/setup/toolCatalog'
import type { SettingsService } from '../../src/main/settings/settingsService'

async function createZipFromDir(sourceDir: string, zipPath: string): Promise<string> {
  const tarExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  const res = await captureCommand(tarExe, ['-a', '-cf', zipPath, '-C', sourceDir, '.'], {
    timeoutMs: 30_000
  })
  if (res.error || res.code !== 0) {
    throw new Error(`tar failed: ${res.stderr || res.error?.message}`)
  }
  const data = readFileSync(zipPath)
  return createHash('sha256').update(data).digest('hex')
}

function makeMachine(tools: MachineEnvironmentStatus['tools']): MachineEnvironmentStatus {
  return {
    checkedAt: '2026-01-01T00:00:00.000Z',
    platform: 'win32',
    managedToolsDir: '',
    defaultProjectsDir: '',
    ready: tools.every((t) => !t.required || t.status === 'ready'),
    coreReady: true,
    studioReady: false,
    agentReady: false,
    summary: '',
    requiredMissing: [],
    tools,
    studio: {
      installed: false,
      versionDir: null,
      studioExecutable: null,
      mcpExecutable: null,
      batchPath: null,
      override: false
    },
    rojoPlugin: {
      installed: false,
      source: 'none',
      version: null,
      path: null,
      pluginsDir: null,
      message: null
    },
    agents: [],
    activeAgentId: 'omp',
    wingetAvailable: false
  }
}

describe('ToolInstallerService security helpers', () => {
  it('enforces HTTPS and allowlisted hosts', () => {
    expect(() => validateDownloadUrl('http://github.com/a.zip', false)).toThrow(/non-HTTPS/i)
    expect(() => validateDownloadUrl('https://evil.example.com/a.zip', false)).toThrow(/allowlisted/i)
    expect(() => validateDownloadUrl('https://user:pass@github.com/a.zip', false)).toThrow(/credentials/i)
    expect(validateDownloadUrl('https://github.com/rojo-rbx/rokit/releases/a.zip', false).hostname).toBe('github.com')
    expect(validateDownloadUrl('http://127.0.0.1:9999/test.zip', true).hostname).toBe('127.0.0.1')
    expect(() => validateDownloadUrl('http://127.0.0.1:9999/test.zip', false)).toThrow(/non-HTTPS/i)
  })

  it('rejects zip-slip and absolute archive paths', () => {
    expect(() => validateZipEntries(['cmd/git.exe', 'etc/gitconfig'])).not.toThrow()
    expect(() => validateZipEntries(['../evil.exe'])).toThrow(/traversal/i)
    expect(() => validateZipEntries(['foo/../../evil.exe'])).toThrow(/traversal/i)
    expect(() => validateZipEntries(['/Windows/System32/evil.exe'])).toThrow(/absolute/i)
    expect(() => validateZipEntries(['C:\\evil.exe'])).toThrow(/absolute/i)
  })
})

describe('ToolInstallerService', () => {
  let tempRoot: string
  let managedDir: string
  let rokitHome: string
  let server: Server
  let baseUrl: string
  let gitZipSha: string
  let rokitZipSha: string
  let serverRoutes: Map<string, { status?: number; body?: Buffer; location?: string }>
  let supervisor: ProcessSupervisor
  let logger: Logger

  beforeEach(async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-installer-'))
    managedDir = path.join(tempRoot, 'managed')
    rokitHome = path.join(tempRoot, 'rokit-home')
    mkdirSync(managedDir, { recursive: true })
    mkdirSync(rokitHome, { recursive: true })
    serverRoutes = new Map()
    supervisor = new ProcessSupervisor()
    logger = new Logger(path.join(tempRoot, 'test.log'))

    const gitSrc = path.join(tempRoot, 'git-src')
    mkdirSync(path.join(gitSrc, 'cmd'), { recursive: true })
    writeFileSync(path.join(gitSrc, 'cmd', 'git.exe'), 'fake-git')
    const gitZipPath = path.join(tempRoot, 'git.zip')
    gitZipSha = await createZipFromDir(gitSrc, gitZipPath)
    serverRoutes.set('/git.zip', { body: readFileSync(gitZipPath) })

    const rokitSrc = path.join(tempRoot, 'rokit-src')
    mkdirSync(rokitSrc, { recursive: true })
    writeFileSync(path.join(rokitSrc, 'rokit.exe'), 'fake-rokit')
    const rokitZipPath = path.join(tempRoot, 'rokit.zip')
    rokitZipSha = await createZipFromDir(rokitSrc, rokitZipPath)
    serverRoutes.set('/rokit.zip', { body: readFileSync(rokitZipPath) })

    server = createServer((req, res) => {
      const route = serverRoutes.get(req.url ?? '')
      if (!route) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      if (route.location) {
        res.writeHead(route.status ?? 302, { Location: route.location })
        res.end()
        return
      }
      res.writeHead(route.status ?? 200, {
        'Content-Type': 'application/zip',
        ...(route.body ? { 'Content-Length': String(route.body.length) } : {})
      })
      res.end(route.body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    baseUrl = `http://127.0.0.1:${port}`
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function buildCatalog(overrides: Partial<ToolCatalog['tools']> = {}): ToolCatalog {
    return {
      tools: {
        git: {
          id: 'git',
          version: '2.56.1.windows.2',
          url: `${baseUrl}/git.zip`,
          sha256: gitZipSha,
          verifyRelativePaths: ['cmd/git.exe'],
          archiveFormat: 'zip',
          ...(overrides.git ?? {})
        },
        rokit: {
          id: 'rokit',
          version: '1.2.0',
          url: `${baseUrl}/rokit.zip`,
          sha256: rokitZipSha,
          verifyRelativePaths: ['rokit.exe'],
          archiveFormat: 'zip',
          ...(overrides.rokit ?? {})
        },
        gh: {
          id: 'gh',
          version: '2.108.0',
          url: `${baseUrl}/gh.zip`,
          sha256: '0'.repeat(64),
          verifyRelativePaths: ['bin/gh.exe'],
          archiveFormat: 'zip',
          ...(overrides.gh ?? {})
        }
      },
      studioInstallerUrl: `${baseUrl}/RobloxStudioInstaller.exe`,
      allowLocalhostHttp: true
    }
  }

  it('downloads, verifies SHA-256, extracts, and installs portable MinGit', async () => {
    const events: SetupProgressEvent[] = []
    const env: NodeJS.ProcessEnv = {
      PLACEWRIGHT_MANAGED_TOOLS_DIR: managedDir,
      ROKIT_HOME: rokitHome,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
    const machineService = {
      scan: vi.fn(async () =>
        makeMachine([
          {
            id: 'git',
            name: 'Git',
            category: 'core',
            required: true,
            installableInApp: true,
            status: existsSync(path.join(managedDir, 'git', 'cmd', 'git.exe'))
              ? 'ready'
              : 'missing',
            source: 'managed',
            version: '2.56.1.windows.2',
            path: path.join(managedDir, 'git', 'cmd', 'git.exe'),
            pinned: null,
            message: null,
            guidance: [],
            installUrl: null
          }
        ])
      )
    } as unknown as MachineEnvironmentService

    const installer = new ToolInstallerService({
      machineService,
      toolchainService: new ToolchainService({ env, platform: 'win32' }),
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog(),
      emitProgress: (event) => events.push(event)
    })

    const result = await installer.installTool({ toolId: 'git', method: 'managed-mingit' })
    expect(result.ok).toBe(true)
    expect(existsSync(path.join(managedDir, 'git', 'cmd', 'git.exe'))).toBe(true)
    expect(events.some((e) => e.phase === 'downloading')).toBe(true)
    expect(events.some((e) => e.phase === 'verifying')).toBe(true)
    expect(events.some((e) => e.phase === 'extracting')).toBe(true)
    expect(events.some((e) => e.phase === 'completed')).toBe(true)
  })

  it('rejects checksum mismatches and does not extract into managed tools dir', async () => {
    const env: NodeJS.ProcessEnv = {
      PLACEWRIGHT_MANAGED_TOOLS_DIR: managedDir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
    const machineService = {
      scan: vi.fn(async () => makeMachine([]))
    } as unknown as MachineEnvironmentService

    const installer = new ToolInstallerService({
      machineService,
      toolchainService: new ToolchainService({ env, platform: 'win32' }),
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog({
        git: {
          id: 'git',
          version: '2.56.1.windows.2',
          url: `${baseUrl}/git.zip`,
          sha256: 'a'.repeat(64),
          verifyRelativePaths: ['cmd/git.exe'],
          archiveFormat: 'zip'
        }
      })
    })

    const result = await installer.installTool({ toolId: 'git', method: 'managed-mingit' })
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/checksum mismatch/i)
    expect(existsSync(path.join(managedDir, 'git', 'cmd', 'git.exe'))).toBe(false)
  })

  it('blocks redirects to non-allowlisted hosts', async () => {
    serverRoutes.set('/git.zip', {
      status: 302,
      location: 'https://evil.example.com/git.zip'
    })
    const env: NodeJS.ProcessEnv = {
      PLACEWRIGHT_MANAGED_TOOLS_DIR: managedDir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
    const machineService = {
      scan: vi.fn(async () => makeMachine([]))
    } as unknown as MachineEnvironmentService

    const installer = new ToolInstallerService({
      machineService,
      toolchainService: new ToolchainService({ env, platform: 'win32' }),
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog()
    })

    const result = await installer.installTool({ toolId: 'git', method: 'managed-mingit' })
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/not allowlisted/i)
  })

  it('refuses installRokitTools without explicit trust approval', async () => {
    const machineService = {
      scan: vi.fn(async () => makeMachine([]))
    } as unknown as MachineEnvironmentService
    const toolchainService = new ToolchainService({
      env: {},
      platform: 'win32',
      runner: async () => ({ ok: true, code: 0, stdout: '', stderr: '', error: null })
    })
    const installer = new ToolInstallerService({
      machineService,
      toolchainService,
      supervisor,
      logger,
      platform: 'win32',
      catalog: buildCatalog()
    })

    const result = await installer.installRokitTools({
      tools: ['rojo', 'wally'],
      trustApproved: false
    })
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/trust approval/i)
  })

  it('installs Rokit via self-install and installs global tools when trusted', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = []
    mkdirSync(path.join(rokitHome, 'bin'), { recursive: true })
    const rokitShim = path.join(rokitHome, 'bin', 'rokit.exe')
    const env: NodeJS.ProcessEnv = {
      PLACEWRIGHT_MANAGED_TOOLS_DIR: managedDir,
      ROKIT_HOME: rokitHome,
      PATH: '',
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
    const toolchainService = new ToolchainService({
      env,
      platform: 'win32',
      runner: async (cmd, args) => {
        calls.push({ cmd, args })
        if (args[0] === 'self-install') {
          writeFileSync(rokitShim, 'shim')
          return { ok: true, code: 0, stdout: 'installed', stderr: '', error: null }
        }
        if (args[0] === 'add' && args[1] === '--global') {
          return { ok: true, code: 0, stdout: 'added', stderr: '', error: null }
        }
        return { ok: true, code: 0, stdout: 'ok 1.2.0', stderr: '', error: null }
      }
    })
    const machineService = {
      scan: vi.fn(async () =>
        makeMachine([
          {
            id: 'rokit',
            name: 'Rokit',
            category: 'toolchain',
            required: true,
            installableInApp: true,
            status: existsSync(rokitShim) ? 'ready' : 'missing',
            source: 'rokit',
            version: '1.2.0',
            path: rokitShim,
            pinned: null,
            message: null,
            guidance: [],
            installUrl: null
          }
        ])
      )
    } as unknown as MachineEnvironmentService

    const installer = new ToolInstallerService({
      machineService,
      toolchainService,
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog()
    })

    const rokitRes = await installer.installTool({ toolId: 'rokit' })
    expect(rokitRes.ok).toBe(true)
    expect(calls.some((call) => call.args[0] === 'self-install')).toBe(true)

    const toolsRes = await installer.installRokitTools({
      tools: ['rojo', 'wally'],
      trustApproved: true
    })
    expect(toolsRes.ok).toBe(true)
    expect(calls.some((call) => call.args[0] === 'add' && call.args[1] === '--global' && call.args[2].includes('rojo-rbx/rojo'))).toBe(true)
    expect(calls.some((call) => call.args[0] === 'add' && call.args[1] === '--global' && call.args[2].includes('UpliftGames/wally'))).toBe(true)
  })

  it('installs Roblox Studio in-app via winget when requested', async () => {
    const fakeBin = path.join(tempRoot, 'fake-winget-bin')
    mkdirSync(fakeBin, { recursive: true })
    const logFile = path.join(tempRoot, 'winget-args.txt')
    if (process.platform === 'win32') {
      writeFileSync(
        path.join(fakeBin, 'winget.cmd'),
        `@echo off\r\necho %*>"${logFile}"\r\nexit /b 0\r\n`
      )
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: fakeBin
    }
    const machineService = {
      scan: vi.fn(async () => makeMachine([]))
    } as unknown as MachineEnvironmentService
    const toolchainService = new ToolchainService({
      env,
      platform: 'win32'
    })
    const installer = new ToolInstallerService({
      machineService,
      toolchainService,
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog()
    })

    const res = await installer.installTool({ toolId: 'studio', method: 'winget' })
    expect(res.ok).toBe(true)
    if (process.platform === 'win32') {
      const invoked = readFileSync(logFile, 'utf8')
      expect(invoked).toContain('Roblox.RobloxStudio')
    }
  })

  it('auto-syncs Rojo Studio plugin when missing or Rojo version changes, and skips when unchanged', async () => {
    const robloxDir = path.join(tempRoot, 'roblox')
    const pluginsDir = path.join(robloxDir, 'Plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const env: NodeJS.ProcessEnv = {
      PLACEWRIGHT_ROBLOX_DIR: robloxDir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
    let syncedVersion = ''
    const settingsService = {
      getRojoPluginSyncedVersion: () => syncedVersion,
      setRojoPluginSyncedVersion: (v: string) => {
        syncedVersion = v
      }
    } as unknown as SettingsService

    let rojoVersion = '7.5.1'
    const machineService = {
      scan: vi.fn(async () => ({
        ...makeMachine([
          {
            id: 'rojo',
            name: 'Rojo',
            category: 'toolchain',
            required: true,
            installableInApp: false,
            status: 'ready',
            source: 'rokit',
            version: rojoVersion,
            path: 'C:\\bin\\rojo.exe',
            pinned: null,
            message: null,
            guidance: [],
            installUrl: null
          }
        ]),
        studio: {
          installed: true,
          versionDir: robloxDir,
          studioExecutable: null,
          mcpExecutable: null,
          batchPath: null,
          override: false
        }
      }))
    } as unknown as MachineEnvironmentService

    const installRojoPluginMock = vi.fn(async () => {
      writeFileSync(path.join(pluginsDir, 'RojoManagedPlugin.rbxm'), 'plugin-bytes')
      return { ok: true, code: 0, stdout: 'installed', stderr: '', error: null }
    })
    const toolchainService = {
      installRojoPlugin: installRojoPluginMock
    } as unknown as ToolchainService

    const installer = new ToolInstallerService({
      machineService,
      toolchainService,
      settingsService,
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog()
    })

    // 1. Missing plugin -> installs and records version 7.5.1.
    const first = await installer.syncRojoPluginIfNeeded()
    expect(first.synced).toBe(true)
    expect(syncedVersion).toBe('7.5.1')
    expect(installRojoPluginMock).toHaveBeenCalledTimes(1)

    // 2. Same version and plugin present -> skips.
    const second = await installer.syncRojoPluginIfNeeded()
    expect(second.synced).toBe(false)
    expect(installRojoPluginMock).toHaveBeenCalledTimes(1)

    // 3. Rojo upgraded to 7.6.0 -> re-syncs cleanly.
    rojoVersion = '7.6.0'
    const third = await installer.syncRojoPluginIfNeeded()
    expect(third.synced).toBe(true)
    expect(syncedVersion).toBe('7.6.0')
    expect(installRojoPluginMock).toHaveBeenCalledTimes(2)
  })

  it('reports Node.js runtime status and installs Node.js LTS via winget', async () => {
    const fakeBin = path.join(tempRoot, 'fake-node-bin')
    mkdirSync(fakeBin, { recursive: true })
    const logFile = path.join(tempRoot, 'node-winget.txt')
    if (process.platform === 'win32') {
      writeFileSync(
        path.join(fakeBin, 'winget.cmd'),
        `@echo off\r\necho %*>"${logFile}"\r\nexit /b 0\r\n`
      )
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: fakeBin,
      ProgramFiles: path.join(tempRoot, 'no-pf')
    }
    const machineService = {
      scan: vi.fn(async () => makeMachine([]))
    } as unknown as MachineEnvironmentService
    const installer = new ToolInstallerService({
      machineService,
      toolchainService: new ToolchainService({ env, platform: 'win32' }),
      supervisor,
      logger,
      env,
      platform: 'win32',
      catalog: buildCatalog()
    })

    const nodeStatus = await installer.getNodeRuntimeStatus()
    expect(nodeStatus.installed).toBe(false)
    expect(nodeStatus.wingetAvailable).toBe(process.platform === 'win32')

    const installRes = await installer.installNodeJs()
    expect(installRes.ok).toBe(true)
    if (process.platform === 'win32') {
      expect(readFileSync(logFile, 'utf8')).toContain('OpenJS.NodeJS.LTS')
    }
  })
})
