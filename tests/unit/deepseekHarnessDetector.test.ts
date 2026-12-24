import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeepSeekHarnessDetector } from '../../src/main/agents/deepseekHarnessDetector'

function touch(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '')
}

describe('DeepSeekHarnessDetector', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-detector-test-'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('reports not-found when no launcher exists', async () => {
    const localAppData = path.join(tempRoot, 'empty-local')
    mkdirSync(localAppData)
    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => null
    })

    const result = await detector.detect('')

    expect(result.status).toBe('not-found')
    expect(result.source).toBe('none')
    expect(result.commandPath).toBeNull()
    expect(result.message).toMatch(/not found/i)
    expect(result.id).toBe('deepseek-harness')
  })

  it('finds dsh on PATH using Windows environment casing', async () => {
    const binDir = path.join(tempRoot, 'bin')
    const launcher = path.join(binDir, 'dsh.cmd')
    touch(launcher)
    const versionProbe = vi.fn(async () => '0.3.0-rc.5')

    const detector = new DeepSeekHarnessDetector({
      env: { Path: binDir, LOCALAPPDATA: path.join(tempRoot, 'local-empty') },
      platform: 'win32',
      versionProbe
    })

    const result = await detector.detect('')

    expect(result.status).toBe('ready')
    expect(result.source).toBe('path')
    expect(result.commandPath).toBe(path.resolve(launcher))
    expect(result.version).toBe('0.3.0-rc.5')
    expect(versionProbe).toHaveBeenCalledWith(path.resolve(launcher))
  })

  it('falls back to the default per-user install location', async () => {
    const localAppData = path.join(tempRoot, 'LocalAppData')
    const expected = path.join(
      localAppData,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'cli',
      'bin',
      'dsh.cmd'
    )
    touch(expected)

    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => '0.3.0-rc.5'
    })

    const result = await detector.detect('')

    expect(result.status).toBe('ready')
    expect(result.source).toBe('default')
    expect(result.commandPath).toBe(path.resolve(expected))
  })

  it('accepts an install folder as the custom override', async () => {
    const localAppData = path.join(tempRoot, 'LocalAppData')
    const installDir = path.join(localAppData, 'Programs', 'DeepSeek Harness')
    const expected = path.join(installDir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
    touch(expected)

    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => '0.3.0'
    })

    const result = await detector.detect('%LOCALAPPDATA%\\Programs\\DeepSeek Harness')

    expect(result.status).toBe('ready')
    expect(result.source).toBe('override')
    expect(result.commandPath).toBe(path.resolve(expected))
  })

  it('accepts a direct launcher file as the custom override', async () => {
    const launcher = path.join(tempRoot, 'custom', 'dsh.cmd')
    touch(launcher)

    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => '9.9.9'
    })

    const result = await detector.detect(launcher)

    expect(result.status).toBe('ready')
    expect(result.source).toBe('override')
    expect(result.version).toBe('9.9.9')
  })

  it('returns invalid for a custom path that does not contain a launcher', async () => {
    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => '0.3.0'
    })

    const result = await detector.detect(path.join(tempRoot, 'missing-install'))

    expect(result.status).toBe('invalid')
    expect(result.source).toBe('override')
    expect(result.version).toBeNull()
    expect(result.message).toMatch(/no deepseek harness launcher/i)
  })

  it('reports an error when the launcher exists but version probing fails', async () => {
    const launcher = path.join(tempRoot, 'broken', 'dsh.cmd')
    touch(launcher)

    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => null
    })

    const result = await detector.detect(launcher)

    expect(result.status).toBe('error')
    expect(result.version).toBeNull()
    expect(result.message).toMatch(/could not read its version/i)
  })

  it('rejects UNC override paths', async () => {
    const detector = new DeepSeekHarnessDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => '1.0.0'
    })

    for (const unc of ['\\\\server\\share\\dsh.cmd', '//server/share/dsh.cmd']) {
      const result = await detector.detect(unc)
      expect(result.status).toBe('invalid')
      expect(result.source).toBe('override')
      expect(result.version).toBeNull()
    }
  })

  it('ignores extensionless POSIX launchers and relative PATH entries on Windows', async () => {
    const binDir = path.join(tempRoot, 'bare-bin')
    mkdirSync(binDir, { recursive: true })
    touch(path.join(binDir, 'dsh'))

    const detector = new DeepSeekHarnessDetector({
      env: {
        LOCALAPPDATA: path.join(tempRoot, 'local'),
        PATH: `.${path.delimiter}${binDir}`
      },
      platform: 'win32',
      versionProbe: async () => '1.0.0'
    })

    const result = await detector.detect('')
    expect(result.status).toBe('not-found')
  })

  it.skipIf(process.platform !== 'win32')(
    'strips ELECTRON_RUN_AS_NODE from the default version probe environment',
    async () => {
      const launcher = path.join(tempRoot, 'probe', 'dsh.cmd')
      mkdirSync(path.dirname(launcher), { recursive: true })
      writeFileSync(
        launcher,
        '@echo off\r\nif defined ELECTRON_RUN_AS_NODE (echo leaked) else (echo 0.9.0)\r\n'
      )

      const detector = new DeepSeekHarnessDetector({
        env: {
          ...process.env,
          LOCALAPPDATA: path.join(tempRoot, 'local'),
          ELECTRON_RUN_AS_NODE: '1'
        },
        platform: 'win32'
      })

      const result = await detector.detect(launcher)
      expect(result.status).toBe('ready')
      expect(result.version).toBe('0.9.0')
    }
  )
})
