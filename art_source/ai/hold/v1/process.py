# Clean the overhead-hold sheet: regrid.py's x8 sheet (4x2 cells of 56x63 sprite px) -> 1 px (median of each 8x8
# block's 4x4 centre, alpha 0/255) -> one 72x72 frame per cell with the shoes' bottom on row 61 and their centre at
# x 36 (same anchor as the walk / dig frames) -> one 48-colour palette for all 8 -> PNGs, x8 copies, sheet, comparison.
# Cells: row 1 = take A, row 2 = take B; columns south, north, east, west.
# Usage: python process.py <x8 sheet> <outDir>
import os, shutil, sys, zipfile
import numpy as np
from PIL import Image

src, out_dir = sys.argv[1], sys.argv[2]
A = np.array(Image.open(src).convert('RGBA'))
B = 8
H, W = A.shape[:2]
small = A[2::B, 2::B][:H // B, :W // B].copy()  # placeholder shape
nh, nw = H // B, W // B
for y in range(nh):
    for x in range(nw):
        small[y, x] = np.median(A[y * B + 2:y * B + 6, x * B + 2:x * B + 6].reshape(-1, 4), axis=0)
small[..., 3] = np.where(small[..., 3] > 128, 255, 0)
small[small[..., 3] == 0] = 0

VIEWS = ('south', 'north', 'east', 'west')
CW, CH = nw // 4, nh // 2
FW = FH = 72
FOOT_X, FOOT_Y = 36, 61
frames, names = [], []
for r in range(2):
    for c, v in enumerate(VIEWS):
        cell = small[r * CH:(r + 1) * CH, c * CW:(c + 1) * CW]
        m = cell[..., 3] > 0
        ys, xs = np.nonzero(m)
        bot = ys.max()
        fx = xs[ys >= bot - 3].mean()  # shoes: the bottom 4 rows
        dx, dy = int(round(FOOT_X - fx)), FOOT_Y - bot
        f = np.zeros((FH, FW, 4), np.uint8)
        lost = 0
        for y, x in zip(ys, xs):
            ty, tx = y + dy, x + dx
            if 0 <= ty < FH and 0 <= tx < FW:
                f[ty, tx] = cell[y, x]
            else:
                lost += 1
        take = 'ab'[r]
        print(f'{v} {take}: rows {ys.min()}..{bot} ({bot - ys.min() + 1}), shift ({dx}, {dy}), pixels cut {lost}')
        frames.append(f); names.append(f'hold_{v}_{take}')

strip = np.concatenate(frames, axis=1)
alpha = strip[..., 3]
pal = Image.fromarray(strip[alpha > 0][:, :3].reshape(1, -1, 3)).quantize(colors=48, method=Image.Quantize.MEDIANCUT)
q = Image.fromarray(np.ascontiguousarray(strip[..., :3])).quantize(palette=pal, dither=Image.Dither.NONE).convert('RGB')
Q = np.dstack([np.array(q), alpha]); Q[alpha == 0] = 0

d = os.path.join(out_dir, 'out')
shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
for i, n in enumerate(names):
    im = Image.fromarray(np.ascontiguousarray(Q[:, i * FW:(i + 1) * FW]))
    im.save(f'{d}/{n}.png')
    im.resize((FW * 8, FH * 8), Image.NEAREST).save(f'{d}/{n}_x8.png')
Image.fromarray(Q).save(f'{d}/hold_sheet.png')

# comparison, x3 on grey: per view the original sprite, take A, take B
here = os.path.dirname(os.path.abspath(__file__))
cmp_img = Image.new('RGBA', (FW * 3 * 4 + 12, FH), (210, 210, 210, 255))
for c, v in enumerate(VIEWS):
    x0 = c * (FW * 3 + 4)
    orig = Image.open(os.path.join(here, 'sprites', f'char_{v}.png')).convert('RGBA')
    cmp_img.alpha_composite(orig, (x0 + (FW - orig.width) // 2, FOOT_Y + 1 - orig.height))
    for t in range(2):
        cmp_img.alpha_composite(Image.fromarray(np.ascontiguousarray(Q[:, (t * 4 + c) * FW:(t * 4 + c + 1) * FW])), (x0 + (t + 1) * FW, 0))
cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(os.path.join(out_dir, 'compare_x3.png'))
with zipfile.ZipFile(os.path.join(out_dir, 'hold_frames.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(d)):
        z.write(os.path.join(d, f), f)
print('done')
