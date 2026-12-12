"""
Builds the terrain (autotile) description of a ground tileset: public/data/tilesets/<name>.json.

The Ninja Adventure floor tileset (tileset_floor.png, 16 px tiles, 22 x 26) is made of blocks of 11 x 6 tiles. Each
block is one terrain pair: an "outer" terrain (e.g. grass) with patches of an "inner" one (e.g. dirt) drawn over it,
with every combination of the 4 tile corners. Between the blocks, rows 6, 13 and 20 hold "leaf" pieces: a grass
edge spilling over another terrain (only a vertical edge and two bottom corners per combination).

Every usable tile is described by the terrain at each of its 4 corners (TL, TR, BL, BR): a corner-based Wang set.
A map stored as terrain per tile corner then picks, for every cell, a tile whose 4 corners match; when several do
(fill variants, alternative pieces), the editor lets the user cycle through them.

Classification is by palette: the exact colors of each terrain's plain fill tiles. A 4 x 4 px sample at each corner
decides its terrain. Tiles whose edge middles disagree with the corners they sit between (1-wide strips, ends,
isolated dots) are left out: a corner set can't use them. Terrains with identical palettes are the same terrain
(the light sand of the orange and the pink sand blocks).

Run from the repository root (standard library only):
    python tools/build-tileset-terrains.py
"""

import json
import os
import struct
import zlib

TILESET = 'public/library/ninja-world/map/tileset_floor.png'
IMAGE_URL = '/library/ninja-world/map/tileset_floor.png'
OUT = 'public/data/tilesets/tileset_floor.json'
T = 16
BLOCK_W = 11

# Terrain blocks: origin (col, row), row of the plain outer fills, and the two terrains (id, name).
BLOCKS = [
    {'col': 0, 'row': 0, 'fillRow': 5, 'outer': ('sand', 'Sand'), 'inner': ('sand-light', 'Light sand')},
    {'col': 11, 'row': 0, 'fillRow': 5, 'outer': ('sand-pink', 'Pink sand'), 'inner': ('sand-light', 'Light sand')},
    {'col': 0, 'row': 7, 'fillRow': 12, 'outer': ('grass-light', 'Light grass'), 'inner': ('dirt-red', 'Red dirt')},
    {'col': 11, 'row': 7, 'fillRow': 12, 'outer': ('grass', 'Grass'), 'inner': ('dirt', 'Dirt')},
    {'col': 0, 'row': 14, 'fillRow': 19, 'outer': ('snow-shade', 'Shaded snow'), 'inner': ('snow', 'Snow')},
    {'col': 11, 'row': 14, 'fillRow': 19, 'outer': ('mud-dry', 'Dry mud'), 'inner': ('mud', 'Mud')},
]
# Rows of leaf pieces (grass edges over other terrains), and the columns they use
LEAF_ROWS = [6, 13, 20]
LEAF_COLS = list(range(0, 6)) + list(range(11, 17))
# Leaf blobs kept: only the greener terrain drawn over the other (see the leaf loop in main()).
GREEN_RANK = {'grass': 2, 'grass-light': 1}
# Ids used by older versions of this file
ALIASES = {'sand-pink-light': 'sand-light'}


def transformed(corners, flip='', rot=0):
    """
    Corner terrains (TL, TR, BL, BR) of a tile drawn mirrored ('h' left-right, 'v' top-bottom, 'hv'), then rotated
    `rot` quarter turns clockwise (the engine draws it in that order too).
    """
    tl, tr, bl, br = corners
    if 'h' in flip:
        tl, tr, bl, br = tr, tl, br, bl
    if 'v' in flip:
        tl, tr, bl, br = bl, br, tl, tr
    for _ in range(rot % 4):
        tl, tr, bl, br = bl, tl, br, tr
    return [tl, tr, bl, br]


def read_png(path):
    data = open(path, 'rb').read()
    pos, idat = 8, b''
    while pos < len(data):
        ln = struct.unpack('>I', data[pos:pos + 4])[0]
        kind, chunk = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if kind == b'IHDR':
            w, h, depth, ctype = struct.unpack('>IIBB', chunk[:10])
        elif kind == b'IDAT':
            idat += chunk
    assert depth == 8 and ctype == 6, 'expected an 8-bit RGBA PNG'
    raw, bpp = zlib.decompress(idat), 4
    stride, rows, prev, i = w * bpp, [], bytearray(w * bpp), 0
    for _ in range(h):
        f = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if f == 1:
                line[x] = (line[x] + a) & 255
            elif f == 2:
                line[x] = (line[x] + b) & 255
            elif f == 3:
                line[x] = (line[x] + ((a + b) >> 1)) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    px = [[tuple(r[x * 4:x * 4 + 4]) for x in range(w)] for r in rows]
    return w, h, px


def main():
    w, h, px = read_png(TILESET)
    cols, rows = w // T, h // T

    def pixels(tile, x0=0, y0=0, s=T):
        c, r = tile % cols, tile // cols
        return [px[r * T + y][c * T + x] for y in range(y0, y0 + s) for x in range(x0, x0 + s)]

    def opaque(tile):
        return any(p[3] >= 128 for p in pixels(tile))

    # --- Palettes: the exact colors of each terrain's plain fill ---
    palettes, names, plain_fill = {}, {}, {}
    for b in BLOCKS:
        c0, r0, fr = b['col'], b['row'], b['fillRow']
        inner_tile = (r0 + 1) * cols + c0 + 1  # center of the 3 x 3 blob
        outer_tiles = [fr * cols + c0 + k for k in range(5)]
        for (tid, name), tiles in ((b['inner'], [inner_tile]), (b['outer'], outer_tiles)):
            pal = set()
            for t in tiles:
                pal.update(pixels(t))
            palettes.setdefault(tid, set()).update(pal)
            names[tid] = name
            plain_fill.setdefault(tid, tiles[0])
    # Colors shared by two terrains decide nothing
    counts = {}
    for pal in palettes.values():
        for p in pal:
            counts[p] = counts.get(p, 0) + 1
    for tid in palettes:
        palettes[tid] = {p for p in palettes[tid] if counts[p] == 1}

    def terrain_of(tile, x0, y0, allowed):
        reg = [p for p in pixels(tile, x0, y0, 4) if p[3] >= 128]
        if not reg:
            return None
        best, best_n = None, 0
        for tid in allowed:
            n = sum(p in palettes[tid] for p in reg)
            if n > best_n:
                best, best_n = tid, n
        return best

    def classify(tile, allowed):
        """[TL, TR, BL, BR] terrain ids, or None if the tile can't be part of a corner set."""
        corners = [terrain_of(tile, 0, 0, allowed), terrain_of(tile, 12, 0, allowed),
                   terrain_of(tile, 0, 12, allowed), terrain_of(tile, 12, 12, allowed)]
        if any(c is None for c in corners):
            return None
        tl, tr, bl, br = corners
        if len(set(corners)) == 1:
            # A fill: (almost) no pixel of another terrain (rules out strips, ends, isolated dots)
            reg = pixels(tile)
            others = sum(1 for p in reg for tid in allowed if tid != tl and p in palettes[tid])
            return corners if others / len(reg) < 0.02 else None
        # Edge middles must agree with the corners they sit between
        for a, b, x, y in ((tl, tr, 6, 0), (bl, br, 6, 12), (tl, bl, 0, 6), (tr, br, 12, 6)):
            if a == b and terrain_of(tile, x, y, allowed) != a:
                return None
        return corners

    def plainness(tile, tid):
        reg = pixels(tile)
        return sum(p in palettes[tid] for p in reg) / len(reg)

    # --- Tiles ---
    primary, alternates, fills, leaves = [], [], [], []
    seen_codes = set()
    for b in BLOCKS:
        c0, r0 = b['col'], b['row']
        allowed = [b['outer'][0], b['inner'][0]]
        for r in range(r0, b['fillRow'] + 1):
            for c in range(c0, c0 + BLOCK_W):
                tile = r * cols + c
                if not opaque(tile):
                    continue
                corners = classify(tile, allowed)
                if corners is None:
                    continue
                if len(set(corners)) == 1:
                    fills.append({'tile': tile, 'corners': corners, 'weight': 8 if plainness(tile, corners[0]) >= 0.97 else 1})
                    continue
                key = tuple(corners)
                entry = {'tile': tile, 'corners': corners, 'weight': 1}
                (alternates if key in seen_codes else primary).append(entry)
                seen_codes.add(key)
    all_terrains = list(palettes)
    for r in LEAF_ROWS:
        for c in LEAF_COLS:
            tile = r * cols + c
            if not opaque(tile):
                continue
            corners = classify(tile, all_terrains)
            if corners is None or len(set(corners)) != 2:
                continue
            # Each strip draws one terrain as a leafy blob over its background (the fill right above it). Sand and
            # light grass come in two styles (grass leaves over them, and them over grass); mixing styles breaks
            # the edges where they meet, so only keep pieces whose blob is the greener terrain, the style every
            # other terrain uses.
            # (the strips come in sets of 3 tiles; the last one has nothing above it, so read the set's first)
            background = classify((r - 1) * cols + c - (c % 11) % 3, all_terrains)
            if background is None or len(set(background)) != 1:
                continue
            blob = next(t for t in corners if t != background[0])
            if GREEN_RANK.get(blob, 0) <= GREEN_RANK.get(background[0], 0):
                continue
            leaves.append({'tile': tile, 'corners': corners, 'weight': 1})

    # Transformed copies ('flip' / 'rot' in the file): fills get a left-right mirror (more variety; dirt / mud grain
    # stays horizontal), leaf pieces every mirror and quarter turn, so the grass edges they draw on one side of
    # sand, snow and dry mud exist on every side. Mirrors come before turns, and all after the originals, so an
    # original (or the plainest copy) stays the default option wherever one fits.
    mirrored_fills = [dict(f, flip='h') for f in fills]
    mirrored_leaves = []
    have = {(t['tile'], tuple(t['corners'])) for t in leaves}
    for flip, rot in (('h', 0), ('v', 0), ('hv', 0), ('', 1), ('', 3), ('h', 1), ('h', 3)):
        for t in leaves:
            corners = transformed(t['corners'], flip, rot)
            if (t['tile'], tuple(corners)) in have:
                continue  # symmetric piece: the transform draws the same corners from the same tile
            have.add((t['tile'], tuple(corners)))
            entry = {'tile': t['tile'], 'corners': corners, 'weight': 1}
            if flip:
                entry['flip'] = flip
            if rot:
                entry['rot'] = rot
            mirrored_leaves.append(entry)

    # Every block must give all 14 mixed corner combinations of its pair
    for b in BLOCKS:
        o, i = b['outer'][0], b['inner'][0]
        have = {tuple(t['corners']) for t in primary if set(t['corners']) == {o, i}}
        assert len(have) == 14, f"{o}/{i}: only {len(have)} of 14 corner combinations"

    # Groups: terrains joined by complete blocks (the light sand joins both sand blocks)
    groups = []
    for b in BLOCKS:
        ids = [b['outer'][0], b['inner'][0]]
        joined = [g for g in groups if set(g) & set(ids)]
        merged = []
        for g in joined:
            groups.remove(g)
            merged += [t for t in g if t not in merged]
        merged += [t for t in ids if t not in merged]
        groups.append(merged)
    # (block order gives Sand / Light sand / Pink sand: the shared terrain sits between the two it joins)

    terrains = []
    for tid in names:
        pal = pixels(plain_fill[tid])
        avg = [round(sum(p[i] for p in pal) / len(pal)) for i in range(3)]
        terrains.append({'id': tid, 'name': names[tid], 'color': '#%02x%02x%02x' % tuple(avg), 'tile': plain_fill[tid]})

    doc = {
        'version': 2,
        'image': IMAGE_URL,
        'tileSize': T,
        'columns': cols,
        'rows': rows,
        'about': 'Corner-based autotile set. Each tile lists the terrain at its corners (TL, TR, BL, BR). The map keeps '
                 'terrain per tile corner and a cell uses a tile whose corners match; several matches are options '
                 '(first = default; uniform ones are picked by weight). "flip": draw the tile mirrored (h = left-right, '
                 'v = top-bottom, hv = both), then "rot" quarter turns clockwise. Groups list terrains that blend completely '
                 '(every corner combination exists); leaf pieces add a few grass edges over other terrains. '
                 'Generated by tools/build-tileset-terrains.py.',
        'aliases': ALIASES,
        'terrains': terrains,
        'groups': [{'name': ' / '.join(names[t] for t in g), 'terrains': g} for g in groups],
        'tiles': fills + primary + alternates + leaves + mirrored_fills + mirrored_leaves,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        # One tile per line keeps the file readable
        body = json.dumps({k: v for k, v in doc.items() if k != 'tiles'}, indent=2)[:-2]
        tiles = ',\n'.join('    ' + json.dumps(t) for t in doc['tiles'])
        f.write(f'{body},\n  "tiles": [\n{tiles}\n  ]\n}}\n')
    print(f'Wrote {OUT}: {len(terrains)} terrains, {len(groups)} groups, {len(fills)} fills, '
          f'{len(primary)} transitions, {len(alternates)} alternates, {len(leaves)} leaf pieces, '
          f'{len(mirrored_fills)} mirrored fills, {len(mirrored_leaves)} mirrored / rotated leaf pieces')


if __name__ == '__main__':
    main()
