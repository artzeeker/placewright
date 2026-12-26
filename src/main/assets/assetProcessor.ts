import { NodeIO, type Document, type Node } from '@gltf-transform/core'
import { prune, simplify, weld } from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'
import type {
  AssetEditParams,
  RobloxValidationReport
} from '@shared/contracts'
import {
  IDENTITY_MAT4,
  STUD_IN_METERS,
  computeBounds,
  mat4Determinant3x3,
  multiplyMat4,
  transformNormal,
  transformPoint,
  type Mat4
} from './mathBounds'
import {
  adjustColorPng,
  downscalePngIfNeeded,
  parseHexColor,
  readImageDimensions
} from './pngCodec'
import { PROFILE_LIMITS, ROBLOX_MAX_FILE_BYTES } from './robloxValidator'

export const DEFAULT_EDIT_PARAMS: AssetEditParams = {
  targetHeightStuds: null,
  scaleMultiplier: 1,
  rotationDeg: { x: 0, y: 0, z: 0 },
  pivotMode: 'bottom-center',
  decimateRatio: 1,
  shading: 'preserve',
  albedoTint: '#ffffff',
  brightness: 1,
  saturation: 1,
  roughnessScale: 1,
  metalnessScale: 1,
  maxTextureSize: 0,
  doubleSided: false,
  hiddenNodeNames: []
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}

function makeEulerMatrix(rxDeg: number, ryDeg: number, rzDeg: number): Mat4 {
  const cx = Math.cos(degToRad(rxDeg)), sx = Math.sin(degToRad(rxDeg))
  const cy = Math.cos(degToRad(ryDeg)), sy = Math.sin(degToRad(ryDeg))
  const cz = Math.cos(degToRad(rzDeg)), sz = Math.sin(degToRad(rzDeg))
  // Y * X * Z order
  const r00 = cy * cz + sy * sx * sz
  const r01 = cz * sy * sx - cy * sz
  const r02 = cx * sy
  const r10 = cx * sz
  const r11 = cx * cz
  const r12 = -sx
  const r20 = cy * sx * sz - cz * sy
  const r21 = cy * cz * sx + sy * sz
  const r22 = cx * cy
  return [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    0, 0, 0, 1
  ]
}

function recomputeFlatNormals(
  doc: Document,
  prim: ReturnType<Document['createPrimitive']>
): void {
  const pos = prim.getAttribute('POSITION')
  if (!pos) return
  const norm = prim.getAttribute('NORMAL')
  const uv = prim.getAttribute('TEXCOORD_0')
  const idx = prim.getIndices()
  const triCount = idx ? idx.getCount() : pos.getCount()
  const buffer = pos.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer()

  const newPos = new Float32Array(triCount * 3)
  const newNorm = new Float32Array(triCount * 3)
  const newUv = uv ? new Float32Array(triCount * 2) : null

  const pa: [number, number, number] = [0, 0, 0]
  const pb: [number, number, number] = [0, 0, 0]
  const pc: [number, number, number] = [0, 0, 0]
  const ta: [number, number] = [0, 0]

  for (let i = 0; i + 2 < triCount; i += 3) {
    const i0 = idx ? idx.getScalar(i) : i
    const i1 = idx ? idx.getScalar(i + 1) : i + 1
    const i2 = idx ? idx.getScalar(i + 2) : i + 2
    pos.getElement(i0, pa)
    pos.getElement(i1, pb)
    pos.getElement(i2, pc)

    const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2]
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-8) {
      nx /= len; ny /= len; nz /= len
    } else {
      nx = 0; ny = 1; nz = 0
    }

    const triVerts = [
      [pa, i0],
      [pb, i1],
      [pc, i2]
    ] as const
    for (let k = 0; k < 3; k += 1) {
      const outV = i + k
      newPos[outV * 3] = triVerts[k][0][0]
      newPos[outV * 3 + 1] = triVerts[k][0][1]
      newPos[outV * 3 + 2] = triVerts[k][0][2]
      newNorm[outV * 3] = nx
      newNorm[outV * 3 + 1] = ny
      newNorm[outV * 3 + 2] = nz
      if (newUv && uv) {
        uv.getElement(triVerts[k][1], ta)
        newUv[outV * 2] = ta[0]
        newUv[outV * 2 + 1] = ta[1]
      }
    }
  }

  prim.setIndices(null)
  prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(newPos).setBuffer(buffer))
  prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(newNorm).setBuffer(buffer))
  if (newUv) {
    prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(newUv).setBuffer(buffer))
  }
  if (norm && norm.listParents().length === 0) norm.dispose()
}

function recomputeSmoothNormals(
  doc: Document,
  prim: ReturnType<Document['createPrimitive']>
): void {
  const pos = prim.getAttribute('POSITION')
  if (!pos) return
  const count = pos.getCount()
  const idx = prim.getIndices()
  const triCount = idx ? idx.getCount() : count
  const acc = new Float32Array(count * 3)

  const pa: [number, number, number] = [0, 0, 0]
  const pb: [number, number, number] = [0, 0, 0]
  const pc: [number, number, number] = [0, 0, 0]

  for (let i = 0; i + 2 < triCount; i += 3) {
    const i0 = idx ? idx.getScalar(i) : i
    const i1 = idx ? idx.getScalar(i + 1) : i + 1
    const i2 = idx ? idx.getScalar(i + 2) : i + 2
    pos.getElement(i0, pa)
    pos.getElement(i1, pb)
    pos.getElement(i2, pc)
    const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2]
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    acc[i0 * 3] += nx; acc[i0 * 3 + 1] += ny; acc[i0 * 3 + 2] += nz
    acc[i1 * 3] += nx; acc[i1 * 3 + 1] += ny; acc[i1 * 3 + 2] += nz
    acc[i2 * 3] += nx; acc[i2 * 3 + 1] += ny; acc[i2 * 3 + 2] += nz
  }

  for (let i = 0; i < count; i += 1) {
    const o = i * 3
    const len = Math.hypot(acc[o], acc[o + 1], acc[o + 2])
    if (len > 1e-8) {
      acc[o] /= len; acc[o + 1] /= len; acc[o + 2] /= len
    } else {
      acc[o] = 0; acc[o + 1] = 1; acc[o + 2] = 0
    }
  }

  const buffer = pos.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer()
  prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(acc).setBuffer(buffer))
}

function flipPrimitiveWinding(prim: ReturnType<Document['createPrimitive']>): void {
  const idx = prim.getIndices()
  if (idx) {
    const arr = idx.getArray()
    if (!arr) return
    const copy = arr.slice()
    for (let i = 0; i + 2 < copy.length; i += 3) {
      const tmp = copy[i + 1]
      copy[i + 1] = copy[i + 2]
      copy[i + 2] = tmp
    }
    idx.setArray(copy)
    return
  }
  const pos = prim.getAttribute('POSITION')
  if (!pos) return
  for (const attrName of prim.listSemantics()) {
    const attr = prim.getAttribute(attrName)
    if (!attr) continue
    const arr = attr.getArray()
    if (!arr) continue
    const size = attr.getElementSize()
    const copy = arr.slice()
    for (let i = 0; i + 2 < pos.getCount(); i += 3) {
      for (let c = 0; c < size; c += 1) {
        const a = (i + 1) * size + c
        const b = (i + 2) * size + c
        const tmp = copy[a]
        copy[a] = copy[b]
        copy[b] = tmp
      }
    }
    attr.setArray(copy)
  }
}

function bakeTransformsIntoMeshes(
  doc: Document,
  hiddenNames: Set<string>
): void {
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) return

  const bakedNodes: Array<{ name: string; mesh: ReturnType<Document['createMesh']> }> = []
  const collect = (node: Node, parentMat: Mat4): void => {
    const name = node.getName() || ''
    if (name && hiddenNames.has(name)) {
      return
    }
    const world = multiplyMat4(parentMat, node.getMatrix())
    const mesh = node.getMesh()
    if (mesh) {
      const det = mat4Determinant3x3(world)
      const clonedMesh = mesh.clone()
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
          const clonedPos = doc.createAccessor().setType('VEC3').setArray(arr).setBuffer(pos.getBuffer() ?? root.listBuffers()[0] ?? doc.createBuffer())
          prim.setAttribute('POSITION', clonedPos)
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
          const clonedNorm = doc.createAccessor().setType('VEC3').setArray(arr).setBuffer(norm.getBuffer() ?? root.listBuffers()[0] ?? doc.createBuffer())
          prim.setAttribute('NORMAL', clonedNorm)
        }
        if (det < -1e-6) {
          flipPrimitiveWinding(prim)
          recomputeSmoothNormals(doc, prim)
        }
      }
      bakedNodes.push({
        name: name || mesh.getName() || `Mesh_${bakedNodes.length + 1}`,
        mesh: clonedMesh
      })
    }
    for (const child of node.listChildren()) {
      collect(child, world)
    }
  }

  for (const child of scene.listChildren()) {
    collect(child, IDENTITY_MAT4)
  }

  // Replace scene children with flattened positive-scale nodes.
  for (const old of [...scene.listChildren()]) {
    scene.removeChild(old)
  }
  for (const item of bakedNodes) {
    const n = doc.createNode(item.name).setMesh(item.mesh)
    scene.addChild(n)
  }
}

function applyGlobalMatrixToDoc(doc: Document, matrix: Mat4): void {
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) return
  for (const node of scene.listChildren()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION')
      if (pos) {
        const arr = new Float32Array(pos.getCount() * 3)
        const p: [number, number, number] = [0, 0, 0]
        for (let i = 0; i < pos.getCount(); i += 1) {
          pos.getElement(i, p)
          const [wx, wy, wz] = transformPoint(matrix, p[0], p[1], p[2])
          arr[i * 3] = wx
          arr[i * 3 + 1] = wy
          arr[i * 3 + 2] = wz
        }
        pos.setArray(arr)
      }
      const norm = prim.getAttribute('NORMAL')
      if (norm) {
        const arr = new Float32Array(norm.getCount() * 3)
        const n: [number, number, number] = [0, 0, 0]
        for (let i = 0; i < norm.getCount(); i += 1) {
          norm.getElement(i, n)
          const [nx, ny, nz] = transformNormal(matrix, n[0], n[1], n[2])
          arr[i * 3] = nx
          arr[i * 3 + 1] = ny
          arr[i * 3 + 2] = nz
        }
        norm.setArray(arr)
      }
    }
  }
}

export async function applyAssetEdits(
  sourceGlb: Uint8Array,
  rawParams: Partial<AssetEditParams>
): Promise<Uint8Array> {
  const params: AssetEditParams = {
    ...DEFAULT_EDIT_PARAMS,
    ...rawParams,
    rotationDeg: {
      ...DEFAULT_EDIT_PARAMS.rotationDeg,
      ...(rawParams.rotationDeg ?? {})
    },
    hiddenNodeNames: Array.isArray(rawParams.hiddenNodeNames)
      ? rawParams.hiddenNodeNames
      : []
  }

  const io = new NodeIO()
  const doc = await io.readBinary(sourceGlb)
  const hiddenSet = new Set(params.hiddenNodeNames)

  // 1. Bake node transforms into geometry and eliminate negative scale.
  bakeTransformsIntoMeshes(doc, hiddenSet)

  // 2. Apply rotation if non-zero.
  if (
    Math.abs(params.rotationDeg.x) > 0.01 ||
    Math.abs(params.rotationDeg.y) > 0.01 ||
    Math.abs(params.rotationDeg.z) > 0.01
  ) {
    applyGlobalMatrixToDoc(
      doc,
      makeEulerMatrix(params.rotationDeg.x, params.rotationDeg.y, params.rotationDeg.z)
    )
  }

  // 3. Apply scale (targetHeightStuds takes priority over scaleMultiplier when set).
  const initialBounds = computeBounds(doc)
  const currentHeightMeters = initialBounds.max[1] - initialBounds.min[1]
  let scale = Math.max(0.01, Math.min(100, Number.isFinite(params.scaleMultiplier) ? params.scaleMultiplier : 1))
  if (params.targetHeightStuds !== null && params.targetHeightStuds > 0 && currentHeightMeters > 1e-6) {
    const targetMeters = params.targetHeightStuds * STUD_IN_METERS
    scale = (targetMeters / currentHeightMeters) * scale
  }
  if (Math.abs(scale - 1) > 0.0005) {
    applyGlobalMatrixToDoc(doc, [
      scale, 0, 0, 0,
      0, scale, 0, 0,
      0, 0, scale, 0,
      0, 0, 0, 1
    ])
  }

  // 4. Pivot / grounding adjustment.
  if (params.pivotMode === 'bottom-center' || params.pivotMode === 'center') {
    const b = computeBounds(doc)
    const tx = -((b.min[0] + b.max[0]) * 0.5)
    const tz = -((b.min[2] + b.max[2]) * 0.5)
    const ty = params.pivotMode === 'bottom-center' ? -b.min[1] : -((b.min[1] + b.max[1]) * 0.5)
    if (Math.abs(tx) > 1e-6 || Math.abs(ty) > 1e-6 || Math.abs(tz) > 1e-6) {
      applyGlobalMatrixToDoc(doc, [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        tx, ty, tz, 1
      ])
    }
  }

  // 5. Decimate geometry using meshoptimizer when requested.
  const clampedRatio = Math.max(0.05, Math.min(1, params.decimateRatio))
  if (clampedRatio < 0.995) {
    await MeshoptSimplifier.ready
    await doc.transform(
      weld(),
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: clampedRatio,
        error: clampedRatio < 0.25 ? 0.08 : 0.02
      })
    )
  }

  // 6. Shading / normals rebuild.
  if (params.shading === 'flat' || params.shading === 'smooth') {
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        if (params.shading === 'flat') {
          recomputeFlatNormals(doc, prim)
        } else {
          recomputeSmoothNormals(doc, prim)
        }
      }
    }
  } else {
    // Ensure every primitive has normals for Roblox.
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        if (!prim.getAttribute('NORMAL')) {
          recomputeSmoothNormals(doc, prim)
        }
      }
    }
  }

  // 7. PBR tuning & texture downscaling.
  const tint = parseHexColor(params.albedoTint)
  const brightness = Math.max(0.1, Math.min(3, params.brightness))
  const saturation = Math.max(0, Math.min(2.5, params.saturation))
  const roughnessScale = Math.max(0.05, Math.min(2.5, params.roughnessScale))
  const metalnessScale = Math.max(0, Math.min(2.5, params.metalnessScale))
  const adjustedTextures = new Set<unknown>()

  for (const mat of doc.getRoot().listMaterials()) {
    const baseTex = mat.getBaseColorTexture()
    if (baseTex && !adjustedTextures.has(baseTex)) {
      const img = baseTex.getImage()
      if (img && baseTex.getMimeType() === 'image/png') {
        const nextImg = adjustColorPng(img, {
          tintHex: params.albedoTint,
          brightness,
          saturation
        })
        baseTex.setImage(nextImg)
        adjustedTextures.add(baseTex)
      }
    } else if (!baseTex) {
      const bc = mat.getBaseColorFactor()
      let r = bc[0] * tint[0] * brightness
      let g = bc[1] * tint[1] * brightness
      let b = bc[2] * tint[2] * brightness
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      r = luma + (r - luma) * saturation
      g = luma + (g - luma) * saturation
      b = luma + (b - luma) * saturation
      mat.setBaseColorFactor([
        Math.max(0, Math.min(1, r)),
        Math.max(0, Math.min(1, g)),
        Math.max(0, Math.min(1, b)),
        bc[3]
      ])
    }

    mat.setRoughnessFactor(Math.max(0, Math.min(1, mat.getRoughnessFactor() * roughnessScale)))
    mat.setMetallicFactor(Math.max(0, Math.min(1, mat.getMetallicFactor() * metalnessScale)))
    if (params.doubleSided) {
      mat.setDoubleSided(true)
    }
  }

  if (params.maxTextureSize > 0) {
    for (const tex of doc.getRoot().listTextures()) {
      const img = tex.getImage()
      if (!img || tex.getMimeType() !== 'image/png') continue
      const dims = readImageDimensions(img, 'image/png')
      if (!dims) continue
      if (dims.width > params.maxTextureSize || dims.height > params.maxTextureSize) {
        tex.setImage(downscalePngIfNeeded(img, params.maxTextureSize))
      }
    }
  }

  await doc.transform(prune({ keepAttributes: true, keepSolidTextures: true }))
  return io.writeBinary(doc)
}

export function computeAutoFixEdits(
  current: AssetEditParams,
  report: RobloxValidationReport
): AssetEditParams {
  const next: AssetEditParams = {
    ...DEFAULT_EDIT_PARAMS,
    ...current,
    rotationDeg: { ...current.rotationDeg },
    hiddenNodeNames: [...current.hiddenNodeNames]
  }
  const limits = PROFILE_LIMITS[report.profile]

  // Ground cleanly & fix center.
  next.pivotMode = 'bottom-center'

  // Fix extreme dimensions outside Roblox BasePart limits.
  const maxDim = Math.max(
    report.dimensionsStuds.x,
    report.dimensionsStuds.y,
    report.dimensionsStuds.z
  )
  if (maxDim > 2048 || (maxDim > 0 && maxDim < 0.1)) {
    next.targetHeightStuds = 4
    next.scaleMultiplier = 1
  }

  // Decimate if exceeding profile limits.
  const targetTris = Math.min(limits.hardPerMeshTriangles, limits.recommendedTotalTriangles)
  if (
    report.totalTriangles > limits.hardTotalTriangles ||
    report.maxMeshTriangles > limits.hardPerMeshTriangles
  ) {
    const ratio = (targetTris * 0.85) / Math.max(1, Math.max(report.totalTriangles, report.maxMeshTriangles))
    next.decimateRatio = Math.max(0.05, Math.min(next.decimateRatio, Math.round(ratio * 100) / 100))
  } else if (report.totalTriangles > limits.recommendedTotalTriangles) {
    const ratio = (limits.recommendedTotalTriangles * 0.9) / Math.max(1, report.totalTriangles)
    next.decimateRatio = Math.max(0.15, Math.min(next.decimateRatio, Math.round(ratio * 100) / 100))
  }

  // Ensure normals exist.
  if (!report.hasNormals && next.shading === 'preserve') {
    next.shading = 'smooth'
  }

  // Downscale oversized textures.
  const hasLargeTex = report.textures.some(
    (t) => t.width > limits.maxTextureSizeWarn || t.height > limits.maxTextureSizeWarn
  )
  if (report.fileSizeBytes > ROBLOX_MAX_FILE_BYTES) {
    next.maxTextureSize = 512
  } else if (hasLargeTex && (next.maxTextureSize === 0 || next.maxTextureSize > 1024)) {
    next.maxTextureSize = 1024
  }

  return next
}
