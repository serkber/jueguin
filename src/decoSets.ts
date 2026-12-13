// Deco sets: small flat ground decorations (bushes, pebbles, stones...) cut out of a spritesheet.
//
// One file per spritesheet in public/data/decosets/<image name>.json, listed in public/data/decosets/index.json:
//   { version, name, image, normal?, decos: [{ id, name, x, y, w, h }] }
// `x / y / w / h` are the deco's pixel rect in the image. Scenes place decos on their deco layer
// (`SceneData.decos`: set id + deco id + top-left world px); the Background tab's Decoration layer paints them.

export interface DecoDef {
  id: string;
  name: string;
  /** Pixel rect in the set's image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DecoSet {
  /** File name without `.json` (also the image's name). */
  id: string;
  name: string;
  /** Albedo image URL. */
  image: string;
  /** Optional normal map URL. */
  normal?: string;
  decos: DecoDef[];
  byId: Map<string, DecoDef>;
}

const DIR = '/data/decosets';

let indexPromise: Promise<string[]> | null = null;
const setPromises = new Map<string, Promise<DecoSet | null>>();

/** Ids of every deco set (public/data/decosets/index.json); empty when the file is missing. */
export function loadDecoSetIndex(): Promise<string[]> {
  indexPromise ??= fetch(`${DIR}/index.json`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : []))
    .then((list: unknown) => (Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []))
    .catch(() => []);
  return indexPromise;
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Loads deco set `id` once (later calls share the result); null when missing or invalid. */
export function loadDecoSet(id: string): Promise<DecoSet | null> {
  let p = setPromises.get(id);
  if (!p) {
    p = fetch(`${DIR}/${encodeURIComponent(id)}.json`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((raw: unknown) => {
        if (!raw || typeof raw !== 'object') return null;
        const o = raw as Record<string, unknown>;
        if (typeof o.image !== 'string' || !Array.isArray(o.decos)) return null;
        const decos: DecoDef[] = [];
        for (const d of o.decos as Record<string, unknown>[]) {
          if (!d || typeof d.id !== 'string') continue;
          const w = Math.max(1, Math.round(num(d.w, 16)));
          const h = Math.max(1, Math.round(num(d.h, 16)));
          decos.push({ id: d.id, name: typeof d.name === 'string' ? d.name : d.id, x: Math.round(num(d.x)), y: Math.round(num(d.y)), w, h });
        }
        const set: DecoSet = {
          id,
          name: typeof o.name === 'string' ? o.name : id,
          image: o.image,
          ...(typeof o.normal === 'string' ? { normal: o.normal } : {}),
          decos,
          byId: new Map(decos.map((d) => [d.id, d])),
        };
        return set;
      })
      .catch((err) => {
        console.warn(`Deco set '${id}' failed to load`, err);
        return null;
      });
    setPromises.set(id, p);
  }
  return p;
}
