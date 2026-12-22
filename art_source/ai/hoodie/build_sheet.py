# Engine sheet of the hoodie character: public/library/jueguin/characters/hoodie/hoodie.png + hoodie.json (native
# jueguin-sprite format, src/spriteAnimations.ts). 48x48 cells, feet at (24, 41) like process.py; rows: idle (one row,
# down / up / left / right), walk down / up / left / right, run down / up / left / right (8 frames each).
# Idle = the user's sprites (src/<view>.png), anchored like process.py (lowest row on 41, torso centred on x = 24);
# left idle and the left walk / run are the right ones mirrored (mirror_view.py).
# Usage: python build_sheet.py
import json, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', '..', 'public', 'library', 'jueguin', 'characters', 'hoodie')
C, FX, FY = 48, 24, 41
DIRS = (('down', 'south'), ('up', 'north'), ('left', 'west'), ('right', 'east'))


def idle(view):
    a = np.array(Image.open(os.path.join(HERE, 'src', f'{view}.png')).convert('RGBA'))
    m = a[..., 3] > 128
    ys, _ = np.nonzero(m); bot = ys.max()
    _, fx = np.nonzero(m[max(0, bot - 24):max(1, bot - 10), :])  # torso rows, as process.py
    dx, dy = int(round(FX - fx.mean())), FY - bot
    out = Image.new('RGBA', (C, C)); out.alpha_composite(Image.fromarray(a), (dx, dy))
    return out


def mirror(im):
    a = np.array(im); m = np.zeros_like(a); m[:, 1:] = a[:, :0:-1]  # x -> C - x, like mirror_view.py
    return Image.fromarray(m)


idles = {'down': idle('south'), 'up': idle('north'), 'right': idle('east')}
idles['left'] = mirror(idles['right'])
sheet = Image.new('RGBA', (C * 8, C * 9))
for i, (d, _) in enumerate(DIRS):
    sheet.alpha_composite(idles[d], (i * C, 0))
anims = [{'name': 'idle', 'loop': False, 'frameMs': 0,
          'directions': {d: {'x': i * C, 'y': 0, 'frames': 1} for i, (d, _) in enumerate(DIRS)}}]
for k, (anim, ms) in enumerate((('walk', 125), ('run', 90))):
    dirs = {}
    for i, (d, view) in enumerate(DIRS):
        y = C * (1 + 4 * k + i)
        strip = Image.open(os.path.join(HERE, anim, f'result_{view}', f'out_{view}', f'{anim}_{view}_sheet.png')).convert('RGBA')
        assert strip.size == (C * 8, C), strip.size
        sheet.alpha_composite(strip, (0, y))
        dirs[d] = {'x': 0, 'y': y, 'frames': 8}
    anims.append({'name': anim, 'loop': True, 'frameMs': ms, 'directions': dirs})
os.makedirs(OUT, exist_ok=True)
sheet.save(os.path.join(OUT, 'hoodie.png'))
data = {
    'format': 'jueguin-sprite', 'version': 1, 'image': 'hoodie.png',
    'cell': {'w': C, 'h': C}, 'pivot': {'x': FX, 'y': FY}, 'animations': anims,
    'meta': {
        'name': 'Hoodie',
        'description': 'Baggy olive green hoodie (hood down), messy black hair with long bangs, grey-blue ripped jeans, dark brown boots.',
        'mirrored': 'the left rows are the right frames mirrored',
        'source': 'art_source/ai/hoodie (walk / run: Scenario Nano Banana 3 from the walk / run mannequin poses with coloured limbs + local clean-up)',
        'animations': {
            'idle': 'Standing still (the original sprites).',
            'walk': 'Walk cycle, 8 frames (frame 1: left foot lands in front).',
            'run': 'Run cycle, 8 frames; 4 and 8 are the flight (both feet off the ground).',
        },
    },
}
txt = json.dumps(data, indent=2)
# one line per direction, like the other sheets
import re
txt = re.sub(r'\{\s+"x": (\d+),\s+"y": (\d+),\s+"frames": (\d+)\s+\}', r'{ "x": \1, "y": \2, "frames": \3 }', txt)
txt = re.sub(r'\{\s+"(w|x)": (\d+),\s+"(h|y)": (\d+)\s+\}', r'{ "\1": \2, "\3": \4 }', txt)
open(os.path.join(OUT, 'hoodie.json'), 'w', encoding='utf-8').write(txt + '\n')
print('done', sheet.size, os.path.getsize(os.path.join(OUT, 'hoodie.png')))
