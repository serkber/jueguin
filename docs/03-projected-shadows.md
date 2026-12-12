# 03 · Volumetric 2.5D Ray-Slab Shadows, Blur & Debug Directives

## Overview

Upright 2D sprites (`Layer 3`: buildings, ruins, statues, trees, boulders, and characters) cast **continuous 2.5D volumetric pixel-art shadows** onto the terrain using a **two-pass WebGPU pipeline** with just **1 quad (6 vertices) per sprite** and zero extra CPU submissions:

```mermaid
flowchart LR
    SB["Shared Storage Buffer: SpriteInstance[]"] --> P1["Pass 1: shadow_cast.wgsl (1 quad/sprite ray-slab) -> shadowMaskTex (MAX blend)"]
    SB --> P2["Pass 2: Main Swapchain"]
    G["Layer 0 & 1: Ground + Decals"] --> P2
    P1 -- "R = 3D Swept Mask, G = Contact Height" --> Comp["Layer 2: shadow_composite.wgsl (Contact-Hardening Blur)"]
    Comp --> P2
    W["Layer 3: Y-Sorted World + Layer 4: VFX"] --> P2
```

---

## Single-Quad 2.5D Volumetric Ray-Slab Projection (`src/shadow_cast.wgsl`)

Naively skewing flat quads (even multi-sliced quads) collapses to degenerate 0-height lines whenever light is horizontal (`0°` / `180°`, where `lightVec.y == 0`), causing shadows to vanish completely.

Instead, each caster emits **one single ground-space bounding quad (`6` vertices)** enclosing its 3D footprint `[boxMinX..boxMaxX] × [frontY - D .. frontY]` unioned with the ground projection of its top plane at height $H_z$:
- Even at `0°` or `180°`, the bounding quad retains full height $D$ (footprint depth) and width $W + |H_z L_x|$.
- In `fs_main`, each ground pixel $(x, y, 0)$ marches a ray upward toward the light ($\vec{p}_{\text{obj}}(h) = P + h \cdot \vec{s}$):
  1. Analytic 2D AABB ray-slab intersection computes the exact height interval $[h_{\min}, h_{\max}] \subseteq [0, H_z]$. Pixels outside the slab `discard` immediately with zero texture taps.
  2. A 12-step march from $h_{\min}$ upward samples `spriteTex` via `textureSampleLevel` (checking elliptical cross-sections for `'cylinder'` objects like trees/characters, and full rectangles for `'box'` buildings/walls).
  3. On the first opaque texel, the shader outputs `R = 1.0` and `G = hitH / H_z` (exact closest-blocker height for contact-hardening blur) into `shadowMaskTex` with hardware `MAX` blending.

---

## Contact-Hardening Vogel-Disk Blur (`src/shadow_composite.wgsl`)

Drawn on **Layer 2** (after ground tiles and decals, before `Layer 3` Y-Sorted World):
1. **8-Tap Neighborhood Height Search** finds nearby caster height $G$ even on outer-penumbra pixels just outside a silhouette edge.
2. **16-Tap Golden-Angle Spiral Filter** scales blur radius by $\text{mix}(1, G, \text{contactHard})$, keeping walls, roots, and boots crisp while softening distant treetops.

---

## Compile-Time Debug Stripping (`__DEBUG__` & `#ifdef DEBUG`)

All debug tooling is isolated behind compile-time directives so production builds remain lean:
- **TypeScript / Vite (`vite.config.ts`, `src/env.d.ts`):** defines `__DEBUG__ = mode !== 'production'`. Production `npm.cmd run build` dead-code eliminates `DebugPanel`, `errorOverlay`, draw-call telemetry arrays, and GPU readback buffers.
- **WGSL Preprocessor (`src/wgslPreprocessor.ts`):** strips `#ifdef DEBUG` / `// #ifdef DEBUG` ... `#endif` blocks before `device.createShaderModule`, removing debug shader branches in production while keeping `.wgsl` files valid for IDE `naga` inspection.
