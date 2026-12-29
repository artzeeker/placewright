import { describe, expect, it } from 'vitest'
import {
  computeCoverCropRect,
  estimateLuminanceContrastFromPixels
} from '../../src/renderer/src/lib/thumbnailCanvas'

describe('thumbnailCanvas', () => {
  it('computes clamped cover crop rectangles without blank margins', () => {
    const wideToSquare = computeCoverCropRect(1600, 900, 512, 512, 1, 0, 0)
    expect(wideToSquare.sh).toBeCloseTo(900)
    expect(wideToSquare.sw).toBeCloseTo(900)
    expect(wideToSquare.sx).toBeCloseTo(350)
    expect(wideToSquare.sy).toBeCloseTo(0)

    const tallToWide = computeCoverCropRect(600, 1200, 1920, 1080, 1, 0, 0)
    expect(tallToWide.sw).toBeCloseTo(600)
    expect(tallToWide.sh).toBeCloseTo((600 * 1080) / 1920)
    expect(tallToWide.sx).toBeCloseTo(0)

    // Extreme pan and zoom remain strictly inside source bounds.
    const extreme = computeCoverCropRect(1000, 1000, 512, 512, 99, 5, -5)
    expect(extreme.sw).toBeCloseTo(250)
    expect(extreme.sh).toBeCloseTo(250)
    expect(extreme.sx).toBeCloseTo(750)
    expect(extreme.sy).toBeCloseTo(0)
    expect(extreme.sx + extreme.sw).toBeLessThanOrEqual(1000)
    expect(extreme.sy + extreme.sh).toBeLessThanOrEqual(1000)
  })

  it('estimates luminance contrast ratings from RGBA pixel arrays', () => {
    const flatGray = new Uint8ClampedArray(16 * 4)
    for (let i = 0; i < 16; i += 1) {
      flatGray[i * 4] = 128
      flatGray[i * 4 + 1] = 128
      flatGray[i * 4 + 2] = 128
      flatGray[i * 4 + 3] = 255
    }
    expect(estimateLuminanceContrastFromPixels(flatGray).rating).toBe('low')

    const highContrast = new Uint8ClampedArray(16 * 4)
    for (let i = 0; i < 16; i += 1) {
      const v = i % 2 === 0 ? 10 : 245
      highContrast[i * 4] = v
      highContrast[i * 4 + 1] = v
      highContrast[i * 4 + 2] = v
      highContrast[i * 4 + 3] = 255
    }
    expect(estimateLuminanceContrastFromPixels(highContrast).rating).toBe('strong')

    const dark = new Uint8ClampedArray(16 * 4).fill(10)
    for (let i = 3; i < dark.length; i += 4) dark[i] = 255
    expect(estimateLuminanceContrastFromPixels(dark).message).toMatch(/dark/i)
  })
})
