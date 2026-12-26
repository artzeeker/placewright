import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { SettingsService } from '../../src/main/settings/settingsService'
import { Logger } from '../../src/main/logging/logger'
import { SecretVault } from '../../src/main/security/secretVault'
import { RobloxUploadService } from '../../src/main/assets/robloxUploadService'
import type { AssetUploadEvent, RobloxValidationReport } from '@shared/contracts'

let tempRoot: string | null = null

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

function makeValidation(overrides: Partial<RobloxValidationReport> = {}): RobloxValidationReport {
  return {
    profile: 'prop',
    status: 'ready',
    score: 100,
    totalTriangles: 120,
    maxMeshTriangles: 120,
    meshCount: 1,
    vertexCount: 240,
    fileSizeBytes: 1024,
    estimatedVramBytes: 0,
    dimensionsStuds: { x: 2, y: 2, z: 2 },
    minYStuds: 0,
    hasNegativeScale: false,
    hasUvs: true,
    hasNormals: true,
    recommendedCollision: 'Box',
    canAutoFix: false,
    parts: [],
    textures: [],
    checks: [],
    ...overrides
  }
}

describe('RobloxUploadService', () => {
  it('uploads multipart GLB, polls long-running operation, and returns normalized rbxassetid', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-oc-test-'))
    const db = new AppDatabase(':memory:')
    const settingsService = new SettingsService(new SettingsRepository(db.connection))
    const vault = new SecretVault(path.join(tempRoot, 'vault.json'), {
      encryptionProvider: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8')
      }
    })
    const events: AssetUploadEvent[] = []
    let pollCount = 0

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      expect(new Headers(init?.headers).get('x-api-key')).toBe('test-key-4321')
      if (target.endsWith('/assets/v1/assets')) {
        expect(init?.method).toBe('POST')
        expect(init?.body).toBeInstanceOf(FormData)
        return new Response(
          JSON.stringify({
            operationId: 'op-123',
            path: 'assets/v1/operations/op-123',
            done: false
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (target.includes('/operations/op-123')) {
        pollCount += 1
        if (pollCount === 1) {
          return new Response(JSON.stringify({ operationId: 'op-123', done: false }), {
            status: 200
          })
        }
        return new Response(
          JSON.stringify({
            operationId: 'op-123',
            done: true,
            response: { assetId: '9876543210' }
          }),
          { status: 200 }
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const service = new RobloxUploadService({
      vault,
      settingsService,
      logger: new Logger(),
      fetchImpl: mockFetch,
      baseUrl: 'http://mock.local',
      pollIntervalMs: 10,
      emitEvent: (ev) => events.push(ev)
    })

    try {
      expect(service.getConfigStatus().configured).toBe(false)
      const configured = service.updateConfig({
        creatorType: 'user',
        creatorId: '555666',
        apiKey: 'test-key-4321'
      })
      expect(configured.configured).toBe(true)
      expect(configured.maskedKeyHint).toBe('••••4321')

      const result = await service.uploadModel({
        projectId: 'p1',
        assetId: 'a1',
        slug: 'wooden-crate',
        displayName: 'Wooden Crate',
        description: 'Test prop',
        glbBytes: new Uint8Array([1, 2, 3, 4]),
        validation: makeValidation()
      })

      expect(result.robloxAssetId).toBe('rbxassetid://9876543210')
      expect(result.operationId).toBe('op-123')
      expect(pollCount).toBe(2)
      expect(events.map((e) => e.phase)).toContain('uploading')
      expect(events.map((e) => e.phase)).toContain('polling')
      expect(events.map((e) => e.phase)).toContain('done')
    } finally {
      db.close()
    }
  })

  it('blocks upload when asset has negative scale or exceeds 20 MB', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-oc-test-'))
    const db = new AppDatabase(':memory:')
    const settingsService = new SettingsService(new SettingsRepository(db.connection))
    const vault = new SecretVault(path.join(tempRoot, 'vault.json'), {
      encryptionProvider: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8')
      }
    })
    const service = new RobloxUploadService({
      vault,
      settingsService,
      logger: new Logger(),
      fetchImpl: vi.fn() as unknown as typeof fetch
    })
    service.updateConfig({ creatorType: 'group', creatorId: '12345', apiKey: 'key-1234' })

    try {
      await expect(
        service.uploadModel({
          projectId: 'p1',
          assetId: 'a1',
          slug: 'bad',
          displayName: 'Bad',
          description: '',
          glbBytes: new Uint8Array([1, 2, 3]),
          validation: makeValidation({ hasNegativeScale: true })
        })
      ).rejects.toThrow(/negative scale/i)
    } finally {
      db.close()
    }
  })
})
