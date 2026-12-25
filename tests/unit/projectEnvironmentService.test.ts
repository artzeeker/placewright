import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentDetection,
  Project,
  ProjectEnvironmentStatus,
  StudioInstallationInfo,
  ToolchainOutcome
} from '@shared/contracts'
import { ProjectEnvironmentService } from '../../src/main/environment/projectEnvironmentService'
import { readRojoPluginVersion } from '../../src/main/setup/managedPaths'
import type { ProjectService } from '../../src/main/projects/projectService'
import type {
  ToolCommandOptions,
  ToolCommandResult,
  ToolCommandRunner
} from '../../src/main/scaffold/toolchainService'

const TOOLS = ['rokit', 'rojo', 'wally', 'selene', 'stylua', 'lune', 'git', 'gh']

function touch(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '')
}

function ok(stdout = ''): ToolCommandResult {
  return { ok: true, code: 0, stdout, stderr: '', error: null }
}

function fail(stderr: string): ToolCommandResult {
  return { ok: false, code: 1, stdout: '', stderr, error: null }
}

function successOutcome(): ToolchainOutcome {
  return {
    attempted: true,
    toolsInstalled: true,
    buildVerified: true,
    error: null,
    guidance: []
  }
}

function studioReady(): {
  info: StudioInstallationInfo
  error: string | null
} {
  return {
    info: {
      installed: true,
      versionDir: 'C:\\Roblox\\Versions\\version-test',
      studioExecutable: 'RobloxStudioBeta.exe',
      mcpExecutable: 'StudioMCP.exe',
      batchPath: null,
      override: false
    },
    error: null
  }
}

function studioMissing(): {
  info: StudioInstallationInfo
  error: string | null
} {
  return {
    info: {
      installed: false,
      versionDir: null,
      studioExecutable: null,
      mcpExecutable: null,
      batchPath: null,
      override: false
    },
    error: null
  }
}

function readyAgent(): AgentDetection {
  return {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    status: 'ready',
    source: 'override',
    commandPath: 'C:\\tools\\dsh.cmd',
    version: '1.2.3',
    message: null,
    checkedAt: '2026-01-01T00:00:00.000Z'
  }
}

function missingAgent(): AgentDetection {
  return {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    status: 'not-found',
    source: 'none',
    commandPath: null,
    version: null,
    message: 'DeepSeek Harness was not found.',
    checkedAt: '2026-01-01T00:00:00.000Z'
  }
}

function createRunner(overrides: {
  versions?: Record<string, string>
  failTools?: string[]
} = {}): { runner: ToolCommandRunner; calls: Array<{ command: string; args: string[]; cwd?: string }> } {
  const calls: Array<{ command: string; args: string[]; cwd?: string }> = []
  const failTools = new Set(overrides.failTools ?? [])
  const defaultVersions: Record<string, string> = {
    rokit: 'rokit 1.2.0',
    rojo: 'Rojo 7.7.1',
    wally: 'wally 0.3.2',
    selene: 'selene 0.33.0',
    stylua: 'stylua 2.6.0',
    lune: 'lune 0.11.2',
    git: 'git version 2.56.1.windows.2',
    gh: 'gh version 2.62.0 (2025-01-01)'
  }
  const versions = { ...defaultVersions, ...(overrides.versions ?? {}) }
  const runner: ToolCommandRunner = async (
    command: string,
    args: string[],
    options: ToolCommandOptions
  ) => {
    calls.push({ command, args, cwd: options.cwd })
    const base = path.basename(command).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '')
    if (failTools.has(base)) {
      return fail(`${base} failed to start`)
    }
    if (args[0] === '--version') {
      return ok(versions[base] ?? `${base} 1.0.0`)
    }
    return fail(`Unexpected command: ${command} ${args.join(' ')}`)
  }
  return { runner, calls }
}

describe('ProjectEnvironmentService', () => {
  let tempRoot: string
  let homeDir: string
  let fakeBin: string
  let projectDir: string
  let env: NodeJS.ProcessEnv
  let project: Project

  function makeProject(projectId = 'project-1'): Project {
    return {
      id: projectId,
      name: 'Demo',
      path: projectDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: null,
      exists: true,
      isGitRepo: true
    }
  }

  function installFakeTools(tools: string[] = TOOLS): void {
    for (const tool of tools) {
      touch(path.join(fakeBin, `${tool}.exe`))
    }
    if (tools.includes('rojo') && env.PLACEWRIGHT_ROBLOX_DIR) {
      touch(path.join(env.PLACEWRIGHT_ROBLOX_DIR, 'Plugins', 'Rojo.rbxm'))
    }
  }

  function writeRokitProject(): void {
    writeFileSync(
      path.join(projectDir, 'rokit.toml'),
      [
        '[tools]',
        'rojo = "rojo-rbx/rojo@7.7.1"',
        'wally = "UpliftGames/wally@0.3.2"',
        'selene = "Kampfkarren/selene@0.33.0"',
        'stylua = "JohnnyMorganz/StyLua@2.6.0"',
        'lune = "lune-org/lune@0.11.2"',
        ''
      ].join('\n')
    )
    writeFileSync(
      path.join(projectDir, 'default.project.json'),
      '{"name":"Demo"}\n'
    )
    writeFileSync(path.join(projectDir, 'wally.toml'), '[package]\nname = "demo/demo"\n')
    writeFileSync(path.join(projectDir, 'selene.toml'), 'std = "roblox"\n')
    writeFileSync(path.join(projectDir, 'stylua.toml'), 'column_width = 100\n')
  }

  function createService(options: {
    runner?: ToolCommandRunner
    env?: NodeJS.ProcessEnv
    agent?: AgentDetection
    studio?: ReturnType<typeof studioReady>
    toolchain?: { installFromRokit: (projectPath: string) => Promise<ToolchainOutcome> }
    cacheTtlMs?: number
  } = {}): {
    service: ProjectEnvironmentService
    toolchain: { installFromRokit: ReturnType<typeof vi.fn> }
  } {
    const projectService = {
      findById: vi.fn((projectId: string) =>
        projectId === project.id ? makeProject(projectId) : null
      )
    } as unknown as ProjectService
    const toolchain = {
      installFromRokit: vi.fn(
        options.toolchain?.installFromRokit ??
          (async () => successOutcome())
      )
    }
    const service = new ProjectEnvironmentService({
      projectService,
      toolchain,
      env: options.env ?? env,
      platform: 'win32',
      runner: options.runner ?? createRunner().runner,
      getAgentDetection: async () => options.agent ?? readyAgent(),
      getStudioSnapshot: async () => options.studio ?? studioReady(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      cacheTtlMs: options.cacheTtlMs ?? 10_000
    })
    return { service, toolchain }
  }

  function toolStatus(status: ProjectEnvironmentStatus, id: string) {
    return status.tools.find((tool) => tool.id === id)
  }

  function featureGate(status: ProjectEnvironmentStatus, id: string) {
    return status.features.find((feature) => feature.id === id)
  }

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-env-test-'))
    homeDir = path.join(tempRoot, 'home')
    fakeBin = path.join(tempRoot, 'bin')
    projectDir = path.join(tempRoot, 'project')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(fakeBin, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    env = {
      PATH: fakeBin,
      USERPROFILE: homeDir,
      HOME: homeDir,
      LOCALAPPDATA: path.join(tempRoot, 'local'),
      ProgramFiles: path.join(tempRoot, 'program-files'),
      PLACEWRIGHT_ROBLOX_DIR: path.join(tempRoot, 'Roblox')
    }
    project = makeProject()
    writeRokitProject()
    installFakeTools()
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('reports a ready environment with versions, pins, and enabled feature gates', async () => {
    const { runner, calls } = createRunner()
    const { service } = createService({ runner })

    const status = await service.status(project.id)

    expect(status).toMatchObject({
      projectId: project.id,
      projectPath: projectDir,
      ready: true,
      requiredMissing: [],
      summary: 'Project environment is ready.',
      checkedAt: '2026-01-02T03:04:05.000Z',
      setup: { available: true, reason: null }
    })
    expect(status.tools).toHaveLength(11)
    expect(toolStatus(status, 'rojo-plugin')).toMatchObject({
      required: true,
      status: 'ready'
    })
    expect(toolStatus(status, 'rokit')).toMatchObject({
      status: 'ready',
      version: '1.2.0',
      required: true,
      path: path.resolve(fakeBin, 'rokit.exe')
    })
    expect(toolStatus(status, 'rojo')).toMatchObject({
      status: 'ready',
      version: '7.7.1',
      pinned: 'rojo-rbx/rojo@7.7.1',
      required: true
    })
    expect(toolStatus(status, 'selene')).toMatchObject({
      status: 'ready',
      version: '0.33.0',
      pinned: 'Kampfkarren/selene@0.33.0',
      required: true
    })
    expect(toolStatus(status, 'lune')).toMatchObject({
      status: 'ready',
      version: '0.11.2',
      required: true
    })
    expect(toolStatus(status, 'git')).toMatchObject({
      status: 'ready',
      version: '2.56.1.windows.2',
      required: true
    })
    expect(toolStatus(status, 'gh')).toMatchObject({
      status: 'ready',
      version: '2.62.0',
      required: false
    })
    expect(toolStatus(status, 'agent')).toMatchObject({
      status: 'ready',
      version: '1.2.3',
      path: 'C:\\tools\\dsh.cmd',
      required: false
    })
    expect(toolStatus(status, 'studio')).toMatchObject({
      status: 'ready',
      required: true
    })
    for (const feature of status.features) {
      expect(feature.enabled).toBe(true)
      expect(feature.missingTools).toEqual([])
      expect(feature.message).toBeNull()
    }
    // Every tool version is checked inside the project folder.
    const versionCalls = calls.filter((call) => call.args[0] === '--version')
    expect(versionCalls.length).toBeGreaterThanOrEqual(8)
    expect(versionCalls.every((call) => call.cwd === projectDir)).toBe(true)
  })

  it('reports missing required tools, blocks features, and disables setup when Rokit is missing', async () => {
    const { runner, calls } = createRunner()
    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      HOME: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-program-files')
    }
    const { service } = createService({
      runner,
      env: emptyEnv,
      studio: studioMissing(),
      agent: missingAgent()
    })

    const status = await service.status(project.id)

    expect(status.ready).toBe(false)
    expect(status.requiredMissing).toEqual(
      expect.arrayContaining([
        'rokit',
        'rojo',
        'wally',
        'selene',
        'stylua',
        'lune',
        'git',
        'studio'
      ])
    )
    expect(status.requiredMissing).not.toContain('gh')
    expect(status.requiredMissing).not.toContain('agent')
    expect(status.summary).toMatch(/^Setup needed:/)
    expect(status.setup.available).toBe(false)
    expect(status.setup.reason).toMatch(/Rokit/i)
    expect(toolStatus(status, 'rokit')).toMatchObject({
      status: 'missing',
      path: null,
      guidance: expect.arrayContaining([expect.stringMatching(/Rokit/i)])
    })
    expect(toolStatus(status, 'gh')).toMatchObject({
      status: 'missing',
      required: false
    })
    expect(toolStatus(status, 'agent')).toMatchObject({
      status: 'missing',
      required: false,
      message: 'DeepSeek Harness was not found.'
    })
    expect(featureGate(status, 'code.format')).toMatchObject({
      enabled: false,
      missingTools: ['stylua']
    })
    expect(featureGate(status, 'code.lint')).toMatchObject({
      enabled: false,
      missingTools: ['selene']
    })
    expect(featureGate(status, 'studio.rojo')).toMatchObject({
      enabled: false,
      missingTools: ['rojo', 'rojo-plugin']
    })
    expect(featureGate(status, 'studio.playtest')).toMatchObject({
      enabled: false,
      missingTools: ['studio']
    })
    expect(featureGate(status, 'github')).toMatchObject({
      enabled: false,
      missingTools: ['git', 'gh']
    })
    expect(featureGate(status, 'chat')).toMatchObject({
      enabled: false,
      missingTools: ['agent']
    })
    expect(calls).toHaveLength(0)
  })

  it('marks broken tools and pinned-version mismatches as blocking their features', async () => {
    const { runner } = createRunner({
      failTools: ['stylua'],
      versions: { rojo: 'Rojo 7.7.0' }
    })
    const { service } = createService({ runner })

    const status = await service.status(project.id)

    expect(status.ready).toBe(false)
    expect(toolStatus(status, 'rojo')).toMatchObject({
      status: 'broken',
      version: '7.7.0',
      message: expect.stringMatching(/does not match the pinned version 7\.7\.1/i)
    })
    expect(toolStatus(status, 'stylua')).toMatchObject({
      status: 'broken',
      version: null,
      message: expect.stringMatching(/could not run/i)
    })
    expect(featureGate(status, 'studio.rojo')).toMatchObject({
      enabled: false,
      missingTools: ['rojo']
    })
    expect(featureGate(status, 'code.format')).toMatchObject({
      enabled: false,
      missingTools: ['stylua']
    })
    expect(featureGate(status, 'code.lint')).toMatchObject({ enabled: true })
  })

  it('treats missing optional workspace tools as optional while blocking only their features', async () => {
    rmSync(path.join(fakeBin, 'gh.exe'))
    const { service } = createService({ agent: missingAgent() })

    const status = await service.status(project.id)

    expect(status.ready).toBe(true)
    expect(status.requiredMissing).toEqual([])
    expect(toolStatus(status, 'gh')).toMatchObject({
      status: 'missing',
      required: false
    })
    expect(toolStatus(status, 'agent')).toMatchObject({
      status: 'missing',
      required: false
    })
    expect(featureGate(status, 'git')).toMatchObject({ enabled: true })
    expect(featureGate(status, 'github')).toMatchObject({
      enabled: false,
      missingTools: ['gh']
    })
    expect(featureGate(status, 'chat')).toMatchObject({
      enabled: false,
      missingTools: ['agent']
    })
    expect(featureGate(status, 'studio.playtest')).toMatchObject({ enabled: true })
  })

  it('requires no Rokit for projects without rokit.toml and disables setup', async () => {
    rmSync(path.join(projectDir, 'rokit.toml'))
    rmSync(path.join(projectDir, 'selene.toml'))
    rmSync(path.join(projectDir, 'stylua.toml'))
    rmSync(path.join(fakeBin, 'rokit.exe'))
    const { service } = createService()

    const status = await service.status(project.id)

    expect(toolStatus(status, 'rokit')).toMatchObject({
      status: 'missing',
      required: false
    })
    expect(status.requiredMissing).toEqual([])
    expect(status.ready).toBe(true)
    expect(status.setup.available).toBe(false)
    expect(status.setup.reason).toMatch(/no rokit\.toml/i)
  })

  it('uses PLACEWRIGHT_ROJO_PATH and reports invalid overrides as broken', async () => {
    const overrideRojo = path.join(tempRoot, 'custom-bin', 'my-rojo.cmd')
    touch(overrideRojo)
    const { runner, calls } = createRunner({
      versions: { 'my-rojo': 'Rojo 7.7.1' }
    })
    const { service } = createService({
      runner,
      env: { ...env, PLACEWRIGHT_ROJO_PATH: overrideRojo }
    })

    const ready = await service.status(project.id)
    expect(toolStatus(ready, 'rojo')).toMatchObject({
      status: 'ready',
      path: path.resolve(overrideRojo)
    })
    expect(
      calls.some(
        (call) =>
          path.basename(call.command).toLowerCase() === 'my-rojo.cmd' &&
          call.args[0] === '--version'
      )
    ).toBe(true)

    const { service: brokenService } = createService({
      runner,
      env: {
        ...env,
        PLACEWRIGHT_ROJO_PATH: path.join(tempRoot, 'missing-rojo.cmd')
      }
    })
    const broken = await brokenService.status(project.id)
    expect(toolStatus(broken, 'rojo')).toMatchObject({
      status: 'broken',
      message: expect.stringContaining('PLACEWRIGHT_ROJO_PATH')
    })
    expect(featureGate(broken, 'studio.rojo')?.enabled).toBe(false)
  })

  it('caches status, bypasses the cache on refresh, and invalidates explicitly', async () => {
    const { runner, calls } = createRunner()
    const { service } = createService({ runner })

    await service.status(project.id)
    const firstCallCount = calls.length
    await service.status(project.id)
    expect(calls).toHaveLength(firstCallCount)

    await service.status(project.id, true)
    expect(calls.length).toBeGreaterThan(firstCallCount)

    const afterRefresh = calls.length
    service.invalidate(project.id)
    await service.status(project.id)
    expect(calls.length).toBeGreaterThan(afterRefresh)
  })

  it('runs project setup through the toolchain and returns the refreshed status', async () => {
    const install = vi.fn(async () => successOutcome())
    const { service } = createService({
      toolchain: { installFromRokit: install }
    })

    const result = await service.setup(project.id)

    expect(install).toHaveBeenCalledWith(projectDir)
    expect(result.outcome).toEqual(successOutcome())
    expect(result.status.ready).toBe(true)
    expect(result.status.setup.available).toBe(true)
  })

  it('validates the project and returns missing-folder errors', async () => {
    const { service } = createService()
    await expect(service.status('missing-project')).rejects.toThrow(/Project not found/i)

    const projectService = {
      findById: vi.fn(() => ({
        ...project,
        path: path.join(tempRoot, 'gone'),
        exists: false
      }))
    } as unknown as ProjectService
    const missingService = new ProjectEnvironmentService({
      projectService,
      toolchain: { installFromRokit: async () => successOutcome() },
      env,
      platform: 'win32',
      runner: createRunner().runner
    })
    await expect(missingService.status(project.id)).rejects.toThrow(
      /Project folder not found/i
    )
  })

  it('requires Rojo Studio plugin for Roblox projects and blocks studio.rojo when missing', async () => {
    rmSync(path.join(env.PLACEWRIGHT_ROBLOX_DIR!, 'Plugins', 'Rojo.rbxm'))
    const { service } = createService()
    const status = await service.status(project.id)
    expect(status.ready).toBe(false)
    expect(status.requiredMissing).toContain('rojo-plugin')
    expect(toolStatus(status, 'rojo-plugin')).toMatchObject({
      required: true,
      status: 'missing',
      installUrl: null
    })
    expect(featureGate(status, 'studio.rojo')).toMatchObject({
      enabled: false,
      missingTools: ['rojo-plugin']
    })
  })

  it('reads Rojo plugin versions from binary .rbxm and XML .rbxmx files', () => {
    const binaryPath = path.join(tempRoot, 'RojoManagedPlugin.rbxm')
    const versionBytes = Buffer.from('7.7.1', 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32LE(versionBytes.length, 0)
    writeFileSync(
      binaryPath,
      Buffer.concat([
        Buffer.from('<roblox!\x89\xff\r\n\x1a\n', 'latin1'),
        Buffer.from('VersionPROP\x19\x00\x00\x00\x17\x00\x00\x00\x00\x00\x00\x00\xf0\x08\x03\x00\x00\x00', 'latin1'),
        Buffer.from('\x05\x00\x00\x00Value\x01', 'latin1'),
        lenBuf,
        versionBytes,
        Buffer.from('PRNT', 'ascii')
      ])
    )
    expect(readRojoPluginVersion(binaryPath)).toBe('7.7.1')

    const xmlPath = path.join(tempRoot, 'Rojo.rbxmx')
    writeFileSync(
      xmlPath,
      '<roblox version="4"><Item class="StringValue"><Properties><string name="Name">Version</string><string name="Value">7.8.1</string></Properties></Item></roblox>'
    )
    expect(readRojoPluginVersion(xmlPath)).toBe('7.8.1')

    const plainPath = path.join(tempRoot, 'Fake.rbxm')
    writeFileSync(plainPath, 'plugin')
    expect(readRojoPluginVersion(plainPath)).toBeNull()
  })

  it('reports same-major plugin mismatches as ready with warning and cross-major as broken', async () => {
    const makeBinary = (ver: string): Buffer => {
      const vb = Buffer.from(ver, 'ascii')
      const lb = Buffer.alloc(4)
      lb.writeUInt32LE(vb.length, 0)
      return Buffer.concat([
        Buffer.from('VersionPROP\x00\x00\x00', 'latin1'),
        Buffer.from('\x05\x00\x00\x00Value\x01', 'latin1'),
        lb,
        vb
      ])
    }
    const rokitPath = path.join(projectDir, 'rokit.toml')
    writeFileSync(rokitPath, readFileSync(rokitPath, 'utf8').replace('7.7.1', '7.8.1'))
    const pluginPath = path.join(env.PLACEWRIGHT_ROBLOX_DIR!, 'Plugins', 'Rojo.rbxm')
    writeFileSync(pluginPath, makeBinary('7.7.1'))
    const { service } = createService({
      runner: createRunner({ versions: { rojo: 'Rojo 7.8.1' } }).runner
    })
    const minorMismatch = await service.status(project.id)
    expect(toolStatus(minorMismatch, 'rojo-plugin')).toMatchObject({
      status: 'ready',
      version: '7.7.1',
      pinned: '7.8.1',
      message: expect.stringMatching(/does not match project Rojo 7\.8\.1/)
    })
    expect(featureGate(minorMismatch, 'studio.rojo')?.enabled).toBe(true)

    writeFileSync(pluginPath, makeBinary('6.2.0'))
    const majorMismatch = await service.status(project.id, true)
    expect(toolStatus(majorMismatch, 'rojo-plugin')).toMatchObject({
      status: 'broken',
      version: '6.2.0',
      pinned: '7.8.1',
      message: expect.stringMatching(/incompatible with project Rojo 7\.8\.1/)
    })
    expect(featureGate(majorMismatch, 'studio.rojo')).toMatchObject({
      enabled: false,
      missingTools: ['rojo-plugin']
    })
  })
})
