# Pickaxe strike of the yellow-jacket hero: build the two reference images generate.mjs sends, per view.
# Grid: Scenario 1K, 16:9 = 1344x756 at 6 px per sprite pixel = 224x126 sprite px, 4x2 cells of 56x63 (taller than
# the walk's 48x54: the raised pickaxe needs ~15 rows above the head).
#   template_<view>.png  the x6 sprite standing in every cell, snapped to the 6 px grid, shoes' bottom on row FEET,
#                        shoes' centre at FEET_X[view] (side views leave more room on the strike side)
#   pose_ref_<view>.png  the 8 Blender poses (poses/<view>_p1..8.png, 512 px renders of ../blender/pickaxe_mannequin.blend)
#                        at the same scale (mannequin standing height = 39 sprite px) and the same feet position
# Also writes pose_refs_preview.png (all four pose sheets, half size).
# --notool <view>[,<view>]: pose sheets from poses_notool/ (the same frames rendered with the Pickaxe hidden) into
#   pose_ref_<view>_notool.png, for the bare-hands version of the motion (any tool can be drawn on top later).
import sys
import numpy as np
from PIL import Image

S, W, H = 6, 1344, 756
CW, CH = W // 4, H // 2          # 336 x 378 px = 56 x 63 sprite px
FEET = 58                        # sprite row just below the shoes
FEET_X = {'south': 28, 'north': 28, 'east': 24, 'west': 32}
MANNEQUIN_STANDING = 350         # render px from head top to soles (side view, pose 1 leans a little)
VIEWS = ('south', 'north', 'east', 'west')
NOTOOL = sys.argv[sys.argv.index('--notool') + 1].split(',') if '--notool' in sys.argv else None
POSES, SUFFIX = ('poses_notool', '_notool') if NOTOOL else ('poses', '')
if NOTOOL:
    VIEWS = tuple(NOTOOL)


def feet_centre(mask):
    ys, xs = np.nonzero(mask)
    b = ys.max()
    return xs[ys >= b - 2].mean(), b


for v in VIEWS:
    # template
    spr = Image.open(f'sprites/char_{v}.png').convert('RGBA')
    fx, fb = feet_centre(np.array(spr)[..., 3] > 0)
    big = spr.resize((spr.width * S, spr.height * S), Image.NEAREST)
    tpl = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ox, oy = round(FEET_X[v] - fx - 0.5), FEET - 1 - fb
    for i in range(8):
        cx, cy = (i % 4) * CW, (i // 4) * CH
        tpl.alpha_composite(big, (cx + ox * S, cy + oy * S))
    tpl.save(f'template_{v}.png')

    # pose sheet
    k = 39 * S / MANNEQUIN_STANDING
    sheet = Image.new('RGB', (W, H), 'white')
    for i in range(8):
        im = Image.open(f'{POSES}/{v}_p{i + 1}.png').convert('RGB')
        m = np.array(im).sum(axis=2) < 740
        if i == 0:  # planted feet: measured once on the ready pose (later poses add the pickaxe head on the ground)
            ys, xs = np.nonzero(m)
            g = ys.max()
            fxs = xs[ys >= g - 12]
            mfx = (fxs.min() + fxs.max()) / 2
        im = im.resize((round(512 * k), round(512 * k)), Image.LANCZOS)
        cell = Image.new('RGB', (CW, CH), 'white')
        cell.paste(im, (round(FEET_X[v] * S - mfx * k), round(FEET * S - g * k)))
        sheet.paste(cell, ((i % 4) * CW, (i // 4) * CH))
    sheet.save(f'pose_ref_{v}{SUFFIX}.png')
    print(v, 'template offset', ox, oy, 'mannequin feet x', mfx, 'ground', g)

if NOTOOL:
    sys.exit()
prev = Image.new('RGB', (W, H * 4), 'white')
for r, v in enumerate(VIEWS):
    prev.paste(Image.open(f'pose_ref_{v}.png'), (0, r * H))
prev.resize((W // 2, H * 2)).save('pose_refs_preview.png')
