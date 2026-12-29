# 01 — Roblox Playbook, Specialist Agent Presets & Project Mapper

| Field | Value |
| --- | --- |
| **Issue** | [#2](https://github.com/artzeeker/roblue/issues/2) |
| **Priority** | P1 (High Impact) |
| **Area** | Chat / Guidance / Playbook |
| **Worktree Slug** | `playbook-roles` |
| **Depends On** | None |
| **Parallel-Safe With** | `02`, `03`, `04`, `10` (keep `contracts.ts` / `registerIpc.ts` edits additive) |

## 1. Goal & Motivation

Give Roblue's existing BYO-AI chat agents domain-specific Roblox game-engineering knowledge and clear role specialization without cloud infrastructure, locked prompts, or credit billing. Extending `AGENTS.md` with curated Playbook chapters, role presets, and a one-click **"Map Existing Game"** generator makes every connected ACP or Direct API agent immediately stronger at Roblox architecture, Luau security, mobile-first UI, monetization, and QA.

## 2. Scope

### In Scope
- Bundled local Markdown Playbook chapters covering core Roblox engineering and game-design practices.
- Selectable specialist role presets (Architect, Gameplay Scripter, Mobile UI Designer, QA Tester, Bug Fixer, Economy Designer) accessible from the chat composer.
- Automatic injection of active role + selected playbook chapters into chat turns alongside `AGENTS.md`.
- Timeline badge indicating which role and playbook chapters were active on a turn.
- Per-project playbook chapter enable/disable overrides (persisted locally).
- **"Map Existing Game"** action that scans `src/` (and optionally the open Roblox Studio DataModel via `studioService.ts`) to draft/update an architecture summary section in `AGENTS.md` with user confirmation.

### Out of Scope
- Cloud-hosted prompt/know-how services or credit-metered reviews.
- Autonomous multi-agent orchestration loops executing without user approval (keep Roblue's existing permission modes and turn review intact).
- Replacing `AGENTS.md` — `AGENTS.md` remains the project-editable source of truth.

## 3. Existing Codebase Touchpoints

- `src/main/chat/chatService.ts` — reads `AGENTS.md` guidance and sends prompts to ACP / Direct API sessions.
- `src/main/scaffold/template.ts` — generates default `AGENTS.md` for new projects.
- `src/main/studio/studioService.ts` — optional live DataModel inspection when Studio MCP is connected.
- `src/main/ipc/registerIpc.ts` — IPC handlers for chat/guidance/playbook.
- `src/preload/index.ts` — preload bridge exposure.
- `src/shared/contracts.ts` — shared types and `IPC_CHANNELS`.
- `src/renderer/src/components/ChatComposer.tsx` — role selector / `@role` chip UI.
- `src/renderer/src/components/ChatView.tsx` — session toolbar, playbook toggle drawer/popover, and "Map Existing Game" trigger.
- `src/renderer/src/components/ChatTimeline.tsx` — active playbook/role badge on user/assistant turns.

## 4. Architecture & Implementation Steps

1. **Create bundled Playbook chapters** under `src/main/playbook/chapters/`:
   - `datastore-saves.md` (session locking, pcall/retry, schema versioning, BindToClose)
   - `remote-security.md` (server authority, type/range/rate validation, sanity checks)
   - `phone-first-ui.md` (Scale vs Offset, safe areas, thumb zones, UIAspectRatioConstraint)
   - `core-loops-retention.md` (first 60 seconds, loop cadence, onboarding, daily hooks)
   - `combat-game-feel.md` (hit-stop, anticipation/recovery, knockback, cooldowns)
   - `monetization-economy.md` (game passes vs dev products, ProcessReceipt idempotency, curve balance)
   - `mobile-optimization.md` (streaming, triangle/VRAM budgets, part anchoring, pooling)
   - `vfx-audio-juice.md` (particles, trails, camera shake, sound layering, cleanup)
2. **Create `src/main/playbook/rolePresets.ts`**:
   - Define structured presets: `architect`, `scripter`, `ui-mobile`, `qa-tester`, `fixer`, `economy`.
   - Each preset specifies: `id`, `label`, `shortDescription`, `defaultChapters[]`, `systemInstruction`, and recommended reasoning/effort hint (non-forced suggestion).
3. **Create `src/main/playbook/playbookService.ts`**:
   - Load chapter Markdown safely with frontmatter/title parsing and keyword tags for optional auto-matching.
   - Persist per-project enabled/disabled chapter overrides in SQLite settings or a local `.roblue/playbook.json` (prefer SQLite via existing settings/project metadata so user repos stay clean unless they opt in).
   - Provide `buildTurnContext({ projectId, roleId, explicitChapters, userMessage })` returning `{ systemBlock, appliedChapters, roleId }` with a strict token/byte budget cap so prompts never bloat.
   - Implement `generateProjectMap(projectId)`: scan `src/` tree (entry scripts, modules, Rojo `default.project.json`, `assets/catalog.json` if present) and optionally query Studio DataModel top-level hierarchy when Studio MCP is connected; produce a clean Markdown block bounded by `<!-- roblue:project-map:start -->` / `<!-- roblue:project-map:end -->` markers.
4. **Wire IPC & contracts**:
   - Add additive types and channels in `src/shared/contracts.ts`, `src/preload/index.ts`, and `src/main/ipc/registerIpc.ts`: `playbook:list`, `playbook:get-project-config`, `playbook:set-project-config`, `playbook:map-project`, `playbook:apply-project-map`.
   - Extend `chat:send-message` / session metadata optionally with `roleId` and `chapterIds`.
5. **Integrate into `ChatService`**:
   - Combine `AGENTS.md` + active role instruction + selected/matched Playbook chapters in turn dispatch (keep raw user text clean in the visible transcript).
   - Attach metadata (`roleId`, `playbookChapters`) to the turn record so `ChatTimeline.tsx` can render compact badges.
6. **Build renderer UI**:
   - Add a role preset picker and `@role` / chapter quick-picker in `ChatComposer.tsx` following `docs/DESIGN-SYSTEM.md`.
   - Add a Playbook toggle popover in `ChatView.tsx` showing chapter descriptions and per-project checkboxes.
   - Add **"Map Existing Game"** button with preview diff modal before writing `AGENTS.md`.
7. **Safety guardrails**:
   - Never overwrite user-authored sections of `AGENTS.md` outside the `roblue:project-map` markers; show preview and require explicit confirmation.
   - Never exceed the context budget cap when injecting chapters.

## 5. Acceptance Criteria

- [ ] All 8 bundled Playbook chapters load reliably in both dev and packaged builds.
- [ ] Users can pick a specialist role preset in `ChatComposer.tsx` and toggle chapters per project.
- [ ] Turns show a compact badge listing the role and Playbook chapters injected into that turn.
- [ ] "Map Existing Game" works offline from `src/` + `default.project.json`, optionally enriches with Studio MCP DataModel info when connected, and updates only the marked section in `AGENTS.md` after confirmation.
- [ ] Existing chat sessions without roles/chapters behave identically to before (backward-compatible).
- [ ] Unit tests cover chapter loading, budget truncation, override persistence, and `AGENTS.md` marker patching.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/playbookService.test.ts tests/unit/chatService.test.ts
```
