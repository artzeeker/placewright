<div align="center">
  <img src="./build/icon.svg" width="88" height="88" alt="Roblue logo" />
  <h1>Roblue</h1>
  <p><strong>AI-native Windows desktop studio for building Roblox games with ACP agents or your own API key.</strong></p>

  <p>
    <a href="https://github.com/artzeeker/roblue/actions/workflows/ci.yml"><img src="https://github.com/artzeeker/roblue/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/artzeeker/roblue/releases/latest"><img src="https://img.shields.io/github/v/release/artzeeker/roblue?style=flat-square&color=3661FF" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-1f2228?style=flat-square" alt="Platform: Windows 10/11" />
    <img src="https://img.shields.io/badge/Electron-45-1f2228?style=flat-square&logo=electron&logoColor=white" alt="Electron 45" />
    <img src="https://img.shields.io/badge/React-19-1f2228?style=flat-square&logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5.9-1f2228?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" />
  </p>

  <p>
    <strong>English</strong> · <a href="./README.th.md">ไทย</a>
  </p>

  <p>
    <a href="#download">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="#supported-agents--mcp">Agents &amp; MCP</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#development">Development</a> ·
    <a href="#security">Security</a>
  </p>
</div>

---

Roblue unifies project scaffolding, multi-agent AI chat, Luau code editing and review, Git & GitHub, 3D asset tooling, and Roblox Studio connectivity inside a single local-first desktop app built on the [Roblue Studio Design System](./docs/DESIGN-SYSTEM.md).

## Why Roblue

| Local-First & Safe | Bring Any AI Agent | Full Roblox Loop |
| :--- | :--- | :--- |
| Project files are the source of truth. Secrets live in OS-backed `safeStorage`, and every AI edit is reviewable before you accept or commit. | Run installed ACP CLI agents over stdio, install popular agents in one click, or use the built-in Direct API Agent with your own API key. | Scaffold with Rokit & Rojo, edit Luau in Monaco, ship via Git & GitHub, forge 3D assets, and control Studio playtests, console, and captures. |

## Download

Grab the latest Windows x64 build from [GitHub Releases](https://github.com/artzeeker/roblue/releases/latest):

| Package | File | Notes |
| :--- | :--- | :--- |
| **Installer (NSIS)** | `Roblue-Setup-<version>-win-x64.exe` | Standard Windows install with shortcuts and auto-updates via `electron-updater` |
| **Portable** | `Roblue-Portable-<version>-win-x64.exe` | Standalone executable, no installation required |

> **Note:** Roblox Studio and external CLI agents are installed separately. Roblue also includes an in-app **Setup Pipeline** for managed tool installers (`git`, `rokit`, `gh`) and 1-click CLI agent installation.

## Features

| Area | Highlights |
| :--- | :--- |
| **Studio Shell** | Maximized startup, Roblox Studio–style top tab bar (`Starter`, unified 3-pane `Workspace`, `Assets`, `Studio`, `Settings`), bottom `StatusBar`, `Ctrl+K` Command Palette, Noto Sans Thai typography, dark/light themes, and compact density. |
| **Projects & Setup** | Local project registry with folder relocation and clone-repo flow; Luau + Rojo scaffold wizard (`.rbxsetup.json` schema v1, pinned Rokit toolchain, Baseplate template, editable `AGENTS.md`); first-run Setup Pipeline with managed tool installers, toolchain updater, and per-project environment checklist. |
| **AI Chat & Safety** | Project-bound persistent sessions with search, pin, inline rename, Markdown export, message queue, streaming Markdown (copy-code, retry, edit & resend), `@file` autocomplete, Prompt Starters, `AGENTS.md` viewer, ACP `plan` / token usage / `configOptions`, permission modes (`ask`, `auto-read`, `auto-edit`, `full-auto`), SQLite Permission Audit, optional desktop notifications, reconnect/resume, and per-turn baseline snapshots with diff review and accept/revert. |
| **Code & Review** | Lazy-loaded Monaco Editor 0.58 with custom `roblue-dark` / `roblue-light` themes, native Luau Monarch tokenizer, multi-tab editing, File CRUD, live `fs.watch`, Quick Open (`Ctrl+P`), Workspace Search (`Ctrl+Shift+F`), StyLua formatting, Selene linting, and side-by-side before/after Review. |
| **Git & GitHub** | Init, staging, commit, amend, **AI commit message drafting**, history & commit graph, branches, remotes, fetch/push/fast-forward pull, stashes, working-tree diffs, discard, conflict continue/abort, **built-in GitHub auth** (OAuth device flow or encrypted PAT), and GitHub CLI (`gh`) publish, PR, and clone flows. |
| **3D Asset Forge** | Procedural and imported 3D asset workflow with Three.js viewport, OBJ/PNG codecs, mesh splitting, LOD generation, FBX conversion helper, Roblox validation, optional Roblox Open Cloud upload, and catalog sync. |
| **Studio Cockpit** | Rojo server lifecycle & clean plugin sync, Studio VFS grants helper, Studio MCP stdio client (36 MiB frame limit) with truthful connection states, scene sync, playtest start/stop, polled console output, and screenshot capture/save. |

## Supported Agents & MCP

You can assign independent **agent, model, and effort** preferences per feature (`chat`, `assets`, and `git`).

| Category | Supported |
| :--- | :--- |
| **ACP CLI Agents** | **DeepSeek Harness**, **omp**\*, **Antigravity (`agy`)**, **Claude Code (ACP)**\*, **OpenAI Codex (ACP)**\*, **OpenCode**\*, **Pi (ACP)**\*, **Grok Build**\*, **Gemini CLI**\*, plus auto-discovered and custom ACP launchers. |
| **Built-in Direct API** | In-process agent (no CLI install needed) supporting **DeepSeek**, **Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, and custom OpenAI-compatible endpoints. |
| **Central MCP Hub** | Built-in required **Roblox Studio MCP**, custom `stdio` / `http` / `sse` servers, and remote presets (**GitHub Remote MCP**, **Context7 Docs MCP**). |

<sup>\* Available via the in-app 1-click CLI agent installer (`npm` or `winget`).</sup>

## Architecture

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (Sandboxed)"]
    UI["React 19 UI + TopTabBar + StatusBar"]
    Editors["Monaco Editor (Luau) & Three.js Viewport"]
  end

  subgraph Preload["Preload Bridge"]
    IPC["Typed Allowlisted IPC"]
  end

  subgraph Main["Main Process"]
    DB["SQLite (node:sqlite, WAL, v1-v8)"]
    Vault["SecretVault (safeStorage)"]
    Agents["AgentService (ACP stdio + Direct API)"]
    MCP["McpService (Studio + Custom + Remote)"]
    Core["Chat / ChangeTracker / Files / Scaffold / Git"]
    Assets["AssetsService & Open Cloud"]
    Studio["StudioService / StudioMcpClient / Rojo"]
    Updater["AutoUpdateService (electron-updater)"]
  end

  UI --> IPC
  Editors --> IPC
  IPC --> DB
  IPC --> Vault
  IPC --> Agents
  IPC --> MCP
  IPC --> Core
  IPC --> Assets
  IPC --> Studio
  IPC --> Updater
```

## Security

- **Hardened Electron defaults** — context isolation, renderer sandboxing, strict production CSP, and a typed allowlisted preload API.
- **Encrypted secret storage** — Direct API keys, GitHub tokens, and managed credentials are encrypted via Electron `safeStorage` (`SecretVault`), never written in plaintext to SQLite or logs.
- **Permission-gated tool execution** — side-effecting agent actions follow your selected permission mode (default `ask`), with rejection enforced and decisions recorded in SQLite Permission Audit.
- **Local-first source of truth** — project files, SQLite metadata, and chat transcripts stay on your machine. Code syncs to Studio via Rojo; Studio MCP handles inspection, playtesting, and asset workflows.

## Development

**Prerequisites:** Windows 10/11, Node.js `>=22.13.0`, and npm.

```powershell
git clone https://github.com/artzeeker/roblue.git
cd roblue
npm install
npm run dev
```

| Script | Description |
| :--- | :--- |
| `npm run dev` | Start Electron + Vite dev server |
| `npm run typecheck` | Run TypeScript checks (`main`, `preload`, `renderer`) |
| `npm run lint` | Run ESLint flat-config checks |
| `npm run format:check` | Check Prettier formatting across `src/` and `tests/` |
| `npm test` | Run Vitest unit tests (including design token guardrails) |
| `npm run build` | Typecheck and build production bundles into `out/` |
| `npm run start` | Preview the production build locally |
| `npm run test:e2e` | Build and run Playwright Electron E2E tests |
| `npm run dist:win:dir` | Package unpacked Windows app to `release/win-unpacked` |
| `npm run dist:win` | Build Windows NSIS installer + portable exe in `release/` |
| `npm run dist:win:publish` | Build and publish Windows release artifacts |

<details>
<summary><strong>Diagnostic scripts</strong></summary>

```powershell
npm run spike:acp    # Inspect DeepSeek Harness ACP handshake and session lifecycle
npm run spike:omp    # Inspect omp ACP handshake, auto-auth, and session lifecycle
npm run spike:studio # Inspect local Roblox Studio MCP and Rojo environment
```

</details>

## Documentation

- [Roblue Studio Design System](./docs/DESIGN-SYSTEM.md) — color tokens, typography, UI primitives, and the automated token guardrail (`tests/unit/designTokens.test.ts`).

## Disclaimer

Roblue is an independent project. It is not affiliated with, endorsed by, or sponsored by Roblox Corporation. ROBLOX and Roblox Studio are trademarks of Roblox Corporation. All other product names are the property of their respective owners.
