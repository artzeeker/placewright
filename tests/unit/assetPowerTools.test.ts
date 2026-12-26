import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { AssetRepository } from '../../src/main/database/assetRepository'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { ProjectService } from '../../src/main/projects/projectService'
import { SettingsService } from '../../src/main/settings/settingsService'
import { AgentService } from '../../src/main/agents/agentService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { Logger } from '../../src/main/logging/logger'
import { AssetsService } from '../../src/main/assets/assetsService'
import { RobloxUploadService } from '../../src/main/assets/robloxUploadService'
import { SecretVault } from '../../src/main/security/secretVault'
import {
  StudioService,
  isPathWithinApprovedDirectories,
  parseOpenCloudInvokeText
} from '../../src/main/studio/studioService'
import { compileProceduralCode } from '../../src/main/assets/proceduralCompiler'
import { findAssetTemplate } from '../../src/main/assets/proceduralTemplates'
import { generateAssetLods } from '../../src/main/assets/assetLodService'
import { extractAllPartsGlb, extractPartGlb, listSplittableParts } from '../../src/main/assets/assetSplitter'
import { validateGlbBuffer } from '../../src/main/assets/robloxValidator'

let tempRoot: string | null = null

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

function createLauncher(dir: string, name: string, scriptPath: string): string {
  if (process.platform === 'win32') {
    const file = path.join(dir, `${name}.cmd`)
    writeFileSync(file, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
    return file
  }
  const file = path.join(dir, `${name}.sh`)
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

describe('Asset Power Tools (LOD, Splitter, Budget, Studio Live Insert)', () => {
  it('generates LOD1 and LOD2 reductions cleanly from a multi-segment procedural model', async () => {
    const tpl = findAssetTemplate('treasure-chest')!
    const compiled = await compileProceduralCode(tpl.code, {})
    const lods = await generateAssetLods(compiled.glb)

    expect(lods.levels).toHaveLength(3)
    expect(lods.levels[0].triangles).toBeGreaterThan(lods.levels[1].triangles)
    expect(lods.levels[1].triangles).toBeGreaterThanOrEqual(lods.levels[2].triangles)
    expect(lods.lod1Glb.byteLength).toBeGreaterThan(0)
    expect(lods.lod2Glb.byteLength).toBeGreaterThan(0)

    const report1 = await validateGlbBuffer(lods.lod1Glb, 'prop')
    expect(report1.totalTriangles).toBe(lods.levels[1].triangles)
  })

  it('splits a multi-part model into standalone grounded MeshPart GLBs', async () => {
    const tpl = findAssetTemplate('treasure-chest')!
    const compiled = await compileProceduralCode(tpl.code, {})
    const partNames = await listSplittableParts(compiled.glb)
    expect(partNames.length).toBeGreaterThanOrEqual(3)

    const lidGlb = await extractPartGlb(compiled.glb, partNames[0])
    const lidReport = await validateGlbBuffer(lidGlb, 'prop')
    expect(lidReport.meshCount).toBe(1)
    expect(lidReport.minYStuds).toBeCloseTo(0, 1)

    const all = await extractAllPartsGlb(compiled.glb)
    expect(all.length).toBe(partNames.length)
  })

  it('computes project budget and performs live Studio MCP insert_asset + execute_luau', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-p4-test-'))
    const projectDir = path.join(tempRoot, 'Budget Game')
    mkdirSync(projectDir, { recursive: true })
    const stateFile = path.join(tempRoot, 'studio-state.json')
    writeFileSync(stateFile, JSON.stringify({ studioOpen: true, playing: false, name: 'Test Place' }))
    const fakeMcpScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'fake-studio-mcp.mjs')
    const mcpLauncher = createLauncher(tempRoot, 'fake-studio-mcp', fakeMcpScript)

    const db = new AppDatabase(path.join(tempRoot, 'app.db'))
    const projectService = new ProjectService(new ProjectRepository(db.connection))
    const settingsService = new SettingsService(new SettingsRepository(db.connection))
    const agentService = new AgentService()
    const supervisor = new ProcessSupervisor()
    const logger = new Logger()
    const studioService = new StudioService({
      projectService,
      supervisor,
      env: {
        ...process.env,
        PLACEWRIGHT_STUDIO_MCP_PATH: mcpLauncher,
        FAKE_STUDIO_STATE_FILE: stateFile,
        FAKE_STUDIO_ENABLE_ASSET_TOOLS: '1'
      },
      logger
    })
    const assetsService = new AssetsService({
      repository: new AssetRepository(db.connection),
      projectService,
      agentService,
      settingsService,
      supervisor,
      studioService,
      logger
    })

    try {
      const project = projectService.register(projectDir)
      const chest = await assetsService.createFromTemplate(project.id, 'treasure-chest')
      const withId = await assetsService.updateMeta(project.id, chest.id, {
        robloxAssetId: '777888999'
      })

      const budget = await assetsService.getProjectBudget(project.id)
      expect(budget.totalAssets).toBe(1)
      expect(budget.uploadedCount).toBe(1)
      expect(budget.mobileRating).toBe('great')

      const lodReport = await assetsService.generateLods(project.id, withId.id)
      expect(lodReport.levels).toHaveLength(3)
      const lod1Bin = await assetsService.readBinary(project.id, withId.id, 'lod1')
      expect(lod1Bin.bytes.byteLength).toBeGreaterThan(0)

      const caps = await assetsService.getStudioInsertCapabilities(project.id)
      expect(caps.ready).toBe(true)
      expect(caps.supportsInsertAsset).toBe(true)
      expect(caps.supportsExecuteLuau).toBe(true)

      const inserted = await assetsService.insertIntoStudio({
        projectId: project.id,
        assetId: withId.id,
        studioId: caps.studios[0].id,
        parentPath: 'game.Workspace',
        applyPreset: true
      })
      expect(inserted.inserted).toBe(true)
      expect(inserted.presetApplied).toBe(true)

      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as {
        insertedAssets: Array<{ assetId: string; parentPath: string }>
        executedLuau: string[]
      }
      expect(state.insertedAssets).toHaveLength(1)
      expect(state.insertedAssets[0].assetId).toBe('777888999')
      expect(state.insertedAssets[0].parentPath).toBe('game.Workspace')
      expect(state.executedLuau).toHaveLength(1)
      expect(state.executedLuau[0]).toContain('ChangeHistoryService')

      expect(existsSync(path.join(projectDir, 'assets', 'models', chest.slug, 'lods', 'lod1.glb'))).toBe(true)
    } finally {
      await assetsService.shutdown()
      await studioService.shutdown()
      await supervisor.terminateAll()
      db.close()
    }
  }, 20_000)

  it('parses open_cloud_invoke text responses and checks approved directories safely', () => {
    const parsed = parseOpenCloudInvokeText(
      'POST https://apis.roblox.com/assets/v1/assets -> 200 OK\n\n{"operationId":"op-1","done":false}'
    )
    expect(parsed.statusCode).toBe(200)
    expect(parsed.json).toEqual({ operationId: 'op-1', done: false })

    const raw = parseOpenCloudInvokeText('{"done":true}')
    expect(raw.statusCode).toBeNull()
    expect(raw.json).toEqual({ done: true })

    expect(
      isPathWithinApprovedDirectories(
        'C:\\Users\\Dev\\Game\\assets\\models\\chest\\model.glb',
        ['c:/users/dev/game'],
        'win32'
      )
    ).toBe(true)
    expect(
      isPathWithinApprovedDirectories(
        'C:\\Users\\Dev\\GameExtra\\model.glb',
        ['C:\\Users\\Dev\\Game'],
        'win32'
      )
    ).toBe(false)
  })

  it('routes upload MCP-first when Studio approves directory, and falls back to Open Cloud API otherwise', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-route-test-'))
    const projectDir = path.join(tempRoot, 'Route Game')
    mkdirSync(projectDir, { recursive: true })
    const stateFile = path.join(tempRoot, 'studio-state.json')
    writeFileSync(stateFile, JSON.stringify({ studioOpen: true, playing: false, name: 'Route Place' }))
    const fakeMcpScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'fake-studio-mcp.mjs')
    const mcpLauncher = createLauncher(tempRoot, 'fake-studio-mcp', fakeMcpScript)

    const db = new AppDatabase(path.join(tempRoot, 'app.db'))
    const projectService = new ProjectService(new ProjectRepository(db.connection))
    const settingsService = new SettingsService(new SettingsRepository(db.connection))
    const agentService = new AgentService()
    const supervisor = new ProcessSupervisor()
    const logger = new Logger()

    const prevPoll = process.env.PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS
    process.env.PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS = '15'

    // Case 1: MCP approved directory, NO Open Cloud API key configured
    const studioApproved = new StudioService({
      projectService,
      supervisor,
      env: {
        ...process.env,
        PLACEWRIGHT_STUDIO_MCP_PATH: mcpLauncher,
        FAKE_STUDIO_STATE_FILE: stateFile,
        FAKE_STUDIO_ENABLE_ASSET_TOOLS: '1',
        FAKE_STUDIO_APPROVED_DIR: projectDir
      },
      logger
    })
    const assetsMcp = new AssetsService({
      repository: new AssetRepository(db.connection),
      projectService,
      agentService,
      settingsService,
      supervisor,
      studioService: studioApproved,
      logger
    })

    try {
      const project = projectService.register(projectDir)
      const crate = await assetsMcp.createFromTemplate(project.id, 'wooden-crate')
      const route1 = await assetsMcp.getUploadRouteStatus(project.id, crate.id)
      expect(route1.activeRoute).toBe('studio-mcp')
      expect(route1.mcp.creatorId).toBe('2345687063')

      const uploaded1 = await assetsMcp.uploadToRoblox(project.id, crate.id)
      expect(uploaded1.transport).toBe('studio-mcp')
      expect(uploaded1.robloxAssetId).toBe('rbxassetid://9911223344')

      // Case 2: Unapproved directory -> falls back to Direct Open Cloud API
      await studioApproved.shutdown()
      const studioUnapproved = new StudioService({
        projectService,
        supervisor,
        env: {
          ...process.env,
          PLACEWRIGHT_STUDIO_MCP_PATH: mcpLauncher,
          FAKE_STUDIO_STATE_FILE: stateFile,
          FAKE_STUDIO_ENABLE_ASSET_TOOLS: '1',
          FAKE_STUDIO_APPROVED_DIR: 'C:\\Elsewhere'
        },
        logger
      })
      const vault = new SecretVault(path.join(tempRoot, 'vault.json'), {
        encryptionProvider: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(s, 'utf8'),
          decryptString: (b) => b.toString('utf8')
        }
      })
      const ocService = new RobloxUploadService({
        vault,
        settingsService,
        logger,
        baseUrl: 'http://fallback.local',
        pollIntervalMs: 10,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ done: true, response: { assetId: '55667788' } }),
            { status: 200 }
          )) as unknown as typeof fetch
      })
      ocService.updateConfig({ creatorType: 'user', creatorId: '111', apiKey: 'fallback-key-9999' })

      const assetsFallback = new AssetsService({
        repository: new AssetRepository(db.connection),
        projectService,
        agentService,
        settingsService,
        supervisor,
        studioService: studioUnapproved,
        robloxUploadService: ocService,
        logger
      })

      try {
        const route2 = await assetsFallback.getUploadRouteStatus(project.id, crate.id)
        expect(route2.activeRoute).toBe('open-cloud-api')
        const uploaded2 = await assetsFallback.uploadToRoblox(project.id, crate.id)
        expect(uploaded2.transport).toBe('open-cloud-api')
        expect(uploaded2.robloxAssetId).toBe('rbxassetid://55667788')
      } finally {
        await assetsFallback.shutdown()
        await studioUnapproved.shutdown()
      }
    } finally {
      if (prevPoll === undefined) delete process.env.PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS
      else process.env.PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS = prevPoll
      await assetsMcp.shutdown()
      await studioApproved.shutdown()
      await supervisor.terminateAll()
      db.close()
    }
  }, 25_000)
})
