// Shared Entity Registry used by the game (VillageLevel) and the Scene editor's base entity Inspector.
// Stores spritesheet (albedo + normal), tile coordinates, shadow footprint, and sub-tile (8x8px) collision mask.
// Base entities live in public/data/entities.json, written by the Scene editor's Save (dev API).

import type { VolumeShape } from './spriteBatcher';
import {
  frameDuration,
  frameRect as sheetStripFrameRect,
  stripAnchor,
  type AnchorPoint,
  loadSpriteSheetData,
  type SpriteAnimation,
  type SpriteSheetData,
  type SpriteStrip,
} from './spriteAnimations';
import { cloneFogShadow, DEFAULT_FOG_SHADOW, normalizeFogShadow, type FogShadow } from './fog';
import {
  cloneBehaviours,
  makeDefaultBehaviour,
  normalizeBehaviours,
  type BehaviourType,
  type EntityBehaviour,
} from './behaviours';

export const ENTITY_TILE = 16;
export const ENTITY_SUBDIV = 2; // 2x2 sub-tiles (8x8px each) per 16x16px visual tile
export const ENTITY_CELL_PX = ENTITY_TILE / ENTITY_SUBDIV;

/** 'trigger': invisible game-logic markers (scene exits, spawn points, cutscene zones), drawn only in the editor. */
export type EntityCategory = 'building' | 'nature' | 'prop' | 'animal' | 'character' | 'decal' | 'trigger';

export type FacingDir = 'down' | 'left' | 'right' | 'up';

/**
 * Optional animated-sprite description for entities whose albedo is a character-style spritesheet
 * (e.g. animals). When present, the game renders frames of `frameW x frameH` instead of the static
 * col/row/w/h tile rect (which is still the still frame masks and lights are authored on).
 */
export interface EntitySpriteAnim {
  frameW: number;
  frameH: number;
  /** Transparent pixels below the feet inside each frame; the frame is shifted down so the feet sit on the baseline. */
  footOffset?: number;
  /** Standing pose per facing direction (column index in `row`). */
  idle: { row: number; cols: Record<FacingDir, number> };
  /**
   * Walk cycle played at `fps`, laid out either as one ROW per direction (`rows`, frames go across columns 0..n-1)
   * or as one COLUMN per direction (`cols`, frames go down rows 0..n-1, e.g. Ninja Adventure character sheets).
   */
  walk?: { rows?: Record<FacingDir, number>; cols?: Record<FacingDir, number>; frames: number; fps: number };
  /**
   * Looping animation played while not walking (e.g. fire, torches): starting at the idle frame,
   * step through `frames` frames down the column (`axis: 'col'`) or across the row (`axis: 'row'`) at `fps`.
   */
  loop?: { frames: number; fps: number; axis: 'col' | 'row' };
  /**
   * For side-view sheets drawn facing LEFT only (e.g. a 2-frame pig strip): mirror the frame horizontally
   * whenever the entity faces right.
   */
  mirrorRight?: boolean;
  /**
   * Row holding a jump pose, one column per direction (same columns as `walk.cols`); used while the entity hops.
   * Row 5 in Ninja Adventure character sheets. Without it the idle frame is used for hops.
   */
  jumpRow?: number;
  /**
   * Generic spritesheet: the albedo's sidecar JSON (`<image>.json`, src/spriteAnimations.ts) holds named animations
   * per direction, played by name (idle, walk, run, jump, strike, hold...; see `SHEET_ROLES`). `frameW` / `frameH` /
   * `footOffset` / `idle` are filled from it (cell size, pivot, idle frames) so code that only shows the standing pose
   * keeps working; `walk` / `loop` / `jumpRow` / `mirrorRight` are unused.
   */
  sheet?: boolean;
  /**
   * Generic sheet drawn in parts (a character split into several sheets, e.g. the hero). The albedo's sheet is the
   * upper body. `legs`: a sheet drawn under it for idle / walk / run (the upper body plays the same animation over
   * them, or its `hold` pose while carrying). `actions`: a sheet of whole-body one-shot animations (strike, dig, throw,
   * jump, cheer...) drawn on their own instead of the parts. Image URLs; their sidecar JSON holds the animations. An
   * animation a part lacks falls back to the albedo's sheet. `head`: a sheet with the head on its own (one strip per
   * direction, its frames' `neck` anchor where the neck is), drawn over every frame of the other sheets that has a
   * `head` anchor, its neck on that point (src/animator.ts): the head stays the same pixels whatever the body does.
   */
  parts?: { legs?: string; actions?: string; head?: string };
}

export interface EntityDef {
  id: string;
  name: string;
  category: EntityCategory;
  albedoUrl: string;
  normalUrl: string;
  col: number;              // tile column in spritesheet (16px units)
  row: number;              // tile row in spritesheet (16px units)
  w: number;                // width in 16px tiles
  h: number;                // height in 16px tiles
  castShadow: boolean;
  receiveSpriteAo: boolean;
  shadowShape: VolumeShape; // 'box' | 'cylinder'
  shadowDepth: number;      // 0.05..0.80 fraction of sprite height
  // Binary (0 | 1) grids of size (w * 2) * (h * 2), row-major from top (r=0) to bottom (r=h*2-1)
  shadowCells: number[];
  collisionCells: number[];
  sprite?: EntitySpriteAnim;
  /**
   * Per-facing shadow footprints for directional spritesheets (`sprite` set). `shadowCells` / `shadowDepth`
   * are the `down` footprint and the fallback for any direction missing here.
   */
  shadowByDir?: Partial<Record<FacingDir, DirShadow>>;
  /**
   * Horizontal flip per view: each facing direction of a directional spritesheet (`sprite` set) is mirrored on its
   * own; static entities have a single view, stored as `down`. Masks and lights stay authored on the unflipped frame
   * and are mirrored with it (static entities' collision too; directional entities share one unmirrored collision).
   */
  flipH?: Partial<Record<FacingDir, boolean>>;
  /**
   * Draw the whole sprite unlit (albedo only: no ambient, lights, shadows or AO), e.g. fire. A per-pixel emissive
   * mask may replace this later.
   */
  unlit?: boolean;
  /** Point lights attached to the entity (torches, lamps, fires...), edited in the Scene Inspector's base entity Lights section. */
  lights?: EntityLight[];
  /**
   * Behaviours (Unity-style components: locomotion, attack, lift & throw...) with their parameters, see
   * src/behaviours.ts (schemas) and src/actor.ts (runtime).
   */
  behaviours?: EntityBehaviour[];
  /**
   * How the entity appears when it speaks in a sequence (the dialogue box's name and portrait). An entity with a name
   * or a portrait set is a participant: the Sequence editor lists it in its Participants bar, and line / decision nodes
   * name it as their speaker (`speakerId` = entity id). Edited in the Sequence editor and the base entity Inspector.
   */
  dialogue?: EntityDialogue;
}

export interface EntityDialogue {
  /** Name shown in the dialogue box, or ''. */
  name: string;
  /** Public URL of the portrait image (e.g. a Faceset.png), or ''. */
  portrait: string;
}

/** Valid dialogue fields of a loaded entity, or undefined when neither is set. */
export function normalizeDialogue(raw: unknown): EntityDialogue | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name : '';
  const portrait = typeof r.portrait === 'string' ? r.portrait.trim() : '';
  return name.trim() || portrait ? { name, portrait } : undefined;
}

/** The entity takes part in sequences (has a dialogue name or portrait). */
export function isDialogueParticipant(def: Pick<EntityDef, 'dialogue'> | undefined): boolean {
  return !!def?.dialogue && (def.dialogue.name.trim() !== '' || def.dialogue.portrait !== '');
}

/**
 * A point light attached to an entity. `x` / `y` place the light source (the glowing spot) in sprite px from the
 * top-left of the entity's `w x h` tile rect, as placed in the Inspector's entity preview; animated entities map it onto
 * their drawn frame. `height` lifts the source above the ground: the light sits on the ground `height * LIGHT_Z_TO_Y`
 * px below the source, like the fireflies.
 */
export interface EntityLight {
  x: number;
  y: number;
  height: number;                          // px above the ground (0..96)
  color: [number, number, number];         // direct light RGB [0..1]
  intensity: number;                       // 0..3
  radius: number;                          // attenuation radius in world px
  castShadow: boolean;                     // each shadowed light costs one shadow-atlas tile
  fogShadow: FogShadow;                    // "Affects fog": its silhouette smear removes fog (fog.ts)
  shadowColor: [number, number, number];
  shadowIntensity: number;                 // 0..1.5
  flicker: number;                         // 0 = steady .. 1 = strong flicker (intensity & glow)
  flickerSpeed: number;                    // flicker rate in Hz
  glow: boolean;                           // additive glowing orb drawn at the source
  glowSize: number;                        // orb diameter in world px
}

/** Screen-space Y offset per px of light height (same projection the fireflies use for their orb). */
export const LIGHT_Z_TO_Y = 0.45;

export function makeDefaultLight(x: number, y: number): EntityLight {
  return {
    x, y,
    height: 12,
    color: [1.0, 0.72, 0.36],
    intensity: 1.2,
    radius: 56,
    castShadow: false,
    fogShadow: cloneFogShadow(DEFAULT_FOG_SHADOW),
    shadowColor: [0.06, 0.08, 0.22],
    shadowIntensity: 0.0,
    flicker: 0.25,
    flickerSpeed: 6,
    glow: true,
    glowSize: 12,
  };
}

/** Light resolved for one frame: ground position + height for the batcher, source position for the glow orb. */
export interface ResolvedEntityLight {
  x: number;
  y: number;
  height: number;
  sourceX: number;
  sourceY: number;
  intensity: number;
  /** 0..1 flicker multiplier, also used to pulse the glow orb. */
  pulse: number;
}

/**
 * Places `light` for an entity drawn in `rect` (world px) whose authored size is `nativeW x nativeH` px,
 * and applies flicker at `time` (`phase` de-syncs identical lights).
 */
export function resolveEntityLight(
  light: EntityLight,
  rect: { x: number; y: number; w: number; h: number },
  nativeW: number,
  nativeH: number,
  time: number,
  phase: number,
): ResolvedEntityLight {
  const sourceX = rect.x + light.x * (rect.w / Math.max(1, nativeW));
  const sourceY = rect.y + light.y * (rect.h / Math.max(1, nativeH));
  let pulse = 1;
  if (light.flicker > 0) {
    const f = time * light.flickerSpeed * Math.PI * 2 + phase;
    const n = 0.5 + 0.5 * (0.55 * Math.sin(f) + 0.3 * Math.sin(f * 2.37 + phase * 1.7) + 0.15 * Math.sin(f * 5.11 + phase * 0.6));
    pulse = 1 - light.flicker * n;
  }
  return {
    x: sourceX,
    y: sourceY + light.height * LIGHT_Z_TO_Y,
    height: light.height,
    sourceX,
    sourceY,
    intensity: light.intensity * pulse,
    pulse,
  };
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function rgbOr(v: unknown, fallback: [number, number, number]): [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(Number(c)))
    ? [clampNum(v[0], 0, 1, 0), clampNum(v[1], 0, 1, 0), clampNum(v[2], 0, 1, 0)]
    : [...fallback];
}

/** Validates lights loaded from entities.json, filling missing options with the defaults. */
function normalizeLights(raw: unknown): EntityLight[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw.filter((l) => l && typeof l === 'object').map((l) => {
    const d = makeDefaultLight(Number(l.x) || 0, Number(l.y) || 0);
    return {
      x: clampNum(l.x, -512, 512, d.x),
      y: clampNum(l.y, -512, 512, d.y),
      height: clampNum(l.height, 0, 96, d.height),
      color: rgbOr(l.color, d.color),
      intensity: clampNum(l.intensity, 0, 3, d.intensity),
      radius: clampNum(l.radius, 8, 320, d.radius),
      castShadow: l.castShadow === true,
      fogShadow: normalizeFogShadow(l.fogShadow),
      shadowColor: rgbOr(l.shadowColor, d.shadowColor),
      shadowIntensity: clampNum(l.shadowIntensity, 0, 1.5, d.shadowIntensity),
      flicker: clampNum(l.flicker, 0, 1, d.flicker),
      flickerSpeed: clampNum(l.flickerSpeed, 0.1, 20, d.flickerSpeed),
      glow: l.glow !== false,
      glowSize: clampNum(l.glowSize, 2, 64, d.glowSize),
    };
  });
}

export function cloneLight(l: EntityLight): EntityLight {
  return { ...l, color: [...l.color], shadowColor: [...l.shadowColor], fogShadow: cloneFogShadow(l.fogShadow) };
}

/** Shadow footprint for one facing direction: same (w*2 x h*2) mask layout as `shadowCells`. */
export interface DirShadow {
  cells: number[];
  depth: number;
}

export const FACING_DIRS: readonly FacingDir[] = ['down', 'left', 'right', 'up'];

/** Shadow footprint for `dir`: its own override if authored, otherwise the base (`down`) footprint. */
export function getDirShadow(def: EntityDef, dir: FacingDir = 'down'): DirShadow {
  const own = dir === 'down' ? undefined : def.shadowByDir?.[dir];
  return own ?? { cells: def.shadowCells, depth: def.shadowDepth };
}

/** Direction whose shadow footprint is edited: `dir` for directional spritesheets, always `down` otherwise. */
export function shadowEditDir(def: EntityDef, dir: FacingDir): FacingDir {
  return def.sprite ? dir : 'down';
}

/** True when `dir` has its own shadow footprint (`down` always does: it is the base one). */
export function hasOwnDirShadow(def: EntityDef, dir: FacingDir): boolean {
  return shadowEditDir(def, dir) === 'down' || !!def.shadowByDir?.[dir];
}

/** Writable shadow mask for `dir`; creates the direction's override from the `down` mask on first edit. */
export function ownDirShadowCells(def: EntityDef, dir: FacingDir): number[] {
  const d = shadowEditDir(def, dir);
  if (d === 'down') return def.shadowCells;
  def.shadowByDir ??= {};
  let own = def.shadowByDir[d];
  if (!own) {
    own = { cells: [...def.shadowCells], depth: def.shadowDepth };
    def.shadowByDir[d] = own;
  }
  return own.cells;
}

/** Sets the whole shadow footprint (mask + depth) of `dir`. */
export function setDirShadow(def: EntityDef, dir: FacingDir, cells: number[], depth: number): void {
  const d = shadowEditDir(def, dir);
  if (d === 'down') {
    def.shadowCells = cells;
    def.shadowDepth = depth;
    return;
  }
  def.shadowByDir ??= {};
  def.shadowByDir[d] = { cells, depth };
}

/** Sets the shadow depth of `dir` (creating its override from `down` first if needed). */
export function setDirShadowDepth(def: EntityDef, dir: FacingDir, depth: number): void {
  const d = shadowEditDir(def, dir);
  if (d === 'down') {
    def.shadowDepth = depth;
    return;
  }
  ownDirShadowCells(def, d);
  def.shadowByDir![d]!.depth = depth;
}

/** Drops `dir`'s own footprint so it inherits the `down` one again. */
export function resetDirShadowToDown(def: EntityDef, dir: FacingDir): void {
  if (dir === 'down' || !def.shadowByDir) return;
  delete def.shadowByDir[dir];
  if (Object.keys(def.shadowByDir).length === 0) delete def.shadowByDir;
}

/**
 * Source rect (spritesheet px) of the entity's still frame: the idle frame facing `dir` for directional
 * spritesheets, the `col / row / w / h` tile rect otherwise. Masks and light positions are authored on this frame
 * fitted to `w x h` tiles.
 */
export function staticFrameRect(def: EntityDef, dir: FacingDir = 'down'): { x: number; y: number; w: number; h: number } {
  const s = def.sprite;
  if (s) return { x: s.idle.cols[dir] * s.frameW, y: s.idle.row * s.frameH, w: s.frameW, h: s.frameH };
  return { x: def.col * ENTITY_TILE, y: def.row * ENTITY_TILE, w: def.w * ENTITY_TILE, h: def.h * ENTITY_TILE };
}

/** The view `dir` maps to for flipping: its own direction on directional spritesheets, `down` for static entities. */
export function flipView(def: EntityDef, dir: FacingDir): FacingDir {
  return def.sprite ? dir : 'down';
}

/** True when the sprite's view facing `dir` is flipped horizontally (Inspector `Flip H`). */
export function isSpriteFlipped(def: EntityDef, dir: FacingDir = 'down'): boolean {
  return def.flipH?.[flipView(def, dir)] === true;
}

/** Sets the horizontal flip of the view facing `dir` (only stored while set). */
export function setSpriteFlipped(def: EntityDef, dir: FacingDir, on: boolean): void {
  const v = flipView(def, dir);
  if (on) {
    def.flipH = { ...def.flipH, [v]: true };
  } else if (def.flipH) {
    delete def.flipH[v];
    if (Object.keys(def.flipH).length === 0) delete def.flipH;
  }
}

/** Static entities mirror their collision mask with the flipped sprite; directional ones share one unmirrored mask. */
export function isCollisionFlipped(def: EntityDef): boolean {
  return !def.sprite && isSpriteFlipped(def, 'down');
}

// ---------- Generic spritesheets (sidecar animation JSON) ----------

const sheetCache = new Map<string, SpriteSheetData | null>();
const sheetLoads = new Map<string, Promise<SpriteSheetData | null>>();

/** The animation data next to a spritesheet (cached; null when the image has none). */
export function loadEntitySheet(url: string): Promise<SpriteSheetData | null> {
  const key = url.split('?')[0];
  if (sheetCache.has(key)) return Promise.resolve(sheetCache.get(key)!);
  let p = sheetLoads.get(key);
  if (!p) {
    p = loadSpriteSheetData(key)
      .then((d) => (d && d.animations.length > 0 ? d : null))
      .catch(() => null)
      .then((d) => {
        sheetCache.set(key, d);
        sheetLoads.delete(key);
        return d;
      });
    sheetLoads.set(key, p);
  }
  return p;
}

/** Drops the cached animation data of `url` (or every sheet) so the next use reads the file again. */
export function forgetEntitySheet(url?: string): void {
  if (url) sheetCache.delete(url.split('?')[0]);
  else sheetCache.clear();
}

/** Animation data of the sheet image `url` (cached), or null while it loads (the first call starts loading it) or when it has none. */
export function sheetDataFor(url: string | undefined): SpriteSheetData | null {
  if (!url) return null;
  const key = url.split('?')[0];
  const d = sheetCache.get(key);
  if (d === undefined) void loadEntitySheet(key);
  return d ?? null;
}

/** Which sheet of a generic-sheet entity: its albedo's (`body`, the upper body when it has parts) or a part's. */
export type SheetPart = 'body' | 'legs' | 'actions' | 'head';

/** Image URL of an entity's sheet `part` ('' when it has no such part). */
export function entitySheetUrl(def: EntityDef, part: SheetPart = 'body'): string {
  if (!def.sprite?.sheet) return '';
  if (part === 'body') return def.albedoUrl;
  return def.sprite.parts?.[part] ?? '';
}

/** Every sheet image of a generic-sheet entity (albedo first, then its parts). */
export function entitySheetUrls(def: EntityDef): string[] {
  if (!def.sprite?.sheet) return [];
  const p = def.sprite.parts;
  return [def.albedoUrl, p?.legs ?? '', p?.actions ?? '', p?.head ?? ''].filter((u) => !!u);
}

/**
 * Animation data of a generic-sheet entity (`sprite.sheet`) or of one of its parts, or null for other entities and
 * while it loads (the first call starts loading it; until then the entity shows its idle frame).
 */
export function entitySheet(def: EntityDef, part: SheetPart = 'body'): SpriteSheetData | null {
  return sheetDataFor(entitySheetUrl(def, part));
}

/**
 * What the game asks a generic sheet for, and the animation names that answer it (first match wins, any case). A
 * name that is no role is looked up as itself.
 */
export const SHEET_ROLES: Record<string, string[]> = {
  idle: ['idle', 'stand'],
  walk: ['walk', 'move'],
  run: ['run'],
  jump: ['jump', 'hop'],
  strike: ['strike', 'attack', 'swing', 'slash'],
  throw: ['throw', 'strike', 'attack'],
  hold: ['hold', 'carry'],
  lift: ['lift', 'pickup'],
  carryWalk: ['carry_walk', 'carrywalk', 'hold_walk', 'holdwalk'],
  cheer: ['cheer', 'celebrate', 'hold'],
  dig: ['dig', 'shovel'],
};

/** The animation of `data` that plays `role` (see SHEET_ROLES), or null. */
export function findSheetAnim(data: SpriteSheetData, role: string): SpriteAnimation | null {
  const names = SHEET_ROLES[role] ?? [role];
  for (const n of names) {
    const a = data.animations.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (a) return a;
  }
  return null;
}

/** The strip of `anim` facing `dir`: its own, else the opposite side's mirrored (left <-> right), else down / any. */
export function sheetStripFor(anim: SpriteAnimation, dir: FacingDir): { strip: SpriteStrip; mirror: boolean } | null {
  const own = anim.directions[dir];
  if (own) return { strip: own, mirror: false };
  const opposite = dir === 'left' ? 'right' : dir === 'right' ? 'left' : null;
  const other = opposite ? anim.directions[opposite] : undefined;
  if (other) return { strip: other, mirror: true };
  const any = anim.directions.down ?? anim.directions.none ?? Object.values(anim.directions)[0];
  return any ? { strip: any, mirror: false } : null;
}

/** Frame of `anim` shown `ms` after it started (per-frame timings; a non-looping one holds its last frame). */
export function sheetFrameAt(anim: SpriteAnimation, frames: number, ms: number, loop = anim.loop): number {
  if (frames <= 1) return 0;
  let total = 0;
  for (let i = 0; i < frames; i++) total += frameDuration(anim, i);
  let t = loop ? ((ms % total) + total) % total : Math.max(0, Math.min(ms, total - 1));
  for (let i = 0; i < frames; i++) {
    t -= frameDuration(anim, i);
    if (t < 0) return i;
  }
  return frames - 1;
}

export interface SheetFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  mirror: boolean;
  /** The sheet image (root URL) the rect is in: the albedo, or a part's sheet. */
  image: string;
  /** The strip's layers (Sprite editor's Layers, bottom first, e.g. a pickaxe over the strike): the same frame's rect in each
   *  layer image (root URL), drawn over the sprite in the same place. */
  layers?: { image: string; x: number; y: number; w: number; h: number }[];
  /** The strip's anchors at this frame (frame-local px, before mirroring), e.g. `head`. */
  anchors?: Record<string, AnchorPoint>;
}

/**
 * Source rect of a generic-sheet entity's frame: animation `role` facing `dir`, `ms` into it, or at `progress` (0..1,
 * the whole animation stretched over an action of known length, e.g. a swing), in the sheet of `part`. Null when that
 * sheet isn't loaded or has no such animation. `mirror` includes the entity's own Flip H.
 */
export function entitySheetFrame(
  def: EntityDef,
  role: string,
  dir: FacingDir,
  ms: number,
  progress?: number,
  part: SheetPart = 'body',
): SheetFrame | null {
  const data = entitySheet(def, part);
  const anim = data ? findSheetAnim(data, role) : null;
  const pick = anim ? sheetStripFor(anim, dir) : null;
  if (!anim || !pick) return null;
  const n = pick.strip.frames;
  let i: number;
  if (progress !== undefined) {
    let total = 0;
    for (let k = 0; k < n; k++) total += frameDuration(anim, k);
    i = sheetFrameAt(anim, n, Math.max(0, Math.min(1, progress)) * total, false);
  } else {
    i = sheetFrameAt(anim, n, ms);
  }
  const r = sheetStripFrameRect(pick.strip, i);
  const strip = pick.strip;
  const layers = strip.layers?.length
    ? strip.layers.map((l) => ({ image: l.image, x: r.x - strip.x, y: r.y - strip.y, w: r.w, h: r.h }))
    : undefined;
  let anchors: Record<string, AnchorPoint> | undefined;
  for (const name of Object.keys(strip.anchors ?? {})) {
    const p = stripAnchor(strip, name, i);
    if (p) (anchors ??= {})[name] = p;
  }
  return { ...r, mirror: pick.mirror !== isSpriteFlipped(def, dir), image: entitySheetUrl(def, part), layers, anchors };
}

/**
 * Length (ms) of a generic-sheet entity's animation `role` facing `dir` in the sheet of `part` (0 when it has none or
 * isn't loaded).
 */
export function entitySheetAnimMs(def: EntityDef, role: string, dir: FacingDir, part: SheetPart = 'body'): number {
  const data = entitySheet(def, part);
  const anim = data ? findSheetAnim(data, role) : null;
  const pick = anim ? sheetStripFor(anim, dir) : null;
  if (!anim || !pick) return 0;
  let total = 0;
  for (let i = 0; i < pick.strip.frames; i++) total += frameDuration(anim, i);
  return total;
}

/**
 * When (ms after it starts) frame `frame` of a generic-sheet entity's animation `role` facing `dir` begins, in the
 * sheet of `part`; -1 when that sheet has no such animation or it has fewer frames.
 */
export function entitySheetFrameStartMs(def: EntityDef, role: string, dir: FacingDir, frame: number, part: SheetPart = 'body'): number {
  const data = entitySheet(def, part);
  const anim = data ? findSheetAnim(data, role) : null;
  const pick = anim ? sheetStripFor(anim, dir) : null;
  if (!anim || !pick || frame >= pick.strip.frames) return -1;
  let t = 0;
  for (let i = 0; i < frame; i++) t += frameDuration(anim, i);
  return t;
}

/**
 * The `sprite` an entity gets from a generic sheet: frames of the sheet's cell size, feet on its pivot, the idle
 * animation's first frames (or the first animation's) as the standing pose.
 */
export function sheetSpriteLayout(data: SpriteSheetData): EntitySpriteAnim {
  const cw = Math.max(1, data.cell.w);
  const ch = Math.max(1, data.cell.h);
  const idle = findSheetAnim(data, 'idle') ?? data.animations[0];
  const cols = { down: 0, up: 0, left: 0, right: 0 } as Record<FacingDir, number>;
  let row = 0;
  for (const d of FACING_DIRS) {
    const strip = idle ? sheetStripFor(idle, d)?.strip : undefined;
    if (!strip) continue;
    cols[d] = Math.round(strip.x / cw);
    if (d === 'down') row = Math.round(strip.y / ch);
  }
  const sprite: EntitySpriteAnim = { frameW: cw, frameH: ch, idle: { row, cols }, sheet: true };
  const foot = data.pivot ? ch - 1 - data.pivot.y : 0;
  if (foot > 0) sprite.footOffset = foot;
  return sprite;
}

/** Animation clips an entity's spritesheet offers (preview in the Scene Inspector); `sheet:<name>` for generic sheets. */
export type EntityAnimId = 'static' | 'idle' | 'loop' | 'walk' | 'jump' | `sheet:${string}`;

export interface EntityAnimClip {
  id: EntityAnimId;
  label: string;
  frames: number;
  fps: number;
  /** Per-frame durations (ms) when they aren't all 1000 / fps (generic sheets). */
  durations?: number[];
  /** Plays once and holds the last frame. */
  once?: boolean;
}

/** Frame of `clip` shown `ms` after it started playing. */
export function clipFrameAt(clip: EntityAnimClip, ms: number): number {
  if (clip.frames <= 1) return 0;
  if (!clip.durations) return clip.fps > 0 ? Math.floor((ms / 1000) * clip.fps) % clip.frames : 0;
  const d = clip.durations;
  const total = d.reduce((a, b) => a + b, 0);
  let t = clip.once ? Math.min(ms, total - 1) : ms % total;
  for (let i = 0; i < d.length; i++) {
    t -= d[i];
    if (t < 0) return i;
  }
  return clip.frames - 1;
}

/** Ms into `clip` where frame `i` starts. */
export function clipFrameStart(clip: EntityAnimClip, i: number): number {
  if (!clip.durations) return clip.fps > 0 ? (i / clip.fps) * 1000 : 0;
  let t = 0;
  for (let k = 0; k < i && k < clip.durations.length; k++) t += clip.durations[k];
  return t;
}

/** Clips available for `def`; the first one is what the entity shows when standing still. */
export function entityAnimClips(def: EntityDef): EntityAnimClip[] {
  const s = def.sprite;
  if (!s) return [{ id: 'static', label: 'Static', frames: 1, fps: 0 }];
  if (s.sheet) {
    const data = entitySheet(def);
    if (!data) return [{ id: 'idle', label: 'Idle', frames: 1, fps: 0 }];
    const idle = findSheetAnim(data, 'idle');
    const ordered = idle ? [idle, ...data.animations.filter((a) => a !== idle)] : data.animations;
    return ordered.map((a) => {
      const n = sheetStripFor(a, 'down')?.strip.frames ?? 1;
      const durations = Array.from({ length: n }, (_, i) => frameDuration(a, i));
      const avg = durations.reduce((x, y) => x + y, 0) / n;
      return { id: `sheet:${a.name}` as EntityAnimId, label: a.name, frames: n, fps: n > 1 ? Math.round(10000 / avg) / 10 : 0, durations, once: !a.loop };
    });
  }
  const out: EntityAnimClip[] = [];
  if (s.loop && s.loop.frames > 1 && s.loop.fps > 0) out.push({ id: 'loop', label: 'Idle loop', frames: s.loop.frames, fps: s.loop.fps });
  out.push({ id: 'idle', label: 'Idle', frames: 1, fps: 0 });
  if (s.walk) out.push({ id: 'walk', label: 'Walk', frames: s.walk.frames, fps: s.walk.fps });
  if (s.jumpRow !== undefined) out.push({ id: 'jump', label: 'Jump', frames: 1, fps: 0 });
  return out;
}

/** Source rect (px) of frame `i` of clip `anim` facing `dir`, laid out like the game draws it (src/level.ts). */
export function entityAnimFrameRect(
  def: EntityDef,
  anim: EntityAnimId,
  dir: FacingDir,
  i: number,
): { x: number; y: number; w: number; h: number; mirror: boolean } {
  const s = def.sprite;
  if (!s || anim === 'static') return { ...staticFrameRect(def, dir), mirror: isSpriteFlipped(def, dir) };
  if (s.sheet && anim.startsWith('sheet:')) {
    const data = entitySheet(def);
    const a = data ? findSheetAnim(data, anim.slice(6)) : null;
    const pick = a ? sheetStripFor(a, dir) : null;
    if (pick) {
      const r = sheetStripFrameRect(pick.strip, i % Math.max(1, pick.strip.frames));
      return { ...r, mirror: pick.mirror !== isSpriteFlipped(def, dir) };
    }
    anim = 'idle';
  }
  let col = s.idle.cols[dir];
  let row = s.idle.row;
  if (anim === 'walk' && s.walk) {
    const f = i % Math.max(1, s.walk.frames);
    if (s.walk.cols) {
      col = s.walk.cols[dir];
      row = f;
    } else {
      row = s.walk.rows?.[dir] ?? row;
      col = f;
    }
  } else if (anim === 'jump' && s.jumpRow !== undefined) {
    row = s.jumpRow;
    col = s.walk?.cols?.[dir] ?? col;
  } else if (anim === 'loop' && s.loop) {
    const f = i % Math.max(1, s.loop.frames);
    if (s.loop.axis === 'col') row += f;
    else col += f;
  }
  const mirror = (s.mirrorRight === true && dir === 'right') !== isSpriteFlipped(def, dir);
  return { x: col * s.frameW, y: row * s.frameH, w: s.frameW, h: s.frameH, mirror };
}

const ENTITIES_JSON_URL = '/data/entities.json';
const ENTITIES_SAVE_API = '/__api/entities';
const VILLAGE_ALBEDO = '/library/ninja-world/map/tileset_village_abandoned.png';
const VILLAGE_NORMAL = '/library/ninja-world/map/tileset_village_abandoned_n.png';

/** Creates a row-major (w*2 x h*2) 0/1 mask with a centered bottom rectangle of (colW x colH) visual tiles. */
export function makeBottomRectMask(wTiles: number, hTiles: number, colWTiles: number, colHTiles: number): number[] {
  const gw = Math.max(1, wTiles * ENTITY_SUBDIV);
  const gh = Math.max(1, hTiles * ENTITY_SUBDIV);
  const out = new Array<number>(gw * gh).fill(0);
  if (colWTiles <= 0 || colHTiles <= 0) return out;

  const cw = Math.min(gw, Math.max(1, Math.round(colWTiles * ENTITY_SUBDIV)));
  const ch = Math.min(gh, Math.max(1, Math.round(colHTiles * ENTITY_SUBDIV)));
  const startC = Math.round((gw - cw) / 2);
  const startR = gh - ch;

  for (let r = startR; r < gh; r++) {
    for (let c = startC; c < startC + cw; c++) {
      out[r * gw + c] = 1;
    }
  }
  return out;
}

/** Creates a mask from explicit [dc, drFromBottom] sub-tile pairs. */
export function makeCustomCellsMask(wTiles: number, hTiles: number, cellsFromBottom: [number, number][]): number[] {
  const gw = Math.max(1, wTiles * ENTITY_SUBDIV);
  const gh = Math.max(1, hTiles * ENTITY_SUBDIV);
  const out = new Array<number>(gw * gh).fill(0);
  for (const [dc, drFromBottom] of cellsFromBottom) {
    const r = gh - 1 - drFromBottom;
    if (dc >= 0 && dc < gw && r >= 0 && r < gh) {
      out[r * gw + dc] = 1;
    }
  }
  return out;
}

/** Resizes a 0/1 sub-tile mask when w or h changes, preserving cells anchored to the bottom-left. */
export function resizeMask(oldMask: number[], oldW: number, oldH: number, newW: number, newH: number): number[] {
  const oldGw = Math.max(1, oldW * ENTITY_SUBDIV);
  const oldGh = Math.max(1, oldH * ENTITY_SUBDIV);
  const newGw = Math.max(1, newW * ENTITY_SUBDIV);
  const newGh = Math.max(1, newH * ENTITY_SUBDIV);
  const out = new Array<number>(newGw * newGh).fill(0);

  for (let dr = 0; dr < Math.min(oldGh, newGh); dr++) {
    const oldR = oldGh - 1 - dr;
    const newR = newGh - 1 - dr;
    for (let c = 0; c < Math.min(oldGw, newGw); c++) {
      out[newR * newGw + c] = oldMask[oldR * oldGw + c] ? 1 : 0;
    }
  }
  return out;
}

/** Derives a 2.5D shadowDepth ratio [0.08..0.78] from the active rows of shadowCells. */
export function deriveShadowDepthFromMask(shadowCells: number[], wTiles: number, hTiles: number): number {
  const gw = Math.max(1, wTiles * ENTITY_SUBDIV);
  const gh = Math.max(1, hTiles * ENTITY_SUBDIV);
  let minR = gh;
  let maxR = -1;
  for (let r = 0; r < gh; r++) {
    for (let c = 0; c < gw; c++) {
      if (shadowCells[r * gw + c]) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
  }
  if (maxR < 0) return 0.12;
  const spanRows = maxR - minR + 1;
  return Math.max(0.08, Math.min(0.78, spanRows / gh));
}

/**
 * Distance in sprite px (at the entity's native `h * ENTITY_TILE` height) from the sprite's bottom edge up to the
 * bottom of the lowest active shadow cell. 0 when the mask is empty or already touches the bottom edge.
 */
export function shadowBaseFromMask(shadowCells: number[], wTiles: number, hTiles: number): number {
  const gw = Math.max(1, wTiles * ENTITY_SUBDIV);
  const gh = Math.max(1, hTiles * ENTITY_SUBDIV);
  for (let r = gh - 1; r >= 0; r--) {
    for (let c = 0; c < gw; c++) {
      if (shadowCells[r * gw + c]) return (gh - 1 - r) * ENTITY_CELL_PX;
    }
  }
  return 0;
}

/**
 * Horizontal extent of the active shadow cells as fractions of the sprite width: `[minU, maxU]` in 0..1.
 * Full width `[0, 1]` when the mask is empty. Drives the ground contact AO footprint in `shadow_cast.wgsl`.
 */
export function shadowSpanXFromMask(shadowCells: number[], wTiles: number, hTiles: number): [number, number] {
  const gw = Math.max(1, wTiles * ENTITY_SUBDIV);
  const gh = Math.max(1, hTiles * ENTITY_SUBDIV);
  let minC = gw;
  let maxC = -1;
  for (let r = 0; r < gh; r++) {
    for (let c = 0; c < gw; c++) {
      if (shadowCells[r * gw + c]) {
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }
  if (maxC < 0) return [0, 1];
  return [minC / gw, (maxC + 1) / gw];
}

/**
 * Auto-generates collision or shadow sub-tile mask directly from the sprite's opaque alpha pixels.
 * `srcRect` (px) overrides the `col/row/w/h` source area, e.g. one animation frame; it is scaled to `w x h` tiles.
 */
export function autoGenerateMaskFromImage(
  img: HTMLImageElement,
  ent: Pick<EntityDef, 'col' | 'row' | 'w' | 'h'>,
  kind: 'collision' | 'shadow',
  srcRect?: { x: number; y: number; w: number; h: number },
): { mask: number[]; depth: number } {
  const pxW = Math.max(1, ent.w * ENTITY_TILE);
  const pxH = Math.max(1, ent.h * ENTITY_TILE);
  const gw = ent.w * ENTITY_SUBDIV;
  const gh = ent.h * ENTITY_SUBDIV;

  const canvas = document.createElement('canvas');
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const src = srcRect ?? { x: ent.col * ENTITY_TILE, y: ent.row * ENTITY_TILE, w: pxW, h: pxH };
  ctx.drawImage(img, src.x, src.y, src.w, src.h, 0, 0, pxW, pxH);
  const data = ctx.getImageData(0, 0, pxW, pxH).data;

  // Compute opacity fraction for every 8x8 sub-tile cell
  const cellFill = new Float32Array(gw * gh);
  let bottomOccupiedRow = -1;
  let topOccupiedRow = gh;

  for (let r = 0; r < gh; r++) {
    for (let c = 0; c < gw; c++) {
      let opaque = 0;
      const x0 = c * ENTITY_CELL_PX;
      const y0 = r * ENTITY_CELL_PX;
      for (let py = y0; py < y0 + ENTITY_CELL_PX; py++) {
        for (let px = x0; px < x0 + ENTITY_CELL_PX; px++) {
          if (data[(py * pxW + px) * 4 + 3] >= 64) opaque++;
        }
      }
      const frac = opaque / (ENTITY_CELL_PX * ENTITY_CELL_PX);
      cellFill[r * gw + c] = frac;
      if (frac >= 0.22) {
        if (r > bottomOccupiedRow) bottomOccupiedRow = r;
        if (r < topOccupiedRow) topOccupiedRow = r;
      }
    }
  }

  const mask = new Array<number>(gw * gh).fill(0);
  if (bottomOccupiedRow < 0) return { mask, depth: 0.32 };

  const occupiedSpan = bottomOccupiedRow - topOccupiedRow + 1;
  // Shadow footprint covers ~45% of the sprite's vertical base; collision covers ~38% (walk behind roofs/canopies!)
  const keepRows = Math.max(1, Math.min(occupiedSpan, Math.round(occupiedSpan * (kind === 'shadow' ? 0.45 : 0.36))));
  const startR = Math.max(0, bottomOccupiedRow - keepRows + 1);
  const threshold = kind === 'shadow' ? 0.20 : 0.28;

  for (let r = startR; r <= bottomOccupiedRow; r++) {
    for (let c = 0; c < gw; c++) {
      if (cellFill[r * gw + c] >= threshold) {
        mask[r * gw + c] = 1;
      }
    }
  }

  const depth = deriveShadowDepthFromMask(mask, ent.w, ent.h);
  return { mask, depth };
}

function def(
  id: string,
  name: string,
  category: EntityCategory,
  col: number,
  row: number,
  w: number,
  h: number,
  opts: {
    castShadow?: boolean;
    shape?: VolumeShape;
    depth?: number;
    colW?: number;
    colH?: number;
    colCells?: [number, number][];
  } = {},
): EntityDef {
  const castShadow = opts.castShadow ?? (category !== 'decal');
  const depth = opts.depth ?? 0.42;
  const shadowH = castShadow ? Math.max(0.5, Math.round(h * depth * 2) / 2) : 0;
  const shadowCells = castShadow
    ? (opts.colCells
        ? makeCustomCellsMask(w, h, opts.colCells)
        : makeBottomRectMask(w, h, opts.colW ?? w, shadowH))
    : makeBottomRectMask(w, h, 0, 0);

  const collisionCells = opts.colCells
    ? makeCustomCellsMask(w, h, opts.colCells)
    : makeBottomRectMask(w, h, opts.colW ?? 0, opts.colH ?? 0);

  return {
    id,
    name,
    category,
    albedoUrl: VILLAGE_ALBEDO,
    normalUrl: VILLAGE_NORMAL,
    col,
    row,
    w,
    h,
    castShadow,
    receiveSpriteAo: castShadow,
    shadowShape: opts.shape ?? 'cylinder',
    shadowDepth: depth,
    shadowCells,
    collisionCells,
  };
}

/** Grid of a spritesheet as the asset catalog detects it (same shape as `GridHint` in src/assetCatalog.ts). */
export interface SheetGrid {
  cols: number;
  rows: number;
  frameW: number;
  frameH: number;
  axis: 'col' | 'row' | 'tile';
}

/** What a picked spritesheet looks like to an entity: the animation it gets, and whether it's a character. */
export interface SheetAnimLayout {
  sprite: EntitySpriteAnim;
  kind: 'character' | 'animal';
}

/**
 * Animation layout of a spritesheet from its detected grid, or null when it isn't a known animated layout:
 * - Ninja Adventure character / monster sheets: 4 direction columns (down, up, left, right) of 16x16 frames, walk
 *   frames going down rows 0..3; 7-row character sheets add the jump pose on row 5.
 * - Side-view animal strips: one row of 2+ frames drawn facing left (mirrored when facing right).
 */
export function sheetAnimLayout(grid: SheetGrid | null | undefined, category = ''): SheetAnimLayout | null {
  if (!grid || grid.frameW <= 0 || grid.frameH <= 0) return null;
  const dirCols: Record<FacingDir, number> = { down: 0, up: 1, left: 2, right: 3 };
  if (grid.axis === 'col' && grid.cols === 4 && grid.rows >= 4) {
    const sprite: EntitySpriteAnim = {
      frameW: grid.frameW,
      frameH: grid.frameH,
      idle: { row: 0, cols: { ...dirCols } },
      walk: { cols: { ...dirCols }, frames: 4, fps: 8 },
    };
    if (grid.rows >= 6) sprite.jumpRow = 5;
    return { sprite, kind: 'character' };
  }
  if (grid.axis === 'row' && grid.rows === 1 && grid.cols >= 2 && /animal/i.test(category)) {
    const same: Record<FacingDir, number> = { down: 0, up: 0, left: 0, right: 0 };
    return {
      sprite: {
        frameW: grid.frameW,
        frameH: grid.frameH,
        idle: { row: 0, cols: { ...same } },
        walk: { rows: { ...same }, frames: grid.cols, fps: 6 },
        mirrorRight: true,
      },
      kind: 'animal',
    };
  }
  return null;
}

/** Id of the player entity every scene spawns (see VillageLevel.loadScene). */
export const PLAYER_ENTITY_ID = 'player';

/** The player: Ninja Adventure character sheet (4 direction columns x 7 rows of 16x16) driven by behaviours. */
const PLAYER_ENTITY: EntityDef = {
  id: PLAYER_ENTITY_ID,
  name: 'Player',
  category: 'character',
  albedoUrl: '/library/ninja-adventure/characters/7.png',
  normalUrl: '',
  col: 0,
  row: 0,
  w: 1,
  h: 1,
  castShadow: true,
  receiveSpriteAo: false,
  shadowShape: 'cylinder',
  shadowDepth: 0.25,
  shadowCells: [0, 0, 1, 1],
  collisionCells: [0, 0, 0, 0],
  sprite: {
    frameW: 16,
    frameH: 16,
    idle: { row: 0, cols: { down: 0, up: 1, left: 2, right: 3 } },
    walk: { cols: { down: 0, up: 1, left: 2, right: 3 }, frames: 4, fps: 9 },
    jumpRow: 5,
  },
  behaviours: (['playerInput', 'inventory', 'locomotion', 'attack', 'carryThrow', 'builder'] as const).map(makeDefaultBehaviour),
};

export const DEFAULT_ENTITIES: EntityDef[] = [
  PLAYER_ENTITY,
  // Buildings
  def('cabinWood',      'Wooden Cabin',       'building', 12, 6, 4, 5, { shape: 'box', depth: 0.48, colW: 3.5, colH: 1.5 }),
  def('cottageMoss',    'Mossy Cottage',      'building', 16, 5, 4, 5, { shape: 'box', depth: 0.48, colW: 3.5, colH: 1.5 }),
  def('ruinShackA',     'Ruined Shack A',     'building', 11, 0, 3, 3, { shape: 'box', depth: 0.46, colW: 3,   colH: 1.5 }),
  def('ruinShackB',     'Ruined Shack B',     'building', 11, 3, 3, 3, { shape: 'box', depth: 0.46, colW: 3,   colH: 1.5 }),
  def('stoneArch',      'Stone Archway',      'building', 0,  0, 4, 3, { shape: 'box', depth: 0.44, colCells: [[0, 0], [1, 0], [6, 0], [7, 0]] }),

  // Props & Statues
  def('golemStatue',    'Golem Statue',       'prop',     0,  3, 2, 3, { shape: 'cylinder', depth: 0.36, colW: 1.5, colH: 1 }),
  def('frogStatue',     'Frog Shrine',        'prop',     9,  5, 2, 2, { shape: 'cylinder', depth: 0.45, colW: 1.5, colH: 1 }),
  def('pillarTall',     'Tall Pillar',        'prop',     2,  3, 1, 3, { shape: 'box',      depth: 0.32, colW: 1,   colH: 0.5 }),
  def('pillarShort',    'Short Pillar',       'prop',     3,  4, 1, 2, { shape: 'box',      depth: 0.36, colW: 1,   colH: 0.5 }),
  def('wellCovered',    'Covered Well',       'prop',     4,  3, 1, 2, { shape: 'cylinder', depth: 0.42, colW: 1,   colH: 1 }),
  def('wellOpen',       'Open Well',          'prop',     5,  4, 1, 1, { shape: 'cylinder', depth: 0.55, colW: 1,   colH: 0.5 }),
  def('ruinedFence',    'Ruined Fence',       'prop',     14, 5, 2, 1, { shape: 'box',      depth: 0.25, colW: 2,   colH: 0.5 }),

  // Nature
  def('treeTriple',     'Triple Tree',        'nature',   0,  6, 4, 3, { shape: 'cylinder', depth: 0.44, colW: 2,   colH: 1 }),
  def('treeTripleMoss', 'Mossy Triple Tree',  'nature',   0,  9, 4, 3, { shape: 'cylinder', depth: 0.44, colW: 2,   colH: 1 }),
  def('treeSingle',     'Single Tree',        'nature',   4,  6, 2, 2, { shape: 'cylinder', depth: 0.42, colW: 1,   colH: 0.5 }),
  def('treeSingleMoss', 'Mossy Single Tree',  'nature',   4,  9, 2, 2, { shape: 'cylinder', depth: 0.42, colW: 1,   colH: 0.5 }),
  def('giantTrunk',     'Giant Trunk',        'nature',   7,  8, 2, 4, { shape: 'cylinder', depth: 0.38, colW: 2,   colH: 1.5 }),
  def('boulder',        'Mossy Boulder',      'nature',   7,  5, 2, 2, { shape: 'cylinder', depth: 0.48, colW: 1.5, colH: 1 }),
  def('stumpA',         'Tree Stump A',       'nature',   7,  7, 1, 1, { shape: 'cylinder', depth: 0.50, colW: 1,   colH: 0.5 }),
  def('stumpB',         'Tree Stump B',       'nature',   8,  7, 1, 1, { shape: 'cylinder', depth: 0.50, colW: 1,   colH: 0.5 }),

  // Ground Decals
  def('grassTuftA',     'Grass Tuft A',       'decal',    4,  5, 1, 1, { castShadow: false }),
  def('grassTuftB',     'Grass Tuft B',       'decal',    5,  5, 1, 1, { castShadow: false }),
  def('pebblesA',       'Pebbles A',          'decal',    8,  4, 1, 1, { castShadow: false }),
  def('pebblesB',       'Pebbles B',          'decal',    9,  4, 1, 1, { castShadow: false }),
  def('pebblesC',       'Pebbles C',          'decal',    10, 4, 1, 1, { castShadow: false }),
];

export function cloneEntity(e: EntityDef): EntityDef {
  const out: EntityDef = {
    ...e,
    shadowCells: [...e.shadowCells],
    collisionCells: [...e.collisionCells],
  };
  if (e.lights) out.lights = e.lights.map(cloneLight);
  if (e.behaviours) out.behaviours = cloneBehaviours(e.behaviours);
  if (e.shadowByDir) {
    out.shadowByDir = {};
    for (const d of FACING_DIRS) {
      const s = e.shadowByDir[d];
      if (s) out.shadowByDir[d] = { cells: [...s.cells], depth: s.depth };
    }
  }
  if (e.flipH) out.flipH = { ...e.flipH };
  if (e.dialogue) out.dialogue = { ...e.dialogue };
  if (e.sprite) out.sprite = { ...e.sprite, ...(e.sprite.parts ? { parts: { ...e.sprite.parts } } : {}) };
  return out;
}

function normalizeEntities(parsed: unknown): EntityDef[] {
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return DEFAULT_ENTITIES.map(cloneEntity);
  }
  const byId = new Map<string, EntityDef>();
  for (const d of DEFAULT_ENTITIES) byId.set(d.id, cloneEntity(d));
  const seenIds = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item.id !== 'string') continue;
    // Unknown ids start from a plain prop (DEFAULT_ENTITIES[0] is the player, with its behaviours)
    const base = byId.get(item.id) ?? cloneEntity(DEFAULT_ENTITIES[1]);
    const w = Math.max(1, Number(item.w) || base.w);
    const h = Math.max(1, Number(item.h) || base.h);
    const expectedLen = w * ENTITY_SUBDIV * h * ENTITY_SUBDIV;
    byId.set(item.id, {
      ...base,
      ...item,
      w,
      h,
      shadowCells: Array.isArray(item.shadowCells) && item.shadowCells.length === expectedLen
        ? item.shadowCells.map((v: number) => (v ? 1 : 0))
        : resizeMask(base.shadowCells, base.w, base.h, w, h),
      collisionCells: Array.isArray(item.collisionCells) && item.collisionCells.length === expectedLen
        ? item.collisionCells.map((v: number) => (v ? 1 : 0))
        : resizeMask(base.collisionCells, base.w, base.h, w, h),
      shadowByDir: normalizeShadowByDir(item.shadowByDir, expectedLen),
      flipH: normalizeFlipH(item.flipH),
      lights: normalizeLights(item.lights),
      dialogue: normalizeDialogue(item.dialogue),
      behaviours: item.behaviours !== undefined ? normalizeBehaviours(item.behaviours) : base.behaviours,
    });
    upgradeEntityDef(byId.get(item.id)!);
    seenIds.add(item.id);
  }
  // Built-ins deleted from the file stay deleted (the player always exists)
  for (const d of DEFAULT_ENTITIES) if (d.id !== PLAYER_ENTITY_ID && !seenIds.has(d.id)) byId.delete(d.id);
  return [...byId.values()];
}

/**
 * Brings a definition loaded from JSON (entities.json or an instance copy in a scene file) up to date: validates its
 * behaviours and turns the old fields into behaviours (`sprite.wander` -> Wander, `comeToPlayerWhen` -> Seek Player,
 * `throwable` -> Throwable). Mutates and returns `def`.
 */
export function upgradeEntityDef(def: EntityDef): EntityDef {
  const legacy = def as EntityDef & {
    throwable?: boolean;
    comeToPlayerWhen?: { crushed?: string; by?: string };
    sprite?: EntitySpriteAnim & { wander?: { radius?: number; speed?: number } };
  };
  const list = normalizeBehaviours(def.behaviours) ?? [];
  const add = (type: BehaviourType, params: Record<string, number | string> = {}) => {
    if (list.some((b) => b.type === type)) return;
    const b = makeDefaultBehaviour(type);
    Object.assign(b.params, params);
    list.push(b);
  };
  const wander = legacy.sprite?.wander;
  if (wander) {
    add('wander', { radius: Number(wander.radius) || 40, speed: Number(wander.speed) || 14 });
    if (legacy.sprite) {
      legacy.sprite = { ...legacy.sprite };
      delete legacy.sprite.wander;
    }
  }
  if (legacy.comeToPlayerWhen) {
    // Used to walk at twice its wander speed
    add('seekPlayer', {
      whenDies: String(legacy.comeToPlayerWhen.crushed ?? ''),
      speed: (Number(wander?.speed) || 16) * 2,
    });
    delete legacy.comeToPlayerWhen;
  }
  if (legacy.throwable) add('throwable');
  delete legacy.throwable;
  const normalized = normalizeBehaviours(list);
  if (normalized) def.behaviours = normalized;
  else delete def.behaviours;
  return def;
}

/** Keeps only the flipped views (`true`) of a loaded `flipH`. */
function normalizeFlipH(raw: unknown): EntityDef['flipH'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: NonNullable<EntityDef['flipH']> = {};
  for (const d of FACING_DIRS) if (src[d] === true) out[d] = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Keeps only well-formed per-direction shadow overrides (mask length must match the entity's grid). */
function normalizeShadowByDir(raw: unknown, expectedLen: number): EntityDef['shadowByDir'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, { cells?: unknown; depth?: unknown } | undefined>;
  const out: NonNullable<EntityDef['shadowByDir']> = {};
  let any = false;
  for (const d of FACING_DIRS) {
    if (d === 'down') continue; // down always uses the base shadowCells / shadowDepth
    const s = src[d];
    if (!s || !Array.isArray(s.cells) || s.cells.length !== expectedLen) continue;
    out[d] = {
      cells: s.cells.map((v: number) => (v ? 1 : 0)),
      depth: Math.max(0.04, Math.min(0.78, Number(s.depth) || 0.32)),
    };
    any = true;
  }
  return any ? out : undefined;
}

/** Loads entities from public/data/entities.json (falling back to built-in defaults if absent). */
export async function loadEntitiesAsync(): Promise<EntityDef[]> {
  try {
    const resp = await fetch(ENTITIES_JSON_URL, { cache: 'no-store' });
    if (!resp.ok) return DEFAULT_ENTITIES.map(cloneEntity);
    const parsed = await resp.json();
    const list = normalizeEntities(parsed);
    // Generic sheets' animation data, so the first frames already animate
    await Promise.all(list.flatMap((d) => entitySheetUrls(d)).map((u) => loadEntitySheet(u)));
    return list;
  } catch {
    return DEFAULT_ENTITIES.map(cloneEntity);
  }
}

export async function loadEntityMapAsync(): Promise<Map<string, EntityDef>> {
  const list = await loadEntitiesAsync();
  const map = new Map<string, EntityDef>();
  for (const e of list) map.set(e.id, e);
  return map;
}

/** Explicitly saves entities to public/data/entities.json via Vite dev server middleware. */
export async function saveEntitiesToDisk(entities: EntityDef[]): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(ENTITIES_SAVE_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entities),
    });
    const json = await resp.json().catch(() => ({ ok: resp.ok }));
    if (!resp.ok || !json.ok) {
      return { ok: false, error: json.error ?? `HTTP ${resp.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Comparison key of each entity by id (what the page loaded or last saved), for mergeEntityDefs(). */
export function entityBaseline(defs: readonly EntityDef[]): Map<string, string> {
  return new Map(defs.map((d) => [d.id, JSON.stringify(d)]));
}

/**
 * What to write to entities.json when more than one editor page edits it (Scene editor, Sequence editor): per entity,
 * the page's version when it changed it since `baseline` (see entityBaseline), otherwise the one on `disk` (another
 * page may have saved it). Entities the page added are appended; ones it deleted are dropped unless changed on disk.
 */
export function mergeEntityDefs(
  local: readonly EntityDef[],
  baseline: ReadonlyMap<string, string>,
  disk: readonly EntityDef[],
): EntityDef[] {
  const localById = new Map(local.map((d) => [d.id, d]));
  const changedHere = (d: EntityDef) => JSON.stringify(d) !== baseline.get(d.id);
  const out: EntityDef[] = [];
  const seen = new Set<string>();
  for (const d of disk) {
    seen.add(d.id);
    const mine = localById.get(d.id);
    if (mine) out.push(changedHere(mine) ? mine : d);
    // Deleted on this page: gone, unless another page changed it meanwhile
    else if (!baseline.has(d.id) || JSON.stringify(d) !== baseline.get(d.id)) out.push(d);
  }
  for (const d of local) if (!seen.has(d.id) && changedHere(d)) out.push(d);
  return out;
}

export function getDefaultEntities(): EntityDef[] {
  return DEFAULT_ENTITIES.map(cloneEntity);
}

/** Entity id that is not in `taken`: `base` (made id-safe), then `base_2`, `base_3`... */
export function uniqueEntityId(base: string, taken: (id: string) => boolean): string {
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'entity';
  if (!taken(slug)) return slug;
  let n = 2;
  while (taken(`${slug}_${n}`)) n++;
  return `${slug}_${n}`;
}

/**
 * A new base entity ("Create Entity" in the Scene's Entity browser): one 16px tile of the village tileset, no shadow,
 * collision or behaviours; its texture is picked right after.
 */
export function makeBlankEntity(id: string, name: string): EntityDef {
  return {
    id,
    name,
    category: 'prop',
    albedoUrl: VILLAGE_ALBEDO,
    normalUrl: VILLAGE_NORMAL,
    col: 0,
    row: 0,
    w: 1,
    h: 1,
    castShadow: false,
    receiveSpriteAo: false,
    shadowShape: 'box',
    shadowDepth: 0.42,
    shadowCells: makeBottomRectMask(1, 1, 0, 0),
    collisionCells: makeBottomRectMask(1, 1, 0, 0),
  };
}
