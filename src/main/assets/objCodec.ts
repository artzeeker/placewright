import { Document, NodeIO } from '@gltf-transform/core'
import { computeBounds } from './mathBounds'

export function parseObjToDocument(objText: string, mtlText?: string): Document {
  const mtlColors = new Map<string, [number, number, number]>()
  if (mtlText) {
    let activeMat = ''
    for (const rawLine of mtlText.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const parts = line.split(/\s+/)
      if (parts[0] === 'newmtl' && parts[1]) {
        activeMat = parts.slice(1).join(' ')
      } else if (parts[0] === 'Kd' && activeMat && parts.length >= 4) {
        const r = Number(parts[1])
        const g = Number(parts[2])
        const b = Number(parts[3])
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          mtlColors.set(activeMat, [r, g, b])
        }
      }
    }
  }

  const positions: number[] = []
  const uvs: number[] = []
  const normals: number[] = []

  interface GroupBucket {
    name: string
    materialName: string
    outPos: number[]
    outUv: number[]
    outNorm: number[]
    outIdx: number[]
    vertMap: Map<string, number>
  }

  const groups = new Map<string, GroupBucket>()
  let currentObject = 'Mesh'
  let currentMaterial = ''

  function getBucket(name: string, mat: string): GroupBucket {
    const key = `${name}::${mat}`
    let bucket = groups.get(key)
    if (!bucket) {
      bucket = {
        name: name || 'Mesh',
        materialName: mat,
        outPos: [],
        outUv: [],
        outNorm: [],
        outIdx: [],
        vertMap: new Map()
      }
      groups.set(key, bucket)
    }
    return bucket
  }

  function resolveIndex(rawIdx: string, count: number): number {
    const parsed = parseInt(rawIdx, 10)
    if (!Number.isFinite(parsed) || parsed === 0) return -1
    const zeroBased = parsed > 0 ? parsed - 1 : count + parsed
    return zeroBased >= 0 && zeroBased < count ? zeroBased : -1
  }

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const tag = parts[0]

    if (tag === 'v' && parts.length >= 4) {
      positions.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0)
    } else if (tag === 'vt' && parts.length >= 3) {
      uvs.push(Number(parts[1]) || 0, Number(parts[2]) || 0)
    } else if (tag === 'vn' && parts.length >= 4) {
      normals.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0)
    } else if (tag === 'o' || tag === 'g') {
      currentObject = parts.slice(1).join('_').trim() || 'Mesh'
    } else if (tag === 'usemtl') {
      currentMaterial = parts.slice(1).join(' ').trim()
    } else if (tag === 'f' && parts.length >= 4) {
      const bucket = getBucket(currentObject, currentMaterial)
      const faceTokens = parts.slice(1)
      const faceIndices: number[] = []
      for (const token of faceTokens) {
        let idx = bucket.vertMap.get(token)
        if (idx === undefined) {
          const [vTok, vtTok, vnTok] = token.split('/')
          const vi = resolveIndex(vTok, positions.length / 3)
          if (vi < 0) continue
          idx = bucket.outPos.length / 3
          bucket.outPos.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2])
          if (vtTok) {
            const vti = resolveIndex(vtTok, uvs.length / 2)
            if (vti >= 0) {
              bucket.outUv.push(uvs[vti * 2], 1 - uvs[vti * 2 + 1])
            } else {
              bucket.outUv.push(0, 0)
            }
          }
          if (vnTok) {
            const vni = resolveIndex(vnTok, normals.length / 3)
            if (vni >= 0) {
              bucket.outNorm.push(normals[vni * 3], normals[vni * 3 + 1], normals[vni * 3 + 2])
            } else {
              bucket.outNorm.push(0, 1, 0)
            }
          }
          bucket.vertMap.set(token, idx)
        }
        faceIndices.push(idx)
      }
      for (let i = 1; i + 1 < faceIndices.length; i += 1) {
        bucket.outIdx.push(faceIndices[0], faceIndices[i], faceIndices[i + 1])
      }
    }
  }

  const doc = new Document()
  const buffer = doc.createBuffer('obj-buffer')
  const scene = doc.createScene('Scene')
  const materials = new Map<string, ReturnType<Document['createMaterial']>>()

  for (const bucket of groups.values()) {
    if (bucket.outIdx.length < 3 || bucket.outPos.length < 9) continue

    const posArr = new Float32Array(bucket.outPos)
    const idxArr = new Uint32Array(bucket.outIdx)
    const vertCount = posArr.length / 3

    // Generate smooth normals when absent.
    let normArr: Float32Array<ArrayBuffer>
    if (bucket.outNorm.length === bucket.outPos.length) {
      normArr = new Float32Array(bucket.outNorm)
    } else {
      normArr = new Float32Array(bucket.outPos.length)
      for (let i = 0; i + 2 < idxArr.length; i += 3) {
        const a = idxArr[i] * 3
        const b = idxArr[i + 1] * 3
        const c = idxArr[i + 2] * 3
        const ax = posArr[b] - posArr[a]
        const ay = posArr[b + 1] - posArr[a + 1]
        const az = posArr[b + 2] - posArr[a + 2]
        const bx = posArr[c] - posArr[a]
        const by = posArr[c + 1] - posArr[a + 1]
        const bz = posArr[c + 2] - posArr[a + 2]
        const nx = ay * bz - az * by
        const ny = az * bx - ax * bz
        const nz = ax * by - ay * bx
        normArr[a] += nx
        normArr[a + 1] += ny
        normArr[a + 2] += nz
        normArr[b] += nx
        normArr[b + 1] += ny
        normArr[b + 2] += nz
        normArr[c] += nx
        normArr[c + 1] += ny
        normArr[c + 2] += nz
      }
      for (let i = 0; i < vertCount; i += 1) {
        const o = i * 3
        const len = Math.hypot(normArr[o], normArr[o + 1], normArr[o + 2])
        if (len > 1e-8) {
          normArr[o] /= len
          normArr[o + 1] /= len
          normArr[o + 2] /= len
        } else {
          normArr[o] = 0
          normArr[o + 1] = 1
          normArr[o + 2] = 0
        }
      }
    }

    const posAccessor = doc.createAccessor(`${bucket.name}_pos`).setType('VEC3').setArray(posArr).setBuffer(buffer)
    const normAccessor = doc.createAccessor(`${bucket.name}_norm`).setType('VEC3').setArray(normArr).setBuffer(buffer)
    const idxAccessor = doc.createAccessor(`${bucket.name}_idx`).setType('SCALAR').setArray(idxArr).setBuffer(buffer)

    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', posAccessor)
      .setAttribute('NORMAL', normAccessor)
      .setIndices(idxAccessor)

    if (bucket.outUv.length === vertCount * 2) {
      const uvAccessor = doc
        .createAccessor(`${bucket.name}_uv`)
        .setType('VEC2')
        .setArray(new Float32Array(bucket.outUv))
        .setBuffer(buffer)
      prim.setAttribute('TEXCOORD_0', uvAccessor)
    }

    const matKey = bucket.materialName || '__default'
    let material = materials.get(matKey)
    if (!material) {
      const kd = mtlColors.get(bucket.materialName) ?? [0.78, 0.78, 0.8]
      material = doc
        .createMaterial(bucket.materialName || 'Material')
        .setBaseColorFactor([kd[0], kd[1], kd[2], 1])
        .setRoughnessFactor(0.75)
        .setMetallicFactor(0.05)
      materials.set(matKey, material)
    }
    prim.setMaterial(material)

    const mesh = doc.createMesh(bucket.name).addPrimitive(prim)
    const node = doc.createNode(bucket.name).setMesh(mesh)
    scene.addChild(node)
  }

  if (scene.listChildren().length === 0) {
    throw new Error('OBJ file does not contain any valid triangle faces.')
  }
  computeBounds(doc)
  return doc
}

export async function objToGlbBuffer(objText: string, mtlText?: string): Promise<Uint8Array> {
  const doc = parseObjToDocument(objText, mtlText)
  const io = new NodeIO()
  return io.writeBinary(doc)
}

export async function glbBufferToObj(
  glbBuffer: Uint8Array,
  baseName: string
): Promise<{ objText: string; mtlText: string }> {
  const io = new NodeIO()
  const doc = await io.readBinary(glbBuffer)
  const objLines: string[] = [
    '# Exported by Placewright 3D Asset Forge',
    `mtllib ${baseName}.mtl`,
    ''
  ]
  const mtlLines: string[] = ['# Material library exported by Placewright', '']
  const writtenMaterials = new Set<string>()

  let vOffset = 1
  let vtOffset = 1
  let vnOffset = 1

  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  const nodes = scene ? scene.listChildren() : root.listNodes()

  const walk = (node: ReturnType<Document['createNode']>, parentMatrix: number[]): void => {
    const local = node.getMatrix()
    const world = multiplyMat4(parentMatrix, local)
    const mesh = node.getMesh()
    if (mesh) {
      const safeName = (node.getName() || mesh.getName() || 'Mesh').replace(/\s+/g, '_')
      objLines.push(`o ${safeName}`)
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION')
        if (!pos) continue
        const norm = prim.getAttribute('NORMAL')
        const uv = prim.getAttribute('TEXCOORD_0')
        const idx = prim.getIndices()
        const mat = prim.getMaterial()
        const matName = (mat?.getName() || 'DefaultMat').replace(/\s+/g, '_')

        if (!writtenMaterials.has(matName)) {
          writtenMaterials.add(matName)
          const bc = mat?.getBaseColorFactor() ?? [0.8, 0.8, 0.8, 1]
          mtlLines.push(`newmtl ${matName}`)
          mtlLines.push(`Kd ${bc[0].toFixed(4)} ${bc[1].toFixed(4)} ${bc[2].toFixed(4)}`)
          mtlLines.push(`Ks 0.2000 0.2000 0.2000`)
          mtlLines.push(`Ns ${Math.round((1 - (mat?.getRoughnessFactor() ?? 0.6)) * 200)}`)
          mtlLines.push('')
        }
        objLines.push(`usemtl ${matName}`)

        const count = pos.getCount()
        const p: [number, number, number] = [0, 0, 0]
        for (let i = 0; i < count; i += 1) {
          pos.getElement(i, p)
          const tx = world[0] * p[0] + world[4] * p[1] + world[8] * p[2] + world[12]
          const ty = world[1] * p[0] + world[5] * p[1] + world[9] * p[2] + world[13]
          const tz = world[2] * p[0] + world[6] * p[1] + world[10] * p[2] + world[14]
          objLines.push(`v ${tx.toFixed(6)} ${ty.toFixed(6)} ${tz.toFixed(6)}`)
        }
        if (uv) {
          const t: [number, number] = [0, 0]
          for (let i = 0; i < count; i += 1) {
            uv.getElement(i, t)
            objLines.push(`vt ${t[0].toFixed(6)} ${(1 - t[1]).toFixed(6)}`)
          }
        }
        if (norm) {
          const n: [number, number, number] = [0, 0, 0]
          for (let i = 0; i < count; i += 1) {
            norm.getElement(i, n)
            const nx = world[0] * n[0] + world[4] * n[1] + world[8] * n[2]
            const ny = world[1] * n[0] + world[5] * n[1] + world[9] * n[2]
            const nz = world[2] * n[0] + world[6] * n[1] + world[10] * n[2]
            const len = Math.hypot(nx, ny, nz) || 1
            objLines.push(`vn ${(nx / len).toFixed(6)} ${(ny / len).toFixed(6)} ${(nz / len).toFixed(6)}`)
          }
        }

        const totalIndices = idx ? idx.getCount() : count
        for (let i = 0; i + 2 < totalIndices; i += 3) {
          const ia = idx ? idx.getScalar(i) : i
          const ib = idx ? idx.getScalar(i + 1) : i + 1
          const ic = idx ? idx.getScalar(i + 2) : i + 2
          const fmt = (vi: number): string => {
            const v = vOffset + vi
            if (uv && norm) return `${v}/${vtOffset + vi}/${vnOffset + vi}`
            if (uv) return `${v}/${vtOffset + vi}`
            if (norm) return `${v}//${vnOffset + vi}`
            return `${v}`
          }
          objLines.push(`f ${fmt(ia)} ${fmt(ib)} ${fmt(ic)}`)
        }

        vOffset += count
        if (uv) vtOffset += count
        if (norm) vnOffset += count
      }
      objLines.push('')
    }

    for (const child of node.listChildren()) {
      walk(child, world)
    }
  }

  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  for (const node of nodes) {
    walk(node, identity)
  }

  return {
    objText: objLines.join('\n'),
    mtlText: mtlLines.join('\n')
  }
}

function multiplyMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3]
    }
  }
  return out
}
