import { describe, expect, it, vi } from 'vitest'
import {
  CreatorStoreService,
  isAllowedThumbnailUrl
} from '../../src/main/studio/creatorStoreService'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
])

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('CreatorStoreService', () => {
  it('validates allowed Roblox CDN thumbnail URLs', () => {
    expect(isAllowedThumbnailUrl('https://tr.rbxcdn.com/abc/150/150/Image/Png')).toBe(true)
    expect(isAllowedThumbnailUrl('http://tr.rbxcdn.com/insecure.png')).toBe(false)
    expect(isAllowedThumbnailUrl('https://evil.example/rbxcdn.com.png')).toBe(false)
  })

  it('searches free items, proxies valid thumbnails, filters paid items, and caches results', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/marketplace/10')) {
        return makeJsonResponse({
          totalResults: 2,
          data: [{ id: 101 }, { id: 202 }]
        })
      }
      if (url.includes('/items/details')) {
        return makeJsonResponse({
          data: [
            {
              asset: { id: 101, name: 'Free Tree', typeId: 10, hasScripts: false },
              creator: { id: 1, name: 'Builder', isVerifiedCreator: true },
              voting: { upVotes: 42, downVotes: 1 }
            },
            {
              asset: { id: 202, name: 'Paid Pack', typeId: 10, hasScripts: true },
              fiatProduct: { purchasePrice: { quantity: { significand: 499 } } }
            }
          ]
        })
      }
      if (url.includes('thumbnails.roblox.com')) {
        return makeJsonResponse({
          data: [{ targetId: 101, imageUrl: 'https://tr.rbxcdn.com/tree.png' }]
        })
      }
      if (url.includes('tr.rbxcdn.com/tree.png')) {
        return new Response(VALID_PNG, { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const insertAssetIntoStudio = vi.fn()
    const service = new CreatorStoreService({
      studioService: { insertAssetIntoStudio },
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    const first = await service.search({ query: 'tree', category: 'models', page: 0, limit: 12 })
    expect(first.items).toHaveLength(1)
    expect(first.items[0].assetId).toBe('101')
    expect(first.items[0].thumbnailDataUrl?.startsWith('data:image/png;base64,')).toBe(true)

    const callsAfterFirst = fetchMock.mock.calls.length
    const second = await service.search({ query: 'tree', category: 'models', page: 0, limit: 12 })
    expect(second.items[0].assetId).toBe('101')
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst)
  })

  it('handles HTTP 429 rate limits and offline failures gracefully', async () => {
    const rateLimitedService = new CreatorStoreService({
      studioService: { insertAssetIntoStudio: vi.fn() },
      fetchImpl: (async () => new Response('rate limit', { status: 429 })) as typeof fetch
    })
    const limited = await rateLimitedService.search({ query: 'car', category: 'models' })
    expect(limited.rateLimited).toBe(true)
    expect(limited.items).toEqual([])

    const offlineService = new CreatorStoreService({
      studioService: { insertAssetIntoStudio: vi.fn() },
      fetchImpl: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch
    })
    const offline = await offlineService.search({ query: 'car', category: 'models' })
    expect(offline.items).toEqual([])
    expect(offline.warning).toMatch(/offline|timed out/i)
  })

  it('scans XML payloads during inspectAsset and enforces safety acknowledgement on insert', async () => {
    const rbxmx = `<roblox version="4"><Item class="Script"><Properties><string name="Name">Bad</string><ProtectedString name="Source"><![CDATA[require(55555555)]]></ProtectedString></Properties></Item></roblox>`
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/items/details')) {
        return makeJsonResponse({
          data: [
            {
              asset: { id: 777, name: 'Sus Door', typeId: 10, hasScripts: true },
              creator: { id: 9, name: 'Anon', isVerifiedCreator: false }
            }
          ]
        })
      }
      if (url.includes('assetdelivery.roblox.com')) {
        return new Response(rbxmx, { status: 200 })
      }
      return new Response('', { status: 404 })
    })

    const insertAssetIntoStudio = vi.fn(async () => ({
      inserted: true,
      studioId: 's1',
      studioName: 'Place',
      parentPath: 'game.Workspace',
      robloxAssetId: 'rbxassetid://777',
      presetApplied: false,
      message: 'Inserted.'
    }))

    const service = new CreatorStoreService({
      studioService: { insertAssetIntoStudio },
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    const inspected = await service.inspectAsset('777')
    expect(inspected.safety.badge).toBe('risky')
    expect(inspected.safety.findings[0]?.ruleId).toBe('external-require')

    await expect(
      service.insertIntoStudio({
        projectId: 'p1',
        studioId: 's1',
        assetId: '777',
        assetName: 'Sus Door',
        category: 'models',
        safetyBadge: 'risky',
        safetyAcknowledged: false
      })
    ).rejects.toThrow(/acknowledgement/i)
    expect(insertAssetIntoStudio).not.toHaveBeenCalled()

    const inserted = await service.insertIntoStudio({
      projectId: 'p1',
      studioId: 's1',
      assetId: '777',
      assetName: 'Sus Door',
      category: 'models',
      safetyBadge: 'risky',
      safetyAcknowledged: true
    })
    expect(inserted.inserted).toBe(true)
    expect(insertAssetIntoStudio).toHaveBeenCalledTimes(1)
  })
})
