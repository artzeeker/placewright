# Roblue Implementation Roadmap

This roadmap captures high-value features inspired by the `rolab.gg` comparison, adapted strictly to Roblue's core philosophy:

- **Local-first & private** — projects, SQLite state, and caches stay on the user's machine with zero cloud lock-in, no credit billing, and no stored `.ROBLOSECURITY` cookies.
- **Code-first (Rojo + Git)** — files in `src/` remain the source of truth synced via Rojo, with `.rbxlx` tracked alongside code in Git.
- **Bring your own AI** — reuse installed ACP agents and the built-in Direct API agent already supported by Roblue.
- **User stays in control** — no auto-publish, no unapproved uploads, no unapproved script insertion.

> **Status tracking:** Live implementation status (`open`, `in-progress`, `in-review`, `closed`) lives on **GitHub Issues** and **Orca Workspace Cards** — do **not** edit status checkboxes in this file from feature branches, to prevent merge conflicts across parallel worktrees.

## Roadmap Index

| # | Feature | Priority | Spec File | GitHub Issue | Worktree Slug | Dependencies |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | Roblox Playbook, Specialist Agent Presets & Project Mapper | P1 | [01-playbook-and-roles.md](./01-playbook-and-roles.md) | [#2](https://github.com/artzeeker/roblue/issues/2) | `playbook-roles` | None |
| 02 | Drop-in Luau Game Kits Registry | P1 | [02-luau-game-kits.md](./02-luau-game-kits.md) | [#3](https://github.com/artzeeker/roblue/issues/3) | `luau-game-kits` | None |
| 03 | 3D Asset Forge: Visual Self-Critique, `.rbxmx` Export & Basic Rig/Animations | P1 | [03-3d-forge-visual-qa-rbxmx-rig.md](./03-3d-forge-visual-qa-rbxmx-rig.md) | [#4](https://github.com/artzeeker/roblue/issues/4) | `forge-visual-qa-rbxmx` | None |
| 04 | Creator Store Asset Browser & Script Safety Scanner | P1 | [04-creator-store-safety-browser.md](./04-creator-store-safety-browser.md) | [#5](https://github.com/artzeeker/roblue/issues/5) | `creator-store-browser` | None |
| 05 | Automated QA Playtest & Visual Review Reports | P1 | [05-visual-qa-review-loop.md](./05-visual-qa-review-loop.md) | [#6](https://github.com/artzeeker/roblue/issues/6) | `visual-qa-review` | Recommended after #2 (`01`), works standalone |
| 06 | Expose Roblue as a Local MCP Server (`roblue mcp`) | P2 | [06-roblue-mcp-server.md](./06-roblue-mcp-server.md) | [#7](https://github.com/artzeeker/roblue/issues/7) | `roblue-mcp-server` | None (benefits from #3 and #4 when present) |
| 07 | Roblox Know-how Auditor (Security, DataStore, Leaks & Mobile UI) | P2 | [07-roblox-knowhow-auditor.md](./07-roblox-knowhow-auditor.md) | [#8](https://github.com/artzeeker/roblue/issues/8) | `roblox-auditor` | Optional reuse of #2 (`01`) |
| 08 | Local Roblox Market & Trend Explorer | P2 | [08-roblox-market-explorer.md](./08-roblox-market-explorer.md) | [#9](https://github.com/artzeeker/roblue/issues/9) | `market-explorer` | None |
| 09 | Thumbnail & Icon Competitor Grid Tester | P2 | [09-thumbnail-icon-tester.md](./09-thumbnail-icon-tester.md) | [#10](https://github.com/artzeeker/roblue/issues/10) | `thumbnail-tester` | Optional reuse of #9 (`08`) |
| 10 | Light / Dark Theme Switcher in Settings | P3 | [10-light-theme-toggle.md](./10-light-theme-toggle.md) | [#11](https://github.com/artzeeker/roblue/issues/11) | `light-theme-toggle` | None |
| 11 | 9:16 Promo Video Studio with Managed `ffmpeg` | P3 | [11-promo-video-studio.md](./11-promo-video-studio.md) | [#12](https://github.com/artzeeker/roblue/issues/12) | `promo-video-studio` | None |
| 12 | Opt-in LAN Phone Companion via QR Code | P3 | [12-lan-phone-companion.md](./12-lan-phone-companion.md) | [#13](https://github.com/artzeeker/roblue/issues/13) | `lan-phone-companion` | None |

## Parallel Execution Waves (Conflict-Safe Grouping)

Each wave groups features with minimal file overlap. Note that `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, and `src/preload/index.ts` are touched by multiple specs; keep edits in those files strictly additive and localized to each feature's section to make merges trivial.

- **Wave 1 (Core value + quick win, safe in parallel):**
  - `10` — [Light / Dark Theme Switcher](./10-light-theme-toggle.md) ([#11](https://github.com/artzeeker/roblue/issues/11)) — isolated UI/theme wiring (quick win)
  - `01` — [Playbook & Roles](./01-playbook-and-roles.md) ([#2](https://github.com/artzeeker/roblue/issues/2)) — chat & guidance
  - `02` — [Luau Game Kits](./02-luau-game-kits.md) ([#3](https://github.com/artzeeker/roblue/issues/3)) — scaffold & kit registry
  - `03` — [3D Forge: Visual QA, `.rbxmx`, Rig](./03-3d-forge-visual-qa-rbxmx-rig.md) ([#4](https://github.com/artzeeker/roblue/issues/4)) — 3D Asset Forge
  - `04` — [Creator Store Browser & Scanner](./04-creator-store-safety-browser.md) ([#5](https://github.com/artzeeker/roblue/issues/5)) — Studio/Assets safety browser
- **Wave 2 (Builds on Wave 1 or touches shared review/settings surfaces):**
  - `05` — [Visual QA Review Loop](./05-visual-qa-review-loop.md) ([#6](https://github.com/artzeeker/roblue/issues/6)) — pairs well after `01`
  - `07` — [Roblox Know-how Auditor](./07-roblox-knowhow-auditor.md) ([#8](https://github.com/artzeeker/roblue/issues/8)) — reuses playbook rules from `01`
  - `06` — [Local Roblue MCP Server](./06-roblue-mcp-server.md) ([#7](https://github.com/artzeeker/roblue/issues/7)) — exposes Roblue services (benefits if `02`/`03` are merged first)
  - `08` — [Local Roblox Market Explorer](./08-roblox-market-explorer.md) ([#9](https://github.com/artzeeker/roblue/issues/9))
  - `09` — [Thumbnail & Icon Tester](./09-thumbnail-icon-tester.md) ([#10](https://github.com/artzeeker/roblue/issues/10)) — reuses cached Discover tiles if `08` lands first
- **Wave 3 (Expansion / Optional):**
  - `11` — [9:16 Promo Video Studio](./11-promo-video-studio.md) ([#12](https://github.com/artzeeker/roblue/issues/12))
  - `12` — [Opt-in LAN Phone Companion](./12-lan-phone-companion.md) ([#13](https://github.com/artzeeker/roblue/issues/13))

## Recommended Orca Workflow

### 1. Start a single feature in its own Git worktree

Link the worktree directly to its GitHub Issue so Orca tracks issue/PR state automatically:

```powershell
orca worktree create --name playbook-roles --issue 2 --agent <agent>
```

Keep the Orca workspace card status current while working:

```powershell
orca worktree set --worktree active --workspace-status in-progress --comment 'Implementing playbook loader and role presets'
```

### 2. Fan out independent features with Orca orchestration

Every spec file under `docs/roadmap/` is self-contained and ready to pass straight to `--spec-file`:

```powershell
orca orchestration worker-start --environment local --worktree new-child --name light-theme-toggle --spec-file docs/roadmap/10-light-theme-toggle.md --agent <agent>
```

Limit concurrent workers per wave to avoid excessive rebase churn across `src/shared/contracts.ts` and `src/main/ipc/registerIpc.ts`.

### 3. Spec lifecycle & cleanup

1. When a feature PR merges into `main`, close its linked GitHub Issue (`Closes #<N>` in the PR description).
2. Remove the completed spec file (`docs/roadmap/<NN>-<slug>.md`) in the same PR or a small cleanup commit so `docs/` stays focused on living documentation (like `docs/DESIGN-SYSTEM.md`).
