# Steps 3-5 of proceso_frames_pico_sprite.md: 8x8 blocks -> 1 px (median of each block's 4x4 centre, alpha 0/255),
# 96x96 frames with the feet anchored at (48, 74), one 48-colour palette for all 8 frames (median cut, no dither),
# PNGs, x8 copies, sheet, preview GIF and zip.
# Usage: python process.py <sheet_raw.png> <outDir>
import os, shutil, sys, zipfile
import numpy as np
from PIL import Image

raw_path, out_dir = sys.argv[1], sys.argv[2]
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

# Cells: 4 x 2 of (nw / 4) x (nh / 2), normally 64 x 64.
CW, CH = W // 4 // B, H // 2 // B
FW = FH = 96
FOOT_X, FOOT_Y = 48, 74
frames = []
for i in range(8):
    r, c = divmod(i, 4)
    cell = np.zeros((CH, CW, 4), np.uint8)
    src = small[r * CH:(r + 1) * CH, c * CW:(c + 1) * CW]
    cell[:src.shape[0], :src.shape[1]] = src
    m = cell[..., 3] > 0
    ys, xs = np.nonzero(m)
    if len(ys) == 0:
        print('frame', i + 1, 'is empty'); frames.append(np.zeros((FH, FW, 4), np.uint8)); continue
    bot = ys.max()
    fy, fx = np.nonzero(m[max(0, bot - 4):bot + 1, :42])  # feet only (the pickaxe is on the right)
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

# One palette for all frames.
strip = np.concatenate(frames, axis=1)
alpha = strip[..., 3]
op = strip[alpha > 0][:, :3]
pal = Image.fromarray(op.reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert('RGB')
Q = np.dstack([np.array(q), alpha]); Q[alpha == 0] = 0

d = os.path.join(out_dir, 'out_profile')
shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
for i in range(8):
    f = Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW]))
    f.save(f'{d}/pickaxe_east_{i + 1:02d}.png')
    f.resize((FW * 8, FH * 8), Image.NEAREST).save(f'{d}/pickaxe_east_{i + 1:02d}_x8.png')
Image.fromarray(Q).save(f'{d}/pickaxe_east_sheet.png')
Image.fromarray(Q).resize((FW * 8 * 8, FH * 8), Image.NEAREST).save(f'{d}/pickaxe_east_sheet_x8.png')

gf = []
for i in range(8):
    bg = Image.new('RGBA', (FW, FH), (210, 210, 210, 255))
    bg.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])))
    gf.append(bg.convert('RGB').resize((FW * 4, FH * 4), Image.NEAREST))
gf[0].save(f'{d}/pickaxe_east_preview.gif', save_all=True, append_images=gf[1:],
           duration=[160, 110, 110, 120, 220, 70, 240, 140], loop=0)

# Side by side with the original sprite, x3 on grey (step 5.1).
orig = Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'hero_side.png')).convert('RGBA')
cmp_img = Image.new('RGBA', (FW * 9, FH), (210, 210, 210, 255))
cmp_img.alpha_composite(orig, ((FW - orig.width) // 2, FOOT_Y + 1 - orig.height))
for i in range(8):
    cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW])), ((i + 1) * FW, 0))
cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(os.path.join(out_dir, 'compare_x3.png'))

zpath = os.path.join(out_dir, 'pickaxe_east_profile_frames.zip')
with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(d)):
        z.write(os.path.join(d, f), f)
print('done', zpath)
