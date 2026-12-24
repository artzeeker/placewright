import { describe, expect, it } from 'vitest'
import {
  buildCommandInvocation,
  captureCommand,
  quoteForCmd
} from '../../src/main/process/command'

describe('command quoting', () => {
  it('quotes whitespace and shell metacharacters including =, comma, and semicolon', () => {
    expect(quoteForCmd('')).toBe('""')
    expect(quoteForCmd('plain')).toBe('plain')
    expect(quoteForCmd('a=b')).toBe('"a=b"')
    expect(quoteForCmd('a,b')).toBe('"a,b"')
    expect(quoteForCmd('a;b')).toBe('"a;b"')
    expect(quoteForCmd('a b')).toBe('"a b"')
    expect(quoteForCmd('a&b')).toBe('"a&b"')
    expect(quoteForCmd('C:\\path with spaces\\file.txt')).toBe(
      '"C:\\path with spaces\\file.txt"'
    )
  })

  it('rejects expansion, quoting, newline, NUL, and trailing backslash arguments', () => {
    for (const invalid of [
      'a\0b',
      'a"b',
      'a\rb',
      'a\nb',
      '%PATH%',
      'a!b',
      'C:\\dir\\'
    ]) {
      expect(() => quoteForCmd(invalid)).toThrow()
    }
    expect(quoteForCmd('C:\\dir\\file.txt')).toBe('C:\\dir\\file.txt')
  })
})

describe.skipIf(process.platform !== 'win32')('Windows batch command invocation', () => {
  it('launches .cmd and .bat files through cmd.exe with quoted outer form', () => {
    for (const commandPath of [
      'C:\\tools\\dsh.cmd',
      'C:\\Program Files\\Agent\\dsh.bat'
    ]) {
      const invocation = buildCommandInvocation(commandPath, ['--version', 'a b'])
      expect(invocation.file.toLowerCase()).toMatch(/cmd\.exe$/)
      expect(invocation.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
      expect(invocation.args[3]).toBe(
        `""${commandPath}" --version "a b""`
      )
      expect(invocation.windowsVerbatimArguments).toBe(true)
    }
  })

  it('rejects %VAR%, !, quotes, newlines, and NUL in batch command paths', () => {
    for (const commandPath of [
      'C:\\tools\\%PATH%\\dsh.cmd',
      'C:\\tools\\!x\\dsh.cmd',
      'C:\\tools\\"x\\dsh.cmd',
      'C:\\tools\\a\rb.cmd',
      'C:\\tools\\a\nb.cmd',
      'C:\\tools\\a\0b.cmd'
    ]) {
      expect(() => buildCommandInvocation(commandPath, [])).toThrow(
        /unsupported character in command path/i
      )
    }
  })

  it('falls back to SystemRoot cmd.exe when ComSpec looks suspicious', () => {
    const original = process.env.ComSpec
    try {
      process.env.ComSpec = 'C:\\evil\\%COMSPEC%.exe'
      const invocation = buildCommandInvocation('C:\\tools\\dsh.cmd', [])
      expect(invocation.file).toBe(
        `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\cmd.exe`
      )
    } finally {
      if (original === undefined) {
        delete process.env.ComSpec
      } else {
        process.env.ComSpec = original
      }
    }
  })
})

describe('captureCommand', () => {
  it('keeps the most recent 32768 characters of output', async () => {
    const result = await captureCommand(
      process.execPath,
      ['-e', 'process.stdout.write("a".repeat(40000))'],
      { timeoutMs: 10_000 }
    )
    expect(result.error).toBeNull()
    expect(result.code).toBe(0)
    expect(result.stdout).toHaveLength(32768)
  })

  it('resolves with a timeout error and kills the child process', async () => {
    const result = await captureCommand(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { timeoutMs: 200 }
    )
    expect(result.error?.message).toMatch(/timed out after 200ms/i)
    expect(result.code).toBeNull()
  })
})
