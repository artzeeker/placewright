import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupManifest,
  type ScaffoldCreateRequest,
  type ScaffoldPreflight,
  type ToolchainOutcome
} from '@shared/contracts'
import { Logger } from '../../src/main/logging/logger'
import { readManifest, parseManifest } from '../../src/main/scaffold/manifest'
import { ScaffoldService, validateProjectName } from '../../src/main/scaffold/scaffoldService'
import { starterPlaceRelativePath, toWallySlug } from '../../src/main/scaffold/template'
import type { ScaffoldToolchain } from '../../src/main/scaffold/toolchainService'
import { TOOLCHAIN_PINS } from '../../src/main/scaffold/toolchainPins'

interface ToolchainCalls {
  preflight: number
  initGit: string[]
  installs: Array<{ projectDir: string; manifest: RbxSetupManifest }>
}

interface FakeToolchain extends ScaffoldToolchain {
  calls: ToolchainCalls
}

const availableTool = {
  available: true,
  version: '1.2.0',
  path: 'C:\\fake\\tool.exe',
  message: null
}

function createFakeToolchain(options: {
  preflight?: () => Promise<ScaffoldPreflight>
  initGit?: (projectDir: string) => Promise<void>
  install?: (projectDir: string, manifest: RbxSetupManifest) => Promise<ToolchainOutcome>
} = {}): FakeToolchain {
  const calls: ToolchainCalls = { preflight: 0, initGit: [], installs: [] }
  const defaultOutcome = (): ToolchainOutcome => ({
    attempted: true,
    toolsInstalled: true,
    buildVerified: true,
    error: null,
    guidance: []
  })
  return {
    calls,
    async preflight() {
      calls.preflight += 1
      if (options.preflight) return options.preflight()
      return { rokit: availableTool, git: availableTool }
    },
    async initGit(projectDir) {
      calls.initGit.push(projectDir)
      if (options.initGit) return options.initGit(projectDir)
    },
    async install(projectDir, manifest) {
      calls.installs.push({ projectDir, manifest })
      if (options.install) return options.install(projectDir, manifest)
      return defaultOutcome()
    }
  }
}

function request(overrides: Partial<ScaffoldCreateRequest> = {}): ScaffoldCreateRequest {
  return {
    projectName: 'Test Game',
    parentDir: '',
    templateId: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
    tools: { selene: true, stylua: true, lune: false },
    gitInit: true,
    installToolchain: true,
    ...overrides
  }
}

describe('ScaffoldService', () => {
  let tempRoot: string
  let parentDir: string
  let fakeToolchain: FakeToolchain
  let service: ScaffoldService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-scaffold-test-'))
    parentDir = path.join(tempRoot, 'projects')
    mkdirSync(parentDir, { recursive: true })
    fakeToolchain = createFakeToolchain()
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      appVersion: '0.1.0'
    })
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('validates project names while allowing spaces and Thai', () => {
    expect(validateProjectName('  เกม นักผจญภัย  ')).toBe('เกม นักผจญภัย')
    expect(validateProjectName('Neon Runners')).toBe('Neon Runners')

    for (const invalid of [
      '',
      '   ',
      'a/b',
      'a\\b',
      'bad:name',
      'name.',
      '.',
      '..',
      'CON',
      'lpt1.txt',
      'x'.repeat(81)
    ]) {
      expect(() => validateProjectName(invalid)).toThrow()
    }
  })

  it('creates a full scaffold with Unicode paths, pinned tools, Git, and manifest roundtrip', async () => {
    const unicodeParent = path.join(tempRoot, 'โปรเจ็ค ใหม่')
    mkdirSync(unicodeParent, { recursive: true })
    const projectName = 'เกม นักผจญภัย'

    const result = await service.create(
      request({
        projectName,
        parentDir: unicodeParent,
        tools: { selene: true, stylua: true, lune: true },
        gitInit: true,
        installToolchain: true
      })
    )

    const target = path.join(unicodeParent, projectName)
    expect(result.targetPath).toBe(path.resolve(target))
    expect(result.gitInitialized).toBe(true)
    expect(result.toolchain).toEqual({
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    })

    expect(fakeToolchain.calls.preflight).toBe(1)
    expect(fakeToolchain.calls.initGit).toEqual([path.resolve(target)])
    expect(fakeToolchain.calls.installs).toHaveLength(1)
    expect(fakeToolchain.calls.installs[0].projectDir).toBe(path.resolve(target))
    expect(fakeToolchain.calls.installs[0].manifest).toEqual(result.manifest)

    expect(result.manifest).toMatchObject({
      schemaVersion: 1,
      template: {
        id: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
        name: 'Luau + Rojo starter',
        version: 1
      },
      project: { name: projectName },
      createdAt: '2026-01-02T03:04:05.000Z',
      generator: { name: 'Placewright', version: '0.1.0' },
      options: { gitInit: true }
    })
    expect(result.manifest.toolchain).toEqual({
      manager: 'rokit',
      manifest: 'rokit.toml',
      tools: {
        rojo: TOOLCHAIN_PINS.rojo,
        wally: TOOLCHAIN_PINS.wally,
        selene: TOOLCHAIN_PINS.selene,
        stylua: TOOLCHAIN_PINS.stylua,
        lune: TOOLCHAIN_PINS.lune
      }
    })

    for (const relativePath of [
      '.gitignore',
      '.rbxsetup.json',
      'AGENTS.md',
      'README.md',
      'default.project.json',
      'rokit.toml',
      'wally.toml',
      'selene.toml',
      'stylua.toml',
      'scripts/hello.luau',
      'src/client/init.client.luau',
      'src/server/init.server.luau',
      'src/shared/init.luau',
      starterPlaceRelativePath(projectName)
    ]) {
      expect(existsSync(path.join(target, ...relativePath.split('/')))).toBe(true)
    }

    const gitignore = readFileSync(path.join(target, '.gitignore'), 'utf8')
    expect(gitignore).toContain('/build/')
    expect(gitignore).toContain('*.rbxlx.lock')
    expect(gitignore).not.toMatch(/^\*\.rbxlx$/m)
    expect(gitignore).not.toMatch(/^\*\.rbxl$/m)

    const rojoProject = JSON.parse(
      readFileSync(path.join(target, 'default.project.json'), 'utf8')
    ) as {
      name: string
      tree: {
        Workspace?: unknown
        ReplicatedStorage: {
          $ignoreUnknownInstances?: boolean
          Shared: { $path: string }
        }
        ServerScriptService: {
          $ignoreUnknownInstances?: boolean
          Server: { $path: string }
        }
        StarterPlayer: {
          $ignoreUnknownInstances?: boolean
          StarterPlayerScripts: {
            $ignoreUnknownInstances?: boolean
            Client: { $path: string }
          }
        }
      }
      syncbackRules?: unknown
    }
    expect(rojoProject.name).toBe(projectName)
    expect(rojoProject.tree.Workspace).toBeUndefined()
    expect(rojoProject.syncbackRules).toBeUndefined()
    expect(rojoProject.tree.ReplicatedStorage.$ignoreUnknownInstances).toBe(true)
    expect(rojoProject.tree.ReplicatedStorage.Shared.$path).toBe('src/shared')
    expect(rojoProject.tree.ServerScriptService.$ignoreUnknownInstances).toBe(true)
    expect(rojoProject.tree.ServerScriptService.Server.$path).toBe('src/server')
    expect(rojoProject.tree.StarterPlayer.$ignoreUnknownInstances).toBe(true)
    expect(rojoProject.tree.StarterPlayer.StarterPlayerScripts.$ignoreUnknownInstances).toBe(true)
    expect(rojoProject.tree.StarterPlayer.StarterPlayerScripts.Client.$path).toBe('src/client')

    const placeXml = readFileSync(
      path.join(target, ...starterPlaceRelativePath(projectName).split('/')),
      'utf8'
    )
    for (const marker of [
      'rbxassetid://6372755229',
      'rbxasset://textures/SpawnLocation.png',
      'rbxassetid://6444884337',
      'Use2022MaterialsXml',
      'SunRaysEffect',
      'BloomEffect',
      'DepthOfFieldEffect',
      '<token name="LightingStyle">1</token>',
      '<token name="Technology">3</token>',
      'class="Terrain"',
      'class="Camera"'
    ]) {
      expect(placeXml).toContain(marker)
    }

    const rokitManifest = readFileSync(path.join(target, 'rokit.toml'), 'utf8')
    expect(rokitManifest).toContain(`rojo = "${TOOLCHAIN_PINS.rojo}"`)
    expect(rokitManifest).toContain(`wally = "${TOOLCHAIN_PINS.wally}"`)
    expect(rokitManifest).toContain(`selene = "${TOOLCHAIN_PINS.selene}"`)
    expect(rokitManifest).toContain(`stylua = "${TOOLCHAIN_PINS.stylua}"`)
    expect(rokitManifest).toContain(`lune = "${TOOLCHAIN_PINS.lune}"`)

    const wallyManifest = readFileSync(path.join(target, 'wally.toml'), 'utf8')
    expect(wallyManifest).toContain('[package]')
    expect(wallyManifest).toContain('name = "placewright/game"')
    expect(wallyManifest).toContain('realm = "shared"')

    const agentsGuide = readFileSync(path.join(target, 'AGENTS.md'), 'utf8')
    expect(agentsGuide).toMatch(/Placewright/)
    expect(agentsGuide).toMatch(/tracked directly in Git/i)
    expect(agentsGuide).toMatch(/code-only/i)
    expect(agentsGuide).toMatch(/Rojo/)
    expect(agentsGuide).toMatch(/Studio MCP/)
    expect(agentsGuide).toMatch(/never commit secrets/i)

    const readBack = await readManifest(target)
    expect(readBack).toEqual(result.manifest)
    expect(
      JSON.parse(readFileSync(path.join(target, '.rbxsetup.json'), 'utf8'))
    ).toEqual(result.manifest)
  })

  it('omits optional tools and skips prerequisites when not requested', async () => {
    fakeToolchain = createFakeToolchain({
      preflight: async () => {
        throw new Error('preflight should not be called')
      }
    })
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      appVersion: '0.1.0'
    })

    const result = await service.create(
      request({
        projectName: 'Plain Game',
        parentDir,
        tools: { selene: false, stylua: false, lune: false },
        gitInit: false,
        installToolchain: false
      })
    )

    expect(fakeToolchain.calls.preflight).toBe(0)
    expect(fakeToolchain.calls.initGit).toHaveLength(0)
    expect(fakeToolchain.calls.installs).toHaveLength(0)
    expect(result.gitInitialized).toBe(false)
    expect(result.manifest.toolchain.tools).toEqual({
      rojo: TOOLCHAIN_PINS.rojo,
      wally: TOOLCHAIN_PINS.wally,
      selene: null,
      stylua: null,
      lune: null
    })
    expect(result.toolchain.attempted).toBe(false)
    expect(result.toolchain.toolsInstalled).toBe(false)
    expect(result.toolchain.guidance.join(' ')).toMatch(/skipped/i)

    const target = result.targetPath
    expect(existsSync(path.join(target, 'selene.toml'))).toBe(false)
    expect(existsSync(path.join(target, 'stylua.toml'))).toBe(false)
    expect(existsSync(path.join(target, 'scripts', 'hello.luau'))).toBe(false)
    const rokitManifest = readFileSync(path.join(target, 'rokit.toml'), 'utf8')
    expect(rokitManifest).not.toContain('selene')
    expect(rokitManifest).not.toContain('stylua')
    expect(rokitManifest).not.toContain('lune')
  })

  it('refuses non-empty targets, re-runs, and file collisions without overwriting', async () => {
    const existingTarget = path.join(parentDir, 'Existing Game')
    mkdirSync(existingTarget)
    writeFileSync(path.join(existingTarget, 'keep.txt'), 'keep me')

    await expect(
      service.create(request({ projectName: 'Existing Game', parentDir }))
    ).rejects.toThrow(/not empty/i)
    expect(readFileSync(path.join(existingTarget, 'keep.txt'), 'utf8')).toBe('keep me')
    expect(existsSync(path.join(existingTarget, '.rbxsetup.json'))).toBe(false)

    const fileTarget = path.join(parentDir, 'already-a-file')
    writeFileSync(fileTarget, 'file')
    await expect(
      service.create(
        request({
          projectName: 'already-a-file',
          parentDir,
          gitInit: false,
          installToolchain: false
        })
      )
    ).rejects.toThrow(/file or link already exists/i)

    const created = await service.create(
      request({
        projectName: 'Reusable Name',
        parentDir,
        gitInit: false,
        installToolchain: false
      })
    )
    const beforeManifest = readFileSync(path.join(created.targetPath, '.rbxsetup.json'), 'utf8')
    const beforeProject = readFileSync(path.join(created.targetPath, 'default.project.json'), 'utf8')

    await expect(
      service.create(
        request({
          projectName: 'Reusable Name',
          parentDir,
          gitInit: false,
          installToolchain: false
        })
      )
    ).rejects.toThrow(/not empty/i)

    expect(readFileSync(path.join(created.targetPath, '.rbxsetup.json'), 'utf8')).toBe(
      beforeManifest
    )
    expect(readFileSync(path.join(created.targetPath, 'default.project.json'), 'utf8')).toBe(
      beforeProject
    )
  })

  it('allows an existing empty target folder', async () => {
    const target = path.join(parentDir, 'Empty Existing')
    mkdirSync(target)

    const result = await service.create(
      request({
        projectName: 'Empty Existing',
        parentDir,
        tools: { selene: false, stylua: false, lune: false },
        gitInit: false,
        installToolchain: false
      })
    )

    expect(result.targetPath).toBe(path.resolve(target))
    expect(existsSync(path.join(target, 'default.project.json'))).toBe(true)
  })

  it('reports missing Git or Rokit before writing any files', async () => {
    const noRokit = createFakeToolchain({
      preflight: async () => ({
        rokit: { ...availableTool, available: false, version: null, path: null, message: 'Rokit is missing.' },
        git: availableTool
      })
    })
    const serviceNoRokit = new ScaffoldService({
      toolchain: noRokit,
      logger: new Logger(),
      appVersion: '0.1.0'
    })
    await expect(
      serviceNoRokit.create(
        request({ projectName: 'No Rokit', parentDir, gitInit: false, installToolchain: true })
      )
    ).rejects.toThrow(/Rokit is missing/i)
    expect(existsSync(path.join(parentDir, 'No Rokit'))).toBe(false)

    const noGit = createFakeToolchain({
      preflight: async () => ({
        rokit: availableTool,
        git: { ...availableTool, available: false, version: null, path: null, message: 'Git is missing.' }
      })
    })
    const serviceNoGit = new ScaffoldService({
      toolchain: noGit,
      logger: new Logger(),
      appVersion: '0.1.0'
    })
    await expect(
      serviceNoGit.create(
        request({ projectName: 'No Git', parentDir, gitInit: true, installToolchain: false })
      )
    ).rejects.toThrow(/Git is missing/i)
    expect(existsSync(path.join(parentDir, 'No Git'))).toBe(false)
  })

  it('rolls back created files when Git initialization fails', async () => {
    fakeToolchain = createFakeToolchain({
      initGit: async () => {
        throw new Error('git init exploded')
      }
    })
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      appVersion: '0.1.0'
    })

    await expect(
      service.create(
        request({
          projectName: 'Rollback Game',
          parentDir,
          gitInit: true,
          installToolchain: false
        })
      )
    ).rejects.toThrow(/git init exploded/i)
    expect(existsSync(path.join(parentDir, 'Rollback Game'))).toBe(false)

    const existingEmpty = path.join(parentDir, 'Existing Empty')
    mkdirSync(existingEmpty)
    await expect(
      service.create(
        request({
          projectName: 'Existing Empty',
          parentDir,
          gitInit: true,
          installToolchain: false
        })
      )
    ).rejects.toThrow(/git init exploded/i)
    expect(readdirSync(existingEmpty)).toEqual([])
    expect(existsSync(path.join(existingEmpty, '.git'))).toBe(false)
  })

  it('keeps the scaffold when toolchain install needs attention', async () => {
    fakeToolchain = createFakeToolchain({
      install: async () => ({
        attempted: true,
        toolsInstalled: false,
        buildVerified: false,
        error: 'Rokit could not install the pinned toolchain: untrusted tool.',
        guidance: ['Run "rokit trust UpliftGames/wally" and "rokit install" in the project folder.']
      })
    })
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      appVersion: '0.1.0'
    })

    const result = await service.create(
      request({
        projectName: 'Needs Trust',
        parentDir,
        gitInit: false,
        installToolchain: true
      })
    )

    expect(result.toolchain.attempted).toBe(true)
    expect(result.toolchain.toolsInstalled).toBe(false)
    expect(result.toolchain.error).toMatch(/untrusted tool/i)
    expect(result.toolchain.guidance.join(' ')).toMatch(/rokit trust/i)
    expect(existsSync(path.join(result.targetPath, '.rbxsetup.json'))).toBe(true)
    expect(existsSync(path.join(result.targetPath, 'default.project.json'))).toBe(true)
  })

  it('reads and validates manifests with actionable errors', async () => {
    const missingDir = path.join(tempRoot, 'no-manifest')
    mkdirSync(missingDir)
    await expect(readManifest(missingDir)).rejects.toThrow(/No \.rbxsetup\.json manifest found/i)

    const badJsonDir = path.join(tempRoot, 'bad-json')
    mkdirSync(badJsonDir)
    writeFileSync(path.join(badJsonDir, '.rbxsetup.json'), '{ not json')
    await expect(readManifest(badJsonDir)).rejects.toThrow(/Could not parse \.rbxsetup\.json/i)

    expect(() => parseManifest({ schemaVersion: 2 })).toThrow(
      /Unsupported \.rbxsetup\.json schema version: 2/i
    )
    expect(() => parseManifest({ schemaVersion: 1 })).toThrow(/Invalid \.rbxsetup\.json/i)
  })

  it('validates template version, generator name, and timestamps strictly', () => {
    const base = {
      schemaVersion: 1,
      template: {
        id: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
        name: 'Luau + Rojo starter',
        version: 1
      },
      project: { name: 'Strict Manifest' },
      createdAt: '2026-01-02T03:04:05.000Z',
      generator: { name: 'Placewright', version: '0.1.0' },
      toolchain: {
        manager: 'rokit',
        manifest: 'rokit.toml',
        tools: {
          rojo: TOOLCHAIN_PINS.rojo,
          wally: TOOLCHAIN_PINS.wally,
          selene: null,
          stylua: null,
          lune: null
        }
      },
      options: { gitInit: false }
    }

    expect(parseManifest(base)).toMatchObject({
      template: { version: 1 },
      generator: { name: 'Placewright' },
      createdAt: '2026-01-02T03:04:05.000Z'
    })

    for (const version of [0, -1, 1.5, '1', null, undefined, Number.NaN]) {
      expect(() =>
        parseManifest({ ...base, template: { ...base.template, version } })
      ).toThrow(/template\.version/)
    }

    expect(() =>
      parseManifest({ ...base, generator: { ...base.generator, name: 'Other' } })
    ).toThrow(/generator\.name/i)

    for (const createdAt of [
      'not-a-date',
      '2026-01-02',
      '2026-13-99T00:00:00.000Z',
      '2026-02-30T00:00:00.000Z',
      ''
    ]) {
      expect(() => parseManifest({ ...base, createdAt })).toThrow(/createdAt|ISO/i)
    }
  })

  it('keeps Wally slugs free of trailing hyphens after truncation', () => {
    const slug = toWallySlug(`${'A'.repeat(39)} B`)
    expect(slug.length).toBeLessThanOrEqual(40)
    expect(slug.endsWith('-')).toBe(false)
    expect(slug).toBe('a'.repeat(39))
    expect(toWallySlug('!!!')).toBe('game')
  })

  it('does not delete a pre-existing folder created during preflight', async () => {
    const target = path.join(parentDir, 'Race Game')
    fakeToolchain = createFakeToolchain({
      preflight: async () => {
        mkdirSync(target)
        writeFileSync(path.join(target, 'keep.txt'), 'keep me')
        return { rokit: availableTool, git: availableTool }
      }
    })
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      appVersion: '0.1.0'
    })

    await expect(
      service.create(request({ projectName: 'Race Game', parentDir }))
    ).rejects.toThrow(/created|already exists/i)
    expect(readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep me')
  })

  it('tracks and cleans created subdirectories when scaffolding into an existing empty folder fails', async () => {
    const existingEmpty = path.join(parentDir, 'Existing Failure')
    mkdirSync(existingEmpty)
    fakeToolchain = createFakeToolchain({
      preflight: async () => {
        mkdirSync(path.join(existingEmpty, 'src'), { recursive: true })
        writeFileSync(path.join(existingEmpty, 'src', 'server'), 'blocker')
        return { rokit: availableTool, git: availableTool }
      }
    })
    service = new ScaffoldService({
      toolchain: fakeToolchain,
      logger: new Logger(),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      appVersion: '0.1.0'
    })

    await expect(
      service.create(
        request({
          projectName: 'Existing Failure',
          parentDir,
          gitInit: true,
          installToolchain: true
        })
      )
    ).rejects.toThrow(/not a folder/i)

    expect(existsSync(path.join(existingEmpty, 'src', 'shared'))).toBe(false)
    expect(existsSync(path.join(existingEmpty, '.gitignore'))).toBe(false)
    expect(existsSync(path.join(existingEmpty, 'AGENTS.md'))).toBe(false)
    expect(readdirSync(existingEmpty)).toEqual(['src'])
    expect(readdirSync(path.join(existingEmpty, 'src'))).toEqual(['server'])
  })
})

describe('Scaffold Rojo build (real cached toolchain, when available)', () => {
  const rojoShim = (() => {
    const binName = process.platform === 'win32' ? 'rojo.exe' : 'rojo'
    const direct = path.join(os.homedir(), '.rokit', 'bin', binName)
    const storageDir = path.join(os.homedir(), '.rokit', 'tool-storage', 'rojo-rbx', 'rojo')
    if (existsSync(storageDir)) {
      try {
        const versions = readdirSync(storageDir).sort().reverse()
        for (const ver of versions) {
          const candidate = path.join(storageDir, ver, binName)
          if (existsSync(candidate)) return candidate
        }
      } catch {
        // Fall through to shim.
      }
    }
    return direct
  })()
  const rojoAvailable = existsSync(rojoShim)

  it.skipIf(!rojoAvailable)(
    'builds the generated starter place with Rojo from the project rokit.toml',
    async () => {
      const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-rojo-build-'))
      try {
        const parentDir = path.join(tempRoot, 'parent')
        mkdirSync(parentDir)
        const toolchain = createFakeToolchain({
          preflight: async () => {
            throw new Error('preflight should not be called')
          }
        })
        const service = new ScaffoldService({
          toolchain,
          logger: new Logger(),
          appVersion: '0.1.0'
        })
        const result = await service.create(
          request({
            projectName: 'Rojo Build Check',
            parentDir,
            tools: { selene: false, stylua: false, lune: false },
            gitInit: false,
            installToolchain: false
          })
        )
        const outputPath = path.join(tempRoot, 'built-place.rbxlx')
        execFileSync(
          rojoShim,
          ['build', 'default.project.json', '-o', outputPath],
          {
            cwd: result.targetPath,
            encoding: 'utf8',
            timeout: 60_000,
            windowsHide: true
          }
        )
        expect(existsSync(outputPath)).toBe(true)
        const built = readFileSync(outputPath, 'utf8')
        expect(built).toContain('<roblox')
        for (const marker of ['Shared', 'Server', 'Client']) {
          expect(built).toContain(`<string name="Name">${marker}</string>`)
        }
        expect(built).not.toContain('Baseplate')
        expect(readdirSync(result.targetPath)).not.toContain('built-place.rbxlx')
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    }
  )
})
