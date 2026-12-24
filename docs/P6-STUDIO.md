# Placewright — P6 Studio Cockpit

**English** · [ไทย](./P6-STUDIO.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P0 Studio spike](./P0-SPIKES.md) · [P3 scaffold](./P3-SCAFFOLD.md)

## Summary

P6 adds a **Studio** workspace (Studio cockpit) that brings the Roblox loop into one place:

- **Rojo server**: start, stop, and inspect a real `rojo serve` process for the active project; port/URL/PID/version/output; consistent unavailable/error states and process cleanup on quit
- **Studio MCP connection**: discovers the installed Roblox Studio/StudioMCP, runs a persistent MCP stdio session, verifies the required cockpit tools, and reports **unavailable / unsupported / error / connected** accurately
- **Studio instances + playtest**: lists active Studio instances over MCP, selects between multiple instances, shows Edit/Play state, and starts/stops playtests via `start_stop_play`
- **Console**: streams output from `get_console_output` with polling, refresh, clear-view, errors, and timestamps
- **Screenshot**: captures the current Studio viewport via `screen_capture`, displays the returned image, and shows capture metadata
- **Truthful states**: Studio missing, Studio closed/no place open, MCP missing/failed, or missing required tools never show a false “ready” state; playtest/console/capture controls are disabled with clear explanations

## What was built

### MCP stdio client

- **`src/main/studio/studioMcpClient.ts`** (`StudioMcpClient`):
  - spawns `StudioMCP.exe --stdio` (or a test/override launcher via direct arguments; `.cmd` support through `buildCommandInvocation`), captures stdout/stderr, removes `ELECTRON_RUN_AS_NODE`
  - NDJSON JSON-RPC 2.0 protocol: `initialize` (`protocolVersion: 2025-06-18`, client info) → `notifications/initialized` → `tools/list`; correlates request ids, enforces per-request timeouts, answers incoming `ping`, rejects unknown server requests, and rejects pending calls on process exit
  - `callTool(name, arguments, timeout)` maps MCP tool errors (`isError` content) to exceptions; `extractMcpText` normalizes text/structured content
  - `close()` ends stdin and terminates the process tree (Windows `taskkill /T /F`); process exit resets state so the service can reconnect on a later refresh
- Required cockpit tools checked at connect time:
  - `list_roblox_studios`
  - `get_studio_state`
  - `start_stop_play`
  - `get_console_output`
  - `screen_capture`

### Studio service

- **`src/main/studio/studioService.ts`** (`StudioService`):
  - **Discovery**: scans `%LOCALAPPDATA%\Roblox\Versions\version-*` for `RobloxStudioBeta.exe` + `StudioMCP.exe`, preferring an installation with both, then Studio-only, then MCP-only; records version dir, Studio exe, MCP exe, `mcp.bat`, and whether an override was used
  - Integration overrides (developer/test hooks, also usable for unusual installs): `PLACEWRIGHT_STUDIO_MCP_PATH`, `PLACEWRIGHT_STUDIO_VERSIONS_DIR`, `PLACEWRIGHT_ROJO_PATH`
  - **Studio MCP states**: `unavailable` (missing Studio/MCP or bad override path), `connected` (tools verified), `unsupported` (required tools missing), `error` (spawn/handshake/process failure)
  - **Instance parsing**: `list_roblox_studios` results normalized to `{ id, name, mode, state, isPlaying, persistedToCloud, placeId, universeId, file }`; for up to 6 instances it also calls `get_studio_state` and merges mode/state/play inference (explicit booleans, `mode` values such as Play/Edit, state strings); failures of a state lookup do not hide the instance
  - **Closed-state message**: distinguishes Studio process not running (`Roblox Studio is closed…`), Studio running but no active place reported, and unknown process state; when Studios are present the message clears
  - **Playtest**: `setPlay(projectId, studioId, isStart)` calls `start_stop_play` with `{ studio_id, is_start }`, then returns fresh cockpit status
  - **Console**: `getConsole` calls `get_console_output`; parses plain text, JSON arrays/objects (`output`/`console`/`logs`/`lines`/`text`), and normalizes CRLF
  - **Screenshot**: `getScreenshot` calls `screen_capture` with `capture_id: PlacewrightCapture_<timestamp>`; extracts image data from MCP `image` content, embedded `resource.blob`, data URLs, or JSON base64 payloads; accepts PNG/JPEG/WebP/GIF; returns a `data:image/...;base64,...` URL (max ~25M chars), dimensions when present, timestamp, and caption note
  - **Rojo probe**:
    - finds a `default.project.json` (or the single root `*.project.json`; multiple without default → explicit error, none → guidance to scaffold)
    - resolves Rojo from `PLACEWRIGHT_ROJO_PATH`, PATH, then `~/.rokit/bin` (Rokit shim needs project context)
    - runs `rojo --version` with the project as cwd, so a project `rokit.toml` pinned toolchain resolves; reports actionable errors if Rokit cannot resolve Rojo
  - **Rojo lifecycle**:
    - one global Rojo server; allocates a free port starting at `34872` (tries 20 ports)
    - starts `rojo serve <projectFile> --port <port> --color never` through `ProcessSupervisor` with cwd project; captures stdout/stderr lines (ANSI stripped, last 80 lines)
    - waits up to 10s for the local TCP port before marking `running`; early exit/timeout becomes `error` with output/message
    - unexpected exit transitions to `error` with exit code + last output; intentional stop terminates the process tree through `ProcessSupervisor` and returns to `stopped`
    - starting a second project while the first is running is refused with a clear message; status for another project reports the running server's `projectId` so the UI can explain it; stop is available
    - `shutdown()` stops Rojo and closes the MCP session; main’s `before-quit` calls this before terminating other children
  - **Studio process detection**: uses Windows `tasklist.exe` for `RobloxStudioBeta.exe` (returns `null` if unavailable); used only to refine closed-state wording, never to claim ready

### IPC, preload, main

- New `studio` API/channels: `status(projectId, refresh?)`, `setPlay(projectId, studioId, isStart)`, `console(projectId, studioId)`, `screenshot(projectId, studioId)`, `rojoStart(projectId)`, `rojoStop(projectId)`.
- IPC validates project id / studio id strings and boolean `isStart`; `StudioService` is created in main with the shared `ProcessSupervisor`, app version, and logger; runtime adds `StudioService.shutdown()` to quit cleanup.
- No shell execution for Studio/Rojo commands; arguments are arrays passed to direct spawn/`buildCommandInvocation`; screenshot output is limited to image MIME data URLs and rendered as an `<img>` (CSP already permits `img-src 'self' data:`).

### Studio cockpit UI

- **Sidebar**: new **Studio** view (after Chat).
- **`StudioView.tsx`**:
  - states for no active project, missing project folder, initial loading, and initial load error
  - header shows active project + **Refresh cockpit**; status poll runs every 2.5s while the page is visible, skipping while an action is busy; manual refresh forces a fresh Rojo probe
  - **Rojo server card**: state pill, version, project file, port, PID, URL, launcher, output tail, hints, other-project warning; **Start Rojo** / **Stop Rojo** with busy/disabled states; error/unavailable states shown instead of fake running
  - **Roblox Studio card**: overall state pill (`Ready` / `Playing` / `Studio closed` / `No active place` / `Unavailable` / `Unsupported` / `MCP error`), accurate state message, MCP details (state, protocol, server/version, tool count, Studio process), installation paths, active instance selector when multiple, instance name/mode/state/file, Edit/Playing pill, and **Start Playtest** / **Stop Playtest** (disabled unless supported MCP + active studio; state-appropriate disabled button)
  - **Console card**: live view polled every 1.5s while an active supported Studio is selected; **Refresh**, **Clear** (view only), status/error banner, updated timestamp, `role=log` preformatted output; console polling stops and the view clears when Studio closes
  - **Screenshot card**: **Capture screenshot** (disabled unless ready), frame with returned image (`alt="Studio screenshot"`), capture time/dimensions/MIME/note, or a clear empty placeholder
  - action notices/errors are dismissible; each IPC action refreshes cockpit state; console text merge handles both cumulative and incremental server responses without duplicated lines
- **`App.tsx`/`Sidebar.tsx`**: Studio view routing; Code dirty guard still applies when leaving Code for Studio.
- **CSS**: two-column dashboard grid (Rojo/Studio on the first row, Console/Screenshot on the second), status pills, MCP details, console terminal, screenshot frame, responsive single-column fallback.

## Verification

```powershell
npm run typecheck   # pass
npm test            # 120 unit tests across 18 files
npm run build       # pass
npm run test:e2e    # 13 Playwright Electron tests
```

### New P6 unit coverage

- **`tests/unit/studioMcpClient.test.ts` (3)**:
  - real NDJSON handshake against a fixture MCP server (`2025-06-18`, server info, 5 tools), tool calls (list studios, console text, image content, play toggling state), clean close
  - closed-Studio behavior: `list_roblox_studios` returns empty, tool calls surface `isError` text, unknown tool errors
  - process exit during startup rejects `connect` and leaves the client not alive
- **`tests/unit/studioService.test.ts` (7)**:
  1. missing Studio + bad override path → `unavailable`, no false-ready state, screenshot rejected
  2. closed → open transitions with the persistent fake MCP: connected/supported, closed message, play/console/screenshot tool errors while closed; open list with instance details; console text changes; PNG screenshot extraction; play/stop state transitions (state file checked); unsupported tool set → `unsupported`, missing tools, clear error when calling controls
  3. crashed MCP process → `error` message, no false-ready, console rejected
  4. Rojo fake lifecycle: stopped probe (`Rojo 7.7.1`, `default.project.json`), start → running port/url/pid/output, real HTTP fetch to fake server, idempotent status, other-project running detection and start refusal, stop → stopped, supervisor empty
  5. missing Rojo project file, bad launcher/version error, and server startup failure → accurate unavailable/error states and no leaked process
  6. **real cached Rojo 7.7.1** in a scaffold-like temp project: `rojo serve` started, URL reachable via fetch, stopped cleanly (runs on this machine)
  7. **real StudioMCP proxy** when Studio is installed: connected, protocol `2025-06-18`, required tools present, `supported: true`; with Studio closed reports empty instances and the closed message (runs on this machine)

### New Electron E2E (`tests/e2e/studio.spec.ts`, 1 test)

Uses protocol-faithful fake `StudioMCP` and fake `Rojo` fixtures injected through environment overrides, with a state file to simulate Studio open/closed and play state:

- initial closed Studio: state message says closed/no active Studio, no instance panel, Capture/Refresh Console disabled, Rojo stopped
- Start Rojo → Running + URL + output; real HTTP request to parsed URL returns fake Rojo JSON; Stop Rojo → Stopped and buttons disabled
- fixture Studio opened + Refresh cockpit → Ready state, instance shown, Play enabled/Stop disabled, console picks up initial output via polling
- Start Playtest → state file `playing: true`, UI Playing/Mode Play, Stop enabled; new console line appears through live polling; manual refresh works
- Capture screenshot → `data:image/png;base64,...` image actually loads (`naturalWidth > 0`), card shows caption metadata
- Stop Playtest → state file `playing: false`, UI Editing, Start enabled/Stop disabled
- fixture Studio closed + Refresh → returns to accurate closed state, controls disabled, screenshot cleared, console shows unavailable message

Full regression suite: all 13 E2E tests pass, including P0–P5 flows.

### Real environment checks

- Roblox Studio installation: `%LOCALAPPDATA%\Roblox\Versions\version-f4c79f07a7ec40d0` with `RobloxStudioBeta.exe` and `StudioMCP.exe`; Roblox Studio was **not running** during checks.
- Real `StudioMCP.exe --stdio` via `StudioMcpClient` (unit test): handshake `protocolVersion: "2025-06-18"`, server `RobloxStudio 1.0.0`, required tools present (`supported: true`), `list_roblox_studios` empty; cockpit message accurately says Studio is closed. Direct inspection of the real proxy showed 47 tools (including the five cockpit tools).
- Real cached **Rojo 7.7.1** in a temp project with `rokit.toml`: `rojo serve` started on a free port, HTTP responded, stopped with no leaked process.
- Open-Studio validation (live `start_stop_play`, real `get_console_output`, real `screen_capture` image shape) could not be exercised because no Studio place was running in this session; these flows were verified end-to-end with a protocol-faithful MCP fixture. Response parsing is defensive (flexible state/console/image shapes) so the remaining check is against a real open place.
- Visual QA at 1320×900: closed-state cockpit (clear closed message, disabled controls, Rojo stopped) and ready cockpit (Rojo running with URL/output, Studio playing with instance panel, console text, screenshot frame rendered) reviewed; layout, contrast, and status messaging are clear.
- No test processes were left running after cleanup (the pre-existing Roblox `StudioMCP` process was not touched).

## Deliberate limits / deferred

- Placewright does not launch Roblox Studio or install the Rojo Studio plugin; the user opens Studio/place and connects the plugin manually. Rojo runs per project and serves the project file; plugin connection is owned by Studio.
- Live open-Studio playtest/console/screenshot response parsing is defensive and needs confirmation with a real open place; the fake fixture matches the documented MCP protocol and P0 schema.
- Console is **polled** (`get_console_output` every 1.5s) rather than pushed via MCP subscriptions; merging handles cumulative or incremental output, and closing Studio clears the local view.
- One global Rojo server at a time (multiple projects cannot run Rojo simultaneously from the cockpit); status clearly reports a server running for another project and refuses to start a second one.
- Screenshot support is image-only (PNG/JPEG/WebP/GIF) inline viewing; no save-to-disk button, video capture, or capture history. The MCP proxy may return other shapes in future Studio versions; those will surface as a clear “no image data” error instead of a false screenshot.
- No Studio tool exposure beyond the cockpit (no asset/script editing, execute Luau, input injection, etc.); no multi-instance aggregate console/screenshot (the selected instance is used; state lookups cap at the first 6 instances).
- Environment override variables exist for testing/custom installs, not as a UI setting; install/Rojo discovery errors are surfaced with guidance.
- P0–P6 roadmap is now implemented; remaining work is live-environment validation/hardening and future features outside the MVP plan.
