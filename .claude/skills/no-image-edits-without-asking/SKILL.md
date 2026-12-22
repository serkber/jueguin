---
name: no-image-edits-without-asking
description: Never modify image files yourself (pixelate, downscale, palette-reduce, crop, trim, recolor, remove backgrounds, mirror, paste parts, upscale) unless the user said yes for that image in this conversation. Use whenever AI art comes out of ComfyUI, PixelLab or any generator, or before running tools/ai-art.mjs --process-only, tools/ai-refine.mjs, or any script that rewrites pixels.
---

# Ask before changing any image's pixels

The user's rule: **Claude never edits images pixel by pixel by default.** Generated art is handed over
**raw**, exactly as the generator saved it. Any processing needs the user's explicit OK first.

## Don't, unless the user said yes for this image in this conversation

- Pixelate, downscale or snap to a pixel grid (`npm.cmd run art -- --process-only`, `--pixel`, k-centroid, nearest).
- Reduce the palette (`--colors`), dither, recolor, change contrast or saturation.
- Remove or flood-fill the background, trim, crop, pad or resize the canvas.
- Mirror, rotate, cut frames out of a sheet, paste parts of one image into another (`tools/ai-refine.mjs compose`, `--use`, `--whole`).
- Upscale a reference before giving it to a model, or "clean up" a model's output with your own script.
- Overwrite the original file in any way.

Drawing a brand-new image (a pose skeleton, a mask, a test pattern) is fine; say that you made it.
The model's own pipeline (ComfyUI nodes resizing inputs inside a workflow) is not your edit.

## Do

- Hand over the raw output: give its path, and send it with `SendUserFile` when the user asked to see it.
- If you think processing would help, **ask first** and name what you would do: "¿Lo pixelo a 64×96 con
  16 colores (`--process-only --pixel 8 --colors 16`)?". Do it only after a clear yes, and for that image only;
  a yes doesn't carry over to later images.
- When you do process something with permission, write to a new file and keep the raw one untouched.
