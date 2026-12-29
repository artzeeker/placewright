import type { DatabaseSync } from 'node:sqlite'
import type { MarketGameHistoryPoint } from '@shared/contracts'

export interface StoredMarketSnapshot {
  id: string
  fetchedAt: string
  sourceStatus: string
  gameCount: number
}

export interface StoredMarketGame {
  rank: number
  universeId: string
  placeId: string | null
  name: string
  creatorName: string
  genre: string
  playing: number
  visits: number
  upVotes: number
  downVotes: number
  thumbnailUrl: string | null
}

interface SnapshotRow {
  id: string
  fetched_at: string
  source_status: string
  game_count: number
}

interface GameRow {
  rank: number
  universe_id: string
  place_id: string | null
  name: string
  creator_name: string
  genre: string
  playing: number
  visits: number
  up_votes: number
  down_votes: number
  thumbnail_url: string | null
}

function mapSnapshot(row: SnapshotRow): StoredMarketSnapshot {
  return {
    id: row.id,
    fetchedAt: row.fetched_at,
    sourceStatus: row.source_status,
    gameCount: Number(row.game_count)
  }
}

function mapGame(row: GameRow): StoredMarketGame {
  return {
    rank: Number(row.rank),
    universeId: row.universe_id,
    placeId: row.place_id,
    name: row.name,
    creatorName: row.creator_name,
    genre: row.genre,
    playing: Number(row.playing),
    visits: Number(row.visits),
    upVotes: Number(row.up_votes),
    downVotes: Number(row.down_votes),
    thumbnailUrl: row.thumbnail_url
  }
}

export class MarketRepository {
  constructor(private readonly db: DatabaseSync) {}

  saveSnapshot(
    snapshot: { id: string; fetchedAt: string; sourceStatus: string },
    games: StoredMarketGame[]
  ): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(
          `INSERT INTO market_snapshots (id, fetched_at, source_status, game_count)
           VALUES (?, ?, ?, ?)`
        )
        .run(snapshot.id, snapshot.fetchedAt, snapshot.sourceStatus, games.length)

      const insertGame = this.db.prepare(
        `INSERT INTO market_games (
           snapshot_id, rank, universe_id, place_id, name, creator_name,
           genre, playing, visits, up_votes, down_votes, thumbnail_url
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const game of games) {
        insertGame.run(
          snapshot.id,
          game.rank,
          game.universeId,
          game.placeId,
          game.name,
          game.creatorName,
          game.genre,
          game.playing,
          game.visits,
          game.upVotes,
          game.downVotes,
          game.thumbnailUrl
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // Ignore rollback failure.
      }
      throw error
    }
  }

  private loadGames(snapshotId: string): StoredMarketGame[] {
    const rows = this.db
      .prepare(
        `SELECT rank, universe_id, place_id, name, creator_name, genre,
                playing, visits, up_votes, down_votes, thumbnail_url
         FROM market_games
         WHERE snapshot_id = ?
         ORDER BY rank ASC`
      )
      .all(snapshotId) as unknown as GameRow[]
    return rows.map(mapGame)
  }

  getLatestSnapshot(): { snapshot: StoredMarketSnapshot; games: StoredMarketGame[] } | null {
    const row = this.db
      .prepare(
        `SELECT id, fetched_at, source_status, game_count
         FROM market_snapshots
         ORDER BY fetched_at DESC, rowid DESC
         LIMIT 1`
      )
      .get() as unknown as SnapshotRow | undefined
    if (!row) return null
    const snapshot = mapSnapshot(row)
    return { snapshot, games: this.loadGames(snapshot.id) }
  }

  getPreviousSnapshot(
    beforeIso: string
  ): { snapshot: StoredMarketSnapshot; games: StoredMarketGame[] } | null {
    const row = this.db
      .prepare(
        `SELECT id, fetched_at, source_status, game_count
         FROM market_snapshots
         WHERE fetched_at < ?
         ORDER BY fetched_at DESC, rowid DESC
         LIMIT 1`
      )
      .get(beforeIso) as unknown as SnapshotRow | undefined
    if (!row) return null
    const snapshot = mapSnapshot(row)
    return { snapshot, games: this.loadGames(snapshot.id) }
  }

  getGameHistory(universeId: string, limit = 30): MarketGameHistoryPoint[] {
    const safeLimit = Math.min(120, Math.max(1, Math.trunc(limit)))
    const rows = this.db
      .prepare(
        `SELECT ms.id AS snapshot_id, ms.fetched_at, mg.rank, mg.playing, mg.up_votes, mg.down_votes
         FROM market_games mg
         INNER JOIN market_snapshots ms ON ms.id = mg.snapshot_id
         WHERE mg.universe_id = ?
         ORDER BY ms.fetched_at DESC
         LIMIT ?`
      )
      .all(universeId, safeLimit) as unknown as Array<{
      snapshot_id: string
      fetched_at: string
      rank: number
      playing: number
      up_votes: number
      down_votes: number
    }>
    return rows.map((row) => ({
      snapshotId: row.snapshot_id,
      fetchedAt: row.fetched_at,
      rank: Number(row.rank),
      playing: Number(row.playing),
      upVotes: Number(row.up_votes),
      downVotes: Number(row.down_votes)
    }))
  }

  pruneOldSnapshots(keepDays = 60): number {
    const cutoff = new Date(Date.now() - Math.max(1, keepDays) * 24 * 60 * 60 * 1000).toISOString()
    const result = this.db
      .prepare('DELETE FROM market_snapshots WHERE fetched_at < ?')
      .run(cutoff)
    return Number(result.changes)
  }
}
