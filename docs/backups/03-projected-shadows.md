# 03 · Volumetric Sprite-Stacked 2.5D Shadows, Blur & Debug Directives

## Overview

Upright 2D sprites (`Layer 3`: buildings, ruins, statues, trees, boulders, and characters) cast **volumetric 2.5D pixel-art shadows** onto the terrain using a **two-pass WebGPU pipeline** with zero extra CPU submissions or instance buffer duplication:

```mermaid
flowchart LR
    SB["Shared Storage Buffer: SpriteInstance[]"] --> P1["Pass 1: shadow_cast.wgsl (draw 6*K verts/inst) -> shadowMaskTex (MAX blend)"]
    SB --> P2["Pass 2: Main Swapchain"]
    G["Layer 0 & 1: Ground + Decals"] --> P2
    P1 -- "R = 3D Swept Mask, G = Height Ratio" --> Comp["Layer 2: shadow_composite.wgsl (Contact-Hardening Blur)"]
    Comp --> P2
    W["Layer 3: Y-Sorted World + Layer 4: VFX"] --> P2
```

---

## Solving the "Cardboard Cutout" Artifact via GPU Sprite-Stacking (`src/shadow_cast.wgsl`)

In 3/4 oblique top-down pixel art, an `80 px` tall house sprite is **not** an `80 px` vertical flat wall: roughly half of its pixel height represents **ground footprint depth** ($-Y$) and the remainder is **vertical wall/roof height** ($+Z$). Projecting a single flat quad produces paper-thin side shadows and hollow side walls.

Instead, each `SpriteInstance` packs a signed `volumeParam` float:
- **`volumeParam > 0` (`'box'`):** rectangular prism footprint (houses, stone arches, walls, pillars). Every depth slice retains `100%` width, sweeping a solid 3D block shadow from the rear wall (`frontY - depth`) to the front doorstep (`frontY`).
- **`volumeParam < 0` (`'cylinder'`):** rounded elliptical footprint (trees, boulders, statues, characters). Slices taper horizontally by $\sqrt{1 - u^2}$ across $u \in [-1, 1]$, sweeping a rounded 3D canopy/body shadow.

### Zero-CPU Extrusion (`draw(6 * K, instanceCount)`)
Pass 1 multiplies the vertex count per instance by `K = volumeSlices` (`1..16`, default `10`):
- `sliceIdx = vertex_index / 6u` (`0 .. K - 1`)
- `corner = corners[vertex_index % 6u]`

Because Pass 1 renders with hardware **`GPUBlendOperation = 'max'`**, all $K$ slices and all overlapping objects merge into one seam-free 3D shadow volume in `R` while preserving the minimum-distance contact height gradient in `G` (`G = 0` right along the entire 3D side-wall and front-wall perimeter, rising to `G = 1` at the far roof/canopy tip). Setting **`Volume slices = 1×`** reverts to flat 1-slice cardboard mode for instant A/B comparison.

---

## Contact-Hardening Vogel-Disk Blur (`src/shadow_composite.wgsl`)

Drawn on **Layer 2** (after ground tiles and decals, before `Layer 3` Y-Sorted World):
1. **8-Tap Neighborhood Height Search** finds the local caster height $G$ even on outer-penumbra pixels just outside a silhouette edge.
2. **16-Tap Golden-Angle Spiral Filter** scales blur radius by $\text{mix}(1, G, \text{contactHard})$, keeping roots, walls, and boots sharp while softening distant treetops.

---

## Compile-Time Debug Stripping (`__DEBUG__` & `#ifdef DEBUG`)

All debug tooling is isolated behind compile-time directives so production builds remain lean:
- **TypeScript / Vite (`vite.config.ts`, `src/env.d.ts`):** defines `__DEBUG__ = mode !== 'production'`. In `npm.cmd run build` (production), Rollup/esbuild dead-code eliminates `DebugPanel`, `errorOverlay`, draw-call telemetry arrays, UV sampling sets, and GPU staging readback buffers.
- **WGSL Preprocessor (`src/wgslPreprocessor.ts`):** processes `#ifdef DEBUG` / `// #ifdef DEBUG` ... `#endif` directives before `device.createShaderModule`, physically stripping wireframe bounds and raw shadow-buffer visualization branches from production GPU shaders while keeping `.wgsl` files valid for IDE `naga` inspection.
