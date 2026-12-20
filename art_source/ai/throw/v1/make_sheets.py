# Overhead throw of the yellow-jacket hero (4 frames): layout templates and pose reference sheets for generate.mjs.
# Scenario 1K, 1344x756 at 6 px per sprite pixel (like ../../shovel/v1), but 2x2 cells of 112x63 sprite px (4 poses),
# feet on row 58 like the shovel / pickaxe cells; side views stand left of centre (they throw to the right).
# - sprites/hold_<view>.png: the hero's final hold pose cut from public/library/jueguin/characters/hero/hero.png
#   (hero.json `hold`: down = south, up = north, left = west, right = east), trimmed.
# - template_<view>.png: that hold sprite x6 standing in all 4 cells (the start pose and the grid / size to keep).
# - pose_ref_<view>.png: the 4 bare-hand mannequin renders poses/<view>_p1..4.png (../blender/throw_lib.py), scaled
#   so the standing mannequin is the sprite's height, feet on the template's feet; pose_refs_preview.png shows all.
import json
import numpy as np
from PIL import Image

S, W, H = 6, 1344, 756
CW, CH = W // 2, H // 2          # cell in image px (112 x 63 sprite px)
FEET = 58
FEET_X = {'south': 56, 'north': 56, 'east': 48, 'west': 64}
HERO = '../../../../public/library/jueguin/characters/hero/'
DIR = {'south': 'down', 'north': 'up', 'west': 'left', 'east': 'right'}
MANNEQUIN_STANDING = 350          # render px, head top to soles (same cameras as the shovel mannequin)
k = 39 * S / MANNEQUIN_STANDING

hero = Image.open(HERO + 'hero.png').convert('RGBA')
data = json.load(open(HERO + 'hero.json'))
hold = next(a for a in data['animations'] if a['name'] == 'hold')
cell = data['cell']


def feet(a):
    ys, xs = np.nonzero(a)
    b = ys.max()
    return b, xs[ys >= b - 2].mean()


prev = Image.new('RGB', (W, H * 4), 'white')
for r, v in enumerate(('south', 'north', 'east', 'west')):
    st = hold['directions'][DIR[v]]
    spr = hero.crop((st['x'], st['y'], st['x'] + cell['w'], st['y'] + cell['h']))
    spr = spr.crop(spr.getbbox())
    spr.save(f'sprites/hold_{v}.png')
    b, fx = feet(np.array(spr)[..., 3] > 0)
    big = spr.resize((spr.width * S, spr.height * S), Image.NEAREST)
    ox, oy = round(FEET_X[v] - fx - 0.5), FEET - 1 - b
    tpl = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    for i in range(4):
        tpl.alpha_composite(big, ((i % 2) * CW + ox * S, (i // 2) * CH + oy * S))
    tpl.save(f'template_{v}.png')

    # Pose reference: feet measured on the first pose (bare hands, the hold)
    m = np.array(Image.open(f'poses/{v}_p1.png').convert('RGBA'))
    g, mfx = feet((m[..., 3] > 0) & (m[..., :3].sum(axis=2) < 740))
    ref = Image.new('RGB', (W, H), 'white')
    for i in range(4):
        im = Image.open(f'poses/{v}_p{i + 1}.png').convert('RGBA')
        bg = Image.new('RGBA', im.size, 'white'); bg.alpha_composite(im)
        im = bg.convert('RGB').resize((round(512 * k), round(512 * k)), Image.LANCZOS)
        c = Image.new('RGB', (CW, CH), 'white')
        c.paste(im, (round(FEET_X[v] * S - mfx * k), round(FEET * S - g * k)))
        ref.paste(c, ((i % 2) * CW, (i // 2) * CH))
    ref.save(f'pose_ref_{v}.png')
    both = Image.new('RGB', (W, H), 'white')
    both.paste(ref)
    both.paste(Image.alpha_composite(Image.new('RGBA', (W, H), (255, 255, 255, 0)), tpl), (0, 0), tpl)
    prev.paste(both, (0, r * H))
prev.resize((W // 2, H * 2)).save('pose_refs_preview.png')
print('done')
