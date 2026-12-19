# Static "arms up, holding something big overhead" pose of the yellow-jacket hero, all 4 views in ONE generation:
# template.png = Scenario 1K, 1344x756 at 6 px per sprite pixel, 4x2 cells of 56x63 (like ../../pickaxe/v4), the x6
# sprite standing in each cell, shoes' bottom on row 58, centred at x 28. Row 1: south, north, east, west; row 2 the
# same again (a second variant of every view from the same run, to pick from).
import numpy as np
from PIL import Image

S, W, H = 6, 1344, 756
CW, CH = W // 4, H // 2
FEET, FEET_X = 58, 28
VIEWS = ('south', 'north', 'east', 'west')
tpl = Image.new('RGBA', (W, H), (0, 0, 0, 0))
for r in range(2):
    for c, v in enumerate(VIEWS):
        spr = Image.open(f'sprites/char_{v}.png').convert('RGBA')
        a = np.array(spr)[..., 3] > 0
        ys, xs = np.nonzero(a)
        b = ys.max()
        fx = xs[ys >= b - 2].mean()
        big = spr.resize((spr.width * S, spr.height * S), Image.NEAREST)
        ox, oy = round(FEET_X - fx - 0.5), FEET - 1 - b
        tpl.alpha_composite(big, (c * CW + ox * S, r * CH + oy * S))
tpl.save('template.png')
print('ok')
