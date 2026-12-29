# 08 — Local Roblox Market & Trend Explorer

| Field | Value |
| --- | --- |
| **Issue** | [#9](https://github.com/artzeeker/roblue/issues/9) |
| **Priority** | P2 (Ecosystem) |
| **Area** | Market / Pre-build Research |
| **Worktree Slug** | `market-explorer` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `02`, `03`, `04`, `05`, `06`, `07`, `10` |

## 1. Goal & Motivation

Before scaffolding a new game, developers want to know which genres are thriving, how crowded they are, and what top games look like. A **Local Roblox Market & Trend Explorer** fetches public Roblox chart/game data directly from the user's machine on demand, caches snapshots in SQLite (building personal trend history over time with zero RoLab-style cloud servers or subscriptions), and hands benchmarks directly to Chat for **"Score My Game Idea"**.

## 2. Scope

### In Scope
- Fetch public Roblox Discover / Explore / Games API endpoints on demand (no `.ROBLOSECURITY` cookies, no backend proxy).
- Local SQLite persistence (`market_snapshots` & `market_games`) with 6-hour default cache TTL, manual **Refresh**, and offline/rate-limit fallback to last cached snapshot.
- Dashboard UI displaying:
  - Top games table/cards (thumbnail, name, genre, CCU, upvotes/like ratio, delta vs previous local snapshot).
  - Genre aggregation breakdown (share of top games, median/total CCU, average like ratio).
  - Search/filter by genre and minimum like ratio.
  - **"Score My Game Idea"** input + button that sends selected genre benchmarks and rising games into a Chat draft for structured game-design critique.
- Accessible from `ProjectsView.tsx` (pre-build research) and `TopTabBar.tsx` / Command Palette (`Ctrl+K`).

### Out of Scope
- Always-on background cloud scraping of 1,000 games when the app is closed.
- Paid tiers or gated analytics.
- Scraping private developer revenue/retention stats.

## 3. Existing Codebase Touchpoints

- `src/main/database/database.ts` — SQLite schema initialization & migrations.
- `src/renderer/src/components/ProjectsView.tsx` — natural entry point before creating a new game project.
- `src/renderer/src/components/TopTabBar.tsx` & `src/renderer/src/App.tsx` — modal/view launch wiring and **Send to Chat** draft handoff (`requestedChatDraft`).
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/database/marketRepository.ts`**:
   - Additive tables: `market_snapshots (id, fetched_at, source_status, game_count)` and `market_games (snapshot_id, universe_id, place_id, name, creator_name, genre, playing, visits, up_votes, down_votes, thumbnail_url)`.
   - Queries: `getLatestSnapshot()`, `getPreviousSnapshot(beforeIso)`, `getGameHistory(universeId, limit)`, `pruneOldSnapshots(keepDays = 60)`.
2. **Create `src/main/market/robloxMarketService.ts`**:
   - Fetch public Roblox games/explore charts and game metadata with timeouts, retry backoff on transient errors, and graceful degradation to cached SQLite snapshots (marking `stale: true` and reason).
   - Compute deterministic genre summary stats (count, total CCU, median CCU, avg like ratio) and CCU/rank deltas against the previous local snapshot (when available).
   - Validate and sanitize thumbnail URLs (fetch thumbnail images safely in main process or allowlist validated `https://*.rbxcdn.com` URLs).
3. **Wire IPC & contracts**:
   - Add additive types and channels: `market:get-snapshot`, `market:refresh`, `market:game-history`.
4. **Create `src/renderer/src/components/MarketExplorerModal.tsx`**:
   - Tabs: **Top Games**, **Genres**, **Score My Idea**.
   - Show clear freshness badge (`Live`, `Cached · Xh ago`, `Offline fallback`), honest notice when only 1 snapshot exists (deltas unlock after a second refresh on a later date).
   - Clicking **Score My Idea** composes a structured prompt with selected genre metrics and passes it to `onSendToChat` (or opens a new project chat once a project is selected).
5. **Security & privacy guardrails**:
   - Zero project data or user prompts leave the machine when refreshing Market charts — requests hit only public Roblox catalog/games APIs.

## 5. Acceptance Criteria

- [ ] Refreshing populates SQLite with public Roblox top-game data without requiring any account cookie or third-party cloud server.
- [ ] Reopening within 6h serves the cached snapshot immediately; offline/429 failures fall back cleanly to the last cached snapshot with a clear status message.
- [ ] Genre breakdown accurately computes counts, total/median CCU, and like ratios.
- [ ] When 2+ snapshots exist, CCU/rank deltas display accurately.
- [ ] **Score My Game Idea** transfers structured genre benchmark context into Chat cleanly.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/robloxMarketService.test.ts tests/unit/marketRepository.test.ts
```
