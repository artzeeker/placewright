import { useCallback, useEffect, useMemo, useState } from 'react'
import type { MarketSnapshotView } from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import '../styles/market-tester.css'

interface MarketExplorerModalProps {
  onClose: () => void
  onSendToChat: (prompt: string) => void
}

type MarketTab = 'games' | 'genres' | 'idea'

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toLocaleString()
}

function statusPillMeta(snapshot: MarketSnapshotView | null): {
  label: string
  tone: Tone
} {
  if (!snapshot || snapshot.sourceStatus === 'empty') {
    return { label: 'No data', tone: 'neutral' }
  }
  if (snapshot.sourceStatus === 'live') {
    return { label: 'Live', tone: 'success' }
  }
  if (snapshot.sourceStatus === 'offline-fallback') {
    return { label: 'Offline fallback', tone: 'warning' }
  }
  const ageHours = snapshot.fetchedAt
    ? Math.max(0, Math.round((Date.now() - Date.parse(snapshot.fetchedAt)) / (60 * 60 * 1000)))
    : 0
  return { label: `Cached · ${ageHours}h ago`, tone: 'accent' }
}

export function MarketExplorerModal({
  onClose,
  onSendToChat
}: MarketExplorerModalProps): React.JSX.Element {
  const [tab, setTab] = useState<MarketTab>('games')
  const [snapshot, setSnapshot] = useState<MarketSnapshotView | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [genreFilter, setGenreFilter] = useState('all')
  const [minLikeRatio, setMinLikeRatio] = useState(0)

  const [ideaGenre, setIdeaGenre] = useState('')
  const [ideaText, setIdeaText] = useState('')

  const loadSnapshot = useCallback(async (force = false): Promise<void> => {
    setError(null)
    if (force) setRefreshing(true)
    else setLoading(true)
    try {
      const res = force
        ? await window.roblue.market.refresh()
        : await window.roblue.market.getSnapshot()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setSnapshot(res.value)
      if (!ideaGenre && res.value.genres[0]) {
        setIdeaGenre(res.value.genres[0].genre)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Failed to load Market data.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [ideaGenre])

  useEffect(() => {
    void loadSnapshot(false)
  }, [loadSnapshot])

  const filteredGames = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (snapshot?.games ?? []).filter((game) => {
      if (genreFilter !== 'all' && game.genre !== genreFilter) return false
      if (minLikeRatio > 0 && (game.likeRatio ?? 0) < minLikeRatio) return false
      if (q && !game.name.toLowerCase().includes(q) && !game.creatorName.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [snapshot, search, genreFilter, minLikeRatio])

  const handleScoreIdea = (): void => {
    const idea = ideaText.trim()
    if (!idea) return
    const selectedGenre = ideaGenre || snapshot?.genres[0]?.genre || 'All'
    const genreStats = snapshot?.genres.find((g) => g.genre === selectedGenre)
    const topInGenre = (snapshot?.games ?? [])
      .filter((g) => g.genre === selectedGenre)
      .slice(0, 5)
    const lines = [
      'Score this Roblox game idea against the local Market Explorer benchmarks below.',
      'Evaluate market differentiation, core retention loop, monetization ethics, production scope for a small team, and concrete next steps.',
      '',
      `Idea: ${idea}`,
      `Target Genre: ${selectedGenre}`
    ]
    if (genreStats) {
      lines.push(
        `Genre Benchmark: ${genreStats.gameCount} top games (${genreStats.sharePercent}% share), Total CCU ${formatCompact(genreStats.totalPlaying)}, Median CCU ${formatCompact(genreStats.medianPlaying)}, Avg Like Ratio ${genreStats.avgLikeRatio ?? 'N/A'}%.`
      )
    }
    if (topInGenre.length > 0) {
      lines.push('', 'Top competing games in genre:')
      for (const game of topInGenre) {
        lines.push(
          `- #${game.rank} ${game.name} (${formatCompact(game.playing)} CCU, ${game.likeRatio ?? 'N/A'}% likes)`
        )
      }
    }
    onSendToChat(lines.join('\n'))
    onClose()
  }

  const pill = statusPillMeta(snapshot)

  return (
    <div
      className="market-backdrop"
      role="dialog"
      aria-label="Roblox Market & Trend Explorer"
      data-testid="market-explorer-modal"
      onClick={onClose}
    >
      <div className="market-modal" onClick={(e) => e.stopPropagation()}>
        <header className="market-modal__head">
          <div className="market-modal__title">
            <Icon name="globe" size={18} />
            <h2>Market &amp; Trend Explorer</h2>
            <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
          </div>
          <div className="market-modal__actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={refreshing || loading}
              onClick={() => void loadSnapshot(true)}
              data-testid="market-refresh-btn"
            >
              <Icon name="refresh" size={13} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onClose}
              aria-label="Close Market Explorer"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="market-tabs" role="tablist" aria-label="Market Explorer views">
          {([
            ['games', 'Top Games'],
            ['genres', 'Genres'],
            ['idea', 'Score My Idea']
          ] as Array<[MarketTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`assets-chip ${tab === id ? 'is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="market-body">
          {error ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </div>
          ) : null}
          {snapshot?.warning ? (
            <div className="notice notice--warning" role="status">
              <Icon name="info" size={14} />
              <span>{snapshot.warning}</span>
            </div>
          ) : null}
          {snapshot && snapshot.games.length > 0 && !snapshot.hasPreviousSnapshot ? (
            <div className="notice notice--info" role="status">
              <Icon name="info" size={14} />
              <span>
                First local snapshot saved. CCU and rank deltas appear after a second refresh
                later.
              </span>
            </div>
          ) : null}

          {loading ? (
            <div className="market-empty">
              <span className="spinner" aria-hidden="true" />
              <span>Loading local Roblox Market snapshot…</span>
            </div>
          ) : tab === 'games' ? (
            <>
              <div className="market-filters">
                <input
                  type="search"
                  placeholder="Search games or creators…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  aria-label="Filter by genre"
                  value={genreFilter}
                  onChange={(e) => setGenreFilter(e.target.value)}
                >
                  <option value="all">All genres</option>
                  {(snapshot?.genres ?? []).map((genre) => (
                    <option key={genre.genre} value={genre.genre}>
                      {genre.genre} ({genre.gameCount})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Minimum like ratio"
                  value={minLikeRatio}
                  onChange={(e) => setMinLikeRatio(Number(e.target.value))}
                >
                  <option value={0}>Any like ratio</option>
                  <option value={70}>70%+ likes</option>
                  <option value={80}>80%+ likes</option>
                  <option value={90}>90%+ likes</option>
                </select>
              </div>

              {filteredGames.length === 0 ? (
                <div className="market-empty">
                  <Icon name="globe" size={24} />
                  <span>No games cached yet. Click Refresh to fetch public Roblox charts.</span>
                </div>
              ) : (
                <div className="market-table-wrap">
                  <table className="market-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Game</th>
                        <th>Genre</th>
                        <th>CCU</th>
                        <th>Likes</th>
                        <th>Delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredGames.map((game) => (
                        <tr key={game.universeId}>
                          <td>{game.rank}</td>
                          <td>
                            <div className="market-game-cell">
                              <div className="market-thumb">
                                {game.thumbnailDataUrl ? (
                                  <img src={game.thumbnailDataUrl} alt={game.name} />
                                ) : (
                                  <Icon name="globe" size={16} />
                                )}
                              </div>
                              <div className="market-game-meta">
                                <strong>{game.name}</strong>
                                <span>{game.creatorName}</span>
                              </div>
                            </div>
                          </td>
                          <td>{game.genre}</td>
                          <td>{formatCompact(game.playing)}</td>
                          <td>{game.likeRatio !== null ? `${game.likeRatio}%` : '—'}</td>
                          <td>
                            {game.playingDelta !== null ? (
                              <StatusPill
                                tone={
                                  game.playingDelta > 0
                                    ? 'success'
                                    : game.playingDelta < 0
                                      ? 'danger'
                                      : 'neutral'
                                }
                              >
                                {`${game.playingDelta >= 0 ? '+' : ''}${formatCompact(game.playingDelta)}`}
                              </StatusPill>
                            ) : (
                              <span>—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : tab === 'genres' ? (
            (snapshot?.genres.length ?? 0) === 0 ? (
              <div className="market-empty">No genre data yet. Click Refresh first.</div>
            ) : (
              <div className="market-table-wrap">
                <table className="market-table">
                  <thead>
                    <tr>
                      <th>Genre</th>
                      <th>Share</th>
                      <th>Games</th>
                      <th>Total CCU</th>
                      <th>Median CCU</th>
                      <th>Avg Like Ratio</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot?.genres.map((genre) => (
                      <tr key={genre.genre}>
                        <td>
                          <strong>{genre.genre}</strong>
                        </td>
                        <td>{genre.sharePercent}%</td>
                        <td>{genre.gameCount}</td>
                        <td>{formatCompact(genre.totalPlaying)}</td>
                        <td>{formatCompact(genre.medianPlaying)}</td>
                        <td>{genre.avgLikeRatio !== null ? `${genre.avgLikeRatio}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <div className="market-idea-form">
              <label htmlFor="market-idea-genre">Target Genre Benchmark</label>
              <select
                id="market-idea-genre"
                className="assets-select"
                value={ideaGenre}
                onChange={(e) => setIdeaGenre(e.target.value)}
              >
                <option value="All">All Genres</option>
                {(snapshot?.genres ?? []).map((g) => (
                  <option key={g.genre} value={g.genre}>
                    {g.genre} ({g.gameCount} games · median {formatCompact(g.medianPlaying)} CCU)
                  </option>
                ))}
              </select>
              <label htmlFor="market-idea-text">Your Game Idea</label>
              <textarea
                id="market-idea-text"
                placeholder="Describe your game hook, target audience, core loop, and monetization idea…"
                value={ideaText}
                onChange={(e) => setIdeaText(e.target.value)}
              />
              <div>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={!ideaText.trim()}
                  onClick={handleScoreIdea}
                  data-testid="market-score-idea-btn"
                >
                  <Icon name="sparkles" size={14} />
                  Score My Idea in Chat
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
