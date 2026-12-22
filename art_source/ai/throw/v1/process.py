# Overhead throw of the yellow-jacket hero (4 frames, 2x2 cells): ../../shovel/v1/process.py. Run on regrid.py's x8 sheet.
# Steps 4-6 of the sprite-animation-from-video skill: 8x8 blocks -> 1 px (median of each block's 4x4 centre, alpha 0/255),
# 72x72 frames with the feet anchored at (36, 61), one 48-colour palette for all frames (median cut, no dither),
# PNGs, x8 copies, sheet, preview GIF and zip.
# Usage: python process.py <sheet_raw.png> <outDir> <south|north|west|east>
import os, shutil, sys, zipfile
import numpy as np
from PIL import Image

raw_path, out_dir = sys.argv[1], sys.argv[2]
VIEW = sys.argv[3] if len(sys.argv) > 3 else 'east'
NAME = f"throw_{VIEW}"
COLS, ROWS = 2, 2
N = COLS * ROWS
DURATIONS = [300, 220, 120, 400]
A = np.array(Image.open(raw_path).convert('RGBA'))
H, W = A.shape[:2]
B = 8

# Grid phase: the most common colour-change offset (mod 8) along rows and columns.
def phase(axis):
    d = np.abs(np.diff(A.astype(int), axis=axis)).sum(axis=2) > 60
    idx = np.nonzero(d)[axis] + 1  # first index of the new colour
    counts = np.bincount(idx % B, minlength=B)
    return int(np.argmax(counts)), counts
py, cy = phase(0)
px, cx = phase(1)
print('grid phase x', px, 'y', py, 'x hits', cx.tolist(), 'y hits', cy.tolist())

nh, nw = (H - py) // B, (W - px) // B
small = np.zeros((nh, nw, 4), np.uint8)
for y in range(nh):
    for x in range(nw):
        y0, x0 = py + y * B, px + x * B
        blk = A[y0 + 2:y0 + 6, x0 + 2:x0 + 6].reshape(-1, 4)
        small[y, x] = np.median(blk, axis=0)
small[..., 3] = np.where(small[..., 3] > 128, 255, 0)
small[small[..., 3] == 0] = 0
os.makedirs(out_dir, exist_ok=True)
Image.fromarray(small).save(os.path.join(out_dir, 'sheet_small.png'))

# Cells: 2 x 2 of (nw / 2) x (nh / 2): 112 x 63 for the regridded 1K sheet.
CW, CH = W // COLS // B, H // ROWS // B
FW = FH = 72  # the walk's 48x48 frame padded by 12 on each side and 20 above (room for the raised pickaxe)
FOOT_X, FOOT_Y = 36, 61  # the walk frame's feet (24, 41) in this frame
frames = []


def components(mask):
    """4-connected blobs of a boolean mask, as lists of (y, x)."""
    seen = np.zeros_like(mask, bool); out = []
    for y0, x0 in zip(*np.nonzero(mask)):
        if seen[y0, x0]: continue
        stack, blob = [(y0, x0)], []
        seen[y0, x0] = True
        while stack:
            y, x = stack.pop(); blob.append((y, x))
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < mask.shape[0] and 0 <= xx < mask.shape[1] and mask[yy, xx] and not seen[yy, xx]:
                    seen[yy, xx] = True; stack.append((yy, xx))
        out.append(blob)
    return out

for i in range(N):
    r, c = divmod(i, COLS)
    cell = np.zeros((CH, CW, 4), np.uint8)
    src = small[r * CH:(r + 1) * CH, c * CW:(c + 1) * CW]
    cell[:src.shape[0], :src.shape[1]] = src
    m = cell[..., 3] > 0
    ys, xs = np.nonzero(m)
    if len(ys) == 0:
        print('frame', i + 1, 'is empty'); frames.append(np.zeros((FH, FW, 4), np.uint8)); continue
    bot = ys.max()
    # feet = the two shoes: connected blobs in the bottom 6 rows. Side views take the two blobs furthest from the
    # throwing side (arms or dust in front are never picked); front / back views the two
    # biggest blobs.
    band = m[max(0, bot - 5):bot + 1, :]
    blobs = components(band)
    blobs = [b for b in blobs if len(b) >= 4] or blobs
    if VIEW == 'east':
        blobs.sort(key=lambda b: min(x for _, x in b))
    elif VIEW == 'west':
        blobs.sort(key=lambda b: -max(x for _, x in b))
    else:
        blobs.sort(key=lambda b: -len(b))
    feet = list(blobs[0])
    if len(blobs) > 1 and VIEW not in ('east', 'west'):
        feet += blobs[1]
    elif len(blobs) > 1:  # side views: the second shoe only if it sits right next to the first (not the pickaxe or dust)
        xs0 = [x for _, x in blobs[0]]
        xs1 = [x for _, x in blobs[1]]
        gap = max(min(xs1) - max(xs0), min(xs0) - max(xs1))
        if gap <= 4 and len(blobs[1]) >= len(blobs[0]) * 0.4:
            feet += blobs[1]
    fy = np.array([p[0] for p in feet]); fx = np.array([p[1] for p in feet])
    if len(fx) == 0:
        fy, fx = np.nonzero(m[max(0, bot - 4):bot + 1, :])
    dx = int(round(FOOT_X - fx.mean()))
    dy = FOOT_Y - bot
    canvas = np.zeros((FH, FW, 4), np.uint8)
    lost = 0
    for y, x in zip(ys, xs):
        ty, tx = y + dy, x + dx
        if 0 <= ty < FH and 0 <= tx < FW:
            canvas[ty, tx] = cell[y, x]
        else:
            lost += 1
    print(f'frame {i + 1}: bbox {xs.min()}..{xs.max()} x {ys.min()}..{ys.max()}, shift ({dx}, {dy}), pixels cut {lost}')
    frames.append(canvas)

# Feet match: the feet are planted, so shift each frame (up to 2 px) until its bottom 8 rows match frame 1's pixel by
# pixel. The blob-based anchor above can be 1 px off when the shoes merge or the hands come near them.
def feet_rows(f):
    ys = np.nonzero(f[..., 3])[0]
    return ys.max() - 7, ys.max() + 1
r0, r1 = feet_rows(frames[0])
ref = frames[0][r0:r1].astype(int)
for i in range(1, len(frames)):
    a0, a1 = feet_rows(frames[i])
    best = None
    for dx in range(-2, 3):
        g = np.roll(frames[i][a0:a1], dx, axis=1).astype(int)
        ga, ra = g[..., 3] > 0, ref[..., 3] > 0
        both = ga & ra
        cost = (ga ^ ra).sum() * 255 + np.abs(g[both][:, :3] - ref[both][:, :3]).sum() / 3
        if best is None or cost < best[0]:
            best = (cost, dx)
    if best[1]:
        frames[i] = np.roll(frames[i], best[1], axis=1)
    print(f'frame {i + 1}: feet match shift {best[1]:+d}')

# One palette for all frames.
strip = np.concatenate(frames, axis=1)
alpha = strip[..., 3]
op = strip[alpha > 0][:, :3]
pal = Image.fromarray(op.reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert('RGB')
Q = np.dstack([np.array(q), alpha]); Q[alpha == 0] = 0

d = os.path.join(out_dir, f'out_{VIEW}')
shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
for i in range(N):
    f = Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW]))
    f.save(f'{d}/{NAME}_{i + 1:02d}.png')
    f.resize((FW * 8, FH * 8), Image.NEAREST).save(f'{d}/{NAME}_{i + 1:02d}_x8.png')
Image.fromarray(Q).save(f'{d}/{NAME}_sheet.png')
Image.fromarray(Q).resize((FW * N * 8, FH * 8), Image.NEAREST).save(f'{d}/{NAME}_sheet_x8.png')

gf = []
for i in range(N):
    bg = Image.new('RGBA', (FW, FH), (210, 210, 210, 255))
    bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])))
    gf.append(bg.convert('RGB').resize((FW * 4, FH * 4), Image.NEAREST))
gf[0].save(f'{d}/{NAME}_preview.gif', save_all=True, append_images=gf[1:],
           duration=DURATIONS, loop=0)

# Side by side with the original sprite, x3 on grey (step 5.1).
orig = Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sprites', f'hold_{VIEW}.png')).convert('RGBA')
cmp_img = Image.new('RGBA', (FW * (N + 1), FH), (210, 210, 210, 255))
cmp_img.alpha_composite(orig, ((FW - orig.width) // 2, FOOT_Y + 1 - orig.height))
for i in range(N):
    cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])), ((i + 1) * FW, 0))
cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(os.path.join(out_dir, 'compare_x3.png'))

zpath = os.path.join(out_dir, f'{NAME}_frames.zip')
with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(d)):
        z.write(os.path.join(d, f), f)
print('done', zpath)
