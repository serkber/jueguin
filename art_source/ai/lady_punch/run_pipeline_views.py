"""
Post-process Scenario 1K RGBA Cross Punch sheets for west, east, north:
- Native RGBA transparency (no flood fill).
- Exports BOTH:
  1) out_<view>/ (48x48 @ 6.0 px template pitch — matches source 44 px height)
  2) out_<view>_native/ (56x56 @ native 5.25 px pitch — ZERO dropped pixels)
- Shared 48-color median-cut palette (no dithering), PNGs, x8, sheet, GIF, compare_x3, zip.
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


def process_view_res(view, target_pitch, fw, fh, foot_y_pref, out_sub, zip_name, cmp_name):
    d = os.path.join(BASE, view)
    raw_path = os.path.join(d, f'sheet_raw_{view}_1k.png')
    orig_path = os.path.join(d, 'sprites', f'char_{view}.png')
    out_dir = os.path.join(d, out_sub)
    rgba = np.array(Image.open(raw_path).convert('RGBA'))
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
            print(f'  [{view} {fw}x{fh}] c{r*4+c+1}: {np.ptp(xs_m)+1}x{np.ptp(ys_m)+1} px')
            cells.append(small)

    heights = [int(np.ptp(np.nonzero(cell[..., 3] > 0)[0]) + 1) for cell in cells]
    foot_y = min(fh - 1, max(foot_y_pref, max(heights) + 1))

    # Smart horizontal anchor per view:
    # - west punches LEFT -> keep body/planted lead foot slightly right of center (fw//2 + 3)
    # - east punches RIGHT -> keep body/planted lead foot slightly left of center (fw//2 - 3)
    # - north -> center on planted feet (fw//2)
    if view == 'west':
        anchor_target = fw // 2 + 4
    elif view == 'east':
        anchor_target = fw // 2 - 4
    else:
        anchor_target = fw // 2 - 1

    frames = []
    for i, cell in enumerate(cells):
        m = cell[..., 3] > 0
        ys, xs = np.nonzero(m)
        bot = int(ys.max())
        h_ch = int(ys.max() - ys.min() + 1)
        # Anchor x on torso/head median so swinging fist doesn't pull body backward!
        torso = m[max(0, bot - int(h_ch * 0.72)):max(1, bot - int(h_ch * 0.40)), :]
        _, tx_arr = np.nonzero(torso)
        ax = int(round(np.median(tx_arr))) if len(tx_arr) else int(round(np.median(xs)))
        dx = anchor_target - ax
        # Clamp dx if a single outstretched punch frame would touch canvas edge
        if xs.min() + dx < 0:
            dx = -int(xs.min())
        if xs.max() + dx >= fw:
            dx = (fw - 1) - int(xs.max())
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
    for i in range(8):
        f = Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw]))
        f.save(os.path.join(out_dir, f'punch_{view}_{i+1:02d}.png'))
        f.resize((fw * 8, fh * 8), Image.NEAREST).save(os.path.join(out_dir, f'punch_{view}_{i+1:02d}_x8.png'))

    Image.fromarray(Q).save(os.path.join(out_dir, f'punch_{view}_sheet.png'))
    scale_s = 8 if fw <= 48 else 6
    Image.fromarray(Q).resize((fw * 8 * scale_s, fh * scale_s), Image.NEAREST).save(os.path.join(out_dir, f'punch_{view}_sheet_x8.png'))

    gf = []
    for i in range(8):
        bg = Image.new('RGBA', (fw, fh), (210, 210, 210, 255))
        bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * fw:(i + 1) * fw])))
        gf.append(bg.convert('RGB').resize((fw * scale_s, fh * scale_s), Image.NEAREST))
    gf[0].save(os.path.join(out_dir, f'punch_{view}_preview.gif'), save_all=True, append_images=gf[1:], duration=DURATIONS, loop=0)

    orig = Image.open(orig_path).convert('RGBA')
    cmp_img = Image.new('RGBA', (fw * 9, fh), (210, 210, 210, 255))
    cmp_img.alpha_composite(orig, ((fw - orig.width) // 2, foot_y - 45 if fh > 48 else 0))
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
        process_view_res(v, 6.0, 48, 48, 45, f'out_{v}', f'punch_{v}_frames.zip', 'compare_x3.png')
        process_view_res(v, None, 56, 56, 53, f'out_{v}_native', f'punch_{v}_native_frames.zip', 'compare_native_x3.png')


if __name__ == '__main__':
    main()
