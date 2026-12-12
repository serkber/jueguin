---
name: wgsl-shader-change
description: Checklist for editing or adding WGSL shaders and render pipelines in Jueguin (batch.wgsl, shadow_cast.wgsl, shadow_blur.wgsl, fx_glow.wgsl, debug_rect.wgsl, spriteBatcher.ts). Use before and after any shader or pipeline change.
---

# Changing WGSL shaders or pipelines

Read `docs/04-architecture-handoff.md` first: it has the 3-pass pipeline, bind group layout and exact struct layouts.

## Pipeline map

| Pass | Shader | Target | Notes |
|---|---|---|---|
| 1 | `src/shadow_cast.wgsl` | `shadowMaskAtlas` (`rgba8unorm`, MAX blend) | 2.5D ray-slab casters, contact AO on light 0. |
| 2 | `src/shadow_blur.wgsl` | `shadowBlurredAtlas` | Vogel blur, strictly tile-clamped. |
| 3 | `src/batch.wgsl`, `src/fx_glow.wgsl`, `src/debug_rect.wgsl` | swapchain + `depth24plus` | Main scene, additive VFX, debug overlay. |

## Rules (solved gotchas — do not re-introduce)

1. **Uniformity:** never call `textureSample()` after a non-uniform branch (`discard`, early `return`). Use
   `textureSampleLevel(tex, samp, uv, 0.0)` — pixel art has no mipmaps.
2. **`discard;` doesn't end control flow:** if it's at the end of a fragment function, follow it with
   `return vec4f(0.0);`.
3. **Texture usage hazard:** never bind `shadowBlurredTex` as `TEXTURE_BINDING` in a pass that renders into it.
   Pass 1/2 use `pass12Group0BindGroup` (1×1 dummy); Pass 3 uses `pass3Group0BindGroup`.
4. **Pass 3 depth match:** every pipeline drawn in Pass 3 (debug ones included) must declare
   `depthStencil: { format: 'depth24plus', ... }`. `sprite-alpha` = read-write, `fx-additive` = `read-only`,
   debug = `always`.
5. **Struct layouts** must stay byte-identical in every shader. If you change one, follow the
   `gpu-struct-layout-change` skill.
6. **Debug code** goes inside `// #ifdef DEBUG` ... `// #endif` (comment form, so `naga` still validates the file).
   `#ifndef` and `#else` are supported by `src/wgslPreprocessor.ts`. TS-side debug code goes behind `__DEBUG__`.
7. **Normals** are OpenGL convention (`+Y` up); `renderFlags` bit3 flips Y for DirectX maps.
8. **Lighting stays 3-channel decoupled:** ambient (× ground AO) everywhere, per-light direct only on lit areas,
   per-light shadow colour only on shadowed/back-facing areas. Characters don't receive Sprite Ground AO.
9. Keep all code and comments in English.

## After the change

Run the `verify-build` skill (type-check **and** `vite build`, since shaders are involved), then ask the user to check
the running game, because WGSL validation only happens in the browser. The in-game `Live WGSL` editor (`F1`) can be
used to iterate without reloading.
