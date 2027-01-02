const COMBINING_MARK_RE = /\p{M}/u

/**
 * Clamp an index to [0, text.length] and advance past any split UTF-16
 * surrogate pair or trailing Unicode combining marks (including Thai vowels
 * and tone marks) so streaming reveals never render broken glyphs.
 */
export function advanceSafeIndex(text: string, targetIndex: number): number {
  const len = text.length
  if (len === 0 || targetIndex <= 0) {
    return 0
  }
  if (targetIndex >= len) {
    return len
  }

  let index = Math.floor(targetIndex)
  if (index >= len) {
    return len
  }

  // Do not split a UTF-16 surrogate pair.
  const prevCode = text.charCodeAt(index - 1)
  if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
    index += 1
  }

  // Advance past any combining marks attached to the previous base character.
  while (index < len) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < len) {
      const pair = text.slice(index, index + 2)
      if (!COMBINING_MARK_RE.test(pair)) {
        break
      }
      index += 2
      continue
    }
    if (!COMBINING_MARK_RE.test(text[index])) {
      break
    }
    index += 1
  }

  return Math.min(index, len)
}

/**
 * Adaptive 60fps progressive reveal length calculator. Small token streams
 * glide smoothly while large burst chunks catch up briskly without lagging.
 */
export function computeNextRevealLength(
  text: string,
  currentLen: number,
  dtMs: number
): number {
  const len = text.length
  if (currentLen >= len) {
    return len
  }
  const safeCurrent = Math.max(0, currentLen)
  const dt = Math.min(50, Math.max(8, Number.isFinite(dtMs) ? dtMs : 16))
  const backlog = len - safeCurrent
  const rate = Math.max(220, backlog * 8.5)
  const step = Math.max(2, Math.round((rate * dt) / 1000))
  return advanceSafeIndex(text, Math.min(len, safeCurrent + step))
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  document.body.removeChild(textarea)
  return copied
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand below.
  }
  return fallbackCopyText(text)
}
