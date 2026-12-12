# 02 · Two-Level Sprite Batching, Render Inspector & Live WGSL

## How to Run

```powershell
npm.cmd run dev      # open http://localhost:5173 in Chrome or Edge
```

- **WASD / Arrow keys:** walk freely through the abandoned village (no collisions enabled yet so you can test Y-sorting in front of and behind every building, statue, and tree).
- **Space:** attack pose.
- **Middle Mouse Button + Drag (while Debug Tool is open):** pan the camera freely 1:1 across the map (detaches player follow; press **`C`**, toggle **Follow player** in *Options*, or close the tool with `F1` to re-lock onto the player).
- **Mouse wheel:** camera zoom (`1×` to `6×`).
- **`F1`:** collapse / expand the WebGPU Render & Batch Tool on the right.

---

## Architecture: Two-Level Auto-Batcher (`src/spriteBatcher.ts`)

Our 2D renderer combines **Level A (GPU Instancing)** and **Level B (SRP-style persistent bind-group state)** automatically:

```mermaid
flowchart LR
    Sub["submit() commands"] --> Sort["Sort: Layer -> Y-Sort -> Order"]
    Sort --> Batch["Partition into Batches (Level A + B)"]
    Batch --> Upload["Single writeBuffer() -> Storage Buffer"]
    Upload --> G0["Bind @group(0) ONCE (Globals + Storage + Sampler)"]
    G0 --> Loop["For each Batch: swap Pipeline / @group(1) ONLY if changed -> draw(6, count, 0, firstInstance)"]
```

### Explicit Bind Group Split (`@group(0)` vs `@group(1)`)
Instead of `layout: 'auto'`, `SpriteBatcher` creates an explicit `GPUPipelineLayout` shared across **all** 2D shaders (`batch.wgsl`, `fx_glow.wgsl`, and live-edited shaders):

| Bind Group | Bound Frequency | Contents |
|---|---|---|
| **`@group(0)`** | **Once per frame** | `binding(0)`: `Globals` uniform (`32 B` — screen, camera, zoom, time, flags)<br>`binding(1)`: `array<SpriteInstance>` read-only storage buffer (`64 B` × $N$)<br>`binding(2)`: shared `nearest` sampler |
| **`@group(1)`** | **Only on texture change** | `binding(0)`: `texture_2d<f32>` view (cached per `GPUTexture` in a `WeakMap`) |

### Why `firstInstance` Makes Multi-Batch Instancing Zero-Copy
Every sprite submitted during the frame is packed sequentially into one contiguous `Float32Array` and uploaded in **one single `queue.writeBuffer` call**. When batch $b$ executes:

```ts
pass.draw(6, batch.count, 0, batch.firstInstance);
```

WebGPU adds `firstInstance` directly to `@builtin(instance_index)` inside `vs_main`, so `sprites[ii]` reads the exact slice belonging to that batch without splitting buffers or re-uploading offsets.

### Watching Y-Sort Split Batches in Real Time
In **Layer 3 (`Y-Sorted World`)**, village buildings/trees (`tileset_village_abandoned.png`) and the hero (`characters/7.png`) are sorted together by their bottom foot `Y` coordinate:
1. All props **north** of the player (`prop.y < player.y`) merge into a single instanced draw call (**Level A**).
2. The player uses `characters/7.png`, triggering a cheap `@group(1)` swap (**Level B**, keeping `batch.wgsl` pipeline and `@group(0)` untouched) for 1 draw call.
3. All props **south** of the player (`prop.y > player.y`) swap `@group(1)` back to `tileset_village_abandoned.png` and merge into 1 instanced draw call that cleanly occludes the player.
4. Finally, **Layer 4 (`Additive VFX`)** switches pipelines to `fx_glow.wgsl` (`additive` blend) to draw all 28 glowing fireflies in 1 draw call.

---

## In-Game Debug Suite (`src/debugPanel.ts`)

### 1. Step-by-Step Render Inspector (Frame Debugger)
- **Single Draw Call Scrubber:** drag the slider (or click `‹` / `›`) through `Step 0` (Pass Clear) and `DC #0 .. DC #(N-1)` (click `All` to return to the full frame overview).
- **Hide Later Draws & Canvas Highlight:** toggle **`Hide later draws`** to watch the frame build up cumulatively draw-call by draw-call, and **`Highlight on canvas`** to pulse the active draw call's quads in gold.
- **Full Draw Call Detail View:** uses the entire lower panel to display the exact `pass.draw(6, count, 0, firstInstance)` command, flush reason, `+setPipeline` / `+@group(1)` state transitions, instance & byte slice in the storage buffer, world `Y` span, blend equation, a 1-click **`Edit in Live WGSL →`** shortcut, and a large pixel-art preview of the bound `@group(1)` texture with **live yellow rectangles overlaid on the exact UV regions sampled by that draw call**.

### 2. Options & Level A vs Level B Stress Benchmark
- Toggle **`Disable Level A Instancing`** to force 1 draw call per sprite (pure Level B) and observe draw calls jump from `~7` to `900+` (or `3,900+` with extra walkers).
- Use **`Extra Y-Sorted Walkers`** (`0..3000`) to spawn thousands of animated Y-sorted characters interleaving with village trees and houses.

### 3. Live In-Game WGSL Shader Editor
- Edit `batch.wgsl` (`sprite-alpha`) or `fx_glow.wgsl` (`fx-additive`) directly inside the **`Live WGSL`** tab while playing.
- Compilation runs asynchronously via `createShaderModule` + `getCompilationInfo()` + `createRenderPipelineAsync` wrapped in a `validation` error scope:
  - If your edit contains a syntax or type error, **the game keeps running the last valid pipeline** without flickering or crashing and prints exact `Line:Col` diagnostics below the editor.
  - Once valid, the `GPURenderPipeline` hot-swaps in ~1–3 ms.
- Includes 1-click presets (**Moonlight Lantern**, **Wind Sway**, **CRT Scanlines**) to demonstrate vertex and fragment hot-editing.

---

## File Map

| File | Purpose |
|---|---|
| `src/spriteBatcher.ts` | Two-level WebGPU sprite batcher, draw-call telemetry, and async WGSL hot-recompiler. |
| `src/batch.wgsl` | Instanced alpha-blended 2D sprite shader + inspector highlight/bounds visualization. |
| `src/fx_glow.wgsl` | Instanced additive-blended procedural glow shader for fireflies/VFX. |
| `src/camera.ts` | 2D smooth-follow camera with zoom and pixel-perfect snapping. |
| `src/level.ts` | Abandoned village test map (`tileset_village_abandoned.png`, `tileset_floor.png`, `characters/7.png`). |
| `src/debugPanel.ts` | Docked UI for telemetry, Step-by-Step Render Inspector, options, and Live WGSL Editor. |
| `src/main.ts` | Frame loop wiring WebGPU, `SpriteBatcher`, `VillageLevel`, `Camera2D`, and Vite HMR. |
