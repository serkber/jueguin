# Build the pose reference sheets for generate.mjs from the Blender renders in poses/<view>_p1..8.png (512x512):
# pose_ref_<view>_1344.png (1K: 1344x756, 4x2 cells of 336x378 = 48x54 sprite px at 7 px) and
# pose_ref_<view>_1536.png (--2k: 1536x768, 4x2 cells of 384x384 = 48x48 sprite px at 8 px).
# One scale for every view and frame (the tallest south frame is 39 sprite px), ground on a fixed row, camera x kept,
# so the body bob and sway of the animation stay visible. Also writes pose_refs_exaggerated_preview.png (1K sheets).
import numpy as np
from PIL import Image

VIEWS = ('south', 'north', 'east', 'west')


def bbox(im):
    ys, xs = np.nonzero(np.array(im).sum(axis=2) < 740)
    return xs, ys


poses = {v: [Image.open(f'poses/{v}_p{i}.png').convert('RGB') for i in range(1, 9)] for v in VIEWS}
tallest = max(np.ptp(bbox(im)[1]) + 1 for im in poses['south'])
for W, H, S, FEET in ((1344, 756, 7, 49), (1536, 768, 8, 42)):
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
        sheet.save(f'pose_ref_{v}_{W}.png')
prev = Image.new('RGB', (1344, 756 * 3), 'white')
for r, v in enumerate(('east', 'south', 'north')):
    prev.paste(Image.open(f'pose_ref_{v}_1344.png'), (0, r * 756))
prev.resize((672, 1134)).save('pose_refs_exaggerated_preview.png')
print('done')
