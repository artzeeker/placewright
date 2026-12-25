import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, ProjectEnvironmentStatus } from '@shared/contracts'
import type { ProjectEnvironmentService } from '../../src/main/environment/projectEnvironmentService'
import { Logger } from '../../src/main/logging/logger'
import type { ProjectService } from '../../src/main/projects/projectService'
import type { ToolchainService } from '../../src/main/scaffold/toolchainService'
import { ProjectInitService } from '../../src/main/setup/projectInitService'

function dummyEnvStatus(project: Project): ProjectEnvironmentStatus {
  return {
    projectId: project.id,
    projectPath: project.path,
    checkedAt: '2026-01-01T00:00:00.000Z',
    ready: true,
    summary: 'Ready',
    requiredMissing: [],
    tools: [],
    features: [],
    setup: { available: true, reason: null }
  }
}

describe('ProjectInitService', () => {
  let tempRoot: string
  let projectDir: string
  let project: Project
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-init-'))
    projectDir = path.join(tempRoot, 'SampleGame')
    mkdirSync(projectDir, { recursive: true })
    project = {
      id: 'proj-1',
      name: 'SampleGame',
      path: projectDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: null,
      exists: true,
      isGitRepo: false
    }
    logger = new Logger(path.join(tempRoot, 'init.log'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function makeService(toolchainOverrides: Partial<ToolchainService> = {}) {
    const projectService = {
      findById: (id: string) => (id === project.id ? project : null)
    } as unknown as ProjectService
    const toolchainService = {
      initGit: vi.fn(async () => undefined),
      trustProjectRepos: vi.fn(async () => []),
      installFromRokit: vi.fn(async () => ({
        attempted: true,
        toolsInstalled: true,
        buildVerified: true,
        error: null,
        guidance: []
      })),
      ...toolchainOverrides
    } as unknown as ToolchainService
    const environmentService = {
      invalidate: vi.fn(),
      status: vi.fn(async () => dummyEnvStatus(project))
    } as unknown as ProjectEnvironmentService
    return {
      service: new ProjectInitService({
        projectService,
        toolchainService,
        environmentService,
        appVersion: '0.1.0',
        logger
      }),
      toolchainService,
      environmentService
    }
  }

  it('inspects a bare folder as needing initialization with starter scripts recommended', async () => {
    const { service } = makeService()
    const inspection = await service.inspect(project.id)
    expect(inspection.needsInit).toBe(true)
    expect(inspection.hasAnyRojoProjectFile).toBe(false)
    expect(inspection.missingRecommended).toEqual(
      expect.arrayContaining([
        'rokit.toml',
        'default.project.json',
        'wally.toml',
        'selene.toml',
        'stylua.toml',
        'AGENTS.md',
        '.gitignore',
        '.rbxsetup.json',
        'starter-scripts',
        'place-file'
      ])
    )
  })

  it('never overwrites existing files and initializes only missing selected files', async () => {
    writeFileSync(path.join(projectDir, 'rokit.toml'), '# custom rokit\n[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n')
    writeFileSync(path.join(projectDir, 'game.project.json'), '{"name":"Custom"}\n')
    mkdirSync(path.join(projectDir, 'src'), { recursive: true })
    writeFileSync(path.join(projectDir, 'src', 'init.luau'), '-- existing\n')

    const { service, toolchainService, environmentService } = makeService()
    const inspection = await service.inspect(project.id)
    expect(inspection.hasAnyRojoProjectFile).toBe(true)
    expect(inspection.missingRecommended).not.toContain('rokit.toml')
    expect(inspection.missingRecommended).not.toContain('default.project.json')
    expect(inspection.missingRecommended).not.toContain('starter-scripts')
    expect(inspection.missingRecommended).toContain('AGENTS.md')

    const result = await service.initialize({
      projectId: project.id,
      files: ['rokit.toml', 'default.project.json', 'AGENTS.md', 'stylua.toml'],
      gitInit: true,
      runRokitInstall: true,
      trustPinnedRepos: true
    })

    expect(result.createdFiles).toEqual(['AGENTS.md', 'stylua.toml'])
    expect(result.skippedExisting).toEqual(
      expect.arrayContaining(['rokit.toml', 'default.project.json'])
    )
    expect(readFileSync(path.join(projectDir, 'rokit.toml'), 'utf8')).toContain('# custom rokit')
    expect(existsSync(path.join(projectDir, 'default.project.json'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'AGENTS.md'))).toBe(true)
    expect(result.gitInitialized).toBe(true)
    expect(toolchainService.trustProjectRepos).toHaveBeenCalledWith(projectDir, ['rojo-rbx/rojo'])
    expect(toolchainService.installFromRokit).toHaveBeenCalledWith(projectDir)
    expect(environmentService.invalidate).toHaveBeenCalledWith(project.id)
  })

  it('excludes place-file from missingRecommended when a .rbxlx place file already exists', async () => {
    mkdirSync(path.join(projectDir, 'place'), { recursive: true })
    writeFileSync(path.join(projectDir, 'place', 'Custom.rbxlx'), '<roblox version="4"/>')

    const { service } = makeService()
    const inspection = await service.inspect(project.id)
    expect(inspection.missingRecommended).not.toContain('place-file')
    const placeItem = inspection.files.find((item) => item.id === 'place-file')
    expect(placeItem?.exists).toBe(true)
  })
})
