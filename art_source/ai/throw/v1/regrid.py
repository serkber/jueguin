# For outputs without a whole-pixel block size (e.g. Scenario's 1K tier): find the sprite pixel pitch (fractional) and
# phase on each axis from the colour edges, sample each block's centre, and write an exact 8x nearest copy that
# process.py can clean like a 2K sheet. The pitch is measured over the whole sheet first, then refined per cell of the
# 2x2 grid of the throw sheet (the model doesn't always keep one exact pitch across the sheet).
# Usage: python regrid.py <raw.png> <out_8x.png> [--pitch P]
# --pitch P: sample every cell at exactly P px (only the phase is fitted). Nano Banana 3 at 1K draws 5.25 px pixels
# whatever the template asks (except 7 px); sampling such a sheet at the template's pitch (e.g. 6) brings the character
# back to the template's size in sprite pixels, at the cost of dropping one sprite pixel in about every 8.
import sys
import numpy as np
from PIL import Image

A = np.array(Image.open(sys.argv[1]).convert('RGBA')).astype(int)
H, W = A.shape[:2]
COLS, ROWS = 2, 2
PITCH = float(sys.argv[sys.argv.index('--pitch') + 1]) if '--pitch' in sys.argv else None


def edges(a, axis):
    return np.nonzero(np.abs(np.diff(a, axis=axis)).sum(axis=2) > 60)[axis] + 1.0


def fit(e, lo, hi, step=0.005):
    """Pitch with the strongest circular alignment of the edge positions, and its phase."""
    best = (0.0, lo, 0.0)
    for p in np.arange(lo, hi, step):
        z = np.exp(2j * np.pi * e / p).mean()
        if abs(z) > best[0]:
            best = (abs(z), p, (np.angle(z) / (2 * np.pi) * p) % p)
    return best


def sheet_fit(axis):
    e = edges(A, axis)
    f = fit(e, 3.5, 8.0)
    # a sheet drawn with blocks twice as big aligns just as well at half the pitch: prefer the bigger block then
    f2 = fit(e, f[1] * 1.98, f[1] * 2.02, 0.002)
    return f2 if f2[0] >= 0.85 * f[0] else f


gx = sheet_fit(1)
gy = sheet_fit(0)
print(f'sheet pitch x {gx[1]:.3f} ({gx[0]:.2f}), y {gy[1]:.3f} ({gy[0]:.2f})')

cells = []
for r in range(ROWS):
    for c in range(COLS):
        y0, y1 = r * H // ROWS, (r + 1) * H // ROWS
        x0, x1 = c * W // COLS, (c + 1) * W // COLS
        sub = A[y0:y1, x0:x1]
        if (sub[..., 3] > 0).sum() < 50:
            cells.append(np.zeros((1, 1, 4), np.uint8)); continue
        if PITCH:
            fx = fit(edges(sub, 1), PITCH, PITCH + 0.001)
            fy = fit(edges(sub, 0), PITCH, PITCH + 0.001)
        else:
            fx = fit(edges(sub, 1), gx[1] * 0.95, gx[1] * 1.05, 0.002)
            fy = fit(edges(sub, 0), gy[1] * 0.95, gy[1] * 1.05, 0.002)
        xs = np.arange(fx[2] + fx[1] / 2, sub.shape[1], fx[1])
        ys = np.arange(fy[2] + fy[1] / 2, sub.shape[0], fy[1])
        small = np.zeros((len(ys), len(xs), 4), np.uint8)
        for j, y in enumerate(ys):
            for i, x in enumerate(xs):
                yy, xx = int(round(y)), int(round(x))
                blk = sub[max(0, yy - 1):yy + 2, max(0, xx - 1):xx + 2].reshape(-1, 4)
                small[j, i] = np.median(blk, axis=0)
        print(f'cell {r * COLS + c + 1}: pitch x {fx[1]:.3f} ({fx[0]:.2f}), y {fy[1]:.3f} ({fy[0]:.2f}) -> {small.shape[1]}x{small.shape[0]}')
        cells.append(small)

cw = max(s.shape[1] for s in cells); ch = max(s.shape[0] for s in cells)
pad = np.zeros((ch * ROWS, cw * COLS, 4), np.uint8)
for k, s in enumerate(cells):
    r, c = divmod(k, COLS)
    pad[r * ch:r * ch + s.shape[0], c * cw:c * cw + s.shape[1]] = s
Image.fromarray(pad).resize((pad.shape[1] * 8, pad.shape[0] * 8), Image.NEAREST).save(sys.argv[2])
print('cells', cw, 'x', ch)
