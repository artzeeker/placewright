# Placewright — P0 Foundation & Feasibility Spikes

**English** · [ไทย](./P0-SPIKES.th.md)

Related: [README](../README.md) · [Planning document](./PLAN.md)

## Summary

The P0 foundation is implemented and tested. The two external integrations were probed on this Windows machine; the findings and remaining validation steps are recorded below.

| P0 exit criterion | Status | Evidence |
|---|---|---|
| App launches; register/open a local project; list persists across restart | **Met** | Playwright Electron smoke test registers a temp project, relaunches the app, and confirms the project and active selection persist |
| Detect DeepSeek Harness and complete ACP launch → initialize → session/new → clean exit | **Met** | `scripts/acp-spike.mjs` and the in-app ACP probe both succeed against the installed DeepSeek Harness |
| Required ACP client capabilities and resume support documented | **Met (initial)** | Handshake with `clientCapabilities: {}` succeeds; agent capabilities recorded below; tool-use capabilities remain to be re-checked during a real prompt in P1 |
| Prompt → permission → cancel validated with a real agent | **Partially met / blocked by agent auth** | Protocol mechanics validated with a mock ACP agent (unit tests). A real DeepSeek Harness prompt currently fails inside the agent with HTTP 401 because its configured `deepseek-official` API key is rejected |
| Studio/Rojo integration path or fallback recorded | **Partially met** | `StudioMCP.exe --stdio` handshake, tool catalog, and `list_roblox_studios` verified. Live playtest/console/screenshot calls need an open Studio instance; Rojo verification belongs with the P3 scaffold |

## What was implemented

- **Electron app shell** (`src/main/index.ts`): single-instance lock (bypassed only for tests), secure `BrowserWindow` with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, navigation/window-open restrictions, denied renderer permission requests, and a strict production CSP injected at build time.
- **SQLite persistence** (`src/main/database`): built-in `node:sqlite` (`DatabaseSync`) with `PRAGMA user_version` migrations. No native module rebuild is required; Electron 45.8.2 bundles Node 24.24.0 with `node:sqlite`.
- **Project registry** (`src/main/projects/projectService.ts`): add local folders, validate and canonicalize paths, detect `.git`, persist open state, remove from workspace without deleting files, and mark missing folders. The active project and last-opened time persist.
- **Settings** (`src/main/settings/settingsService.ts`): custom DeepSeek Harness launcher path and active project id.
- **DeepSeek Harness detection** (`src/main/agents/deepseekHarnessDetector.ts`): searches `PATH`, then the known per-user install path, then accepts a manual override file or install folder (including `%LOCALAPPDATA%` expansion); runs `dsh --version` to confirm the launcher works.
- **Process supervisor** (`src/main/process/processSupervisor.ts`): tracks child processes, kills the Windows process tree with `taskkill /PID <pid> /T /F` on termination, and cleans up on app quit.
- **ACP client** (`src/main/acp/acpClient.ts`): wraps the official `@agentclientprotocol/sdk` 2.16.0 over newline-delimited JSON-RPC stdio. It passes `--profile acp` to the detected launcher, creates sessions with an absolute cwd, forwards session updates, defaults to rejecting permission requests when no handler exists, and supports cancel and clean process shutdown.
- **ACP connection test** (`src/main/acp/probeAcp.ts`): runs initialize and `session/new` only (no prompt), reports protocol version, agent info, capabilities, and config option names, then closes the process. The UI labels it as a transport check, not a model-auth check.
- **IPC and preload** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`): typed channels, context isolation, validated inputs, and `IpcResult<T>` responses.
- **React renderer** (`src/renderer`): sidebar, projects workspace (empty state, project cards, active-project panel, add/open/reveal/remove), agent and settings page (detection details, launcher override, ACP test result, application diagnostics), accessible labels, and dark desktop styling.
- **Structured logging** (`src/main/logging/logger.ts`): JSON lines under `<userData>/logs/placewright.log`, size rotation, and redaction for token-like keys and bearer strings.
- **Spike scripts**: `scripts/acp-spike.mjs` and `scripts/studio-spike.mjs`.

## DeepSeek Harness ACP findings

Environment observed:

- Installed DeepSeek Harness CLI: `C:\Users\<user>\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`
- `dsh --version`: `0.3.0-rc.5`
- ACP launch command: `dsh --profile acp` (the CLI help states it serves automation clients over Agent Client Protocol stdio)
- Windows launch requirement: `.cmd` must be started through `cmd.exe /d /s /c ""<path to dsh.cmd>" --profile acp"` with `windowsVerbatimArguments: true`. Naive `spawn(dsh.cmd, ...)` or `shell: true` splits the path at the space in `DeepSeek Harness` and fails with `The network path was not found.` / command-not-found.

`initialize` response (with `clientCapabilities: {}`):

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "deepseek-harness-acp", "version": "0.0.1" },
  "authMethods": [],
  "agentCapabilities": {
    "mcpCapabilities": { "http": true },
    "promptCapabilities": { "image": false, "audio": false, "embeddedContext": false },
    "sessionCapabilities": { "close": {}, "list": {}, "resume": {} }
  }
}
```

`session/new` succeeds and returns a session id plus config options:

- `model`: current value `["deepseek-official","deepseek-v4-flash"]`; options include groups for `deepseek-official`, `deepseek-account`, `opencode`, and `opencode-go`.
- `reasoning_effort`: options `off`, `low`, `high`, `max`.

Prompt finding:

- Sending a prompt with the default session configuration fails inside DeepSeek Harness with an ACP error: `Internal error: turn failed: Authentication Fails, Your api key: ****1598 is invalid` (HTTP 401). The agent's configured `deepseek-official` key is rejected.
- Passing an initial `model` config option in `session/new` was ignored by this agent (`currentValue` stayed `deepseek-official`), consistent with the agent not advertising `sessionCapabilities.options`. Do not rely on initial config options until this is verified.
- The `deepseek-account` model provider appears in the model list, but Placewright does not manage credentials and did not attempt to work around the agent's authentication.
- **No fs or terminal client capabilities were requested during initialize/session creation.** `clientCapabilities: {}` was accepted. Whether a real prompt triggers ACP `fs/*` or `terminal/*` client requests still needs to be checked once the agent has working model authentication.

What was validated without real model credentials (unit tests, mock ACP agent):

- initialize + session/new + streaming `session/update` chunks;
- permission request handling with an explicit option selected (allow);
- default permission behavior when no UI handler is attached (reports cancelled and lets the test agent proceed as rejected);
- cancel notification resolving an in-flight prompt with `stopReason: "cancelled"`;
- process cleanup after closing the connection.

## Roblox Studio MCP and Rojo findings

Studio installation observed:

- Roblox Studio content folder: `C:\Users\<user>\AppData\Local\Roblox\Versions\version-f4c79f07a7ec40d0`
- Includes `RobloxStudioBeta.exe`, `StudioMCP.exe`, and the generated launcher `C:\Users\<user>\AppData\Local\Roblox\mcp.bat`
- Studio was **not running** during this check.

`StudioMCP.exe --stdio` probe (`scripts/studio-spike.mjs`):

- Transport: stdio, newline-delimited JSON-RPC (MCP).
- `initialize` returns `protocolVersion: "2025-06-18"` and `serverInfo: { "name": "RobloxStudio", "version": "1.0.0" }`, capability `tools`.
- `tools/list` returns **47 tools**.
- Relevant tools are present:
  - `list_roblox_studios`
  - `get_studio_state`
  - `start_stop_play`
  - `get_console_output`
  - `screen_capture`
  - plus capture/save/place tools such as `capture_plugin_gui`, `video_capture`, `open_place`, `save_place`, `close_place`
- Calling `list_roblox_studios` with no Studio running returns `{"studios":[]}` without an error.

Remaining Studio validation:

- With a Studio instance open and a place loaded, run `npm run spike:studio` again and confirm `list_roblox_studios` is non-empty.
- Exercise safe calls such as `get_studio_state` first, then playtest/console/screenshot in P6. No fallback is needed yet: the stdio MCP transport and tool catalog are confirmed.

Rojo finding:

- Rokit is installed (`rokit 1.2.0`) and `rojo.exe` exists on `PATH` as a Rokit shim, but the current folder has no project `rokit.toml` declaring `rojo`, so `rojo --version` reports `Failed to find tool 'rojo' in any project manifest`.
- Expected resolution: the P3 scaffold writes a manifest (`rokit.toml` / toolchain config) with pinned Rojo/Wally versions, then verifies `rojo build` and Rojo sync. This is not blocking P0; record it as a P3 prerequisite.

## Tests and build

- `npm run typecheck` — passes (main, preload, renderer, tests).
- `npm test` — 31 unit tests pass across 6 files:
  - SQLite migrations and persistence
  - project registry validation, ordering, missing folders, non-destructive removal
  - settings persistence
  - DeepSeek Harness detection (PATH, default location, override file/folder, invalid path, failed version probe)
  - process supervisor lifecycle and duplicate handling
  - ACP client against a mock agent: streaming, permission allow, default reject, cancel, probe, failure handling
- `npm run build` — passes; Electron main/preload/renderer bundles built with production CSP.
- `npm run test:e2e` — 1 Playwright Electron test passes: launches the built app, registers a temp project through the folder picker (stubbed dialog), verifies Git/active project UI, runs the live ACP connection probe when DeepSeek Harness is ready, relaunches and verifies persistence.
- `npm run spike:acp` — handshake + session/new succeeds against the installed DeepSeek Harness.
- `npm run spike:studio` — StudioMCP handshake/tool catalog/`list_roblox_studios` succeeds.

## Running the app

```powershell
npm install
npm run dev          # Electron + Vite dev server
npm run build        # typecheck + production bundles in out/
npm run start        # preview the built app
npm test             # unit tests
npm run test:e2e     # build + Playwright Electron smoke test
npm run spike:acp    # DeepSeek Harness ACP spike (handshake + session/new)
npm run spike:studio # Studio MCP / Rojo environment check
```

To exercise a real prompt in the spike (uses the agent's model quota):

```powershell
node scripts/acp-spike.mjs --prompt "Reply with exactly OK and do not use tools." --permission reject --timeout 60000
```

## Remaining before P1 / P0 sign-off

1. **DeepSeek Harness real prompt.** Fix or switch the agent's model authentication outside Placewright (the app must not store model API keys), then verify real prompt → tool call/permission → cancel through ACP. Record whether file/terminal client capabilities are needed and implement only those in P1.
2. **P1 model/config options.** Decide how model selection should work through ACP if the agent supports it (for example `session/set_config_option`). Do not depend on initial `configOptions` unless verified with the agent.
3. **Studio with an open place.** Re-run `scripts/studio-spike.mjs` while Studio is running, confirm an active studio is listed, and capture the exact `studio_id` workflow for P6.
4. **Rojo project verification.** Validate with the P3 scaffold: pinned toolchain via Rokit, `rojo build`, and Rojo serve/sync into Studio.
