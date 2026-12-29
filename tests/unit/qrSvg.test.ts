import { describe, expect, it } from 'vitest'
import { encodeQrMatrix, renderQrSvg } from '../../src/shared/qrSvg'

describe('qrSvg', () => {
  it('encodes short text and LAN pairing URLs into valid QR matrices with finder patterns', () => {
    const short = encodeQrMatrix('hello')
    expect(short.version).toBe(1)
    expect(short.size).toBe(21)

    const url = 'http://192.168.1.42:54321/#token=' + 'a'.repeat(43)
    const pairing = encodeQrMatrix(url)
    expect(pairing.version).toBeGreaterThanOrEqual(4)
    expect(pairing.size).toBe(17 + pairing.version * 4)

    // Verify 7x7 finder outer corners are dark in top-left, top-right, bottom-left.
    for (const [r, c] of [
      [0, 0],
      [0, pairing.size - 1],
      [pairing.size - 1, 0],
      [3, 3]
    ]) {
      expect(pairing.modules[r][c]).toBe(true)
    }

    const svg = renderQrSvg(url)
    expect(svg.startsWith('<svg ')).toBe(true)
    expect(svg).toContain('viewBox=')
    expect(svg).not.toContain('<image')
    expect(svg).not.toContain('192.168.')
    expect(svg).not.toContain('https://api.')
  })

  it('throws cleanly when payload exceeds Version 10-M capacity', () => {
    expect(() => encodeQrMatrix('x'.repeat(250))).toThrow(/capacity/i)
  })
})
