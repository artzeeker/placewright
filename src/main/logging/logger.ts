import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'

const SENSITIVE_KEY_PATTERN = /token|secret|password|passwd|authorization|api[-_]?key|credential/i
const MAX_LOG_BYTES = 5 * 1024 * 1024

export function redactText(text: string): string {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+/gi, '$1 [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
}

function redactValue(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) {
    return '[redacted]'
  }

  if (typeof value === 'string') {
    return redactText(value)
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message),
      stack: value.stack ? redactText(value.stack) : undefined
    }
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item))
  }

  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [entryKey, entryValue] of Object.entries(value)) {
      result[entryKey] = redactValue(entryValue, entryKey)
    }
    return result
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
    const entry = {
      time: new Date().toISOString(),
      level,
      message: redactText(message),
      ...(context ? (redactValue(context) as Record<string, unknown>) : {})
    }

    if (!this.filePath) {
      return
    }

    try {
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
