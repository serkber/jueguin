# v2: the mannequin's right arm and leg are orange, the left ones green (one colour per side, so the model can tell them apart).
# Run cycle copy of ../../walk/v2/make_pose_sheets.py (renders from ../blender/run_mannequin.blend, run_lib.render_poses).
# Build the pose reference sheets for generate.mjs from the Blender renders in poses/<view>_p1..8.png (512x512):
# pose_ref_<view>_1344.png (1K: 1344x756, 4x2 cells of 336x378 = 48x54 sprite px at 7 px) and
# One scale for every view and frame (the tallest south frame is 39 sprite px), ground on a fixed row, camera x kept,
# so the body bob and the flight of the run stay visible. Also writes pose_refs_preview.png.
import numpy as np
from PIL import Image

VIEWS = ('south', 'east')


def bbox(im):
    ys, xs = np.nonzero(np.array(im).sum(axis=2) < 740)
    return xs, ys


poses = {v: [Image.open(f'poses/{v}_p{i}.png').convert('RGB') for i in range(1, 9)] for v in VIEWS}
tallest = max(np.ptp(bbox(im)[1]) + 1 for im in poses['south'])
for W, H, S, FEET in ((1344, 756, 7, 49),):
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
prev = Image.new('RGB', (1344, 756 * 2), 'white')
for r, v in enumerate(('east', 'south')):
    prev.paste(Image.open(f'pose_ref_{v}_1344.png'), (0, r * 756))
prev.resize((672, 756)).save('pose_refs_preview.png')
print('done')
