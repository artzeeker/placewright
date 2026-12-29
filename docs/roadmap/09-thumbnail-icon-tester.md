# 09 — Thumbnail & Icon Competitor Grid Tester

| Field | Value |
| --- | --- |
| **Issue** | [#10](https://github.com/artzeeker/roblue/issues/10) |
| **Priority** | P2 (Ecosystem) |
| **Area** | Assets / Studio / Discovery |
| **Worktree Slug** | `thumbnail-tester` |
| **Depends On** | Optional reuse of [#9 (`08`)](./08-roblox-market-explorer.md) (cached top-game tiles) |
| **Parallel-Safe With** | `01`, `02`, `03`, `04`, `05`, `06`, `07`, `10` |

## 1. Goal & Motivation

A game's click-through rate depends heavily on how its **1:1 Icon (512×512)** and **16:9 Thumbnail (1920×1080)** stand out *next to competing games* at real Desktop and Mobile Discover sizes. Adding a local **Thumbnail & Icon Competitor Grid Tester** lets developers pull screenshots straight from Studio or renders from `ThreeViewport.tsx`, drop them into realistic Discover mockups, check readability/safe zones, and export exact upload-ready PNGs.

## 2. Scope

### In Scope
- Candidate image sources:
  - Active Studio screenshot (from `StudioView.tsx` / `studioCache`).
  - Current 3D viewport capture (from `ThreeViewport.tsx`).
  - Local PNG / JPEG / WebP import via file picker or drag-and-drop.
- Format modes: **Icon (1:1)** and **Thumbnail (16:9)** with interactive pan/zoom crop framing.
- Preview surfaces:
  - **Desktop Discover Grid** (candidate mixed into neighboring tiles at realistic card sizes).
  - **Mobile Discover Row / Grid** (small-size legibility check).
  - Randomize / pin candidate slot position (first, center, bottom).
- Competitor tiles: reuse cached Market Explorer tiles when `#9` is installed and populated; otherwise use clean, built-in synthetic placeholder color/layout tiles (no broken remote links offline).
- Diagnostic overlays:
  - Safe-zone guides (rounded-corner crop / badge overlap zones).
  - Grayscale / blur-squint readability toggle.
  - Contrast & brightness quick histogram/warning badge.
- Export exact **512×512 PNG** (icon) or **1920×1080 PNG** (thumbnail) using native save dialog.

### Out of Scope
- Auto-uploading icons/thumbnails to Roblox.
- Generative image cloud APIs.

## 3. Existing Codebase Touchpoints

- `src/renderer/src/components/StudioView.tsx` — "Test as Thumbnail/Icon" button on captured screenshot.
- `src/renderer/src/components/AssetsView.tsx` — launch button using current 3D viewport capture.
- `src/renderer/src/components/ThreeViewport.tsx` — canvas snapshot helper (`captureThumbnail` or high-res PNG capture).
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts` (reuse existing screenshot save validation or add small `saveExportPng` helper).

## 4. Architecture & Implementation Steps

1. **Create pure crop/export math helper** (`src/renderer/src/lib/thumbnailCanvas.ts`):
   - `computeCoverCropRect(srcW, srcH, targetW, targetH, zoom, panX, panY)` clamped cleanly so no blank edges appear.
   - `renderCroppedPngDataUrl(img, spec: { width: 512 | 1920, height: 512 | 1080, zoom, panX, panY })`.
   - `estimateLuminanceContrast(canvas)` returning simple readability/brightness feedback (e.g., low-contrast muddy midtones vs strong focal contrast).
2. **Create `src/renderer/src/components/ThumbnailTesterModal.tsx`**:
   - Left sidebar: image source picker (Studio screenshot, 3D render, Upload file), format switch (`1:1 Icon` / `16:9 Thumbnail`), crop zoom/pan controls, optional title preview field (to simulate game title below card), overlay toggles (`Safe Zones`, `Grayscale`, `Squint Blur`, `Shuffle Position`).
   - Main preview: switch between **Desktop Discover**, **Mobile Discover**, and **Side-by-Side (100% + Mobile Mini)** mockups.
   - Primary action: **Export PNG** (512×512 or 1920×1080) via existing native save IPC flow.
3. **Wire launchers** in `StudioView.tsx` and `AssetsView.tsx` passing optional `initialImageDataUrl`.
4. **Optional Market tile hook**: accept optional competitor tile list (falls back cleanly to built-in offline tiles).

## 5. Acceptance Criteria

- [ ] Candidate images load smoothly from Studio screenshots, 3D viewport renders, and local files.
- [ ] Interactive crop/zoom keeps exact 1:1 or 16:9 framing with no empty margins.
- [ ] Desktop and Mobile Discover grids display candidate alongside competitor tiles (with working offline fallback).
- [ ] Safe-zone, grayscale, and squint-blur overlays toggle cleanly without lag.
- [ ] Exported PNGs have exact dimensions: `512x512` (icon) and `1920x1080` (thumbnail).
- [ ] Unit tests validate `computeCoverCropRect` math and clamping edge cases.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/thumbnailCanvas.test.ts
```
