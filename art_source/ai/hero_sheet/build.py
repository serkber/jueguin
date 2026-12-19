# Builds the yellow-jacket hero's spritesheet for the asset catalog from the final frames of every animation made in
# art_source/ai (idle, walk, run, strike, pickaxe, dig, hold): public/library/jueguin/characters/hero/hero.png + its
# sidecar hero.json (what each row is; the catalog reads spritesheet.cell_size / columns / rows from it).
# Every cell is 72x72 with the feet at (36, 61): the 72 px frames are used as they are, the 48 px ones (walk, run, idle)
# are padded 12 px on each side and 20 px above, which puts their (24, 41) feet on the same spot.
# Rows go per animation and direction in the engine's order (down = south, up = north, left = west, right = east).
# Usage: python art_source/ai/hero_sheet/build.py   (from the repo root)
import json, os
import numpy as np
from PIL import Image

AI = 'art_source/ai'
OUT = 'public/library/jueguin/characters/hero'
CELL, COLS = 72, 8
FOOT = (36, 61)
DIRS = (('down', 'south'), ('up', 'north'), ('left', 'west'), ('right', 'east'))


def frames(pattern, view, n=8):
    return [Image.open(pattern.format(v=view, i=i)).convert('RGBA') for i in range(1, n + 1)]


def pad48(im):
    c = Image.new('RGBA', (CELL, CELL)); c.alpha_composite(im, (12, 20)); return c


def stand(path):
    """A loose standing sprite: shoes' bottom row on FOOT[1], their centre on FOOT[0]."""
    im = Image.open(path).convert('RGBA'); a = np.array(im)[..., 3] > 0
    ys, xs = np.nonzero(a); bot = ys.max(); fx = xs[ys >= bot - 3].mean()
    c = Image.new('RGBA', (CELL, CELL)); c.alpha_composite(im, (int(round(FOOT[0] - fx)), FOOT[1] - bot)); return c


# (name, description, loop, timing, {view: [frames]})
WALK_MS, RUN_MS = 125, 90
STRIKE_MS = [160, 110, 110, 120, 220, 70, 240, 140]
DIG_MS = [200, 120, 170, 190, 160, 260, 140, 200]
anims = [
    ('walk', 'Walk cycle, 8 frames (frame 1: left foot lands in front).', True, WALK_MS,
     {v: [pad48(f) for f in frames(f'{AI}/walk/v2/result_{{v}}_1k_tpl/out_{{v}}/walk_{{v}}_{{i:02d}}.png', v)] for _, v in DIRS}),
    ('run', 'Run cycle, 8 frames; 4 and 8 are the flight (both feet off the ground, 1-3 px up).', True, RUN_MS,
     {v: [pad48(f) for f in frames(f'{AI}/run/v2/result_{{v}}/out_{{v}}/run_{{v}}_{{i:02d}}.png', v)] for _, v in DIRS}),
    ('strike', 'Two-handed overhead strike with EMPTY hands (draw any tool on top), one stroke back to the start pose.', False, STRIKE_MS,
     {v: frames(f'{AI}/pickaxe/v4/result_{{v}}_notool/out_{{v}}/strike_{{v}}_{{i:02d}}.png', v) for _, v in DIRS}),
    ('pickaxe', 'The same strike holding a pickaxe (the north view has a poor pickaxe).', False, STRIKE_MS,
     {v: frames(f'{AI}/pickaxe/v4/result_{{v}}_p6/out_{{v}}/pickaxe_{{v}}_{{i:02d}}.png', v) for _, v in DIRS}),
    ('dig', 'One shovel dig with EMPTY hands (draw the shovel on top): push in, pry the earth out, back to the start pose.', False, DIG_MS,
     {v: frames(f'{AI}/shovel/v1/result_{{v}}_video/out_{{v}}/dig_{{v}}_{{i:02d}}.png', v) for _, v in DIRS}),
]

rows, meta_rows, animations = [], [], []
# row 0: idle, one column per direction
rows.append([stand(f'{AI}/walk/v2/sprites/char_{v}.png') for _, v in DIRS])
meta_rows.append({'row': 0, 'type': 'rotations', 'animation': 'idle', 'frame_count': 4, 'directions': [d for d, _ in DIRS]})
animations.append({'name': 'idle', 'description': 'Standing still, one frame per direction (columns: down, up, left, right).',
                   'row': 0, 'columns': {d: i for i, (d, _) in enumerate(DIRS)}, 'frames': 1})
for name, desc, loop, ms, by_view in anims:
    first = len(rows)
    for d, v in DIRS:
        meta_rows.append({'row': len(rows), 'type': 'animation', 'animation': name, 'direction': d, 'view': v, 'frame_count': len(by_view[v])})
        rows.append(by_view[v])
    animations.append({'name': name, 'description': desc, 'rows': {d: first + i for i, (d, _) in enumerate(DIRS)},
                       'frames': 8, 'loop': loop, **({'frameMs': ms} if isinstance(ms, int) else {'frameDurationsMs': ms})})
# last row: hold (static, arms up holding something big overhead)
rows.append([Image.open(f'{AI}/hold/v1/result/out/hold_{v}_a.png').convert('RGBA') for _, v in DIRS])
meta_rows.append({'row': len(rows) - 1, 'type': 'rotations', 'animation': 'hold', 'frame_count': 4, 'directions': [d for d, _ in DIRS]})
animations.append({'name': 'hold', 'description': 'Static pose, both arms up with empty hands as if carrying a big box overhead '
                   '(draw the carried object on top). One frame per direction (columns: down, up, left, right).',
                   'row': len(rows) - 1, 'columns': {d: i for i, (d, _) in enumerate(DIRS)}, 'frames': 1})

sheet = Image.new('RGBA', (COLS * CELL, len(rows) * CELL))
for r, fs in enumerate(rows):
    for c, f in enumerate(fs):
        assert f.size == (CELL, CELL), f.size
        sheet.alpha_composite(f, (c * CELL, r * CELL))
os.makedirs(OUT, exist_ok=True)
sheet.save(f'{OUT}/hero.png', optimize=True)
meta = {
    'character': {
        'name': 'Hero', 'description': 'Yellow-jacket hero: open grey shirt with yellow lining, white tee, dark blue jeans, black shoes, messy brown hair.',
        'view': 'top-down RPG, 4 directions', 'west': 'the left (west) rows of run, strike, pickaxe and dig are the right (east) frames mirrored; walk, idle and hold have their own west frames',
        'source': 'art_source/ai (walk/v2, run/v2, pickaxe/v4, shovel/v1, hold/v1); Scenario Nano Banana 3 + local clean-up',
    },
    'spritesheet': {
        'path': 'hero.png', 'cell_size': {'width': CELL, 'height': CELL}, 'sheet_size': {'width': sheet.width, 'height': sheet.height},
        'columns': COLS, 'pivot': {'x': FOOT[0], 'y': FOOT[1], 'note': 'bottom of the shoes, same spot in every cell'},
        'foot_offset': CELL - 1 - FOOT[1], 'directions_order': [d for d, _ in DIRS], 'rows': meta_rows,
    },
    'animations': animations,
}
with open(f'{OUT}/hero.json', 'w', encoding='utf-8') as fh:
    json.dump(meta, fh, indent=2)
print('sheet', sheet.size, 'rows', len(rows))
