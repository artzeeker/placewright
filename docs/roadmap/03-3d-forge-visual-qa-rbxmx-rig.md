# 03 — 3D Asset Forge: Visual Self-Critique Loop, `.rbxmx` Export & Basic Rig/Animations

| Field | Value |
| --- | --- |
| **Issue** | [#4](https://github.com/artzeeker/roblue/issues/4) |
| **Priority** | P1 (High Impact) |
| **Area** | 3D Asset Forge / Viewport |
| **Worktree Slug** | `forge-visual-qa-rbxmx` |
| **Depends On** | None |
| **Parallel-Safe With** | `01`, `02`, `04`, `10` (keep `contracts.ts` / `registerIpc.ts` edits additive) |

## 1. Goal & Motivation

Roblue already leads on technical 3D asset engineering (procedural DSL, GLB/OBJ/FBX import, LODs, part splitting, VRAM/triangle budgets, Roblox validation, and Open Cloud upload). Closing three high-impact gaps from the `rolab.gg` comparison elevates it even further:

1. **Visual Self-Critique Loop** — capture multi-angle renders from `ThreeViewport.tsx` so vision-capable agents can spot awkward proportions, floating parts, or poor readability and auto-refine 1–2 rounds.
2. **Direct `.rbxmx` Export** — serialize procedural/voxel multi-part models to Roblox XML `.rbxmx` so developers can drag/drop or commit assets into Studio immediately without requiring Open Cloud upload.
3. **Basic Rig & Procedural Animations** — attach optional `Motor6D` joint presets and previewable `Idle` / `Walk` / `Attack` animations for creature/character assets.

## 2. Scope

### In Scope
- Extend `ThreeViewportHandle` to capture clean multi-angle PNG snapshots (`iso`, `front`, `side`) with optional R15 reference dummy.
- Opt-in visual self-critique loop (configurable 0, 1, or 2 refinement passes) inside `ProceduralAgentService` for Direct API / vision-capable agents, gracefully skipping with a clear notice when the active agent/model lacks vision support.
- `rbxmxExporter.ts` to serialize multi-part geometry / voxel-style bounding boxes and part metadata (position in studs, orientation, color, material, anchored, canCollide, collision fidelity) into valid Roblox `.rbxmx` XML.
- `proceduralRigService.ts` defining simple humanoid/quadruped/floating-creature joint hierarchies (`Motor6D` definitions) and procedural clip preview (`idle`, `walk`, `attack`) in `ThreeViewport.tsx`.
- UI controls in `AssetsView.tsx` for self-critique toggle, **Export `.rbxmx`**, and rig/animation preview controls.

### Out of Scope
- Full skeletal skinning / FBX bone retargeting / external Blender pipeline.
- Cloud-billed voxel generators.
- Auto-uploading generated `.rbxmx` files to Roblox cloud.

## 3. Existing Codebase Touchpoints

- `src/main/assets/proceduralAgentService.ts` — AI generate/refine loop and repair attempts.
- `src/main/assets/assetsService.ts` — export handlers (`exportGlb`, `exportObj`, `exportPbrPack`), metadata storage, revision history.
- `src/main/assets/proceduralCompiler.ts` — compiled part list, transforms, materials, colors, bounds.
- `src/main/assets/robloxValidator.ts` — triangle/dimension validation reports.
- `src/renderer/src/components/ThreeViewport.tsx` — camera presets (`setCameraPreset`), `captureThumbnail`, R15 dummy (`buildR15Dummy`), animation loop.
- `src/renderer/src/components/AssetsView.tsx` — generator options, inspector tabs, export buttons.
- `src/shared/contracts.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts`.

## 4. Architecture & Implementation Steps

1. **Multi-angle capture in `ThreeViewport.tsx`**:
   - Add `captureAngles(presets: ViewportCameraPreset[], options?: { includeDummy?: boolean }): Promise<Record<string, string>>` on `ThreeViewportHandle` without leaving the user's visible camera displaced (restore camera/target/dummy state after capture).
   - Return compact resized PNG data URLs (e.g., 512×384) to keep multimodal prompt payloads bounded.
2. **Visual Self-Critique in `src/main/assets/proceduralAgentService.ts`**:
   - Accept optional `critiqueImages` / `visualSelfCritiquePasses` (0–2).
   - Flow: generate & compile → pass validation → renderer captures `iso`/`front`/`side` → send image + prompt critique request asking for concrete DSL fixes (only if defects exist; stop early when agent reports `LOOKS_GOOD`) → recompile & save as a new revision so the user can compare/revert.
   - If the selected agent/provider does not support image input, log and surface a non-fatal notice instead of failing the generation.
3. **Create `src/main/assets/rbxmxExporter.ts`**:
   - Serialize Roblox XML `<roblox version="4">` containing a root `Model` with `PrimaryPart` metadata and child `Part` instances (for blocky/primitive/voxel parts extracted from the compiled asset or voxelized approximation), plus `Color3`, `Material`, `Size`, `CFrame`, `Anchored`, `CanCollide`, `CastShadow`.
   - XML-escape every string/name carefully and validate generated XML structure in unit tests.
   - Optionally embed `Motor6D` instances inside `.rbxmx` when a rig preset is attached.
4. **Create `src/main/assets/proceduralRigService.ts`**:
   - Define rig presets (`none`, `biped-simple`, `quadruped-simple`, `floating-creature`) mapping part-name heuristics or explicit joint groups (`Root`, `Torso`, `Head`, `LeftArm`, `RightArm`, `LeftLeg`, `RightLeg`, `Tail`/`Wing`) to local pivot offsets.
   - Provide deterministic keyframe evaluators (`sampleAnimation(rig, clip, timeSec)`) returning part transform deltas for `idle`, `walk`, and `attack`.
5. **Integrate into `ThreeViewport.tsx` & `AssetsView.tsx`**:
   - Add `rigPreset` and `animationClip` (`none | idle | walk | attack`) playback in `ThreeViewport.tsx` requestAnimationFrame loop.
   - Add **Export `.rbxmx`** in the Export tab of `AssetsView.tsx` wired to native save dialog via `assets:export-rbxmx`.
   - Add optional **Visual Self-Critique (0 / 1 / 2 passes)** selector in the generator form.

## 5. Acceptance Criteria

- [ ] `captureAngles` captures `iso`, `front`, and `side` thumbnails and restores the exact prior camera state.
- [ ] Opt-in visual self-critique creates traceable revisions, stops early when approved, and degrades gracefully on non-vision agents.
- [ ] Exported `.rbxmx` files are well-formed Roblox XML v4 with accurate stud dimensions, colors, `CFrame`, and preset flags (and `Motor6D` joints when rigged).
- [ ] Rigged assets preview smooth `idle`, `walk`, and `attack` loops inside `ThreeViewport.tsx`.
- [ ] Unit tests cover `.rbxmx` XML escaping/geometry serialization, rig preset generation, animation sampling, and early-stop critique handling.

## 6. Verification Commands

```powershell
npm run typecheck
npm run lint
npm test
npx vitest run tests/unit/rbxmxExporter.test.ts tests/unit/proceduralRigService.test.ts tests/unit/proceduralAsset.test.ts
```
