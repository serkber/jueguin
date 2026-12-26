"""
Post-process Scenario 1K RGBA Shovel Dig sprite sheet (sheet_raw_south_1k.png):
- Native RGBA transparency (85.1% transparent).
- Safe screen-right planted-foot anchor (avoids anchoring on the shovel blade tip extending below feet in frames 4-5!).
- Exports:
  1) out_south/ (64x64 @ template pitch 6.0 px — matches original 44 px sprite height with room below feet for shovel blade!)
  2) out_south_native/ (64x64 or 72x72 @ native ~5.25 px pitch — ZERO dropped pixels!)
- Shared 48-color median-cut palette (no dithering), PNGs, x8/x6 copies, sheet, GIF, compare_x3, zip.
"""
import os
import shutil
import zipfile
import numpy as np
from PIL import Image

D = os.path.dirname(os.path.abspath(__file__))
RAW_PATH = os.path.join(D, 'sheet_raw_south_1k.png')
ORIG_PATH = os.path.join(D, 'sprites', 'char_south.png')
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


def find_planted_left_foot(cell, cx):
    """Find the planted screen-right shoe (left foot in South view) by restricting to the
    rightmost shoe band (x >= cx + 4) AND excluding cool grey steel shovel blade pixels,
    so the hanging shovel tip in frames 3-5 never lifts the character off the ground."""
    m = cell[..., 3] > 0
    rgb = cell[..., :3].astype(int)
    # Shovel blade is cool low-saturation grey/silver (dilated by 1px to also ignore its black outline!)
    lum = rgb.mean(axis=2)
    steel_core = m & (lum > 90) & (np.abs(rgb[..., 0] - rgb[..., 2]) < 30) & (rgb[..., 2] >= rgb[..., 0] - 8)
    is_steel = np.zeros_like(steel_core)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            shifted = np.roll(np.roll(steel_core, dy, axis=0), dx, axis=1)
            is_steel |= shifted
    # Warm skin leg/black heel/dress pixels only (with steel blade + its 1px outline excluded)
    char_m = m & (~is_steel)
    # Use the planted screen-right shoe column (in South view her left shoe sits at x in [cx+4 .. cx+10])
    x_lo = max(0, cx + 4)
    x_hi = min(m.shape[1], cx + 10)
    y_lo = int(round(m.shape[0] * 0.62))
    y_hi = int(round(m.shape[0] * 0.86))
    sub = char_m[y_lo:y_hi, x_lo:x_hi]
    ys_s, xs_s = np.nonzero(sub)
    if len(ys_s) == 0:
        ys, xs = np.nonzero(char_m)
        return int(round(np.mean(xs))), int(ys.max())
    foot_y = y_lo + int(ys_s.max())
    b_ys, b_xs = np.nonzero(char_m[max(y_lo, foot_y - 2):foot_y + 1, x_lo:x_hi])
    foot_x = x_lo + int(round(np.mean(b_xs))) if len(b_xs) else x_lo + int(round(np.mean(xs_s)))
    return foot_x, foot_y


def process_at_pitch(rgba, target_pitch, fw, fh, foot_y_pref, out_dir, zip_path, cmp_path):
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
            # Center X of the template cell = small.shape[1] // 2
            fx_c, fy_c = find_planted_left_foot(small, small.shape[1] // 2)
            foot_raw.append((fx_c, fy_c))
            ys_m, xs_m = np.nonzero(small[..., 3] > 0)
            print(f'  [{fw}x{fh}] cell {r*4+c+1}: pitch ({fx[1]:.3f},{fy[1]:.3f}) phase ({fx[2]:.2f},{fy[2]:.2f}) bbox={int(np.ptp(xs_m)+1)}x{int(np.ptp(ys_m)+1)} raw_foot=({fx_c},{fy_c})')
            cells.append(small)

    # Check how much vertical drift the raw planted foot had across the 8 cells
    fys = [f[1] for f in foot_raw]
    fxs = [f[0] for f in foot_raw]
    print(f'  [{fw}x{fh}] raw planted-foot range: x=[{min(fxs)}..{max(fxs)}] (span={max(fxs)-min(fxs)}), y=[{min(fys)}..{max(fys)}] (span={max(fys)-min(fys)})')

    # Guard against steel-outline dilation clipping a shoe pixel (e.g. cell 5 in 64x64): clamp outliers to median +- 1 px
    med_fy = int(round(np.median(fys)))
    med_fx = int(round(np.median(fxs)))
    foot_raw = [
        (max(med_fx - 1, min(med_fx + 1, fx_c)), max(med_fy - 1, min(med_fy + 1, fy_c)))
        for fx_c, fy_c in foot_raw
    ]
    print(f'  [{fw}x{fh}] clamped planted-foot median=({med_fx},{med_fy}) -> {foot_raw}')

    # Choose safe foot_x, foot_y inside (fw, fh) so neither head top nor shovel blade bottom clips!
    max_below = max(int(np.nonzero(cell[..., 3] > 0)[0].max()) - fy_c for cell, (_, fy_c) in zip(cells, foot_raw))
    max_above = max(fy_c - int(np.nonzero(cell[..., 3] > 0)[0].min()) for cell, (_, fy_c) in zip(cells, foot_raw))
    print(f'  [{fw}x{fh}] max_above_foot={max_above}, max_below_foot={max_below}, total_span={max_above+max_below+1}')

    foot_y = min(fh - 1 - max_below, max(max_above, foot_y_pref))
    # Shift screen-right foot slightly right of center (matches char_south.png planted stance)
    max_left = max(fx_c - int(np.nonzero(cell[..., 3] > 0)[1].min()) for cell, (fx_c, _) in zip(cells, foot_raw))
    max_right = max(int(np.nonzero(cell[..., 3] > 0)[1].max()) - fx_c for cell, (fx_c, _) in zip(cells, foot_raw))
    foot_x = min(fw - 1 - max_right, max(max_left, fw // 2 + 3))
    print(f'  [{fw}x{fh}] target anchor=({foot_x},{foot_y}) (needed w>={max_left+max_right+1}, h>={max_above+max_below+1})')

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
        print(f'  [{fw}x{fh}] frame {i+1}: shift=({dx:+d},{dy:+d}) lost={lost}')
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
        f.save(os.path.join(out_dir, f'shovel_south_{i+1:02d}.png'))
        f.resize((fw * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, f'shovel_south_{i+1:02d}_x{scale_s}.png'))

    Image.fromarray(Q).save(os.path.join(out_dir, 'shovel_south_sheet.png'))
    Image.fromarray(Q).resize((fw * 8 * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, f'shovel_south_sheet_x{scale_s}.png'))

    gf = []
    for i in range(8):
        bg = Image.new('RGBA', (fw, fh), (210, 210, 210, 255))
        bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])))
        gf.append(bg.convert('RGB').resize((fw * scale_s, fh * scale_s), Image.NEAREST))
    gf[0].save(os.path.join(out_dir, 'shovel_south_preview.gif'), save_all=True, append_images=gf[1:], duration=DURATIONS, loop=0)

    if cmp_path:
        orig = Image.open(ORIG_PATH).convert('RGBA')
        cmp_img = Image.new('RGBA', (fw * 9, fh), (210, 210, 210, 255))
        # Align original sprite's bottom shoe (y=45) to foot_y
        oy = max(0, min(fh - orig.height, foot_y - 45))
        ox = (fw - orig.width) // 2
        cmp_img.alpha_composite(orig, (ox, oy))
        for i in range(8):
            cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])), ((i + 1) * fw, 0))
        cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(cmp_path)

    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as z:
        for fn in sorted(os.listdir(out_dir)):
            z.write(os.path.join(out_dir, fn), fn)
    print(f'  DONE [{fw}x{fh}]: {zip_path}')


def main():
    rgba = np.array(Image.open(RAW_PATH).convert('RGBA'))
    print(f'Loaded {RAW_PATH}: {rgba.shape[1]}x{rgba.shape[0]}, native transparent={(rgba[...,3]==0).mean()*100:.1f}%')
    # 1) 64x64 @ template pitch 6.0 px (matches original 44 px standing height + room below for blade!)
    process_at_pitch(
        rgba, 6.0, 64, 64, 50,
        os.path.join(D, 'out_south'),
        os.path.join(D, 'shovel_south_frames.zip'),
        os.path.join(D, 'compare_x3.png'),
    )
    # 2) Native pitch (check 72x72 so native ~5.25 px pitch fits comfortably with 0 lost pixels!)
    process_at_pitch(
        rgba, None, 72, 72, 56,
        os.path.join(D, 'out_south_native'),
        os.path.join(D, 'shovel_south_native_frames.zip'),
        os.path.join(D, 'compare_native_x3.png'),
    )


if __name__ == '__main__':
    main()
