import { describe, expect, it } from 'vitest'
import { advanceSafeIndex, computeNextRevealLength } from '../../src/renderer/src/lib/streamText'

describe('advanceSafeIndex', () => {
  it('clamps bounds cleanly', () => {
    expect(advanceSafeIndex('', 5)).toBe(0)
    expect(advanceSafeIndex('hello', -3)).toBe(0)
    expect(advanceSafeIndex('hello', 0)).toBe(0)
    expect(advanceSafeIndex('hello', 100)).toBe(5)
  })

  it('does not split Thai combining vowels or tone marks', () => {
    const sample = 'สวัสดีครับ น้ำแข็ง ที่นี่'
    // Verify cutting inside a cluster containing combining marks advances to the end of the cluster.
    const idxAfterBase = sample.indexOf('ว') + 1
    const safeIdx = advanceSafeIndex(sample, idxAfterBase)
    expect(safeIdx).toBeGreaterThan(idxAfterBase)
    // Next character after safe index should not be a combining mark.
    if (safeIdx < sample.length) {
      expect(/\p{M}/u.test(sample[safeIdx])).toBe(false)
    }

    // Check every index lands on a safe boundary with no dangling combining mark.
    for (let i = 1; i < sample.length; i += 1) {
      const next = advanceSafeIndex(sample, i)
      expect(next).toBeGreaterThanOrEqual(i)
      expect(next).toBeLessThanOrEqual(sample.length)
      if (next < sample.length) {
        expect(/\p{M}/u.test(sample[next])).toBe(false)
      }
    }
  })

  it('does not split UTF-16 emoji surrogate pairs', () => {
    const sample = 'hi 🚀 ok'
    const highSurrogateIdx = sample.indexOf('\ud83d')
    expect(highSurrogateIdx).toBeGreaterThan(0)
    // Trying to slice between the high and low surrogate should advance past the pair.
    expect(advanceSafeIndex(sample, highSurrogateIdx + 1)).toBe(highSurrogateIdx + 2)
  })
})

describe('computeNextRevealLength', () => {
  it('converges monotonically for a short 10-character burst', () => {
    const text = '0123456789'
    let len = 0
    let steps = 0
    while (len < text.length && steps < 20) {
      const next = computeNextRevealLength(text, len, 16)
      expect(next).toBeGreaterThan(len)
      expect(next).toBeLessThanOrEqual(text.length)
      len = next
      steps += 1
    }
    expect(len).toBe(text.length)
  })

  it('converges monotonically and briskly for a long 2000-character burst', () => {
    const text = 'a'.repeat(2000)
    let len = 0
    let steps = 0
    while (len < text.length && steps < 120) {
      const next = computeNextRevealLength(text, len, 16)
      expect(next).toBeGreaterThan(len)
      expect(next).toBeLessThanOrEqual(text.length)
      len = next
      steps += 1
    }
    expect(len).toBe(text.length)
    expect(steps).toBeLessThan(60)
  })

  it('returns text length when already caught up', () => {
    expect(computeNextRevealLength('done', 4, 16)).toBe(4)
    expect(computeNextRevealLength('done', 10, 16)).toBe(4)
  })
})
