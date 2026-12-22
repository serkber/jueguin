// Generic sprite animation data: a spritesheet holds N named animations, each drawn for one or more facing
// directions. It lives in a sidecar JSON next to the image (`<image name>.json`, e.g. public/library/jueguin/
// characters/hero/hero.json for hero.png), read by the Sprite editor (sprites.html, src/spriteEditor.ts).
//
// Native format ("jueguin-sprite", version 1):
//   {
//     "format": "jueguin-sprite", "version": 1, "image": "hero.png",
//     "cell": { "w": 72, "h": 72 },          // default frame size
//     "pivot": { "x": 36, "y": 61 },         // optional: the feet inside a frame
//     "animations": [
//       { "name": "walk", "loop": true, "frameMs": 125,           // or "frameMs": [ms per frame]
//         "directions": { "down": { "x": 0, "y": 72, "frames": 8 }, "up": { ... }, "left": { ... }, "right": { ... } } }
//     ],
//     "meta": { ... }                        // free text (description, source), kept as is
//   }
// A strip starts at (x, y) px and its frames go across (axis "row", default) or down (axis "col"); "w" / "h" override
// the cell size for that strip. "layers" (optional): other images of the strip's size drawn on top of it, e.g. a
// pickaxe painted over the hero's dig frames (`[{ "name": "pickaxe", "image": "/library/.../hero_dig_down_pickaxe.png" }]`;
// the Sprite editor's Layers; the game draws them over the entity's frame, in this order).
// "anchors" (optional): named points per frame, frame-local px (the pixel's top-left corner), e.g. where the head goes
// on a body strip (`"anchors": { "head": [[24, 21], [24, 22], null, ...] }`; a frame without its own point (null, or
// past the end of the list) holds the previous frame's). Anchor names: `head` on a body (torso, legs, actions) strip:
// where the neck of the head sprite goes; `neck` on a head strip: the neck in the head's own frame. The game draws
// a separate head sheet there (`sprite.parts.head`, src/animator.ts); the Sprite editor's Anchor tool edits them.
//
// Also read: the PixelLab-style export (`spritesheet.cell_size` + `spritesheet.rows[]` of `type: "rotations"` /
// `type: "animation"` rows, e.g. public/library/custom/animals/boar/boar.json), turned into the same model.

/** Facing direction of an animation strip ('none': the animation has no direction, e.g. a torch). */
export type SpriteDir = 'down' | 'up' | 'left' | 'right' | 'down-left' | 'down-right' | 'up-left' | 'up-right' | 'none';

export const SPRITE_DIRS: readonly SpriteDir[] = ['down', 'up', 'left', 'right', 'down-left', 'down-right', 'up-left', 'up-right', 'none'];

/** Compass names some exports use. */
const DIR_ALIASES: Record<string, SpriteDir> = {
  south: 'down', north: 'up', west: 'left', east: 'right',
  'south-west': 'down-left', 'south-east': 'down-right', 'north-west': 'up-left', 'north-east': 'up-right',
  southwest: 'down-left', southeast: 'down-right', northwest: 'up-left', northeast: 'up-right',
};

export interface SpriteStrip {
  /** Top-left of the first frame, px. */
  x: number;
  y: number;
  /** Frame size, px (the sheet's cell size unless the strip overrides it). */
  w: number;
  h: number;
  frames: number;
  /** Frames go across (`row`) or down (`col`). */
  axis: 'row' | 'col';
  /** Images of the strip's size drawn on top of it (the Sprite editor's Layers, bottom first). */
  layers?: SpriteLayerLink[];
  /** Named points per frame (frame-local px), e.g. `head`; a missing / null entry holds the previous frame's. */
  anchors?: Record<string, (AnchorPoint | null)[]>;
}

/** A point inside a frame, px from its top-left corner. */
export interface AnchorPoint {
  x: number;
  y: number;
}

/** Where a body strip's frames put the head sprite's neck. */
export const HEAD_ANCHOR = 'head';
/** Where a head strip's frames have the neck. */
export const NECK_ANCHOR = 'neck';

/** Anchor `name` of frame `i` of a strip: its own point, else the closest earlier frame's, else the first one set. */
export function stripAnchor(strip: SpriteStrip, name: string, i: number): AnchorPoint | null {
  const list = strip.anchors?.[name];
  if (!list?.length) return null;
  for (let k = Math.min(i, list.length - 1); k >= 0; k--) if (list[k]) return list[k];
  return list.find((p) => !!p) ?? null;
}

/** A layer of a strip: another spritesheet image, exactly the strip's size, frame (0, 0) on the strip's first frame. */
export interface SpriteLayerLink {
  name: string;
  /** Image URL (root path, e.g. /library/jueguin/characters/hero/hero_dig_down_pickaxe.png). */
  image: string;
}

export interface SpriteAnimation {
  name: string;
  loop: boolean;
  /** Duration of each frame, ms (one value for all, or one per frame). */
  frameMs: number | number[];
  directions: Partial<Record<SpriteDir, SpriteStrip>>;
}

export interface SpriteSheetData {
  image: string;
  cell: { w: number; h: number };
  pivot?: { x: number; y: number };
  animations: SpriteAnimation[];
  meta?: Record<string, unknown>;
  /** Where it was read from: the native format, or an export turned into it. */
  source: 'native' | 'pixellab';
}

/** One (animation, direction) strip, flattened (what the Sprite editor outlines and selects). */
export interface SpriteClip {
  anim: SpriteAnimation;
  dir: SpriteDir;
  strip: SpriteStrip;
}

export const DEFAULT_FRAME_MS = 100;

/** Sidecar JSON URL of a spritesheet image (`.../hero.png` -> `.../hero.json`). */
export function spriteDataUrl(imageUrl: string): string {
  return imageUrl.replace(/\.[^./]+$/, '') + '.json';
}

export function parseSpriteDir(v: unknown): SpriteDir | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if ((SPRITE_DIRS as readonly string[]).includes(s)) return s as SpriteDir;
  return DIR_ALIASES[s] ?? null;
}

/** Rect of frame `i` of a strip, px. */
export function frameRect(strip: SpriteStrip, i: number): { x: number; y: number; w: number; h: number } {
  return strip.axis === 'col'
    ? { x: strip.x, y: strip.y + i * strip.h, w: strip.w, h: strip.h }
    : { x: strip.x + i * strip.w, y: strip.y, w: strip.w, h: strip.h };
}

/** The whole strip's rect, px. */
export function stripRect(strip: SpriteStrip): { x: number; y: number; w: number; h: number } {
  return strip.axis === 'col'
    ? { x: strip.x, y: strip.y, w: strip.w, h: strip.h * strip.frames }
    : { x: strip.x, y: strip.y, w: strip.w * strip.frames, h: strip.h };
}

/** Duration of frame `i`, ms. */
export function frameDuration(anim: SpriteAnimation, i: number): number {
  const ms = Array.isArray(anim.frameMs) ? anim.frameMs[i] ?? anim.frameMs.at(-1) : anim.frameMs;
  return ms && ms > 0 ? ms : DEFAULT_FRAME_MS;
}

/** Every (animation, direction) strip in file order. */
export function spriteClips(data: SpriteSheetData): SpriteClip[] {
  const out: SpriteClip[] = [];
  for (const anim of data.animations) {
    for (const dir of SPRITE_DIRS) {
      const strip = anim.directions[dir];
      if (strip) out.push({ anim, dir, strip });
    }
  }
  return out;
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

function parseFrameMs(v: unknown): number | number[] {
  if (Array.isArray(v)) {
    const list = v.map((x) => Math.max(1, Math.round(num(x, DEFAULT_FRAME_MS))));
    return list.length ? list : DEFAULT_FRAME_MS;
  }
  return Math.max(0, Math.round(num(v, DEFAULT_FRAME_MS)));
}

function parseLayers(v: unknown): SpriteLayerLink[] {
  if (!Array.isArray(v)) return [];
  const out: SpriteLayerLink[] = [];
  for (const l of v) {
    const lj = obj(l);
    if (!lj || typeof lj.image !== 'string' || !lj.image.trim()) continue;
    const image = lj.image.trim();
    const name = typeof lj.name === 'string' && lj.name.trim() ? lj.name.trim() : image.split('/').pop()!.replace(/\.[^.]+$/, '');
    out.push({ name, image });
  }
  return out;
}

function parseAnchors(v: unknown): Record<string, (AnchorPoint | null)[]> | null {
  const j = obj(v);
  if (!j) return null;
  const out: Record<string, (AnchorPoint | null)[]> = {};
  for (const [name, list] of Object.entries(j)) {
    if (!Array.isArray(list)) continue;
    const pts = list.map((p) => {
      if (Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
        return { x: Math.round(p[0] as number), y: Math.round(p[1] as number) };
      }
      const pj = obj(p);
      return pj && Number.isFinite(pj.x) && Number.isFinite(pj.y) ? { x: Math.round(pj.x as number), y: Math.round(pj.y as number) } : null;
    });
    if (pts.some((p) => !!p)) out[name] = pts;
  }
  return Object.keys(out).length ? out : null;
}

function parseNative(json: Record<string, unknown>, imageName: string): SpriteSheetData {
  const cellJ = obj(json.cell);
  const cell = { w: Math.max(1, Math.round(num(cellJ?.w, 16))), h: Math.max(1, Math.round(num(cellJ?.h, 16))) };
  const pivotJ = obj(json.pivot);
  const animations: SpriteAnimation[] = [];
  for (const a of Array.isArray(json.animations) ? json.animations : []) {
    const aj = obj(a);
    if (!aj) continue;
    const directions: Partial<Record<SpriteDir, SpriteStrip>> = {};
    const dirsJ = obj(aj.directions) ?? {};
    for (const [key, s] of Object.entries(dirsJ)) {
      const dir = parseSpriteDir(key);
      const sj = obj(s);
      if (!dir || !sj) continue;
      directions[dir] = {
        x: Math.round(num(sj.x, 0)),
        y: Math.round(num(sj.y, 0)),
        w: Math.max(1, Math.round(num(sj.w, cell.w))),
        h: Math.max(1, Math.round(num(sj.h, cell.h))),
        frames: Math.max(1, Math.round(num(sj.frames, 1))),
        axis: sj.axis === 'col' ? 'col' : 'row',
      };
      const layers = parseLayers(sj.layers);
      if (layers.length) directions[dir]!.layers = layers;
      const anchors = parseAnchors(sj.anchors);
      if (anchors) directions[dir]!.anchors = anchors;
    }
    animations.push({
      name: typeof aj.name === 'string' && aj.name.trim() ? aj.name.trim() : `anim${animations.length + 1}`,
      loop: aj.loop !== false,
      frameMs: parseFrameMs(aj.frameMs),
      directions,
    });
  }
  return {
    image: typeof json.image === 'string' ? json.image : imageName,
    cell,
    pivot: pivotJ ? { x: num(pivotJ.x, 0), y: num(pivotJ.y, 0) } : undefined,
    animations,
    meta: obj(json.meta) ?? undefined,
    source: 'native',
  };
}

/** PixelLab-style export: `spritesheet.cell_size` + `spritesheet.rows[]`. */
function parsePixelLab(json: Record<string, unknown>, imageName: string): SpriteSheetData {
  const sheet = obj(json.spritesheet) ?? {};
  const cs = obj(sheet.cell_size);
  const cell = { w: Math.max(1, Math.round(num(cs?.width, 16))), h: Math.max(1, Math.round(num(cs?.height, 16))) };
  const byName = new Map<string, SpriteAnimation>();
  const animFor = (name: string, loop: boolean) => {
    let a = byName.get(name);
    if (!a) {
      a = { name, loop, frameMs: DEFAULT_FRAME_MS, directions: {} };
      byName.set(name, a);
    }
    return a;
  };
  for (const r of Array.isArray(sheet.rows) ? sheet.rows : []) {
    const rj = obj(r);
    if (!rj) continue;
    const row = Math.round(num(rj.row, 0));
    const y = row * cell.h;
    if (rj.type === 'rotations' && Array.isArray(rj.directions)) {
      // One standing frame per direction, one per column
      const a = animFor(typeof rj.animation === 'string' ? rj.animation : 'idle', false);
      rj.directions.forEach((d, col) => {
        const dir = parseSpriteDir(d);
        if (dir) a.directions[dir] = { x: col * cell.w, y, w: cell.w, h: cell.h, frames: 1, axis: 'row' };
      });
    } else {
      const name = typeof rj.animation === 'string' && rj.animation.trim() ? rj.animation.trim().toLowerCase() : `row${row}`;
      const dir = parseSpriteDir(rj.direction) ?? 'none';
      animFor(name, true).directions[dir] = {
        x: 0, y, w: cell.w, h: cell.h, frames: Math.max(1, Math.round(num(rj.frame_count, 1))), axis: 'row',
      };
    }
  }
  const pathName = typeof sheet.path === 'string' ? sheet.path : imageName;
  return { image: imageName || pathName, cell, animations: [...byName.values()], source: 'pixellab' };
}

/** Reads a sidecar JSON in any supported format; null when it isn't one. */
export function parseSpriteSheetData(json: unknown, imageName = ''): SpriteSheetData | null {
  const j = obj(json);
  if (!j) return null;
  if (j.format === 'jueguin-sprite' || Array.isArray(j.animations) && j.cell) return parseNative(j, imageName);
  if (obj(j.spritesheet)) return parsePixelLab(j, imageName);
  return null;
}

/** The native file content of a sheet (what the Sprite editor will save). */
export function serializeSpriteSheetData(data: SpriteSheetData): Record<string, unknown> {
  return {
    format: 'jueguin-sprite',
    version: 1,
    image: data.image,
    cell: { ...data.cell },
    ...(data.pivot ? { pivot: { ...data.pivot } } : {}),
    animations: data.animations.map((a) => ({
      name: a.name,
      loop: a.loop,
      frameMs: Array.isArray(a.frameMs) ? [...a.frameMs] : a.frameMs,
      directions: Object.fromEntries(SPRITE_DIRS.filter((d) => a.directions[d]).map((d) => {
        const s = a.directions[d]!;
        return [d, {
          x: s.x, y: s.y, frames: s.frames,
          ...(s.w !== data.cell.w ? { w: s.w } : {}),
          ...(s.h !== data.cell.h ? { h: s.h } : {}),
          ...(s.axis === 'col' ? { axis: 'col' } : {}),
          ...(s.layers?.length ? { layers: s.layers.map((l) => ({ name: l.name, image: l.image })) } : {}),
          ...(s.anchors && Object.keys(s.anchors).length ? { anchors: serializeAnchors(s.anchors, s.frames) } : {}),
        }];
      })),
    })),
    ...(data.meta ? { meta: data.meta } : {}),
  };
}

/** Anchors as written to the file: `[x, y]` or null per frame, the list cut after the strip's last frame and after
 *  its last point. */
function serializeAnchors(a: Record<string, (AnchorPoint | null)[]>, frames: number): Record<string, ([number, number] | null)[]> {
  const out: Record<string, ([number, number] | null)[]> = {};
  for (const [name, list] of Object.entries(a)) {
    const pts = list.slice(0, frames).map((p) => (p ? [p.x, p.y] as [number, number] : null));
    while (pts.length && !pts.at(-1)) pts.pop();
    if (pts.length) out[name] = pts;
  }
  return out;
}

/** Loads the sidecar JSON of a spritesheet image: null when there is none (404) or it isn't a known format. */
export async function loadSpriteSheetData(imageUrl: string): Promise<SpriteSheetData | null> {
  const resp = await fetch(spriteDataUrl(imageUrl), { cache: 'no-store' });
  if (!resp.ok) return null;
  let json: unknown;
  try {
    json = await resp.json();
  } catch {
    return null;
  }
  return parseSpriteSheetData(json, imageUrl.split('/').pop() ?? '');
}
