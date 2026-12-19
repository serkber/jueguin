# Step 1: reduce the user's 960x960 sprites (10 px blocks) to their native grid, trim, and make x8 identity references.
# Usage: python reduce.py   (reads src_<dir>.png next to this script, writes char_<dir>.png and char_<dir>_8x.png)
import os
import numpy as np
from PIL import Image

DIR = os.path.dirname(os.path.abspath(__file__))
B = 10
for d in ('north', 'south', 'west', 'east'):
    A = np.array(Image.open(os.path.join(DIR, f'src_{d}.png')).convert('RGBA')).astype(int)
    ph = []
    for ax in (0, 1):
        idx = np.nonzero(np.abs(np.diff(A, axis=ax)).sum(axis=2) > 60)[ax] + 1
        ph.append(int(np.bincount(idx % B, minlength=B).argmax()))
    py, px = ph
    s = A[py + B // 2::B, px + B // 2::B].astype(np.uint8)
    s[..., 3] = np.where(s[..., 3] > 128, 255, 0)
    s[s[..., 3] == 0] = 0
    ys, xs = np.nonzero(s[..., 3])
    s = s[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    im = Image.fromarray(s)
    im.save(os.path.join(DIR, f'char_{d}.png'))
    im.resize((im.width * 8, im.height * 8), Image.NEAREST).save(os.path.join(DIR, f'char_{d}_8x.png'))
    print(d, 'phase', (px, py), 'native', im.size)
