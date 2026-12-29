# 12 — Opt-in LAN Phone Companion via QR Code

| Field | Value |
| --- | --- |
| **Issue** | [#13](https://github.com/artzeeker/roblue/issues/13) |
| **Priority** | P3 (Expansion) |
| **Area** | Companion / Remote Approval |
| **Worktree Slug** | `lan-phone-companion` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `02`, `03`, `04`, `05`, `07`, `08`, `09`, `10`, `11` |

## 1. Goal & Motivation

Long AI build/refactor turns often finish while a developer steps away from their desk. An **opt-in LAN Phone Companion** lets users scan a locally generated QR code on the same Wi-Fi to read live chat output, send a follow-up prompt, and approve/reject pending permission prompts or turn diffs — strictly disabled by default with zero cloud relay and hard security boundaries.

## 2. Scope

### In Scope
- Strictly **opt-in** local HTTP + SSE server (disabled by default; no port opened until toggled on).
- Cryptographically random pairing token (32+ bytes hex/base64url) generated per enable/rotation, embedded in the QR code URL (`http://<lan-ip>:<port>/#token=...` exchanged for an `HttpOnly; SameSite=Strict` session cookie or kept strictly in JS memory / Authorization header so tokens aren't leaked into server access logs).
- Local **SVG QR code generator** (zero external QR image API calls).
- Mobile-first lightweight web UI served directly by the local server allowing:
  - Viewing the active project name and active chat sessions list.
  - Live streaming timeline updates (SSE) for the selected session.
  - Sending a prompt message to an existing chat session.
  - Approving / rejecting pending ACP permission prompts.
  - Accepting / reverting pending change files or turns.
- Desktop control modal (`PhoneCompanionModal.tsx`) showing status, LAN IP selector (when multiple NICs exist), QR code, connected client count, **Rotate Token / Disconnect All**, and **Turn Off**.
- Automatic clean shutdown when the Electron app exits.

### Out of Scope
- Public internet tunneling, cloud relay, or external auth servers.
- Editing Roblue Settings, reading API keys/secrets, running arbitrary shell commands, opening folders, publishing games, or uploading assets from the phone.

## 3. Existing Codebase Touchpoints

- `src/main/index.ts` — shutdown hook ensuring HTTP server closes cleanly on quit.
- `src/main/chat/chatService.ts` — session listing, live `ChatEvent` subscription, `sendMessage`, `respondPermission`, `decideChanges`.
- `src/main/settings/settingsService.ts` — persist opt-in flag (`false` by default) and preferred port/interface (do **not** auto-start blindly across untrusted networks without clear indicator; consider session-only enable or explicit setting).
- `src/main/security/secretVault.ts` — optional storage only if persistence requested (prefer ephemeral per-session token rotated each start).
- `src/renderer/src/components/SettingsView.tsx` & `src/renderer/src/components/TopTabBar.tsx` — launcher to open `PhoneCompanionModal.tsx`.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Create `src/main/companion/phoneCompanionServer.ts`**:
   - Bind to the chosen private RFC1918 LAN IPv4 address (never auto-select public IPs; warn if only non-private interface exists).
   - Generate 256-bit random token using `crypto.randomBytes(32)`; validate every API/SSE request with `crypto.timingSafeEqual`.
   - Allowlist strict minimal endpoints:
     - `GET /` — serves static self-contained mobile HTML/CSS/JS with strict CSP (`default-src 'self'`).
     - `GET /api/state` — active project summary, session summaries, pending permissions, pending changes summary.
     - `GET /api/sessions/:id` — sanitized session detail (redacted secrets/paths trimmed as appropriate).
     - `GET /api/events` — SSE stream emitting live `ChatEvent` updates (heartbeat ping every 15s, clean destroy on token rotate/stop).
     - `POST /api/sessions/:id/messages` — send prompt (rate-limited, max length checked).
     - `POST /api/permissions/:permissionId` — respond allow/reject (validates optionId exists on pending prompt).
     - `POST /api/sessions/:id/turns/:turnId/decide` — accept/revert turn or single path.
   - Add security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, strict origin/CSRF check on POST).
   - Provide `rotateToken()` (immediately closes active SSE streams and invalidates prior tokens) and `stop()` (gracefully closes sockets & listener).
2. **Create `src/main/companion/companionWebUi.ts`**:
   - Clean dark mobile-first single-page HTML/CSS/JS (zero external CDN fonts or scripts; works offline on local Wi-Fi).
   - Supports safe text rendering (no raw `innerHTML` with untrusted agent output).
3. **Create `src/renderer/src/components/PhoneCompanionModal.tsx`**:
   - Explains private-network firewall prompt & security boundaries clearly.
   - Renders QR code strictly locally as inline `<svg>` (using a tiny dependency or self-contained encoder).
   - Controls: **Enable / Disable**, interface picker, **Rotate Token**, **Copy Link**, active client badge.
4. **Hard security caps**:
   - Explicitly reject unknown endpoints (404).
   - No endpoints for files write/delete, git push, settings mutation, secret access, or Studio publish/upload.
   - Never expose API tokens in logs (`redactText`).

## 5. Acceptance Criteria

- [ ] No port listens at startup while the companion is disabled (default).
- [ ] Requests without a valid token or after token rotation receive `401` and all open SSE connections terminate immediately.
- [ ] QR code renders entirely offline as SVG (zero outbound network calls).
- [ ] Mobile UI displays live streaming turns, sends messages, and resolves pending permissions / turn diffs cleanly with XSS-safe rendering.
- [ ] App exit closes the server cleanly without hanging background handles.
- [ ] Unit tests cover auth gating, constant-time token comparison, rotation/SSE teardown, forbidden routes, and clean shutdown.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/phoneCompanionServer.test.ts
```
