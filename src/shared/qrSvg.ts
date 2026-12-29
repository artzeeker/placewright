// Pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-10).
// Zero dependencies, zero network calls.

interface QrVersionSpec {
  version: number
  totalDataCodewords: number
  ecPerBlock: number
  group1Blocks: number
  group1Data: number
  group2Blocks: number
  group2Data: number
  alignmentCenters: number[]
}

// Standard ISO/IEC 18004 Table 9 specs for Error Correction Level M (Versions 1..10).
const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, totalDataCodewords: 16, ecPerBlock: 10, group1Blocks: 1, group1Data: 16, group2Blocks: 0, group2Data: 0, alignmentCenters: [] },
  { version: 2, totalDataCodewords: 28, ecPerBlock: 16, group1Blocks: 1, group1Data: 28, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 18] },
  { version: 3, totalDataCodewords: 44, ecPerBlock: 26, group1Blocks: 1, group1Data: 44, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22] },
  { version: 4, totalDataCodewords: 64, ecPerBlock: 18, group1Blocks: 2, group1Data: 32, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 26] },
  { version: 5, totalDataCodewords: 86, ecPerBlock: 24, group1Blocks: 2, group1Data: 43, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 30] },
  { version: 6, totalDataCodewords: 108, ecPerBlock: 16, group1Blocks: 4, group1Data: 27, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 34] },
  { version: 7, totalDataCodewords: 124, ecPerBlock: 18, group1Blocks: 4, group1Data: 31, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, totalDataCodewords: 154, ecPerBlock: 22, group1Blocks: 2, group1Data: 38, group2Blocks: 2, group2Data: 39, alignmentCenters: [6, 24, 42] },
  { version: 9, totalDataCodewords: 182, ecPerBlock: 22, group1Blocks: 3, group1Data: 36, group2Blocks: 2, group2Data: 37, alignmentCenters: [6, 26, 46] },
  { version: 10, totalDataCodewords: 216, ecPerBlock: 26, group1Blocks: 4, group1Data: 43, group2Blocks: 1, group2Data: 44, alignmentCenters: [6, 28, 50] }
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i])
    }
    poly = next
  }
  return poly
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const buffer = new Uint8Array(data.length + ecCount)
  buffer.set(data, 0)
  for (let i = 0; i < data.length; i += 1) {
    const factor = buffer[i]
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        buffer[i + j] ^= gfMul(gen[j], factor)
      }
    }
  }
  return buffer.slice(data.length)
}

function chooseVersion(byteLen: number): QrVersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const maxBytes = Math.floor((spec.totalDataCodewords * 8 - 4 - countBits) / 8)
    if (byteLen <= maxBytes) return spec
  }
  throw new Error('QR payload exceeds Version 10-M capacity (213 bytes).')
}

function buildDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1)
    }
  }

  // Byte mode indicator: 0100
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const maxBits = spec.totalDataCodewords * 8
  const terminator = Math.min(4, maxBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords = new Uint8Array(spec.totalDataCodewords)
  const count = Math.min(spec.totalDataCodewords, bits.length / 8)
  for (let i = 0; i < count; i += 1) {
    let val = 0
    for (let j = 0; j < 8; j += 1) {
      val = (val << 1) | bits[i * 8 + j]
    }
    codewords[i] = val
  }
  const pads = [0xec, 0x11]
  for (let i = count; i < spec.totalDataCodewords; i += 1) {
    codewords[i] = pads[(i - count) % 2]
  }
  return codewords
}

function interleaveBlocks(data: Uint8Array, spec: QrVersionSpec): number[] {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.group1Data)
    offset += spec.group1Data
    dataBlocks.push(block)
    ecBlocks.push(rsEncode(block, spec.ecPerBlock))
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.group2Data)
    offset += spec.group2Data
    dataBlocks.push(block)
    ecBlocks.push(rsEncode(block, spec.ecPerBlock))
  }

  const out: number[] = []
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i])
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) out.push(ec[i])
  }
  return out
}

function bchFormatInfo(mask: number): number {
  // ECC Level M indicator = 00
  const data = mask & 0b111
  let d = data << 10
  for (let i = 4; i >= 0; i -= 1) {
    if (d & (1 << (i + 10))) d ^= 0b10100110111 << i
  }
  return ((data << 10) | d) ^ 0b101010000010010
}

function bchVersionInfo(version: number): number {
  let d = version << 12
  for (let i = 5; i >= 0; i -= 1) {
    if (d & (1 << (i + 12))) d ^= 0b1111100100101 << i
  }
  return (version << 12) | d
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function evaluatePenalty(grid: boolean[][]): number {
  const n = grid.length
  let penalty = 0
  // Horizontal & vertical runs
  for (let r = 0; r < n; r += 1) {
    let runLen = 1
    for (let c = 1; c < n; c += 1) {
      if (grid[r][c] === grid[r][c - 1]) {
        runLen += 1
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runLen = 1
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1
    for (let r = 1; r < n; r += 1) {
      if (grid[r][c] === grid[r - 1][c]) {
        runLen += 1
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runLen = 1
      }
    }
  }
  // 2x2 blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = grid[r][c]
      if (grid[r][c + 1] === v && grid[r + 1][c] === v && grid[r + 1][c + 1] === v) {
        penalty += 3
      }
    }
  }
  // Dark module ratio
  let dark = 0
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (grid[r][c]) dark += 1
    }
  }
  const pct = (dark * 100) / (n * n)
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10
  return penalty
}

export interface QrMatrix {
  version: number
  size: number
  modules: boolean[][]
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = chooseVersion(bytes.length)
  const size = 17 + spec.version * 4
  const base: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))

  const setModule = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    base[r][c] = dark
    reserved[r][c] = true
  }

  const drawFinder = (top: number, left: number): void => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const isDark =
          inBox &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setModule(r, c, isDark)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Alignment patterns
  const centers = spec.alignmentCenters
  for (const ar of centers) {
    for (const ac of centers) {
      if (
        (ar === 6 && ac === 6) ||
        (ar === 6 && ac === centers[centers.length - 1]) ||
        (ar === centers[centers.length - 1] && ac === 6)
      ) {
        continue
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark =
            Math.max(Math.abs(dr), Math.abs(dc)) === 2 || (dr === 0 && dc === 0)
          setModule(ar + dr, ac + dc, dark)
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setModule(6, i, i % 2 === 0)
    setModule(i, 6, i % 2 === 0)
  }

  // Dark module
  setModule(size - 8, 8, true)

  // Reserve format info cells
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true
      reserved[i][8] = true
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true
    if (i < 7) reserved[size - 1 - i][8] = true
  }

  // Version info (V7+)
  if (spec.version >= 7) {
    const vInfo = bchVersionInfo(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vInfo >>> i) & 1) === 1
      const row = Math.floor(i / 3)
      const col = size - 11 + (i % 3)
      setModule(row, col, bit)
      setModule(col, row, bit)
    }
  }

  // Place data bits zigzag
  const data = buildDataCodewords(bytes, spec)
  const interleaved = interleaveBlocks(data, spec)
  const bitStream: boolean[] = []
  for (const byte of interleaved) {
    for (let b = 7; b >= 0; b -= 1) {
      bitStream.push(((byte >>> b) & 1) === 1)
    }
  }

  let bitIdx = 0
  let up = true
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1
    for (let i = 0; i < size; i += 1) {
      const r = up ? size - 1 - i : i
      for (const c of [col, col - 1]) {
        if (reserved[r][c]) continue
        base[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx] : false
        bitIdx += 1
      }
    }
    up = !up
  }

  const writeFormatInfo = (grid: boolean[][], mask: number): void => {
    const fmt = bchFormatInfo(mask)
    const bit = (i: number): boolean => ((fmt >>> i) & 1) === 1
    for (let i = 0; i <= 5; i += 1) grid[8][i] = bit(i)
    grid[8][7] = bit(6)
    grid[8][8] = bit(7)
    grid[7][8] = bit(8)
    for (let i = 9; i <= 14; i += 1) grid[14 - i][8] = bit(i)

    for (let i = 0; i < 8; i += 1) grid[8][size - 1 - i] = bit(i)
    for (let i = 8; i < 15; i += 1) grid[size - 15 + i][8] = bit(i)
  }

  let bestGrid = base
  let bestPenalty = Number.POSITIVE_INFINITY

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : maskBit(mask, r, c) ? !val : val))
    )
    writeFormatInfo(candidate, mask)
    const penalty = evaluatePenalty(candidate)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestGrid = candidate
    }
  }

  return { version: spec.version, size, modules: bestGrid }
}

export function renderQrSvg(
  text: string,
  options: { quietZone?: number } = {}
): string {
  const quiet = Math.max(0, options.quietZone ?? 2)
  const matrix = encodeQrMatrix(text)
  const dim = matrix.size + quiet * 2
  const paths: string[] = []
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r][c]) {
        paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><path fill="currentColor" d="${paths.join('')}"/></svg>`
}
