"""
Build crisp 48x48 RGBA walk spritesheets (8 frames per direction) from decoded 768x768 Scenario walk MP4 frames.
- Checks pixel grid pitch (expected 16.0 px -> inner 8x8 core median per cell to reject H.264 ringing).
- Auto-detects the cleanest steady 2-step looping walk cycle (t0, T) per view.
- Flood-fills white background from borders + removes single-pixel near-white exterior fringe.
- Quantizes each view's 8 frames to a shared 48-color median-cut palette (no dithering).
- Exports individual PNGs, strip sheets, x6 sheets, animated GIFs, compare_x4 strips, ZIPs,
  and combined 4x8 master spritesheet (walk_all_sheet.png + walk_all_sheet_x4.png).
"""
import collections
import glob
import os
import shutil
import zipfile
import numpy as np
from PIL import Image

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_walk_video"
RAW_ROOT = os.path.join(OUT_ROOT, "raw_frames")
ORIG_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_punch"
VIEWS = ["south", "west", "east", "north"]

# Search windows for full 2-step walk cycle period T (in frames @ 24 fps)
PERIOD_RANGES = {
    "east":  (40, 56),
    "west":  (22, 40),
    "south": (22, 40),
    "north": (18, 36),
}


def edges(a, axis):
    return np.nonzero(np.abs(np.diff(a.astype(int), axis=axis)).sum(axis=2) > 60)[axis] + 1.0


def fit_pitch(e, lo=14.0, hi=18.0, step=0.02):
    best = (0.0, lo, 0.0)
    if len(e) == 0:
        return best
    for p in np.arange(lo, hi, step):
        z = np.exp(2j * np.pi * e / p).mean()
        if abs(z) > best[0]:
            best = (abs(z), p, (np.angle(z) / (2 * np.pi) * p) % p)
    return best


def downsample_48(arr768, pitch_x=16.0, phase_x=0.0, pitch_y=16.0, phase_y=0.0):
    if abs(pitch_x - 16.0) < 0.25 and abs(pitch_y - 16.0) < 0.25 and (phase_x < 1.5 or phase_x > 14.5) and (phase_y < 1.5 or phase_y > 14.5):
        # Fast vectorized inner 8x8 core median per 16x16 block
        blocks = arr768.reshape(48, 16, 48, 16, 3)[:, 4:12, :, 4:12, :]
        blocks = blocks.transpose(0, 2, 1, 3, 4).reshape(48, 48, 64, 3)
        return np.median(blocks, axis=2).astype(np.uint8)
    # Fallback general fitted-grid median sampling into 48x48
    out = np.zeros((48, 48, 3), np.uint8)
    h, w = arr768.shape[:2]
    for j in range(48):
        cy = int(round(phase_y + (j + 0.5) * pitch_y))
        for i in range(48):
            cx = int(round(phase_x + (i + 0.5) * pitch_x))
            patch = arr768[max(0, cy - 3):min(h, cy + 4), max(0, cx - 3):min(w, cx + 4)].reshape(-1, 3)
            if len(patch):
                out[j, i] = np.median(patch, axis=0)
    return out


def remove_white_bg(rgb48):
    h, w = rgb48.shape[:2]
    r = rgb48[..., 0].astype(int)
    g = rgb48[..., 1].astype(int)
    b = rgb48[..., 2].astype(int)
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    near_white = (r > 225) & (g > 225) & (b > 225) & ((mx - mn) < 28)

    bg = np.zeros((h, w), dtype=bool)
    q = collections.deque()
    for x in range(w):
        for y in (0, h - 1):
            if near_white[y, x] and not bg[y, x]:
                bg[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if near_white[y, x] and not bg[y, x]:
                bg[y, x] = True
                q.append((y, x))
    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not bg[ny, nx] and near_white[ny, nx]:
                bg[ny, nx] = True
                q.append((ny, nx))

    # Clean single-pixel near-white exterior fringe touching bg
    lum = rgb48.mean(axis=2)
    touch_bg = np.zeros_like(bg)
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        touch_bg |= np.roll(np.roll(bg, dy, axis=0), dx, axis=1)
    fringe = (~bg) & touch_bg & (lum > 235) & ((mx - mn) < 30)
    bg |= fringe

    rgba = np.zeros((h, w, 4), np.uint8)
    rgba[..., :3] = rgb48
    rgba[..., 3] = np.where(bg, 0, 255)
    rgba[bg] = 0
    return rgba


def detect_best_cycle(frames_rgb, view):
    n = len(frames_rgb)
    t_lo, t_hi = PERIOD_RANGES[view]
    F = np.stack(frames_rgb, axis=0).astype(np.float32)  # (N, 48, 48, 3)

    best = None
    for t0 in range(18, min(72, n - t_lo - 1)):
        for T in range(t_lo, t_hi + 1):
            if t0 + T >= n:
                continue
            loop_err = float(np.abs(F[t0] - F[t0 + T]).mean())
            half_err = float(np.abs(F[t0] - F[t0 + T // 2]).mean())
            # Compute motion energy across the 8 sampled frames
            idxs = [int(round(t0 + k * T / 8.0)) for k in range(8)]
            adj_diffs = [float(np.abs(F[idxs[k]] - F[idxs[(k + 1) % 8]]).mean()) for k in range(8)]
            motion = float(np.mean(adj_diffs))
            min_step = float(np.min(adj_diffs))
            if motion < 2.2 or min_step < 0.8:
                continue
            # Also check overall loop smoothness across 2 consecutive offsets (t0+1, t0+T+1)
            if t0 + T + 1 < n:
                loop_err2 = float(np.abs(F[t0 + 1] - F[t0 + T + 1]).mean())
                loop_score = 0.5 * (loop_err + loop_err2)
            else:
                loop_score = loop_err
            # True 2-step cycle check: half-period must differ more than full-period
            if loop_err > half_err * 0.88:
                continue
            # Slight bonus for clean motion & strong 2-step distinction
            score = loop_score - 0.08 * min(half_err - loop_err, 6.0)
            if best is None or score < best[0]:
                best = (score, t0, T, idxs, loop_err, half_err, motion, min_step)

    if best is None:
        # Fallback: relax half_err check and pick minimum loop_err with good motion
        for t0 in range(18, min(72, n - t_lo - 1)):
            for T in range(t_lo, t_hi + 1):
                if t0 + T >= n:
                    continue
                loop_err = float(np.abs(F[t0] - F[t0 + T]).mean())
                half_err = float(np.abs(F[t0] - F[t0 + T // 2]).mean())
                idxs = [int(round(t0 + k * T / 8.0)) for k in range(8)]
                motion = float(np.mean([np.abs(F[idxs[k]] - F[idxs[(k + 1) % 8]]).mean() for k in range(8)]))
                if motion < 1.5:
                    continue
                if best is None or loop_err < best[0]:
                    best = (loop_err, t0, T, idxs, loop_err, half_err, motion, 0.0)
    return best


def main():
    master_rows = []
    for view in VIEWS:
        fpaths = sorted(glob.glob(os.path.join(RAW_ROOT, view, "f_*.png")))
        if not fpaths:
            raise FileNotFoundError(f"No decoded frames for {view}")
        # Check corner white + grid pitch on f_001 and f_050
        s0 = np.array(Image.open(fpaths[0]).convert("RGB"))
        s1 = np.array(Image.open(fpaths[min(49, len(fpaths) - 1)]).convert("RGB"))
        corner = tuple(int(c) for c in s0[2, 2])
        fx0 = fit_pitch(edges(s0, 1))
        fy0 = fit_pitch(edges(s0, 0))
        fx1 = fit_pitch(edges(s1, 1))
        fy1 = fit_pitch(edges(s1, 0))
        print(f"\n=== {view.upper()} ({len(fpaths)} frames, corner={corner}) ===")
        print(f"  f001 pitch=({fx0[1]:.2f},{fy0[1]:.2f}) phase=({fx0[2]:.2f},{fy0[2]:.2f}) score=({fx0[0]:.2f},{fy0[0]:.2f})")
        print(f"  f050 pitch=({fx1[1]:.2f},{fy1[1]:.2f}) phase=({fx1[2]:.2f},{fy1[2]:.2f}) score=({fx1[0]:.2f},{fy1[0]:.2f})")

        px_use = 16.0 if abs(fx1[1] - 16.0) < 0.35 else fx1[1]
        py_use = 16.0 if abs(fy1[1] - 16.0) < 0.35 else fy1[1]
        phx = 0.0 if abs(fx1[1] - 16.0) < 0.35 else fx1[2]
        phy = 0.0 if abs(fy1[1] - 16.0) < 0.35 else fy1[2]

        frames48 = [downsample_48(np.array(Image.open(p).convert("RGB")), px_use, phx, py_use, phy) for p in fpaths]
        score, t0, T, idxs, loop_err, half_err, motion, min_step = detect_best_cycle(frames48, view)
        idxs_1 = [i + 1 for i in idxs]
        print(f"  BEST CYCLE: t0={t0+1} (1-idx), T={T} ({T/24.0:.2f}s), frames={idxs_1}")
        print(f"  metrics: loop_err={loop_err:.2f}, half_err={half_err:.2f}, motion={motion:.2f}, min_step={min_step:.2f}")

        # Remove white bg on the 8 chosen frames
        chosen_rgba = [remove_white_bg(frames48[i]) for i in idxs]
        bboxes = []
        for k, fr in enumerate(chosen_rgba):
            ys, xs = np.nonzero(fr[..., 3] > 0)
            bboxes.append((int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())))
        print("  bboxes (x0,x1,y0,y1):", bboxes)

        # Shared 48-color median-cut palette (no dithering) across the 8 frames
        strip = np.concatenate(chosen_rgba, axis=1)
        alpha = strip[..., 3]
        op = strip[alpha > 0][:, :3]
        pal = Image.fromarray(op.reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
        q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert("RGB")
        Q = np.dstack([np.array(q), alpha])
        Q[alpha == 0] = 0
        master_rows.append(Q)

        out_dir = os.path.join(OUT_ROOT, view, f"out_{view}")
        shutil.rmtree(out_dir, ignore_errors=True)
        os.makedirs(out_dir, exist_ok=True)
        for i in range(8):
            im = Image.fromarray(np.ascontiguousarray(Q[:, i * 48:(i + 1) * 48]))
            im.save(os.path.join(out_dir, f"walk_{view}_{i+1:02d}.png"))

        Image.fromarray(Q).save(os.path.join(out_dir, f"walk_{view}_sheet.png"))
        Image.fromarray(Q).resize((384 * 6, 48 * 6), Image.NEAREST).save(os.path.join(out_dir, f"walk_{view}_sheet_x6.png"))

        # Animated GIF (8x nearest on #d2d2d2, 115ms per frame)
        gf = []
        for i in range(8):
            bg = Image.new("RGBA", (48, 48), (210, 210, 210, 255))
            bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * 48:(i + 1) * 48])))
            gf.append(bg.convert("RGB").resize((384, 384), Image.NEAREST))
        gf[0].save(os.path.join(out_dir, f"walk_{view}_preview.gif"), save_all=True, append_images=gf[1:], duration=115, loop=0)

        # Compare x4 strip: original char_<view>.png + 8 extracted walk frames
        orig = Image.open(os.path.join(ORIG_ROOT, view, "sprites", f"char_{view}.png")).convert("RGBA")
        cmp_im = Image.new("RGBA", (48 * 9, 48), (210, 210, 210, 255))
        cmp_im.alpha_composite(orig, (0, 0))
        for i in range(8):
            cmp_im.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * 48:(i + 1) * 48])), ((i + 1) * 48, 0))
        cmp_im.resize((cmp_im.width * 4, cmp_im.height * 4), Image.NEAREST).save(os.path.join(OUT_ROOT, view, "compare_x4.png"))

        zpath = os.path.join(OUT_ROOT, view, f"walk_{view}_frames.zip")
        with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
            for fn in sorted(os.listdir(out_dir)):
                z.write(os.path.join(out_dir, fn), fn)
        print(f"  DONE -> {zpath}")

    # Combined 4x8 master spritesheet (384x192 RGBA: rows south, west, east, north)
    master = np.concatenate(master_rows, axis=0)
    master_path = os.path.join(OUT_ROOT, "walk_all_sheet.png")
    Image.fromarray(master).save(master_path)
    bg_m = Image.new("RGBA", (384, 192), (210, 210, 210, 255))
    bg_m.alpha_composite(Image.fromarray(master))
    bg_m.convert("RGB").resize((384 * 4, 192 * 4), Image.NEAREST).save(os.path.join(OUT_ROOT, "walk_all_sheet_x4.png"))
    print(f"\nMASTER SAVED: {master_path} ({master.shape[1]}x{master.shape[0]})")


if __name__ == "__main__":
    main()
