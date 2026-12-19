# Shovel dig of the yellow-jacket hero: pose reference sheets for generate.mjs, per view, from the bare-hands Blender
# renders in poses/<view>_p1..8.png (../blender/shovel_mannequin.blend, shovel_lib.py render_views(..., False)).
# Same grid, scale and feet position as ../../pickaxe/v4/make_sheets.py and its templates (template_<view>.png, copied
# here): Scenario 1K, 1344x756 at 6 px per sprite pixel, 4x2 cells of 56x63, feet on row 58.
# Also writes pose_refs_preview.png (the three sheets, half size) and, from poses_tool/, pose_refs_tool_preview.png
# (the same poses with the shovel, only to check the motion; never sent to the model).
import os
import numpy as np
from PIL import Image

S, W, H = 6, 1344, 756
CW, CH = W // 4, H // 2
FEET = 58
FEET_X = {'south': 28, 'north': 28, 'east': 24}
MANNEQUIN_STANDING = 350
k = 39 * S / MANNEQUIN_STANDING


def build(src, v):
    sheet = Image.new('RGB', (W, H), 'white')
    for i in range(8):
        im = Image.open(f'{src}/{v}_p{i + 1}.png').convert('RGB')
        if i == 0:  # feet measured on the bare-hands ready pose, so both sheets line up
            m = np.array(Image.open(f'poses/{v}_p1.png').convert('RGB')).sum(axis=2) < 740
            ys, xs = np.nonzero(m)
            g = ys.max()
            fxs = xs[ys >= g - 12]
            mfx = (fxs.min() + fxs.max()) / 2
        im = im.resize((round(512 * k), round(512 * k)), Image.LANCZOS)
        cell = Image.new('RGB', (CW, CH), 'white')
        cell.paste(im, (round(FEET_X[v] * S - mfx * k), round(FEET * S - g * k)))
        sheet.paste(cell, ((i % 4) * CW, (i // 4) * CH))
    return sheet


for src, name in (('poses', 'pose_refs_preview.png'), ('poses_tool', 'pose_refs_tool_preview.png')):
    prev = Image.new('RGB', (W, H * 3), 'white')
    for r, v in enumerate(FEET_X):
        sh = build(src, v)
        if src == 'poses':
            sh.save(f'pose_ref_{v}.png')
        prev.paste(sh, (0, r * H))
    prev.resize((W // 2, H * 3 // 2)).save(name)
print('done')
