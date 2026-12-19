---
name: sprite-animation-from-video
description: Make N animation frames of an existing pixel-art character (walk cycle, pickaxe swing, any action, in the 4 directions) with Scenario's Nano Banana 3 plus local pixel clean-up, using key poses rendered from a Blender mannequin (or video frames) as the motion reference. Use when the user wants a new animation for a sprite they already have.
---

# Sprite animation from motion references

Method that works for the yellow-jacket hero (`art_source/ai/walk/v2/`, 2026-12-19: walk cycle in 4 directions, 9 CU
each, clean 7 px grid and the sprite's exact size on the first try per view). Earlier versions: `pickaxe/v2` (one
side view, video frames), `pickaxe/v3` (4 views from the Blender mannequin, old glasses character).
Before any paid call, follow `paid-generation-confirm` (model, runs, cost, wait for a yes). Check the price for free
with `node generate.mjs <view> --dry` (Scenario `?dryRun=true`).

Reference implementation, all in `art_source/ai/walk/v2/`:

| File | Step |
|---|---|
| `sprites/char_<view>.png`, `char_<view>_7x.png` | 1: native sprite per view, ×7 copy |
| `../blender/walk_lib.py` + `walk_mannequin.blend` | 2: the motion on the mannequin, rendered per view |
| `make_pose_sheets.py` | 2: `pose_ref_<view>_1344.png` (and `_1536` for 2K) |
| `template_<view>_1344.png` | 3: layout template (sprite standing in every cell) |
| `generate.mjs` (`--template`, `--dry`, `--out`) | 4: one paid generation per view |
| `fetch_job.mjs <out>` | 4: download a job already started (free; e.g. after an interrupted run) |
| `regrid.py` | 5: fractional pitch → exact ×8 sheet |
| `process.py` | 6-7: frames, alignment, palette, exports |
| `viewer/*.html` | 8: self-contained viewer (base64 images) |

## Steps

1. **Native sprite per view.** Reduce the user's sprite to its real pixel grid (1 px = 1 sprite pixel, alpha
   background), one PNG per view (`south` = front, `north` = back, `east`, `west`). Note its height in rows (the hero:
   37-39) and its frame size (48×48).
2. **Pick the grid.** Scenario's 1K tier with `aspectRatio: '16:9'` returns 1344×756 (9 CU); an explicit
   `width/height` is billed as 2K (13 CU). Choose the scale S (real px per sprite pixel) so that 1344/S and 756/S are
   whole and the 4×2 cells fit the animation's largest pose: S = 7 gives 192×108 sprite px, cells of 48×54 (a walk).
   **At 1K the model's own pixel is 5.25 px** (a 256×144 canvas, cells of 64×72): with the template it kept S = 7,
   but asked for S = 6 (pickaxe, `pickaxe/v4`) it still drew 5.25 px pixels at the template's real size, so the
   character came out 43 rows instead of 37. `regrid.py --pitch 6` brings it back to the sprite's size (one sprite
   pixel in ~8 dropped). Prefer S = 7, or plan for 5.25 (template made at 5.25 by nearest resampling) for big poses. **1K looked cleaner than 2K** to the user for this
   character (2K drew 6 px blocks instead of the 8 asked, and more shimmer).
3. **Motion reference from Blender.** Pose the chibi Rigify mannequin through the Blender MCP (see the
   `blender-mcp-setup` memory; `walk_lib.py` is the walk generator, `pickaxe/blender/pose_lib.py` the pickaxe one),
   render 8 key poses per view with the `<Anim>Cam_<view>` cameras (512 px, Workbench), and tile them 4×2 into a
   1344×756 sheet: the same cell layout and the same scale as the output (mannequin standing height = sprite height
   × S), feet on the same row as the template, camera x kept so bob and sway stay visible. White background.
   Exaggerate what the model must see: arm swing with bent elbows, forearms (not upper arms) crossing the torso in
   front / back views, a clear body bob. Video frames (ffmpeg, `InvariantCulture` decimals in PowerShell) work too for
   a single side view.
4. **Layout template (the key to a clean grid).** `template_<view>_1344.png`: the ×S sprite standing in all 8 cells,
   snapped to the S px grid, feet on the output's feet row. Send it as image 1 instead of the lone sprite. Without it
   the model picks its own pixel size (5.25 px at 1K: a 1.45× bigger character, fractional blocks that flicker
   between frames); with it, the pitch came out exactly 7.0 with grid strength 0.83-0.91 in every view.
5. **One generation per view.** `model_google-gemini-nano-banana-3`, `referenceImages: [template, pose_ref]`,
   `resolution: '1K', aspectRatio: '16:9'`, `background: 'transparent'`, `numOutputs: 1`. The prompt says:
   - image 1 is the layout: the character at its final size and pixel size (S×S blocks) in every cell; keep that
     grid, that size and that feet position; only the pose changes;
   - image 2 shows the MOTION only (not the style or the mannequin's proportions), same view as image 1;
   - the canvas in sprite pixels and the cell grid (4 columns × 2 rows), the poses in cell order;
   - same character: palette, hair and its volume, face, every piece of clothing, shoes;
   - the exact view (strict front / back / side facing east or west, never 3/4), with what the view shows;
   - compact RPG proportions and the sprite's height in sprite pixels;
   - what stays still (feet planted for a tool swing; the body in place for a walk) and what moves;
   - crisp pixel art, no anti-aliasing / gradients / blur, the same 1 px outline; transparent background, no
     ground, shadow, text, numbers or grid lines; everything fits inside its cell.
   Generate the 4 views separately (west too: a mirrored east is a fallback, `mirror_view.py`). Several views can run
   in parallel. If a run is interrupted it is still billed: get it with `fetch_job.mjs`.
6. **Back to 1 px.** `regrid.py <raw> <out_8x>` fits the pitch and phase per cell from the colour edges and samples
   each block's 3×3 centre median into an exact ×8 sheet; it prints pitch and strength per cell (strength < 0.6 =
   the model ignored the grid, expect shimmer). `process.py <8x sheet> <outDir> <view>` takes 8×8 blocks → 1 px
   (median of the 4×4 centre, alpha > 128).
7. **Align and share a palette** (`process.py`). Put each cell in a fixed frame (the sprite's own frame size when it
   fits, larger for a tool) with the lowest row on the feet row.
   - Planted feet (tool swing): anchor x on the shoes (blobs in the bottom 6 rows, away from the tool's side).
   - Walk: anchor x on the torso rows, then shift each frame ±3 px so its head (top 14 rows) matches frame 1's head
     pixel by pixel: no side-to-side jitter.
   One 48-colour median-cut palette for all frames together, no dither, so colours don't flicker.
8. **Export and show.** PNG per frame, ×8 copies, sheet, preview GIF, zip, `compare_x3.png` (original sprite + 8
   frames). Build a viewer page (4 directions, play, fps, ×N zoom, idle sprite next to it) and send it with the
   ×3 comparison; don't judge the result yourself. Report per view: pitch, strength, height in rows vs the sprite,
   and frame-to-frame pixel differences (a near-constant bbox or tiny differences = little motion; one spike = a
   possible glitch frame).

## Tool actions: animate bare hands first

For a tool swing, render the mannequin's poses with the tool hidden (`hide_render`, same frames) and write a prompt
that describes the motion with empty joined fists and never names a tool (`pickaxe/v4`: `make_sheets.py --notool`,
`generate.mjs --notool`, files `strike_<view>_*`). The user preferred it: no tool glitches (the pickaxe's north view
came out badly), and one animation can carry different tools drawn on top later. Side views: generate east, mirror
it to west (`mirror_view.py`).

## The user's own video as the motion reference

When the mannequin can't show a motion well (the chibi's short arms can't hold a shovel naturally: `shovel/v1`), the
user records it: one video per view (front, back, side), static camera, the action done 3 times. ffmpeg comes with
`imageio-ffmpeg` in the art venv (`python -c "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())"`). Extract at
10 fps for a contact sheet, pick ONE clean repetition (never mix poses of different repetitions), extract that window
at the full frame rate (`-fps_mode passthrough`) and pick 8 sharp key frames. `make_video_sheet.py` scales the frames
once per view (head top to the lowest sole = the sprite's height), puts the sole on the template's feet row and the
body's centre on its feet x; the room stays in the frame. Prompt (`generate.mjs --video`): image 2 is a real person,
it shows the motion only, not their look, proportions or the room. `process.py` then matches each frame's bottom 8
rows to frame 1 (feet planted) to remove 1-2 px of side jitter.

## Mannequin animation notes (walk)

Learned from the user's corrections on `walk_lib.py`:
- Legs nearly straight (humans walk with stretched legs): the hip height comes from the feet's reach, both legs
  included, smoothed (cyclic min filter then mean); the knee bends ~5-35° on the support leg. A 1.5 % shorter reach
  already means ~20° of knee bend.
- Small vertical bob of the hips (about 2.5 cm on a 1.3 m chibi), no sudden drops between frames.
- Feet: toe up when the foot is highest in front (heel strike), toe down when it leaves the ground behind.
- Arms with bent elbows, never sticks; in front / back views only the forearm crosses the torso (upper arm rotated
  on its own axis, `rotation_mode = 'YXZ'`), the upper arm never goes inside the torso.
- Shoulders twist a little; the head counter-rotates to stay facing front and level, and bobs up / down only.

## Why this works (and what failed)

- **Show the motion, don't describe it.** Poses in the same 4×2 layout as the output map pose to cell; text-only
  motion descriptions gave generic or wrong poses.
- **Show the grid, don't describe it.** The layout template fixes pixel size, character size and feet row at once;
  a lone ×8 sprite with an aspect-ratio output let the model choose fractional pixels and a bigger character.
- **Fewer things to invent.** Fixing the view, the proportions and what stays still keeps the identity.
- **Image models, not video models.** Video motion transfer (Wan 2.2 Animate) smooths pixel sprites and drifts. One
  image with every frame keeps the frames consistent.
- **Transparent background from the model**: no keying, no grid lines.
- **Deterministic local clean-up** (regrid, block medians, anchoring, shared palette) is free and exact; paid
  pixelation services were lossy and cost extra.

## Known issues

- Side views can come out with a short stride (near-constant bbox width) and front / back views with little bob:
  exaggerate those in the mannequin before regenerating.
- Wide poses (a raised tool) can touch the cell edge and get clipped: size the cells for the largest pose.
- Hair volume and feet spacing can drift in a few frames: fix by hand, or regenerate (with the user's yes).
