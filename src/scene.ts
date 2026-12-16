// Scene files: public/data/scenes/<id>.json (+ index.json listing them).
// A scene holds the world (size, ground tiles, decos, placed entities) and the name of its lighting preset. The player is just
// one of the entities (an instance of an entity with Player Input); a scene may have none.
// Saved from the Scene editor through the dev-only `POST /__api/scene?id=<id>` endpoint (vite.config.ts).

import { PLAYER_ENTITY_ID, type EntityDef } from './entities';
import type { LightingSettings } from './spriteBatcher';
import { normalizeVariableDefs, type VariableDef } from './variables';

export const SCENE_VERSION = 1;

/**
 * Ground tile values: tile index in the low 16 bits, plus flags to draw it mirrored and a number of quarter turns
 * clockwise (applied after the mirror).
 */
export const GROUND_TILE_MASK = 0xffff;
export const GROUND_FLIP_H = 1 << 16;
export const GROUND_FLIP_V = 1 << 17;
export const GROUND_ROT_SHIFT = 18;

export interface SceneIndexEntry {
  id: string;
  name: string;
}

/** One entity placed in the scene. `def` is only present when the instance has its own copy of the base entity. */
export interface SceneEntity {
  /** Base entity id in public/data/entities.json. */
  entity: string;
  /**
   * Stable instance id, unique in the scene (sequence action nodes point at instances by it). Older files have none:
   * the loader gives those `<entity>-<n>` in file order, so every page reading the same file gets the same ids, and
   * the next Save writes them.
   */
  uid?: string;
  /** Bottom-center world position (px), also the Y-sort baseline. */
  x: number;
  y: number;
  /** Instance-local copy of the entity definition (edited in Scene → Entities). Base edits don't reach it. */
  def?: EntityDef;
}

/** One flat ground decoration of the deco layer (see src/decoSets.ts). */
export interface SceneDeco {
  /** Deco set id (public/data/decosets/<set>.json). */
  set: string;
  /** Deco id inside the set. */
  id: string;
  /** Top-left world position (px). */
  x: number;
  y: number;
}

/** Deco set older scene files' `decals` (decal entities of the village tileset) are moved into. */
const LEGACY_DECAL_SET = 'tileset_village_abandoned';

export interface SceneLighting {
  /** Lighting preset the scene uses (`lightingPresets.ts`): its settings are the scene's lighting. */
  preset: string;
  /**
   * Older files: the scene's own copy of the lighting. Only read when the preset doesn't exist; never written
   * (`sceneLightingSettings()`).
   */
  settings?: LightingSettings;
}

export interface SceneData {
  version: number;
  id: string;
  name: string;
  /** Location title card shown when the scene starts playing. */
  title: string;
  size: { cols: number; rows: number };
  lighting: SceneLighting;
  ground: {
    tileset: string;
    /** Tiles per row in the tileset image: tile index = row * tilesetColumns + col. */
    tilesetColumns: number;
    /**
     * Row-major tile values, one array per map row: tile index (row * tilesetColumns + col), plus GROUND_FLIP_H /
     * GROUND_FLIP_V to draw it mirrored and quarter turns << GROUND_ROT_SHIFT.
     */
    tiles: number[][];
    /**
     * Terrain painted in the Background tab (corner-based autotiling, see src/groundTerrain.ts): terrain per tile
     * corner, (rows + 1) strings of (cols + 1) chars, each a base-36 index into `ids` ('.' = unknown). Optional:
     * `tiles` is what gets drawn; this only lets the editor keep blending the edges when painting again.
     */
    terrain?: { ids: string[]; corners: string[] };
    /** Background collision: one string per 8px collision row, one char per 8px cell ('1' = blocked). */
    collision?: string[];
  };
  /** Deco layer: flat decorations drawn over the ground, in order (later ones on top). */
  decos: SceneDeco[];
  entities: SceneEntity[];
  /** Scene variables (src/variables.ts) with their defaults: only this scene's sequences and entities use them. */
  variables?: VariableDef[];
  /** Music looped while the scene plays (a /library/... audio file; src/gameFlow.ts). */
  music?: string;
}

export function cloneSceneData(s: SceneData): SceneData {
  return JSON.parse(JSON.stringify(s)) as SceneData;
}

async function fetchJson<T>(urls: string[]): Promise<T> {
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
      return (await resp.json()) as T;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function loadSceneIndex(): Promise<SceneIndexEntry[]> {
  const list = await fetchJson<SceneIndexEntry[]>(['/data/scenes/index.json']);
  if (!Array.isArray(list) || list.length === 0) throw new Error('public/data/scenes/index.json lists no scenes.');
  return list;
}

export async function loadSceneData(id: string): Promise<SceneData> {
  // In dev, read straight from disk (the dev API) so a reload right after Save never sees a stale copy
  const urls = __DEBUG__
    ? [`/__api/scene?id=${encodeURIComponent(id)}`, `/data/scenes/${id}.json`]
    : [`/data/scenes/${id}.json`];
  const data = await fetchJson<SceneData>(urls);
  if (!data || typeof data !== 'object' || !data.size || !data.ground) {
    throw new Error(`Scene '${id}' is not a valid scene file.`);
  }
  data.id = id;
  // Older files had `decals`: decal entities whose ids are now decos of the village deco set (same 16px cells)
  const legacyDecals = (data as SceneData & { decals?: { entity: string; x: number; y: number }[] }).decals;
  data.decos ??= [];
  if (Array.isArray(legacyDecals)) {
    for (const d of legacyDecals) data.decos.push({ set: LEGACY_DECAL_SET, id: d.entity, x: d.x, y: d.y });
  }
  delete (data as { decals?: unknown }).decals;
  data.entities ??= [];
  if (data.variables !== undefined) data.variables = normalizeVariableDefs(data.variables);
  // Older scene files kept the player apart: `spawn` (start position) or `player` (instance). It's an entity now.
  const legacy = data as SceneData & { spawn?: { x: number; y: number }; player?: SceneEntity };
  if (legacy.player && typeof legacy.player.entity === 'string') {
    data.entities.unshift(legacy.player);
  } else if (legacy.spawn) {
    data.entities.unshift({ entity: PLAYER_ENTITY_ID, x: legacy.spawn.x, y: legacy.spawn.y });
  }
  delete legacy.player;
  delete legacy.spawn;
  return data;
}

/** Writes public/data/scenes/index.json (dev API). */
export async function saveSceneIndex(list: SceneIndexEntry[]): Promise<{ ok: boolean; error?: string }> {
  return postJson('/__api/scene-index', list);
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json.ok) return { ok: false, error: json.error ?? `HTTP ${resp.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Renames a scene on disk: its entry in index.json and the `name` in its file (nothing else of the file changes). */
export async function renameSceneOnDisk(id: string, name: string): Promise<{ ok: boolean; error?: string }> {
  return postJson(`/__api/scene-rename?id=${encodeURIComponent(id)}`, { name });
}

/** Deletes a scene on disk: its file and its entry in index.json. */
export async function deleteSceneOnDisk(id: string): Promise<{ ok: boolean; error?: string }> {
  return postJson(`/__api/scene-delete?id=${encodeURIComponent(id)}`, {});
}

/** Scene id from a display name: lowercase words joined by '-', unique among `taken`. */
export function sceneIdFromName(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'scene';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export async function saveSceneData(data: SceneData): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(`/__api/scene?id=${encodeURIComponent(data.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json.ok) return { ok: false, error: json.error ?? `HTTP ${resp.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
