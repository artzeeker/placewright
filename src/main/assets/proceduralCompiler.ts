import { Document, NodeIO } from '@gltf-transform/core'
import type { ProceduralParamDef, ProceduralParamValues } from '@shared/contracts'
import { STUD_IN_METERS } from './mathBounds'
import { parseHexColor } from './pngCodec'
import {
  runProceduralSandbox,
  type RecordedGeomOp,
  type SandboxExecutionResult
} from './proceduralSandbox'
import {
  generateProceduralTextureSet,
  type ProceduralTextureKind
} from './proceduralTextures'

export const MAX_COMPILED_TRIANGLES = 180_000

interface RawMesh {
  positions: number[]
  normals: number[]
  uvs: number[]
  indices: number[]
}

export interface CompileProceduralResult {
  glb: Uint8Array
  paramsSchema: ProceduralParamDef[]
  triangleCount: number
  partCount: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function num(v: unknown, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}

function hash3(x: number, y: number, z: number, seed: number): number {
  let n =
    Math.imul(Math.floor(x * 131), 374761393) +
    Math.imul(Math.floor(y * 131), 668265263) +
    Math.imul(Math.floor(z * 131), 2147483647) +
    Math.imul(seed, 1442695041)
  n = (n ^ (n >>> 13)) >>> 0
  n = Math.imul(n, 1274126177) >>> 0
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295
}

function smoothNoise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
  const fx = x - xi, fy = y - yi, fz = z - zi
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const uz = fz * fz * (3 - 2 * fz)
  const s = (dx: number, dy: number, dz: number): number =>
    hash3((xi + dx) / 131, (yi + dy) / 131, (zi + dz) / 131, seed)
  const c000 = s(0, 0, 0), c100 = s(1, 0, 0), c010 = s(0, 1, 0), c110 = s(1, 1, 0)
  const c001 = s(0, 0, 1), c101 = s(1, 0, 1), c011 = s(0, 1, 1), c111 = s(1, 1, 1)
  const x00 = c000 + (c100 - c000) * ux
  const x10 = c010 + (c110 - c010) * ux
  const x01 = c001 + (c101 - c001) * ux
  const x11 = c011 + (c111 - c011) * ux
  const y0 = x00 + (x10 - x00) * uy
  const y1 = x01 + (x11 - x01) * uy
  return (y0 + (y1 - y0) * uz) * 2 - 1
}

function cloneMesh(m: RawMesh): RawMesh {
  return {
    positions: [...m.positions],
    normals: [...m.normals],
    uvs: [...m.uvs],
    indices: [...m.indices]
  }
}

function recomputeNormals(m: RawMesh): void {
  const vCount = m.positions.length / 3
  const normals = new Array<number>(vCount * 3).fill(0)
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const a = m.indices[i], b = m.indices[i + 1], c = m.indices[i + 2]
    const ax = m.positions[a * 3], ay = m.positions[a * 3 + 1], az = m.positions[a * 3 + 2]
    const bx = m.positions[b * 3], by = m.positions[b * 3 + 1], bz = m.positions[b * 3 + 2]
    const cx = m.positions[c * 3], cy = m.positions[c * 3 + 1], cz = m.positions[c * 3 + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    normals[a * 3] += nx; normals[a * 3 + 1] += ny; normals[a * 3 + 2] += nz
    normals[b * 3] += nx; normals[b * 3 + 1] += ny; normals[b * 3 + 2] += nz
    normals[c * 3] += nx; normals[c * 3 + 1] += ny; normals[c * 3 + 2] += nz
  }
  for (let i = 0; i < vCount; i += 1) {
    const o = i * 3
    const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
    if (len > 1e-8) {
      normals[o] /= len; normals[o + 1] /= len; normals[o + 2] /= len
    } else {
      normals[o] = 0; normals[o + 1] = 1; normals[o + 2] = 0
    }
  }
  m.normals = normals
}

export function computeSignedVolume(m: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number {
  const vCount = Math.floor(m.positions.length / 3)
  if (vCount === 0) return 0
  let cx = 0, cy = 0, cz = 0
  for (let i = 0; i < vCount; i += 1) {
    cx += m.positions[i * 3]
    cy += m.positions[i * 3 + 1]
    cz += m.positions[i * 3 + 2]
  }
  cx /= vCount; cy /= vCount; cz /= vCount

  let vol6 = 0
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const a = m.indices[i] * 3
    const b = m.indices[i + 1] * 3
    const c = m.indices[i + 2] * 3
    const ax = m.positions[a] - cx, ay = m.positions[a + 1] - cy, az = m.positions[a + 2] - cz
    const bx = m.positions[b] - cx, by = m.positions[b + 1] - cy, bz = m.positions[b + 2] - cz
    const dx = m.positions[c] - cx, dy = m.positions[c + 1] - cy, dz = m.positions[c + 2] - cz
    const crossX = by * dz - bz * dy
    const crossY = bz * dx - bx * dz
    const crossZ = bx * dy - by * dx
    vol6 += ax * crossX + ay * crossY + az * crossZ
  }
  return vol6 / 6
}

export function flipMeshWinding(m: RawMesh): void {
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const tmp = m.indices[i + 1]
    m.indices[i + 1] = m.indices[i + 2]
    m.indices[i + 2] = tmp
  }
  recomputeNormals(m)
}

function ensureOutwardWinding(m: RawMesh, mode: 'closed' | 'radial' = 'closed'): void {
  if (m.indices.length < 3 || m.positions.length < 9) return
  if (mode === 'closed') {
    if (computeSignedVolume(m) < -1e-7) {
      flipMeshWinding(m)
    }
    return
  }
  const vCount = Math.floor(m.positions.length / 3)
  let cx = 0, cy = 0, cz = 0
  for (let i = 0; i < vCount; i += 1) {
    cx += m.positions[i * 3]
    cy += m.positions[i * 3 + 1]
    cz += m.positions[i * 3 + 2]
  }
  cx /= vCount; cy /= vCount; cz /= vCount
  let radialSum = 0
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const a = m.indices[i] * 3
    const b = m.indices[i + 1] * 3
    const c = m.indices[i + 2] * 3
    const ax = m.positions[a], ay = m.positions[a + 1], az = m.positions[a + 2]
    const bx = m.positions[b], by = m.positions[b + 1], bz = m.positions[b + 2]
    const dx = m.positions[c], dy = m.positions[c + 1], dz = m.positions[c + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = dx - ax, vy = dy - ay, vz = dz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const mx = (ax + bx + dx) / 3 - cx
    const my = (ay + by + dy) / 3 - cy
    const mz = (az + bz + dz) / 3 - cz
    radialSum += nx * mx + ny * my + nz * mz
  }
  if (radialSum < -1e-7) {
    flipMeshWinding(m)
  }
}

function mergeMeshes(list: RawMesh[]): RawMesh {
  const out: RawMesh = { positions: [], normals: [], uvs: [], indices: [] }
  let offset = 0
  for (const m of list) {
    out.positions.push(...m.positions)
    out.normals.push(...m.normals)
    out.uvs.push(...m.uvs)
    for (const idx of m.indices) {
      out.indices.push(idx + offset)
    }
    offset += m.positions.length / 3
  }
  return out
}

function applyTransformToMesh(
  m: RawMesh,
  t: {
    pos?: [number, number, number]
    rot?: [number, number, number]
    scale?: [number, number, number] | number
  }
): RawMesh {
  const out = cloneMesh(m)
  const px = t.pos?.[0] ?? 0
  const py = t.pos?.[1] ?? 0
  const pz = t.pos?.[2] ?? 0
  const rx = degToRad(t.rot?.[0] ?? 0)
  const ry = degToRad(t.rot?.[1] ?? 0)
  const rz = degToRad(t.rot?.[2] ?? 0)
  const sx = typeof t.scale === 'number' ? t.scale : (t.scale?.[0] ?? 1)
  const sy = typeof t.scale === 'number' ? t.scale : (t.scale?.[1] ?? 1)
  const sz = typeof t.scale === 'number' ? t.scale : (t.scale?.[2] ?? 1)

  const cx = Math.cos(rx), sxr = Math.sin(rx)
  const cy = Math.cos(ry), syr = Math.sin(ry)
  const cz = Math.cos(rz), szr = Math.sin(rz)

  const r00 = cy * cz + syr * sxr * szr
  const r01 = cz * syr * sxr - cy * szr
  const r02 = cx * syr
  const r10 = cx * szr
  const r11 = cx * cz
  const r12 = -sxr
  const r20 = cy * sxr * szr - cz * syr
  const r21 = cy * cz * sxr + syr * szr
  const r22 = cx * cy

  const vCount = out.positions.length / 3
  for (let i = 0; i < vCount; i += 1) {
    const o = i * 3
    const x = out.positions[o] * sx
    const y = out.positions[o + 1] * sy
    const z = out.positions[o + 2] * sz
    out.positions[o] = r00 * x + r01 * y + r02 * z + px
    out.positions[o + 1] = r10 * x + r11 * y + r12 * z + py
    out.positions[o + 2] = r20 * x + r21 * y + r22 * z + pz

    const nx = out.normals[o] / (Math.abs(sx) > 1e-6 ? sx : 1)
    const ny = out.normals[o + 1] / (Math.abs(sy) > 1e-6 ? sy : 1)
    const nz = out.normals[o + 2] / (Math.abs(sz) > 1e-6 ? sz : 1)
    const tx = r00 * nx + r01 * ny + r02 * nz
    const ty = r10 * nx + r11 * ny + r12 * nz
    const tz = r20 * nx + r21 * ny + r22 * nz
    const len = Math.hypot(tx, ty, tz) || 1
    out.normals[o] = tx / len
    out.normals[o + 1] = ty / len
    out.normals[o + 2] = tz / len
  }

  if (sx * sy * sz < 0) {
    for (let i = 0; i + 2 < out.indices.length; i += 3) {
      const tmp = out.indices[i + 1]
      out.indices[i + 1] = out.indices[i + 2]
      out.indices[i + 2] = tmp
    }
    recomputeNormals(out)
  }

  return out
}

function buildBox(w: number, h: number, d: number): RawMesh {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const faces: Array<{
    n: [number, number, number]
    verts: Array<[number, number, number, number, number]>
  }> = [
    // +Z
    { n: [0, 0, 1], verts: [[-hw, -hh, hd, 0, 1], [hw, -hh, hd, 1, 1], [hw, hh, hd, 1, 0], [-hw, hh, hd, 0, 0]] },
    // -Z
    { n: [0, 0, -1], verts: [[hw, -hh, -hd, 0, 1], [-hw, -hh, -hd, 1, 1], [-hw, hh, -hd, 1, 0], [hw, hh, -hd, 0, 0]] },
    // +X
    { n: [1, 0, 0], verts: [[hw, -hh, hd, 0, 1], [hw, -hh, -hd, 1, 1], [hw, hh, -hd, 1, 0], [hw, hh, hd, 0, 0]] },
    // -X
    { n: [-1, 0, 0], verts: [[-hw, -hh, -hd, 0, 1], [-hw, -hh, hd, 1, 1], [-hw, hh, hd, 1, 0], [-hw, hh, -hd, 0, 0]] },
    // +Y
    { n: [0, 1, 0], verts: [[-hw, hh, hd, 0, 1], [hw, hh, hd, 1, 1], [hw, hh, -hd, 1, 0], [-hw, hh, -hd, 0, 0]] },
    // -Y
    { n: [0, -1, 0], verts: [[-hw, -hh, -hd, 0, 1], [hw, -hh, -hd, 1, 1], [hw, -hh, hd, 1, 0], [-hw, -hh, hd, 0, 0]] }
  ]

  let base = 0
  for (const face of faces) {
    for (const [x, y, z, u, v] of face.verts) {
      positions.push(x, y, z)
      normals.push(face.n[0], face.n[1], face.n[2])
      uvs.push(u, v)
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    base += 4
  }

  return { positions, normals, uvs, indices }
}

function buildRoundedBox(w: number, h: number, d: number, radius: number, segs: number): RawMesh {
  const r = Math.min(radius, Math.min(w, h, d) * 0.45)
  const s = clamp(Math.round(segs), 1, 4)
  if (r <= 0.001) return buildBox(w, h, d)

  // Build subdivided sphere projected onto rounded-box signed distance surface.
  const uSegs = s * 6 + 6
  const vSegs = s * 4 + 4
  const hw = w * 0.5 - r
  const hh = h * 0.5 - r
  const hd = d * 0.5 - r
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const rings: Array<Array<[number, number, number]>> = []
  for (let iy = 0; iy <= vSegs; iy += 1) {
    const v = iy / vSegs
    const phi = v * Math.PI
    const ny = Math.cos(phi)
    const sinPhi = Math.sin(phi)
    const row: Array<[number, number, number]> = []
    for (let ix = 0; ix <= uSegs; ix += 1) {
      const u = ix / uSegs
      const theta = u * Math.PI * 2
      const nx = Math.cos(theta) * sinPhi
      const nz = Math.sin(theta) * sinPhi
      const sx = nx >= 0 ? 1 : -1
      const sy = ny >= 0 ? 1 : -1
      const sz = nz >= 0 ? 1 : -1
      const cx = sx * hw
      const cy = sy * hh
      const cz = sz * hd
      const x = cx + nx * r
      const y = cy + ny * r
      const z = cz + nz * r
      positions.push(x, y, z)
      normals.push(nx, ny, nz)
      uvs.push(u, v)
      row.push([x, y, z])
    }
    rings.push(row)
  }

  const stride = uSegs + 1
  for (let iy = 0; iy < vSegs; iy += 1) {
    for (let ix = 0; ix < uSegs; ix += 1) {
      const a = iy * stride + ix
      const b = a + 1
      const c = a + stride
      const dIdx = c + 1
      if (iy > 0) indices.push(a, b, c)
      if (iy < vSegs - 1) indices.push(b, dIdx, c)
    }
  }
  const mesh = { positions, normals, uvs, indices }
  recomputeNormals(mesh)
  ensureOutwardWinding(mesh, 'closed')
  return mesh
}

function buildCylinder(rTop: number, rBot: number, h: number, segs: number): RawMesh {
  const s = clamp(Math.round(segs), 3, 64)
  const hh = h * 0.5
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const slope = (rBot - rTop) / Math.max(0.0001, h)

  for (let i = 0; i <= s; i += 1) {
    const u = i / s
    const theta = u * Math.PI * 2
    const ct = Math.cos(theta)
    const st = Math.sin(theta)
    const nLen = Math.hypot(ct, slope, st) || 1
    const nx = ct / nLen, ny = slope / nLen, nz = st / nLen

    // Bottom ring
    positions.push(ct * rBot, -hh, st * rBot)
    normals.push(nx, ny, nz)
    uvs.push(u, 1)

    // Top ring
    positions.push(ct * rTop, hh, st * rTop)
    normals.push(nx, ny, nz)
    uvs.push(u, 0)
  }

  for (let i = 0; i < s; i += 1) {
    const b0 = i * 2
    const t0 = b0 + 1
    const b1 = b0 + 2
    const t1 = b0 + 3
    if (rTop <= 0.0001 && rBot <= 0.0001) {
      continue
    } else if (rTop <= 0.0001) {
      indices.push(b0, t0, b1)
    } else if (rBot <= 0.0001) {
      indices.push(b0, t0, t1)
    } else {
      indices.push(b0, t0, b1, b1, t0, t1)
    }
  }

  // Bottom cap
  if (rBot > 0.0001) {
    const center = positions.length / 3
    positions.push(0, -hh, 0)
    normals.push(0, -1, 0)
    uvs.push(0.5, 0.5)
    for (let i = 0; i <= s; i += 1) {
      const theta = (i / s) * Math.PI * 2
      const ct = Math.cos(theta), st = Math.sin(theta)
      positions.push(ct * rBot, -hh, st * rBot)
      normals.push(0, -1, 0)
      uvs.push(0.5 + ct * 0.5, 0.5 + st * 0.5)
    }
    for (let i = 0; i < s; i += 1) {
      indices.push(center, center + 1 + i, center + 2 + i)
    }
  }

  // Top cap
  if (rTop > 0.0001) {
    const center = positions.length / 3
    positions.push(0, hh, 0)
    normals.push(0, 1, 0)
    uvs.push(0.5, 0.5)
    for (let i = 0; i <= s; i += 1) {
      const theta = (i / s) * Math.PI * 2
      const ct = Math.cos(theta), st = Math.sin(theta)
      positions.push(ct * rTop, hh, st * rTop)
      normals.push(0, 1, 0)
      uvs.push(0.5 + ct * 0.5, 0.5 + st * 0.5)
    }
    for (let i = 0; i < s; i += 1) {
      indices.push(center, center + 2 + i, center + 1 + i)
    }
  }

  return { positions, normals, uvs, indices }
}

function buildSphere(r: number, wSegs: number, hSegs: number): RawMesh {
  const ws = clamp(Math.round(wSegs), 6, 48)
  const hs = clamp(Math.round(hSegs), 4, 32)
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let iy = 0; iy <= hs; iy += 1) {
    const v = iy / hs
    const phi = v * Math.PI
    const ny = Math.cos(phi)
    const sinPhi = Math.sin(phi)
    for (let ix = 0; ix <= ws; ix += 1) {
      const u = ix / ws
      const theta = u * Math.PI * 2
      const nx = Math.cos(theta) * sinPhi
      const nz = Math.sin(theta) * sinPhi
      positions.push(nx * r, ny * r, nz * r)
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
      if (iy > 0) indices.push(a, b, c)
      if (iy < hs - 1) indices.push(b, d, c)
    }
  }

  return { positions, normals, uvs, indices }
}

function buildCapsule(r: number, len: number, segs: number): RawMesh {
  const s = clamp(Math.round(segs), 6, 36)
  const halfLen = Math.max(0.01, len * 0.5)
  const pts: Array<[number, number]> = []
  const capSteps = Math.max(3, Math.round(s / 3))
  for (let i = 0; i <= capSteps; i += 1) {
    const a = -Math.PI * 0.5 + (i / capSteps) * Math.PI * 0.5
    pts.push([Math.cos(a) * r, -halfLen + Math.sin(a) * r])
  }
  for (let i = 0; i <= capSteps; i += 1) {
    const a = (i / capSteps) * Math.PI * 0.5
    pts.push([Math.cos(a) * r, halfLen + Math.sin(a) * r])
  }
  return buildLathe(pts, s)
}

function buildTorus(majorR: number, tubeR: number, radialSegs: number, tubularSegs: number): RawMesh {
  const rs = clamp(Math.round(radialSegs), 6, 36)
  const ts = clamp(Math.round(tubularSegs), 8, 64)
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let j = 0; j <= rs; j += 1) {
    const v = (j / rs) * Math.PI * 2
    const cv = Math.cos(v), sv = Math.sin(v)
    for (let i = 0; i <= ts; i += 1) {
      const u = (i / ts) * Math.PI * 2
      const cu = Math.cos(u), su = Math.sin(u)
      const x = (majorR + tubeR * cv) * cu
      const y = tubeR * sv
      const z = (majorR + tubeR * cv) * su
      positions.push(x, y, z)
      normals.push(cv * cu, sv, cv * su)
      uvs.push(i / ts, j / rs)
    }
  }

  const stride = ts + 1
  for (let j = 0; j < rs; j += 1) {
    for (let i = 0; i < ts; i += 1) {
      const a = j * stride + i
      const b = a + stride
      const c = b + 1
      const d = a + 1
      indices.push(a, b, d, b, c, d)
    }
  }

  return { positions, normals, uvs, indices }
}

function buildWedge(w: number, h: number, d: number): RawMesh {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const addTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number]
  ): void => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    const base = positions.length / 3
    for (const [x, y, z] of [a, b, c]) {
      positions.push(x, y, z)
      normals.push(nx, ny, nz)
      uvs.push((x + hw) / Math.max(0.01, w), (y + hh) / Math.max(0.01, h))
    }
    indices.push(base, base + 1, base + 2)
  }

  const blf: [number, number, number] = [-hw, -hh, hd]
  const brf: [number, number, number] = [hw, -hh, hd]
  const blb: [number, number, number] = [-hw, -hh, -hd]
  const brb: [number, number, number] = [hw, -hh, -hd]
  const tlb: [number, number, number] = [-hw, hh, -hd]
  const trb: [number, number, number] = [hw, hh, -hd]

  // Bottom
  addTri(blb, brb, brf); addTri(blb, brf, blf)
  // Back
  addTri(brb, blb, tlb); addTri(brb, tlb, trb)
  // Slope
  addTri(blf, brf, trb); addTri(blf, trb, tlb)
  // Left
  addTri(blb, blf, tlb)
  // Right
  addTri(brf, brb, trb)

  return { positions, normals, uvs, indices }
}

function buildLathe(pointsRaw: unknown, segs: number): RawMesh {
  const s = clamp(Math.round(segs), 4, 64)
  const rawArr = Array.isArray(pointsRaw) ? pointsRaw : []
  const pts: Array<[number, number]> = []
  for (const item of rawArr) {
    if (Array.isArray(item) && item.length >= 2) {
      pts.push([Math.max(0, num(item[0], 0.5)), num(item[1], 0)])
    }
  }
  if (pts.length < 2) {
    return buildCylinder(0.5, 0.5, 1, s)
  }
  if (pts[pts.length - 1][1] < pts[0][1]) {
    pts.reverse()
  }

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let i = 0; i <= s; i += 1) {
    const u = i / s
    const theta = u * Math.PI * 2
    const ct = Math.cos(theta), st = Math.sin(theta)
    for (let j = 0; j < pts.length; j += 1) {
      const [r, y] = pts[j]
      positions.push(ct * r, y, st * r)
      normals.push(ct, 0, st)
      uvs.push(u, j / (pts.length - 1))
    }
  }

  const rowLen = pts.length
  for (let i = 0; i < s; i += 1) {
    for (let j = 0; j + 1 < rowLen; j += 1) {
      const r0 = pts[j][0]
      const r1 = pts[j + 1][0]
      if (r0 <= 0.0001 && r1 <= 0.0001) continue
      const a = i * rowLen + j
      const b = a + 1
      const c = (i + 1) * rowLen + j
      const d = c + 1
      if (r0 <= 0.0001) {
        indices.push(c, b, d)
      } else if (r1 <= 0.0001) {
        indices.push(a, b, c)
      } else {
        indices.push(a, b, c, c, b, d)
      }
    }
  }

  const mesh = { positions, normals, uvs, indices }
  recomputeNormals(mesh)
  const isClosed = pts[0][0] <= 0.001 && pts[pts.length - 1][0] <= 0.001
  ensureOutwardWinding(mesh, isClosed ? 'closed' : 'radial')
  return mesh
}

function buildExtrude(pointsRaw: unknown, opts: Record<string, unknown>): RawMesh {
  const rawArr = Array.isArray(pointsRaw) ? pointsRaw : []
  const pts: Array<[number, number]> = []
  for (const item of rawArr) {
    if (Array.isArray(item) && item.length >= 2) {
      pts.push([num(item[0], 0), num(item[1], 0)])
    }
  }
  if (pts.length < 3) {
    return buildBox(1, 1, num(opts.depth, 0.4))
  }

  // Ensure CCW winding in XY.
  let area = 0
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    area += x1 * y2 - x2 * y1
  }
  if (area < 0) pts.reverse()

  const depth = Math.max(0.01, num(opts.depth, 0.4))
  const hz = depth * 0.5
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of pts) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const spanX = Math.max(0.01, maxX - minX)
  const spanY = Math.max(0.01, maxY - minY)

  // Simple centroid fan triangulation (works reliably for convex & star-shaped Roblox props).
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length
  const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length

  // Front cap (+Z)
  const fCenter = positions.length / 3
  positions.push(cx, cy, hz); normals.push(0, 0, 1); uvs.push((cx - minX) / spanX, 1 - (cy - minY) / spanY)
  for (const [x, y] of pts) {
    positions.push(x, y, hz); normals.push(0, 0, 1); uvs.push((x - minX) / spanX, 1 - (y - minY) / spanY)
  }
  for (let i = 0; i < pts.length; i += 1) {
    const a = fCenter + 1 + i
    const b = fCenter + 1 + ((i + 1) % pts.length)
    indices.push(fCenter, a, b)
  }

  // Back cap (-Z)
  const bCenter = positions.length / 3
  positions.push(cx, cy, -hz); normals.push(0, 0, -1); uvs.push((cx - minX) / spanX, 1 - (cy - minY) / spanY)
  for (const [x, y] of pts) {
    positions.push(x, y, -hz); normals.push(0, 0, -1); uvs.push((x - minX) / spanX, 1 - (cy - minY) / spanY)
  }
  for (let i = 0; i < pts.length; i += 1) {
    const a = bCenter + 1 + i
    const b = bCenter + 1 + ((i + 1) % pts.length)
    indices.push(bCenter, b, a)
  }

  // Side walls
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    const dx = x2 - x1, dy = y2 - y1
    const len = Math.hypot(dx, dy) || 1
    const nx = dy / len, ny = -dx / len
    const base = positions.length / 3
    positions.push(x1, y1, hz, x2, y2, hz, x2, y2, -hz, x1, y1, -hz)
    for (let k = 0; k < 4; k += 1) normals.push(nx, ny, 0)
    uvs.push(i / pts.length, 0, (i + 1) / pts.length, 0, (i + 1) / pts.length, 1, i / pts.length, 1)
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2)
  }

  return { positions, normals, uvs, indices }
}

function buildTube(
  pathRaw: unknown,
  r: number,
  tubularSegs: number,
  radialSegs: number
): RawMesh {
  const rawArr = Array.isArray(pathRaw) ? pathRaw : []
  const pts: Array<[number, number, number]> = []
  for (const item of rawArr) {
    if (Array.isArray(item) && item.length >= 3) {
      pts.push([num(item[0], 0), num(item[1], 0), num(item[2], 0)])
    }
  }
  if (pts.length < 2) return buildCylinder(r, r, 1, radialSegs)

  const rs = clamp(Math.round(radialSegs), 4, 24)
  const samples = clamp(Math.round(tubularSegs), pts.length, 64)

  // Resample polyline smoothly via Catmull-like linear interpolation.
  const sampled: Array<[number, number, number]> = []
  for (let i = 0; i <= samples; i += 1) {
    const t = (i / samples) * (pts.length - 1)
    const idx = Math.min(pts.length - 2, Math.floor(t))
    const f = t - idx
    const a = pts[idx], b = pts[idx + 1]
    sampled.push([
      a[0] + (b[0] - a[0]) * f,
      a[1] + (b[1] - a[1]) * f,
      a[2] + (b[2] - a[2]) * f
    ])
  }

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let i = 0; i < sampled.length; i += 1) {
    const prev = sampled[Math.max(0, i - 1)]
    const next = sampled[Math.min(sampled.length - 1, i + 1)]
    let tx = next[0] - prev[0], ty = next[1] - prev[1], tz = next[2] - prev[2]
    const tLen = Math.hypot(tx, ty, tz) || 1
    tx /= tLen; ty /= tLen; tz /= tLen

    const up: [number, number, number] = Math.abs(ty) > 0.9 ? [1, 0, 0] : [0, 1, 0]
    let bx = ty * up[2] - tz * up[1]
    let by = tz * up[0] - tx * up[2]
    let bz = tx * up[1] - ty * up[0]
    const bLen = Math.hypot(bx, by, bz) || 1
    bx /= bLen; by /= bLen; bz /= bLen
    const nx = by * tz - bz * ty
    const ny = bz * tx - bx * tz
    const nz = bx * ty - by * tx

    const p = sampled[i]
    for (let j = 0; j <= rs; j += 1) {
      const u = j / rs
      const a = u * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const ox = nx * ca + bx * sa
      const oy = ny * ca + by * sa
      const oz = nz * ca + bz * sa
      positions.push(p[0] + ox * r, p[1] + oy * r, p[2] + oz * r)
      normals.push(ox, oy, oz)
      uvs.push(u, i / Math.max(1, sampled.length - 1))
    }
  }

  const stride = rs + 1
  for (let i = 0; i < sampled.length - 1; i += 1) {
    for (let j = 0; j < rs; j += 1) {
      const a = i * stride + j
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, b, c, b, d, c)
    }
  }

  // Add closed start/end caps so tubes are watertight for Roblox collisions.
  const firstPt = sampled[0]
  const lastPt = sampled[sampled.length - 1]
  const startCenter = positions.length / 3
  positions.push(firstPt[0], firstPt[1], firstPt[2])
  normals.push(0, -1, 0)
  uvs.push(0.5, 0.5)
  for (let j = 0; j < rs; j += 1) {
    indices.push(startCenter, j + 1, j)
  }
  const endCenter = positions.length / 3
  const lastRowOffset = (sampled.length - 1) * stride
  positions.push(lastPt[0], lastPt[1], lastPt[2])
  normals.push(0, 1, 0)
  uvs.push(0.5, 0.5)
  for (let j = 0; j < rs; j += 1) {
    indices.push(endCenter, lastRowOffset + j, lastRowOffset + j + 1)
  }

  const mesh = { positions, normals, uvs, indices }
  ensureOutwardWinding(mesh, 'closed')
  return mesh
}

function buildLoft(ringsRaw: unknown, closedCaps: boolean): RawMesh {
  const rawRings = Array.isArray(ringsRaw) ? ringsRaw : []
  if (rawRings.length < 2) return buildBox(1, 1, 1)
  const rings: Array<Array<[number, number, number]>> = []
  let ringLen = 0
  for (const ring of rawRings) {
    if (!Array.isArray(ring) || ring.length < 3) continue
    const parsed = ring.map((pt) => {
      const arr = Array.isArray(pt) ? pt : [0, 0, 0]
      return [num(arr[0], 0), num(arr[1], 0), num(arr[2], 0)] as [number, number, number]
    })
    if (ringLen === 0) ringLen = parsed.length
    if (parsed.length === ringLen) rings.push(parsed)
  }
  if (rings.length < 2 || ringLen < 3) return buildBox(1, 1, 1)

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  for (let r = 0; r < rings.length; r += 1) {
    for (let i = 0; i <= ringLen; i += 1) {
      const pt = rings[r][i % ringLen]
      positions.push(pt[0], pt[1], pt[2])
      normals.push(0, 1, 0)
      uvs.push(i / ringLen, r / (rings.length - 1))
    }
  }
  const stride = ringLen + 1
  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let i = 0; i < ringLen; i += 1) {
      const a = r * stride + i
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }

  if (closedCaps) {
    for (const endIdx of [0, rings.length - 1]) {
      const ring = rings[endIdx]
      const cx = ring.reduce((s, p) => s + p[0], 0) / ringLen
      const cy = ring.reduce((s, p) => s + p[1], 0) / ringLen
      const cz = ring.reduce((s, p) => s + p[2], 0) / ringLen
      const cIdx = positions.length / 3
      positions.push(cx, cy, cz); normals.push(0, endIdx === 0 ? -1 : 1, 0); uvs.push(0.5, 0.5)
      for (const p of ring) {
        positions.push(p[0], p[1], p[2]); normals.push(0, endIdx === 0 ? -1 : 1, 0); uvs.push(0.5, 0.5)
      }
      for (let i = 0; i < ringLen; i += 1) {
        const a = cIdx + 1 + i
        const b = cIdx + 1 + ((i + 1) % ringLen)
        if (endIdx === 0) indices.push(cIdx, a, b)
        else indices.push(cIdx, b, a)
      }
    }
  }

  const mesh = { positions, normals, uvs, indices }
  recomputeNormals(mesh)
  ensureOutwardWinding(mesh, closedCaps ? 'closed' : 'radial')
  return mesh
}

function evaluateGeomOp(op: RecordedGeomOp, registry: Map<number, RawMesh>): RawMesh {
  const a = op.args
  switch (op.kind) {
    case 'box':
      return buildBox(Math.max(0.01, num(a.w, 1)), Math.max(0.01, num(a.h, 1)), Math.max(0.01, num(a.d, 1)))
    case 'roundedBox':
      return buildRoundedBox(
        Math.max(0.01, num(a.w, 1)),
        Math.max(0.01, num(a.h, 1)),
        Math.max(0.01, num(a.d, 1)),
        num(a.radius, 0.08),
        num(a.segs, 2)
      )
    case 'cylinder':
      return buildCylinder(
        Math.max(0, num(a.rTop, 0.5)),
        Math.max(0, num(a.rBot, 0.5)),
        Math.max(0.01, num(a.h, 1)),
        num(a.segs, 16)
      )
    case 'sphere':
      return buildSphere(Math.max(0.01, num(a.r, 0.5)), num(a.wSegs, 16), num(a.hSegs, 10))
    case 'capsule':
      return buildCapsule(Math.max(0.01, num(a.r, 0.35)), Math.max(0.01, num(a.len, 0.8)), num(a.segs, 14))
    case 'torus':
      return buildTorus(
        Math.max(0.02, num(a.majorR, 0.5)),
        Math.max(0.005, num(a.tubeR, 0.12)),
        num(a.radialSegs, 10),
        num(a.tubularSegs, 20)
      )
    case 'wedge':
      return buildWedge(Math.max(0.01, num(a.w, 1)), Math.max(0.01, num(a.h, 1)), Math.max(0.01, num(a.d, 1)))
    case 'lathe':
      return buildLathe(a.points2D, num(a.segs, 16))
    case 'extrude':
      return buildExtrude(a.points2D, (a.opts as Record<string, unknown>) ?? {})
    case 'tube':
      return buildTube(a.path3D, Math.max(0.01, num(a.r, 0.1)), num(a.tubularSegs, 16), num(a.radialSegs, 8))
    case 'loft':
      return buildLoft(a.rings3D, a.closedCaps !== false)
    case 'transform': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for transform.')
      return applyTransformToMesh(src, (a.transform as Record<string, unknown>) ?? {})
    }
    case 'displace': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for displace.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const scale = num(opts.scale, 1.2)
      const amp = num(opts.amplitude, 0.15)
      const seed = Math.round(num(opts.seed, 11))
      const out = cloneMesh(src)
      for (let i = 0; i < out.positions.length; i += 3) {
        const x = out.positions[i], y = out.positions[i + 1], z = out.positions[i + 2]
        const n = smoothNoise3(x * scale, y * scale, z * scale, seed) * amp
        out.positions[i] += out.normals[i] * n
        out.positions[i + 1] += out.normals[i + 1] * n
        out.positions[i + 2] += out.normals[i + 2] * n
      }
      recomputeNormals(out)
      return out
    }
    case 'taper': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for taper.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const amount = num(opts.amount, 0.35)
      const out = cloneMesh(src)
      let minY = Infinity, maxY = -Infinity
      for (let i = 1; i < out.positions.length; i += 3) {
        if (out.positions[i] < minY) minY = out.positions[i]
        if (out.positions[i] > maxY) maxY = out.positions[i]
      }
      const span = Math.max(0.01, maxY - minY)
      for (let i = 0; i < out.positions.length; i += 3) {
        const t = (out.positions[i + 1] - minY) / span
        const factor = Math.max(0.05, 1 - amount * t)
        out.positions[i] *= factor
        out.positions[i + 2] *= factor
      }
      recomputeNormals(out)
      return out
    }
    case 'twist': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for twist.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const rad = degToRad(num(opts.angleDeg, 45))
      const out = cloneMesh(src)
      let minY = Infinity, maxY = -Infinity
      for (let i = 1; i < out.positions.length; i += 3) {
        if (out.positions[i] < minY) minY = out.positions[i]
        if (out.positions[i] > maxY) maxY = out.positions[i]
      }
      const span = Math.max(0.01, maxY - minY)
      for (let i = 0; i < out.positions.length; i += 3) {
        const t = (out.positions[i + 1] - minY) / span - 0.5
        const ang = t * rad
        const c = Math.cos(ang), s = Math.sin(ang)
        const x = out.positions[i], z = out.positions[i + 2]
        out.positions[i] = x * c - z * s
        out.positions[i + 2] = x * s + z * c
      }
      recomputeNormals(out)
      return out
    }
    case 'bend': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for bend.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const rad = degToRad(num(opts.angleDeg, 30))
      const out = cloneMesh(src)
      let minY = Infinity, maxY = -Infinity
      for (let i = 1; i < out.positions.length; i += 3) {
        if (out.positions[i] < minY) minY = out.positions[i]
        if (out.positions[i] > maxY) maxY = out.positions[i]
      }
      const span = Math.max(0.01, maxY - minY)
      for (let i = 0; i < out.positions.length; i += 3) {
        const t = (out.positions[i + 1] - minY) / span
        const ang = t * rad
        out.positions[i] += Math.sin(ang) * span * 0.25
        out.positions[i + 1] = minY + Math.cos(ang * 0.5) * (out.positions[i + 1] - minY)
      }
      recomputeNormals(out)
      return out
    }
    case 'mirror': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for mirror.')
      const axis = String(a.axis || 'x').toLowerCase()
      const mirrored = applyTransformToMesh(src, {
        scale: axis === 'y' ? [1, -1, 1] : axis === 'z' ? [1, 1, -1] : [-1, 1, 1]
      })
      return mergeMeshes([src, mirrored])
    }
    case 'radialArray': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for radialArray.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const count = clamp(Math.round(num(opts.count, 4)), 1, 32)
      const radius = num(opts.radius, 1)
      const list: RawMesh[] = []
      for (let i = 0; i < count; i += 1) {
        const deg = (i / count) * 360
        const rad = degToRad(deg)
        list.push(
          applyTransformToMesh(src, {
            pos: [Math.cos(rad) * radius, 0, Math.sin(rad) * radius],
            rot: [0, opts.rotateItems === false ? 0 : -deg, 0]
          })
        )
      }
      return mergeMeshes(list)
    }
    case 'linearArray': {
      const src = registry.get(num(a.geomId, -1))
      if (!src) throw new Error('Missing geometry handle for linearArray.')
      const opts = (a.opts as Record<string, unknown>) ?? {}
      const count = clamp(Math.round(num(opts.count, 3)), 1, 32)
      const stepRaw = Array.isArray(opts.step) ? opts.step : [1, 0, 0]
      const sx = num(stepRaw[0], 1), sy = num(stepRaw[1], 0), sz = num(stepRaw[2], 0)
      const list: RawMesh[] = []
      for (let i = 0; i < count; i += 1) {
        list.push(applyTransformToMesh(src, { pos: [sx * i, sy * i, sz * i] }))
      }
      return mergeMeshes(list)
    }
    case 'merge': {
      const ids = Array.isArray(a.geomIds) ? a.geomIds : []
      const meshes: RawMesh[] = []
      for (const id of ids) {
        const found = registry.get(num(id, -1))
        if (found) meshes.push(found)
      }
      if (meshes.length === 0) throw new Error('No valid geometries passed to ctx.merge.')
      return mergeMeshes(meshes)
    }
    default:
      throw new Error(`Unsupported procedural geometry op: ${op.kind}`)
  }
}

export async function compileProceduralCode(
  code: string,
  paramValues: ProceduralParamValues = {}
): Promise<CompileProceduralResult> {
  const exec: SandboxExecutionResult = await runProceduralSandbox(code, paramValues)
  const geomRegistry = new Map<number, RawMesh>()
  for (const op of exec.geomOps) {
    geomRegistry.set(op.id, evaluateGeomOp(op, geomRegistry))
  }

  const doc = new Document()
  const buffer = doc.createBuffer('procedural-buffer')
  const scene = doc.createScene('Scene')

  // Generate procedural PBR textures.
  const validKinds = new Set<string>([
    'woodPlanks',
    'stoneBrick',
    'brushedMetal',
    'fabric',
    'stripes',
    'checker',
    'noiseGradient'
  ])
  const textureSets = new Map<
    number,
    {
      color: ReturnType<Document['createTexture']>
      mr: ReturnType<Document['createTexture']>
      normal: ReturnType<Document['createTexture']>
    }
  >()
  for (const tOp of exec.textureOps) {
    const kind = (validKinds.has(tOp.kind) ? tOp.kind : 'woodPlanks') as ProceduralTextureKind
    const set = generateProceduralTextureSet({
      kind,
      size: num(tOp.opts.size, 256),
      color: typeof tOp.opts.color === 'string' ? tOp.opts.color : undefined,
      secondaryColor:
        typeof tOp.opts.secondaryColor === 'string' ? tOp.opts.secondaryColor : undefined,
      roughness: tOp.opts.roughness !== undefined ? num(tOp.opts.roughness, 0.7) : undefined,
      metalness: tOp.opts.metalness !== undefined ? num(tOp.opts.metalness, 0) : undefined,
      scale: tOp.opts.scale !== undefined ? num(tOp.opts.scale, 4) : undefined,
      seed: tOp.opts.seed !== undefined ? num(tOp.opts.seed, 7) : undefined
    })
    const color = doc.createTexture(`tex_${tOp.id}_color`).setMimeType('image/png').setImage(set.colorPng)
    const mr = doc.createTexture(`tex_${tOp.id}_mr`).setMimeType('image/png').setImage(set.metallicRoughnessPng)
    const normal = doc.createTexture(`tex_${tOp.id}_normal`).setMimeType('image/png').setImage(set.normalPng)
    textureSets.set(tOp.id, { color, mr, normal })
  }

  // Build materials.
  const materials = new Map<number, ReturnType<Document['createMaterial']>>()
  for (const mOp of exec.materialOps) {
    const opts = mOp.opts
    const texId = typeof opts.textureId === 'number' ? opts.textureId : 0
    const texSet = textureSets.get(texId)
    const mat = doc.createMaterial(`mat_${mOp.id}`)
    if (texSet) {
      mat
        .setBaseColorFactor([1, 1, 1, 1])
        .setBaseColorTexture(texSet.color)
        .setMetallicRoughnessTexture(texSet.mr)
        .setRoughnessFactor(1)
        .setMetallicFactor(1)
        .setNormalTexture(texSet.normal)
    } else {
      const [r, g, b] = parseHexColor(typeof opts.color === 'string' ? opts.color : '#c4c7ce')
      mat
        .setBaseColorFactor([r, g, b, clamp(num(opts.opacity, 1), 0.05, 1)])
        .setRoughnessFactor(clamp(num(opts.roughness, 0.65), 0.04, 1))
        .setMetallicFactor(clamp(num(opts.metalness, 0.05), 0, 1))
    }
    if (typeof opts.emissive === 'string') {
      const [er, eg, eb] = parseHexColor(opts.emissive)
      mat.setEmissiveFactor([er, eg, eb])
    }
    if (opts.doubleSided === true) {
      mat.setDoubleSided(true)
    }
    materials.set(mOp.id, mat)
  }

  const defaultMaterial = doc
    .createMaterial('Default')
    .setBaseColorFactor([0.78, 0.8, 0.84, 1])
    .setRoughnessFactor(0.65)
    .setMetallicFactor(0.05)

  let totalTriangles = 0
  let globalMinY = Infinity
  let globalMinX = Infinity
  let globalMaxX = -Infinity
  let globalMinZ = Infinity
  let globalMaxZ = -Infinity
  const partMeshes: Array<{ name: string; mesh: RawMesh; material: ReturnType<Document['createMaterial']> }> = []

  for (const part of exec.parts) {
    const baseGeom = geomRegistry.get(part.geomId)
    if (!baseGeom) continue
    const finalGeom = part.transform ? applyTransformToMesh(baseGeom, part.transform) : baseGeom
    const triCount = Math.floor(finalGeom.indices.length / 3)
    totalTriangles += triCount
    if (totalTriangles > MAX_COMPILED_TRIANGLES) {
      throw new Error(
        `Compiled model exceeded triangle safety limit (${MAX_COMPILED_TRIANGLES.toLocaleString()} tris). Reduce segment counts.`
      )
    }

    for (let i = 0; i < finalGeom.positions.length; i += 3) {
      const x = finalGeom.positions[i], y = finalGeom.positions[i + 1], z = finalGeom.positions[i + 2]
      if (x < globalMinX) globalMinX = x
      if (x > globalMaxX) globalMaxX = x
      if (y < globalMinY) globalMinY = y
      if (z < globalMinZ) globalMinZ = z
      if (z > globalMaxZ) globalMaxZ = z
    }

    partMeshes.push({
      name: part.name,
      mesh: finalGeom,
      material: materials.get(part.materialId) ?? defaultMaterial
    })
  }

  if (partMeshes.length === 0) {
    throw new Error('No valid mesh parts were compiled.')
  }

  // Ground model nicely at Y=0 and center X/Z, then convert Studs -> glTF meters (* 0.28).
  const offsetX = Number.isFinite(globalMinX) ? -((globalMinX + globalMaxX) * 0.5) : 0
  const offsetY = Number.isFinite(globalMinY) ? -globalMinY : 0
  const offsetZ = Number.isFinite(globalMinZ) ? -((globalMinZ + globalMaxZ) * 0.5) : 0

  for (let pIdx = 0; pIdx < partMeshes.length; pIdx += 1) {
    const item = partMeshes[pIdx]
    const posArr = new Float32Array(item.mesh.positions.length)
    for (let i = 0; i < item.mesh.positions.length; i += 3) {
      posArr[i] = (item.mesh.positions[i] + offsetX) * STUD_IN_METERS
      posArr[i + 1] = (item.mesh.positions[i + 1] + offsetY) * STUD_IN_METERS
      posArr[i + 2] = (item.mesh.positions[i + 2] + offsetZ) * STUD_IN_METERS
    }
    const normArr = new Float32Array(item.mesh.normals)
    const uvArr = new Float32Array(item.mesh.uvs)
    const idxArr = new Uint32Array(item.mesh.indices)

    const prim = doc
      .createPrimitive()
      .setAttribute(
        'POSITION',
        doc.createAccessor(`${item.name}_pos`).setType('VEC3').setArray(posArr).setBuffer(buffer)
      )
      .setAttribute(
        'NORMAL',
        doc.createAccessor(`${item.name}_norm`).setType('VEC3').setArray(normArr).setBuffer(buffer)
      )
      .setAttribute(
        'TEXCOORD_0',
        doc.createAccessor(`${item.name}_uv`).setType('VEC2').setArray(uvArr).setBuffer(buffer)
      )
      .setIndices(
        doc.createAccessor(`${item.name}_idx`).setType('SCALAR').setArray(idxArr).setBuffer(buffer)
      )
      .setMaterial(item.material)

    const mesh = doc.createMesh(item.name).addPrimitive(prim)
    const node = doc.createNode(item.name).setMesh(mesh)
    scene.addChild(node)
  }

  const io = new NodeIO()
  const glb = await io.writeBinary(doc)
  return {
    glb,
    paramsSchema: exec.paramsSchema,
    triangleCount: totalTriangles,
    partCount: partMeshes.length
  }
}
