import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS, type AgentDetection, type StudioInstallationInfo } from '@shared/contracts'
import type { AgentService } from '../../src/main/agents/agentService'
import { MachineEnvironmentService } from '../../src/main/setup/machineEnvironmentService'
import { detectRojoPlugin, getManagedToolsDir } from '../../src/main/setup/managedPaths'
import type { SettingsService } from '../../src/main/settings/settingsService'
import type { ToolCommandRunner } from '../../src/main/scaffold/toolchainService'

function touch(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

function createFakeSettings(activeAgentId = AGENT_IDS.omp): SettingsService {
  return {
    getSettings: () => ({
      activeAgentId,
      agentOverridePaths: {
        [AGENT_IDS.deepseekHarness]: '',
        [AGENT_IDS.omp]: ''
      },
      activeProjectId: '',
      desktopNotifications: true,
      autoCheckUpdates: true,
      defaultPermissionMode: 'ask',
      uiDensity: 'comfortable',
      editorFontSize: 13,
      startupView: 'projects',
      themeMode: 'dark',
      customAgents: [],
      defaultModelByAgent: {},
      defaultEffortByAgent: {},
      defaultPermissionByAgent: {},
      featureAgents: {
        chat: { agentId: null, modelId: null },
        assets: { agentId: null, modelId: null },
        git: { agentId: null, modelId: null }
      }
    }),
    getDefaultProjectsDir: () => ''
  } as unknown as SettingsService
}

function createFakeAgents(readyId: string | null): AgentService {
  const list = (): AgentDetection[] => [
    {
      id: AGENT_IDS.deepseekHarness,
      name: 'DeepSeek Harness',
      status: readyId === AGENT_IDS.deepseekHarness ? 'ready' : 'not-found',
      source: readyId === AGENT_IDS.deepseekHarness ? 'path' : 'none',
      commandPath: readyId === AGENT_IDS.deepseekHarness ? 'C:\\dsh.cmd' : null,
      version: readyId === AGENT_IDS.deepseekHarness ? '1.0.0' : null,
      message: null,
      checkedAt: '2026-01-01T00:00:00.000Z'
    },
    {
      id: AGENT_IDS.omp,
      name: 'omp',
      status: readyId === AGENT_IDS.omp ? 'ready' : 'not-found',
      source: readyId === AGENT_IDS.omp ? 'default' : 'none',
      commandPath: readyId === AGENT_IDS.omp ? 'C:\\omp.exe' : null,
      version: readyId === AGENT_IDS.omp ? '19.8.12' : null,
      message: null,
      checkedAt: '2026-01-01T00:00:00.000Z'
    }
  ]
  return {
    detectAll: async () => list()
  } as unknown as AgentService
}

function createRunner(): ToolCommandRunner {
  return async (command, args) => {
    const base = path.basename(command).toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
    if (args[0] === '--version') {
      const versions: Record<string, string> = {
        git: 'git version 2.56.1.windows.2',
        gh: 'gh version 2.108.0',
        rokit: 'rokit 1.2.0',
        rojo: 'Rojo 7.7.1',
        wally: 'wally 0.3.2',
        selene: 'selene 0.33.0',
        stylua: 'stylua 2.6.0',
        lune: 'lune 0.11.2'
      }
      return {
        ok: true,
        code: 0,
        stdout: versions[base] ?? `${base} 1.0.0`,
        stderr: '',
        error: null
      }
    }
    return { ok: false, code: 1, stdout: '', stderr: 'unexpected', error: null }
  }
}

describe('MachineEnvironmentService & detectRojoPlugin', () => {
  let tempRoot: string
  let localAppData: string
  let homeDir: string
  let managedDir: string
  let robloxDir: string
  let rokitHome: string
  let env: NodeJS.ProcessEnv

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-machine-env-'))
    localAppData = path.join(tempRoot, 'localappdata')
    homeDir = path.join(tempRoot, 'home')
    managedDir = path.join(tempRoot, 'managed')
    robloxDir = path.join(tempRoot, 'Roblox')
    rokitHome = path.join(homeDir, '.rokit')
    mkdirSync(localAppData, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(managedDir, { recursive: true })
    mkdirSync(robloxDir, { recursive: true })
    env = {
      PATH: '',
      HOME: homeDir,
      USERPROFILE: homeDir,
      LOCALAPPDATA: localAppData,
      ProgramFiles: path.join(tempRoot, 'empty-program-files'),
      'ProgramFiles(x86)': path.join(tempRoot, 'empty-program-files-x86'),
      ROKIT_HOME: rokitHome,
      ROBLUE_MANAGED_TOOLS_DIR: managedDir,
      ROBLUE_ROBLOX_DIR: robloxDir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
    }
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('detects missing tools when machine is clean', async () => {
    const service = new MachineEnvironmentService({
      agentService: createFakeAgents(null),
      settingsService: createFakeSettings(),
      studioService: {
        getInstallationSnapshot: async () => ({
          info: {
            installed: false,
            versionDir: null,
            studioExecutable: null,
            mcpExecutable: null,
            batchPath: null,
            override: false
          } as StudioInstallationInfo,
          error: null
        })
      },
      env,
      platform: 'win32',
      runner: createRunner()
    })

    const status = await service.scan()
    expect(status.ready).toBe(false)
    expect(status.coreReady).toBe(false)
    expect(status.studioReady).toBe(false)
    expect(status.agentReady).toBe(false)
    expect(status.managedToolsDir).toBe(getManagedToolsDir(env, 'win32'))
    expect(status.requiredMissing).toEqual(
      expect.arrayContaining(['git', 'rokit', 'rojo', 'wally', 'lune', 'studio', 'rojo-plugin', 'agent'])
    )
    const studioTool = status.tools.find((tool) => tool.id === 'studio')
    expect(studioTool?.installableInApp).toBe(true)
    const luneTool = status.tools.find((tool) => tool.id === 'lune')
    expect(luneTool?.required).toBe(true)
  })

  it('detects managed MinGit, Rokit tools, StudioMCP, local Rojo plugin, and ready agent', async () => {
    touch(path.join(managedDir, 'git', 'cmd', 'git.exe'))
    touch(path.join(managedDir, 'gh', 'bin', 'gh.exe'))
    for (const tool of ['rokit', 'rojo', 'wally', 'selene', 'stylua', 'lune']) {
      touch(path.join(rokitHome, 'bin', `${tool}.exe`))
    }
    touch(path.join(robloxDir, 'Plugins', 'Rojo.rbxm'), 'binary')

    const service = new MachineEnvironmentService({
      agentService: createFakeAgents(AGENT_IDS.omp),
      settingsService: createFakeSettings(AGENT_IDS.omp),
      studioService: {
        getInstallationSnapshot: async () => ({
          info: {
            installed: true,
            versionDir: path.join(robloxDir, 'Versions', 'version-1'),
            studioExecutable: path.join(robloxDir, 'Versions', 'version-1', 'RobloxStudioBeta.exe'),
            mcpExecutable: path.join(robloxDir, 'Versions', 'version-1', 'StudioMCP.exe'),
            batchPath: null,
            override: false
          },
          error: null
        })
      },
      env,
      platform: 'win32',
      runner: createRunner()
    })

    const status = await service.scan()
    expect(status.ready).toBe(true)
    expect(status.coreReady).toBe(true)
    expect(status.studioReady).toBe(true)
    expect(status.agentReady).toBe(true)
    expect(status.requiredMissing).toEqual([])

    const git = status.tools.find((tool) => tool.id === 'git')
    expect(git?.source).toBe('managed')
    expect(git?.version).toBe('2.56.1.windows.2')

    const rokit = status.tools.find((tool) => tool.id === 'rokit')
    expect(rokit?.source).toBe('rokit')

    const plugin = status.tools.find((tool) => tool.id === 'rojo-plugin')
    expect(plugin?.status).toBe('ready')
    expect(plugin?.source).toBe('plugin-local')
  })

  it('detects Rojo plugin installed from Creator Store (asset 13916111004)', () => {
    touch(path.join(robloxDir, '12345678', 'InstalledPlugins', '13916111004', 'settings.json'), '{}')
    const plugin = detectRojoPlugin(env, 'win32')
    expect(plugin.installed).toBe(true)
    expect(plugin.source).toBe('creator-store')
    expect(plugin.path).toContain('13916111004')
  })
})
