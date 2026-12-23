# Placewright

**English** · [ไทย](./README.th.md)

> **AI-native desktop studio for building Roblox games with local AI agents.**

Placewright is a Windows desktop app that brings project scaffolding, local AI agent chat, code review, Git, and Roblox Studio connectivity together in one workspace.

> [!NOTE]
> **Status: early development.** Placewright is currently in the planning/MVP stage. The features below describe the intended product; nothing is usable yet.

## Why Placewright

- **AI-first workflow** — describe what you want to build and a local ACP agent does the work.
- **Many games, one workspace** — every project is its own folder and Git repository.
- **One-click scaffolding** — Rojo, Rokit, Wally, linting, formatting, and Studio MCP ready from the start.
- **Review before you commit** — file explorer, editor, and side-by-side diffs for every AI change.
- **Git built in** — history, graph, branches, commits, and GitHub repositories.
- **Direct Studio connection** — playtests, console output, and screenshots through the official Roblox Studio MCP server.

## Planned features

- Workspace and project manager for local or GitHub-backed repositories
- Scaffold wizard with a Luau template, pinned toolchain (Rokit), Rojo + Wally, and optional Selene, StyLua, and Lune
- ACP chat host with streaming responses, tool-call display, and permission prompts
- Built-in agent guidance: files are the source of truth; Studio MCP is for inspecting, playtesting, and asset work
- File explorer, Monaco editor, and change review with accept/revert
- Git panel with commit graph, staging, branches, and remotes
- Studio cockpit: Rojo server status, MCP connection, playtest controls, console, and screenshots

## How it works

```text
Placewright (Electron)
├─ ACP host ────── local AI agents (Claude Code, Codex, ...)
├─ Studio MCP ──── official built-in Roblox Studio MCP server (stdio)
├─ Rojo ────────── file sync and builds
├─ Git ─────────── local repositories and GitHub
└─ Project core ── templates and .rbxsetup.json manifest
```

- **Local-first** — projects stay on your machine; agent credentials stay with your agents.
- **Files are the source of truth** — code lives in files and syncs to Studio through Rojo. Studio MCP is used for inspection, playtesting, and asset work.
- **Windows 10/11** — the app targets Windows desktop first.

## Roadmap

- [ ] **P0** — App shell, workspace, and project list
- [ ] **P1** — Scaffold core, toolchain checks, Git init / GitHub
- [ ] **P2** — ACP chat, permission UI, Studio MCP wiring
- [ ] **P3** — File explorer, editor, and diff review
- [ ] **P4** — Git graph and branch management
- [ ] **P5** — Studio cockpit (playtest, console, screenshots)

## Development

Placewright is at the planning stage. Planned stack: Electron, TypeScript, React, Monaco Editor, SQLite, the Agent Client Protocol (ACP), and the Model Context Protocol (MCP).

## Disclaimer

Placewright is an independent project. It is not affiliated with, endorsed by, or sponsored by Roblox Corporation. ROBLOX and Roblox Studio are trademarks of Roblox Corporation. All other product names are the property of their respective owners.
