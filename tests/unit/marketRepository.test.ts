import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { MarketRepository } from '../../src/main/database/marketRepository'

describe('MarketRepository', () => {
  let db: AppDatabase
  let repo: MarketRepository

  beforeEach(() => {
    db = new AppDatabase(':memory:')
    repo = new MarketRepository(db.connection)
  })

  afterEach(() => {
    db.close()
  })

  it('persists snapshots, retrieves previous snapshots, tracks game history, and prunes old rows', () => {
    const olderIso = '2026-01-01T00:00:00.000Z'
    const prevIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const currIso = new Date().toISOString()

    repo.saveSnapshot({ id: 'snap-old', fetchedAt: olderIso, sourceStatus: 'live' }, [
      {
        rank: 1,
        universeId: '100',
        placeId: '1',
        name: 'OldGame',
        creatorName: 'Dev',
        genre: 'Obby',
        playing: 500,
        visits: 1000,
        upVotes: 90,
        downVotes: 10,
        thumbnailUrl: null
      }
    ])
    repo.saveSnapshot({ id: 'snap-1', fetchedAt: prevIso, sourceStatus: 'live' }, [
      {
        rank: 2,
        universeId: '100',
        placeId: '1',
        name: 'GameA',
        creatorName: 'Dev',
        genre: 'Obby',
        playing: 1000,
        visits: 5000,
        upVotes: 80,
        downVotes: 20,
        thumbnailUrl: null
      }
    ])
    repo.saveSnapshot({ id: 'snap-2', fetchedAt: currIso, sourceStatus: 'live' }, [
      {
        rank: 1,
        universeId: '100',
        placeId: '1',
        name: 'GameA',
        creatorName: 'Dev',
        genre: 'Obby',
        playing: 1500,
        visits: 7000,
        upVotes: 120,
        downVotes: 20,
        thumbnailUrl: null
      }
    ])

    const latest = repo.getLatestSnapshot()
    expect(latest?.snapshot.id).toBe('snap-2')
    const prev = repo.getPreviousSnapshot(latest!.snapshot.fetchedAt)
    expect(prev?.snapshot.id).toBe('snap-1')

    const history = repo.getGameHistory('100', 10)
    expect(history).toHaveLength(3)
    expect(history[0]?.playing).toBe(1500)

    const pruned = repo.pruneOldSnapshots(30)
    expect(pruned).toBe(1)
    expect(repo.getGameHistory('100', 10)).toHaveLength(2)
  })
})
