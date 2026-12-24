# Placewright — P2 Change Safety

**English** · [ไทย](./P2-CHANGES.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P1 chat core](./P1-CHAT.md)

## Summary

P2 change safety is implemented and covered by unit and Electron end-to-end tests. Before each agent prompt, Placewright captures a filesystem baseline for the project. When the turn ends, it compares the project against that baseline and inserts a **Changes in this turn** card into the transcript with per-file diffs and review actions.

- **Accept** keeps the changes on disk and marks the file reviewed. It never commits.
- **Revert** restores the file to its exact pre-turn state, or removes a file that was added during the turn after confirmation.
- Pre-existing user edits are preserved because the baseline is the working tree at the start of the turn, not Git `HEAD`.
- If any file changed again after the turn ended, revert is refused before touching any file.

No Git commit or Git-only diff is required, so change review works in any project folder, including folders that are not Git repositories yet (before P3 scaffolding).

## What was built

- **ChangeTracker** (`src/main/changes/changeTracker.ts`):
  - Recursively snapshots project files before a turn, copying baseline contents to `<userData>/change-snapshots/<turnId>/before/` and recording SHA-256 hashes.
  - Excludes `.git` and `node_modules` directories, skips symbolic links, and enforces project-size safety limits (`20,000` files / `200 MB`).
  - Compares the post-turn filesystem against the baseline and produces `added`, `modified`, and `deleted` entries sorted by path.
  - Generates unified diffs with the `diff` package for text files; binary or very large files get a no-preview message while still being tracked and revertable through hashes and the baseline copy.
  - Caps diff text at `60,000` characters (preview cap `1 MB` per file) with a truncation marker.
  - Validates every target file before applying any revert, then restores baselines with temp-file + rename writes or removes added files. A conflicting file aborts the whole revert with no partial writes.
  - Removes snapshot directories when no pending files remain or when sessions/projects are deleted.
- **Shared change contracts** (`src/shared/contracts.ts`):
  - New timeline part kind `changes` / `ChangesPart` with a turn id, snapshot reference, and per-file entries (path, status, decision, diff, additions/deletions, binary flag, before/after hashes).
  - New typed API `chat.decideChanges(sessionId, turnId, action, paths?)` and IPC channel `chat:decide-changes`.
- **ChatService integration** (`src/main/chat/chatService.ts`):
  - Captures a baseline after the agent connection is ready and before the user message is recorded; if the baseline cannot be captured, the message is not sent and the composer shows the error, so the input is not lost.
  - Finalizes changes after normal completion, agent error, cancellation, close-chat, and app shutdown, so edits made before an interruption are still reviewable.
  - Persists a `changes` part with pending decisions when files changed; no part is added when the turn made no file changes.
  - Implements accept/revert for both live and detached history sessions, persisted through `timeline_parts` (the existing payload JSON column supports the new part kind; no SQLite migration was needed).
  - Locks change decisions while the current chat turn is still running.
  - Cleans up snapshots on delete-session/project-removal and keeps pending snapshots across app restarts.
- **IPC/preload/main wiring**: validated `chat:decide-changes` handler, preload method, and `snapshotRoot` at `<userData>/change-snapshots`.
- **UI** (`ChatTimeline.tsx`, `ChatView.tsx`, `styles.css`):
  - Change card header with total files, `+additions` / `−deletions`, pending-review count, and `Accept all` / `Revert all` buttons.
  - Per-file rows with status pills (`Added` / `Modified` / `Deleted`), decision pills (`Pending` / `Accepted` / `Reverted`), diff stats, `View diff` toggle, and per-file `Accept` / `Revert` buttons.
  - Colored unified diff viewer with meta, hunk, added, and removed line styling.
  - Confirmation dialogs before revert, with specific wording for deleting a newly added file and for reverting all pending files.
  - Inline error display on the change card for conflicts or unavailable baselines.
  - Review actions remain available in detached history after restart; diff content remains readable after accept/revert and after relaunch.
- **Mock ACP agent** (`tests/fixtures/mock-acp-agent.mjs`): added an `edit-files` prompt behavior that modifies, adds, and deletes project files to exercise the full change-review path in tests.

## Safety rules

1. **Baseline is pre-turn working tree.** Revert restores the file exactly as it was just before that turn, including edits the user had made before the agent started. It never resets to Git `HEAD`.
2. **All-or-nothing revert validation.** Before applying any revert, each target is classified as:
   - current content still matches the turn's after-state → restore/remove;
   - current content already matches the baseline → no-op;
   - anything else (including the path becoming a directory/symlink) → conflict.
   If any target conflicts, no file is changed for that action and the card shows the error.
3. **No automatic commits.** Accept only changes the decision stored in the transcript; project files and Git state are otherwise untouched.
4. **Added files require confirmation.** Removing files created during the turn is confirmed in the UI before the revert request is sent.
5. **Transparent limits.** Snapshots exclude `.git` and `node_modules` and skip symlinks. Projects over the file/size limit fail baseline capture with an error before sending; binary or very large files are tracked/revertable but show a preview-unavailable diff.
6. **Cleanup.** Snapshots are deleted once every file in the change set is accepted/reverted, and when a session or project is removed. Turn changes are finalized on close/shutdown so an interrupted turn's edits remain reviewable next launch.

## Deliberately deferred

- **P4 editor/explorer** remains later; P2 provides the review cards, diffs, and accept/revert actions, not a full file tree or Monaco editor.
- **Per-hunk accept/revert** and line-level staging are not included; decisions are per file or per turn.
- **Git-backed diff/commit/push** is not used; Git UI remains P5.
- **Attachment/rename of files** or file mode changes are not tracked; change detection is content/path based for regular files.
- **Orphan snapshot garbage collection after a crash** is not automated yet; normal exits, deletes, and project removals clean up snapshots.
- **Real DeepSeek Harness prompt validation** still depends on valid model authentication in the agent (same external HTTP 401 blocker noted in P0/P1). P2 UI/E2E verification uses the mock ACP agent.

## Verification

```powershell
npm run typecheck   # pass
npm test            # 46 unit tests across 7 files
npm run build       # pass
npm run test:e2e    # 4 Playwright Electron tests
```

New P2 unit coverage in `tests/unit/chatService.test.ts`:

- per-turn detection of added/modified/deleted files, unified diffs, sorted entries, and before/after hashes;
- per-file accept keeps the file and leaves other files pending;
- conflict on a file changed after the turn blocks that revert without altering the file;
- per-file revert of a modified file restores baseline content;
- revert-all restores modified/deleted files, including a pre-existing user edit, leaves accepted additions in place, and deletes the snapshot directory once nothing is pending;
- all-or-nothing refusal when one target in a revert-all conflicts;
- pending change cards after restart are readable as detached history and can be reverted using the persisted baseline snapshot.

New Electron E2E coverage (`tests/e2e/changes.spec.ts`):

- send `edit-files` to the mock agent and verify the `4 files changed` card with statuses and pending decisions;
- expand `src/init.luau` diff and verify removed/added line classes and syntax;
- accept one file, check it stays on disk and shows `Accepted`;
- revert an added file, verify the confirmation mentions deletion and the file is gone;
- revert all remaining files, verify pre-existing user content is restored and no pending decisions remain;
- relaunch and verify decisions and diff preview persist in detached history.

All existing P0/P1 tests continue to pass, including 3 previous E2E tests (project persistence + live ACP probe, chat allow flow, reject/cancel/Markdown).

## Next step

P3 — scaffold and toolchain: Luau template, `.rbxsetup.json`, Rokit pinning, Rojo + Wally, optional Selene / StyLua / Lune, local `git init`, and then verify Rojo build/sync with a real scaffolded project.
