# Placewright — P3 Scaffold & Toolchain

**English** · [ไทย](./P3-SCAFFOLD.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P2 change safety](./P2-CHANGES.md)

## Summary

P3 scaffold and toolchain is implemented and covered by unit and Electron end-to-end tests. A **New project** wizard creates a Rojo-ready Luau project with a pinned Rokit toolchain, a versioned `.rbxsetup.json` manifest, optional Selene/StyLua/Lune support, optional local Git initialization, and optional Rokit installation plus a Rojo build check.

Scaffolding is safe by construction: the target must be a new folder or an existing empty folder, every file is written with exclusive-create semantics, non-empty targets are refused before any write, and Git failures roll back created files. Paths with spaces and Thai/Unicode characters are supported and tested.

## What was built

- **Shared contracts** (`src/shared/contracts.ts`): `ScaffoldCreateRequest`, `ScaffoldTemplateId` (`luau-rojo-basic`), `RbxSetupManifest` schema v1, `ScaffoldPreflight`, `ToolchainOutcome`, `ScaffoldCreateResult`, and scaffold preflight/create API types/channels.
- **Pinned versions** (`src/main/scaffold/toolchainPins.ts`):
  - Rojo `rojo-rbx/rojo@7.7.1`
  - Wally `UpliftGames/wally@0.3.2`
  - Selene `Kampfkarren/selene@0.33.0` (optional)
  - StyLua `JohnnyMorganz/StyLua@2.6.0` (optional)
  - Lune `lune-org/lune@0.11.2` (optional)
  - `rokit.toml` includes required Rojo + Wally and only the selected optional tools.
- **Manifest schema v1** (`src/main/scaffold/manifest.ts`):
  - `.rbxsetup.json` records `schemaVersion: 1`, template id/name/version, project name, `createdAt`, generator name/version, toolchain manager/manifest/pinned tool specs (including `null` for unselected optional tools), and the `gitInit` option.
  - `readManifest(projectDir)` reads and validates a manifest back from disk, with explicit errors for missing files, invalid JSON, unsupported schema versions, and malformed toolchain fields.
- **Template planner** (`src/main/scaffold/template.ts`): generates the starter files:
  - `default.project.json` (DataModel with `ReplicatedStorage.Shared`, `ServerScriptService.Server`, `StarterPlayer.StarterPlayerScripts.Client`)
  - `src/shared/init.luau`, `src/server/init.server.luau`, `src/client/init.client.luau`
  - `rokit.toml`, `wally.toml`, `.gitignore`, `README.md`, `.rbxsetup.json`
  - conditionally `selene.toml`, `stylua.toml`, and `scripts/hello.luau` (Lune)
- **ToolchainService** (`src/main/scaffold/toolchainService.ts`):
  - Preflight detects Rokit and Git (PATH plus default `~/.rokit/bin` and common Git install locations), parses versions, and returns actionable missing/broken messages.
  - `git init` runs locally in the new project only; no commit or remote is created.
  - Toolchain installation is only attempted when the caller explicitly requests it (wizard checkbox). It runs `rokit install` inside the project, verifies every selected tool shim (`--version`), then runs `rojo build default.project.json -o <temp>` and checks a non-empty output; the temporary build file is removed.
  - Failure guidance covers missing Rokit, untrusted first-time tools (extracts the tool name and suggests `rokit trust <owner>/<repo>`), network failures, verification failures, and Rojo build failures. It never bypasses Rokit trust checks.
- **ScaffoldService** (`src/main/scaffold/scaffoldService.ts`):
  - Validates project names (length, Windows illegal characters, trailing dot/space, reserved names) while allowing spaces and Unicode.
  - Validates parent folder and refuses non-directory, symlink, or non-empty targets with an explicit message; existing empty folders are allowed.
  - Checks required prerequisites before writing when Git or toolchain install is requested.
  - Writes every file with `flag: 'wx'` and rolls back created files/directories (and `.git` when present) if writing or `git init` fails. An existing empty target folder is preserved on rollback.
  - Toolchain install problems do **not** delete the created project: the project is returned with `toolchain` details and guidance so the user can finish installation manually.
  - `preflight()` is exposed for the wizard.
- **IPC/preload/main** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`, `src/main/index.ts`):
  - `scaffold:preflight` and `scaffold:create` handlers validate request shape, register the created folder as a project, make it active, and return the created result plus project DTO.
- **Scaffold wizard UI** (`src/renderer/src/components/ScaffoldWizard.tsx`, `ProjectsView.tsx`, `App.tsx`, `styles.css`):
  - **New project** button in the Projects header and empty state (alongside existing **Add project**).
  - Modal form with project name, parent folder picker/manual path, live target preview, template card, optional Selene/StyLua/Lune checkboxes, Rokit/Git preflight status rows, explicit Git and "Install pinned tools with Rokit now" checkboxes, and inline validation.
  - Result step shows project path, template/version, manifest schema, Git status, optional tools, pinned toolchain specs, and toolchain result (ready with build verified / needs attention with error + guidance / skipped with manual command).
  - **Add project** remains available for registering an existing local folder.

## Safety and behavior

- **Never overwrite:** a non-empty target is rejected before any files are written; re-running the wizard against the same target fails and leaves the existing scaffold and manifest untouched. Existing empty target folders are accepted; non-folder collisions are refused.
- **Rollback:** if writing files or `git init` fails, created files, created folders, and a newly created `.git` are removed. Pre-existing empty target folders are left in place and empty.
- **Explicit toolchain install:** the wizard defaults the install checkbox to checked only when Rokit is available, but the user can uncheck it. The main process only runs `rokit install` when `installToolchain: true`; skipped installs return a manual command. Placewright does not modify system PATH or trust tools on the user's behalf.
- **Tool approval:** Rokit's trust policy is respected. When a tool such as Wally has not been trusted, the result includes the exact `rokit trust <owner>/<repo>` guidance and the project remains usable; the user can run it and `rokit install` manually.
- **Manifest is the record:** `.rbxsetup.json` is written with schema version 1 and all chosen options. It is a record of the scaffold, not a replacement for `rokit.toml` or `wally.toml`.
- **No commit/remote:** Git initialization creates a repository only. No commit, branch rename, remote, or push is performed.
- **Preflight honesty:** missing Rokit or Git is reported with clear remediation; the wizard disables the relevant option rather than pretending it is available.

## Verification

```powershell
npm run typecheck   # pass
npm test            # 67 unit tests across 9 files
npm run build       # pass
npm run test:e2e    # 5 Playwright Electron tests
```

New P3 unit coverage:

- `tests/unit/scaffoldService.test.ts` (10 tests): name validation; full scaffold in a Thai/spaced parent path; pinned tools/manifest roundtrip; Rojo project JSON and generated files; optional tools omitted; refusing non-empty targets, collisions, and re-runs without overwriting; existing empty folders; missing Git/Rokit prerequisites; rollback on Git failure; toolchain-attention result; manifest errors.
- Real cached-toolchain integration test: creates the starter project and runs `rojo build default.project.json -o <temp>` using `~/.rokit/bin/rojo.exe`; passes on this machine (Rojo 7.7.1, output contains `<roblox`).
- `tests/unit/toolchainService.test.ts` (11 tests): preflight success/missing/broken launcher/default home fallback; Git init success/failure/missing; Rokit install success with all tool checks and Rojo build check; untrusted-tool guidance (`rokit trust UpliftGames/wally`); network guidance; tool verification failure; Rojo build failure; missing Rokit install remediation.

New Electron E2E coverage (`tests/e2e/scaffold.spec.ts`):

- Opens the scaffold wizard from Projects, fills a Thai project name, chooses parent via the folder dialog, confirms live target preview and preflight with fake Rokit/Git shims.
- Selects optional Lune (Selene and StyLua default on), leaves Git and toolchain install checked, creates the project, and verifies the result step: `Project created`, template/manifest info, `Initialized locally`, `Toolchain ready.`, pinned tool specs, and Rojo build check passed.
- Verifies files on disk, `.rbxsetup.json` schema/tool choices, `rokit.toml` Lune pin, `default.project.json` name, and real `git rev-parse --is-inside-work-tree`.
- Confirms the new project appears as Active/Git repository in Projects, then reopens the wizard against the same target and verifies an inline "not empty" error and untouched manifest/project JSON; cancels cleanly.

Live environment notes:

- Real cached Rojo build succeeds for the generated template; no network was needed for that check because Rojo 7.7.1 is already in Rokit's trusted cache.
- A live `rokit install` on this machine stops at Rokit's trust check for `UpliftGames/wally` (the cached tools Rojo/Selene/StyLua/Lune are trusted; Wally is not). Placewright reports that as actionable guidance with the exact trust command instead of bypassing it. The toolchain install flow itself is covered with injected fake runner/shim tests and a fake-toolchain E2E.

## Deliberately deferred

- **P4 file explorer and Monaco editor**.
- **P5 Git panel/GitHub workflow** (P3 only does local `git init`).
- **Multiple templates** (P3 ships the single `luau-rojo-basic` template; the manifest already records template id/version).
- **Scaffolding into a non-empty folder** (explicitly refused in P3; a future merge/adopt wizard can handle it safely).
- **Automatic Wally dependency installation** (`wally install`) and CI workflow generation.
- **Rokit trust changes, tool updates, or system PATH edits** — left to explicit user action.
- **Live DeepSeek Harness prompt validation** remains gated on the agent's model authentication, as in P0–P2.

## Next step

P4 — file explorer, Monaco editor, and the full change-review surface on top of the existing per-turn baseline/diff/revert engine.
