# Roblue — Installed AI Agents (DeepSeek Harness & omp)

**English** · [ไทย](./AGENTS.th.md)

Related: [README](../README.md) · [Design System](./DESIGN-SYSTEM.md) · [Plan](./PLAN.md) · [P1 chat core](./P1-CHAT.md)

## Summary

Roblue now supports **two selectable ACP agents** instead of being hard-wired to DeepSeek Harness:

| Agent | Provider id | Launch command | Detection | ACP authentication |
|---|---|---|---|---|
| DeepSeek Harness | `deepseek-harness` | `dsh --profile acp` (`dsh.cmd` on Windows) | `PATH`, default per-user install path, manual override | No auto-auth method advertised |
| omp (Oh My Pi) | `omp` | `omp acp` | `PATH`, `%LOCALAPPDATA%\omp\omp.exe`, manual override | Automatically calls ACP `authenticate` with method id `agent` when the agent offers it (local credentials already configured under `~/.omp`) |

Roblue still does not run a model, store provider API keys, or take over agent credentials. Choosing an agent selects which installed agent new chats run through.

## What was built

- **Shared contracts** (`src/shared/contracts.ts`):
  - `AGENT_IDS` now includes `deepseek-harness` and `omp`, with `AGENT_PROVIDER_INFO`, `isAgentId()`, and `agentDisplayName()`.
  - `Settings` now stores `activeAgentId`, per-agent `agentOverridePaths`, and `activeProjectId`.
  - New API surface: `agent.list()`, `agent.probe(agentId, projectId?)`, `settings.setAgentOverride(agentId, path)`, `settings.setActiveAgent(agentId)`.
- **OmpDetector** (`src/main/agents/ompDetector.ts`):
  - Detects `omp` from `PATH` (Windows: `omp.exe`, `omp.cmd`, `omp.bat`, `omp`) and the default `%LOCALAPPDATA%\omp\omp.exe` location.
  - Accepts a custom launcher file or install folder and `%LOCALAPPDATA%` expansion.
  - Runs `omp --version` and normalizes `omp/19.8.12` to `19.8.12`.
- **AgentService registry** (`src/main/agents/agentService.ts`):
  - Provider definitions carry display name, description, launch args, and optional auto-authenticate method id:
    - DeepSeek Harness: `['--profile', 'acp']`, no auto-auth.
    - omp: `['acp']`, auto-auth method id `agent`.
  - `detectAll(overrides)` returns detections for both providers in stable order (DeepSeek Harness, omp).
  - `pickAutoAuthenticateMethod()` only returns a method when both the provider asks for it and the agent advertised it during `initialize`.
- **AcpClient** (`src/main/acp/acpClient.ts`):
  - Launch args are configurable (`args` option; default remains `['--profile', 'acp']` for compatibility).
  - New `authenticate(methodId)` sends ACP `authenticate` with timeout support.
  - Probe (`probeAcp.ts`) receives `args` and `autoAuthenticateMethodId`, performs optional auth between initialize and `session/new`, and remains prompt-free.
- **ChatService** (`src/main/chat/chatService.ts`):
  - New chats use `settings.getActiveAgentId()` and persist that `agentId` on the session. Existing chats keep the agent they were created with.
  - Connection flow: detect the session's agent with its own override path, launch with the provider's args, initialize, auto-authenticate only when the provider requests an offered method, then `session/new`.
  - Error/credential hints now name the actual session agent (for example `omp rejected its model credentials...`).
  - `ChatServiceDeps` now takes an `AgentService` instead of a single DeepSeek Harness detector.
- **SettingsService** (`src/main/settings/settingsService.ts`):
  - Stores `agent.activeId` plus per-agent override keys (`agent.overridePath.<agentId>`).
  - Falls back to the legacy `agent.overridePath` key for DeepSeek Harness and clears that legacy key when the override is updated/cleared.
  - Active agent defaults to DeepSeek Harness; switching to omp persists across restarts.
- **IPC / preload / main**:
  - `agent:list` (detect all providers with their overrides), `agent:probe(agentId, projectId?)`, `settings:set-agent-override(agentId, path)`, `settings:set-active-agent(agentId)`.
  - Main constructs an `AgentService` with real detectors and injects it into IPC and ChatService.
- **UI**:
  - **Agent & Settings** now shows an **AI agents** picker (radio cards) with both detections, status, version, launcher path, and an "Active for new chats" badge.
  - The active agent card below the picker keeps the existing custom launcher input/ACP probe; selecting a different agent swaps the details and override field to that agent.
  - **Chat** header has an **Agent for new chats** selector showing both agents (with `(not ready)` when applicable), so switching does not require leaving the chat page; existing chats keep their original agent.
  - Session labels, message labels, welcome text, composer aria-label/placeholder, and error hints use the session's agent name (`DeepSeek Harness` or `omp`) instead of a hard-coded name; sidebar shows the active agent.
  - Legacy E2E selectors still work: DeepSeek Harness remains the default active agent, the active override field label remains `Custom launcher path (optional)`, and probe is still `Test ACP connection`.

## Real omp validation on this machine

Installed omp: `C:\Users\<user>\AppData\Local\omp\omp.exe`, version `omp/19.8.12`.

`npm run spike:omp` (new script `scripts/omp-acp-spike.mjs`) confirms live:

- Protocol: ACP v1.
- `agentInfo`: `{ "name": "omp", "title": "omp", "version": "19.8.12" }`.
- `authMethods`: `[{ "id": "agent", "name": "Use existing local credentials", ... }]`; `authenticate` with method id `agent` succeeds (`{}`).
- Capabilities: `loadSession: true`, MCP `http`/`sse`, prompt `image` + `embeddedContext`, session `list` / `fork` / `resume` / `close`.
- `session/new` returns config option ids `mode`, `model`, `thinking` and modes `default` / `plan`.
- A real prompt (`Reply with exactly OK and nothing else. Do not use tools.`) completed with `stopReason: "end_turn"` and assistant text `OK`, with update kinds `available_commands_update`, `session_info_update`, `agent_message_chunk`, and `usage_update`; zero permission requests.

DeepSeek Harness live status is unchanged: handshake/session work, while a real prompt still fails inside the agent with HTTP 401 for its configured `deepseek-official` key. Because of that, omp is now a practical alternative while DeepSeek Harness credentials/model configuration are fixed outside Roblue.

## Tests

- `npm run typecheck` — pass.
- `npm test` — **81 unit tests across 11 files**, including:
  - `ompDetector.test.ts` (6): not found, PATH, default `%LOCALAPPDATA%\omp`, override folder/file, env expansion, invalid/broken version probe.
  - `agentService.test.ts` (3): provider metadata (`--profile acp` vs `acp`, auth method ids), per-provider override detection, auto-auth selection only when offered.
  - `acpClient.test.ts` (+2): custom args + ACP auth before session; probe auto-auth when requested.
  - `chatService.test.ts` (+1): new chat binds to selected `omp`, mock omp agent requires authentication before `session/new`, succeeds, and a later active-agent switch does not change the existing chat's agent.
  - `settingsService.test.ts`: per-agent overrides, active agent validation/persistence, legacy DSH override fallback/migration.
- `npm run build` — pass.
- `npm run test:e2e` — **6 Electron tests**, including new:
  - Select omp in Agent & Settings, save a custom launcher, run the ACP probe (mock omp enforces the `agent` auth method), open Chat, verify the header selector is `omp`, create a chat, send a message, approve permission, get `Allowed!`, verify sidebar shows omp, relaunch and confirm active-agent selection and chat transcript persist with omp labels.
  - Existing 5 E2E tests continue passing.
- `npm run spike:omp` — real omp handshake/auth/session passes (and the real prompt was verified with the same flow).

## Deliberate limits / next

- Model/config selection UI for each agent is still future work; chats use each agent's default model/config (omp currently uses its local `~/.omp` configuration).
- Cross-restart ACP session resume/load is still not wired; transcripts remain history-only after relaunch, though the active agent and per-session agent binding persist.
- ACP fs/terminal client capabilities remain `{}` until a live agent flow needs them.
- P0–P6 are implemented, including the P4 file explorer/Monaco editor, P5 Git UI, and P6 Studio cockpit, plus security/stability/performance hardening (repo hygiene, ESLint/Prettier, Electron packaging/CI, async `ProcessSupervisor` shutdown, screenshot validation/save, and console-clear baseline).
