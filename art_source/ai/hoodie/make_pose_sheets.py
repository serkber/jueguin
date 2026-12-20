# Pose reference sheets for the hoodie character, same layout as ../walk/v2 and ../run/v2/make_pose_sheets.py, from the
# coloured-limb renders in <walk|run>/poses/<view>_p1..8.png (blender/limb_colors.py: right arm and leg orange, left
# green): <walk|run>/pose_ref_<view>_1344.png (4x2 cells of 336x378 = 48x54 sprite px at 7 px) + pose_refs_preview.png.
# Usage: python make_pose_sheets.py <walk|run>
import os
import sys
import numpy as np
from PIL import Image

D = os.path.join(os.path.dirname(os.path.abspath(__file__)), sys.argv[1])
VIEWS = ('south', 'north', 'east')
W, H, S, FEET = 1344, 756, 7, 49


def bbox(im):
    ys, xs = np.nonzero(np.array(im).sum(axis=2) < 740)
    return xs, ys


poses = {v: [Image.open(os.path.join(D, 'poses', f'{v}_p{i}.png')).convert('RGB') for i in range(1, 9)] for v in VIEWS}
tallest = max(np.ptp(bbox(im)[1]) + 1 for im in poses['south'])
CW, CH = W // 4, H // 2
k = 39 * S / tallest
for v in VIEWS:
    g = max(bbox(im)[1].max() for im in poses[v])
    sheet = Image.new('RGB', (W, H), 'white')
    for i, im in enumerate(poses[v]):
        im = im.resize((round(512 * k), round(512 * k)), Image.LANCZOS)
        cell = Image.new('RGB', (CW, CH), 'white')
        cell.paste(im, (round(CW / 2 - 256 * k), round(FEET * S - g * k)))
        sheet.paste(cell, ((i % 4) * CW, (i // 4) * CH))
    sheet.save(os.path.join(D, f'pose_ref_{v}_{W}.png'))
prev = Image.new('RGB', (W, H * 3), 'white')
for r, v in enumerate(VIEWS):
    prev.paste(Image.open(os.path.join(D, f'pose_ref_{v}_{W}.png')), (0, r * H))
prev.resize((W // 2, H * 3 // 2)).save(os.path.join(D, 'pose_refs_preview.png'))
print('done', sys.argv[1])
