import { Document, NodeIO } from '@gltf-transform/core'
import { describe, expect, it } from 'vitest'
import { STUD_IN_METERS } from '../../src/main/assets/mathBounds'
import { encodePng } from '../../src/main/assets/pngCodec'
import { validateGlbBuffer } from '../../src/main/assets/robloxValidator'

async function makeBoxGlb(options: {
  widthStuds?: number
  heightStuds?: number
  depthStuds?: number
  yOffsetStuds?: number
  negativeScale?: boolean
  includeUv?: boolean
  textureSize?: number
  gridSubdiv?: number
} = {}): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene('Scene')
  const w = (options.widthStuds ?? 2) * STUD_IN_METERS
  const h = (options.heightStuds ?? 2) * STUD_IN_METERS
  const d = (options.depthStuds ?? 2) * STUD_IN_METERS
  const yOff = (options.yOffsetStuds ?? 0) * STUD_IN_METERS
  const subdiv = options.gridSubdiv ?? 1

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  // Simple subdivided grid plane/volume for tri count testing
  for (let iy = 0; iy <= subdiv; iy += 1) {
    for (let ix = 0; ix <= subdiv; ix += 1) {
      const u = ix / subdiv
      const v = iy / subdiv
      positions.push((u - 0.5) * w, yOff + v * h, (u - 0.5) * d * 0.2)
      normals.push(0, 0, 1)
      uvs.push(u, v)
    }
  }
  const stride = subdiv + 1
  for (let iy = 0; iy < subdiv; iy += 1) {
    for (let ix = 0; ix < subdiv; ix += 1) {
      const a = iy * stride + ix
      const b = a + 1
      const c = a + stride
      const dIdx = c + 1
      indices.push(a, b, c, b, dIdx, c)
    }
  }

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))

  if (options.includeUv !== false) {
    prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
  }

  const mat = doc.createMaterial('Mat').setBaseColorFactor([0.8, 0.4, 0.2, 1])
  if (options.textureSize) {
    const s = options.textureSize
    const rgba = new Uint8Array(s * s * 4).fill(180)
    const png = encodePng({ width: s, height: s, data: rgba })
    const tex = doc.createTexture('BigTex').setMimeType('image/png').setImage(png)
    mat.setBaseColorTexture(tex)
  }
  prim.setMaterial(mat)

  const mesh = doc.createMesh('TestMesh').addPrimitive(prim)
  const node = doc.createNode('TestMesh').setMesh(mesh)
  if (options.negativeScale) {
    node.setScale([-1, 1, 1])
  }
  scene.addChild(node)

  return new NodeIO().writeBinary(doc)
}

describe('robloxValidator', () => {
  it('marks a clean low-poly grounded prop as ready with accurate stud dimensions', async () => {
    const glb = await makeBoxGlb({ widthStuds: 4, heightStuds: 6, depthStuds: 2, yOffsetStuds: 0 })
    const report = await validateGlbBuffer(glb, 'prop')
    expect(report.status).toBe('ready')
    expect(report.score).toBe(100)
    expect(report.dimensionsStuds.x).toBeCloseTo(4, 1)
    expect(report.dimensionsStuds.y).toBeCloseTo(6, 1)
    expect(report.minYStuds).toBeCloseTo(0, 1)
    expect(report.hasNegativeScale).toBe(false)
    expect(report.hasUvs).toBe(true)
    expect(report.hasNormals).toBe(true)
  })

  it('blocks UGC accessories exceeding 4,000 triangles', async () => {
    // 48 * 48 * 2 = 4,608 tris
    const glb = await makeBoxGlb({ gridSubdiv: 48 })
    const report = await validateGlbBuffer(glb, 'ugc')
    expect(report.totalTriangles).toBeGreaterThan(4000)
    expect(report.status).toBe('blocked')
    const triCheck = report.checks.find((c) => c.id === 'triangles')
    expect(triCheck?.status).toBe('fail')
    expect(triCheck?.autoFixable).toBe(true)
  })

  it('blocks assets exceeding 20,000 triangles per MeshPart', async () => {
    // 105 * 105 * 2 = 22,050 tris
    const glb = await makeBoxGlb({ gridSubdiv: 105 })
    const report = await validateGlbBuffer(glb, 'prop')
    expect(report.maxMeshTriangles).toBeGreaterThan(20_000)
    expect(report.status).toBe('blocked')
  })

  it('blocks negative node scale and flags off-ground pivot & oversized texture', async () => {
    const glb = await makeBoxGlb({
      negativeScale: true,
      yOffsetStuds: 3.5,
      textureSize: 1200
    })
    const report = await validateGlbBuffer(glb, 'prop')
    expect(report.hasNegativeScale).toBe(true)
    expect(report.status).toBe('blocked')
    expect(report.checks.find((c) => c.id === 'negative-scale')?.status).toBe('fail')
    expect(report.checks.find((c) => c.id === 'pivot')?.status).toBe('warn')
    expect(report.checks.find((c) => c.id === 'textures')?.status).toBe('warn')
  })
})
