import { NodeIO, type Document, type Node } from '@gltf-transform/core'
import type {
  AssetCheckStatus,
  AssetPartSummary,
  AssetReadinessStatus,
  AssetTextureSummary,
  AssetValidationCheck,
  RobloxAssetProfile,
  RobloxCollisionFidelity,
  RobloxValidationReport
} from '@shared/contracts'
import {
  IDENTITY_MAT4,
  METERS_TO_STUDS,
  mat4Determinant3x3,
  multiplyMat4,
  transformPoint,
  type Mat4
} from './mathBounds'
import { readImageDimensions } from './pngCodec'

export const ROBLOX_MAX_FILE_BYTES = 20 * 1024 * 1024
export const ROBLOX_MAX_PART_STUDS = 2048
export const ROBLOX_MIN_PART_STUDS = 0.05

export interface ProfileLimits {
  label: string
  hardTotalTriangles: number
  recommendedTotalTriangles: number
  hardPerMeshTriangles: number
  maxTextureSizeWarn: number
  maxTextureSizeFail: number
}

export const PROFILE_LIMITS: Record<RobloxAssetProfile, ProfileLimits> = {
  prop: {
    label: 'Prop / Environment',
    hardTotalTriangles: 20_000,
    recommendedTotalTriangles: 5_000,
    hardPerMeshTriangles: 20_000,
    maxTextureSizeWarn: 1024,
    maxTextureSizeFail: 2048
  },
  hero: {
    label: 'Hero / Multi-Part Model',
    hardTotalTriangles: 60_000,
    recommendedTotalTriangles: 20_000,
    hardPerMeshTriangles: 20_000,
    maxTextureSizeWarn: 1024,
    maxTextureSizeFail: 2048
  },
  tool: {
    label: 'Tool / Weapon',
    hardTotalTriangles: 10_000,
    recommendedTotalTriangles: 4_000,
    hardPerMeshTriangles: 10_000,
    maxTextureSizeWarn: 1024,
    maxTextureSizeFail: 2048
  },
  ugc: {
    label: 'UGC Accessory',
    hardTotalTriangles: 4_000,
    recommendedTotalTriangles: 2_500,
    hardPerMeshTriangles: 4_000,
    maxTextureSizeWarn: 1024,
    maxTextureSizeFail: 2048
  },
  avatar: {
    label: 'Rigged Avatar / Character',
    hardTotalTriangles: 10_742,
    recommendedTotalTriangles: 8_000,
    hardPerMeshTriangles: 10_742,
    maxTextureSizeWarn: 1024,
    maxTextureSizeFail: 2048
  }
}

function roundStuds(value: number): number {
  return Math.round(value * 100) / 100
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function makeCheck(
  id: string,
  label: string,
  status: AssetCheckStatus,
  actual: string,
  target: string,
  message: string,
  autoFixable: boolean
): AssetValidationCheck {
  return { id, label, status, actual, target, message, autoFixable }
}

export async function validateGlbBuffer(
  buffer: Uint8Array,
  profile: RobloxAssetProfile = 'prop'
): Promise<RobloxValidationReport> {
  const io = new NodeIO()
  const doc = await io.readBinary(buffer)
  return validateDocument(doc, buffer.byteLength, profile)
}

export function validateDocument(
  doc: Document,
  fileSizeBytes: number,
  profile: RobloxAssetProfile = 'prop'
): RobloxValidationReport {
  const limits = PROFILE_LIMITS[profile]
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  const rootNodes = scene ? scene.listChildren() : root.listNodes()

  let totalTriangles = 0
  let maxMeshTriangles = 0
  let meshCount = 0
  let vertexCount = 0
  let hasNegativeScale = false
  let nanVertices = 0
  let degenerateTris = 0
  let missingNormals = 0
  let missingUvs = 0
  let hasAnySkin = false
  let maxJointInfluences = 0
  let openEdgeCount = 0
  let nonManifoldEdgeCount = 0

  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  const parts: AssetPartSummary[] = []
  const edgeSampleLimit = 12_000
  let sampledEdges = 0

  const walk = (node: Node, parentMat: Mat4): void => {
    const world = multiplyMat4(parentMat, node.getMatrix())
    const det = mat4Determinant3x3(world)
    if (det < -1e-6) {
      hasNegativeScale = true
    }
    if (node.getSkin()) {
      hasAnySkin = true
    }

    const mesh = node.getMesh()
    if (mesh) {
      meshCount += 1
      let meshTris = 0
      let meshVerts = 0

      for (const prim of mesh.listPrimitives()) {
        const mode = prim.getMode()
        // Only triangles mode (4)
        if (mode !== 4) continue

        const pos = prim.getAttribute('POSITION')
        if (!pos) continue
        const norm = prim.getAttribute('NORMAL')
        const uv = prim.getAttribute('TEXCOORD_0')
        const joints = prim.getAttribute('JOINTS_0')
        const weights = prim.getAttribute('WEIGHTS_0')
        const indices = prim.getIndices()

        if (!norm) missingNormals += 1
        if (!uv) missingUvs += 1

        if (joints && weights) {
          const w: [number, number, number, number] = [0, 0, 0, 0]
          for (let i = 0; i < Math.min(weights.getCount(), 2000); i += 1) {
            weights.getElement(i, w)
            const active =
              (w[0] > 0.0001 ? 1 : 0) +
              (w[1] > 0.0001 ? 1 : 0) +
              (w[2] > 0.0001 ? 1 : 0) +
              (w[3] > 0.0001 ? 1 : 0)
            if (active > maxJointInfluences) maxJointInfluences = active
          }
        }

        const pCount = pos.getCount()
        meshVerts += pCount
        const tmp: [number, number, number] = [0, 0, 0]
        const worldPos = new Float32Array(pCount * 3)
        for (let i = 0; i < pCount; i += 1) {
          pos.getElement(i, tmp)
          if (!Number.isFinite(tmp[0]) || !Number.isFinite(tmp[1]) || !Number.isFinite(tmp[2])) {
            nanVertices += 1
            continue
          }
          const [wx, wy, wz] = transformPoint(world, tmp[0], tmp[1], tmp[2])
          worldPos[i * 3] = wx
          worldPos[i * 3 + 1] = wy
          worldPos[i * 3 + 2] = wz
          if (wx < minX) minX = wx
          if (wy < minY) minY = wy
          if (wz < minZ) minZ = wz
          if (wx > maxX) maxX = wx
          if (wy > maxY) maxY = wy
          if (wz > maxZ) maxZ = wz
        }

        const triIndexCount = indices ? indices.getCount() : pCount
        const primTris = Math.floor(triIndexCount / 3)
        meshTris += primTris

        const posEdgeMap = sampledEdges < edgeSampleLimit ? new Map<string, number>() : null
        const topoEdgeMap = sampledEdges < edgeSampleLimit ? new Map<string, number>() : null
        for (let t = 0; t + 2 < triIndexCount; t += 3) {
          const i0 = indices ? indices.getScalar(t) : t
          const i1 = indices ? indices.getScalar(t + 1) : t + 1
          const i2 = indices ? indices.getScalar(t + 2) : t + 2

          if (i0 === i1 || i1 === i2 || i0 === i2) {
            degenerateTris += 1
            continue
          }
          const ax = worldPos[i0 * 3], ay = worldPos[i0 * 3 + 1], az = worldPos[i0 * 3 + 2]
          const bx = worldPos[i1 * 3], by = worldPos[i1 * 3 + 1], bz = worldPos[i1 * 3 + 2]
          const cx = worldPos[i2 * 3], cy = worldPos[i2 * 3 + 1], cz = worldPos[i2 * 3 + 2]
          const ux = bx - ax, uy = by - ay, uz = bz - az
          const vx = cx - ax, vy = cy - ay, vz = cz - az
          const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
          if (area2 < 1e-10) {
            degenerateTris += 1
          }

          if (posEdgeMap && topoEdgeMap && sampledEdges < edgeSampleLimit) {
            const vkey = (idx: number): string =>
              `${Math.round(worldPos[idx * 3] * 1000)},${Math.round(worldPos[idx * 3 + 1] * 1000)},${Math.round(worldPos[idx * 3 + 2] * 1000)}`
            const k0 = vkey(i0)
            const k1 = vkey(i1)
            const k2 = vkey(i2)
            for (const [ea, eb] of [
              [k0, k1],
              [k1, k2],
              [k2, k0]
            ] as const) {
              const key = ea < eb ? `${ea}|${eb}` : `${eb}|${ea}`
              posEdgeMap.set(key, (posEdgeMap.get(key) ?? 0) + 1)
            }
            for (const [ia, ib] of [
              [i0, i1],
              [i1, i2],
              [i2, i0]
            ] as const) {
              const tKey = ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`
              topoEdgeMap.set(tKey, (topoEdgeMap.get(tKey) ?? 0) + 1)
            }
            sampledEdges += 3
          }
        }

        if (posEdgeMap) {
          for (const count of posEdgeMap.values()) {
            if (count === 1) openEdgeCount += 1
          }
        }
        if (topoEdgeMap) {
          for (const count of topoEdgeMap.values()) {
            if (count > 2) nonManifoldEdgeCount += 1
          }
        }
      }

      totalTriangles += meshTris
      vertexCount += meshVerts
      if (meshTris > maxMeshTriangles) maxMeshTriangles = meshTris

      parts.push({
        name: node.getName() || mesh.getName() || `Mesh_${meshCount}`,
        triangles: meshTris,
        vertices: meshVerts,
        exceedsLimit: meshTris > limits.hardPerMeshTriangles
      })
    }

    for (const child of node.listChildren()) {
      walk(child, world)
    }
  }

  for (const node of rootNodes) {
    walk(node, IDENTITY_MAT4)
  }

  // Texture inspection
  const texSlots = new Map<unknown, Set<string>>()
  for (const mat of root.listMaterials()) {
    const register = (tex: unknown, slot: string): void => {
      if (!tex) return
      let set = texSlots.get(tex)
      if (!set) {
        set = new Set()
        texSlots.set(tex, set)
      }
      set.add(slot)
    }
    register(mat.getBaseColorTexture(), 'ColorMap')
    register(mat.getNormalTexture(), 'NormalMap')
    register(mat.getMetallicRoughnessTexture(), 'MetallicRoughness')
    register(mat.getOcclusionTexture(), 'Occlusion')
    register(mat.getEmissiveTexture(), 'Emissive')
  }

  const textures: AssetTextureSummary[] = []
  let estimatedVramBytes = 0
  let maxTextureDim = 0
  let externalTextureCount = 0

  for (const tex of root.listTextures()) {
    const image = tex.getImage()
    const mimeType = tex.getMimeType() || 'application/octet-stream'
    const uri = tex.getURI()
    if (!image && uri) {
      externalTextureCount += 1
    }
    const bytes = image ? image.byteLength : 0
    const dims = image ? readImageDimensions(image, mimeType) : null
    const width = dims?.width ?? 0
    const height = dims?.height ?? 0
    if (width > maxTextureDim) maxTextureDim = width
    if (height > maxTextureDim) maxTextureDim = height
    if (width > 0 && height > 0) {
      // Uncompressed RGBA + ~33% mipmap overhead
      estimatedVramBytes += Math.round(width * height * 4 * 1.33)
    }
    textures.push({
      name: tex.getName() || uri || `Texture_${textures.length + 1}`,
      mimeType,
      width,
      height,
      bytes,
      slots: [...(texSlots.get(tex) ?? [])]
    })
  }

  const hasBounds = Number.isFinite(minX)
  const sizeX = hasBounds ? roundStuds((maxX - minX) * METERS_TO_STUDS) : 0
  const sizeY = hasBounds ? roundStuds((maxY - minY) * METERS_TO_STUDS) : 0
  const sizeZ = hasBounds ? roundStuds((maxZ - minZ) * METERS_TO_STUDS) : 0
  const minYStuds = hasBounds ? roundStuds(minY * METERS_TO_STUDS) : 0
  const centerXStuds = hasBounds ? ((minX + maxX) * 0.5) * METERS_TO_STUDS : 0
  const centerZStuds = hasBounds ? ((minZ + maxZ) * 0.5) * METERS_TO_STUDS : 0
  const maxDim = Math.max(sizeX, sizeY, sizeZ)
  const minDim = Math.min(sizeX, sizeY, sizeZ)

  const checks: AssetValidationCheck[] = []

  // 1. Mesh presence & per-part triangle cap
  if (meshCount === 0 || totalTriangles === 0) {
    checks.push(
      makeCheck(
        'geometry-present',
        'Mesh geometry',
        'fail',
        '0 triangles',
        '≥ 1 triangle',
        'No triangle geometry was found in this asset.',
        false
      )
    )
  } else {
    const triStatus: AssetCheckStatus =
      maxMeshTriangles > limits.hardPerMeshTriangles || totalTriangles > limits.hardTotalTriangles
        ? 'fail'
        : totalTriangles > limits.recommendedTotalTriangles
          ? 'warn'
          : 'pass'
    checks.push(
      makeCheck(
        'triangles',
        'Triangle budget',
        triStatus,
        `${totalTriangles.toLocaleString()} total / ${maxMeshTriangles.toLocaleString()} max part`,
        `≤ ${limits.recommendedTotalTriangles.toLocaleString()} rec · ${limits.hardTotalTriangles.toLocaleString()} max`,
        triStatus === 'fail'
          ? `Exceeds Roblox ${limits.label} limit (${limits.hardPerMeshTriangles.toLocaleString()} tris/MeshPart). Decimate or split parts.`
          : triStatus === 'warn'
            ? `Passes hard cap but exceeds mobile target (${limits.recommendedTotalTriangles.toLocaleString()} tris). Consider decimating.`
            : `Clean polygon budget for ${limits.label}.`,
        triStatus !== 'pass'
      )
    )
  }

  // 2. File size (20 MB Open Cloud / 3D Importer cap)
  const sizeStatus: AssetCheckStatus =
    fileSizeBytes > ROBLOX_MAX_FILE_BYTES
      ? 'fail'
      : fileSizeBytes > 10 * 1024 * 1024
        ? 'warn'
        : 'pass'
  checks.push(
    makeCheck(
      'file-size',
      'File size',
      sizeStatus,
      formatBytes(fileSizeBytes),
      '≤ 20.00 MB',
      sizeStatus === 'fail'
        ? 'Exceeds Roblox 20 MB upload limit. Reduce texture resolution or decimate geometry.'
        : sizeStatus === 'warn'
          ? 'Large asset file may slow Studio imports and Git commits.'
          : 'Within Roblox upload limit.',
      sizeStatus !== 'pass'
    )
  )

  // 3. Stud dimensions
  const dimStatus: AssetCheckStatus = !hasBounds
    ? 'fail'
    : maxDim > ROBLOX_MAX_PART_STUDS || maxDim < ROBLOX_MIN_PART_STUDS
      ? 'fail'
      : minDim < 0.05 || maxDim > 512
        ? 'warn'
        : 'pass'
  checks.push(
    makeCheck(
      'dimensions',
      'Dimensions (Studs)',
      dimStatus,
      `${sizeX} × ${sizeY} × ${sizeZ} studs`,
      '0.05 – 2,048 studs',
      dimStatus === 'fail'
        ? 'Asset scale is outside Roblox BasePart bounds. Apply scale adjustment.'
        : dimStatus === 'warn'
          ? 'Very thin axis or oversized prop; verify scale against R15 dummy.'
          : 'Proportioned cleanly for Roblox studs.',
      dimStatus !== 'pass'
    )
  )

  // 4. Pivot & grounding
  const centeredOk = Math.abs(centerXStuds) <= Math.max(0.5, maxDim * 0.25) &&
    Math.abs(centerZStuds) <= Math.max(0.5, maxDim * 0.25)
  const groundOk = Math.abs(minYStuds) <= 0.08
  const pivotStatus: AssetCheckStatus = groundOk && centeredOk ? 'pass' : 'warn'
  checks.push(
    makeCheck(
      'pivot',
      'Pivot & grounding',
      pivotStatus,
      `minY ${minYStuds} studs`,
      'minY ≈ 0, X/Z centered',
      pivotStatus === 'pass'
        ? 'Bottom sits cleanly on the ground plane and X/Z are centered.'
        : 'Model origin is offset from ground or center. Switch pivot to Bottom-Center to fix.',
      pivotStatus !== 'pass'
    )
  )

  // 5. Negative scale
  checks.push(
    makeCheck(
      'negative-scale',
      'Transform scale',
      hasNegativeScale ? 'fail' : 'pass',
      hasNegativeScale ? 'Negative determinant' : 'Positive scale',
      'Positive scale only',
      hasNegativeScale
        ? 'Negative scale mirrors normals inside Roblox Studio. Auto-Fix bakes transforms and flips winding.'
        : 'All node transforms have positive determinant.',
      hasNegativeScale
    )
  )

  // 6. Normals & vertex integrity
  const integrityStatus: AssetCheckStatus =
    nanVertices > 0
      ? 'fail'
      : missingNormals > 0 || degenerateTris > Math.max(5, totalTriangles * 0.02)
        ? 'warn'
        : 'pass'
  checks.push(
    makeCheck(
      'integrity',
      'Geometry integrity',
      integrityStatus,
      `${nanVertices} NaN · ${degenerateTris} degen · ${missingNormals} no-normal`,
      '0 NaN, normals present',
      integrityStatus === 'fail'
        ? 'Corrupted NaN/Inf vertices detected.'
        : integrityStatus === 'warn'
          ? 'Missing normals or degenerate triangles found; Smooth/Flat shading rebuilds normals.'
          : 'All vertices and normals look clean.',
      missingNormals > 0 && nanVertices === 0
    )
  )

  // 7. Watertightness (strict for UGC)
  if (profile === 'ugc') {
    const wtStatus: AssetCheckStatus =
      openEdgeCount > 0 || nonManifoldEdgeCount > 0 ? 'warn' : 'pass'
    checks.push(
      makeCheck(
        'watertight',
        'Watertightness (UGC)',
        wtStatus,
        `${openEdgeCount} open · ${nonManifoldEdgeCount} non-manifold`,
        '0 open / non-manifold',
        wtStatus === 'pass'
          ? 'Sampled mesh edges appear closed and manifold.'
          : 'UGC accessories must be watertight with no exposed holes.',
        false
      )
    )
  } else if (nonManifoldEdgeCount > 20) {
    checks.push(
      makeCheck(
        'manifold',
        'Manifold edges',
        'warn',
        `${nonManifoldEdgeCount} non-manifold edges`,
        'Minimal non-manifold',
        'Detected shared edges across more than 2 triangles (may affect lighting/collision).',
        false
      )
    )
  }

  // 8. UV coordinates
  checks.push(
    makeCheck(
      'uvs',
      'UV coordinates',
      missingUvs > 0 ? 'warn' : 'pass',
      missingUvs > 0 ? `${missingUvs} prim(s) missing TEXCOORD_0` : 'All primitives mapped',
      'TEXCOORD_0 present',
      missingUvs > 0
        ? 'Missing UVs prevent SurfaceAppearance PBR textures from mapping correctly.'
        : 'UV channel TEXCOORD_0 is present across all primitives.',
      false
    )
  )

  // 9. PBR Textures
  const texStatus: AssetCheckStatus =
    externalTextureCount > 0 || maxTextureDim > limits.maxTextureSizeFail
      ? 'warn'
      : maxTextureDim > limits.maxTextureSizeWarn
        ? 'warn'
        : 'pass'
  checks.push(
    makeCheck(
      'textures',
      'Textures & PBR',
      texStatus,
      textures.length === 0
        ? 'No embedded textures'
        : `${textures.length} tex · max ${maxTextureDim || '?'}px · ${formatBytes(estimatedVramBytes)} VRAM`,
      `Embedded, ≤ ${limits.maxTextureSizeWarn}px rec`,
      externalTextureCount > 0
        ? `${externalTextureCount} external texture URI(s) are not embedded inside GLB.`
        : maxTextureDim > limits.maxTextureSizeWarn
          ? `Texture exceeds recommended ${limits.maxTextureSizeWarn}px mobile budget. Downscale in Adjust tab.`
          : 'Textures are embedded and sized cleanly for Roblox SurfaceAppearance.',
      maxTextureDim > limits.maxTextureSizeWarn && externalTextureCount === 0
    )
  )

  // 10. Avatar rigging hints
  if (profile === 'avatar') {
    const rigStatus: AssetCheckStatus =
      !hasAnySkin || maxJointInfluences > 4 ? 'warn' : 'pass'
    checks.push(
      makeCheck(
        'rigging',
        'Avatar skinning',
        rigStatus,
        hasAnySkin ? `Skinned (max ${maxJointInfluences} joints/vert)` : 'No skeleton',
        'Skinned, ≤ 4 joints/vert',
        !hasAnySkin
          ? 'Avatar profile expects a rigged skeleton (export FBX from DCC if animating).'
          : maxJointInfluences > 4
            ? 'Exceeds 4 joint influences per vertex limit.'
            : 'Skinning data stays within Roblox limits.',
        false
      )
    )
  }

  // Score calculation
  let score = 100
  let hasFail = false
  let hasWarn = false
  let canAutoFix = false
  for (const check of checks) {
    if (check.status === 'fail') {
      hasFail = true
      score -= 30
    } else if (check.status === 'warn') {
      hasWarn = true
      score -= 10
    }
    if (check.autoFixable && check.status !== 'pass') {
      canAutoFix = true
    }
  }
  score = Math.max(0, Math.min(100, score))

  const status: AssetReadinessStatus = hasFail ? 'blocked' : hasWarn ? 'warning' : 'ready'

  // Recommend CollisionFidelity heuristic
  let recommendedCollision: RobloxCollisionFidelity = 'Box'
  if (profile === 'ugc') {
    recommendedCollision = 'Box'
  } else if (meshCount > 2 || (openEdgeCount > 40 && maxMeshTriangles > 400)) {
    recommendedCollision = 'Default'
  } else if (totalTriangles > 1200) {
    recommendedCollision = 'Hull'
  } else if (sizeX > 0 && sizeY > 0 && sizeZ > 0) {
    const aspect = Math.max(sizeX, sizeY, sizeZ) / Math.max(0.01, Math.min(sizeX, sizeY, sizeZ))
    recommendedCollision = aspect > 3 ? 'Hull' : 'Box'
  }

  return {
    profile,
    status,
    score,
    totalTriangles,
    maxMeshTriangles,
    meshCount,
    vertexCount,
    fileSizeBytes,
    estimatedVramBytes,
    dimensionsStuds: { x: sizeX, y: sizeY, z: sizeZ },
    minYStuds,
    hasNegativeScale,
    hasUvs: missingUvs === 0 && meshCount > 0,
    hasNormals: missingNormals === 0 && meshCount > 0,
    recommendedCollision,
    canAutoFix,
    parts,
    textures,
    checks
  }
}
