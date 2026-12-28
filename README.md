# Roblue

**English** · [ไทย](./README.th.md)

> **AI-native Windows desktop studio for building Roblox games with ACP agents or your own API key.**

Roblue brings project scaffolding, multi-agent AI chat, code editing and review, Git & GitHub, 3D asset tooling, and Roblox Studio connectivity into a single desktop workspace.

## Features

- **Unified Studio shell** — maximized startup, Roblox Studio–style top tab bar (`Starter`, unified 3-pane `Workspace`, `Assets`, `Studio`, `Settings`), bottom `StatusBar`, `Ctrl+K` Command Palette, Noto Sans Thai typography, dark/light themes, and compact density governed by the [Roblue Studio Design System](./docs/DESIGN-SYSTEM.md).
- **Projects & Setup Pipeline** — local project registry with folder relocation and clone-repo flow; Luau + Rojo scaffold wizard with versioned `.rbxsetup.json` (schema v1), pinned Rokit toolchain, Baseplate template, and editable `AGENTS.md` project guidance; first-run Setup Pipeline with managed tool installers (`git`, `rokit`, `gh`), toolchain updater, and a ComfyUI-style per-project environment checklist.
- **Multi-Agent AI & Central MCP Hub** —
  - Supports installed ACP agents over stdio: **DeepSeek Harness**, **omp**, **Antigravity (`agy`)**, **Claude Code (ACP)**, **OpenAI Codex (ACP)**, **OpenCode**, **Pi (ACP)**, **Grok Build**, **Gemini CLI**, plus auto-discovered and custom ACP launchers.
  - **1-click CLI agent installer** for curated agents via `npm` or `winget` (with Node runtime status check).
  - **Built-in Direct API Agent** (in-process) supporting DeepSeek, Gemini, OpenAI, Anthropic, OpenRouter, and custom OpenAI-compatible endpoints, with API keys encrypted via Electron `safeStorage` (`SecretVault`).
  - Per-feature agent, model, and effort configuration for `chat`, `assets`, and `git`.
  - **Central MCP Server Hub** with built-in required Roblox Studio MCP, custom `stdio`/`http`/`sse` servers, and remote presets (GitHub Remote MCP and Context7 Docs MCP).
- **Chat & Change Safety** — persistent project-bound sessions with search, pin, inline rename, Markdown export, message queue, streaming Markdown (copy-code, retry, edit & resend), `@file` autocomplete, Prompt Starters, `AGENTS.md` guidance viewer, ACP `plan` / token usage / `configOptions` controls, permission modes (`ask`, `auto-read`, `auto-edit`, `full-auto`) with inline prompts and SQLite Permission Audit, optional desktop notifications, session reconnect/resume, and per-turn baseline snapshots with diff review, conflict protection, and accept/revert.
- **Code Workspace & Review** — lazy-loaded Monaco Editor with custom `roblue-dark` / `roblue-light` themes and a native Luau Monarch tokenizer, multi-tab editing, File CRUD, live `fs.watch`, Quick Open (`Ctrl+P`), Workspace Search (`Ctrl+Shift+F`), StyLua formatting, Selene linting, and side-by-side before/after Review.
- **Git & GitHub** — repository init, staging/commit/amend, **AI commit message drafting**, history and commit graph, branches, remotes, fetch/push/fast-forward pull, stashes, working-tree diffs, discard, conflict continue/abort, **built-in GitHub auth** (OAuth device flow or PAT stored encrypted in `SecretVault`), and GitHub CLI (`gh`) integration for publish, PR, and clone flows.
- **3D Asset Forge** — procedural and imported 3D asset workflow with a Three.js viewport, OBJ/PNG codecs, mesh splitting, LOD generation, FBX conversion helper, Roblox validation, optional Roblox Open Cloud upload, and catalog sync.
- **Studio Cockpit** — Rojo server management and clean Rojo plugin sync, Studio VFS grants helper, Studio MCP stdio client (36 MiB frame limit) with truthful connection states, scene sync, playtest start/stop, polled console output, and screenshot capture/save.
- **Auto-Update & Windows Packaging** — `electron-updater` update checks and downloads, GitHub Actions CI, and tag-triggered Windows NSIS installer + portable executable releases.

## Architecture

```text
Roblue (Electron · TypeScript · React)
├─ Renderer (React 19 + Monaco + Three.js)
│   └─ Typed allowlisted IPC via preload (context isolation, sandbox, CSP)
└─ Main process
    ├─ SQLite (node:sqlite, WAL, migrations v1–v8) & SecretVault (safeStorage)
    ├─ AgentService (ACP stdio clients, CLI agent installer, DirectApiClient)
    ├─ McpService (required Roblox Studio MCP, custom & remote MCP presets)
    ├─ ChatService & ChangeTracker (per-turn snapshots, diffs, accept/revert)
    ├─ FilesService, FileWatcher, ScaffoldService & Setup Pipeline
    ├─ GitService, AiCommitService, GitHubAuthService & GitHubApiClient
    ├─ AssetsService (procedural/import pipeline, validator, Open Cloud upload)
    ├─ StudioService, StudioMcpClient, SceneSyncService & ProcessSupervisor
    └─ AutoUpdateService (electron-updater)
```

- **Local-first** — project files, SQLite metadata, and chat transcripts stay on your machine.
- **Files are the source of truth** — code lives in project files and syncs to Studio through Rojo; Studio MCP handles inspection, playtesting, and asset work.
- **Encrypted secrets** — Direct API keys, GitHub tokens, and credentials managed by Roblue are stored in `SecretVault` (OS-backed Electron `safeStorage`), never in plaintext SQLite or log files.
- **Windows 10/11** — targets Windows desktop first.

## Development

Prerequisites: Windows 10/11, Node.js `>=22.13.0`, and npm. Roblox Studio and external CLI agents are installed separately (optional tool installers and agent installers are available inside the app).

```powershell
npm install
npm run dev              # Electron + Vite dev server
npm run typecheck        # TypeScript check (main, preload, renderer)
npm run lint             # ESLint flat-config check
npm run format:check     # Prettier check across src/ and tests/
npm run build            # typecheck + production bundles in out/
npm run start            # preview the built app
npm test                 # unit tests (Vitest)
npm run test:e2e         # build + Playwright Electron E2E suite
npm run dist:win:dir     # build unpacked Windows app in release/win-unpacked
npm run dist:win         # build Windows NSIS installer + portable exe in release/
npm run dist:win:publish # build and publish Windows release artifacts
npm run spike:acp        # DeepSeek Harness ACP handshake diagnostic
npm run spike:omp        # omp ACP handshake/auth/session diagnostic
npm run spike:studio     # Studio MCP / Rojo environment diagnostic
```

## Documentation

- [Roblue Studio Design System](./docs/DESIGN-SYSTEM.md) — color tokens, typography, component primitives, and the automated token guardrail test (`tests/unit/designTokens.test.ts`).

## Disclaimer

Roblue is an independent project. It is not affiliated with, endorsed by, or sponsored by Roblox Corporation. ROBLOX and Roblox Studio are trademarks of Roblox Corporation. All other product names are the property of their respective owners.
