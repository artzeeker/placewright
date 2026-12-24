# Placewright — P1 ACP Chat Core

**English** · [ไทย](./P1-CHAT.th.md)

Related: [README](../README.md) · [Plan](./PLAN.md) · [P0 findings](./P0-SPIKES.md)

## Summary

The P1 ACP chat core is implemented and covered by unit and Electron end-to-end tests. An ACP agent can now be selected through the existing DeepSeek Harness detection/override settings, started per chat, streamed into a chat timeline, asked for permission on tool calls, cancelled, closed, and revisited as a locally stored transcript.

End-to-end UI verification uses the mock ACP agent fixture (`tests/fixtures/mock-acp-agent.mjs`) through the custom launcher setting. A live DeepSeek Harness handshake/session still succeeds, but a live model prompt remains blocked by the agent's rejected `deepseek-official` API key (HTTP 401), the same external blocker recorded in [P0-SPIKES.md](./P0-SPIKES.md).

## What was built

- **SQLite migration v2** (`src/main/database/database.ts`): adds `chat_sessions` and `timeline_parts` tables. Sessions reference projects with `ON DELETE CASCADE`; timeline parts reference sessions with `ON DELETE CASCADE`.
- **Chat repository** (`src/main/database/chatRepository.ts`): CRUD for sessions and ordered timeline parts stored as JSON payloads with indexed `seq` ordering.
- **Chat service** (`src/main/chat/chatService.ts`): the core session runtime.
  - Creates chats bound to an existing project folder.
  - Starts one `AcpClient` child process per chat on the first message (lazy connect), using the currently detected agent launcher and the project folder as `cwd`.
  - Initializes ACP, creates one ACP session for the chat, keeps the ACP session id in SQLite, and reuses the live process for subsequent turns.
  - Converts ACP updates into persisted timeline parts: user message, agent message, thinking, tool call, permission, error.
  - Coalesces streaming text chunks into a single text part with a throttled SQLite flush and live `part_delta` events.
  - Waits for explicit user permission decisions before answering ACP permission requests.
  - Sends cancel notifications, settles pending permissions as cancelled, and keeps the chat usable after a cancelled turn.
  - Turns missing agents, process failures, request errors, and model-authentication errors into actionable UI messages.
  - Closes the agent process on chat close, project removal, and app shutdown while keeping or deleting transcripts according to the action.
- **ACP client updates** (`src/main/acp/acpClient.ts`):
  - Passes the request `AbortSignal` to the permission handler so a cancelled ACP request settles pending UI prompts.
  - Adds an `onClosed` callback for unexpected process/connection exit.
  - Keeps intentional `close()` from being reported as a crash.
- **IPC and preload** (`src/main/ipc/registerIpc.ts`, `src/preload/index.ts`): typed chat channels for listing/creating/loading sessions, sending messages, cancelling, responding to permissions, closing/deleting sessions, and a main-to-renderer `chat:event` stream. Inputs are validated in the main process.
- **Chat UI** (`src/renderer/src/components/ChatView.tsx`, `ChatTimeline.tsx`, `MarkdownMessage.tsx`):
  - Sidebar **Chat** destination and **Open chat** shortcut from the active project card.
  - Project-scoped chat session list with state dots, titles, and updated times.
  - Conversation timeline rendering user bubbles, Markdown agent messages (GFM + syntax-highlighted code blocks), collapsible reasoning, tool-call cards with status and expandable input/output, inline permission cards, and error cards with hints.
  - Composer with Enter-to-send / Shift+Enter newline, Stop/Cancel while running, disabled state for history-only or disconnected chats, inline error banner, and auto-scroll that follows streaming unless the user scrolls up.
  - Session actions: **Close chat** (stops the agent process, keeps the transcript) and **Delete** (removes the session and transcript). Both confirm first.
  - New-chat welcome state with project-scoped suggestions and an agent-ready indicator.
- **Shutdown wiring** (`src/main/index.ts`): `ChatService.shutdown()` runs before the process supervisor fallback and before closing SQLite; main broadcasts chat events to all live windows.
- **Preload event subscription**: returns an unsubscribe function so React can clean up listeners on unmount; E2E includes a leave-and-return Chat navigation check.

## Chat behavior and invariants

- **Project binding:** a chat always belongs to a project folder. The agent process runs with that folder as its working directory.
- **One process per chat:** the first message lazily launches `chat-<sessionId>`; later messages reuse the same process and ACP session.
- **Local transcript:** every user message, agent text block, reasoning block, tool call, permission request/decision, and error part is stored in SQLite. Streaming flushes finalize on turn finish, error, cancel, close, and app shutdown.
- **Permissions are explicit:** no automatic approval. The UI renders the agent-provided options (`allow_*` vs `reject_*` kinds) as buttons; the selected option id is returned to the agent. Unknown or stale options are rejected by IPC validation. Closing/cancelling settles pending prompts as cancelled.
- **Cancel:** sends `session/cancel`, transitions through `cancelling` to `ready` when the agent resolves the prompt, and does not kill the process so the chat can continue.
- **Restart behavior:** sessions created before the current app launch are shown as **History only** (`detached`). Their transcript is readable, but the composer is disabled; start a new chat to talk to a live agent again. ACP `session/load`/`session/resume` is not wired yet.
- **Close vs delete:** **Close chat** terminates the agent process and keeps the transcript; **Delete** removes the session and its local transcript. Neither touches project files.
- **Project removal:** removing a project first closes its live chat processes, then deletes the project; SQLite cascades its local chat sessions and parts.
- **No model secrets:** chat tables store transcripts and the ACP session id only. Model credentials remain with DeepSeek Harness; error messages are redacted for key-like strings.
- **Actionable errors:** model-authentication failures produce an inline error part with a hint to fix the agent's model/sign-in settings outside Placewright. Missing-agent errors tell the user to check Agent & Settings. Unexpected process exits mark the session disconnected and suggest starting a new chat.

## Deliberately deferred

- **P2 change safety:** file-change cards, diff preview, accept/revert (next phase).
- **Cross-restart resume:** detached history only; ACP session resume/load can be added later using the agent's advertised `session/list`/`session/resume` capabilities.
- **Model/config selection:** the chat uses the agent's default session configuration. DeepSeek Harness exposes model/reasoning config options in `session/new`, but its stable `sessionCapabilities.options` was not advertised during the P0 probe; selection UI and the correct ACP mechanism remain open.
- **Client fs/terminal capabilities:** still advertised as `{}`; implement only if a live prompt shows the agent needs them.
- **Plan updates / automation:** `plan`/`plan_update` ACP updates are currently ignored; rendering them is a later backlog item.
- **Attachments, `@file` mentions, chat search/rename, notifications, export, multi-tab:** later backlog items.

## Verification

Commands run:

```powershell
npm run typecheck   # main, preload, renderer, tests
npm test            # 43 unit tests across 7 files
npm run build       # production Electron bundles
npm run test:e2e    # 3 Playwright Electron tests
```

Unit coverage includes:

- SQLite migrations and persistence (P0); chat tables are part of migration v2.
- Project registry, settings, agent detection, process supervisor, ACP client against the mock agent.
- ChatService (12 tests): ready sessions, turn streaming and persistence, permission allow/reject, stale/unknown permission rejection, cancel and continuation, actionable authentication error part, close cleanup and detached transcript, delete cascade, project-level close cleanup, missing-agent error, empty/concurrent send validation.

Electron E2E coverage (3 tests):

- P0: register a temp project through the folder picker, persist across relaunch, live ACP handshake test when DeepSeek Harness is ready.
- Chat allow flow: configure the mock agent through the custom launcher setting, create a chat, send a message, see streaming/tool call/permission prompt, click **Allow once**, verify `Completed` tool card and `Allowed!` reply, leave and return to Chat, then relaunch and verify the transcript appears as history-only with the composer disabled.
- Chat reject/cancel flow: reject a permission request, verify failed tool card and `Rejected.` reply; start a slow turn, press **Stop**, verify it cancels cleanly with no error part and the chat remains usable; send a Markdown/code prompt and verify bold, inline code, and highlighted code block rendering.

Live DeepSeek Harness status:

- `npm run spike:acp` still passes handshake + `session/new`.
- Live model prompt still fails inside the agent with HTTP 401 for the configured `deepseek-official` key. Until that agent-side authentication is fixed or switched through a supported ACP mechanism, the UI will show the actionable error part documented above.
- No leaked mock/Electron processes were observed after the E2E run.

## Next step

P2 — change safety: baseline capture per agent turn, changed-file cards, diff preview, and accept/revert without destroying pre-existing user changes or auto-committing.
