# Jueguin — AI Agent Handoff & Project Guide

A custom **2D top-down RPG + grid-snapped Base Builder** engine built from scratch on **WebGPU + TypeScript + Vite**, designed for full shader/pipeline control, high sprite throughput, and in-browser developer tooling.

---

## 1. Quick Start & Commands (Windows PowerShell 5.1)

> **Important (Windows PowerShell 5.1):** `npm.ps1` / `npx.ps1` are blocked by execution policy. Always invoke **`npm.cmd`** and **`npx.cmd`**, and never use `&&` / `||` chaining (use `;` and check `$LASTEXITCODE`).

```powershell
npx.cmd vite --port 5173 --strictPort   # Dev server (COOP/COEP enabled, __DEBUG__ = true)
npx.cmd tsc --noEmit                    # TypeScript check
npx.cmd vite build                      # Production build (__DEBUG__ = false, strips debug code & shaders)
```

### Live Dev Routes
- **Scene editor + Inspector (`F1`):** `http://localhost:5173/` (`index.html` → `src/main.ts`; `?scene=<id>` opens a scene). Starts **stopped** (edit mode); Unity-style `Play / Pause / Reset / Stop` in the top bar (`Ctrl+P`, `Ctrl+Shift+P`), `Save` / `Discard` (`Ctrl+S`), Undo / Redo (`Ctrl+Z` / `Ctrl+Y`, edit mode only). Three collapsible docks: Outliner (left, `F3`), Inspector (right, `F1`), Entity browser (bottom, `F4`). The old controls help box is gone; `#hud` only shows the collision debug readout (`F2`). Stop reverts everything changed while playing. Production builds skip the editor and play the first scene right away.
- **Shared top bar** (`src/topbar.ts`): `Scene · Catalog · Text` on every tool page; pages put their own actions in its center / right slots.
- **CC0 Asset Catalog & Spritesheet Inspector:** `http://localhost:5173/catalog.html` (`src/catalog.ts`)
- **Text editor (text styles):** `http://localhost:5173/texts.html` (`src/textEditor.ts`): style list (add / duplicate / remove) on the left, live preview of the selected style's sample text in the centre (zoom + background, editor-only), its options in the Inspector on the right (name, id, preview text, font atlas, size, letter / line spacing, align, fill, outline, glow, shadow). Top bar actions match the Scene editor (shared `.tb-btn` / `.save-pill` styles in `src/topbar.ts`): Undo / Redo (`Ctrl+Z` / `Ctrl+Y`, snapshots through `src/undoHistory.ts`, one step per finished edit), status pill, `Save` (`Ctrl+S`, green while dirty), `Discard`.
- **Text Lab (glyph atlas / SDF tests + Bake):** `http://localhost:5173/text.html` (`src/textLab.ts`). Headless bake: `text.html?bake=<Family>&name=<file>`
- **Dev Save API:** `POST /__api/entities` (Vite middleware in `vite.config.ts`, writes directly to `public/data/entities.json`), `GET` / `POST /__api/scene?id=<id>` (reads / writes `public/data/scenes/<id>.json`, compact formatting via `formatJson`), `POST /__api/font-atlas` (writes `public/fonts/baked/<name>.png` + `.json`), `GET` / `POST /__api/text-styles` (`public/data/textStyles.json`), `GET /__api/font-atlases` (baked atlas names)

---

## 2. User Preferences & Non-Negotiable Rules

1. **Language policy:** Converse with the user in **Spanish**, but write **ALL code, comments, documentation, UI labels, logs, and error messages in English**.
2. **Compile-time debug stripping:** All debug-only UI, telemetry, overlays, and WGSL visualization branches must live behind `__DEBUG__` (TS/Vite) and `// #ifdef DEBUG` ... `// #endif` (WGSL via `src/wgslPreprocessor.ts`). Production builds must stay completely clean.
3. **UI style:** Minimalist flat dark-graphite developer tool aesthetic (`#18181c`, 1px hairlines, tabular monospace metrics, zero flashy gradients or nested card clutter). Keep all error overlay text selectable (`user-select: text`).
4. **Explicit Save over auto-save:** For editors/tools (like the Scene editor), prefer explicit **Save (`Ctrl+S`)** + **Discard** buttons rather than auto-saving every click so the user can experiment freely.
5. **Collisions:** Pure **AABB** (no circles, including the player's feet box) on a **single-threaded** sub-tile (`8×8px`) collision grid (`TileCollisionGrid`). Do **not** move collisions to a Web Worker (save Workers for A* pathfinding / procedural gen / heavy base simulation later).
6. **Character AO:** Characters (`player`, `stressWalkers`) must **not** receive vertical Sprite Ground AO (`receiveSpriteAo: false`).
7. **Fireflies:** An entity (`firefly` in `entities.json`) with the `firefly` behaviour. Each instance joins the scene's shared `FireflySystem` (`src/fireflies.ts`, created lazily by `VillageLevel.fireflies`), which owns color (random per instance), flight around the instance's x / y (its home, never moved), drawing and lights. Keep firefly logic in the system, not in per-instance code.
8. **Lighting model:** Strictly decoupled 3-channel model:
   - **Scene Ambient** affects everything (modulated by ground contact AO).
   - **Per-light Direct** affects **only** lit areas.
   - **Per-light Shadow** affects **only** shadowed / back-facing areas.
   - Each scene stores its **own lighting** (`lighting.settings` in its scene file); presets are templates applied from `Lighting → Preset`. `Ambient` and `Directional` light can each be switched off (`ambientEnabled` / `directEnabled`).
   - Default preset values in `src/lightingPresets.ts` (`Default`) were hand-tuned by the user — do not overwrite them in code unless asked. The user overwrites presets (built-ins included) from the Inspector: overwrites are stored in `localStorage` (`jueguin.lightingPresetOverrides.v1`), `Revert` restores the code values.

---

## 3. Repository File Map

### Active Engine & Shaders (`src/`)
| File | Responsibility |
|---|---|
| `src/main.ts` | Entry point, HMR lifecycle (`window.__jueguinCleanup` + `AbortController`), pipeline registration, RAF loop. |
| `src/gpu.ts` | WebGPU bootstrap (`window.__jueguinDevice` singleton for safe HMR), `TextureInfo` (with optional `normalMap`), `loadTextureInfo()`. |
| `src/spriteBatcher.ts` | Two-level auto-batcher, `O(N)` bucketed batching, pooled commands, `depth24plus` Z-Test, 3-pass Multi-Light 2D Shadow Atlas renderer, live WGSL hot-reload. |
| `src/batch.wgsl` | Pass 3 main sprite shader: `depth24plus` Z-Test, tangent-space normal mapping (OpenGL `+Y` up), N-light shadow atlas sampling, 3-channel decoupled lighting, vertical Sprite Ground AO. |
| `src/shadow_cast.wgsl` | Pass 1 multi-light 2.5D ray-slab volumetric shadow caster + 360° ground contact AO (on light 0) writing into 2D Shadow Atlas (`MAX` blend, strictly tile-clipped). |
| `src/shadow_blur.wgsl` | Pass 2 single-draw-call contact-hardening 16-tap Vogel disk blur over all N atlas tiles (strictly tile-clamped, zero cross-tile bleed) + `#ifdef DEBUG` raw atlas viewer. |
| `src/fx_glow.wgsl` | Pass 3 additive radial glow orb (`fx-additive`: entity light glows, point-light torch orb; `depthMode: 'read-only'`). |
| `src/fx_sparkle.wgsl` | Pass 3 additive sprite shader (`fx-sparkle`): the texture's own shape, tinted and unlit (firefly sparkles). |
| `src/debug_rect.wgsl` | `__DEBUG__`-only unlit bordered-rect shader for the tile collision overlay and the selection outlines (`depthMode: 'always'`). |
| `src/wgslPreprocessor.ts` | Strips `// #ifdef DEBUG` ... `// #endif` blocks in production builds. |
| `src/camera.ts` | 2D camera with smooth follow, pixel-perfect snap, middle-mouse free pan (`C` re-locks). |
| `src/input.ts` | Keyboard state tracker (`WASD`, arrows, `Space`). |
| `src/collision.ts` | `TileCollisionGrid` (`Uint8Array` flags + `Int32Array` occupantId) & axis-separated AABB `moveAabb()` resolver. |
| `src/collisionDebug.ts` | `__DEBUG__`-only collision debug mode (`F2` / `Scene → Collision debug`): 8px grid, cells colored by consistency with the props' current footprints (ok / ghost / wrong owner / missing), drawn-sprite vs collision-mask rects, roamer probes, player feet AABB & hit box, hover HUD readout. Tree-shaken from production. |
| `src/entities.ts` | Shared `EntityDef` registry (`public/data/entities.json`), sub-tile `8×8px` shadow & collision masks (shadow optionally per facing direction via `shadowByDir` / `getDirShadow()` for directional spritesheets), alpha-based `autoGenerateMaskFromImage()`. Built-in `player` entity (`PLAYER_ENTITY_ID`). |
| `src/behaviours.ts` | Unity-style entity behaviours, data side: `BEHAVIOUR_TYPES` schemas (label, range, default per parameter; numbers or entity ids) for `playerInput`, `locomotion`, `attack`, `carryThrow`, `builder`, `wander`, `seekPlayer`, `firefly`, `throwable`; `EntityDef.behaviours` = `[{ type, params }]`; normalize / clone helpers, `isPlayerEntity()` (has `playerInput`). Old fields (`sprite.wander`, `comeToPlayerWhen`, `throwable`) are turned into behaviours on load by `upgradeEntityDef()` (`src/entities.ts`). |
| `src/actor.ts` | Behaviours runtime: `Actor` (attached to a scene instance whose entity has runtime behaviours; facing, behaviour list, `get(Type)` like `GetComponent`) and one class per behaviour (`PlayerInput`, `Locomotion` with acceleration / braking, `Attack`, `CarryThrow`, `Builder`, `Wander`, `SeekPlayer`, `Firefly` (only joins the shared `FireflySystem`); `throwable` is a marker). Parameters are read from the actor's def every frame, so Inspector edits apply live. World access through `ActorWorld` (implemented by `VillageLevel`). |
| `src/behaviourInspector.ts` | Behaviour cards (slider + number per parameter, entity pickers, × to remove) and the `+ Add behaviour` picker, generated from the schemas; used by the Scene Inspector (instance and base entity views). |
| `src/level.ts` | `VillageLevel`: scene runtime (`loadScene()` / `toSceneData()`), instances + their Actors (`player` = first instance with `playerInput`, or null), prop hit-testing (`findPropInBox`, `pickPropAt`), `tryMoveProp`, thrown objects, stress-test walkers, instance editing API (`addEntityInstance`, `makeInstanceLocal`, `revertInstanceToBase`). |
| `src/scene.ts` | Scene file format (`SceneData`: size, lighting, ground tiles, decals, entity instances) + load / save. Files: `public/data/scenes/index.json` and `<id>.json`. An instance is `{ entity, x, y }`, plus a full `def` copy once edited on its own (no per-field overrides). The player is an ordinary instance of the `player` entity, and optional (older files' `spawn` / `player` become an instance on load). |
| `src/sceneSession.ts` | `__DEBUG__` Scene editor session: Play / Pause / Reset / Stop (snapshot + restore of the scene; base entity edits made while playing are kept and become one undo step on Stop), scene picker, dirty tracking, Save (scene file + `entities.json` when bases changed) / Discard (reloads both). Undo / redo of edit-mode changes (`Ctrl+Z`, `Ctrl+Y` / `Ctrl+Shift+Z`, top-bar buttons): snapshots of the scene and the base entities, one step per finished edit (on mouse release or after 400 ms quiet); edit sites just call `markDirty()`. |
| `src/undoHistory.ts` | Generic snapshot `UndoHistory<T>` (past / present / future stacks, 100-step limit) + `isTextEditing()` (text fields keep the browser's own Ctrl+Z). Used by the Scene and Text editors. |
| `src/sceneEntityInspector.ts` | `__DEBUG__` Inspector `Entities` tab (first tab): owns the editor selection (an instance or a base entity). Instance view: Transform + Behaviours (edit, add, remove), duplicate / delete / revert, `Overwrite base` (copies the instance into its base; saved with Save), `Edit base →` (selects the base); selection outline. Base view: `src/baseEntityInspector.ts`, with every instance of the base outlined. |
| `src/baseEntityInspector.ts` | `__DEBUG__` Inspector view of a base entity (replaces the old Entity Editor): Entity (name, category), Sprite (live preview `src/entityPreviewViewport.ts`, sticky while scrolling; animation clip, direction, frame stepping, play), Textures (albedo / normal paths), Rendering (unlit, cast shadow, sprite AO, shadow shape / depth / footprint), Collision, Lights, Behaviours. Footprints and lights are edited in the preview. Edits the shared `EntityDef` in place (`level.baseDefChanged()`). |
| `src/entityPreviewViewport.ts` | `__DEBUG__` live WebGPU preview of a base entity in the Inspector: its own canvas + `SpriteBatcher` (same device and shaders), the scene's lighting (shadows, contact AO, sprite AO, normal maps, the entity's lights). Wheel zoom toward the cursor, middle / left drag pans, double-click re-frames; resizable height and a `Bg` button cycling the ground (grass, dirt, solid colours), both saved in `localStorage`. Edit modes: paint the collision / shadow 8×8 grid, place lights. |
| `src/sceneOutliner.ts` | `__DEBUG__` Outliner dock (left, `F3`): all instances (the player included); click selects, double-click focuses. |
| `src/entityBrowser.ts` | `__DEBUG__` Entity browser dock (bottom, between Outliner and Inspector, `F4`): entity thumbnails with text + category filter; click one to edit the base entity in the Inspector, drag it into the viewport to place an instance. |
| `src/dockResize.ts` | `__DEBUG__` drag-to-resize handles on the docks' inner edges (CSS vars `--outliner-w` / `--inspector-w` / `--browser-h`, saved in `localStorage`; double-click resets). |
| `src/entityThumbs.ts` | Entity thumbnail canvases (build hotbar + Entity browser). |
| `src/topbar.ts` | Shared dev top bar (`mountTopbar(page)`). |
| `src/fireflies.ts` | `FireflySystem`: one per scene, shared by every `Firefly` instance (rule 7). One update loop (Lissajous flight around home, height bob, twinkle), draws the entity's sprite tinted through `fx-sparkle` and submits the entity's lights at the firefly's position in its color. |
| `src/lightingPresets.ts` | Built-in (`Default`, `Golden Hour`, `Moonlight`, `Overcast`, `Torchlight`) + `localStorage` custom presets and built-in overwrites (`overwriteLightingPreset`, `saveLightingPresetAs`, `revertBuiltinLightingPreset`), `normalizeLightingSettings()`. |
| `src/debugPanel.ts` | `__DEBUG__` Inspector (`F1`): `Lighting` (scene lighting: presets, Ambient & Directional Light, Shadows & Shading), `Entities`, `Debug` (camera, collisions, buffer views, batcher benchmark), `Performance` (frame metrics: FPS / CPU, sprites, draws, swaps, buffer + draw call scrubber), live `WGSL` editor; viewport left-click select + drag (`Shift` snaps 8px, `Del` deletes). |
| `src/glyphAtlas.ts` | Glyph atlas from Canvas 2D text: layout/packing, distance-field encodings (`stroke-sdf`, `stroke-sdf-square` for pixel fonts, `chebyshev-sdf`, `edt-sdf`, `blur`, `bitmap`), `r8unorm` upload, baked atlas save format + `loadBakedGlyphAtlas()`. |
| `src/textRenderer.ts` + `src/text_ui.wgsl` | Screen-space text: baked atlas, `shape()` (letter / line spacing, left / center / right align), one instanced quad per glyph with per-glyph transform & effects (alpha, weight, blur, blocky dissolve), fill/outline/glow/shadow from the distance field. Own render pass after Pass 3 (`loadOp: 'load'`, no depth). |
| `src/textStyles.ts` | `TextStyleDef` (named text look: font atlas, size, spacing, align, fill / outline / glow / shadow; effect sizes in atlas px so they scale with size), `loadTextStyles()` (`public/data/textStyles.json`), `normalizeTextStyle()`, and `toRendererStyle()` / `toGlyphInstance()` / `toShapeOptions()` to draw one with `TextRenderer`. |
| `src/textEditor.ts` | `__DEBUG__` Text editor page (`texts.html`), see Live Dev Routes. |
| `src/locationTitle.ts` | Animated location title card shown when a scene starts playing (scene `title`, e.g. "Villa abandonada"). |
| `src/errorOverlay.ts` | `__DEBUG__` selectable/copyable WebGPU validation & runtime error overlay. |

### Standalone Tools & Data
| File | Responsibility |
|---|---|
| `catalog.html` + `src/catalog.ts` | CC0 asset browser & animation/audio inspector for 1127 assets in `public/library/` (`public/library/catalog.json`, which records each pack's license, author and source URL; each pack folder also has a `SOURCE.md`). |
| `text.html` + `src/textLab.ts` + `src/text.wgsl` | Text Lab: compares atlas encodings side by side, per-effect toggles, atlas viewer, Bake button. |
| `public/fonts/` | Test fonts (`Pixelta.ttf`, `CutePixel.ttf`, license unconfirmed, see `SOURCE.md`) and `baked/` atlases loaded by the game (`cutepixel`: 64px raster, spread 18, `stroke-sdf-square`). |
| `public/data/textStyles.json` | Text styles (`{ version, styles: [] }`), written by the Text editor's Save. Not used by the game yet (the location title still has its own style in `src/locationTitle.ts`). |
| `public/data/entities.json` | Base entity definitions, edited in the Scene Inspector (click an entity in the Entity browser) and written by the Scene editor's Save. |
| `public/data/scenes/` | Scene files saved from the Scene editor (`index.json` lists them). |
| `public/library/ninja-world/map/tileset_village_abandoned_n.png` | User-generated OpenGL (`+Y` up) tangent-space normal map (`320×192`) paired with `tileset_village_abandoned.png`. |
| `tools/fetch-free-assets.mjs` | Script that downloaded and indexed the CC0 library into `public/library/` (Pixel-Boy packs, plus `ninja-actors`: animals, characters & monsters from the full Ninja Adventure pack by Pixel-Boy & AAA, CC0). |

### Legacy Files (Unused, Kept from Early Prototypes)
- `src/sprite.wgsl`, `src/spriteRenderer.ts` (Lesson 01 single-sprite demo)
- `src/shadow_composite.wgsl` (replaced by `src/shadow_blur.wgsl` when moving to decoupled 3-pass lighting)

---

## 4. Solved Gotchas (Do Not Re-Introduce!)

1. **WGSL Uniformity Analysis:** Never call `textureSample()` after a non-uniform branch (e.g. `if (col.a < 0.01) discard;` or `if (edge < 0.04) return;`). Use **`textureSampleLevel(..., 0.0)`** instead (pixel art has no mipmaps anyway).
2. **WGSL `discard;` control flow:** `discard;` does **not** terminate control flow in WGSL; always follow it with `return vec4f(0.0);` if it's at the end of a fragment function.
3. **WebGPU Texture Usage Hazard:** Never bind `shadowBlurredTex` as both `TEXTURE_BINDING` and `RENDER_ATTACHMENT` in the same pass. `SpriteBatcher` keeps two `@group(0)` bind groups (`pass12Group0BindGroup` with a 1×1 dummy vs `pass3Group0BindGroup` with `shadowBlurredTex`).
4. **Vite HMR Dual `GPUDevice` Crash:** HMR re-executing `main.ts` used to create a second `GPUDevice` while the old RAF loop still held the swapchain texture. Fixed via `window.__jueguinDevice` singleton in `src/gpu.ts` + `window.__jueguinCleanup` & `AbortController` in `src/main.ts`.
5. **Pass 3 Depth Attachment Match:** Every pipeline drawn inside Pass 3 (including `__DEBUG__` `shadow-raw-preview` and `debug-rect`) **must** declare `depthStencil: { format: 'depth24plus', ... }` matching Pass 3's `depthStencilAttachment`.
6. **Struct Alignment:** Keep `Globals` (24 floats = 96 B), `SpriteInstance` (20 floats = 80 B), and `LightData` (16 floats = 64 B) byte-identical across all WGSL shaders (`batch.wgsl`, `shadow_cast.wgsl`, `shadow_blur.wgsl`, `fx_glow.wgsl`, `debug_rect.wgsl`).

---

## 5. Recommended Next Steps

See [`docs/04-architecture-handoff.md`](docs/04-architecture-handoff.md) for full technical details. Logical next features aligned with the user's vision:
1. **Base Builder Placement Mode:** Build menu picking from `EntityDef`, translucent ghost preview snapped to `8px`/`16px` grid, green/red validity feedback via `collisionGrid.canPlace(cells)`, place/demolish updating `TileCollisionGrid` incrementally (`stampProp` / `clearProp`).
2. **Per-Cell Shadow Footprint Extrusion:** Use the `shadowCells` mask already authored in the Scene Inspector to drive custom non-rectangular 2.5D shadow shapes (e.g., hollow archways, L-shaped buildings) in `shadow_cast.wgsl`.
3. **Web Worker A* Pathfinding:** Share `TileCollisionGrid.flags` (`Uint8Array`) with a Worker for villager/enemy navigation around player-built structures.
4. **Scene editing:** ground tile painting, new scene creation, per-field instance overrides; runtime save games (scene files already hold the authored level).
