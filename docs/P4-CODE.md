# Placewright — P4 File Explorer, Monaco Editor & Review

**English** · [ไทย](./P4-CODE.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P2 change safety](./P2-CHANGES.md) · [P3 scaffold](./P3-SCAFFOLD.md)

## Summary

P4 adds a **Code** workspace to Placewright:

- a project **file explorer** with collapsible directories and refresh
- a local **Monaco editor** with Luau/Lua syntax highlighting, dirty tracking, save, reload, discard, and `Ctrl+S`
- a **Review** surface that collects agent change sets for the project, shows paired **before/after side-by-side diffs**, and supports per-file and per-turn accept/revert
- safe file access confined to the active project folder, and an unsaved-changes guard when leaving Code

The exit criteria are covered by unit and Electron E2E tests plus visual review of real screenshots: files can be opened, edited, and saved; agent changes are reviewed side by side and accepted or reverted.

## What was built

### Main process file service

- **`src/main/files/filesService.ts`** (`FilesService`):
  - `list(projectId)`: recursively lists files and directories within the project folder, directories first, names sorted; excludes `.git` and `node_modules`; skips symbolic links (and symlinked dirs); includes hidden files such as `.gitignore`/`.rbxsetup.json`; caps traversal at 8,000 nodes and 24 levels and reports `truncated: true`.
  - `read(projectId, relativePath)`: validates relative paths (rejects empty, `.`, `..`, absolute/traversal attempts, `.git`/`node_modules` segments), resolves the real project folder, rejects symlinks and non-regular files, enforces a **2 MB** editor limit, rejects NUL/binary content and invalid UTF-8, and returns `{ path, content, size, modifiedAt }` with forward-slash normalized paths.
  - `write(projectId, relativePath, content)`: only writes existing regular non-symlink files; rejects invalid/oversized content (2 MB); writes a temporary sibling file with exclusive create then atomically renames over the target, cleaning the temp file on error; returns `{ path, size, modifiedAt }`.
  - Clear errors for missing projects, missing folders/files, not-a-regular-file, symlink targets, binary/invalid UTF-8, and too-large files.
- **IPC/preload**: new `files.list`, `files.read`, `files.write` API and `files:list`, `files:read`, `files:write` channels; main wires `FilesService` into IPC. IPC validates project/path strings and content type.

### Side-by-side diff

- **`src/shared/sideBySide.ts`** (`buildSideBySideDiff`):
  - parses the unified diff already stored on P2 `changes` timeline files into paired rows with old/new line numbers
  - aligns delete/addition blocks by index (`change`, `delete`, `add`), preserves context lines, handles added/deleted files with `-0,0`/`+0,0` hunk starts, and handles content lines that begin with `--`
  - ignores the truncation marker and reports `truncated`/`note`; reports binary preview text as a note
- **`SideBySideDiff.tsx`**: renders the two-column Before/After table with line numbers, +/- markers, hunk headers, red deletion backgrounds, green addition backgrounds, and an empty-state/note fallback.

### Code workspace UI

- **Sidebar**: new **Code** view.
- **`CodeView.tsx`**:
  - no-project and missing-folder states with navigation back to Projects
  - explorer sidebar (Refresh button, directory expand/collapse, default-expanded directories, selected file highlight, unsaved dot, truncation note)
  - Editor/Review tabs and editor toolbar (Save, Discard, Reload, dirty badge, saved timestamp)
  - per-file open with unsaved-change confirmation; read errors with Retry; loading state
  - unsaved-changes guard when leaving Code via the sidebar or Review → Open Chat (`App.tsx`: `handleNavigate` + `codeDirty`); unmount cleanup clears the dirty flag
  - switching back from Review reloads the currently selected file (with confirmation if the editor has unsaved changes) so accepted/reverted results are reflected
- **`MonacoCodeEditor.tsx` + `lib/monaco.ts`**:
  - `monaco-editor@0.58.0` bundled locally via `electron-vite`/Vite (no CDN loader; works under CSP without remote requests)
  - targeted language registrations and file-extension mapping: Luau/Lua (`.luau`/`.lua` open with Monaco's Lua tokenizer and show a **Luau** badge), JSON, TOML/INI, Markdown, YAML, XML/Roblox XML, TypeScript/JavaScript, HTML/CSS, PowerShell/Shell; unknown text files open as plain text
  - editor worker + JSON worker configured through Vite `?worker` imports; custom `placewright-dark` Monaco theme matching the app
  - `Ctrl+S` editor command saves; dirty state tracked by comparing editor value to the last loaded/saved baseline; mount-once editor avoids cursor resets after Save
- **CSP adjustment** in `electron.vite.config.ts`: `style-src 'self' 'unsafe-inline'` for Monaco's inline style attributes and `worker-src 'self' blob:` for Vite worker URLs. Script CSP remains `script-src 'self'`, and `object-src`, `base-uri`, `form-action` restrictions are unchanged; no remote content is loaded.

### Review surface

- **`ReviewPanel.tsx`**:
  - loads all chat sessions for the active project via `chat.listSessions` + `chat.getSession`, extracts every `changes` part, sorted newest first; auto-refreshes when a `changes` part is created/updated while the panel is open; explicit Refresh button
  - groups turns with session title/time/pending count; **Accept all** / **Revert all**; per-file rows with status (`Added`/`Modified`/`Deleted`), diff stats, decision pill
  - selects a file to show a side-by-side diff with **Accept** / **Revert** per file
  - revert requires confirmation with P2 wording (restores modified/deleted files from the turn baseline; deletes newly added files); added-file revert confirmation says the file will be deleted
  - disables review actions while the session is busy; displays action/probe errors in an inline alert; decisions update in place through `chat.decideChanges`
  - empty state with **Open Chat**
- **Interplay with P2**: review actions reuse the same `ChatService.decideChanges` baseline/snapshot/conflict-protection engine as the chat timeline; decisions and files stay in sync with the Chat view.

## Verification

```powershell
npm run typecheck   # pass
npm test            # 94 unit tests across 13 files
npm run build       # pass
npm run test:e2e    # 8 Playwright Electron tests
```

New P4 unit coverage:

- `tests/unit/filesService.test.ts` (7): tree listing/exclusions/hidden files; Unicode UTF-8 read/normalized backslash paths; atomic save/empty file/no temp leftovers; traversal/absolute/excluded/unknown/directory write guards; binary/invalid UTF-8/2 MB limits and NUL content; symlink rejection; missing project/folder errors.
- `tests/unit/sideBySide.test.ts` (6): paired modifications with line numbers, added/deleted files with zero hunk starts, unbalanced blocks and content starting with `--`, binary note, truncated diffs, fallback note.

New Electron E2E coverage (`tests/e2e/code.spec.ts`):

- **Explorer/editor**: adds project, opens Code, verifies `.git`/`node_modules` are hidden, collapses/re-expands `src`, opens `src/init.luau`, confirms Luau badge and Monaco content, types with the real keyboard, saves to disk, verifies the unsaved badge, then attempts to leave via Projects: dialog can be dismissed (stays in Code with unsaved edit) or accepted (returns to Projects, disk unchanged, reopening Code shows no selection).
- **Review**: runs the mock agent's `edit-files` turn, opens Code → Review, verifies side-by-side Before/After columns and old/new lines, reverts `local-edit.luau` (disk restored), accepts `src/init.luau` (disk unchanged), reverts added `notes.luau` (diff shows only added row; file removed from disk), reverts deleted `obsolete.luau` (restored), and confirms the turn shows `All reviewed`.

Visual review:

- Captured the production Electron UI for both the editor and review states. The Luau file shows syntax colors and layout; the explorer fits cleanly; the review panel shows the turn list, per-file actions, and the two-column diff clearly at 1280×840.
- No leaked Electron/test processes after runs; temporary screenshots/debug scripts removed.

Build artifact note: Monaco is bundled locally; the renderer entry is larger (~6.9 MB) with separate worker chunks and a lazy JSON mode chunk. This is expected for the local desktop bundle; further lazy-loading/code-splitting of the Code view is optional optimization, not a P4 requirement.

## Deliberately deferred

- Creating, renaming, deleting, or moving files from the explorer (P4 is open/edit/save existing text files; agent-created/deleted files appear after Refresh/Review).
- Multiple editor tabs, split panes, workspace search, external filesystem watching, and persisted unsaved drafts.
- Full Luau LSP/type checking/semantic analysis (P4 uses Monaco's Lua tokenizer with Luau mapping and custom theme) and `.rbxmx` model parsing.
- Git staging/commit/history/branches/GitHub (P5).
- Studio/Rojo cockpit (P6).
- Live ACP session resume after restart (still history-only; active agent and per-session agent binding persist).
- Model/config selection UI per agent; DeepSeek Harness live prompt still depends on its agent-side credentials; omp remains validated live.

## Next step

P5 — Git and GitHub: staging, commit, history, commit graph, branches, remotes, and the agreed GitHub workflow on top of P3 local `git init` and the P4 Code workspace.
