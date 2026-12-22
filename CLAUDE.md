# CLAUDE.md

This file gives Claude Code the context for **Jueguin**. The full project guide (originally written for other AI agents)
lives in `AGENTS.md` and is imported below, so both stay in sync. Do not duplicate its content here; update `AGENTS.md`
when project-wide facts change, and use this file only for Claude-specific notes.

@AGENTS.md

---

## Claude-specific notes

- **Language:** talk to the user (Andrés) in **Spanish**. Write **all** code, comments, docs, UI labels, logs and error
  messages in **English** (see AGENTS.md §2.1).
- **Shell:** the user's machine is Windows with **PowerShell 5.1**. Use `npm.cmd` / `npx.cmd` (never `npm` / `npx`),
  never chain with `&&` / `||` (use `;` and check `$LASTEXITCODE`).
- **Git:** commit and push directly to `main`, never create branches or pull requests (see the `git-commit-push`
  skill).
- **Verify before reporting done:** run `npx.cmd tsc --noEmit` after any TypeScript change and `npx.cmd vite build`
  after anything touching `__DEBUG__` code or `.wgsl` files (see the `verify-build` skill).
- **No visual checks:** the user checks how changes look themselves. Don't start a dev server, open the browser or
  take screenshots to look at a change; verify the build and tell them what to look at (see the `visual-check-handoff`
  skill).
- **Deep reference docs** (read on demand, not every session):
  - `docs/04-architecture-handoff.md` — current render pipeline, bind groups, exact struct layouts, lighting math,
    collision grid. **Read this before touching rendering, shaders or collisions.**
  - `docs/01-sprites.md`, `docs/02-batching-and-inspector.md`, `docs/03-projected-shadows.md` — earlier lesson
    write-ups. Parts are historical (e.g. `shadow_composite.wgsl`, 32-byte `Globals`, 64-byte `SpriteInstance`);
    when they disagree with `docs/04` or `AGENTS.md`, the latter win.
- **Backups:** `backups/`, `docs/backups/`, `tools/backups/` and `art_source/backups/` hold old copies made by previous
  agents. Ignore them when searching code, and never edit them.
- **Legacy files** listed in AGENTS.md §3 (`src/sprite.wgsl`, `src/spriteRenderer.ts`, `src/shadow_composite.wgsl`)
  are unused; don't extend them.
- **Don't touch without asking:** the `Default` preset values in `src/lightingPresets.ts`, `public/data/entities.json`
  (edited through the Scene Inspector's base entity view), and the downloaded CC0 library in `public/library/`.

## Project skills (`.claude/skills/`)

| Skill | Use when |
|---|---|
| `verify-build` | After any code change, to type-check and build-check the project. |
| `wgsl-shader-change` | Editing or adding any `.wgsl` shader or a pipeline in `spriteBatcher.ts`. |
| `gpu-struct-layout-change` | Adding/changing fields in `Globals`, `SpriteInstance` or `LightData`. |
| `no-image-edits-without-asking` | Any generated or existing image: hand it over raw; **never pixelate, crop, recolor or otherwise edit images without asking first.** |
| `process-spritesheet` | Turning a raw AI-generated spritesheet (magenta background) into an engine atlas. |
| `editor-dock-layout` | Creating a new in-browser editor/tool page or refactoring an existing tool UI (reuses Scene/Text floating docks). |
| `visual-check-handoff` | After any change that affects what's drawn. **Don't check visually; tell the user what to look at.** |
| `add-behaviour` | Adding or changing an entity behaviour (combat, AI, pickups, triggers, doors). |
| `add-sequence-node` | Adding a node type to the sequence graph (editor + in-game player). |
| `scene-authoring` | Creating scenes as data or with a script, interiors, scene exits / spawn points, game flow. |
| `sprite-animation-from-video` | New animation frames (walk, tool swing...) for an existing pixel sprite in 4 directions: Blender mannequin poses + layout template → Scenario Nano Banana 3 at 1K + local clean-up. |
| `paid-generation-confirm` | **Before any paid AI job (Scenario, PixelLab...): say model, runs and cost, and wait for the user's yes.** |
| `git-commit-push` | Any commit / push. **Always commit and push straight to `main`; never create branches or PRs.** |
