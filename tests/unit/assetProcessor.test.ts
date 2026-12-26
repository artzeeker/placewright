import { Document, NodeIO } from '@gltf-transform/core'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EDIT_PARAMS,
  applyAssetEdits,
  computeAutoFixEdits
} from '../../src/main/assets/assetProcessor'
import { STUD_IN_METERS } from '../../src/main/assets/mathBounds'
import { encodePng } from '../../src/main/assets/pngCodec'
import { validateGlbBuffer } from '../../src/main/assets/robloxValidator'

async function makeHighPolySphereLikeGlb(options: {
  negativeScale?: boolean
  yOffsetStuds?: number
  texSize?: number
  segments?: number
} = {}): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene('Scene')
  const ws = options.segments ?? 110
  const hs = options.segments ?? 110
  const r = 1 * STUD_IN_METERS
  const yOff = (options.yOffsetStuds ?? 0) * STUD_IN_METERS

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let iy = 0; iy <= hs; iy += 1) {
    const v = iy / hs
    const phi = v * Math.PI
    for (let ix = 0; ix <= ws; ix += 1) {
      const u = ix / ws
      const theta = u * Math.PI * 2
      const nx = Math.cos(theta) * Math.sin(phi)
      const ny = Math.cos(phi)
      const nz = Math.sin(theta) * Math.sin(phi)
      positions.push(nx * r, ny * r + yOff, nz * r)
      normals.push(nx, ny, nz)
      uvs.push(u, v)
    }
  }
  const stride = ws + 1
  for (let iy = 0; iy < hs; iy += 1) {
    for (let ix = 0; ix < ws; ix += 1) {
      const a = iy * stride + ix
      const b = a + 1
      const c = a + stride
      const d = c + 1
      if (iy > 0) indices.push(a, c, b)
      if (iy < hs - 1) indices.push(b, c, d)
    }
  }

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))

  const mat = doc.createMaterial('Mat').setBaseColorFactor([0.8, 0.8, 0.8, 1])
  if (options.texSize) {
    const s = options.texSize
    const rgba = new Uint8Array(s * s * 4)
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const i = (y * s + x) * 4
        const checker = ((x >> 4) + (y >> 4)) & 1
        rgba[i] = checker ? 210 : 80
        rgba[i + 1] = (x * 255) / s
        rgba[i + 2] = (y * 255) / s
        rgba[i + 3] = 255
      }
    }
    mat.setBaseColorTexture(
      doc.createTexture('Large').setMimeType('image/png').setImage(encodePng({ width: s, height: s, data: rgba }))
    )
  }
  prim.setMaterial(mat)

  const node = doc.createNode('Ball').setMesh(doc.createMesh('Ball').addPrimitive(prim))
  if (options.negativeScale) node.setScale([-1, 1, 1])
  scene.addChild(node)
  return new NodeIO().writeBinary(doc)
}

describe('assetProcessor', () => {
  it('grounds bottom-center, scales target height in studs, and bakes negative scale', async () => {
    const source = await makeHighPolySphereLikeGlb({
      segments: 12,
      negativeScale: true,
      yOffsetStuds: 5
    })
    const edited = await applyAssetEdits(source, {
      ...DEFAULT_EDIT_PARAMS,
      targetHeightStuds: 4,
      pivotMode: 'bottom-center',
      rotationDeg: { x: 0, y: 90, z: 0 }
    })

    const report = await validateGlbBuffer(edited, 'prop')
    expect(report.hasNegativeScale).toBe(false)
    expect(report.dimensionsStuds.y).toBeCloseTo(4, 1)
    expect(report.minYStuds).toBeCloseTo(0, 1)
    expect(report.status).toBe('ready')
  })

  it('decimates high-poly mesh with meshoptimizer and auto-fixes blocked prop to ready', async () => {
    const source = await makeHighPolySphereLikeGlb({
      segments: 108, // > 23,000 tris
      negativeScale: true,
      yOffsetStuds: 4,
      texSize: 1200
    })
    const before = await validateGlbBuffer(source, 'prop')
    expect(before.status).toBe('blocked')
    expect(before.totalTriangles).toBeGreaterThan(20_000)

    const fixParams = computeAutoFixEdits(DEFAULT_EDIT_PARAMS, before)
    const afterBytes = await applyAssetEdits(source, fixParams)
    const after = await validateGlbBuffer(afterBytes, 'prop')

    expect(after.totalTriangles).toBeLessThan(5_000)
    expect(after.hasNegativeScale).toBe(false)
    expect(after.minYStuds).toBeCloseTo(0, 1)
    expect(after.textures[0]?.width).toBeLessThanOrEqual(1024)
    expect(after.status).toBe('ready')
  })
})
