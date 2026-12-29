# 04 — Creator Store Asset Browser & Script Safety Scanner

| Field | Value |
| --- | --- |
| **Issue** | [#5](https://github.com/artzeeker/roblue/issues/5) |
| **Priority** | P1 (High Impact) |
| **Area** | Studio / Assets / Security |
| **Worktree Slug** | `creator-store-browser` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `02`, `03`, `10` (keep `contracts.ts` / `registerIpc.ts` edits additive) |

## 1. Goal & Motivation

Roblox developers regularly pull free Models, Audio, and VFX from the Creator Store, but hidden malicious scripts (`require(assetId)`, obfuscated loaders, `getfenv`/`loadstring` backdoors) are a major hazard. Adding a local **Creator Store Browser + Script Safety Scanner** lets users search free public assets inside Roblue, inspect risk signals before trusting them, and explicitly insert chosen items into the active Studio window via Studio MCP.

## 2. Scope

### In Scope
- Search free public Roblox Creator Store assets (Models, Audio, VFX/Mesh categories) using public unauthenticated Roblox web/catalog APIs (no `.ROBLOSECURITY` cookies).
- Script Safety Scanner assigning transparent badges:
  - `No Scripts`
  - `Scripts · Verified Creator`
  - `Scripts · Inspect First`
  - `Risky Patterns Detected`
- Pattern detection when script source or model metadata is available (e.g., `require(<numericId>)`, `getfenv`, `setfenv`, `loadstring`, `HttpService`, `InsertService:LoadAsset`, encoded/escaped string blobs, suspicious minified lines).
- Explicit one-click **Insert into Studio** via Studio MCP into the user-selected active Studio window, with confirmation when warnings/scripts exist.
- Graceful offline, timeout, and HTTP 429 rate-limit handling with short in-memory caching.

### Out of Scope
- Storing Roblox account cookies or authenticating to private/paid Marketplace purchases.
- Automatically inserting Creator Store models from AI prompts without explicit user click.
- Downloading/mirroring copyrighted Creator Store content into the repo automatically.

## 3. Existing Codebase Touchpoints

- `src/main/studio/studioService.ts` — Studio MCP instance selection and `insert_asset` / `execute_luau` capabilities.
- `src/main/assets/assetsService.ts` — existing `studioInsertCapabilities` and asset insertion patterns.
- `src/renderer/src/components/AssetsView.tsx` — natural host for a **Creator Store** tab alongside project assets.
- `src/renderer/src/components/StudioView.tsx` — optional quick link to open Creator Store Browser when Studio is ready.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/studio/scriptSafetyScanner.ts`**:
   - Pure, testable scanner accepting script entries `{ path, source }` and creator metadata `{ isVerifiedCreator }`.
   - Rules with severity (`info` | `warning` | `high`) and line numbers:
     - `require(<digits>)` (external module loader)
     - `getfenv` / `setfenv`
     - `loadstring`
     - `HttpService` (`GetAsync`/`PostAsync`/`RequestAsync`)
     - `InsertService:LoadAsset`
     - Long base64 / `\xNN` / decimal byte-escape obfuscated strings
     - Excessive single-line minified script length
   - Compute deterministic badge (`no-scripts` | `scripts-verified` | `scripts-inspect` | `risky`) plus human-readable summary and finding list.
2. **Create `src/main/studio/creatorStoreService.ts`**:
   - Query public Creator Store search & asset details endpoints with explicit timeouts, user-agent, pagination, and in-memory TTL cache (e.g., 5 min).
   - Filter to free public assets only; sanitize thumbnail URLs (allow only `https://*.rbxcdn.com` or validated Roblox hosts, or proxy safely as needed under CSP).
   - Inspect script contents when accessible via public model inspection or Studio MCP staging inspection (read-only inspection before keeping in Workspace — if inspected in Studio, prompt before keeping or remove temporary staging instance on cancel).
   - Provide `insertAssetIntoStudio({ studioId, assetId, safetyAcknowledged })` refusing risky/scripted inserts unless `safetyAcknowledged === true`.
3. **Wire IPC & contracts**:
   - Add additive types and channels: `creatorStore:search`, `creatorStore:inspect`, `creatorStore:insert`.
4. **Create `src/renderer/src/components/CreatorStoreTab.tsx`**:
   - Search bar, category tabs (`Models`, `Audio`, `VFX`), verified-creator filter toggle, results grid with thumbnails, creator verification indicator, and color-coded safety badge.
   - Inspector drawer showing flagged findings with matched rule names and snippets before insertion.
   - Confirmation dialog when inserting assets labeled `Scripts · Inspect First` or `Risky Patterns Detected`.
5. **Respect CSP & Electron security**:
   - Keep `src/main/index.ts` CSP tight (if loading remote Roblox thumbnails, fetch them in main process as bounded validated data URLs or explicitly document a minimal `img-src` allowance).

## 5. Acceptance Criteria

- [ ] Users can search free Models, Audio, and VFX from the Creator Store with pagination and graceful offline/429 error states.
- [ ] `scriptSafetyScanner.ts` accurately classifies clean, verified-script, unverified-script, and risky-pattern fixtures.
- [ ] No `.ROBLOSECURITY` cookie or Roblox login is required or stored.
- [ ] Risky/unverified-script assets require explicit user acknowledgement before Studio insertion.
- [ ] Insertion targets only the selected active Studio window through Studio MCP.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/scriptSafetyScanner.test.ts tests/unit/creatorStoreService.test.ts
```
