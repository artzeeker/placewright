import { deflateSync, inflateSync } from 'node:zlib'

export interface RgbaImage {
  width: number
  height: number
  data: Uint8Array
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff
  buf[offset + 1] = (value >>> 16) & 0xff
  buf[offset + 2] = (value >>> 8) & 0xff
  buf[offset + 3] = value & 0xff
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  )
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  writeU32BE(chunk, 0, data.length)
  chunk[4] = type.charCodeAt(0)
  chunk[5] = type.charCodeAt(1)
  chunk[6] = type.charCodeAt(2)
  chunk[7] = type.charCodeAt(3)
  chunk.set(data, 8)
  const crc = crc32(chunk.subarray(4, 8 + data.length))
  writeU32BE(chunk, 8 + data.length, crc)
  return chunk
}

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 24) return false
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false
  }
  return true
}

export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!isPng(bytes)) return null
  const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
  if (chunkType !== 'IHDR') return null
  const width = readU32BE(bytes, 16)
  const height = readU32BE(bytes, 20)
  if (width === 0 || height === 0) return null
  return { width, height }
}

export function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1]
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2
      continue
    }
    const len = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (len < 2 || offset + 2 + len > bytes.length) break
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
      if (width > 0 && height > 0) return { width, height }
      return null
    }
    offset += 2 + len
  }
  return null
}

export function readImageDimensions(
  bytes: Uint8Array,
  mimeType: string
): { width: number; height: number } | null {
  if (mimeType === 'image/png' || isPng(bytes)) {
    return readPngDimensions(bytes)
  }
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return readJpegDimensions(bytes)
  }
  if (
    mimeType === 'image/webp' &&
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (fourcc === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      return { width, height }
    }
  }
  return null
}

export function encodePng(image: RgbaImage): Uint8Array {
  const { width, height, data } = image
  if (width <= 0 || height <= 0 || data.length !== width * height * 4) {
    throw new Error('Invalid RGBA image buffer for PNG encoding.')
  }

  const ihdr = new Uint8Array(13)
  writeU32BE(ihdr, 0, width)
  writeU32BE(ihdr, 4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowOut = y * (stride + 1)
    raw[rowOut] = 0 // None filter
    raw.set(data.subarray(y * stride, y * stride + stride), rowOut + 1)
  }

  const compressed = new Uint8Array(deflateSync(raw, { level: 6 }))
  const ihdrChunk = makeChunk('IHDR', ihdr)
  const idatChunk = makeChunk('IDAT', compressed)
  const iendChunk = makeChunk('IEND', new Uint8Array(0))

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  )
  let offset = 0
  out.set(PNG_SIGNATURE, offset)
  offset += PNG_SIGNATURE.length
  out.set(ihdrChunk, offset)
  offset += ihdrChunk.length
  out.set(idatChunk, offset)
  offset += idatChunk.length
  out.set(iendChunk, offset)
  return out
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

export function decodePng(bytes: Uint8Array): RgbaImage {
  if (!isPng(bytes)) {
    throw new Error('Input buffer is not a valid PNG image.')
  }

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idatParts: Uint8Array[] = []
  let palette: Uint8Array | null = null
  let transparency: Uint8Array | null = null

  while (offset + 8 <= bytes.length) {
    const length = readU32BE(bytes, offset)
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    )
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) break
    const chunkData = bytes.subarray(dataStart, dataEnd)

    if (type === 'IHDR') {
      width = readU32BE(chunkData, 0)
      height = readU32BE(chunkData, 4)
      bitDepth = chunkData[8]
      colorType = chunkData[9]
      interlace = chunkData[12]
    } else if (type === 'PLTE') {
      palette = chunkData
    } else if (type === 'tRNS') {
      transparency = chunkData
    } else if (type === 'IDAT') {
      idatParts.push(chunkData)
    } else if (type === 'IEND') {
      break
    }

    offset = dataEnd + 4
  }

  if (width === 0 || height === 0) {
    throw new Error('PNG is missing a valid IHDR header.')
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth} (only 8-bit PNG is supported).`)
  }
  if (interlace !== 0) {
    throw new Error('Interlaced PNG images are not supported by the built-in codec.')
  }

  const channelsByType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
  const bpp = channelsByType[colorType]
  if (!bpp) {
    throw new Error(`Unsupported PNG color type: ${colorType}.`)
  }

  const totalIdat = idatParts.reduce((sum, part) => sum + part.length, 0)
  const compressed = new Uint8Array(totalIdat)
  let pos = 0
  for (const part of idatParts) {
    compressed.set(part, pos)
    pos += part.length
  }

  const raw = new Uint8Array(inflateSync(compressed))
  const stride = width * bpp
  if (raw.length < (stride + 1) * height) {
    throw new Error('PNG scanline data is truncated.')
  }

  const unfiltered = new Uint8Array(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    const prevRow = (y - 1) * stride

    for (let x = 0; x < stride; x += 1) {
      const value = raw[srcRow + x]
      const a = x >= bpp ? unfiltered[dstRow + x - bpp] : 0
      const b = y > 0 ? unfiltered[prevRow + x] : 0
      const c = y > 0 && x >= bpp ? unfiltered[prevRow + x - bpp] : 0

      let recon = value
      if (filter === 1) recon = (value + a) & 0xff
      else if (filter === 2) recon = (value + b) & 0xff
      else if (filter === 3) recon = (value + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (value + paethPredictor(a, b, c)) & 0xff
      unfiltered[dstRow + x] = recon
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const out = i * 4
    if (colorType === 6) {
      rgba[out] = unfiltered[i * 4]
      rgba[out + 1] = unfiltered[i * 4 + 1]
      rgba[out + 2] = unfiltered[i * 4 + 2]
      rgba[out + 3] = unfiltered[i * 4 + 3]
    } else if (colorType === 2) {
      rgba[out] = unfiltered[i * 3]
      rgba[out + 1] = unfiltered[i * 3 + 1]
      rgba[out + 2] = unfiltered[i * 3 + 2]
      rgba[out + 3] = 255
    } else if (colorType === 0) {
      const g = unfiltered[i]
      rgba[out] = g
      rgba[out + 1] = g
      rgba[out + 2] = g
      rgba[out + 3] = 255
    } else if (colorType === 4) {
      const g = unfiltered[i * 2]
      rgba[out] = g
      rgba[out + 1] = g
      rgba[out + 2] = g
      rgba[out + 3] = unfiltered[i * 2 + 1]
    } else if (colorType === 3) {
      const idx = unfiltered[i]
      if (palette && idx * 3 + 2 < palette.length) {
        rgba[out] = palette[idx * 3]
        rgba[out + 1] = palette[idx * 3 + 1]
        rgba[out + 2] = palette[idx * 3 + 2]
        rgba[out + 3] = transparency && idx < transparency.length ? transparency[idx] : 255
      } else {
        rgba[out + 3] = 255
      }
    }
  }

  return { width, height, data: rgba }
}

export function resizeRgba(
  image: RgbaImage,
  targetWidth: number,
  targetHeight: number
): RgbaImage {
  const tw = Math.max(1, Math.round(targetWidth))
  const th = Math.max(1, Math.round(targetHeight))
  if (tw === image.width && th === image.height) {
    return { width: image.width, height: image.height, data: new Uint8Array(image.data) }
  }

  const out = new Uint8Array(tw * th * 4)
  const xRatio = image.width / tw
  const yRatio = image.height / th

  for (let y = 0; y < th; y += 1) {
    const sy = Math.min(image.height - 1, Math.max(0, (y + 0.5) * yRatio - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(image.height - 1, y0 + 1)
    const fy = sy - y0

    for (let x = 0; x < tw; x += 1) {
      const sx = Math.min(image.width - 1, Math.max(0, (x + 0.5) * xRatio - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(image.width - 1, x0 + 1)
      const fx = sx - x0

      const i00 = (y0 * image.width + x0) * 4
      const i10 = (y0 * image.width + x1) * 4
      const i01 = (y1 * image.width + x0) * 4
      const i11 = (y1 * image.width + x1) * 4
      const dst = (y * tw + x) * 4

      for (let c = 0; c < 4; c += 1) {
        const top = image.data[i00 + c] * (1 - fx) + image.data[i10 + c] * fx
        const bottom = image.data[i01 + c] * (1 - fx) + image.data[i11 + c] * fx
        out[dst + c] = Math.max(0, Math.min(255, Math.round(top * (1 - fy) + bottom * fy)))
      }
    }
  }

  return { width: tw, height: th, data: out }
}

export function downscalePngIfNeeded(bytes: Uint8Array, maxSize: number): Uint8Array {
  if (maxSize <= 0 || !isPng(bytes)) return bytes
  const dims = readPngDimensions(bytes)
  if (!dims || (dims.width <= maxSize && dims.height <= maxSize)) return bytes
  try {
    const decoded = decodePng(bytes)
    const scale = Math.min(maxSize / decoded.width, maxSize / decoded.height)
    const nextW = Math.max(1, Math.round(decoded.width * scale))
    const nextH = Math.max(1, Math.round(decoded.height * scale))
    return encodePng(resizeRgba(decoded, nextW, nextH))
  } catch {
    return bytes
  }
}

export function parseHexColor(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16) / 255,
      parseInt(cleaned[1] + cleaned[1], 16) / 255,
      parseInt(cleaned[2] + cleaned[2], 16) / 255
    ]
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16) / 255,
      parseInt(cleaned.slice(2, 4), 16) / 255,
      parseInt(cleaned.slice(4, 6), 16) / 255
    ]
  }
  return [1, 1, 1]
}

export function adjustColorPng(
  bytes: Uint8Array,
  options: { tintHex: string; brightness: number; saturation: number }
): Uint8Array {
  const tint = parseHexColor(options.tintHex)
  const isNeutral =
    Math.abs(tint[0] - 1) < 0.002 &&
    Math.abs(tint[1] - 1) < 0.002 &&
    Math.abs(tint[2] - 1) < 0.002 &&
    Math.abs(options.brightness - 1) < 0.002 &&
    Math.abs(options.saturation - 1) < 0.002
  if (isNeutral || !isPng(bytes)) return bytes

  try {
    const img = decodePng(bytes)
    const out = new Uint8Array(img.data.length)
    for (let i = 0; i < img.data.length; i += 4) {
      let r = (img.data[i] / 255) * tint[0] * options.brightness
      let g = (img.data[i + 1] / 255) * tint[1] * options.brightness
      let b = (img.data[i + 2] / 255) * tint[2] * options.brightness
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      r = luma + (r - luma) * options.saturation
      g = luma + (g - luma) * options.saturation
      b = luma + (b - luma) * options.saturation
      out[i] = Math.max(0, Math.min(255, Math.round(r * 255)))
      out[i + 1] = Math.max(0, Math.min(255, Math.round(g * 255)))
      out[i + 2] = Math.max(0, Math.min(255, Math.round(b * 255)))
      out[i + 3] = img.data[i + 3]
    }
    return encodePng({ width: img.width, height: img.height, data: out })
  } catch {
    return bytes
  }
}

export function unpackOrmChannelPng(bytes: Uint8Array, channel: 'roughness' | 'metalness'): Uint8Array {
  const img = decodePng(bytes)
  const srcChannel = channel === 'roughness' ? 1 : 2 // glTF: G=roughness, B=metalness
  const out = new Uint8Array(img.data.length)
  for (let i = 0; i < img.data.length; i += 4) {
    const value = img.data[i + srcChannel]
    out[i] = value
    out[i + 1] = value
    out[i + 2] = value
    out[i + 3] = 255
  }
  return encodePng({ width: img.width, height: img.height, data: out })
}

export function heightfieldToNormalPng(
  heights: Float32Array,
  width: number,
  height: number,
  strength = 2.0
): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  const sample = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width
    const wy = ((y % height) + height) % height
    return heights[wy * width + wx]
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tl = sample(x - 1, y - 1)
      const t = sample(x, y - 1)
      const tr = sample(x + 1, y - 1)
      const l = sample(x - 1, y)
      const r = sample(x + 1, y)
      const bl = sample(x - 1, y + 1)
      const b = sample(x, y + 1)
      const br = sample(x + 1, y + 1)

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength
      const dz = 1.0
      const invLen = 1 / Math.hypot(dx, dy, dz)
      const idx = (y * width + x) * 4
      out[idx] = Math.max(0, Math.min(255, Math.round((-dx * invLen * 0.5 + 0.5) * 255)))
      out[idx + 1] = Math.max(0, Math.min(255, Math.round((-dy * invLen * 0.5 + 0.5) * 255)))
      out[idx + 2] = Math.max(0, Math.min(255, Math.round((dz * invLen * 0.5 + 0.5) * 255)))
      out[idx + 3] = 255
    }
  }
  return encodePng({ width, height, data: out })
}
