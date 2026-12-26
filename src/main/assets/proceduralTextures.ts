import { encodePng, heightfieldToNormalPng, parseHexColor } from './pngCodec'

export type ProceduralTextureKind =
  | 'woodPlanks'
  | 'stoneBrick'
  | 'brushedMetal'
  | 'fabric'
  | 'stripes'
  | 'checker'
  | 'noiseGradient'

export interface ProceduralTextureOptions {
  kind: ProceduralTextureKind
  size?: number
  color?: string
  secondaryColor?: string
  roughness?: number
  metalness?: number
  scale?: number
  seed?: number
}

export interface GeneratedPbrTextureSet {
  colorPng: Uint8Array
  metallicRoughnessPng: Uint8Array
  normalPng: Uint8Array
  size: number
}

function hash2d(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)
  n = (n ^ (n >>> 13)) >>> 0
  n = Math.imul(n, 1274126177) >>> 0
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295
}

function valueNoise(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)

  const px0 = ((x0 % period) + period) % period
  const py0 = ((y0 % period) + period) % period
  const px1 = (px0 + 1) % period
  const py1 = (py0 + 1) % period

  const a = hash2d(px0, py0, seed)
  const b = hash2d(px1, py0, seed)
  const c = hash2d(px0, py1, seed)
  const d = hash2d(px1, py1, seed)

  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy
}

function fbm(u: number, v: number, basePeriod: number, seed: number): number {
  let sum = 0
  let amp = 0.5
  let period = basePeriod
  for (let i = 0; i < 4; i += 1) {
    sum += amp * valueNoise(u * period, v * period, period, seed + i * 31)
    period *= 2
    amp *= 0.5
  }
  return sum
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)))
}

export function generateProceduralTextureSet(
  options: ProceduralTextureOptions
): GeneratedPbrTextureSet {
  const rawSize = options.size ?? 256
  const size = rawSize >= 512 ? 512 : rawSize <= 128 ? 128 : 256
  const base = parseHexColor(options.color ?? '#b88a58')
  const alt = parseHexColor(
    options.secondaryColor ??
      `#${clampByte(base[0] * 0.68)
        .toString(16)
        .padStart(2, '0')}${clampByte(base[1] * 0.64)
        .toString(16)
        .padStart(2, '0')}${clampByte(base[2] * 0.6)
        .toString(16)
        .padStart(2, '0')}`
  )
  const baseRoughness = Math.max(0.05, Math.min(1, options.roughness ?? 0.72))
  const baseMetalness = Math.max(0, Math.min(1, options.metalness ?? 0.0))
  const freq = Math.max(1, Math.min(16, Math.round(options.scale ?? 4)))
  const seed = Math.round(options.seed ?? 7)

  const colorData = new Uint8Array(size * size * 4)
  const mrData = new Uint8Array(size * size * 4)
  const heights = new Float32Array(size * size)

  for (let y = 0; y < size; y += 1) {
    const v = y / size
    for (let x = 0; x < size; x += 1) {
      const u = x / size
      let blend = 0
      let h = 0.5
      let rough = baseRoughness
      let metal = baseMetalness

      if (options.kind === 'woodPlanks') {
        const plankRow = v * freq
        const rowIndex = Math.floor(plankRow)
        const rowFrac = plankRow - rowIndex
        const gap = Math.min(rowFrac, 1 - rowFrac)
        const joint = (u + (rowIndex % 2) * 0.5) % 1
        const seam = Math.min(joint, 1 - joint)
        const grain = fbm(u * 2, v * 8 + hash2d(rowIndex, 3, seed), 4, seed)
        const plankVar = hash2d(rowIndex, Math.floor(u + (rowIndex % 2) * 0.5), seed)
        const rings = 0.5 + 0.5 * Math.sin((grain * 14 + rowFrac * 6) * Math.PI)
        blend = Math.max(0, Math.min(1, rings * 0.55 + plankVar * 0.35))
        h = 0.65 + rings * 0.2
        if (gap < 0.045 || seam < 0.015) {
          blend = 0.98
          h = 0.08
          rough = Math.min(1, baseRoughness + 0.22)
        } else {
          rough = Math.max(0.25, baseRoughness + (rings - 0.5) * 0.14)
        }
      } else if (options.kind === 'stoneBrick') {
        const row = v * freq
        const rowIdx = Math.floor(row)
        const col = u * (freq * 0.5) + (rowIdx % 2) * 0.5
        const colIdx = Math.floor(col)
        const fy = row - rowIdx
        const fx = col - Math.floor(col)
        const mortar = fy < 0.07 || fy > 0.93 || fx < 0.04 || fx > 0.96
        const n = fbm(u, v, 8, seed)
        if (mortar) {
          blend = 0.95
          h = 0.1
          rough = 0.95
        } else {
          blend = 0.15 + hash2d(colIdx, rowIdx, seed) * 0.4 + (n - 0.5) * 0.3
          h = 0.65 + n * 0.3
          rough = Math.max(0.35, Math.min(1, baseRoughness + (n - 0.5) * 0.2))
        }
      } else if (options.kind === 'brushedMetal') {
        const streak = valueNoise(u * 2, v * size * 0.2, Math.max(2, Math.round(size * 0.2)), seed)
        const cloud = fbm(u, v, 4, seed + 5)
        blend = Math.max(0, Math.min(1, streak * 0.6 + cloud * 0.4))
        h = 0.5 + streak * 0.12
        rough = Math.max(0.1, Math.min(0.9, baseRoughness + (streak - 0.5) * 0.25))
        metal = Math.max(0.4, baseMetalness || 0.85)
      } else if (options.kind === 'fabric') {
        const warp = 0.5 + 0.5 * Math.sin(u * freq * 16 * Math.PI)
        const weft = 0.5 + 0.5 * Math.sin(v * freq * 16 * Math.PI)
        const weave = warp * 0.5 + weft * 0.5
        const n = fbm(u, v, 8, seed)
        blend = Math.max(0, Math.min(1, weave * 0.65 + n * 0.35))
        h = 0.35 + weave * 0.5
        rough = Math.max(0.65, Math.min(1, baseRoughness + 0.12))
      } else if (options.kind === 'stripes') {
        const stripe = Math.floor((u + v * 0.0) * freq * 2) % 2
        const n = fbm(u, v, 4, seed)
        blend = stripe === 0 ? 0.12 * n : 0.88 + 0.12 * n
        h = stripe === 0 ? 0.6 : 0.45
      } else if (options.kind === 'checker') {
        const cx = Math.floor(u * freq)
        const cy = Math.floor(v * freq)
        blend = (cx + cy) % 2 === 0 ? 0.08 : 0.92
        h = (cx + cy) % 2 === 0 ? 0.58 : 0.42
      } else {
        const n = fbm(u, v, freq, seed)
        blend = Math.max(0, Math.min(1, n * 0.75 + v * 0.25))
        h = n
        rough = Math.max(0.15, Math.min(1, baseRoughness + (n - 0.5) * 0.25))
      }

      const idx = (y * size + x) * 4
      colorData[idx] = clampByte(lerp(base[0], alt[0], blend))
      colorData[idx + 1] = clampByte(lerp(base[1], alt[1], blend))
      colorData[idx + 2] = clampByte(lerp(base[2], alt[2], blend))
      colorData[idx + 3] = 255

      // glTF metallicRoughnessTexture: G=roughness, B=metalness
      mrData[idx] = 255
      mrData[idx + 1] = clampByte(rough)
      mrData[idx + 2] = clampByte(metal)
      mrData[idx + 3] = 255

      heights[y * size + x] = h
    }
  }

  return {
    colorPng: encodePng({ width: size, height: size, data: colorData }),
    metallicRoughnessPng: encodePng({ width: size, height: size, data: mrData }),
    normalPng: heightfieldToNormalPng(heights, size, size, options.kind === 'brushedMetal' ? 0.7 : 2.0),
    size
  }
}
