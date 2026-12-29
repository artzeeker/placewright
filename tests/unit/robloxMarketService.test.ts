import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { MarketRepository } from '../../src/main/database/marketRepository'
import {
  RobloxMarketService,
  applySnapshotDeltas,
  computeGenreSummaries
} from '../../src/main/market/robloxMarketService'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
])

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('RobloxMarketService', () => {
  let db: AppDatabase
  let repo: MarketRepository

  beforeEach(() => {
    db = new AppDatabase(':memory:')
    repo = new MarketRepository(db.connection)
  })

  afterEach(() => {
    db.close()
  })

  it('computes genre summaries and snapshot deltas accurately', () => {
    const entries = applySnapshotDeltas(
      [
        {
          rank: 1,
          universeId: '1',
          placeId: '11',
          name: 'A',
          creatorName: 'C',
          genre: 'Simulator',
          playing: 3000,
          visits: 10,
          upVotes: 90,
          downVotes: 10,
          thumbnailUrl: null
        },
        {
          rank: 2,
          universeId: '2',
          placeId: '22',
          name: 'B',
          creatorName: 'D',
          genre: 'Simulator',
          playing: 1000,
          visits: 10,
          upVotes: 80,
          downVotes: 20,
          thumbnailUrl: null
        }
      ],
      [
        {
          rank: 3,
          universeId: '1',
          placeId: '11',
          name: 'A',
          creatorName: 'C',
          genre: 'Simulator',
          playing: 2000,
          visits: 5,
          upVotes: 50,
          downVotes: 10,
          thumbnailUrl: null
        }
      ]
    )

    expect(entries[0]?.playingDelta).toBe(1000)
    expect(entries[0]?.rankDelta).toBe(2)
    expect(entries[0]?.likeRatio).toBe(90)

    const genres = computeGenreSummaries(entries)
    expect(genres[0]).toMatchObject({
      genre: 'Simulator',
      gameCount: 2,
      sharePercent: 100,
      totalPlaying: 4000,
      medianPlaying: 2000,
      avgLikeRatio: 85
    })
  })

  it('fetches live public charts, caches for 6h, proxies .rbxcdn icons, and falls back offline', async () => {
    let failNext = false
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (failNext) throw new TypeError('offline')
      const url = String(input)
      if (url.includes('explore-api/v1/get-sorts')) {
        return jsonResp({ sorts: [{ sortId: 'top-playing-now' }] })
      }
      if (url.includes('explore-api/v1/get-sort-content')) {
        return jsonResp({ games: [{ universeId: 111 }, { universeId: 222 }] })
      }
      if (url.includes('games.roblox.com/v1/games?')) {
        return jsonResp({
          data: [
            { id: 111, rootPlaceId: 1, name: 'Top One', creator: { name: 'Studio1' }, genre_l1: 'Action', playing: 5000, visits: 10000 },
            { id: 222, rootPlaceId: 2, name: 'Second', creator: { name: 'Studio2' }, genre_l1: 'Obby', playing: 2000, visits: 5000 }
          ]
        })
      }
      if (url.includes('games.roblox.com/v1/games/votes')) {
        return jsonResp({
          data: [
            { id: 111, upVotes: 90, downVotes: 10 },
            { id: 222, upVotes: 80, downVotes: 20 }
          ]
        })
      }
      if (url.includes('thumbnails.roblox.com')) {
        return jsonResp({
          data: [
            { targetId: 111, imageUrl: 'https://tr.rbxcdn.com/one.png' },
            { targetId: 222, imageUrl: 'https://evil.example/bad.png' }
          ]
        })
      }
      if (url.includes('tr.rbxcdn.com/one.png')) {
        return new Response(PNG, { status: 200 })
      }
      return new Response('', { status: 404 })
    })

    const service = new RobloxMarketService({
      repository: repo,
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    const live = await service.getSnapshot()
    expect(live.sourceStatus).toBe('live')
    expect(live.games).toHaveLength(2)
    expect(live.games[0]?.thumbnailDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(live.games[1]?.thumbnailDataUrl).toBeNull()

    const callsAfterLive = fetchMock.mock.calls.length
    const cached = await service.getSnapshot()
    expect(cached.sourceStatus).toBe('cached')
    expect(fetchMock.mock.calls.length).toBe(callsAfterLive)

    failNext = true
    const fallback = await service.refresh()
    expect(fallback.sourceStatus).toBe('offline-fallback')
    expect(fallback.stale).toBe(true)
    expect(fallback.games).toHaveLength(2)
  })
})
