"""
Post-process Scenario 1K RGBA Cross Punch sprite sheet (sheet_raw_south_1k.png):
- Native RGBA transparency (86.5% transparent).
- Exports:
  1) out_south/ (48x48 @ template pitch 6.0 px — matches original 44 px sprite height!)
  2) out_south_native/ (56x56 @ native 5.25 px pitch — ZERO dropped pixels!)
- Shared 48-color median-cut palette (no dithering), PNGs, x8 copies, sheet, GIF, compare_x3, zip.
"""
import os
import shutil
import zipfile
import numpy as np
from PIL import Image

D = os.path.dirname(os.path.abspath(__file__))
RAW_PATH = os.path.join(D, 'sheet_raw_south_1k.png')
ORIG_PATH = os.path.join(D, 'sprites', 'char_south.png')
DURATIONS = [140, 120, 140, 70, 180, 100, 110, 140]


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


def process_at_pitch(rgba, target_pitch, fw, fh, foot_y_pref, out_dir, zip_path, cmp_path):
    H, W = rgba.shape[:2]
    A = rgba.astype(int)
    cells = []
    for r in range(2):
        for c in range(4):
            y0, y1 = r * H // 2, (r + 1) * H // 2
            x0, x1 = c * W // 4, (c + 1) * W // 4
            sub = A[y0:y1, x0:x1]
            if target_pitch is None:
                fx = fit(edges(sub, 1), 5.0, 5.5, 0.002)
                fy = fit(edges(sub, 0), 5.0, 5.5, 0.002)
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
            ys_m, xs_m = np.nonzero(small[..., 3] > 0)
            print(f'  [{fw}x{fh}] cell {r*4+c+1}: pitch ({fx[1]:.3f},{fy[1]:.3f}) phase ({fx[2]:.2f},{fy[2]:.2f}) -> {np.ptp(xs_m)+1}x{np.ptp(ys_m)+1} px')
            cells.append(small)

    heights = [int(np.ptp(np.nonzero(cell[..., 3] > 0)[0]) + 1) for cell in cells]
    foot_y = min(fh - 1, max(foot_y_pref, max(heights) + 1))
    # Anchor x on the planted FRONT LEFT foot (screen-right foot, lowest pixels in each cell)
    # so the fighter pivots solidly over her planted lead foot!
    foot_x = fw // 2 + 2
    frames = []
    for i, cell in enumerate(cells):
        m = cell[..., 3] > 0
        ys, xs = np.nonzero(m)
        bot = int(ys.max())
        # Bottom 4 rows of the cell = planted lead heel/shoe (screen-right)
        fy_idx, fx_idx = np.nonzero(m[max(0, bot - 3):bot + 1, :])
        anchor_x = int(round(np.mean(fx_idx))) if len(fx_idx) else int(round(np.median(xs)))
        dx = foot_x - anchor_x
        dy = foot_y - bot
        canvas = np.zeros((fh, fw, 4), np.uint8)
        lost = 0
        for y, x in zip(ys, xs):
            ty, tx = y + dy, x + dx
            if 0 <= ty < fh and 0 <= tx < fw:
                canvas[ty, tx] = cell[y, x]
            else:
                lost += 1
        if lost:
            print(f'  WARNING [{fw}x{fh}] frame {i+1}: lost={lost}')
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
    for i in range(8):
        f = Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw]))
        f.save(os.path.join(out_dir, f'punch_south_{i+1:02d}.png'))
        f.resize((fw * 8, fh * 8), Image.NEAREST).save(os.path.join(out_dir, f'punch_south_{i+1:02d}_x8.png'))

    Image.fromarray(Q).save(os.path.join(out_dir, 'punch_south_sheet.png'))
    scale_s = 8 if fw <= 48 else 6
    Image.fromarray(Q).resize((fw * 8 * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, 'punch_south_sheet_x8.png'))

    gf = []
    for i in range(8):
        bg = Image.new('RGBA', (fw, fh), (210, 210, 210, 255))
        bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])))
        gf.append(bg.convert('RGB').resize((fw * scale_s, fh * scale_s), Image.NEAREST))
    gf[0].save(os.path.join(out_dir, 'punch_south_preview.gif'), save_all=True, append_images=gf[1:], duration=DURATIONS, loop=0)

    if cmp_path:
        orig = Image.open(ORIG_PATH).convert('RGBA')
        cmp_img = Image.new('RGBA', (fw * 9, fh), (210, 210, 210, 255))
        cmp_img.alpha_composite(orig, ((fw - orig.width) // 2, foot_y - 45 if fh > 48 else 0))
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
    # 1) Exact 48x48 version (6.0 px pitch — matches uploaded sprite 44 px height)
    process_at_pitch(
        rgba, 6.0, 48, 48, 45,
        os.path.join(D, 'out_south'),
        os.path.join(D, 'punch_south_frames.zip'),
        os.path.join(D, 'compare_x3.png'),
    )
    # 2) Native 56x56 version (5.25 px pitch — ZERO dropped pixels)
    process_at_pitch(
        rgba, None, 56, 56, 53,
        os.path.join(D, 'out_south_native'),
        os.path.join(D, 'punch_south_native_frames.zip'),
        os.path.join(D, 'compare_native_x3.png'),
    )


if __name__ == '__main__':
    main()
