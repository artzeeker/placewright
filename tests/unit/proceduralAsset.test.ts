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
import { NodeIO } from '@gltf-transform/core'
import { compileProceduralCode, computeSignedVolume } from '../../src/main/assets/proceduralCompiler'
import { runProceduralSandbox } from '../../src/main/assets/proceduralSandbox'
import { listAssetTemplates, findAssetTemplate } from '../../src/main/assets/proceduralTemplates'
import { validateGlbBuffer } from '../../src/main/assets/robloxValidator'

let tempRoot: string | null = null

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

function createTempLauncher(dir: string): string {
  const scriptPath = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
  if (process.platform === 'win32') {
    const file = path.join(dir, 'mock-dsh.cmd')
    writeFileSync(file, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
    return file
  }
  const file = path.join(dir, 'mock-dsh.sh')
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

describe('procedural 3D sandbox, compiler, and templates', () => {
  it('blocks access to forbidden Node globals inside the sandbox', async () => {
    await expect(
      runProceduralSandbox('function build(ctx) { process.exit(1); }')
    ).rejects.toThrow(/process/i)

    await expect(
      runProceduralSandbox('function build(ctx) { require("node:fs"); }')
    ).rejects.toThrow(/require/i)
  })

  it('times out infinite loops cleanly in the isolated worker', async () => {
    await expect(
      runProceduralSandbox('function build(ctx) { while (true) {} }', {}, 1200)
    ).rejects.toThrow(/timed out|terminated|execution/i)
  }, 8000)

  it('compiles all built-in starter templates into Roblox Game-Ready GLBs', async () => {
    const templates = listAssetTemplates()
    expect(templates.length).toBeGreaterThanOrEqual(6)

    for (const summary of templates) {
      const tpl = findAssetTemplate(summary.id)!
      const compiled = await compileProceduralCode(tpl.code, {})
      expect(compiled.triangleCount).toBeGreaterThan(0)
      expect(compiled.partCount).toBeGreaterThan(0)

      const report = await validateGlbBuffer(compiled.glb, tpl.profile)
      expect(report.status).toBe('ready')
      expect(report.score).toBe(100)
      expect(report.minYStuds).toBeCloseTo(0, 1)
    }
  })

  it('supports lathe, extrude, tube, displace, mirror, and radialArray DSL builders', async () => {
    const code = `
      function build(ctx) {
        const mat = ctx.material({ texture: ctx.texture('stoneBrick', { color: '#889098', scale: 3 }) });
        const vase = ctx.lathe([[0.3, 0], [0.7, 0.8], [0.4, 1.5]], 12);
        const fin = ctx.extrude([[0, 0], [0.5, 0], [0.2, 1]], { depth: 0.1 });
        const ring = ctx.radialArray(fin, { count: 4, radius: 0.6 });
        const handle = ctx.tube([[0.5, 0.4, 0], [0.9, 0.9, 0], [0.45, 1.3, 0]], 0.08, 10, 6);
        const rock = ctx.displace(ctx.sphere(0.4, 8, 6), { scale: 1.5, amplitude: 0.08, seed: 3 });
        ctx.part('Vase', vase, mat);
        ctx.part('Fins', ring, mat);
        ctx.part('Handle', ctx.mirror(handle, 'x'), mat);
        ctx.part('Rock', rock, mat, { pos: [1.5, 0.4, 0] });
      }
    `
    const compiled = await compileProceduralCode(code, {})
    expect(compiled.partCount).toBe(4)
    expect(compiled.triangleCount).toBeGreaterThan(100)
    const report = await validateGlbBuffer(compiled.glb, 'prop')
    expect(report.status).toBe('ready')
    expect(report.textures.length).toBeGreaterThan(0)
  })

  it('generates outward-facing winding and aligned normals for every procedural primitive', async () => {
    const cases: Array<{ name: string; code: string; checkVolume?: boolean }> = [
      { name: 'box', code: `ctx.part('m', ctx.box(1, 2, 1), mat);` },
      { name: 'roundedBox', code: `ctx.part('m', ctx.roundedBox(1, 1.4, 1.2, 0.15, 2), mat);` },
      { name: 'cylinder', code: `ctx.part('m', ctx.cylinder(0.4, 0.6, 1.5, 16), mat);` },
      { name: 'cone', code: `ctx.part('m', ctx.cone(0.6, 1.5, 16), mat);` },
      { name: 'sphere', code: `ctx.part('m', ctx.sphere(0.6, 16, 12), mat);` },
      { name: 'capsule', code: `ctx.part('m', ctx.capsule(0.35, 0.9, 14, 6), mat);` },
      { name: 'torus', code: `ctx.part('m', ctx.torus(0.7, 0.2, 16, 10), mat);` },
      { name: 'prism', code: `ctx.part('m', ctx.prism(0.6, 1.2, 6), mat);` },
      { name: 'wedge', code: `ctx.part('m', ctx.wedge(1, 1, 1.5), mat);` },
      {
        name: 'lathe-bottom-up',
        code: `ctx.part('m', ctx.lathe([[0.01, 0], [0.5, 0], [0.7, 0.6], [0.3, 1.2], [0.01, 1.2]], 16), mat);`
      },
      {
        name: 'lathe-top-down',
        code: `ctx.part('m', ctx.lathe([[0.01, 1.2], [0.3, 1.2], [0.7, 0.6], [0.5, 0], [0.01, 0]], 16), mat);`
      },
      {
        name: 'lathe-poles',
        code: `ctx.part('m', ctx.lathe([[0, 0], [0.5, 0.3], [0.4, 1.0], [0, 1.2]], 16), mat);`
      },
      {
        name: 'extrude-ccw',
        code: `ctx.part('m', ctx.extrude([[0, 0], [1, 0], [1, 1], [0, 1]], { depth: 0.4 }), mat);`
      },
      {
        name: 'extrude-cw',
        code: `ctx.part('m', ctx.extrude([[0, 0], [0, 1], [1, 1], [1, 0]], { depth: 0.4 }), mat);`
      },
      {
        name: 'tube',
        code: `ctx.part('m', ctx.tube([[0, 0, 0], [0.5, 0.8, 0], [1.2, 0.9, 0.2]], 0.15, 12, 8), mat);`
      },
      {
        name: 'loft-ccw',
        code: `ctx.part('m', ctx.loft([[[0,0,0],[1,0,0],[1,0,1],[0,0,1]], [[0.2,1,0.2],[0.8,1,0.2],[0.8,1,0.8],[0.2,1,0.8]]]), mat);`,
        checkVolume: false
      },
      {
        name: 'loft-cw',
        code: `ctx.part('m', ctx.loft([[[0,0,0],[0,0,1],[1,0,1],[1,0,0]], [[0.2,1,0.2],[0.2,1,0.8],[0.8,1,0.8],[0.8,1,0.2]]]), mat);`,
        checkVolume: false
      },
      {
        name: 'mirror',
        code: `ctx.part('m', ctx.mirror(ctx.box(0.5, 0.5, 0.5), 'x'), mat);`
      }
    ]

    const io = new NodeIO()
    for (const testCase of cases) {
      const code = `function build(ctx) { const mat = ctx.material({ color: '#c8b8a6' }); ${testCase.code} }`
      const compiled = await compileProceduralCode(code, {})
      const doc = await io.readBinary(compiled.glb)
      const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())
      expect(prims.length, testCase.name).toBeGreaterThan(0)

      for (const prim of prims) {
        const pos = prim.getAttribute('POSITION')!.getArray()!
        const norm = prim.getAttribute('NORMAL')!.getArray()!
        const idx = prim.getIndices()!.getArray()!

        if (testCase.checkVolume !== false) {
          expect(computeSignedVolume({ positions: pos, indices: idx }), `${testCase.name} signed volume`).toBeGreaterThan(0)
        } else {
          const vCount = Math.floor(pos.length / 3)
          let cx = 0, cy = 0, cz = 0
          for (let i = 0; i < vCount; i += 1) {
            cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2]
          }
          cx /= vCount; cy /= vCount; cz /= vCount
          let radialSum = 0
          for (let i = 0; i + 2 < idx.length; i += 3) {
            const a = idx[i], b = idx[i + 1], c = idx[i + 2]
            const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
            const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2]
            const dx = pos[c * 3], dy = pos[c * 3 + 1], dz = pos[c * 3 + 2]
            const ux = bx - ax, uy = by - ay, uz = bz - az
            const vx = dx - ax, vy = dy - ay, vz = dz - az
            const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
            radialSum += gx * ((ax + bx + dx) / 3 - cx) + gy * ((ay + by + dy) / 3 - cy) + gz * ((az + bz + dz) / 3 - cz)
          }
          expect(radialSum, `${testCase.name} radial outward sum`).toBeGreaterThan(0)
        }

        let aligned = 0
        const triCount = Math.floor(idx.length / 3)
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const a = idx[i], b = idx[i + 1], c = idx[i + 2]
          const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
          const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az
          const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az
          const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
          const glen = Math.hypot(gx, gy, gz)
          if (glen < 1e-8) {
            aligned += 1
            continue
          }
          const avgNx = (norm[a * 3] + norm[b * 3] + norm[c * 3]) / 3
          const avgNy = (norm[a * 3 + 1] + norm[b * 3 + 1] + norm[c * 3 + 1]) / 3
          const avgNz = (norm[a * 3 + 2] + norm[b * 3 + 2] + norm[c * 3 + 2]) / 3
          const nlen = Math.hypot(avgNx, avgNy, avgNz) || 1
          const dot = (gx * avgNx + gy * avgNy + gz * avgNz) / (glen * nlen)
          if (dot > 0) aligned += 1
        }
        expect(aligned, `${testCase.name} normal alignment`).toBe(triCount)
      }
    }
  })
})

describe('AssetsService end-to-end with mock ACP agent', () => {
  it('generates, refines, rebuilds params, syncs AssetCatalog.luau, and exports PBR pack', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-assets-test-'))
    const projectDir = path.join(tempRoot, 'My Roblox Game')
    mkdirSync(projectDir, { recursive: true })
    const launcher = createTempLauncher(tempRoot)

    const db = new AppDatabase(path.join(tempRoot, 'app.db'))
    const projectService = new ProjectService(new ProjectRepository(db.connection))
    const settingsService = new SettingsService(new SettingsRepository(db.connection))
    const agentService = new AgentService()
    const supervisor = new ProcessSupervisor()
    const logger = new Logger(path.join(tempRoot, 'app.log'))
    const project = projectService.register(projectDir)
    settingsService.setActiveAgentId('deepseek-harness')
    settingsService.setAgentOverridePath('deepseek-harness', launcher)

    const events: string[] = []
    const service = new AssetsService({
      repository: new AssetRepository(db.connection),
      projectService,
      agentService,
      settingsService,
      supervisor,
      logger,
      emitGenerationEvent: (ev) => events.push(ev.phase)
    })

    try {
      const generated = await service.generate({
        projectId: project.id,
        prompt: 'Wooden barrel with metal top rim',
        style: 'pbr-stylized',
        profile: 'prop'
      })
      expect(generated.kind).toBe('procedural')
      expect(generated.status).toBe('ready')
      expect(events).toContain('prompting')
      expect(events).toContain('compiling')
      expect(events).toContain('done')

      // Files written & Luau catalog synced
      const luauPath = path.join(projectDir, 'src', 'shared', 'AssetCatalog.luau')
      expect(existsSync(luauPath)).toBe(true)
      expect(readFileSync(luauPath, 'utf8')).toContain(`["${generated.slug}"]`)

      // Live parametric update rebuilds geometry cleanly
      const taller = await service.updateParams(project.id, generated.id, {
        ...generated.paramValues,
        height: 6
      })
      expect(taller.dimensionsStuds.y).toBeGreaterThan(5.5)

      // Iterative AI refine updates generator.js, session messages, and revision snapshots
      const v1Code = generated.generatorCode!
      const v1RevId = generated.revisions[0]?.id
      expect(generated.sessionMessages.length).toBeGreaterThanOrEqual(2)
      expect(generated.revisions).toHaveLength(1)
      expect(v1RevId).toBeTruthy()

      const refined = await service.refine({
        projectId: project.id,
        assetId: generated.id,
        instruction: 'Make it taller'
      })
      expect(refined.generatorCode).toContain('4.5')
      expect(refined.sessionMessages.length).toBeGreaterThanOrEqual(4)
      expect(refined.revisions).toHaveLength(2)

      // One-click restore reverts back to v1 generator code
      const restored = await service.restoreRevision(project.id, generated.id, v1RevId!)
      expect(restored.generatorCode).toBe(v1Code)
      expect(restored.sessionMessages.some((m) => /Restored v1/i.test(m.text))).toBe(true)

      // Save manual Roblox Asset ID & verify Luau sync
      const withId = await service.updateMeta(project.id, generated.id, {
        robloxAssetId: '1234567890'
      })
      expect(withId.robloxAssetId).toBe('rbxassetid://1234567890')
      expect(readFileSync(luauPath, 'utf8')).toContain('rbxassetid://1234567890')

      // Unpack SurfaceAppearance PBR texture pack
      const pbrOutDir = path.join(tempRoot, 'pbr-pack')
      const exported = await service.exportPbrPackToDir(project.id, generated.id, pbrOutDir)
      expect(exported.exported).toBe(true)
      expect(exported.paths.some((p) => p.endsWith('_ColorMap.png'))).toBe(true)
      expect(exported.paths.some((p) => p.endsWith('_RoughnessMap.png'))).toBe(true)
      expect(exported.paths.some((p) => p.endsWith('_MetalnessMap.png'))).toBe(true)
      expect(exported.paths.some((p) => p.endsWith('_NormalMap.png'))).toBe(true)

      // Export OBJ + MTL
      const objOutDir = path.join(tempRoot, 'obj-out')
      const objExport = await service.exportObjToDir(project.id, generated.id, objOutDir)
      expect(objExport.exported).toBe(true)
      expect(objExport.paths.some((p) => p.endsWith('.obj'))).toBe(true)
    } finally {
      await service.shutdown()
      await supervisor.terminateAll()
      db.close()
    }
  }, 30_000)
})
