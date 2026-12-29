# 10 — Light / Dark Theme Switcher in Settings

| Field | Value |
| --- | --- |
| **Issue** | [#11](https://github.com/artzeeker/roblue/issues/11) |
| **Priority** | P3 (Quick Win) |
| **Area** | UI / Design System |
| **Worktree Slug** | `light-theme-toggle` |
| **Depends On** | None |
| **Parallel-Safe With** | All other items (`01`–`09`, `11`, `12`) — ideal first parallel quick win |

## 1. Goal & Motivation

`src/shared/themeTokens.ts` already defines `THEME_MODES = ['dark', 'light']` and a complete light palette for window chrome, Monaco, 3D viewport, and git lane colors — yet the app currently locks to `DEFAULT_THEME_MODE = 'dark'`. Exposing a persisted **`dark | light | system`** theme switcher in Settings delivers immediate UX polish with minimal risk and validates the design-token architecture end to end.

## 2. Scope

### In Scope
- Add `themeMode: 'dark' | 'light' | 'system'` to `Settings` / `AppPreferencesUpdate` (default `'dark'` to preserve existing behavior).
- Persist preference via `SettingsService` and apply immediately without restart.
- Update all theme-aware surfaces:
  - CSS root tokens (`document.documentElement.dataset.theme = resolvedTheme` in `src/renderer/src/styles/tokens.css`).
  - Monaco Editor theme (`roblue-dark` / `roblue-light` in `src/renderer/src/lib/monaco.ts`).
  - Electron `BrowserWindow` background color & Windows `titleBarOverlay` (`color` and `symbolColor`) in `src/main/index.ts`.
  - Three.js viewport backgrounds/helpers (`studioBg`, `thumbnailBg`, UV checker, wireframe/bounds colors) in `src/renderer/src/components/ThreeViewport.tsx`.
  - System theme tracking via `window.matchMedia('(prefers-color-scheme: light)')` when set to `'system'`.
- Contrast/readability audit across all 5 views: Starter (`ProjectsView`), Workspace (Chat / Code / Review / Git), Assets, Studio, and Settings.
- Update `tests/unit/designTokens.test.ts` to cover both `dark` and `light` token parity.

### Out of Scope
- Custom user-authored theme packs or accent color pickers.
- Redesigning layout/spacing defined in `docs/DESIGN-SYSTEM.md`.

## 3. Existing Codebase Touchpoints

- `src/shared/themeTokens.ts` — existing `dark` and `light` token sets.
- `src/shared/contracts.ts` — `Settings`, `AppPreferencesUpdate`, `IPC_CHANNELS`.
- `src/main/settings/settingsService.ts` — persist/validate `ui.themeMode` (with default `'dark'`).
- `src/main/ipc/registerIpc.ts` — accept `themeMode` in `settings:set-app-preferences` and optional `app:set-theme-overlay` sync.
- `src/main/index.ts` — initial window `backgroundColor` / `titleBarOverlay` from saved settings + runtime `setTitleBarOverlay` update.
- `src/renderer/src/App.tsx` — resolve `system` preference, apply `data-theme`, notify main process for titleBarOverlay.
- `src/renderer/src/styles/tokens.css` — define `[data-theme='light']` variable overrides cleanly mirroring dark token names.
- `src/renderer/src/components/SettingsView.tsx` — Appearance selector (`Dark`, `Light`, `System`) under General tab.
- `src/renderer/src/lib/monaco.ts` — register and switch between `roblue-dark` and `roblue-light`.
- `src/renderer/src/components/ThreeViewport.tsx` — accept active `themeMode` prop (default `'dark'`).
- `tests/unit/designTokens.test.ts`.

## 4. Architecture & Implementation Steps

1. **Contracts & persistence**:
   - Export `THEME_PREFERENCES = ['dark', 'light', 'system'] as const` and `ThemePreference` type (reuse `THEME_MODES` from `themeTokens.ts`).
   - Add `themeMode: ThemePreference` to `Settings` (default `'dark'`), validate in `SettingsService` and `registerIpc.ts`.
2. **Main window chrome sync**:
   - On startup, load `themeMode` (resolving `'system'` via `nativeTheme.shouldUseDarkColors`) to set initial `backgroundColor` and `titleBarOverlay`.
   - On preference change (or `nativeTheme.on('updated')` while `'system'`), call `mainWindow.setTitleBarOverlay(...)` and `setBackgroundColor(...)` safely (guarded for Windows/platform support).
3. **Renderer tokens & components**:
   - Add full `[data-theme='light']` overrides in `src/renderer/src/styles/tokens.css` aligned with `ROBLUE_THEME_TOKENS.light` and remove any hardcoded dark colors discovered during audit.
   - Update `monaco.ts` to register both themes and apply active theme dynamically to open editors.
   - Update `ThreeViewport.tsx` to read `ROBLUE_THEME_TOKENS[resolvedTheme].viewport`.
   - Add segmented control / select for **Theme** (`Dark` / `Light` / `System`) in `SettingsView.tsx` > General.
4. **Tests**:
   - Extend `tests/unit/designTokens.test.ts` to assert dark/light key parity, valid hex formats, and basic contrast sanity.
   - Add unit test in `tests/unit/settingsService.test.ts` for `themeMode` persistence and validation.

## 5. Acceptance Criteria

- [ ] Users can switch between `Dark`, `Light`, and `System` in Settings > General with instant live update (no restart).
- [ ] Windows title bar overlay, Monaco editor, Three.js viewport, and CSS chrome all update together cleanly.
- [ ] Preference persists across restarts; `System` reacts to OS theme changes automatically.
- [ ] Zero unreadable low-contrast text remains across Starter, Workspace, Assets, Studio, and Settings in Light mode.
- [ ] `designTokens.test.ts` and `settingsService.test.ts` pass.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/designTokens.test.ts tests/unit/settingsService.test.ts
```
