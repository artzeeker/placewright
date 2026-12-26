import { NodeIO } from '@gltf-transform/core'
import { prune, simplify, weld } from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'
import type { AssetLodLevelSummary } from '@shared/contracts'

function countDocumentTriangles(doc: Awaited<ReturnType<NodeIO['readBinary']>>): number {
  let total = 0
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue
      const idx = prim.getIndices()
      const pos = prim.getAttribute('POSITION')
      const count = idx ? idx.getCount() : (pos?.getCount() ?? 0)
      total += Math.floor(count / 3)
    }
  }
  return total
}

async function simplifyToRatio(
  sourceGlb: Uint8Array,
  ratio: number,
  error: number
): Promise<{ glb: Uint8Array; triangles: number }> {
  const io = new NodeIO()
  const doc = await io.readBinary(sourceGlb)
  await MeshoptSimplifier.ready
  await doc.transform(
    weld(),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio,
      error
    }),
    prune({ keepAttributes: true, keepSolidTextures: true })
  )
  const triangles = countDocumentTriangles(doc)
  const glb = await io.writeBinary(doc)
  return { glb, triangles }
}

export async function generateAssetLods(modelGlb: Uint8Array): Promise<{
  lod1Glb: Uint8Array
  lod2Glb: Uint8Array
  levels: AssetLodLevelSummary[]
}> {
  const io = new NodeIO()
  const baseDoc = await io.readBinary(modelGlb)
  const lod0Tris = Math.max(1, countDocumentTriangles(baseDoc))

  const [lod1, lod2] = await Promise.all([
    simplifyToRatio(modelGlb, 0.5, 0.02),
    simplifyToRatio(modelGlb, 0.2, 0.06)
  ])

  const reduction = (tris: number): number =>
    Math.max(0, Math.min(99, Math.round((1 - tris / lod0Tris) * 100)))

  const levels: AssetLodLevelSummary[] = [
    {
      level: 0,
      label: 'LOD0 (Full)',
      ratio: 1,
      triangles: lod0Tris,
      fileSizeBytes: modelGlb.byteLength,
      reductionPercent: 0,
      recommendedDistanceStuds: 0
    },
    {
      level: 1,
      label: 'LOD1 (Mid)',
      ratio: 0.5,
      triangles: lod1.triangles,
      fileSizeBytes: lod1.glb.byteLength,
      reductionPercent: reduction(lod1.triangles),
      recommendedDistanceStuds: 45
    },
    {
      level: 2,
      label: 'LOD2 (Far)',
      ratio: 0.2,
      triangles: lod2.triangles,
      fileSizeBytes: lod2.glb.byteLength,
      reductionPercent: reduction(lod2.triangles),
      recommendedDistanceStuds: 110
    }
  ]

  return {
    lod1Glb: lod1.glb,
    lod2Glb: lod2.glb,
    levels
  }
}
