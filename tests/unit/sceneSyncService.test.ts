import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, SceneUpdatedEvent } from '@shared/contracts'
import { Logger } from '../../src/main/logging/logger'
import type { ProjectService } from '../../src/main/projects/projectService'
import {
  LARGE_PLACE_WARNING_BYTES,
  SceneSyncService
} from '../../src/main/studio/sceneSyncService'
import type { ToolchainService } from '../../src/main/scaffold/toolchainService'
import type { StudioService } from '../../src/main/studio/studioService'

describe('SceneSyncService', () => {
  let tempRoot: string
  let projectDir: string
  let project: Project
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-scene-sync-'))
    projectDir = path.join(tempRoot, 'My Game')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(
      path.join(projectDir, 'default.project.json'),
      JSON.stringify({
        name: 'My Game',
        tree: {
          $className: 'DataModel',
          ReplicatedStorage: {
            $className: 'ReplicatedStorage',
            $ignoreUnknownInstances: true,
            Shared: { $path: 'src/shared' }
          }
        }
      })
    )
    project = {
      id: 'proj-1',
      name: 'My Game',
      path: projectDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: null,
      exists: true,
      isGitRepo: true
    }
    logger = new Logger(path.join(tempRoot, 'scene.log'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function makeService(overrides: {
    rojoRunning?: boolean
    events?: SceneUpdatedEvent[]
    toolchainService?: ToolchainService
  } = {}) {
    let rojoRunning = overrides.rojoRunning ?? false
    const startRojo = vi.fn(async () => {
      rojoRunning = true
    })
    const stopRojo = vi.fn(async () => {
      rojoRunning = false
    })
    const isRojoRunningForProject = vi.fn(() => rojoRunning)
    const spawnDetached = vi.fn()
    const service = new SceneSyncService({
      projectService: { findById: () => project } as unknown as ProjectService,
      studioService: {
        isRojoRunningForProject,
        startRojo,
        stopRojo,
        getInstallationSnapshot: async () => ({
          info: {
            installed: true,
            versionDir: 'C:\\Roblox',
            studioExecutable: 'C:\\Roblox\\RobloxStudioBeta.exe',
            mcpExecutable: 'C:\\Roblox\\StudioMCP.exe',
            batchPath: null,
            override: false
          },
          error: null
        })
      } as unknown as StudioService,
      toolchainService: overrides.toolchainService,
      logger,
      spawnDetached,
      emitUpdated: (event) => overrides.events?.push(event)
    })
    return { service, startRojo, stopRojo, spawnDetached }
  }

  it('creates the official Baseplate .rbxlx without overwriting an existing place file', async () => {
    const events: SceneUpdatedEvent[] = []
    const { service } = makeService({ events })

    const initial = await service.getStatus(project.id)
    expect(initial.placeFileExists).toBe(false)
    expect(initial.placeFileRelativePath).toBe('place/My-Game.rbxlx')
    expect(initial.largeFileWarning).toBe(false)
    expect(initial.needsStudioReload).toBe(false)

    const created = await service.createPlaceFile(project.id)
    expect(created.placeFileExists).toBe(true)
    expect(created.placeFileSizeBytes).toBeGreaterThan(50_000)
    expect(created.largeFileWarning).toBe(false)
    expect(created.placeFileSizeBytes!).toBeLessThan(LARGE_PLACE_WARNING_BYTES)
    expect(existsSync(created.placeFilePath!)).toBe(true)
    const xml = readFileSync(created.placeFilePath!, 'utf8')
    expect(xml).toContain('rbxassetid://6372755229')
    expect(xml).toContain('rbxasset://textures/SpawnLocation.png')
    expect(events.some((e) => e.reason === 'created')).toBe(true)

    // Calling createPlaceFile again must never overwrite existing work.
    writeFileSync(created.placeFilePath!, '<roblox version="4"><Item class="Part"/></roblox>', 'utf8')
    await service.createPlaceFile(project.id)
    expect(readFileSync(created.placeFilePath!, 'utf8')).toBe(
      '<roblox version="4"><Item class="Part"/></roblox>'
    )

    service.shutdown()
  })

  it('auto-discovers an existing .rbxlx file in place/ or project root', async () => {
    const rootPlace = path.join(projectDir, 'Existing.rbxlx')
    writeFileSync(rootPlace, '<roblox version="4"/>', 'utf8')
    const { service } = makeService()

    const rootStatus = await service.getStatus(project.id)
    expect(rootStatus.placeFileExists).toBe(true)
    expect(rootStatus.placeFileRelativePath).toBe('Existing.rbxlx')

    mkdirSync(path.join(projectDir, 'place'), { recursive: true })
    writeFileSync(path.join(projectDir, 'place', 'Main.rbxlx'), '<roblox version="4"/>', 'utf8')
    const placeDirStatus = await service.getStatus(project.id)
    expect(placeDirStatus.placeFileRelativePath).toBe('place/Main.rbxlx')

    service.shutdown()
  })

  it('starts Rojo only when stopped, never stops Rojo, and launches Studio with place/*.rbxlx', async () => {
    const events: SceneUpdatedEvent[] = []
    const { service, startRojo, stopRojo, spawnDetached } = makeService({
      rojoRunning: false,
      events
    })

    const firstOpen = await service.openInStudio(project.id)
    expect(firstOpen.status.placeFileExists).toBe(true)
    expect(firstOpen.rojoStarted).toBe(true)
    expect(firstOpen.studioLaunched).toBe(true)
    expect(startRojo).toHaveBeenCalledTimes(1)
    expect(stopRojo).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith('C:\\Roblox\\RobloxStudioBeta.exe', [
      firstOpen.status.placeFilePath!
    ])
    expect(events.some((e) => e.reason === 'opened')).toBe(true)

    // Opening again while Rojo is already running must leave Rojo untouched.
    const secondOpen = await service.openInStudio(project.id)
    expect(secondOpen.rojoStarted).toBe(false)
    expect(startRojo).toHaveBeenCalledTimes(1)
    expect(stopRojo).not.toHaveBeenCalled()

    service.shutdown()
  })

  it('flags needsStudioReload when Git changes place/*.rbxlx and clears on dismiss or reopen', async () => {
    const events: SceneUpdatedEvent[] = []
    const { service } = makeService({ events })

    const created = await service.createPlaceFile(project.id)
    expect(created.needsStudioReload).toBe(false)

    // Simulate git switch / pull changing the tracked place file on disk.
    writeFileSync(created.placeFilePath!, '<roblox version="4"><Item class="Model"/></roblox>', 'utf8')
    await service.notifyGitPlaceChanged(project.id)

    const afterGit = await service.getStatus(project.id)
    expect(afterGit.needsStudioReload).toBe(true)
    expect(events.some((e) => e.reason === 'git-changed')).toBe(true)

    const dismissed = await service.dismissReloadNotice(project.id)
    expect(dismissed.needsStudioReload).toBe(false)
    expect(events.some((e) => e.reason === 'dismissed')).toBe(true)

    // Another Git change sets it again; reopening Studio clears it.
    writeFileSync(created.placeFilePath!, '<roblox version="4"><Item class="Folder"/></roblox>', 'utf8')
    await service.notifyGitPlaceChanged(project.id)
    expect((await service.getStatus(project.id)).needsStudioReload).toBe(true)

    const reopened = await service.openInStudio(project.id)
    expect(reopened.status.needsStudioReload).toBe(false)

    service.shutdown()
  })

  it('syncs the Rojo Studio plugin before launching Studio and reports the updated version', async () => {
    const order: string[] = []
    const ensureRojoPluginMatchesProject = vi.fn(async () => {
      order.push('syncPlugin')
      return {
        synced: true,
        previousVersion: '7.7.1',
        targetVersion: '7.8.1',
        plugin: {
          installed: true,
          source: 'local' as const,
          version: '7.8.1',
          path: 'C:\\Roblox\\Plugins\\RojoManagedPlugin.rbxm',
          pluginsDir: 'C:\\Roblox\\Plugins',
          message: null
        },
        error: null
      }
    })
    const spawnDetached = vi.fn(() => {
      order.push('launchStudio')
    })
    const service = new SceneSyncService({
      projectService: { findById: () => project } as unknown as ProjectService,
      studioService: {
        isRojoRunningForProject: () => true,
        startRojo: vi.fn(async () => undefined),
        stopRojo: vi.fn(async () => undefined),
        getInstallationSnapshot: async () => ({
          info: {
            installed: true,
            versionDir: 'C:\\Roblox',
            studioExecutable: 'C:\\Roblox\\RobloxStudioBeta.exe',
            mcpExecutable: 'C:\\Roblox\\StudioMCP.exe',
            batchPath: null,
            override: false
          },
          error: null
        })
      } as unknown as StudioService,
      toolchainService: {
        ensureRojoPluginMatchesProject
      } as unknown as ToolchainService,
      logger,
      spawnDetached
    })

    const res = await service.openInStudio(project.id)
    expect(ensureRojoPluginMatchesProject).toHaveBeenCalledWith(project.path)
    expect(order).toEqual(['syncPlugin', 'launchStudio'])
    expect(res.message).toContain('Updated Rojo plugin to 7.8.1')

    service.shutdown()
  })
})
