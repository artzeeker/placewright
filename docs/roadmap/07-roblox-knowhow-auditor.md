# 07 — Roblox Know-how Auditor (Security, DataStore, Leaks & Mobile UI)

| Field | Value |
| --- | --- |
| **Issue** | [#8](https://github.com/artzeeker/roblue/issues/8) |
| **Priority** | P2 (Ecosystem) |
| **Area** | Static Analysis / AI Audit |
| **Worktree Slug** | `roblox-auditor` |
| **Depends On** | Optional reuse of [#2 (`01`)](./01-playbook-and-roles.md) (Playbook chapters) |
| **Parallel-Safe With** | `02`, `03`, `04`, `06`, `08`, `09`, `10` |

## 1. Goal & Motivation

Selene catches Luau syntax and basic lint issues, but it misses Roblox-specific architectural bugs that hurt live games: unvalidated `OnServerEvent` handlers, unprotected `DataStoreService` calls, event-connection leaks, `WaitForChild` deadlocks, and desktop-only Offset UI layouts. A two-tier **Roblox Know-how Auditor** delivers instant, zero-cost static checks plus an optional AI deep review linked directly to **Open in Editor** and **Fix in Chat**.

## 2. Scope

### In Scope
- **Tier 1 — Fast Deterministic Static Auditor** (offline, zero AI cost, <1s on typical projects):
  - `remote-no-validation`: `OnServerEvent` / `OnServerInvoke` handlers without `typeof` / type / sanity checks.
  - `datastore-unsafe`: `GetAsync` / `SetAsync` / `UpdateAsync` / `RemoveAsync` calls not wrapped in `pcall`/`xpcall` or missing retry logic hints.
  - `connection-leak-risk`: `:Connect(` inside loops (`for`/`while`/`repeat`) or `CharacterAdded`/`PlayerAdded` without corresponding `:Disconnect()` / `Maid` / `Trove` / `Janitor` cleanup cues.
  - `waitforchild-no-timeout`: `:WaitForChild("...")` without a numeric timeout argument inside client/loop hot paths.
  - `ui-offset-root`: `UDim2.fromOffset` / non-zero Offset usage on root `ScreenGui` / `Frame` positioning or sizing heuristics.
  - `unsafe-dynamic-exec`: `getfenv`, `setfenv`, `loadstring`, or numeric `require(<assetId>)`.
- **Tier 2 — Optional AI Deep Review**:
  - Sends only user-selected flagged file(s) and relevant Playbook rules (when `#2` exists) to the configured AI agent for prioritized findings & concrete patch suggestions.
- `AuditPanel.tsx` surfaced in `WorkspaceView.tsx` (and reachable from `ReviewPanel.tsx` for changed files only).
- One-click **Open in Editor** (jumping to file + line) and **Fix in Chat** (pre-filling prompt with exact findings and file references).

### Out of Scope
- Replacing Selene/StyLua — this complements them.
- Auto-modifying project files without going through Chat/Review diff safety.
- Sending whole repositories or secrets to AI automatically.

## 3. Existing Codebase Touchpoints

- `src/main/files/filesService.ts` — secure project file listing and reading.
- `src/main/chat/chatService.ts` — dispatching or drafting AI deep review / Fix in Chat requests.
- `src/renderer/src/components/WorkspaceView.tsx` — tab/panel host alongside Code / Review / Git.
- `src/renderer/src/components/ReviewPanel.tsx` — shortcut button to audit files changed in the current turn.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/audit/robloxStaticAuditor.ts`**:
   - Pure function `auditLuauSource(relativePath: string, source: string, rules?: AuditRuleId[]): AuditFinding[]`.
   - Strip Lua comments/strings carefully before regex/lexical scans to cut false positives drastically.
   - Return structured findings: `{ id, ruleId, severity: 'critical' | 'warning' | 'info', category: 'security' | 'persistence' | 'memory' | 'ui' | 'reliability', filePath, line, column, snippet, message, remediation }`.
   - Support inline suppression comment `-- roblue-audit-ignore: <ruleId>`.
2. **Create `src/main/audit/robloxAuditService.ts`**:
   - `scanProject(projectId, options?: { paths?: string[]; rules?: AuditRuleId[] })` — iterates `.luau`/`.lua` files via `FilesService` boundaries (ignoring `.git`, `Packages`, `node_modules`, `build`).
   - Returns summary counts by severity/category, scan duration, and sorted findings.
   - `buildAiReviewPrompt(projectId, findings, maxFiles)` — produces a concise, secret-redacted prompt bundling only selected flagged files and rule summaries for AI deep review (never invokes AI without explicit click).
3. **Wire IPC & contracts**:
   - Add additive types and channels: `audit:scan`, `audit:build-ai-prompt`.
4. **Create `src/renderer/src/components/AuditPanel.tsx`**:
   - Summary KPI strip (Critical / Warning / Info), filter chips by category and severity, **Scan Project** / **Scan Changed Files** buttons, and collapsible finding cards with **Open in Editor**, **Fix in Chat**, and **Deep AI Review** actions.
5. **Integrate into `WorkspaceView.tsx` and `ReviewPanel.tsx`**:
   - Follow `docs/DESIGN-SYSTEM.md` table/list and status pill tokens.

## 5. Acceptance Criteria

- [ ] Static audit scans a typical multi-file Luau project offline in under 1 second with zero external dependencies.
- [ ] All 6 static rules accurately detect positive fixtures and avoid false positives on properly guarded/commented fixtures.
- [ ] Inline `-- roblue-audit-ignore: <ruleId>` cleanly suppresses targeted false positives.
- [ ] **Open in Editor** jumps straight to the file and line; **Fix in Chat** opens Chat with structured finding context.
- [ ] Secret redaction runs before constructing any AI Deep Review prompt, and AI review is strictly opt-in.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/robloxStaticAuditor.test.ts tests/unit/robloxAuditService.test.ts
```
