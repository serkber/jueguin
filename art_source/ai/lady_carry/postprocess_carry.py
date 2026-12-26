"""Post-process Scenario 1K RGBA Lift_Throw and Carry_Walk sheets for all 4 asymmetric views.
Pitch-locked 6.0 px sampling onto 64x64 frames, shared 48-color median-cut palette, 0 lost pixels.
Usage: python postprocess_carry.py [lift_throw|carry_walk ...]
"""
import os
import shutil
import sys
import numpy as np
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
SPRITE_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_punch"
ACTIONS = sys.argv[1:] if len(sys.argv) > 1 else ["lift_throw", "carry_walk"]
VIEWS = ["south", "west", "east", "north"]
FW, FH = 64, 64
TARGET_PITCH = 6.0

DURATIONS = {
    "lift_throw": [90, 80, 80, 140, 120, 110, 100, 120],
    "carry_walk": [115] * 8,
}


def edges(a, axis):
    return np.nonzero(np.abs(np.diff(a, axis=axis)).sum(axis=2) > 60)[axis] + 1.0


def fit_phase(e, p):
    if len(e) == 0:
        return 0.0
    z = np.exp(2j * np.pi * e / p).mean()
    return float((np.angle(z) / (2 * np.pi) * p) % p)


def find_foot_anchor(cell):
    m = cell[..., 3] > 0
    ys, xs = np.nonzero(m)
    if len(ys) == 0:
        return cell.shape[1] // 2, cell.shape[0] - 1
    foot_y = int(ys.max())
    # Bottom band for foot horizontal center
    b_ys, b_xs = np.nonzero(m[max(0, foot_y - 3):foot_y + 1, :])
    foot_x = int(round(np.mean(b_xs))) if len(b_xs) else int(round(np.mean(xs)))
    return foot_x, foot_y


def process_one(action, view):
    d = os.path.join(BASE, action, view)
    raw_path = os.path.join(d, f"sheet_raw_{view}_1k.png")
    orig_path = os.path.join(SPRITE_ROOT, view, "sprites", f"char_{view}.png")
    out_dir = os.path.join(d, f"out_{view}")
    rgba = np.array(Image.open(raw_path).convert("RGBA"))
    H, W = rgba.shape[:2]
    A = rgba.astype(int)

    cells = []
    foot_raw = []
    for r in range(2):
        for c in range(4):
            y0, y1 = r * H // 2, (r + 1) * H // 2
            x0, x1 = c * W // 4, (c + 1) * W // 4
            sub = A[y0:y1, x0:x1]
            # Auto-scale pitch if Scenario returns a slightly different image size than 1344x756
            p = TARGET_PITCH * (W / 1344.0)
            px = fit_phase(edges(sub, 1), p)
            py = fit_phase(edges(sub, 0), p)
            xs = np.arange(px + p / 2, sub.shape[1], p)
            ys = np.arange(py + p / 2, sub.shape[0], p)
            small = np.zeros((len(ys), len(xs), 4), np.uint8)
            for j, y in enumerate(ys):
                for i, x in enumerate(xs):
                    yy, xx = int(round(y)), int(round(x))
                    blk = sub[max(0, yy - 1):yy + 2, max(0, xx - 1):xx + 2].reshape(-1, 4)
                    small[j, i] = np.median(blk, axis=0)
            small[..., 3] = np.where(small[..., 3] > 128, 255, 0)
            small[small[..., 3] == 0] = 0
            fx_c, fy_c = find_foot_anchor(small)
            foot_raw.append((fx_c, fy_c))
            cells.append(small)

    # Stabilize foot anchors
    fxs = [f[0] for f in foot_raw]
    fys = [f[1] for f in foot_raw]
    med_fx, med_fy = int(round(np.median(fxs))), int(round(np.median(fys)))
    if action == "lift_throw":
        # Feet planted in place across all 8 poses (clamp to median +- 1)
        anchors = [
            (max(med_fx - 1, min(med_fx + 1, fx_c)), max(med_fy - 1, min(med_fy + 1, fy_c)))
            for fx_c, fy_c in foot_raw
        ]
    else:
        # Carry walk: keep subtle stride vertical bounce (clamp +-2) and center horizontally by torso bbox
        anchors = []
        for cell, (fx_c, fy_c) in zip(cells, foot_raw):
            m = cell[..., 3] > 0
            ys_m, xs_m = np.nonzero(m)
            cx = int(round((xs_m.min() + xs_m.max()) * 0.5)) if len(xs_m) else med_fx
            anchors.append((cx, max(med_fy - 2, min(med_fy + 1, fy_c))))

    max_above = max(ay - int(np.nonzero(cell[..., 3] > 0)[0].min()) for cell, (_, ay) in zip(cells, anchors))
    max_below = max(int(np.nonzero(cell[..., 3] > 0)[0].max()) - ay for cell, (_, ay) in zip(cells, anchors))
    max_left  = max(ax - int(np.nonzero(cell[..., 3] > 0)[1].min()) for cell, (ax, _) in zip(cells, anchors))
    max_right = max(int(np.nonzero(cell[..., 3] > 0)[1].max()) - ax for cell, (ax, _) in zip(cells, anchors))

    pref_x = FW // 2
    pref_y = min(FH - 1 - max_below, max(max_above, 56))
    foot_x = min(FW - 1 - max_right, max(max_left, pref_x))
    foot_y = pref_y

    frames = []
    total_lost = 0
    for i, (cell, (ax, ay)) in enumerate(zip(cells, anchors)):
        dx = foot_x - ax
        dy = foot_y - ay
        ys, xs = np.nonzero(cell[..., 3] > 0)
        canvas = np.zeros((FH, FW, 4), np.uint8)
        lost = 0
        for y, x in zip(ys, xs):
            ty, tx = y + dy, x + dx
            if 0 <= ty < FH and 0 <= tx < FW:
                canvas[ty, tx] = cell[y, x]
            else:
                lost += 1
        total_lost += lost
        frames.append(canvas)

    # Shared 48-color median-cut palette (no dithering)
    strip = np.concatenate(frames, axis=1)
    alpha = strip[..., 3]
    op = strip[alpha > 0][:, :3]
    pal = Image.fromarray(op.reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
    q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert("RGB")
    Q = np.dstack([np.array(q), alpha])
    Q[alpha == 0] = 0

    shutil.rmtree(out_dir, ignore_errors=True)
    os.makedirs(out_dir, exist_ok=True)
    for i in range(8):
        f = Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW]))
        f.save(os.path.join(out_dir, f"{action}_{view}_{i+1:02d}.png"))

    sheet_path = os.path.join(out_dir, f"{action}_{view}_sheet.png")
    Image.fromarray(Q).save(sheet_path)

    # GIF preview
    gf = []
    for i in range(8):
        bg = Image.new("RGBA", (FW, FH), (210, 210, 210, 255))
        bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])))
        gf.append(bg.convert("RGB").resize((FW * 4, FH * 4), Image.NEAREST))
    gf[0].save(
        os.path.join(out_dir, f"{action}_{view}_preview.gif"),
        save_all=True, append_images=gf[1:], duration=DURATIONS[action], loop=0,
    )

    # Compare strip: original idle + 8 frames @ 3x
    orig = Image.open(orig_path).convert("RGBA")
    cmp_img = Image.new("RGBA", (FW * 9, FH), (210, 210, 210, 255))
    oy = max(0, min(FH - orig.height, foot_y - 45))
    ox = (FW - orig.width) // 2
    cmp_img.alpha_composite(orig, (ox, oy))
    for i in range(8):
        cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])), ((i + 1) * FW, 0))
    cmp_path = os.path.join(d, "compare_x3.png")
    cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(cmp_path)

    print(
        f"[{action}/{view}] raw={W}x{H} needed={max_left+max_right+1}x{max_above+max_below+1} "
        f"anchor=({foot_x},{foot_y}) lost={total_lost} -> {cmp_path}"
    )


def main():
    for action in ACTIONS:
        for view in VIEWS:
            raw_path = os.path.join(BASE, action, view, f"sheet_raw_{view}_1k.png")
            if os.path.exists(raw_path):
                process_one(action, view)
            else:
                print(f"[{action}/{view}] SKIP (missing {raw_path})")


if __name__ == "__main__":
    main()
