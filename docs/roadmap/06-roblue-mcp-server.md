# 06 — Expose Roblue as a Local MCP Server (`roblue mcp`)

| Field | Value |
| --- | --- |
| **Issue** | [#7](https://github.com/artzeeker/roblue/issues/7) |
| **Priority** | P2 (Ecosystem) |
| **Area** | MCP Server / External Agents |
| **Worktree Slug** | `roblue-mcp-server` |
| **Depends On** | None (naturally exposes [#3 (`02`)](./02-luau-game-kits.md) and [#4 (`03`)](./03-3d-forge-visual-qa-rbxmx-rig.md) when merged) |
| **Parallel-Safe With** | `08`, `09`, `10`, `11` |

## 1. Goal & Motivation

Today Roblue is an **MCP host/client** that connects to Roblox Studio MCP and custom MCP servers. Exposing Roblue *itself* as a local, token-authenticated **MCP server** (`roblue mcp`) lets developers who already live inside Claude Desktop, Claude Code, Codex, Cursor, or Grok Build drive Roblue's specialized Roblox capabilities (project environment, Rojo build/status, Studio playtest/console/screenshot, 3D Asset Forge & validation, and build-plan submission for desktop review) — turning Roblue into an open, local Roblox companion backend with zero cloud accounts or subscriptions.

## 2. Scope

### In Scope
- Lightweight stdio MCP bridge entrypoint invoked as `Roblue.exe mcp` (or dev CLI script) communicating with the running Roblue desktop instance over a **localhost named pipe (Windows) / Unix socket (fallback)** or loopback HTTP endpoint.
- Random high-entropy bearer token stored in `SecretVault`, issued/rotated/revoked in Settings > MCP & Cloud.
- Scoped MCP tools:
  - `list_projects` — registered local projects (metadata only, no secrets).
  - `get_project_environment` — Rokit/Rojo/Wally/Selene/StyLua/Studio status.
  - `rojo_status_and_build` — start/stop/status or verify `rojo build`.
  - `studio_list_instances`, `studio_playtest`, `studio_console`, `studio_screenshot` — strictly respecting Studio window selection and safety limits.
  - `list_and_validate_assets`, `export_asset`, `generate_procedural_asset` (draft saved locally, never auto-uploaded).
  - `submit_build_plan` — stores a proposed plan in Roblue for the user to review/approve inside the desktop UI.
- One-click **"Copy Setup"** config snippets for Claude Desktop, Claude Code (`claude mcp add`), Codex (`config.toml`), and Cursor/Grok Build (`.cursor/mcp.json`) in Settings > MCP & Cloud.
- Last-call diagnostic indicator (tool name, timestamp, success/error — no prompt payloads logged).

### Out of Scope
- Remote internet exposure (strictly loopback/named-pipe on the same PC).
- Auto-publishing places, buying items, saving places, or uploading to Open Cloud without explicit desktop user approval.
- Billing, accounts, or cloud key validation.

## 3. Existing Codebase Touchpoints

- `src/main/index.ts` — app startup argument detection (`mcp` subcommand bridge mode before creating BrowserWindow) and server lifecycle shutdown.
- `src/main/mcp/mcpService.ts` — existing MCP patterns and protocol version conventions.
- `src/main/security/secretVault.ts` — OS-encrypted bearer token storage.
- `src/main/environment/projectEnvironmentService.ts` — environment diagnostics.
- `src/main/studio/studioService.ts` — Studio MCP & Rojo operations.
- `src/main/assets/assetsService.ts` — asset validation/export/generation.
- `src/renderer/src/components/McpServersSection.tsx` & `src/renderer/src/components/SettingsView.tsx` — "Connect External AI" section with key generation/revoke and copy snippets.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/mcp/roblueMcpServer.ts`**:
   - Disabled or token-gated by default; binds strictly to a Windows named pipe (`\\.\pipe\roblue-mcp-<hash>`) or `127.0.0.1` ephemeral port (never `0.0.0.0`).
   - Constant-time bearer token check (`crypto.timingSafeEqual`) on every request; immediately reject missing/revoked tokens with HTTP 401 / JSON-RPC error.
   - Dispatch scoped read/action calls to existing services (`ProjectService`, `ProjectEnvironmentService`, `StudioService`, `AssetsService`).
   - Track bounded in-memory `lastCall` metadata (`toolName`, `timestamp`, `ok`, `errorCode`).
   - Cleanly close listener on app quit.
2. **Create `src/main/mcp/roblueMcpBridge.ts`**:
   - Minimal stdio JSON-RPC MCP server speaking MCP initialize / `tools/list` / `tools/call` over stdin/stdout (never write debug logs to stdout; use stderr only).
   - Reads `ROBLUE_MCP_TOKEN` from environment and forwards tool calls to the running Roblue desktop endpoint.
   - Returns clear human-readable errors when Roblue is closed, token is missing/revoked, or a tool fails.
3. **Hook `mcp` mode in `src/main/index.ts`**:
   - Detect `process.argv` containing `mcp` subcommand cleanly; run `roblueMcpBridge` without launching Electron GUI or taking the single-instance lock.
4. **Update Settings UI (`McpServersSection.tsx` / `SettingsView.tsx`)**:
   - Add **Local MCP Server (Connect Your AI)** card with: Enable/Disable toggle, Generate / Rotate / Revoke token actions, last-call indicator, and client tabs (`Claude Desktop`, `Claude Code`, `Codex`, `Cursor / Grok Build`) with one-click **Copy Setup** filling exact executable path (token masked on screen unless copied/revealed intentionally).
5. **Security guardrails**:
   - Never expose `secrets.vault.json`, API keys, GitHub tokens, or arbitrary shell execution.
   - Refuse `save_place`, `publish`, `upload_roblox`, or destructive file deletes via the external MCP bridge.

## 5. Acceptance Criteria

- [ ] Running the stdio bridge against an open Roblue instance passes MCP `initialize`, `tools/list`, and `tools/call` only when given a valid token.
- [ ] Revoking or rotating the token immediately rejects subsequent calls from existing clients.
- [ ] Closing Roblue makes the bridge return a clear "Roblue is not running" error without crashing.
- [ ] Server binds exclusively to loopback/named pipe (never exposed on LAN).
- [ ] Settings UI copies valid config snippets for Claude Desktop, Claude Code, Codex, and Cursor/Grok Build.
- [ ] Unit tests cover auth enforcement, constant-time token comparison, tool schema validation, and forbidden-action refusal.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/roblueMcpServer.test.ts tests/unit/mcpService.test.ts
```
