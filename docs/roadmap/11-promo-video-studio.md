# 11 — 9:16 Promo Video Studio with Managed `ffmpeg`

| Field | Value |
| --- | --- |
| **Issue** | [#12](https://github.com/artzeeker/roblue/issues/12) |
| **Priority** | P3 (Expansion) |
| **Area** | Media / Studio / Marketing |
| **Worktree Slug** | `promo-video-studio` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `02`, `03`, `04`, `05`, `07`, `08`, `09`, `10`, `12` |

## 1. Goal & Motivation

Indie Roblox developers frequently promote their games on TikTok, YouTube Shorts, and Instagram Reels. Adding an optional, local **9:16 Promo Video Studio** lets users turn a gameplay clip into a clean `1080x1920` MP4 with styled hooks/captions and AI-drafted post copy + hashtags — keeping the base Roblue installer small by downloading `ffmpeg` only on explicit opt-in with SHA-256 verification, and never connecting to social media accounts.

## 2. Scope

### In Scope
- Opt-in managed `ffmpeg` installation via existing setup pipeline (`toolCatalog.ts` / `managedPaths.ts` / `toolInstallerService.ts`) with SHA-256 verification and cancel support (never bundled in base installer).
- Import local gameplay clip (`.mp4`, `.mov`, `.webm`, `.mkv`) or frame/screenshot sequence from Studio.
- 3 vertical 9:16 (`1080x1920`) render templates:
  - **Prompt Story** — animated/styled prompt hook banner over gameplay footage.
  - **Showcase** — clean center/crop gameplay highlight with title pill & subtle vignette.
  - **Teach One Thing** — top step caption + clean readable lower safe zone.
- Background framing options (`crop-fill` vs `blur-pad` for 16:9 inputs).
- AI-drafted hook text, social caption, hashtags, and topic tags via the active configured agent (editable before export).
- Progress indicator, cancel button, local MP4 export via native save dialog, and one-click **Copy Caption** / **Copy Hashtags**.

### Out of Scope
- Logging into TikTok, YouTube, or Instagram or auto-posting videos.
- Bundling `ffmpeg` inside the default Windows installer (~100+ MB bloat).
- Full multi-track timeline NLE video editing.

## 3. Existing Codebase Touchpoints

- `src/main/setup/toolCatalog.ts` — pinned download metadata and checksums pattern.
- `src/main/setup/managedPaths.ts` — managed tools folder resolution.
- `src/main/setup/toolInstallerService.ts` — streaming download, SHA-256 verify, extract, cancel.
- `src/main/process/processSupervisor.ts` — supervised child process execution and clean kill on cancel/exit.
- `src/main/studio/studioService.ts` — optional clip/screenshot context.
- `src/renderer/src/components/StudioView.tsx` — launcher button for **Promo Studio**.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Extend managed tool installer for optional `ffmpeg`**:
   - Add pinned official Windows build URL + SHA-256 checksum in `toolCatalog.ts`.
   - Resolve system `ffmpeg` on `PATH` first; fall back to managed copy inside `getManagedToolsDir()`.
   - Never block app startup or mark workspace environment unready when `ffmpeg` is absent.
2. **Create `src/main/media/promoVideoService.ts`**:
   - Pure filtergraph builder `buildPromoFiltergraph(options)` generating safe `ffmpeg` filter strings with proper text escaping (handle quotes, colons, backslashes, Unicode/Thai text via bundled/system font path fallback).
   - Execute `ffmpeg` via `ProcessSupervisor` with progress parsing (`stderr` `time=`) and clean cancellation (remove partial temp output file on cancel/error).
   - Use argument arrays (`spawn` with `shell: false`) strictly — never concatenate user text into a shell command.
   - `draftPromoCopy({ projectId, templateId, topic, userNote })` — calls active agent for JSON/structured `{ hook, caption, hashtags }` (gracefully returns editable fallback template if no agent ready).
3. **Wire IPC & contracts**:
   - Add additive types and channels: `media:ffmpeg-status`, `media:install-ffmpeg`, `media:pick-clip`, `media:draft-copy`, `media:render-promo`, `media:cancel-render`, `media:render-progress`.
4. **Create `src/renderer/src/components/PromoStudioModal.tsx`**:
   - Setup banner if `ffmpeg` is missing with 1-click **Install ffmpeg** button + size/source disclosure.
   - Form: clip picker, template cards, framing (`Crop to fill` / `Blur pad`), hook/title inputs, duration trim (`startSec`, `endSec`), AI copy draft button, Copy Caption / Copy Hashtags.
   - Live render progress bar, cancel action, and **Reveal Exported MP4** button.
5. **Security & robustness**:
   - Strictly validate clip file paths selected via native picker, validate numeric bounds (`duration <= 180s`), and clean temporary caption text files after render finishes.

## 5. Acceptance Criteria

- [ ] Base Roblue installer size does not increase; `ffmpeg` installs only on explicit click with verified SHA-256 (or reuses `ffmpeg` already on `PATH`).
- [ ] All 3 templates render valid playable `1080x1920` H.264/AAC (or video-only if silent) MP4 files from 16:9 and 9:16 input clips.
- [ ] Special characters (quotes, colons, backslashes, Unicode) in hook text are safely escaped and never trigger shell injection.
- [ ] Cancelling mid-render terminates `ffmpeg` immediately and cleans up partial temp files.
- [ ] Zero social media logins or outbound posting endpoints exist.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/promoVideoService.test.ts tests/unit/toolInstallerService.test.ts
```
