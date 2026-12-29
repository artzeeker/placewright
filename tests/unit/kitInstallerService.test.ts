import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { GAME_KITS } from '../../src/main/kits/kitCatalog'
import { KitInstallerService } from '../../src/main/kits/kitInstallerService'
import { Logger } from '../../src/main/logging/logger'
import { ProjectService } from '../../src/main/projects/projectService'

describe('KitInstallerService', () => {
  let tempRoot: string
  let projectDir: string
  let database: AppDatabase
  let projectService: ProjectService
  let projectId: string
  let service: KitInstallerService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-kits-test-'))
    projectDir = path.join(tempRoot, 'game')
    mkdirSync(path.join(projectDir, 'src/server'), { recursive: true })
    mkdirSync(path.join(projectDir, 'src/client'), { recursive: true })
    mkdirSync(path.join(projectDir, 'src/shared'), { recursive: true })

    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    projectService = new ProjectService(new ProjectRepository(database.connection))
    const registered = projectService.register(projectDir)
    projectId = registered.id
    projectDir = registered.path
    service = new KitInstallerService({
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

  it('lists all 6 bundled kits with valid non-empty Luau files and dependencies', () => {
    const kits = service.listKits(projectId)
    expect(kits).toHaveLength(6)
    const ids = new Set(kits.map((k) => k.id))
    for (const kit of GAME_KITS) {
      expect(kit.files.length).toBeGreaterThan(0)
      for (const file of kit.files) {
        expect(file.relativePath.endsWith('.luau')).toBe(true)
        expect(file.content.trim().length).toBeGreaterThan(50)
      }
      for (const dep of kit.dependencies) {
        expect(ids.has(dep)).toBe(true)
      }
    }
  })

  it('expands dependencies and distinguishes new, identical, and conflict files', async () => {
    const preview1 = service.previewInstall(projectId, ['coin-shop'])
    expect(preview1.resolvedKitIds).toEqual(['datastore-save', 'coin-shop'])
    expect(preview1.conflictCount).toBe(0)
    expect(preview1.files.every((f) => f.status === 'new')).toBe(true)

    const schemaPath = path.join(projectDir, 'src/shared/Kits/SaveSchema.luau')
    mkdirSync(path.dirname(schemaPath), { recursive: true })
    writeFileSync(schemaPath, '-- modified by user\nreturn {}\n', 'utf8')

    const shopCatalog = GAME_KITS.find((k) => k.id === 'coin-shop')!.files[0]
    const catalogPath = path.join(projectDir, shopCatalog.relativePath)
    mkdirSync(path.dirname(catalogPath), { recursive: true })
    writeFileSync(catalogPath, shopCatalog.content, 'utf8')

    const preview2 = service.previewInstall(projectId, ['coin-shop'])
    expect(preview2.conflictCount).toBe(1)
    expect(preview2.files.find((f) => f.relativePath === 'src/shared/Kits/SaveSchema.luau')?.status).toBe(
      'conflict'
    )
    expect(preview2.files.find((f) => f.relativePath === shopCatalog.relativePath)?.status).toBe(
      'identical'
    )

    // Default install skips modified conflicting file and identical file.
    const installSkipped = await service.installKits({
      projectId,
      kitIds: ['coin-shop']
    })
    expect(installSkipped.skippedFiles).toContain('src/shared/Kits/SaveSchema.luau')
    expect(installSkipped.skippedFiles).toContain(shopCatalog.relativePath)
    expect(readFileSync(schemaPath, 'utf8')).toContain('-- modified by user')
    expect(existsSync(path.join(projectDir, 'src/server/Kits/ShopService.luau'))).toBe(true)

    // Explicit overwrite replaces conflicting file.
    const installOverwrite = await service.installKits({
      projectId,
      kitIds: ['coin-shop'],
      overwriteConflicts: true
    })
    expect(installOverwrite.writtenFiles).toContain('src/shared/Kits/SaveSchema.luau')
    expect(readFileSync(schemaPath, 'utf8')).toContain('SaveSchema.CURRENT_VERSION')
  })

  it('rejects unknown kit IDs and optionally runs Selene after install', async () => {
    expect(() => service.resolveKitIds(['missing-kit'])).toThrow(/unknown game kit/i)

    const lintWithSelene = vi.fn(async () => ({
      available: true,
      diagnostics: [],
      message: null
    }))
    const checkedService = new KitInstallerService({
      projectService,
      toolchainService: { lintWithSelene },
      logger: new Logger(path.join(tempRoot, 'app2.log'))
    })
    const res = await checkedService.installKits({
      projectId,
      kitIds: ['vfx-juice'],
      runChecks: true
    })
    expect(lintWithSelene).toHaveBeenCalledWith(projectDir)
    expect(res.seleneResult?.diagnostics).toEqual([])
    expect(checkedService.listKits(projectId).find((k) => k.id === 'vfx-juice')?.installed).toBe(
      true
    )
  })
})
