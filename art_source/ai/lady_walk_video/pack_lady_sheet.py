"""
Assemble unified 576x936 RGBA (8x13 cells of 72x72, pivot=(36, 58), footOffset=13) spritesheet
for the black-dress woman character (`lady`):
  Row 0:     idle   (down, up, left, right at x=0, 72, 144, 216)
  Rows 1-4:  walk   (down, up, left, right, 8 frames each from lady_walk_video)
  Rows 5-8:  strike (down, up, left, right, 8 frames each from lady_punch)
  Rows 9-12: dig    (down, up, left, right, 8 frames each from lady_shovel)
"""
import os
import numpy as np
from PIL import Image

OUT_DIR = r"c:\Projects\Jueguin\public\library\jueguin\characters\lady"
OUT_PNG = os.path.join(OUT_DIR, "lady.png")
os.makedirs(OUT_DIR, exist_ok=True)

CW, CH = 72, 72
COLS, ROWS = 8, 13
PIVOT_X, PIVOT_Y = 36, 58

DIRS = [
    ("down",  "south"),
    ("up",    "north"),
    ("left",  "west"),
    ("right", "east"),
]

# Known planted-foot anchors in the 64x64 shovel frames (from run_pipeline*.py logs)
SHOVEL_ANCHORS = {
    "south": (35, 50),
    "north": (32, 54),
    "west":  (45, 51),
    "east":  (19, 51),
}

sheet = Image.new("RGBA", (COLS * CW, ROWS * CH), (0, 0, 0, 0))
total_lost = 0


def paste_checked(frame_img, cell_col, cell_row, dx, dy, label):
    global total_lost
    arr = np.array(frame_img.convert("RGBA"))
    ys, xs = np.nonzero(arr[..., 3] > 0)
    if len(ys) == 0:
        return
    # Check bounds before placing; clamp if needed so nothing is ever lost
    x0, x1 = int(xs.min()) + dx, int(xs.max()) + dx
    y0, y1 = int(ys.min()) + dy, int(ys.max()) + dy
    lost = 0
    cell = np.zeros((CH, CW, 4), np.uint8)
    for y, x in zip(ys, xs):
        ty, tx = y + dy, x + dx
        if 0 <= ty < CH and 0 <= tx < CW:
            cell[ty, tx] = arr[y, x]
        else:
            lost += 1
    if lost:
        print(f"  WARNING {label}: shift=({dx},{dy}) bbox=({x0}..{x1},{y0}..{y1}) lost={lost}")
        total_lost += lost
    sheet.paste(Image.fromarray(cell), (cell_col * CW, cell_row * CH))


# Row 0: idle (48x48 -> paste at +12, +13 so feet (24, 45) land on (36, 58))
for col, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_punch\{src_dir}\sprites\char_{src_dir}.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (48, 48), f"{p}: {im.size}"
    paste_checked(im, col, 0, 12, 13, f"idle_{eng_dir}")

# Rows 1-4: walk (384x48 -> 8 x 48x48, paste at +12, +13)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_walk_video\{src_dir}\out_{src_dir}\walk_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (384, 48), f"{p}: {im.size}"
    for c in range(8):
        paste_checked(im.crop((c * 48, 0, (c + 1) * 48, 48)), c, 1 + r_off, 12, 13, f"walk_{eng_dir}_{c+1}")

# Rows 5-8: strike (Cross Punch, 384x48 -> 8 x 48x48, paste at +12, +13)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_punch\{src_dir}\out_{src_dir}\punch_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (384, 48), f"{p}: {im.size}"
    for c in range(8):
        paste_checked(im.crop((c * 48, 0, (c + 1) * 48, 48)), c, 5 + r_off, 12, 13, f"strike_{eng_dir}_{c+1}")

# Rows 9-12: dig (Shovel Dig, 512x64 -> 8 x 64x64, align planted foot anchor to (36, 58) with safe per-dir clamp)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_shovel\{src_dir}\out_{src_dir}\shovel_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (512, 64), f"{p}: {im.size}"
    ax, ay = SHOVEL_ANCHORS[src_dir]
    dx = PIVOT_X - ax
    dy = PIVOT_Y - ay
    # Measure union bbox across all 8 frames so clamping preserves uniform foot alignment across the strip!
    frames = [im.crop((c * 64, 0, (c + 1) * 64, 64)) for c in range(8)]
    min_x, max_x, min_y, max_y = 999, -999, 999, -999
    for fr in frames:
        arr = np.array(fr.convert("RGBA"))
        ys, xs = np.nonzero(arr[..., 3] > 0)
        min_x = min(min_x, int(xs.min()))
        max_x = max(max_x, int(xs.max()))
        min_y = min(min_y, int(ys.min()))
        max_y = max(max_y, int(ys.max()))
    if min_x + dx < 0:
        dx = -min_x
    if max_x + dx >= CW:
        dx = (CW - 1) - max_x
    if min_y + dy < 0:
        dy = -min_y
    if max_y + dy >= CH:
        dy = (CH - 1) - max_y
    print(f"  dig_{eng_dir}: raw_anchor=({ax},{ay}) final_shift=({dx:+d},{dy:+d}) bbox=({min_x+dx}..{max_x+dx},{min_y+dy}..{max_y+dy})")
    for c, fr in enumerate(frames):
        paste_checked(fr, c, 9 + r_off, dx, dy, f"dig_{eng_dir}_{c+1}")

sheet.save(OUT_PNG)
sz = os.path.getsize(OUT_PNG)
print(f"\nSAVED: {OUT_PNG} ({sheet.width}x{sheet.height}, {sz} bytes, total_lost={total_lost})")
assert total_lost == 0, f"Expected 0 lost pixels, got {total_lost}!"
