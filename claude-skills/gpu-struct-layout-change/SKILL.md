---
name: gpu-struct-layout-change
description: Safely add, remove or repurpose fields in the GPU structs Globals (96 B), SpriteInstance (80 B) or LightData (64 B) shared between TypeScript and every WGSL shader in Jueguin.
---

# Changing a shared GPU struct

`Globals`, `SpriteInstance` and `LightData` are written from TypeScript as flat `Float32Array`s and read by **every**
shader. A mismatch silently corrupts rendering.

## Current layouts (see `docs/04-architecture-handoff.md` §2 for field-by-field detail)

| Struct | Size | Binding |
|---|---|---|
| `Globals` | 24 floats = 96 B | `@group(0) @binding(0)` uniform |
| `SpriteInstance` | 20 floats = 80 B | `@group(0) @binding(1)` storage array |
| `LightData` | 16 floats = 64 B | `@group(0) @binding(4)` storage array (`MAX_LIGHTS = 64`) |

## Steps

1. Prefer reusing a padding slot (`_pad0`, `_pad1`, `_pad2`) before growing a struct.
2. If it must grow, keep the size a multiple of 16 bytes and respect WGSL alignment (`vec4f` and `vec3f` align to 16,
   `vec2f` to 8).
3. Update the struct definition in **all** of: `src/batch.wgsl`, `src/shadow_cast.wgsl`, `src/shadow_blur.wgsl`,
   `src/fx_glow.wgsl`, `src/debug_rect.wgsl`. Search for the struct name to be sure no file is missed.
4. Update the TypeScript side in `src/spriteBatcher.ts`: float-count constants, buffer sizes and the write offsets
   (`submit()` / globals / light packing).
5. Update the layout tables in `docs/04-architecture-handoff.md` and the sizes in `AGENTS.md` §4.6.
6. Run the `verify-build` skill and ask the user to check the game in the browser.
