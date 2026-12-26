import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'

const SENSITIVE_KEY_PATTERN = /token|secret|password|passwd|authorization|api[-_]?key|credential/i
const MAX_LOG_BYTES = 5 * 1024 * 1024

export function redactText(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted-key]')
    .replace(/_\|WARNING:-DO-NOT-SHARE-THIS[^\s"'`]+/g, '[redacted-cookie]')
    .replace(
      /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{12,}\b/g,
      '[redacted-token]'
    )
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-aws-key]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-google-key]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s]+)@/gi, '$1[redacted]@')
    .replace(
      /\b(api[_-]?key|x-api-key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|roblosecurity)\b(['"]?)(\s*[:=]\s*)(['"]?)[^\s'",;}{]+/gi,
      (
        _match,
        key: string,
        keyQuote: string,
        separator: string,
        valueQuote: string
      ) => `${key}${keyQuote}${separator}${valueQuote}[redacted]`
    )
}

function redactValue(
  value: unknown,
  seen: WeakSet<object>,
  key?: string
): unknown {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) {
    return '[redacted]'
  }

  if (typeof value === 'string') {
    return redactText(value)
  }

  if (value instanceof Error) {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    try {
      return {
        name: value.name,
        message: redactText(value.message),
        stack: value.stack ? redactText(value.stack) : undefined
      }
    } finally {
      seen.delete(value)
    }
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    try {
      return value.map((item) => redactValue(item, seen))
    } finally {
      seen.delete(value)
    }
  }

  if (value && typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    try {
      const result: Record<string, unknown> = {}
      for (const [entryKey, entryValue] of Object.entries(value)) {
        result[entryKey] = redactValue(entryValue, seen, entryKey)
      }
      return result
    } finally {
      seen.delete(value)
    }
  }

  return value
}

export class Logger {
  constructor(private readonly filePath?: string) {
    if (filePath) {
      mkdirSync(path.dirname(filePath), { recursive: true })
    }
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.write('debug', message, context)
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.write('info', message, context)
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.write('warn', message, context)
  }

  error(message: string, error?: unknown, context?: Record<string, unknown>): void {
    this.write('error', message, {
      ...context,
      ...(error !== undefined ? { error } : {})
    })
  }

  private write(level: string, message: string, context?: Record<string, unknown>): void {
    try {
      const entry = {
        time: new Date().toISOString(),
        level,
        message: redactText(message),
        ...(context
          ? (redactValue(context, new WeakSet<object>()) as Record<string, unknown>)
          : {})
      }

      if (!this.filePath) {
        return
      }

      this.rotateIfNeeded()
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8')
    } catch {
      // Logging must never crash the desktop app.
    }
  }

  private rotateIfNeeded(): void {
    if (!this.filePath || !existsSync(this.filePath)) {
      return
    }
    if (statSync(this.filePath).size > MAX_LOG_BYTES) {
      renameSync(this.filePath, `${this.filePath}.1`)
    }
  }
}
