import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Logger, redactText } from '../../src/main/logging/logger'

describe('redactText', () => {
  it('redacts Bearer and Basic authorization values including base64 padding', () => {
    const bearer = redactText('Authorization: Bearer abcDEF123==')
    expect(bearer).toContain('Bearer [redacted]')
    expect(bearer).not.toContain('abcDEF123')

    const basic = redactText('Authorization: Basic dXNlcjpwYXNzd29yZA==')
    expect(basic).toContain('Basic [redacted]')
    expect(basic).not.toContain('dXNlcjpwYXNzd29yZA==')
  })

  it('redacts API tokens, Roblox cookies, AWS keys, and Google keys', () => {
    const samples = [
      ['sk-1234567890abcdef', '1234567890abcdef'],
      [
        '_|WARNING:-DO-NOT-SHARE-THIS.--Shut-up-and-give-it-to-me-It-is-Only-for-Roblox-ABC123',
        'ROBLOX-ABC123'
      ],
      ['ghp_abcdefghijklmnopqrstuvwxyz012345', 'abcdefghijklmnopqrstuvwxyz012345'],
      ['github_pat_11ABCDEFG_abcdefghijklmnop', '11ABCDEFG_abcdefghijklmnop'],
      ['AKIAIOSFODNN7EXAMPLE', 'IOSFODNN7EXAMPLE'],
      ['AIzaSyD-1234567890abcdefghijk', '1234567890abcdefghijk']
    ]

    for (const [secret, fragment] of samples) {
      const redacted = redactText(`value ${secret} end`)
      expect(redacted).not.toContain(fragment)
      expect(redacted).toContain('[redacted')
    }
  })

  it('redacts URL credentials and generic sensitive key/value pairs', () => {
    const url = redactText('clone https://user:supersecret@github.com/org/repo.git')
    expect(url).toBe('clone https://[redacted]@github.com/org/repo.git')
    expect(url).not.toContain('supersecret')

    for (const [input, secret] of [
      ['password=hunter2', 'hunter2'],
      ['api_key: "abc123"', 'abc123'],
      ['{"password":"secret-value"}', 'secret-value'],
      ['auth_token=xyz789', 'xyz789'],
      ['client_secret=shhh', 'shhh'],
      ['passwd=12345', '12345'],
      ['roblosecurity=cookievalue', 'cookievalue']
    ] as const) {
      const redacted = redactText(input)
      expect(redacted).not.toContain(secret)
      expect(redacted).toContain('[redacted]')
    }
  })
})

describe('Logger', () => {
  let tempRoot: string
  let logPath: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-logger-test-'))
    logPath = path.join(tempRoot, 'app.log')
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('serializes circular context and errors without crashing', () => {
    const logger = new Logger(logPath)
    const context: Record<string, unknown> = { safe: 'ok' }
    context.self = context
    context.nested = { parent: context }

    const loop: unknown[] = []
    loop.push(loop)
    const error = new Error('failed with sk-1234567890abcdef')
    ;(error as Error & { self?: unknown }).self = error

    expect(() => logger.info('circular', context)).not.toThrow()
    expect(() => logger.error('broken', error, { loop })).not.toThrow()

    const lines = readFileSync(logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    expect(lines).toHaveLength(2)
    expect(lines[0].self).toBe('[Circular]')
    expect((lines[0].nested as { parent: unknown }).parent).toBe('[Circular]')
    expect((lines[1].loop as unknown[])[0]).toBe('[Circular]')
    const loggedError = lines[1].error as { message: string }
    expect(loggedError.message).not.toContain('sk-1234567890abcdef')
    expect(loggedError.message).toContain('[redacted-key]')
  })

  it('swallows unserializable context values instead of throwing', () => {
    const logger = new Logger(logPath)
    expect(() => logger.info('bigint', { value: 1n })).not.toThrow()
    const exists = (() => {
      try {
        readFileSync(logPath, 'utf8')
        return true
      } catch {
        return false
      }
    })()
    expect(exists).toBe(false)
  })

  it('redacts sensitive context keys and string values', () => {
    const logger = new Logger(logPath)
    logger.info('secret message', {
      password: 'hunter2',
      nested: { authorization: 'Bearer abc123' },
      text: 'token sk-1234567890abcdef'
    })

    const text = readFileSync(logPath, 'utf8')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('abc123')
    expect(text).not.toContain('sk-1234567890abcdef')
    expect(text).toContain('[redacted]')
  })
})
