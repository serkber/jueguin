# Builds the yellow-jacket hero's spritesheet for the asset catalog from the final frames of every animation made in
# art_source/ai (idle, walk, run, strike, dig, hold): public/library/jueguin/characters/hero/hero.png + its
# sidecar hero.json in the native sprite animation format of src/spriteAnimations.ts (named animations x directions).
# Every cell is 72x72 with the feet at (36, 61): the 72 px frames are used as they are, the 48 px ones (walk, run, idle)
# are padded 12 px on each side and 20 px above, which puts their (24, 41) feet on the same spot.
# Rows go per animation and direction in the engine's order (down = south, up = north, left = west, right = east).
# The pickaxe strike (pickaxe/v4/result_<view>_p6) is left out: only the empty-hand strike is in the sheet.
# WARNING: the sheet has been edited by hand in the Sprite editor since (walk, strike up): re-running this overwrites
# those edits. Rebuild into another file and copy over only the rows that must change.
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
    ('dig', 'One shovel dig with EMPTY hands (draw the shovel on top): push in, pry the earth out, back to the start pose.', False, DIG_MS,
     {v: frames(f'{AI}/shovel/v1/result_{{v}}_video/out_{{v}}/dig_{{v}}_{{i:02d}}.png', v) for _, v in DIRS}),
]

rows, animations = [], []


def per_dir(first_row, frames_per_dir, one_row=False):
    """Strips of one animation: one row per direction, or (one_row) one column per direction on a single row."""
    if one_row:
        return {d: {'x': i * CELL, 'y': first_row * CELL, 'frames': 1} for i, (d, _) in enumerate(DIRS)}
    return {d: {'x': 0, 'y': (first_row + i) * CELL, 'frames': frames_per_dir} for i, (d, _) in enumerate(DIRS)}


# row 0: idle, one column per direction
rows.append([stand(f'{AI}/walk/v2/sprites/char_{v}.png') for _, v in DIRS])
animations.append({'name': 'idle', 'loop': False, 'frameMs': 0, 'directions': per_dir(0, 1, one_row=True)})
for name, desc, loop, ms, by_view in anims:
    first = len(rows)
    for _, v in DIRS:
        rows.append(by_view[v])
    animations.append({'name': name, 'loop': loop, 'frameMs': ms, 'directions': per_dir(first, 8)})
# last row: hold (static, arms up holding something big overhead)
rows.append([Image.open(f'{AI}/hold/v1/result/out/hold_{v}_a.png').convert('RGBA') for _, v in DIRS])
animations.append({'name': 'hold', 'loop': False, 'frameMs': 0, 'directions': per_dir(len(rows) - 1, 1, one_row=True)})
notes = {'idle': 'Standing still.'}
notes.update({name: desc for name, desc, *_ in anims})
notes['hold'] = 'Static pose, both arms up with empty hands as if carrying a big box overhead (draw the carried object on top).'

sheet = Image.new('RGBA', (COLS * CELL, len(rows) * CELL))
for r, fs in enumerate(rows):
    for c, f in enumerate(fs):
        assert f.size == (CELL, CELL), f.size
        sheet.alpha_composite(f, (c * CELL, r * CELL))
os.makedirs(OUT, exist_ok=True)
sheet.save(f'{OUT}/hero.png', optimize=True)
# Native sprite animation format (src/spriteAnimations.ts)
meta = {
    'format': 'jueguin-sprite', 'version': 1, 'image': 'hero.png',
    'cell': {'w': CELL, 'h': CELL},
    'pivot': {'x': FOOT[0], 'y': FOOT[1]},
    'animations': animations,
    'meta': {
        'name': 'Hero', 'description': 'Yellow-jacket hero: open grey shirt with yellow lining, white tee, dark blue jeans, black shoes, messy brown hair.',
        'mirrored': 'the left rows of run, strike and dig are the right frames mirrored; walk, idle and hold have their own left frames',
        'source': 'art_source/ai (walk/v2, run/v2, pickaxe/v4 no-tool strike, shovel/v1, hold/v1); Scenario Nano Banana 3 + local clean-up',
        'animations': notes,
    },
}
with open(f'{OUT}/hero.json', 'w', encoding='utf-8') as fh:
    json.dump(meta, fh, indent=2)
print('sheet', sheet.size, 'rows', len(rows))
