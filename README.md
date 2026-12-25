# Placewright

**English** · [ไทย](./README.th.md)

> **AI-native desktop studio for building Roblox games with AI agents installed on your machine.**

Placewright is a Windows desktop app that brings project scaffolding, an ACP chat client for AI agents already installed on your machine, code review, Git, and Roblox Studio connectivity together in one workspace.

> [!NOTE]
> **Status: P0–P6 + Quiet Studio UI + Hardening complete.** Placewright includes: a **Quiet Studio** dark desktop UI with a global Top Control Bar (`Playtest` / `Capture` / `Rojo`), collapsible 56px sidebar rail (`Ctrl+B`), and `Ctrl+K` Command Palette; local project registry with folder relocation and **Clone repo**; selectable installed AI agents (**DeepSeek Harness** and **omp**) with ACP auto-authentication and session resume/reconnect; persistent chat sessions with **search, pin, inline rename, Markdown export, message queue**, streaming Markdown (with copy-code, Retry, Edit & Resend), `@file` autocomplete, Prompt Starters, collapsible **Studio Drawer** (`Send latest error to AI`), editable `AGENTS.md` project guidance, ACP `plan` / token usage / `configOptions` controls, inline permission prompts with SQLite **Permission Audit**, optional **Desktop Notifications**, and per-turn change safety with baseline pruning, conflict protection, and accept/revert; a Luau+Rojo scaffold wizard with versioned `.rbxsetup.json` and pinned Rokit toolchain; a **Code workspace** with lazy-loaded Monaco, a native **Luau Monarch tokenizer**, multi-tab editing, File CRUD, live **File Watcher**, **Quick Open (`Ctrl+P`)**, **Workspace Search (`Ctrl+Shift+F`)**, **StyLua Format**, **Selene Lint**, and side-by-side Review; a **Git & GitHub workspace** with staging/commit/amend, **Stashes**, history graph, working-tree diffs, discard, conflict continue/abort, local Git identity setup, and GitHub CLI publish/custom PR flows; a **Studio cockpit** (36 MB MCP framing, async process management, Rojo server, playtest, console stream, screenshot capture & save); plus ESLint, GitHub Actions CI, and Windows NSIS/portable packaging with custom icons. Remaining live-environment checks: Roblox Studio playtest/console/screenshot with a real open place, live GitHub publish/PR against a test repo, and DeepSeek Harness live prompt once authenticated in that agent. See [docs/PLAN.md](./docs/PLAN.md) and the implementation notes below.

## Why Placewright

- **Bring your own AI agent** — chat with an AI agent installed on your machine through the Agent Client Protocol (ACP). Placewright runs no model and stores no model API keys. **DeepSeek Harness** and **omp** are supported as selectable providers; choose the active agent in Agent & Settings or the Chat header.
- **Many games, one workspace** — every project is its own folder and Git repository.
- **Dependencies before features** — every project has a ComfyUI-style environment checklist (Rokit, Rojo, Wally, Selene, StyLua, Lune, Git, GitHub CLI, AI agent, Roblox Studio). Missing tools disable only the features that need them: Format/Lint, Rojo server, GitHub actions, chat, and playtest stay blocked until the environment is ready, and project setup runs `rokit install` plus a Rojo build check in one click.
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
npm run typecheck    # TypeScript check (main, preload, renderer)
npm run lint         # ESLint flat-config check
npm run build        # typecheck + production bundles in out/
npm run start        # preview the built app
npm test             # unit tests (Vitest)
npm run test:e2e     # build + Playwright Electron E2E suite
npm run dist:win:dir # build unpacked Windows app in release/win-unpacked
npm run dist:win     # build Windows NSIS installer + portable exe in release/
npm run spike:acp    # DeepSeek Harness ACP handshake/session spike
npm run spike:omp    # omp ACP handshake/auto-auth/session spike
npm run spike:studio # Studio MCP / Rojo environment check
```

Current stack: Electron, TypeScript, React, SQLite (via built-in `node:sqlite`), the Agent Client Protocol (ACP), the Model Context Protocol (MCP for Roblox Studio), Git/GitHub CLI, Rojo, and Monaco Editor 0.58 bundled locally for the Code workspace.

Implementation records: [P0 foundation and spikes](./docs/P0-SPIKES.md) · [P1 ACP chat core](./docs/P1-CHAT.md) · [P2 change safety](./docs/P2-CHANGES.md) · [P3 scaffold and toolchain](./docs/P3-SCAFFOLD.md) · [P4 Code workspace](./docs/P4-CODE.md) · [P5 Git & GitHub](./docs/P5-GIT.md) · [P6 Studio cockpit](./docs/P6-STUDIO.md) · [Installed AI agents](./docs/AGENTS.md).

## Disclaimer

Placewright is an independent project. It is not affiliated with, endorsed by, or sponsored by Roblox Corporation. ROBLOX and Roblox Studio are trademarks of Roblox Corporation. All other product names are the property of their respective owners.
