# Adds the throw (result_<view>/out_<view>/throw_<view>_sheet.png, 4 frames of 72x72, feet on the pivot (36, 61)) to the
# hero's actions sheet: 4 new rows under the last one (down = south, up = north, left = west, right = east), the
# `throw` animation in hero_actions.json (native jueguin-sprite format, inserted after the last animation) and the
# catalog entry's size. Refuses to run twice (an existing `throw` animation).
# Usage: python add_to_actions.py
import json, os
from PIL import Image

DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(DIR, '../../../..'))
HERO = os.path.join(ROOT, 'public/library/jueguin/characters/hero')
PNG, JSON_ = os.path.join(HERO, 'hero_actions.png'), os.path.join(HERO, 'hero_actions.json')
CATALOG = os.path.join(ROOT, 'public/library/catalog.json')
ROWS = [('down', 'south'), ('up', 'north'), ('left', 'west'), ('right', 'east')]
FRAME_MS = [300, 220, 120, 400]
C = 72

data = json.load(open(JSON_, encoding='utf-8'))
assert not any(a['name'] == 'throw' for a in data['animations']), 'hero_actions.json already has a throw animation'
sheet = Image.open(PNG).convert('RGBA')
y0 = sheet.height
out = Image.new('RGBA', (sheet.width, y0 + C * len(ROWS)), (0, 0, 0, 0))
out.paste(sheet, (0, 0))
dirs = {}
for r, (d, view) in enumerate(ROWS):
    strip = Image.open(os.path.join(DIR, f'result_{view}', f'out_{view}', f'throw_{view}_sheet.png')).convert('RGBA')
    assert strip.size == (C * len(FRAME_MS), C), strip.size
    out.paste(strip, (0, y0 + r * C))
    dirs[d] = {'x': 0, 'y': y0 + r * C, 'frames': len(FRAME_MS)}
out.save(PNG)

# The animation as text after the last one, in the file's own layout (one line per strip); the rest stays as it is
strips = ',\n'.join(f'        "{d}": {{ "x": 0, "y": {v["y"]}, "frames": {v["frames"]} }}' for d, v in dirs.items())
block = (',\n    {\n      "name": "throw",\n      "loop": false,\n'
         f'      "frameMs": {json.dumps(FRAME_MS)},\n      "directions": {{\n{strips}\n      }}\n    }}')
text = open(JSON_, encoding='utf-8').read()
end = text.index('\n  ],\n  "meta"')
text = text[:end] + block + text[end:]
text = text.replace('"hold": "Static pose,', '"throw": "Two-handed overhead throw with EMPTY hands (the game draws the carried object): '
                    'hold, wind-up behind the head, release forward, follow-through. Left = right mirrored.",\n      "hold": "Static pose,', 1)
json.loads(text)
open(JSON_, 'w', encoding='utf-8', newline='\n').write(text)

# Catalog entry: the sheet's new size and grid rows
cat = open(CATALOG, encoding='utf-8').read()
i = cat.index('"id": "jueguin/characters/hero/hero_actions.png"')
j = cat.index('\n    }', i)
entry = cat[i:j]
rows = out.height // C
entry2 = (entry.replace(entry[entry.index('"height":'):entry.index(',', entry.index('"height":'))], f'"height": {out.height}')
          .replace(entry[entry.index('"sizeBytes":'):entry.index(',', entry.index('"sizeBytes":'))], f'"sizeBytes": {os.path.getsize(PNG)}')
          .replace(entry[entry.index('"rows":'):entry.index(',', entry.index('"rows":'))], f'"rows": {rows}')
          .replace(entry[entry.index('"layout":'):entry.index('\n', entry.index('"layout":'))], f'"layout": "{out.width // C}x{rows} ({C}x{C})"'))
cat = cat[:i] + entry2 + cat[j:]
json.loads(cat)
open(CATALOG, 'w', encoding='utf-8', newline='').write(cat)
print('sheet', out.size, 'throw rows at y', y0)
