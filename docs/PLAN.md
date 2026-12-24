# Placewright — Planning Document

**English** · [ไทย](./PLAN.th.md)

Related: [README](../README.md)

> Status: living planning document, updated as implementation proceeds. This document captures the current requirements, decisions, architecture, and phased plan.
>
> Implementation update: the full P0–P6 roadmap, security/performance hardening, Quiet Studio UI redesign, and §5 Should backlog are implemented and tested — P0 foundation, P1 ACP chat core (DeepSeek Harness + omp, session reconnect/resume, plan/usage/configOptions, search/pin/rename/export, message queue, Permission Audit, desktop notifications), P2 change safety (symlink/case-rename hardened, snapshot pruning, orphan GC), P3 scaffold/toolchain (`AGENTS.md` guidance, `$ROKIT_HOME` shim resolution), P4 Code workspace (lazy Monaco, Luau Monarch highlighter, multi-tab, File CRUD, live `fs.watch`, Quick Open `Ctrl+P`, Workspace Search `Ctrl+Shift+F`, StyLua format, Selene lint), P5 Git/GitHub (CLI reuse, working-tree diff, discard, amend, stashes, clone repo, custom PR form, operation continue/abort), P6 Studio cockpit (36 MB MCP framing, async ProcessSupervisor, save screenshot, Top Control Bar + Chat Studio Drawer), plus ESLint, GitHub Actions CI, and Windows NSIS/portable packaging with `build/icon.ico`. Remaining checks are live-environment only (Roblox Studio with an open place, live GitHub repo publish/PR, and authenticated DeepSeek Harness ACP prompt). See [P0-SPIKES.md](./P0-SPIKES.md), [P1-CHAT.md](./P1-CHAT.md), [P2-CHANGES.md](./P2-CHANGES.md), [P3-SCAFFOLD.md](./P3-SCAFFOLD.md), [P4-CODE.md](./P4-CODE.md), [P5-GIT.md](./P5-GIT.md), [P6-STUDIO.md](./P6-STUDIO.md), and [AGENTS.md](./AGENTS.md).

## 1. Product definition

Placewright is a Windows desktop workspace for building Roblox games with AI agents that are already installed on the PC.

### What Placewright is

- An **ACP client and chat UI** for installed AI agents. DeepSeek Harness is the first supported agent.
- A workspace and project manager, scaffold tool, change-review surface, Git UI, and Studio cockpit.
- Local-first for project files and application metadata.

### What Placewright is not

- It is not a model runtime and does not bundle a model.
- It does not manage model-provider API keys or take over agent credentials.
- It has no agent loop or orchestration layer of its own.
- It does not bundle DeepSeek Harness; it connects to a separately installed copy.

The agent owns model choice, model access, authentication, credentials, and tool execution. The user talks to the agent through Placewright's chat window.

### MVP goal

By the end of P3, a user should be able to:

1. Register or open a local project.
2. Create a new project from a Luau scaffold.
3. Chat with the installed DeepSeek Harness agent about that project.
4. Approve or reject tool actions requested by the agent.
5. See which files changed and accept or revert those changes.

The full editor, Git panel, GitHub workflow, and full Studio cockpit come after the MVP.

## 2. Confirmed decisions and defaults

| Area | Decision / default |
|---|---|
| First agent | DeepSeek Harness, installed and authenticated separately |
| Protocol | Agent Client Protocol (ACP) over stdio |
| Launch command | `dsh --profile acp` (via `dsh.cmd` on Windows), working directory = project root |
| Detection | `PATH` → known default install path → manual override |
| Process model | One agent process per active chat session; stop it on chat close or app quit |
| Chat scope | Chat is bound to a project by default; sessions keep an optional `projectId` |
| Model and auth | Managed by the agent; Placewright stores no model API keys |
| Guidance | Optional editable project instructions file; no hidden system prompts |
| MVP cut | P0–P3 |
| GitHub | P5, after auth and scope are decided |
| Distribution | Do not bundle DeepSeek Harness; detect an installed copy |

The ACP profile was verified on the development machine. Running `dsh --profile acp --help` reports that it serves automation clients over Agent Client Protocol stdio. Placewright must depend on the ACP protocol and documented CLI behavior, not private profile internals.

## 3. Requirements

### Functional requirements

| ID | Requirement | Notes |
|---|---|---|
| F1 | Workspace and project manager | Maintain a list of projects; each project is a folder and its own Git repository. Global persistence for project registry. Local projects in MVP; GitHub-backed projects in P5. |
| F2 | ACP chat client | Connect to an installed ACP agent (DeepSeek Harness first), with auto-detection, a normal chat window, streaming responses, tool-call display, permission prompts, cancel, status, and errors. |
| F3 | Change safety | Track the baseline for each agent turn, show changed files and diffs, and support accept/revert without destroying pre-existing user changes. No automatic commits. |
| F4 | Scaffold and toolchain | Wizard creates a Luau project with pinned toolchain (Rokit), Rojo + Wally, optional Selene / StyLua / Lune, and `.rbxsetup.json` manifest. Preflight tool availability and support local `git init`. |
| F5 | Project-level agent guidance | Record the workflow that files are the source of truth and Studio MCP is for inspecting, playtesting, and asset work. Guidance is editable and visible, not a hidden prompt. |
| F6 | Git and GitHub | Staging, commit, history, commit graph, branches, remotes, and GitHub workflow. GitHub auth and scope must be decided before P5. |
| F7 | Studio cockpit | Rojo server status, Studio MCP connection status, playtest controls, console output, and screenshots. Exact MCP transport and tool support must be validated in P0. |

### Non-functional requirements

- **N1 — Local-first:** project files and app metadata stay on the local machine. Model access and credentials remain with the agent and may use cloud or local models.
- **N2 — Files are the source of truth:** code lives in project files and syncs to Studio through Rojo. Studio MCP is for inspection, playtesting, and asset work.
- **N3 — Windows 10/11 first:** Windows desktop is the initial target.
- **N4 — Stack:** Electron, TypeScript, React, Monaco Editor, SQLite, ACP, and MCP.
- **N5 — Permission-gated actions:** actions with side effects are visible and require user approval by default. No silent destructive operations.
- **N6 — No secrets in app storage:** no model API keys, no agent credentials, and no tokens in SQLite or log files.
- **N7 — Secure desktop defaults:** context isolation, renderer sandbox, strict CSP, and an allowlisted typed IPC surface.
- **N8 — Capability-aware UI:** unsupported agent or protocol features degrade gracefully instead of showing controls that cannot work.

## 4. DeepSeek Harness integration via ACP

### 4.1 Detection

Detection order:

1. Resolve `dsh` from `PATH`.
2. Check the known per-user install path: `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`.
3. Allow a manually configured command or path in Settings.

Show the agent name, version, and status (ready / not found / launch failed / needs attention). Provide a retry/restart action. Missing software or authentication problems must produce actionable messages.

### 4.2 Launch and transport

- Start the installed agent as a child process using `dsh --profile acp` (or the detected `dsh.cmd` launcher on Windows).
- Use the project root as the process working directory.
- Communicate with JSON-RPC over stdio; capture stderr for logs.
- ACP stdio does not require a local network port in v1.
- Default to one process per active chat session. When the chat closes or the app quits, terminate the process cleanly.
- Treat DeepSeek Harness as an external dependency and record the tested version range.

### 4.3 Sessions, permissions, and capabilities

- Each chat session maps to an ACP session bound to the selected project directory.
- Persist a local transcript for the UI. Session resume/load is supported only if the agent reports it.
- In the P0 spike, record which ACP client capabilities the agent needs (for example filesystem or terminal capabilities) and which capabilities it advertises.
- Implement only the client capabilities that are advertised and needed, with explicit user-visible handling for side effects.
- Permission prompts show the requested action, command or tool, arguments, working directory, and scope where available.
- Initial permission choices: allow once, allow for session, reject. The default is to ask. Rejecting must actually prevent the action.
- Agent authentication stays with the agent. If the session is not authenticated, show the agent's error and next step without reading its credentials.

### 4.4 Project guidance

The guidance describes the intended Roblox workflow:

- Files in the project are the source of truth.
- Sync to Studio through Rojo.
- Use Studio MCP for inspecting, playtesting, and asset work rather than as the primary code store.

Preferred mechanism: an editable project instruction file created by the scaffold. The exact file name and whether DeepSeek Harness reads it automatically must be verified in P0. If needed, the same text can be sent as visible initial chat context. No hidden system prompts.

## 5. Chat feature backlog

### Must — P1

- Chat timeline rendered as parts: text, tool call, permission, error, status. Thinking, plan, and file-change parts join as they are implemented.
- Streaming responses, Markdown, code blocks, and syntax highlighting.
- Tool-call cards with name, status (running / succeeded / failed / canceled), and expandable input/output.
- Permission prompt with scope and allow-once / allow-for-session / reject choices.
- Stop/cancel while the agent is running.
- Connection and process status: connecting, ready, crashed, agent missing, or authentication problem.
- New chat, chat list, and locally stored transcript.
- Copy code, retry message, edit and resend.
- Visible project name and working directory.

### Must — P2

- File-change cards for changes made during an agent turn.
- Diff preview and accept/revert per file or for the whole turn.

### Should — after the core loop

- Plan/checklist updates when the agent sends them.
- Collapsible reasoning/thinking when provided.
- Streaming terminal output card.
- `@file` mentions, attachments, and images when supported by the agent and ACP.
- Desktop notifications when permission is needed or a task finishes.
- Message queueing while the agent is running, plus interrupt.
- Chat search, rename, pin, and delete.
- Permission audit/history.
- Multiple chat tabs and switching agents per session.
- Token/context usage when reported by the agent.
- Conversation export.
- Keyboard shortcuts and auto-scroll toggle.
- Inline diff preview.
- Restart/reconnect agent action.

### Later / capability-dependent

- Remote ACP agents, shared sessions, and multi-agent comparison.
- Standalone chat outside a project.
- Voice input and other input modes.

## 6. Architecture and data ownership

### 6.1 Process boundaries

```text
Placewright (Electron)
├─ Renderer (React + Monaco)
│   └─ typed IPC via preload (context isolation, sandbox, allowlist)
└─ Main process
    ├─ ProjectService / ProjectRegistry / SettingsService
    ├─ AgentProviderRegistry (DeepSeek Harness detection)
    ├─ AcpClient / SessionManager ──stdio JSON-RPC──▶ installed DeepSeek Harness
    ├─ ProcessSupervisor
    ├─ ChangesService (baseline, diff, accept/revert)
    ├─ ScaffoldService / ToolchainService
    ├─ GitService / GitHubService
    └─ StudioService (Rojo + Studio MCP adapter)
```

### 6.2 Data ownership

| Data | Location | Notes |
|---|---|---|
| Project source files | Project folder | Source of truth |
| Git history and remotes | Project `.git` | Managed through Git |
| Scaffold manifest | `.rbxsetup.json` in project | Versioned schema; records template and tool choices |
| Project registry, settings, chat sessions, transcripts, permission audit | SQLite in app data | No source code, no model keys, no credentials |
| App-managed tokens, if any (for example GitHub later) | Windows Credential Manager | Never in SQLite or logs |
| Agent credentials | Agent's own storage | Placewright never reads or copies them |
| Logs | App data logs | Redact secrets and tokens; rotate |

### 6.3 Planning-level data model

- `Project`: id, name, path, created/opened timestamps, optional remote metadata.
- `ChatSession`: id, optional projectId, agentId, title, timestamps, optional agent session id, status.
- `TimelinePart`: sessionId, sequence, kind (`text`, `thinking`, `tool_call`, `permission`, `file_change`, `plan`, `error`), payload, timestamps.
- `PermissionAudit`: sessionId, action summary, decision, scope, timestamp.
- `Setting`: key and value.

The exact schema will be finalized in P0 with migrations from the start.

## 7. Safety and security invariants

- Electron renderer uses context isolation, sandboxing, no Node integration, strict CSP, and an allowlisted typed preload API.
- Agent launches use validated commands and argument arrays; never interpolate user input into a raw shell string.
- File operations exposed by the app stay within registered project roots.
- Permission prompts are shown for side-effecting agent actions; rejection always prevents execution.
- Track every child process and terminate agent/Rojo processes on app quit.
- No destructive operation (`reset --hard`, deleting untracked files, overwriting existing project files) without explicit confirmation.
- No automatic commits after agent edits.
- Do not bundle or redistribute DeepSeek Harness or other third-party tools without a licensing decision.
- No telemetry in the MVP unless explicitly added and documented.

## 8. Roadmap and acceptance criteria

### P0 — Foundation and feasibility spikes

Scope:

- Electron shell, secure preload IPC, SQLite bootstrap and migrations, app settings.
- Project registry and project-list UI: add/open a local folder.
- Process supervisor and structured logging.
- ACP spike with installed DeepSeek Harness: launch, initialize, new session with project cwd, streaming prompt, tool call, permission request, cancel, clean exit.
- Studio/Rojo spike: confirm Rojo sync flow, Studio MCP transport, and which tools exist for playtest, console, and screenshots.

Exit criteria:

- App launches on Windows 10/11, registers/opens a local project, and the project list survives restart.
- ACP spike completes the full launch → session → prompt → permission → cancel → exit flow with DeepSeek Harness; required client capabilities and resume support are documented.
- Studio/Rojo spike records the working integration path or a concrete fallback.
- Architecture and adapter contracts are updated with spike findings.

### P1 — ACP chat core

Scope: agent detection, settings override, session process lifecycle, chat UI, streaming, tool-call cards, permission prompts, cancel, status/errors, local transcript.

Exit criteria:

- DeepSeek Harness is auto-detected from PATH or the default install path, with manual override working.
- User can open a project, start a chat, and exchange messages with the agent in the project directory.
- Streaming text, tool calls, permission prompts, and cancel work end to end.
- Rejecting a permission prevents the action; allowing it lets the action proceed.
- Closing a chat or quitting the app leaves no orphan agent processes.
- Missing agent and authentication failures show actionable messages.
- No model API keys or credentials are stored by Placewright.

### P2 — Change safety

Scope: baseline capture for agent turns, changed-file list, diff preview, accept/revert per file and whole turn, handling of new untracked files and pre-existing user changes.

Exit criteria:

- After an agent turn, the UI lists files changed during that turn and shows their diffs.
- Reverting a file restores its pre-turn content; new files created during the turn can be removed after confirmation.
- Pre-existing user changes are preserved and not silently overwritten.
- Accept keeps changes without committing.
- No operation uses destructive reset against existing user work.

### P3 — Scaffold and toolchain

Scope: wizard, Luau template, `.rbxsetup.json` schema v1, toolchain preflight, Rokit pinning, Rojo + Wally, optional Selene / StyLua / Lune, local `git init`, safe handling of non-empty folders.

Exit criteria:

- Creating a project from an empty folder produces a working scaffold and `rojo build` succeeds with the pinned toolchain.
- Missing tools are reported with clear remediation guidance.
- The manifest records template and tool choices with a schema version and can be read back.
- Re-running scaffold does not silently overwrite existing work.
- Paths with spaces and Thai/Unicode characters work.
- A local Git repository is initialized when requested.

### P4 — File explorer, Monaco editor, and full review

Scope: file tree, open/edit/save in Monaco, side-by-side diff, accept/revert from the review surface.

Exit criteria: files can be opened, edited, and saved; agent changes can be reviewed side by side and accepted or reverted.

### P5 — Git and GitHub

Scope: staging, commit, history, commit graph, branches, remotes, and GitHub workflow after auth/scope decisions.

Exit criteria: user can stage and commit, inspect history/graph, manage branches, and complete the agreed GitHub flow; errors and conflicts are surfaced, and destructive operations require confirmation.

### P6 — Studio cockpit

Scope: Rojo server start/stop and status, Studio MCP connection status, playtest controls, console stream, screenshots.

Exit criteria: start/stop Rojo and playtest from the app; console output appears; screenshots can be viewed; when Studio is missing, closed, or unsupported, the cockpit shows an accurate state instead of a false-ready state.

## 9. Out of scope for the MVP

- Running or bundling models; model provider API-key management.
- A custom agent runtime or multi-agent orchestration.
- Remote/network ACP agents.
- Automatic commits or hidden modifications.
- GitHub auth, clone, push, and pull flows (P5).
- Full Studio cockpit (P6; minimal playtest/console may be pulled forward if needed).
- macOS and Linux.
- Team collaboration, cloud sync, and telemetry.
- Bundling third-party tools or DeepSeek Harness.

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Studio MCP transport or tools do not support expected cockpit features | Run the Studio/Rojo spike in P0; keep an adapter boundary; document fallback early |
| DeepSeek Harness ACP behavior or capabilities change | Pin/test against known versions; detect capabilities at session start; surface clear errors |
| Agent needs client capabilities that are not implemented | Record capability matrix during P0 spike; implement only what is required; fail gracefully |
| Agent edits or deletes files unexpectedly | Baseline tracking and diff/revert in P2; permission prompts; no auto-commit |
| Process leaks or hangs | Process supervisor; cancel and kill paths; cleanup on quit; integration tests |
| Windows path and `.cmd` launch issues | Test spaces/Unicode; use validated command resolution; manual override |
| Scope creep from chat feature requests | Follow Must/Should/Later backlog; gate ACP-specific features on agent support |
| `.rbxsetup.json` schema drift | Version the manifest and add migrations from the first release |
| GitHub auth complexity | Decide auth and scope before P5; keep GitHub integration isolated from local Git |
| Licensing/redistribution concerns | Do not bundle DeepSeek Harness or tools; only detect installed copies |

## 11. Open decisions

| Decision | Needed by | Current default |
|---|---|---|
| Exact project instructions file name/mechanism for DeepSeek Harness | P0 | Editable project file; verify during spike; visible initial context fallback |
| Which ACP client capabilities DeepSeek Harness requires | P0 | Implement only advertised/needed capabilities |
| Studio MCP transport and available playtest/console/screenshot tools | P0 | Adapter with documented fallback |
| GitHub scope and auth method (OAuth device flow, PAT, or CLI reuse); clone/create/push/pull | Before P5 | Decided for P5: reuse installed GitHub CLI (`gh`), no stored tokens; publish/PR/push/fetch/fast-forward pull/open links implemented, in-app clone deferred — see [P5-GIT.md](./P5-GIT.md) |
| Scaffold template layout and tool installation policy | Before P3 | Preflight + guided installation; no silent global changes |
| Project instructions file format across future agents | Before P3 | One editable project file, verified per agent |
| Standalone chat outside a project | After MVP | Session supports optional projectId; UI starts project-bound |
| Chat transcript retention and export policy | P1 | Local SQLite transcript; export added later |
| Agent process reuse across chats | After P1 | One process per active chat |
| Packaging, installer, code signing, auto-update | Before public beta | Deferred |
| Final P1 feature cut from the backlog | P1 | Must list in section 5 |

## 12. Immediate next step

Review and adjust this plan, then start P0 with the DeepSeek Harness ACP spike and the Studio/Rojo feasibility spike before building UI beyond the shell and project registry.
