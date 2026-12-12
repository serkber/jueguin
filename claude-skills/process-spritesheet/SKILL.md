---
name: process-spritesheet
description: Convert a raw AI-generated spritesheet (PNG or JPG on solid #FF00FF magenta) into a clean, animation-stable atlas in public/assets/ for Jueguin, using tools/process-spritesheet.mjs.
---

# Process a raw spritesheet

`tools/process-spritesheet.mjs` chroma-keys the magenta background (including JPEG spill), finds each frame's bounds,
locks alignment to the head centre and baseline so animation doesn't jitter, scales frames uniformly, and writes
`public/assets/<name>.png` + `public/assets/<name>.json`.

## Input expectations

- Raw art goes in `art_source/` (e.g. `art_source/hero_sheet_raw.jpg`), never in `public/`.
- Solid `#FF00FF` magenta background, regular grid. Default: 4 columns × 4 rows in the order `down,left,right,up`.

## Command (Windows PowerShell 5.1 — use `npm.cmd`)

```powershell
npm.cmd run sheet -- art_source/<file>.jpg --name <name> --frame 48 --cols 4 --rows down,left,right,up --bob 1
```

| Option | Default | Meaning |
|---|---|---|
| `--name` | `hero` | Output file name in `public/assets/`. **Set it explicitly** or it overwrites `hero.png`. |
| `--frame` | `48` | Output frame size in px (the current hero uses `52`). |
| `--cols` | `4` | Frames per row. |
| `--rows` | `down,left,right,up` | Row names, top to bottom; their count sets the row count. |
| `--bob` | `1` | Downward px bob on odd walk frames (the current hero uses `0`). |

The existing hero was made with:
```powershell
npm.cmd run sheet -- art_source/hero_sheet_raw.jpg --frame 52 --bob 0
```

## Steps

1. Confirm the output name with the user if `public/assets/<name>.png` already exists.
2. Run the command and read its console output (input size, grid, frame size).
3. Tell the user the output paths and ask them to check the animation in the game or in `catalog.html`.
