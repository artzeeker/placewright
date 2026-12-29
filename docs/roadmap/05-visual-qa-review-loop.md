# 05 — Automated QA Playtest & Visual Review Reports

| Field | Value |
| --- | --- |
| **Issue** | [#6](https://github.com/artzeeker/roblue/issues/6) |
| **Priority** | P1 (High Impact) |
| **Area** | Chat Review / Studio QA |
| **Worktree Slug** | `visual-qa-review` |
| **Depends On** | Recommended after [#2 (`01`)](./01-playbook-and-roles.md), works standalone |
| **Parallel-Safe With** | `02`, `03`, `04`, `08`, `09`, `10` |

## 1. Goal & Motivation

Currently Roblue's `ReviewPanel.tsx` displays code diffs per AI turn, while Studio playtest/console/screenshot live separately in `StudioView.tsx`. Linking them closes the verification loop: each change turn can attach a **QA Playtest Report** (Studio screenshot + console errors/warnings + pass/fail status), and users can type a one-line **"Request Changes"** note directly inside Review to send targeted feedback + changed file paths + console errors back to the originating chat session.

## 2. Scope

### In Scope
- Optional QA report attachment on `ChangesPart` turns (`beforeScreenshotPath`, `afterScreenshotPath`, `consoleErrorCount`, `consoleWarningCount`, `consoleExcerpt`, `studioName`, `durationMs`, `status: 'pass' | 'warn' | 'fail'`, `ranAt`).
- One-click **"Run QA Playtest"** button on a change turn (and in Studio view targeting the latest turn):
  1. Ensure Studio MCP is ready and Rojo status is visible.
  2. Optional pre-play screenshot capture.
  3. Start playtest via `studioService.setPlay(..., true)`.
  4. Poll console output for a configurable short window (default 4–6 seconds, cancellable).
  5. Capture post-play screenshot via `studioService.screenshot(...)`.
  6. Stop playtest cleanly (`studioService.setPlay(..., false)` even on errors/cancel).
  7. Save images to Roblue's per-turn snapshot directory (not inside the user's Git repo) and persist report metadata in SQLite.
- Inline QA report preview (screenshot zoom + console snippet + pass/fail badge) in `ReviewPanel.tsx`.
- One-line **"Request Changes"** feedback box inside `ReviewPanel.tsx` that dispatches a structured follow-up message (user note + changed file paths + console errors) to the originating chat session.
- Snapshot pruning/deletion automatically removes associated QA screenshots.

### Out of Scope
- Automated input simulation/bot walking inside Roblox Studio beyond what Official Studio MCP exposes.
- Modifying the user's place file or committing screenshots into Git.

## 3. Existing Codebase Touchpoints

- `src/main/changes/changeTracker.ts` — per-turn snapshot directory layout and pruning/cleanup.
- `src/main/chat/chatService.ts` — `ChangesPart` creation, `decideChanges`, follow-up message dispatch.
- `src/main/database/chatRepository.ts` — SQLite persistence for timeline parts.
- `src/main/studio/studioService.ts` — `setPlay`, `console`, `screenshot`.
- `src/renderer/src/components/ReviewPanel.tsx` — turn cards, diff view, accept/revert controls.
- `src/renderer/src/components/StudioView.tsx` — optional button to attach current screenshot/console to the latest turn.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Extend shared contracts (`src/shared/contracts.ts`)**:
   - Add `TurnQaReport` interface (additive optional `qaReport?: TurnQaReport | null` on `ChangesPart` so existing SQLite rows deserialize cleanly without destructive migrations).
   - Add IPC channels: `chat:run-qa-playtest`, `chat:cancel-qa-playtest`, `chat:attach-qa-snapshot`, `chat:read-qa-image`, `chat:request-changes`.
2. **Persist & clean up QA artifacts (`changeTracker.ts` & `chatRepository.ts`)**:
   - Store PNG/JPEG captures inside the turn's existing snapshot folder (`qa-before.png`, `qa-after.png`) with strict byte/path validation.
   - Ensure `deleteSession`, `removeProject`, and snapshot pruning remove QA image files automatically.
3. **Implement QA playtest runner in `ChatService` (or `src/main/studio/qaPlaytestRunner.ts`)**:
   - Guard against concurrent playtests on the same Studio instance.
   - Use `try { ... } finally { await studioService.setPlay(projectId, studioId, false) }` so playtests never stay stuck running on error or cancellation.
   - Classify console output lines into errors/warnings heuristically (matching Lua/Roblox error patterns and stack traces) and cap excerpt length.
   - Emit `part_updated` chat events so `ReviewPanel.tsx` updates live.
4. **Implement `requestChanges(sessionId, turnId, feedback, includeConsole)`**:
   - Build a concise structured prompt referencing the turn's changed file paths, user feedback line, and (when present) failed console excerpt.
   - Dispatch through `chatService.sendMessage` (or return draft to composer if the session is detached/busy).
5. **Update `ReviewPanel.tsx`**:
   - Show compact QA status strip on each change turn: **Run QA Playtest** (or accurate disabled tooltip when Studio MCP is closed), screenshot thumbnail(s) with lightbox expand, and console error badge.
   - Add inline **Request Changes** input + Send button right beside Accept/Revert.

## 5. Acceptance Criteria

- [ ] When Studio MCP is connected, clicking **Run QA Playtest** runs playtest, polls console, captures screenshot, stops playtest cleanly (including on cancel/error), and attaches the report to the turn.
- [ ] When Studio MCP is disconnected, the button shows clear actionable guidance without throwing uncaught errors.
- [ ] QA reports and screenshots persist across restarts and are deleted when the session/project/snapshot is pruned.
- [ ] **Request Changes** posts a structured message referencing the turn's files and console errors to the originating chat session.
- [ ] Backward-compatible with existing `ChangesPart` records that have no `qaReport`.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/changeTracker.test.ts tests/unit/chatService.test.ts tests/unit/studioService.test.ts
```
