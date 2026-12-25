import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, ProjectEnvironmentStatus } from '@shared/contracts'
import type { ProjectEnvironmentService } from '../../src/main/environment/projectEnvironmentService'
import { Logger } from '../../src/main/logging/logger'
import type { ProjectService } from '../../src/main/projects/projectService'
import { TOOLCHAIN_PINS } from '../../src/main/scaffold/toolchainPins'
import type { ToolchainService } from '../../src/main/scaffold/toolchainService'
import {
  ToolchainUpdateService,
  compareSemver
} from '../../src/main/setup/toolchainUpdateService'

describe('ToolchainUpdateService', () => {
  let tempRoot: string
  let projectDir: string
  let project: Project
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-updates-'))
    projectDir = path.join(tempRoot, 'Game')
    mkdirSync(projectDir, { recursive: true })
    project = {
      id: 'p1',
      name: 'Game',
      path: projectDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: null,
      exists: true,
      isGitRepo: true
    }
    logger = new Logger(path.join(tempRoot, 'test.log'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('compares semver correctly', () => {
    expect(compareSemver('7.8.1', '7.7.1')).toBe(1)
    expect(compareSemver('7.8.1', '7.8.1')).toBe(0)
    expect(compareSemver('7.7.0', '7.8.1')).toBe(-1)
  })

  it('falls back to baseline pins when offline env flag is set', async () => {
    const service = new ToolchainUpdateService({
      projectService: { findById: () => project } as unknown as ProjectService,
      toolchainService: {} as ToolchainService,
      environmentService: {} as ProjectEnvironmentService,
      logger,
      env: { PLACEWRIGHT_OFFLINE_TOOLCHAIN: '1' }
    })
    const snapshot = await service.resolveLatestPins(true)
    expect(snapshot.online).toBe(false)
    expect(snapshot.pins).toEqual(TOOLCHAIN_PINS)
  })

  it('accepts newer same-major releases and ignores breaking major bumps', async () => {
    const fakeFetch = vi.fn(async (url: string) => {
      if (url.includes('rojo-rbx/rojo')) {
        return new Response(JSON.stringify({ tag_name: 'v7.9.0' }), { status: 200 })
      }
      if (url.includes('JohnnyMorganz/StyLua')) {
        // Major bump 3.x should be ignored since baseline major is 2.
        return new Response(JSON.stringify({ tag_name: 'v3.0.0' }), { status: 200 })
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch

    const service = new ToolchainUpdateService({
      projectService: { findById: () => project } as unknown as ProjectService,
      toolchainService: {} as ToolchainService,
      environmentService: {} as ProjectEnvironmentService,
      logger,
      env: {},
      fetchFn: fakeFetch
    })

    const snapshot = await service.resolveLatestPins(true)
    expect(snapshot.online).toBe(true)
    expect(snapshot.pins.rojo).toBe('rojo-rbx/rojo@7.9.0')
    expect(snapshot.pins.stylua).toBe(TOOLCHAIN_PINS.stylua)
  })

  it('rewrites rokit.toml preserving comments and updates Rojo plugin when Rojo changes', async () => {
    writeFileSync(
      path.join(projectDir, 'rokit.toml'),
      [
        '# Custom header comment',
        '[tools]',
        'rojo = "rojo-rbx/rojo@7.7.1" # keep comment',
        'stylua = "JohnnyMorganz/StyLua@2.7.0"',
        ''
      ].join('\n')
    )
    const installFromRokit = vi.fn(async () => ({
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    }))
    const installRojoPlugin = vi.fn(async () => ({
      ok: true,
      plugin: { installed: true, source: 'local', path: 'Rojo.rbxm', pluginsDir: '', message: null },
      error: null,
      guidance: []
    }))
    const invalidate = vi.fn()
    const fakeFetch = vi.fn(async (url: string) => {
      if (url.includes('rojo-rbx/rojo')) {
        return new Response(JSON.stringify({ tag_name: 'v7.8.1' }), { status: 200 })
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch

    const service = new ToolchainUpdateService({
      projectService: { findById: () => project } as unknown as ProjectService,
      toolchainService: {
        installFromRokit,
        installRojoPlugin
      } as unknown as ToolchainService,
      environmentService: {
        invalidate,
        status: async () =>
          ({
            projectId: project.id,
            projectPath: project.path,
            checkedAt: '',
            ready: true,
            summary: 'Ready',
            requiredMissing: [],
            tools: [],
            features: [],
            setup: { available: true, reason: null }
          }) as ProjectEnvironmentStatus
      } as unknown as ProjectEnvironmentService,
      logger,
      env: {},
      fetchFn: fakeFetch
    })

    const result = await service.updateProjectTools(project.id)
    expect(result.updatedTools).toEqual(['rojo'])
    expect(result.rojoPluginUpdated).toBe(true)
    expect(installFromRokit).toHaveBeenCalledWith(projectDir)
    expect(installRojoPlugin).toHaveBeenCalledWith(projectDir)
    expect(invalidate).toHaveBeenCalledWith(project.id)

    const updatedToml = readFileSync(path.join(projectDir, 'rokit.toml'), 'utf8')
    expect(updatedToml).toContain('# Custom header comment')
    expect(updatedToml).toContain('rojo = "rojo-rbx/rojo@7.8.1" # keep comment')
  })
})
