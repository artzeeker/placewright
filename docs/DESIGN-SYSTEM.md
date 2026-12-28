# Roblue Studio Design System

**English** · [ไทย](./DESIGN-SYSTEM.th.md)

Related: [AGENTS](./AGENTS.md) · [Plan](./PLAN.md)

Roblue uses a **calm, flat, monochrome-first neutral charcoal** studio aesthetic anchored by **Roblue Blue (`#3661FF` brand / `#3b63f6` primary CTA)** from `build/icon.svg`. Pure black/white glare, rainbow status badges, and card-inside-card nesting are avoided so the interface stays comfortable for long sessions.

---

## Single Source of Truth

| Layer | File | Purpose |
|---|---|---|
| **Typed TS Tokens** | `src/shared/themeTokens.ts` | Shared `dark` & `light` values consumed by Electron `main` (`titleBarOverlay`, window bg), Monaco themes (`roblue-dark` / `roblue-light`), Three.js viewport presets, Git commit graph lanes, and thumbnail canvas fills. |
| **CSS Design Tokens** | `src/renderer/src/styles/tokens.css` | Canonical CSS custom properties (`:root`, `:root[data-theme='dark']`, `:root[data-theme='light']`, `:root[data-density='compact']`), plus `.hljs*` syntax tokens. |
| **UI Primitives & Status Bar** | `src/renderer/src/styles/primitives.css` | Unified `32px` recessed form controls, flush joined `.agent-picker-inline` dropdown+refresh, `.btn--sm`, `.statusbar`, and `.u-*` layout utilities. |
| **Automated Guardrail** | `tests/unit/designTokens.test.ts` | Vitest suite that **fails `npm test`** on raw hex colors, colored `rgba()`/`rgb()`, undefined `var(--*)`, or hardcoded hex in guarded TS/TSX files. |

---

## Core Visual Rules

1. **Soft Neutral Charcoal Contrast & Desaturated Accents**:
   - Surfaces step gently: `--surface-void` (`#111215`) → `--surface-recessed` (`#131519`) → `--surface-sunken` (`#15171b`) → `--surface-canvas` (`#181a1f`) → `--surface-panel` (`#1f2228`) → `--surface-elevated` (`#282c35`).
   - Primary ink is restful off-white (`#eaedf2`), secondary (`#9ca3b0`), muted (`#707786`).
   - **Primary CTA (`.btn--primary`)**: balanced Roblue Blue (`#3b63f6` fill, `#f8faff` ink). Reserve it for one clear primary action per view — secondary actions like `Test ACP connection` and installer rows use `.btn--secondary`.
2. **Monochrome-First Semantic Pills**:
   - Status pills (`.pill--success`, `.pill--warning`, `.pill--danger`, `.pill--accent`, `.pill--neutral`) share a calm neutral surface. Only the small `6px` `.pill__dot` carries muted semantic color (`--success` `#4ea87b`, `--warning` `#c9984c`, `--danger` `#cf636f`, `--accent` `#4d75ff`).
   - Active rows (chat sessions, file explorer, branches, agent choices) use a flat elevated background (`--surface-elevated`) rather than thick colored sidebars or glowing borders.
3. **No Card-inside-Card Nesting**:
   - Settings uses flat hairline-divided sections on canvas with single rounded row-list containers (`.agent-choice-list`, `.settings-installer-grid`, `.mcp-server-list`).
   - Project cards use flush borderless preview thumbnails (zero inner rounded border box).
4. **Control Alignment & Dropdown Clarity**:
   - All standard form inputs, selects, and inline input-group buttons align at exact `32px` height (`var(--control-height-md)`) with recessed background and clear `1px` borders (`--border`).
   - Refresh buttons next to model selectors live inside one flush joined `.agent-picker-inline` container instead of floating separately.
   - Rare actions stay small, borderless `.btn--ghost` / icon buttons, and persistent status lives in `StatusBar.tsx` (`26px` bottom bar).

---

## Do's & Don'ts for Future Changes

- **DO** use CSS custom properties from `tokens.css` only.
- **DO** prefer hairline-divided lists and flat sections over nested bordered cards.
- **DO** align paired inputs, selects, and buttons to `var(--control-height-md)` (`32px`).
- **DON'T** introduce raw `#hex` colors or colored `rgba(r, g, b, a)` outside `tokens.css` and `themeTokens.ts`.
- **ALWAYS** run `npm test` — `tests/unit/designTokens.test.ts` automatically enforces token compliance.
