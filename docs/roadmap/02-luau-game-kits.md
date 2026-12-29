# 02 — Drop-in Luau Game Kits Registry

| Field | Value |
| --- | --- |
| **Issue** | [#3](https://github.com/artzeeker/roblue/issues/3) |
| **Priority** | P1 (High Impact) |
| **Area** | Scaffold / Game Kits |
| **Worktree Slug** | `luau-game-kits` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `03`, `04`, `10` (keep `contracts.ts` / `registerIpc.ts` edits additive) |

## 1. Goal & Motivation

Today `src/main/scaffold/template.ts` ships only the minimal `luau-rojo-basic` starter. Developers often need battle-tested foundational systems (saving, shop, round loop, daily rewards, responsive HUD, VFX helpers) that drop cleanly into an *existing* Rojo project. Building a local, modular **Game Kits Registry** (similar in ergonomics to shadcn registries) accelerates prototyping while keeping every line editable in Git, typed in Luau, formatted for StyLua, and clean under Selene.

## 2. Scope

### In Scope
- Bundled catalog of 6 self-contained, Rojo-compatible Luau kits:
  1. `datastore-save` — Session-locked DataStore Save Manager (`pcall`/retry, schema migration hook, `BindToClose`).
  2. `coin-shop` — Coin & GamePass/DevProduct Shop Framework (server-authoritative purchase handling, idempotent `ProcessReceipt`).
  3. `round-loop` — Round / Lobby Loop Controller (intermission, map hook, active round, cleanup, late-joiner handling).
  4. `daily-rewards` — Daily Rewards & Spin Wheel (UTC day tracking, streak bonus, weighted RNG server-side).
  5. `mobile-hud` — Phone-First HUD & Responsive Menu Shell (Scale layout, safe-area insets, modal controller, toast notifications).
  6. `vfx-juice` — VFX & Game-Feel Helper (hit-stop, camera shake, tween presets, sound trigger with cleanup).
- Conflict preview before writing files (shows `create`, `skip`, or `conflict` per file path).
- Atomic install with automatic rollback if any file write fails.
- Optional post-install `rojo build` + `selene` check surfaced directly in the dialog.
- Entry point from Workspace view (and optional multi-select during `ScaffoldWizard.tsx` creation).

### Out of Scope
- Remote package hosting or cloud-gated kits.
- Modifying `default.project.json` destructively (kits target standard `src/shared`, `src/server`, `src/client` folders).
- Silently overwriting user-modified files.

## 3. Existing Codebase Touchpoints

- `src/main/scaffold/template.ts` — existing `src/shared`, `src/server`, `src/client` layout conventions.
- `src/main/scaffold/scaffoldService.ts` — safe non-overwriting file writes and rollback pattern.
- `src/main/setup/projectInitService.ts` — project inspection helpers and toolchain integration.
- `src/main/scaffold/toolchainService.ts` — invoking `rojo build` / `selene`.
- `src/renderer/src/components/ScaffoldWizard.tsx` — optional kit selection step for new projects.
- `src/renderer/src/components/WorkspaceView.tsx` — button/menu to open `KitsDialog.tsx`.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/kits/kitCatalog.ts`**:
   - Define `GameKitDefinition` (`id`, `name`, `category`, `description`, `dependencies[]`, `files[]` with `{ relativePath, content }`, `setupNotes[]`).
   - Author clean Luau files under `src/main/kits/templates/<kitId>/` or inline typed modules so Vite/electron-builder bundles them reliably.
   - Ensure every kit uses strict/idiomatic Luau, avoids deprecated APIs, passes `selene` (`std = "roblox"`), and follows `stylua.toml`.
   - Include a lightweight README/usage note snippet per kit returned after install.
2. **Create `src/main/kits/kitInstallerService.ts`**:
   - `listKits()` — returns catalog metadata + optional `installed` heuristic per project (checks expected entry file paths).
   - `previewInstall(projectId, kitIds[])` — resolves kit dependencies, checks path traversal invariants, compares against disk, and reports per-file status (`new` vs `exists-identical` vs `exists-different`).
   - `installKits(projectId, kitIds[], { overwritePolicy: 'skip' | 'overwrite-confirmed', runChecks?: boolean })`:
     - Writes files atomically; keeps backups of any overwritten files in memory for rollback on write error.
     - Records installed kit IDs in `.rbxsetup.json` (or additive optional field) only if present and valid, without breaking schema v1 readers.
     - Optionally triggers `rojo build` and `selene` checks via existing services and returns structured results.
3. **Wire IPC & contracts**:
   - Add additive types and channels: `kits:list`, `kits:preview`, `kits:install`.
4. **Create `src/renderer/src/components/KitsDialog.tsx`**:
   - Filterable card grid (category, description, dependency badges, installed badge).
   - Conflict preview pane showing every file to be written/skipped before clicking **Install**.
   - Post-install checklist showing usage notes, `rojo build` / `selene` status, and a button to open the main module in the Code Editor.
5. **Integrate triggers**:
   - Add a **Game Kits** action button inside `WorkspaceView.tsx`.
   - Optionally add a collapsible "Starter Kits (optional)" checklist in `ScaffoldWizard.tsx`.
6. **Safety guardrails**:
   - Strictly validate every target relative path stays inside `project.path`.
   - Never overwrite an existing modified file unless the user explicitly checks/confirms overwrite.

## 5. Acceptance Criteria

- [ ] All 6 kits are browsable with descriptions, dependency info, and file lists.
- [ ] Preview clearly flags files that already exist and differentiates identical vs modified files.
- [ ] Default install skips existing modified files; failure mid-install rolls back every file created/changed in that install batch.
- [ ] Every kit builds cleanly with `rojo build` and passes `selene` against a freshly scaffolded `luau-rojo-basic` project (validated in unit/integration test fixtures).
- [ ] `kitsDialog` matches Quiet Studio tokens from `docs/DESIGN-SYSTEM.md`.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/kitInstallerService.test.ts tests/unit/scaffoldService.test.ts
```
