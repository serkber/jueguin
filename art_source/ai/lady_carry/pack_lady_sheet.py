"""
Assemble unified 576x1584 RGBA (8x22 cells of 72x72, pivot=(36, 58), footOffset=13) spritesheet
for the black-dress woman character (`lady`):
  Row 0:      idle       (down, up, left, right at x=0, 72, 144, 216)
  Rows 1-4:   walk       (down, up, left, right, 8 frames each from lady_walk_video)
  Rows 5-8:   strike     (down, up, left, right, 8 frames each from lady_punch)
  Rows 9-12:  dig        (down, up, left, right, 8 frames each from lady_shovel)
  Row 13:     hold       (down, up, left, right at x=0, 72, 144, 216 — frame 4 of lift_throw)
  Rows 14-17: lift (x=0, 4 frames) + throw (x=288, 4 frames) (down, up, left, right from lady_carry)
  Rows 18-21: carry_walk (down, up, left, right, 8 frames each from lady_carry)
  Rows 22-25: run        (down, up, left, right, 8 frames each from lady_run)
"""
import os
import numpy as np
from PIL import Image

OUT_DIR = r"c:\Projects\Jueguin\public\library\jueguin\characters\lady"
OUT_PNG = os.path.join(OUT_DIR, "lady.png")
PREVIEW_PNG = r"c:\Projects\Jueguin\art_source\ai\lady_carry\lady_new_rows_preview.png"
RUN_PREVIEW_PNG = r"c:\Projects\Jueguin\art_source\ai\lady_run\run_packed_preview.png"
os.makedirs(OUT_DIR, exist_ok=True)

CW, CH = 72, 72
COLS, ROWS = 8, 26
PIVOT_X, PIVOT_Y = 36, 58

DIRS = [
    ("down",  "south"),
    ("up",    "north"),
    ("left",  "west"),
    ("right", "east"),
]

SHOVEL_ANCHORS = {
    "south": (35, 50),
    "north": (32, 54),
    "west":  (45, 51),
    "east":  (19, 51),
}

# Exact anchor from postprocess_carry.py (all 8 carry sheets anchored at (32, 56))
CARRY_ANCHOR = (32, 56)

sheet = Image.new("RGBA", (COLS * CW, ROWS * CH), (0, 0, 0, 0))
total_lost = 0


def paste_checked(frame_img, cell_col, cell_row, dx, dy, label):
    global total_lost
    arr = np.array(frame_img.convert("RGBA"))
    ys, xs = np.nonzero(arr[..., 3] > 0)
    if len(ys) == 0:
        return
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


def compute_safe_shift(frames, ax, ay):
    dx = PIVOT_X - ax
    dy = PIVOT_Y - ay
    min_x, max_x, min_y, max_y = 999, -999, 999, -999
    for fr in frames:
        arr = np.array(fr.convert("RGBA"))
        ys, xs = np.nonzero(arr[..., 3] > 0)
        if len(ys) == 0:
            continue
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
    return dx, dy, (min_x + dx, max_x + dx, min_y + dy, max_y + dy)


# Row 0: idle (48x48 -> paste at +12, +13 so feet (24, 45) land on (36, 58))
for col, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_punch\{src_dir}\sprites\char_{src_dir}.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (48, 48), f"{p}: {im.size}"
    paste_checked(im, col, 0, 12, 13, f"idle_{eng_dir}")

# Rows 1-4: walk
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_walk_video\{src_dir}\out_{src_dir}\walk_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (384, 48), f"{p}: {im.size}"
    for c in range(8):
        paste_checked(im.crop((c * 48, 0, (c + 1) * 48, 48)), c, 1 + r_off, 12, 13, f"walk_{eng_dir}_{c+1}")

# Rows 5-8: strike (Cross Punch)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_punch\{src_dir}\out_{src_dir}\punch_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (384, 48), f"{p}: {im.size}"
    for c in range(8):
        paste_checked(im.crop((c * 48, 0, (c + 1) * 48, 48)), c, 5 + r_off, 12, 13, f"strike_{eng_dir}_{c+1}")

# Rows 9-12: dig (Shovel Dig)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_shovel\{src_dir}\out_{src_dir}\shovel_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (512, 64), f"{p}: {im.size}"
    ax, ay = SHOVEL_ANCHORS[src_dir]
    frames = [im.crop((c * 64, 0, (c + 1) * 64, 64)) for c in range(8)]
    dx, dy, bbox = compute_safe_shift(frames, ax, ay)
    print(f"  dig_{eng_dir}: shift=({dx:+d},{dy:+d}) bbox={bbox}")
    for c, fr in enumerate(frames):
        paste_checked(fr, c, 9 + r_off, dx, dy, f"dig_{eng_dir}_{c+1}")

# Row 13: hold (frame index 3 of lift_throw) + Rows 14-17: lift (0..3) & throw (4..7)
hold_heights = []
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_carry\lift_throw\{src_dir}\out_{src_dir}\lift_throw_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (512, 64), f"{p}: {im.size}"
    frames = [im.crop((c * 64, 0, (c + 1) * 64, 64)) for c in range(8)]
    dx, dy, bbox = compute_safe_shift(frames, CARRY_ANCHOR[0], CARRY_ANCHOR[1])
    print(f"  lift_throw_{eng_dir}: shift=({dx:+d},{dy:+d}) bbox={bbox}")
    # Row 13: hold (pose 4 = index 3)
    hold_fr = frames[3]
    paste_checked(hold_fr, r_off, 13, dx, dy, f"hold_{eng_dir}")
    h_arr = np.array(hold_fr.convert("RGBA"))
    hys, _ = np.nonzero(h_arr[..., 3] > 0)
    top_y = int(hys.min()) + dy
    palm_h = PIVOT_Y - top_y
    hold_heights.append((eng_dir, top_y, palm_h))
    # Rows 14-17: lift (cols 0..3) + throw (cols 4..7)
    for c, fr in enumerate(frames):
        paste_checked(fr, c, 14 + r_off, dx, dy, f"lift_throw_{eng_dir}_{c+1}")

# Rows 18-21: carry_walk
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_carry\carry_walk\{src_dir}\out_{src_dir}\carry_walk_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (512, 64), f"{p}: {im.size}"
    frames = [im.crop((c * 64, 0, (c + 1) * 64, 64)) for c in range(8)]
    dx, dy, bbox = compute_safe_shift(frames, CARRY_ANCHOR[0], CARRY_ANCHOR[1])
    print(f"  carry_walk_{eng_dir}: shift=({dx:+d},{dy:+d}) bbox={bbox}")
    for c, fr in enumerate(frames):
        paste_checked(fr, c, 18 + r_off, dx, dy, f"carry_walk_{eng_dir}_{c+1}")

# Rows 22-25: run (cleaned 512x64 sheets, uniform median foot baseline per direction -> preserves vertical flight bounce)
for r_off, (eng_dir, src_dir) in enumerate(DIRS):
    p = rf"c:\Projects\Jueguin\art_source\ai\lady_run\clean\run_{src_dir}_sheet.png"
    im = Image.open(p).convert("RGBA")
    assert im.size == (512, 64), f"{p}: {im.size}"
    frames = [im.crop((c * 64, 0, (c + 1) * 64, 64)) for c in range(8)]
    ymaxs, cxs = [], []
    for fr in frames:
        arr = np.array(fr.convert("RGBA"))
        ys, xs = np.nonzero(arr[..., 3] > 0)
        ymaxs.append(int(ys.max()))
        cxs.append(float((xs.min() + xs.max()) * 0.5))
    ax = int(round(np.median(cxs)))
    ay = int(round(np.median(ymaxs)))
    dx, dy, bbox = compute_safe_shift(frames, ax, ay)
    print(f"  run_{eng_dir}: med_anchor=({ax},{ay}) shift=({dx:+d},{dy:+d}) bbox={bbox}")
    for c, fr in enumerate(frames):
        paste_checked(fr, c, 22 + r_off, dx, dy, f"run_{eng_dir}_{c+1}")

sheet.save(OUT_PNG)
sz = os.path.getsize(OUT_PNG)
print("\nHold palm heights above pivot_y=58:")
for eng_dir, top_y, palm_h in hold_heights:
    print(f"  hold_{eng_dir}: top_y={top_y} -> height_above_feet={palm_h} px")
avg_h = round(sum(x[2] for x in hold_heights) / len(hold_heights))
print(f"  avg carryHeight suggestion = {avg_h} px")

# Save visual preview of rows 13..21 on neutral gray background
crop_new = sheet.crop((0, 13 * CH, COLS * CW, 22 * CH))
bg = Image.new("RGBA", crop_new.size, (195, 195, 202, 255))
bg.alpha_composite(crop_new)
bg.convert("RGB").save(PREVIEW_PNG)

# Save visual preview of rows 22..25 (run) scaled 3x with idle reference column
run_prev = Image.new("RGBA", ((COLS + 1) * CW, 4 * CH), (195, 195, 202, 255))
for r_off, (eng_dir, _) in enumerate(DIRS):
    run_prev.alpha_composite(sheet.crop((r_off * CW, 0, (r_off + 1) * CW, CH)), (0, r_off * CH))
run_prev.alpha_composite(sheet.crop((0, 22 * CH, COLS * CW, 26 * CH)), (CW, 0))
os.makedirs(os.path.dirname(RUN_PREVIEW_PNG), exist_ok=True)
run_prev.convert("RGB").resize((run_prev.width * 3, run_prev.height * 3), Image.NEAREST).save(RUN_PREVIEW_PNG)
print(f"SAVED RUN PREVIEW: {RUN_PREVIEW_PNG}")

print(f"\nSAVED: {OUT_PNG} ({sheet.width}x{sheet.height}, {sz} bytes, total_lost={total_lost})")
assert total_lost == 0, f"Expected 0 lost pixels, got {total_lost}!"
