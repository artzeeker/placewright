import type { Document } from '@gltf-transform/core'

export const STUD_IN_METERS = 0.28
export const METERS_TO_STUDS = 1 / STUD_IN_METERS

export type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
]

export const IDENTITY_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1
]

export function multiplyMat4(a: readonly number[], b: readonly number[]): Mat4 {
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
  return out as Mat4
}

export function mat4Determinant3x3(m: readonly number[]): number {
  const a = m[0], b = m[4], c = m[8]
  const d = m[1], e = m[5], f = m[9]
  const g = m[2], h = m[6], i = m[10]
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
}

export function transformPoint(m: readonly number[], x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14]
  ]
}

export function transformNormal(m: readonly number[], x: number, y: number, z: number): [number, number, number] {
  const a00 = m[0], a01 = m[4], a02 = m[8]
  const a10 = m[1], a11 = m[5], a12 = m[9]
  const a20 = m[2], a21 = m[6], a22 = m[10]

  const b01 = a22 * a11 - a12 * a21
  const b11 = -a22 * a10 + a12 * a20
  const b21 = a21 * a10 - a11 * a20
  const det = a00 * b01 + a01 * b11 + a02 * b21

  let nx: number
  let ny: number
  let nz: number
  if (Math.abs(det) > 1e-12) {
    // Inverse-transpose of upper 3x3 for accurate normal transforms under non-uniform scale.
    const invDet = 1 / det
    const it00 = b01 * invDet
    const it01 = b11 * invDet
    const it02 = b21 * invDet
    const it10 = (-a22 * a01 + a02 * a21) * invDet
    const it11 = (a22 * a00 - a02 * a20) * invDet
    const it12 = (-a21 * a00 + a01 * a20) * invDet
    const it20 = (a12 * a01 - a02 * a11) * invDet
    const it21 = (-a12 * a00 + a02 * a10) * invDet
    const it22 = (a11 * a00 - a01 * a10) * invDet
    nx = it00 * x + it01 * y + it02 * z
    ny = it10 * x + it11 * y + it12 * z
    nz = it20 * x + it21 * y + it22 * z
  } else {
    nx = a00 * x + a01 * y + a02 * z
    ny = a10 * x + a11 * y + a12 * z
    nz = a20 * x + a21 * y + a22 * z
  }
  const len = Math.hypot(nx, ny, nz)
  if (len > 1e-8) {
    return [nx / len, ny / len, nz / len]
  }
  return [0, 1, 0]
}

export function computeBounds(doc: Document): {
  min: [number, number, number]
  max: [number, number, number]
} {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  const nodes = scene ? scene.listChildren() : root.listNodes()

  const walk = (node: ReturnType<Document['createNode']>, parentMat: Mat4): void => {
    const world = multiplyMat4(parentMat, node.getMatrix())
    const mesh = node.getMesh()
    if (mesh) {
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION')
        if (!pos) continue
        const p: [number, number, number] = [0, 0, 0]
        const count = pos.getCount()
        for (let i = 0; i < count; i += 1) {
          pos.getElement(i, p)
          if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
            continue
          }
          const [wx, wy, wz] = transformPoint(world, p[0], p[1], p[2])
          if (wx < minX) minX = wx
          if (wy < minY) minY = wy
          if (wz < minZ) minZ = wz
          if (wx > maxX) maxX = wx
          if (wy > maxY) maxY = wy
          if (wz > maxZ) maxZ = wz
        }
      }
    }
    for (const child of node.listChildren()) {
      walk(child, world)
    }
  }

  for (const node of nodes) {
    walk(node, IDENTITY_MAT4)
  }

  if (!Number.isFinite(minX)) {
    return { min: [0, 0, 0], max: [0, 0, 0] }
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}
