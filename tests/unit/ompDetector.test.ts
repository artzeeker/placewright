import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OmpDetector } from '../../src/main/agents/ompDetector'

function touch(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '')
}

describe('OmpDetector', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-omp-detector-test-'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('reports not-found when omp is not installed', async () => {
    const localAppData = path.join(tempRoot, 'empty-local')
    mkdirSync(localAppData)
    const detector = new OmpDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => null
    })

    const result = await detector.detect('')

    expect(result).toMatchObject({
      id: 'omp',
      name: 'omp',
      status: 'not-found',
      source: 'none',
      commandPath: null,
      version: null
    })
    expect(result.message).toMatch(/omp was not found/i)
  })

  it('finds omp on PATH', async () => {
    const binDir = path.join(tempRoot, 'bin')
    const launcher = path.join(binDir, 'omp.exe')
    touch(launcher)
    const versionProbe = vi.fn(async () => 'omp/19.8.12')

    const detector = new OmpDetector({
      env: { Path: binDir, LOCALAPPDATA: path.join(tempRoot, 'empty-local') },
      platform: 'win32',
      versionProbe
    })

    const result = await detector.detect('')

    expect(result).toMatchObject({
      status: 'ready',
      source: 'path',
      commandPath: path.resolve(launcher),
      version: '19.8.12'
    })
    expect(versionProbe).toHaveBeenCalledWith(path.resolve(launcher))
  })

  it('falls back to the default per-user omp install location', async () => {
    const localAppData = path.join(tempRoot, 'LocalAppData')
    const expected = path.join(localAppData, 'omp', 'omp.exe')
    touch(expected)

    const detector = new OmpDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => 'omp/19.8.12'
    })

    const result = await detector.detect('')

    expect(result).toMatchObject({
      status: 'ready',
      source: 'default',
      commandPath: path.resolve(expected),
      version: '19.8.12'
    })
  })

  it('accepts a direct launcher or install folder as the override', async () => {
    const localAppData = path.join(tempRoot, 'LocalAppData')
    const installDir = path.join(localAppData, 'omp')
    const expected = path.join(installDir, 'omp.exe')
    touch(expected)
    const detector = new OmpDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => 'omp/19.8.12'
    })

    const fromFolder = await detector.detect(installDir)
    expect(fromFolder).toMatchObject({
      status: 'ready',
      source: 'override',
      commandPath: path.resolve(expected)
    })

    const fromFile = await detector.detect(expected)
    expect(fromFile).toMatchObject({
      status: 'ready',
      source: 'override',
      commandPath: path.resolve(expected)
    })
  })

  it('expands environment variables in the override path', async () => {
    const localAppData = path.join(tempRoot, 'LocalAppData')
    touch(path.join(localAppData, 'omp', 'omp.exe'))
    const detector = new OmpDetector({
      env: { LOCALAPPDATA: localAppData, PATH: '' },
      platform: 'win32',
      versionProbe: async () => 'omp/19.8.12'
    })

    const result = await detector.detect('%LOCALAPPDATA%\\omp')
    expect(result.status).toBe('ready')
    expect(result.source).toBe('override')
  })

  it('returns invalid for a missing custom path and error for a failed version probe', async () => {
    const detector = new OmpDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => 'omp/19.8.12'
    })
    const invalid = await detector.detect(path.join(tempRoot, 'missing'))
    expect(invalid.status).toBe('invalid')
    expect(invalid.message).toMatch(/No omp launcher was found/i)

    const launcher = path.join(tempRoot, 'broken', 'omp.exe')
    touch(launcher)
    const brokenDetector = new OmpDetector({
      env: { LOCALAPPDATA: path.join(tempRoot, 'local'), PATH: '' },
      platform: 'win32',
      versionProbe: async () => null
    })
    const broken = await brokenDetector.detect(launcher)
    expect(broken.status).toBe('error')
    expect(broken.version).toBeNull()
  })
})
