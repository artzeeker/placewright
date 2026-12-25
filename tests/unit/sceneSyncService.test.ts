import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, SceneUpdatedEvent } from '@shared/contracts'
import { Logger } from '../../src/main/logging/logger'
import type { ProjectService } from '../../src/main/projects/projectService'
import type { ToolchainService } from '../../src/main/scaffold/toolchainService'
import type { SettingsService } from '../../src/main/settings/settingsService'
import { SceneSyncService } from '../../src/main/studio/sceneSyncService'
import type { StudioService } from '../../src/main/studio/studioService'

describe('SceneSyncService', () => {
  let tempRoot: string
  let projectDir: string
  let project: Project
  let fakeRojo: string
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
          Workspace: { $path: 'scene/Workspace' }
        },
        syncbackRules: { ignoreTrees: ['Workspace/Terrain'], syncCurrentCamera: false }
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
    const script = path.join(tempRoot, 'fake-rojo.mjs')
    writeFileSync(
      script,
      `import fs from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'build') {
  const idx = args.indexOf('-o')
  fs.writeFileSync(args[idx + 1], '<roblox version="4"><Item class="Workspace"/></roblox>')
  console.log('Built')
  process.exit(0)
}
if (args[0] === 'syncback') {
  console.log('Write scene/Workspace/Baseplate.model.json')
  process.exit(0)
}
process.exit(1)
`
    )
    if (process.platform === 'win32') {
      fakeRojo = path.join(tempRoot, 'rojo.cmd')
      writeFileSync(fakeRojo, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    } else {
      fakeRojo = path.join(tempRoot, 'rojo')
      writeFileSync(fakeRojo, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
      chmodSync(fakeRojo, 0o755)
    }
    logger = new Logger(path.join(tempRoot, 'scene.log'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('builds canonical place, detects Studio edits, runs syncback, and launches Studio', async () => {
    const events: SceneUpdatedEvent[] = []
    let autoSync = false
    const startRojo = vi.fn(async () => undefined)
    const spawnDetached = vi.fn()

    const service = new SceneSyncService({
      projectService: { findById: () => project } as unknown as ProjectService,
      studioService: {
        startRojo,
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
        findRojoExecutable: () => fakeRojo
      } as unknown as ToolchainService,
      settingsService: {
        getAutoSyncSceneOnSave: () => autoSync,
        setAutoSyncSceneOnSave: (value: boolean) => {
          autoSync = value
          return value
        }
      } as unknown as SettingsService,
      logger,
      spawnDetached,
      emitUpdated: (event) => events.push(event)
    })

    const built = await service.buildPlace(project.id)
    expect(built.placeFileExists).toBe(true)
    expect(built.hasSceneMapping).toBe(true)
    expect(built.unsyncedStudioChanges).toBe(false)

    // Simulate Roblox Studio saving changes to the canonical place file.
    writeFileSync(built.placeFilePath!, '<roblox version="4"><Item class="Part"/></roblox>')
    const dirty = await service.getStatus(project.id)
    expect(dirty.unsyncedStudioChanges).toBe(true)

    const syncRes = await service.syncFromStudio(project.id)
    expect(syncRes.changedFiles).toEqual(['Write scene/Workspace/Baseplate.model.json'])
    expect(syncRes.status.unsyncedStudioChanges).toBe(false)
    expect(syncRes.status.lastSyncSummary).toBe('Synced 1 scene file(s)')

    const openRes = await service.openInStudio(project.id)
    expect(openRes.rojoStarted).toBe(true)
    expect(openRes.studioLaunched).toBe(true)
    expect(spawnDetached).toHaveBeenCalledWith('C:\\Roblox\\RobloxStudioBeta.exe', [
      built.placeFilePath!
    ])
    expect(events.some((e) => e.reason === 'built')).toBe(true)
    expect(events.some((e) => e.reason === 'synced')).toBe(true)

    service.shutdown()
  })
})
