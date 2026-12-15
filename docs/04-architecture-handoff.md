# 04 — Engine Architecture & Handoff Reference

This document summarizes the current WebGPU rendering pipeline, GPU memory layouts, multi-light shadow atlas, normal-mapped lighting model, sub-tile collision system, and developer editors so any developer or AI agent can pick up immediately.

---

## 1. Three-Pass WebGPU Rendering Pipeline

Every frame executes inside a single `GPUCommandEncoder` in `src/spriteBatcher.ts`:

```mermaid
flowchart LR
  CPU["CPU: O(N) Bucket by (layer, pipe, tex)<br/>+ Per-light radius culling"] --> P1
  P1["Pass 1 · shadow_cast.wgsl<br/>2.5D Ray-Slab -> shadowMaskAtlas<br/>(rgba8unorm, MAX blend, 2 draws)"] --> P2
  P2["Pass 2 · shadow_blur.wgsl<br/>16-tap Contact-Hardening Vogel Blur<br/>-> shadowBlurredAtlas (1 draw)"] --> P3
  P3["Pass 3 · batch.wgsl + fx_glow.wgsl<br/>Main Scene + depth24plus Z-Test<br/>+ Normal Maps + N-Light Loop"]
```

### Pass Breakdown
| Pass | Target | Blend | Depth | Draw Calls (Typical) | Purpose |
|---|---|---|---|---|---|
| **Pass 1** | `shadowMaskAtlas` (`rgba8unorm`) | `max(src, dst)` | None | **2** (1 per caster texture across ALL N lights) | Projects 2.5D volumetric ray-slab silhouettes (`R=mask`, `G=height`, `B=360° contact AO` on light 0) into per-light atlas tiles. |
| **Pass 2** | `shadowBlurredAtlas` (`rgba8unorm`) | `replace` | None | **1** (fullscreen quad) | Contact-hardening Vogel disk blur across all N atlas tiles simultaneously, strictly clamping taps inside each tile. |
| **Pass 3** | Swapchain (`bgra8unorm`) + `depth24plus` | `alpha` / `additive` | `read-write` (`sprite-alpha`), `read-only` (`fx-additive`), `always` (debug) | **~5** (1 per layer/pipeline/texture, even with 3,000+ walkers!) | Renders ground, decals, Y-sorted world sprites (hardware Z-Test), additive VFX, and optional `__DEBUG__` overlays. |
| **God rays** (optional) | `godraySilhouette` (`rgba8unorm`, ½ res, silhouette mode) + `godraysHalfRes` (`rgba16float`, ½ res), then swapchain | `max`, `replace`, then per `godrayBlend` (alpha / additive / screen / multiply) | None | **2–3 + casters** (silhouette mask: 1 draw per run of casters sharing a texture; ray amount and composite: fullscreen triangles). Run between Pass 2 and Pass 3, composite after Pass 3 | `godrays.wgsl`. `silhouette`: casters' screen silhouettes extruded along every light (point lights fade with their radius) (max with a fading tail, edges stay sharp), then inverted (light between them); direction `godrayAlign`: `shadow` = `lightVec` (point light: away from its ground position), `ray` = `(lightVec.x, lightVec.y + 1)` (point light: away from where it's drawn), + `godrayAngle`. `volumetric`: marches the air column above each pixel (height z drawn straight up) and reads the shadow atlas where each light ray lands, comparing z with the occluder top height in `shadowMaskAtlas.a` (`hitTop / 255`, MAX-blended). `blur`: same without the height test, on the blurred atlas. Ray target: rgb = Σ light color × amount, a = Σ amount (lights with `godRays` off skipped). Composite: disc blur, then (rgb / a) × `godrayColor`, alpha = a × `godrayAlpha`. Only when `lighting.godraysEnabled`. |

---

## 2. GPU Bind Groups & Struct Layouts

### `@group(0)` — Per-Frame Shared Resources
| Binding | Stage | Resource | Layout / Notes |
|---|---|---|---|
| `@binding(0)` | `VERTEX \| FRAGMENT` | `Globals` uniform | **24 floats = 96 bytes** (16-byte aligned). |
| `@binding(1)` | `VERTEX` | `sprites: array<SpriteInstance>` | **20 floats = 80 bytes** per sprite (auto-grows by 2×). |
| `@binding(2)` | `FRAGMENT` | `nearestSamp` | Nearest-neighbor pixel-art sampler. |
| `@binding(3)` | `FRAGMENT` | `shadowBlurredTex` | 1×1 dummy in Pass 1/2 (`pass12Group0BindGroup`), `shadowBlurredAtlas` in Pass 3 (`pass3Group0BindGroup`). |
| `@binding(4)` | `VERTEX \| FRAGMENT` | `lights: array<LightData>` | **16 floats = 64 bytes** per light (`MAX_LIGHTS = 64`). |
| `@binding(5)` | `VERTEX` | `shadowItems: array<u32>` | Packed `(spriteIdx << 8) \| (lightIdx & 0xFF)` for Pass 1 instancing. |

### `@group(1)` — Per-Material Bind Group (Level B)
| Binding | Stage | Resource | Notes |
|---|---|---|---|
| `@binding(0)` | `FRAGMENT` | `spriteTex` | Albedo spritesheet (or `shadowMaskAtlas` in Pass 2). |
| `@binding(1)` | `FRAGMENT` | `normalTex` | Paired tangent-space normal map (`tex.normalMap`) or 1×1 flat normal `(128, 128, 255)` fallback. |

### Exact Struct Definitions (Keep Identical Across All WGSL Files)

- **`Globals` (96 bytes):**
  - `[0..1]` `screenSize: vec2f` (physical canvas px)
  - `[2..3]` `cameraPos: vec2f` (world px)
  - `[4]` `zoom: f32` (physical px per world px)
  - `[5]` `time: f32`
  - `[6]` `pixelSnap: f32`
  - `[7]` `renderFlags: f32` — `bit0`: quantize penumbra, `bit1`: `[DEBUG]` quad wireframe, `bit2`: `[DEBUG]` raw shadow atlas, `bit3`: flip normal Y (DirectX), `bit4`: `[DEBUG]` show normals
  - `[8]` `lightCount: f32`
  - `[9]` `atlasCols: f32`, `[10]` `atlasRows: f32`
  - `[11]` `normalStrength: f32`
  - `[12]` `shadowBlur: f32`, `[13]` `contactHard: f32`, `[14]` `contactBoost: f32`
  - `[15]` `volumeDepthScale: f32`, `[16]` `spriteAoStrength: f32`, `[17]` `spriteAoHeight: f32`
  - `[18]` `lightingEnabled: f32`, `[19]` `_pad0: f32`
  - `[20..23]` `ambientColor: vec4f` (scene-wide ambient RGB + intensity A)

- **`SpriteInstance` (80 bytes):**
  - `pos: vec2f`, `size: vec2f`, `uvRect: vec4f`, `tint: vec4f`, `pivot: vec2f`, `rotation: f32`
  - `volumeParam: f32`: `0` = flat ground (samples cast shadows); `> 0` = box volume; `< 0` = cylinder volume; `abs >= 1.5` = skip vertical Sprite Ground AO (true depth = `abs - 2.0`).
  - `depth: f32`: NDC Z in `[0..1]` (`0` = front, `1` = back) computed from `(layer, sortY)` for Pass 3 `depth24plus` Z-Test.
  - `shadowBase: f32`: world px from the sprite's bottom edge up to the lowest authored shadow cell (`shadowBaseFromMask()` in `src/entities.ts`). `shadow_cast.wgsl` puts the footprint front edge there and crops the silhouette UVs above it, so transparent margins below the drawn object don't offset the shadow.
  - `unlit: f32`: `1` = `batch.wgsl` returns albedo × tint right after the alpha discard, skipping ambient, lights, shadows and AO (`EntityDef.unlit`, e.g. fire).
  - `_pad2: f32`

- **`LightData` (64 bytes):**
  - `lightVec: vec2f` (directional ground shadow vector OR point-light world `(Lx, Ly)`)
  - `lightHeight: f32` (`<= 0` = directional sun, `> 0` = point-light Z height in world px)
  - `radius: f32` (point-light attenuation radius in world px)
  - `directColor: vec4f` (RGB + intensity A — lit areas only)
  - `shadowColor: vec4f` (RGB + intensity A — shadowed / back-facing areas only)
  - `atlasRect: vec4f` (`(u0, v0, u1, v1)` inside `shadowBlurredAtlas`; `u1 <= u0` = unshadowed)

---

## 3. Lighting & Normal Mapping Math (`src/batch.wgsl`)

1. **Normal Space:** OpenGL convention (`+X` right, `+Y` up, `+Z` out of screen toward camera). Verified on `tileset_village_abandoned_n.png`. Optional `flipNormalY` flag supports DirectX normal maps. Rotated sprites rotate `N.xy` via `rotCS`.
2. **3D Light Direction `L`:**
   - **Directional:** `L = normalize(vec3f(-lt.lightVec.x, lt.lightVec.y, 1.0))` (matches the exact 3D sun angle projecting the ground shadow!).
   - **Point Light:** `L = normalize(vec3f(lt.lightVec.x - worldPos.x, worldPos.y - lt.lightVec.y, max(lt.lightHeight - max(worldZ, 0.0), 6.0)))` with smooth radial window attenuation `win^2 / (1 + d^2 / r^2)` reaching `0` at `d >= 2.4 * r`.
3. **Normalized Diffuse (`ndotl`):**
   - `ndotl = clamp(dot(N, L) / max(L.z, 0.35), 0.0, 1.35)`
   - Flat sprites (`N = (0, 0, 1)`) evaluate to `1.0` (unchanged); sunlit bevels catch up to `1.35×` direct light; back-facing surfaces drop toward `0.0` and transition smoothly into `shadowColor`.
4. **Final Decoupled Accumulation:**
   $$\text{lit} = (\text{Ambient} \cdot \text{GroundAO}) + \sum_{i=0}^{N-1} \Big(\text{Direct}_i \cdot \text{ndotl}_i (1 - \text{shadow}_i) + \text{ShadowColor}_i \cdot \big(1 - \min(\text{ndotl}_i, 1)(1 - \text{shadow}_i)\big)\Big)$$
   - Vertical Sprite Ground AO (`spriteAo`) multiplies `lit` on upright static props (`worldZ >= 0`) and is skipped on characters.

---

## 4. Batching, Z-Test Sorting & Zero-Allocation Loop

- `SpriteBatcher.submit()` writes into a reusable `commandPool` (zero per-frame JS object allocation).
- `renderFrame()` buckets commands in **$O(N)$** by `(layer, pipelineOrder, textureOrder, casterBit)` — **no CPU Y-sort**.
- Hardware **`depth24plus` Z-Test** in Pass 3 resolves exact Y-sorting and layer occlusion (cutout sprites `discard` transparent pixels so they don't write depth).
- Result: **8 draw calls total** whether there are 0 walkers or 3,000+ walkers in the scene.

---

## 5. Sub-Tile Collision Grid & Entity Registry

- **`src/collision.ts` (`TileCollisionGrid`):**
  - Flat `flags: Uint8Array` (`COLLISION_SOLID`, `COLLISION_WATER`, `COLLISION_BUILD`) and `occupantId: Int32Array` (`-1` = empty, `>= 0` = `PlacedProp.id`).
  - Subdivided to **half-tile (`8×8px`)** resolution (`COLLISION_SUBDIV = 2`), giving `2×2` collision cells per `16×16px` visual tile.
  - Player uses a **rectangular AABB** at their feet (`10×8px`, `halfW = 5, halfH = 4`) resolved via axis-separated `moveAabb()` (`X` then `Y`) in $O(1)$.
  - Ready for Base Builder placement (`canPlace()`, `stampProp()`, `clearProp()`, `getOccupantAt()`) and future Web Worker A* pathfinding (via shared `flags`).
- **`src/entities.ts` & `public/data/entities.json`:**
  - Single source of truth for all 25 map entities (albedo/normal URLs, tile coords, shadow shape/depth/mask, and `8×8px` binary `collisionCells` mask).
  - Loaded asynchronously by `VillageLevel.load()`.
  - Edited in the Scene editor's Inspector (click an entity in the Entity browser: `src/baseEntityInspector.ts`), with a live lit WebGPU preview (`src/entityPreviewViewport.ts`) where the `8×8px` sub-tiles are painted and lights placed, alpha-based `Auto` footprint generation, and the Scene editor's explicit **`Save` (`Ctrl+S`)** writing `public/data/entities.json` via Vite's dev middleware (`POST /__api/entities`).
