import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearToasts,
  DEFAULT_TOAST_DURATION_MS,
  dismissToast,
  getToasts,
  MAX_VISIBLE_TOASTS,
  pushToast,
  subscribeToasts
} from '../../src/renderer/src/lib/toast'

describe('toast store', () => {
  beforeEach(() => {
    clearToasts()
  })

  it('ignores empty or whitespace-only messages', () => {
    expect(pushToast('')).toBe(-1)
    expect(pushToast('   \n\t  ')).toBe(-1)
    expect(pushToast({ message: '   ', tone: 'success' })).toBe(-1)
    expect(getToasts()).toHaveLength(0)
  })

  it('uses tone-specific default durations and trims messages', () => {
    pushToast('  Plain info  ')
    pushToast({ message: 'Saved', tone: 'success' })
    pushToast({ message: 'Careful', tone: 'warning' })
    pushToast({ message: 'Failed', tone: 'danger' })

    const toasts = getToasts()
    expect(toasts).toHaveLength(4)
    expect(toasts[0]).toMatchObject({
      message: 'Plain info',
      tone: 'info',
      durationMs: DEFAULT_TOAST_DURATION_MS.info,
      revision: 0
    })
    expect(toasts[1]).toMatchObject({
      message: 'Saved',
      tone: 'success',
      durationMs: DEFAULT_TOAST_DURATION_MS.success
    })
    expect(toasts[2]).toMatchObject({
      message: 'Careful',
      tone: 'warning',
      durationMs: DEFAULT_TOAST_DURATION_MS.warning
    })
    expect(toasts[3]).toMatchObject({
      message: 'Failed',
      tone: 'danger',
      durationMs: DEFAULT_TOAST_DURATION_MS.danger
    })
  })

  it('deduplicates identical tone + message by bumping revision and moving to end', () => {
    const firstId = pushToast({ message: 'Committed', tone: 'success' })
    pushToast({ message: 'Other', tone: 'info' })
    const repeatedId = pushToast({ message: 'Committed', tone: 'success', durationMs: 5000 })

    expect(repeatedId).toBe(firstId)
    const toasts = getToasts()
    expect(toasts).toHaveLength(2)
    expect(toasts[0].message).toBe('Other')
    expect(toasts[1]).toMatchObject({
      id: firstId,
      message: 'Committed',
      tone: 'success',
      revision: 1,
      durationMs: 5000
    })
  })

  it('keeps at most MAX_VISIBLE_TOASTS by evicting oldest items', () => {
    for (let i = 1; i <= MAX_VISIBLE_TOASTS + 2; i += 1) {
      pushToast({ message: `Toast ${i}`, tone: 'info' })
    }
    expect(getToasts()).toHaveLength(MAX_VISIBLE_TOASTS)
    expect(getToasts().map((item) => item.message)).toEqual([
      'Toast 3',
      'Toast 4',
      'Toast 5',
      'Toast 6'
    ])
  })

  it('notifies subscribers, maintains stable snapshots, and supports dismiss/clear', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToasts(listener)

    const initialRef = getToasts()
    const id = pushToast({ message: 'Notice', tone: 'info' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(getToasts()).not.toBe(initialRef)
    expect(getToasts()).toBe(getToasts())

    dismissToast(999999)
    expect(listener).toHaveBeenCalledTimes(1)

    dismissToast(id)
    expect(getToasts()).toHaveLength(0)
    expect(listener).toHaveBeenCalledTimes(2)

    pushToast({ message: 'Another', tone: 'warning' })
    clearToasts()
    expect(getToasts()).toHaveLength(0)
    expect(listener).toHaveBeenCalledTimes(4)

    unsubscribe()
    pushToast({ message: 'After unsubscribe', tone: 'info' })
    expect(listener).toHaveBeenCalledTimes(4)
  })
})
