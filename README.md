# Placewright

**English** · [ไทย](./README.th.md)

> **AI-native desktop studio for building Roblox games with AI agents installed on your machine.**

Placewright is a Windows desktop app that brings project scaffolding, an ACP chat client for AI agents already installed on your machine, code review, Git, and Roblox Studio connectivity together in one workspace.

> [!NOTE]
> **Status: early development.** The full P0–P6 roadmap is implemented: app shell, local project registry, selectable installed AI agents (**DeepSeek Harness** and **omp**), persistent chat sessions, streaming Markdown replies, tool-call cards, inline permission prompts, cancel, per-turn baseline tracking, colored diffs, accept/revert, a Luau+Rojo scaffold wizard with versioned `.rbxsetup.json`, pinned Rokit toolchain, optional Selene/StyLua/Lune, local Git init, Rojo build verification, a **file explorer**, a locally bundled **Monaco editor** (Luau/Lua highlighting, edit/save/dirty guards), a **side-by-side review surface** with per-file/turn accept and revert, a **Git workspace** with staging/commit, commit graph/history, branches, remotes, push/fetch/fast-forward pull, conflict surfacing, and GitHub CLI flows without storing tokens, and a **Studio cockpit** with Rojo server start/stop, truthful Studio MCP connection states, playtest start/stop, console stream, and screenshot capture/viewing. DeepSeek Harness live prompt validation still depends on valid model authentication in that agent; omp is validated live through ACP auth and a prompt. See [docs/PLAN.md](./docs/PLAN.md), [P0 findings](./docs/P0-SPIKES.md), [P1 chat core](./docs/P1-CHAT.md), [P2 change safety](./docs/P2-CHANGES.md), [P3 scaffold](./docs/P3-SCAFFOLD.md), [P4 Code](./docs/P4-CODE.md), [P5 Git & GitHub](./docs/P5-GIT.md), [P6 Studio](./docs/P6-STUDIO.md), and [AI agents](./docs/AGENTS.md).

## Why Placewright

- **Bring your own AI agent** — chat with an AI agent installed on your machine through the Agent Client Protocol (ACP). Placewright runs no model and stores no model API keys. **DeepSeek Harness** and **omp** are supported as selectable providers; choose the active agent in Agent & Settings or the Chat header.
- **Many games, one workspace** — every project is its own folder and Git repository.
- **One-click scaffolding** — Rojo, Rokit, Wally, linting, formatting, and Studio MCP ready from the start.
- **Review before you commit** — file explorer, editor, and side-by-side diffs for every AI change.
- **Git built in** — staging, commits, history, commit graph, branches, remotes, and GitHub publish/pull-request flows through the installed GitHub CLI.
- **Direct Studio connection** — playtests, console output, and screenshots through the official Roblox Studio MCP server.

## Planned features

- Workspace and project manager for local repositories; GitHub-backed projects are planned after the local workflow
- Scaffold wizard with a Luau + Rojo template, versioned `.rbxsetup.json`, pinned Rokit toolchain (Rojo + Wally), optional Selene/StyLua/Lune, optional local Git init, and a Rojo build check
- ACP chat client for installed AI agents (DeepSeek Harness and omp): auto-detection and per-agent launcher overrides, ACP auto-authentication where offered, local chat sessions and transcripts, streaming Markdown replies, tool-call cards, inline permission prompts, cancel, and close/delete controls
- Project-level agent guidance: an editable instructions file telling the agent that files are the source of truth and Studio MCP is for inspecting, playtesting, and asset work
- Per-turn change review: filesystem baseline snapshot, changed-file cards, colored diffs, and accept/revert per file or per turn without auto-commit
- File explorer, local Monaco editor (Luau/Lua highlighting, save/discard/reload, unsaved guards), and a Review surface with side-by-side before/after diffs and per-file or per-turn accept/revert
- Git panel with staging/commit, history and commit graph, branch management, remotes with fetch/push/fast-forward pull, conflict surfacing, and GitHub publish/pull-request flows via GitHub CLI (no token storage)
- Studio cockpit: Rojo server start/stop/status, accurate Studio MCP connection states (missing/closed/unsupported/ready), playtest start/stop, console stream, and screenshot capture/viewing

## How it works

```text
Placewright (Electron · ACP client)
├─ ACP chat ────── installed agent (DeepSeek Harness or omp) via ACP over stdio
│                   └─ agent owns model access, authentication, and credentials
├─ Studio MCP ──── official built-in Roblox Studio MCP server (stdio)
├─ Rojo ────────── file sync and builds
├─ Git / GitHub ── local repositories, remotes, and GitHub CLI flows
└─ Project core ── templates and .rbxsetup.json manifest
```

- **Local-first** — projects and app metadata stay on your machine; model access and credentials stay with your agents. Agents may use cloud or local models.
- **Placewright is an ACP client, not a model runtime** — it connects to agents already installed on your PC (DeepSeek Harness and omp), without bundling a model or managing provider API keys.
- **Files are the source of truth** — code lives in files and syncs to Studio through Rojo. Studio MCP is used for inspection, playtesting, and asset work.
- **Windows 10/11** — the app targets Windows desktop first.

## Roadmap

- [ ] **P0** — Foundation implemented (app shell, workspace, project registry, agent detection, ACP handshake test). Remaining: live DeepSeek Harness prompt/permission run with working agent auth, Studio tool calls with Studio open, and Rojo verification with the P3 scaffold — see [P0 findings](./docs/P0-SPIKES.md)
- [x] **P1** — ACP chat core implemented and tested (sessions, streaming Markdown, tool cards, permissions, cancel, transcript persistence, process cleanup, plus selectable agents and omp auto-authentication). Verified with a mock ACP agent and a live omp prompt; live DeepSeek Harness prompt remains gated on that agent's model auth — see [P1 chat core](./docs/P1-CHAT.md) and [AI agents](./docs/AGENTS.md)
- [x] **P2** — Change safety implemented and tested (per-turn baseline snapshots, changed-file detection, colored diffs, accept/revert per file and per turn, conflict protection, snapshot cleanup). Verified with the mock ACP agent; live DeepSeek Harness prompt remains gated on agent model auth — see [P2 change safety](./docs/P2-CHANGES.md)
- [x] **P3** — Scaffold and toolchain implemented and tested (New project wizard, Luau+Rojo starter, schema v1 `.rbxsetup.json`, pinned Rokit/Rojo/Wally + optional Selene/StyLua/Lune, safe non-overwriting targets with rollback, Unicode paths, local Git init, preflight, Rokit install + Rojo build verification with guidance). Real Rojo 7.7.1 build verified; first-time Rokit tool trust is surfaced as guidance instead of bypassed — see [P3 scaffold](./docs/P3-SCAFFOLD.md)
- [x] **P4** — Code workspace implemented and tested (secure project file listing/read/atomic save, collapsible explorer, locally bundled Monaco editor with Luau/Lua highlighting, dirty state, Ctrl+S/save/discard/reload, unsaved navigation guard, and a Review surface with side-by-side before/after diffs plus per-file/per-turn accept/revert). Verified with unit tests, Electron E2E, and screenshots — see [P4 Code](./docs/P4-CODE.md)
- [x] **P5** — Git and GitHub implemented and tested (status/staging/commit, history + commit graph + commit detail/patch, branches with create/switch/safe-delete, remotes, fetch/push/fast-forward pull, conflict surfacing/resolution, GitHub CLI reuse for publish + PR creation/reuse + open links; destructive actions confirmed; no stored tokens). Verified with unit tests, Electron E2E, local bare remotes, fake `gh`, and real read-only `git`/`gh` checks — see [P5 Git & GitHub](./docs/P5-GIT.md)
- [x] **P6** — Studio cockpit implemented and tested (Rojo serve start/stop/status with process cleanup and output, Studio MCP stdio client with required-tool validation, accurate unavailable/closed/unsupported/error/ready states, active Studio instance selection, playtest start/stop, polled console output, screenshot capture/viewing, and clean shutdown). Verified with unit tests (including real cached Rojo and real StudioMCP closed-state handshake), Electron E2E with protocol-faithful fixtures, and screenshots — see [P6 Studio](./docs/P6-STUDIO.md)

The suggested MVP cut was **P0–P3**; P4, P5, and P6 are now also implemented, completing the roadmap. See [docs/PLAN.md](./docs/PLAN.md) for scope, acceptance criteria, and decisions.

## Development

Prerequisites: Windows 10/11, Node.js 22.12+ (verified on Node 26 and Electron 45), and npm. DeepSeek Harness and Roblox Studio are separate installations; they are not bundled with Placewright.

```powershell
npm install
npm run dev          # Electron + Vite dev server
npm run build        # typecheck + production bundles in out/
npm run start        # preview the built app
npm test             # unit tests (Vitest)
npm run test:e2e     # build + Playwright Electron smoke test
npm run spike:acp    # DeepSeek Harness ACP handshake/session spike
npm run spike:omp    # omp ACP handshake/auto-auth/session spike
npm run spike:studio # Studio MCP / Rojo environment check
```

Current stack: Electron, TypeScript, React, SQLite (via built-in `node:sqlite`), the Agent Client Protocol (ACP), the Model Context Protocol (MCP for Roblox Studio), Git/GitHub CLI, Rojo, and Monaco Editor 0.58 bundled locally for the Code workspace.

Implementation records: [P0 foundation and spikes](./docs/P0-SPIKES.md) · [P1 ACP chat core](./docs/P1-CHAT.md) · [P2 change safety](./docs/P2-CHANGES.md) · [P3 scaffold and toolchain](./docs/P3-SCAFFOLD.md) · [P4 Code workspace](./docs/P4-CODE.md) · [P5 Git & GitHub](./docs/P5-GIT.md) · [P6 Studio cockpit](./docs/P6-STUDIO.md) · [Installed AI agents](./docs/AGENTS.md).

## Disclaimer

Placewright is an independent project. It is not affiliated with, endorsed by, or sponsored by Roblox Corporation. ROBLOX and Roblox Studio are trademarks of Roblox Corporation. All other product names are the property of their respective owners.
