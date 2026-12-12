// Scene files: public/data/scenes/<id>.json (+ index.json listing them).
// A scene holds the world (size, ground tiles, decals, placed entities) and its own lighting config. The player is just
// one of the entities (an instance of an entity with Player Input); a scene may have none.
// Saved from the Scene editor through the dev-only `POST /__api/scene?id=<id>` endpoint (vite.config.ts).

import { PLAYER_ENTITY_ID, type EntityDef } from './entities';
import type { LightingSettings } from './spriteBatcher';

export const SCENE_VERSION = 1;

export interface SceneIndexEntry {
  id: string;
  name: string;
}

/** One entity placed in the scene. `def` is only present when the instance has its own copy of the base entity. */
export interface SceneEntity {
  /** Base entity id in public/data/entities.json. */
  entity: string;
  /** Bottom-center world position (px), also the Y-sort baseline. */
  x: number;
  y: number;
  /** Instance-local copy of the entity definition (edited in Scene → Entities). Base edits don't reach it. */
  def?: EntityDef;
}

export interface SceneDecal {
  entity: string;
  /** Top-left world position (px). */
  x: number;
  y: number;
}

export interface SceneLighting {
  /** Preset the lighting was last picked from (informative only: `settings` is what the scene uses). */
  preset: string;
  settings: LightingSettings;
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
    /** Row-major tile indices, one array per map row. */
    tiles: number[][];
  };
  decals: SceneDecal[];
  entities: SceneEntity[];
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
  data.decals ??= [];
  data.entities ??= [];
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
