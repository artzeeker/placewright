import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { Logger } from '../../src/main/logging/logger'
import {
  PROJECT_MAP_END_MARKER,
  PROJECT_MAP_START_MARKER,
  PlaybookService,
  mergeAgentsMdWithMap
} from '../../src/main/playbook/playbookService'
import { ProjectService } from '../../src/main/projects/projectService'

describe('PlaybookService', () => {
  let tempRoot: string
  let projectDir: string
  let database: AppDatabase
  let settingsRepository: SettingsRepository
  let projectService: ProjectService
  let projectId: string
  let service: PlaybookService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-playbook-test-'))
    projectDir = path.join(tempRoot, 'sample-game')
    mkdirSync(path.join(projectDir, 'src/server'), { recursive: true })
    mkdirSync(path.join(projectDir, 'src/client'), { recursive: true })
    mkdirSync(path.join(projectDir, 'src/shared'), { recursive: true })
    mkdirSync(path.join(projectDir, 'assets'), { recursive: true })

    writeFileSync(
      path.join(projectDir, 'default.project.json'),
      JSON.stringify({
        name: 'SampleGame',
        tree: {
          $className: 'DataModel',
          ServerScriptService: {
            $className: 'ServerScriptService',
            Server: { $path: 'src/server' }
          },
          ReplicatedStorage: {
            $className: 'ReplicatedStorage',
            Shared: { $path: 'src/shared' }
          }
        }
      }),
      'utf8'
    )
    writeFileSync(path.join(projectDir, 'rokit.toml'), '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n')
    writeFileSync(path.join(projectDir, 'src/server/init.server.luau'), 'print("server")\n')
    writeFileSync(path.join(projectDir, 'src/client/init.client.luau'), 'print("client")\n')
    writeFileSync(path.join(projectDir, 'src/shared/Config.luau'), 'return {}\n')
    writeFileSync(
      path.join(projectDir, 'assets/catalog.json'),
      JSON.stringify({ assets: [{ slug: 'crate' }, { slug: 'sword' }] }),
      'utf8'
    )

    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    settingsRepository = new SettingsRepository(database.connection)
    projectService = new ProjectService(new ProjectRepository(database.connection))
    const project = projectService.register(projectDir)
    projectId = project.id
    service = new PlaybookService({
      settingsRepository,
      projectService,
      logger: new Logger(path.join(tempRoot, 'app.log'))
    })
  })

  afterEach(() => {
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('lists all 8 bundled chapters and 6 specialist roles', () => {
    const listed = service.list()
    expect(listed.chapters).toHaveLength(8)
    expect(listed.roles).toHaveLength(6)
    const detail = service.getChapter('datastore-saves')
    expect(detail.content).toContain('UpdateAsync')
    expect(() => service.getChapter('missing-chapter')).toThrow(/unknown playbook chapter/i)
  })

  it('persists per-project config overrides and rejects invalid ids', () => {
    expect(service.getProjectConfig(projectId)).toEqual({
      projectId,
      enabledChapterIds: [],
      autoMatch: true,
      defaultRoleId: null
    })

    const saved = service.setProjectConfig(projectId, {
      enabledChapterIds: ['phone-first-ui', 'remote-security'],
      autoMatch: false,
      defaultRoleId: 'ui-mobile'
    })
    expect(saved).toEqual({
      projectId,
      enabledChapterIds: ['phone-first-ui', 'remote-security'],
      autoMatch: false,
      defaultRoleId: 'ui-mobile'
    })

    const reloaded = new PlaybookService({
      settingsRepository: new SettingsRepository(database.connection),
      projectService,
      logger: new Logger(path.join(tempRoot, 'app2.log'))
    })
    expect(reloaded.getProjectConfig(projectId)).toEqual(saved)

    expect(() =>
      service.setProjectConfig(projectId, { enabledChapterIds: ['does-not-exist'] })
    ).toThrow(/unknown playbook chapter/i)
    expect(() =>
      service.setProjectConfig(projectId, { defaultRoleId: 'does-not-exist' })
    ).toThrow(/unknown role preset/i)
  })

  it('auto-matches chapters, applies role presets, and respects maxChars budget', () => {
    const matched = service.buildTurnContext({
      projectId,
      userMessage: 'Add a DataStore saving system and a RemoteEvent coin shop for mobile players.'
    })
    expect(matched.roleId).toBeNull()
    expect(matched.appliedChapters.map((c) => c.id)).toContain('datastore-saves')
    expect(matched.appliedChapters.map((c) => c.id)).toContain('remote-security')
    expect(matched.promptPrefix).toContain('[Roblue Roblox Playbook]')

    const roleCtx = service.buildTurnContext({
      projectId,
      roleId: 'architect',
      userMessage: 'Plan inventory',
      maxChars: 900
    })
    expect(roleCtx.roleLabel).toBe('Architect')
    expect(roleCtx.promptPrefix).not.toBeNull()
    expect(roleCtx.promptPrefix!.length).toBeLessThanOrEqual(900)

    service.setProjectConfig(projectId, { autoMatch: false, enabledChapterIds: [] })
    const empty = service.buildTurnContext({
      projectId,
      roleId: null,
      userMessage: 'Say hello'
    })
    expect(empty.promptPrefix).toBeNull()
    expect(empty.appliedChapters).toEqual([])
  })

  it('maps a local Rojo project offline and merges AGENTS.md safely between markers', async () => {
    const originalGuidance = '# AGENTS.md\n\nCustom user rule: keep modules small.\n'
    writeFileSync(path.join(projectDir, 'AGENTS.md'), originalGuidance, 'utf8')

    const preview = await service.mapProject(projectId)
    expect(preview.includedStudioSummary).toBe(false)
    expect(preview.scriptCount).toBe(2)
    expect(preview.moduleCount).toBe(1)
    expect(preview.markdown).toContain(PROJECT_MAP_START_MARKER)
    expect(preview.markdown).toContain(PROJECT_MAP_END_MARKER)
    expect(preview.markdown).toContain('ServerScriptService.Server')
    expect(preview.markdown).toContain('3D Asset Catalog entries: 2')
    expect(preview.mergedAgentsMd).toContain('Custom user rule: keep modules small.')

    await service.applyProjectMap(projectId, preview.mergedAgentsMd)
    const written = readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8')
    expect(written).toContain('Custom user rule: keep modules small.')
    expect(written).toContain(PROJECT_MAP_START_MARKER)

    const replaced = mergeAgentsMdWithMap(
      `${written}\n## Footer Note\nKeep this footer.\n`,
      `${PROJECT_MAP_START_MARKER}\nUpdated map\n${PROJECT_MAP_END_MARKER}`
    )
    expect(replaced).toContain('Custom user rule: keep modules small.')
    expect(replaced).toContain('Updated map')
    expect(replaced).toContain('Keep this footer.')
    expect(replaced).not.toContain('3D Asset Catalog entries: 2')
  })
})
