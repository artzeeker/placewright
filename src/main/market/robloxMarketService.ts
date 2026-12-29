import { randomUUID } from 'node:crypto'
import type {
  MarketGameEntry,
  MarketGameHistoryPoint,
  MarketGenreSummary,
  MarketSnapshotView
} from '@shared/contracts'
import type {
  MarketRepository,
  StoredMarketGame
} from '../database/marketRepository'
import type { Logger } from '../logging/logger'
import { isAllowedThumbnailUrl } from '../studio/creatorStoreService'

const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_GAMES = 40
const MAX_ICON_BYTES = 512 * 1024
const USER_AGENT = 'Roblue-Desktop/1.0'

export interface RobloxMarketServiceOptions {
  repository: MarketRepository
  fetchImpl?: typeof fetch
  logger?: Logger
  cacheTtlMs?: number
  timeoutMs?: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function detectImageMime(buffer: Buffer): string | null {
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

function likeRatioOf(upVotes: number, downVotes: number): number | null {
  const total = upVotes + downVotes
  if (total <= 0) return null
  return Math.round((upVotes / total) * 1000) / 10
}

export function applySnapshotDeltas(
  current: StoredMarketGame[],
  previous: StoredMarketGame[] | null
): MarketGameEntry[] {
  const prevByUniverse = new Map<string, StoredMarketGame>()
  if (previous) {
    for (const game of previous) {
      prevByUniverse.set(game.universeId, game)
    }
  }
  return current.map((game) => {
    const prev = prevByUniverse.get(game.universeId)
    return {
      universeId: game.universeId,
      placeId: game.placeId,
      rank: game.rank,
      name: game.name,
      creatorName: game.creatorName,
      genre: game.genre,
      playing: game.playing,
      visits: game.visits,
      upVotes: game.upVotes,
      downVotes: game.downVotes,
      likeRatio: likeRatioOf(game.upVotes, game.downVotes),
      thumbnailDataUrl:
        game.thumbnailUrl && game.thumbnailUrl.startsWith('data:image/')
          ? game.thumbnailUrl
          : null,
      playingDelta: prev ? game.playing - prev.playing : null,
      rankDelta: prev ? prev.rank - game.rank : null
    }
  })
}

export function computeGenreSummaries(
  games: MarketGameEntry[]
): MarketGenreSummary[] {
  if (games.length === 0) return []
  const byGenre = new Map<string, MarketGameEntry[]>()
  for (const game of games) {
    const key = game.genre.trim() || 'All'
    let list = byGenre.get(key)
    if (!list) {
      list = []
      byGenre.set(key, list)
    }
    list.push(game)
  }

  const summaries: MarketGenreSummary[] = []
  for (const [genre, list] of byGenre.entries()) {
    const sortedPlaying = list.map((g) => g.playing).sort((a, b) => a - b)
    const mid = Math.floor(sortedPlaying.length / 2)
    const medianPlaying =
      sortedPlaying.length % 2 === 1
        ? sortedPlaying[mid]
        : Math.round((sortedPlaying[mid - 1] + sortedPlaying[mid]) / 2)
    const totalPlaying = sortedPlaying.reduce((sum, n) => sum + n, 0)
    const ratios = list
      .map((g) => g.likeRatio)
      .filter((ratio): ratio is number => ratio !== null)
    const avgLikeRatio =
      ratios.length > 0
        ? Math.round((ratios.reduce((sum, n) => sum + n, 0) / ratios.length) * 10) / 10
        : null
    summaries.push({
      genre,
      gameCount: list.length,
      sharePercent: Math.round((list.length / games.length) * 1000) / 10,
      totalPlaying,
      medianPlaying,
      avgLikeRatio
    })
  }
  return summaries.sort((a, b) => b.totalPlaying - a.totalPlaying)
}

export class RobloxMarketService {
  private readonly fetchImpl: typeof fetch
  private readonly cacheTtlMs: number
  private readonly timeoutMs: number

  constructor(private readonly options: RobloxMarketServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  private async fetchWithTimeout(url: string, timeoutMs = this.timeoutMs): Promise<Response> {
    return this.fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, image/*, */*'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
  }

  private async fetchIconDataUrl(rawUrl: string): Promise<string | null> {
    if (!isAllowedThumbnailUrl(rawUrl)) return null
    try {
      const response = await this.fetchWithTimeout(rawUrl, Math.min(this.timeoutMs, 5_000))
      if (!response.ok) return null
      const buf = Buffer.from(await response.arrayBuffer())
      if (buf.byteLength === 0 || buf.byteLength > MAX_ICON_BYTES) return null
      const mime = detectImageMime(buf)
      if (!mime) return null
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }

  private buildView(
    snapshot: { id: string; fetchedAt: string } | null,
    games: StoredMarketGame[],
    sourceStatus: MarketSnapshotView['sourceStatus'],
    stale: boolean,
    warning: string | null
  ): MarketSnapshotView {
    if (!snapshot) {
      return {
        snapshotId: null,
        fetchedAt: null,
        sourceStatus: 'empty',
        stale: true,
        warning,
        hasPreviousSnapshot: false,
        games: [],
        genres: []
      }
    }
    const previous = this.options.repository.getPreviousSnapshot(snapshot.fetchedAt)
    const entries = applySnapshotDeltas(games, previous?.games ?? null)
    return {
      snapshotId: snapshot.id,
      fetchedAt: snapshot.fetchedAt,
      sourceStatus,
      stale,
      warning,
      hasPreviousSnapshot: previous !== null,
      games: entries,
      genres: computeGenreSummaries(entries)
    }
  }

  private async fetchUniverseIds(): Promise<string[]> {
    const sessionId = randomUUID()
    // 1. Try Explore API sorts.
    try {
      const sortsRes = await this.fetchWithTimeout(
        `https://apis.roblox.com/explore-api/v1/get-sorts?sessionId=${encodeURIComponent(sessionId)}`
      )
      if (sortsRes.status === 429) {
        throw new Error('Roblox Explore API rate-limited (HTTP 429).')
      }
      if (sortsRes.ok) {
        const json = asRecord(await sortsRes.json())
        const sorts = Array.isArray(json?.sorts) ? json.sorts : []
        const gameSorts = sorts
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item.sortId === 'string'))
        const preferred =
          gameSorts.find((s) => /top[-_ ]?playing|popular|most[-_ ]?engaging/i.test(String(s.sortId))) ??
          gameSorts[0]
        if (preferred?.sortId) {
          const contentRes = await this.fetchWithTimeout(
            `https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId=${encodeURIComponent(
              sessionId
            )}&sortId=${encodeURIComponent(String(preferred.sortId))}&maxRows=${MAX_GAMES}`
          )
          if (contentRes.ok) {
            const contentJson = asRecord(await contentRes.json())
            const games = Array.isArray(contentJson?.games) ? contentJson.games : []
            const ids = games
              .map((g) => asRecord(g)?.universeId)
              .filter((id) => id !== undefined && id !== null)
              .map((id) => String(id))
              .filter((id) => /^\d+$/.test(id))
            if (ids.length > 0) return [...new Set(ids)].slice(0, MAX_GAMES)
          }
        }
      }
    } catch (error) {
      if (error instanceof Error && /429/.test(error.message)) {
        throw error
      }
      // Fall through to games list fallback.
    }

    // 2. Fallback to games.roblox.com/v1/games/list.
    const listRes = await this.fetchWithTimeout(
      `https://games.roblox.com/v1/games/list?model.maxRows=${MAX_GAMES}`
    )
    if (listRes.status === 429) {
      throw new Error('Roblox Games API rate-limited (HTTP 429).')
    }
    if (!listRes.ok) {
      throw new Error(`Roblox Games API returned HTTP ${listRes.status}.`)
    }
    const listJson = asRecord(await listRes.json())
    const rows = Array.isArray(listJson?.games) ? listJson.games : []
    return [
      ...new Set(
        rows
          .map((row) => asRecord(row)?.universeId)
          .filter((id) => id !== undefined && id !== null)
          .map((id) => String(id))
          .filter((id) => /^\d+$/.test(id))
      )
    ].slice(0, MAX_GAMES)
  }

  private async fetchLiveGames(): Promise<StoredMarketGame[]> {
    const universeIds = await this.fetchUniverseIds()
    if (universeIds.length === 0) {
      throw new Error('Roblox returned no top games.')
    }
    const joined = encodeURIComponent(universeIds.join(','))

    const [detailsRes, votesRes, iconsRes] = await Promise.all([
      this.fetchWithTimeout(`https://games.roblox.com/v1/games?universeIds=${joined}`),
      this.fetchWithTimeout(`https://games.roblox.com/v1/games/votes?universeIds=${joined}`).catch(
        () => null
      ),
      this.fetchWithTimeout(
        `https://thumbnails.roblox.com/v1/games/icons?universeIds=${joined}&size=256x256&format=Png&isCircular=false`
      ).catch(() => null)
    ])

    if (detailsRes.status === 429) {
      throw new Error('Roblox Games API rate-limited (HTTP 429).')
    }
    if (!detailsRes.ok) {
      throw new Error(`Roblox Games details returned HTTP ${detailsRes.status}.`)
    }

    const detailsJson = asRecord(await detailsRes.json())
    const detailRows = Array.isArray(detailsJson?.data) ? detailsJson.data : []

    const votesMap = new Map<string, { upVotes: number; downVotes: number }>()
    if (votesRes?.ok) {
      const votesJson = asRecord(await votesRes.json())
      for (const raw of Array.isArray(votesJson?.data) ? votesJson.data : []) {
        const rec = asRecord(raw)
        const id = rec?.id !== undefined ? String(rec.id) : null
        if (!id) continue
        votesMap.set(id, {
          upVotes: typeof rec?.upVotes === 'number' ? rec.upVotes : 0,
          downVotes: typeof rec?.downVotes === 'number' ? rec.downVotes : 0
        })
      }
    }

    const iconDataMap = new Map<string, string | null>()
    if (iconsRes?.ok) {
      const iconsJson = asRecord(await iconsRes.json())
      const iconRows = Array.isArray(iconsJson?.data) ? iconsJson.data : []
      await Promise.all(
        iconRows.slice(0, 24).map(async (raw) => {
          const rec = asRecord(raw)
          const targetId = rec?.targetId !== undefined ? String(rec.targetId) : null
          const imageUrl = typeof rec?.imageUrl === 'string' ? rec.imageUrl : null
          if (!targetId || !imageUrl) return
          const dataUrl = await this.fetchIconDataUrl(imageUrl)
          if (dataUrl) iconDataMap.set(targetId, dataUrl)
        })
      )
    }

    const detailById = new Map<string, Record<string, unknown>>()
    for (const raw of detailRows) {
      const rec = asRecord(raw)
      const id = rec?.id !== undefined ? String(rec.id) : null
      if (id) detailById.set(id, rec!)
    }

    const hydrated: StoredMarketGame[] = []
    for (const id of universeIds) {
      const rec = detailById.get(id)
      if (!rec) continue
      const creator = asRecord(rec.creator)
      const votes = votesMap.get(id) ?? { upVotes: 0, downVotes: 0 }
      hydrated.push({
        rank: hydrated.length + 1,
        universeId: id,
        placeId:
          rec.rootPlaceId !== undefined && rec.rootPlaceId !== null
            ? String(rec.rootPlaceId)
            : null,
        name:
          typeof rec.name === 'string' && rec.name.trim()
            ? rec.name.trim()
            : `Game ${id}`,
        creatorName:
          typeof creator?.name === 'string' && creator.name.trim()
            ? creator.name.trim()
            : 'Unknown',
        genre:
          typeof rec.genre_l1 === 'string' && rec.genre_l1.trim()
            ? rec.genre_l1.trim()
            : typeof rec.genre === 'string' && rec.genre.trim()
              ? rec.genre.trim()
              : 'All',
        playing: typeof rec.playing === 'number' ? rec.playing : 0,
        visits: typeof rec.visits === 'number' ? rec.visits : 0,
        upVotes: votes.upVotes,
        downVotes: votes.downVotes,
        thumbnailUrl: iconDataMap.get(id) ?? null
      })
    }

    hydrated.sort((a, b) => b.playing - a.playing)
    return hydrated.map((game, index) => ({ ...game, rank: index + 1 }))
  }

  async getSnapshot(options: { forceRefresh?: boolean } = {}): Promise<MarketSnapshotView> {
    const latest = this.options.repository.getLatestSnapshot()
    if (latest && !options.forceRefresh) {
      const ageMs = Date.now() - Date.parse(latest.snapshot.fetchedAt)
      if (Number.isFinite(ageMs) && ageMs < this.cacheTtlMs) {
        return this.buildView(latest.snapshot, latest.games, 'cached', false, null)
      }
    }

    try {
      const games = await this.fetchLiveGames()
      const snapshot = {
        id: randomUUID(),
        fetchedAt: new Date().toISOString(),
        sourceStatus: 'live'
      }
      this.options.repository.saveSnapshot(snapshot, games)
      this.options.repository.pruneOldSnapshots(60)
      return this.buildView(snapshot, games, 'live', false, null)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.options.logger?.warn('Market Explorer refresh failed; falling back to cache', {
        detail
      })
      if (latest) {
        return this.buildView(
          latest.snapshot,
          latest.games,
          'offline-fallback',
          true,
          `Using cached snapshot because refresh failed: ${detail}`
        )
      }
      return this.buildView(
        null,
        [],
        'empty',
        true,
        `Could not fetch public Roblox charts: ${detail}`
      )
    }
  }

  refresh(): Promise<MarketSnapshotView> {
    return this.getSnapshot({ forceRefresh: true })
  }

  getGameHistory(universeId: string, limit = 30): MarketGameHistoryPoint[] {
    const cleanId = universeId.trim()
    if (!/^\d+$/.test(cleanId)) {
      throw new Error('Universe ID must contain digits only.')
    }
    return this.options.repository.getGameHistory(cleanId, limit)
  }
}
