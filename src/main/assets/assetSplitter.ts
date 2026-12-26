import { NodeIO, type Node } from '@gltf-transform/core'
import { prune } from '@gltf-transform/functions'
import {
  IDENTITY_MAT4,
  computeBounds,
  multiplyMat4,
  transformNormal,
  transformPoint,
  type Mat4
} from './mathBounds'

interface MeshEntry {
  name: string
  node: Node
  worldMatrix: Mat4
}

function collectMeshEntries(doc: Awaited<ReturnType<NodeIO['readBinary']>>): MeshEntry[] {
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  const roots = scene ? scene.listChildren() : root.listNodes()
  const entries: MeshEntry[] = []

  const walk = (node: Node, parentMat: Mat4): void => {
    const world = multiplyMat4(parentMat, node.getMatrix())
    const mesh = node.getMesh()
    if (mesh) {
      const name = node.getName() || mesh.getName() || `Mesh_${entries.length + 1}`
      entries.push({ name, node, worldMatrix: world })
    }
    for (const child of node.listChildren()) {
      walk(child, world)
    }
  }

  for (const node of roots) {
    walk(node, IDENTITY_MAT4)
  }
  return entries
}

export async function listSplittableParts(modelGlb: Uint8Array): Promise<string[]> {
  const io = new NodeIO()
  const doc = await io.readBinary(modelGlb)
  return collectMeshEntries(doc).map((entry) => entry.name)
}

export async function extractPartGlb(
  modelGlb: Uint8Array,
  partName: string
): Promise<Uint8Array> {
  const io = new NodeIO()
  const doc = await io.readBinary(modelGlb)
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) {
    throw new Error('Asset GLB has no default scene.')
  }

  const entries = collectMeshEntries(doc)
  const target = entries.find((entry) => entry.name === partName)
  if (!target || !target.node.getMesh()) {
    throw new Error(`Sub-mesh "${partName}" was not found in this asset.`)
  }

  const clonedMesh = target.node.getMesh()!.clone()
  const world = target.worldMatrix
  const buf = root.listBuffers()[0] ?? doc.createBuffer()

  for (const prim of clonedMesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION')
    if (pos) {
      const arr = new Float32Array(pos.getCount() * 3)
      const p: [number, number, number] = [0, 0, 0]
      for (let i = 0; i < pos.getCount(); i += 1) {
        pos.getElement(i, p)
        const [wx, wy, wz] = transformPoint(world, p[0], p[1], p[2])
        arr[i * 3] = wx
        arr[i * 3 + 1] = wy
        arr[i * 3 + 2] = wz
      }
      prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(arr).setBuffer(buf))
    }
    const norm = prim.getAttribute('NORMAL')
    if (norm) {
      const arr = new Float32Array(norm.getCount() * 3)
      const n: [number, number, number] = [0, 0, 0]
      for (let i = 0; i < norm.getCount(); i += 1) {
        norm.getElement(i, n)
        const [nx, ny, nz] = transformNormal(world, n[0], n[1], n[2])
        arr[i * 3] = nx
        arr[i * 3 + 1] = ny
        arr[i * 3 + 2] = nz
      }
      prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(arr).setBuffer(buf))
    }
  }

  for (const old of [...scene.listChildren()]) {
    scene.removeChild(old)
  }
  const isolatedNode = doc.createNode(partName).setMesh(clonedMesh)
  scene.addChild(isolatedNode)

  // Center X/Z and ground bottom at Y=0 for standalone Roblox MeshPart ergonomics.
  const bounds = computeBounds(doc)
  const tx = -((bounds.min[0] + bounds.max[0]) * 0.5)
  const ty = -bounds.min[1]
  const tz = -((bounds.min[2] + bounds.max[2]) * 0.5)
  for (const prim of clonedMesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION')
    if (!pos) continue
    const arr = new Float32Array(pos.getCount() * 3)
    const p: [number, number, number] = [0, 0, 0]
    for (let i = 0; i < pos.getCount(); i += 1) {
      pos.getElement(i, p)
      arr[i * 3] = p[0] + tx
      arr[i * 3 + 1] = p[1] + ty
      arr[i * 3 + 2] = p[2] + tz
    }
    pos.setArray(arr)
  }

  await doc.transform(prune({ keepAttributes: true, keepSolidTextures: true }))
  return io.writeBinary(doc)
}

export async function extractAllPartsGlb(
  modelGlb: Uint8Array
): Promise<Array<{ name: string; glb: Uint8Array }>> {
  const partNames = await listSplittableParts(modelGlb)
  const results: Array<{ name: string; glb: Uint8Array }> = []
  for (const name of partNames) {
    const glb = await extractPartGlb(modelGlb, name)
    results.push({ name, glb })
  }
  return results
}
