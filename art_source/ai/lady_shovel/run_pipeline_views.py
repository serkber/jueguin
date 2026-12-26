"""
Post-process Scenario 1K RGBA Shovel Dig sheets for west, east, north:
- Native RGBA transparency (no flood fill).
- Excludes cool grey steel blade (+1 px dilation) when locating planted feet; clamps outliers to median +- 1 px.
- Exports BOTH:
  1) out_<view>/ (64x64 @ 6.0 px template pitch — matches south 64x64!)
  2) out_<view>_native/ (72x72 @ native ~5.25 px pitch — matches south 72x72!)
- Shared 48-color median-cut palette (no dithering), PNGs, x8/x6, sheet, GIF, compare_x3, zip.
Usage: python run_pipeline_views.py west east north
"""
import os
import shutil
import sys
import zipfile
import numpy as np
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
VIEWS = sys.argv[1:] if len(sys.argv) > 1 else ['west', 'east', 'north']
DURATIONS = [140, 100, 80, 180, 140, 160, 110, 120]


def edges(a, axis):
    return np.nonzero(np.abs(np.diff(a, axis=axis)).sum(axis=2) > 60)[axis] + 1.0


def fit(e, lo, hi, step=0.005):
    best = (0.0, lo, 0.0)
    if len(e) == 0:
        return best
    for p in np.arange(lo, hi, step):
        z = np.exp(2j * np.pi * e / p).mean()
        if abs(z) > best[0]:
            best = (abs(z), p, (np.angle(z) / (2 * np.pi) * p) % p)
    return best


def find_planted_foot(cell, view):
    m = cell[..., 3] > 0
    rgb = cell[..., :3].astype(int)
    lum = rgb.mean(axis=2)
    steel_core = m & (lum > 90) & (np.abs(rgb[..., 0] - rgb[..., 2]) < 30) & (rgb[..., 2] >= rgb[..., 0] - 8)
    is_steel = np.zeros_like(steel_core)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            is_steel |= np.roll(np.roll(steel_core, dy, axis=0), dx, axis=1)
    char_m = m & (~is_steel)

    h, w = m.shape
    if view == 'east':
        x_lo, x_hi = 0, int(round(w * 0.52))
    elif view == 'west':
        x_lo, x_hi = int(round(w * 0.48)), w
    else:
        x_lo, x_hi = int(round(w * 0.28)), int(round(w * 0.72))

    y_lo = int(round(h * 0.55))
    y_hi = int(round(h * 0.94))
    sub = char_m[y_lo:y_hi, x_lo:x_hi]
    ys_s, xs_s = np.nonzero(sub)
    if len(ys_s) == 0:
        ys, xs = np.nonzero(char_m)
        return int(round(np.mean(xs))), int(ys.max())
    foot_y = y_lo + int(ys_s.max())
    b_ys, b_xs = np.nonzero(char_m[max(y_lo, foot_y - 2):foot_y + 1, x_lo:x_hi])
    foot_x = x_lo + int(round(np.mean(b_xs))) if len(b_xs) else x_lo + int(round(np.mean(xs_s)))
    return foot_x, foot_y


def process_view_res(view, target_pitch, fw, fh, out_sub, zip_name, cmp_name):
    d = os.path.join(BASE, view)
    raw_path = os.path.join(d, f'sheet_raw_{view}_1k.png')
    orig_path = os.path.join(d, 'sprites', f'char_{view}.png')
    out_dir = os.path.join(d, out_sub)
    rgba = np.array(Image.open(raw_path).convert('RGBA'))
    H, W = rgba.shape[:2]
    A = rgba.astype(int)

    cells = []
    foot_raw = []
    for r in range(2):
        for c in range(4):
            y0, y1 = r * H // 2, (r + 1) * H // 2
            x0, x1 = c * W // 4, (c + 1) * W // 4
            sub = A[y0:y1, x0:x1]
            if target_pitch is None:
                fx = fit(edges(sub, 1), 5.0, 6.2, 0.005)
                fy = fit(edges(sub, 0), 5.0, 6.2, 0.005)
            else:
                fx = (0.0, target_pitch, fit(edges(sub, 1), target_pitch, target_pitch + 0.001)[2])
                fy = (0.0, target_pitch, fit(edges(sub, 0), target_pitch, target_pitch + 0.001)[2])
            xs = np.arange(fx[2] + fx[1] / 2, sub.shape[1], fx[1])
            ys = np.arange(fy[2] + fy[1] / 2, sub.shape[0], fy[1])
            small = np.zeros((len(ys), len(xs), 4), np.uint8)
            for j, y in enumerate(ys):
                for i, x in enumerate(xs):
                    yy, xx = int(round(y)), int(round(x))
                    blk = sub[max(0, yy - 1):yy + 2, max(0, xx - 1):xx + 2].reshape(-1, 4)
                    small[j, i] = np.median(blk, axis=0)
            small[..., 3] = np.where(small[..., 3] > 128, 255, 0)
            small[small[..., 3] == 0] = 0
            fx_c, fy_c = find_planted_foot(small, view)
            foot_raw.append((fx_c, fy_c))
            ys_m, xs_m = np.nonzero(small[..., 3] > 0)
            print(f'  [{view} {fw}x{fh}] c{r*4+c+1}: pitch=({fx[1]:.2f},{fy[1]:.2f}) bbox={int(np.ptp(xs_m)+1)}x{int(np.ptp(ys_m)+1)} raw_foot=({fx_c},{fy_c})')
            cells.append(small)

    fxs = [f[0] for f in foot_raw]
    fys = [f[1] for f in foot_raw]
    med_fx, med_fy = int(round(np.median(fxs))), int(round(np.median(fys)))
    foot_raw = [
        (max(med_fx - 1, min(med_fx + 1, fx_c)), max(med_fy - 1, min(med_fy + 1, fy_c)))
        for fx_c, fy_c in foot_raw
    ]
    max_above = max(fy_c - int(np.nonzero(cell[..., 3] > 0)[0].min()) for cell, (_, fy_c) in zip(cells, foot_raw))
    max_below = max(int(np.nonzero(cell[..., 3] > 0)[0].max()) - fy_c for cell, (_, fy_c) in zip(cells, foot_raw))
    max_left  = max(fx_c - int(np.nonzero(cell[..., 3] > 0)[1].min()) for cell, (fx_c, _) in zip(cells, foot_raw))
    max_right = max(int(np.nonzero(cell[..., 3] > 0)[1].max()) - fx_c for cell, (fx_c, _) in zip(cells, foot_raw))

    if view == 'east':
        pref_x, pref_y = int(round(fw * 0.30)), int(round(fh * 0.80))
    elif view == 'west':
        pref_x, pref_y = int(round(fw * 0.70)), int(round(fh * 0.80))
    else:
        pref_x, pref_y = fw // 2, int(round(fh * 0.84))

    foot_x = min(fw - 1 - max_right, max(max_left, pref_x))
    foot_y = min(fh - 1 - max_below, max(max_above, pref_y))
    print(f'  [{view} {fw}x{fh}] needed=({max_left+max_right+1}x{max_above+max_below+1}) anchor=({foot_x},{foot_y})')

    frames = []
    for i, (cell, (fx_c, fy_c)) in enumerate(zip(cells, foot_raw)):
        dx = foot_x - fx_c
        dy = foot_y - fy_c
        ys, xs = np.nonzero(cell[..., 3] > 0)
        canvas = np.zeros((fh, fw, 4), np.uint8)
        lost = 0
        for y, x in zip(ys, xs):
            ty, tx = y + dy, x + dx
            if 0 <= ty < fh and 0 <= tx < fw:
                canvas[ty, tx] = cell[y, x]
            else:
                lost += 1
        if lost:
            print(f'  WARNING [{view} {fw}x{fh}] f{i+1}: lost={lost}')
        frames.append(canvas)

    # Shared 48-color median-cut palette (no dithering)
    strip = np.concatenate(frames, axis=1)
    alpha = strip[..., 3]
    op = strip[alpha > 0][:, :3]
    pal = Image.fromarray(op.reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
    q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert('RGB')
    Q = np.dstack([np.array(q), alpha])
    Q[alpha == 0] = 0

    shutil.rmtree(out_dir, ignore_errors=True)
    os.makedirs(out_dir, exist_ok=True)
    scale_s = 8 if fw <= 64 else 6
    for i in range(8):
        f = Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw]))
        f.save(os.path.join(out_dir, f'shovel_{view}_{i+1:02d}.png'))
        f.resize((fw * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, f'shovel_{view}_{i+1:02d}_x{scale_s}.png'))

    Image.fromarray(Q).save(os.path.join(out_dir, f'shovel_{view}_sheet.png'))
    Image.fromarray(Q).resize((fw * 8 * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, f'shovel_{view}_sheet_x{scale_s}.png'))

    gf = []
    for i in range(8):
        bg = Image.new('RGBA', (fw, fh), (210, 210, 210, 255))
        bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])))
        gf.append(bg.convert('RGB').resize((fw * scale_s, fh * scale_s), Image.NEAREST))
    gf[0].save(os.path.join(out_dir, f'shovel_{view}_preview.gif'), save_all=True, append_images=gf[1:], duration=DURATIONS, loop=0)

    orig = Image.open(orig_path).convert('RGBA')
    cmp_img = Image.new('RGBA', (fw * 9, fh), (210, 210, 210, 255))
    oy = max(0, min(fh - orig.height, foot_y - 45))
    ox = (fw - orig.width) // 2
    cmp_img.alpha_composite(orig, (ox, oy))
    for i in range(8):
        cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])), ((i + 1) * fw, 0))
    cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(os.path.join(d, cmp_name))

    zpath = os.path.join(d, zip_name)
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
        for fn in sorted(os.listdir(out_dir)):
            z.write(os.path.join(out_dir, fn), fn)
    print(f'  DONE [{view} {fw}x{fh}]: {zpath}')


def main():
    for v in VIEWS:
        process_view_res(v, 6.0, 64, 64, f'out_{v}', f'shovel_{v}_frames.zip', 'compare_x3.png')
        process_view_res(v, None, 72, 72, f'out_{v}_native', f'shovel_{v}_native_frames.zip', 'compare_native_x3.png')


if __name__ == '__main__':
    main()
