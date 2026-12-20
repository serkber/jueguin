// Project save API (`/__api/...`): reads and writes the project's data files (public/data, public/fonts/baked).
//
// One implementation, two hosts:
//   - the Vite dev server (vite.config.ts) runs it with Node's file system,
//   - the folder service worker (src/storageSw.ts) runs it with a folder the user picked in the browser
//     (File System Access API), so the editors work without a server.
//
// Keep this module free of DOM-only and Node-only APIs: it is bundled into both.

/** File access the API needs, with paths relative to the project root (e.g. `public/data/entities.json`). */
export interface ProjectFs {
  /** File contents, or null if the file does not exist. */
  readText(rel: string): Promise<string | null>;
  /** Writes a file, creating missing folders. */
  writeText(rel: string, text: string): Promise<void>;
  writeBytes(rel: string, bytes: Uint8Array): Promise<void>;
  /** File names (not folders) directly inside `rel`, or [] if the folder does not exist. */
  listFiles(rel: string): Promise<string[]>;
  /** Deletes a file; does nothing if it does not exist. */
  deleteFile(rel: string): Promise<void>;
}

export interface ProjectApiResponse {
  status: number;
  body: string;
}

const ID_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Pretty JSON for hand-readable data files: arrays of primitives (e.g. a row of ground tiles) and short
 * objects stay on one line, everything else is indented by 2 spaces.
 */
export function formatJson(value: unknown, indent = ''): string {
  const inline = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`;
    if (v && typeof v === 'object') {
      return `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')} }`;
    }
    return JSON.stringify(v) ?? 'null';
  };
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  const primitiveArray = Array.isArray(value) && value.every((x) => x === null || typeof x !== 'object');
  const oneLine = inline(value);
  if (primitiveArray || oneLine.length + indent.length <= 100) return oneLine;
  const next = `${indent}  `;
  if (Array.isArray(value)) return `[\n${value.map((x) => next + formatJson(x, next)).join(',\n')}\n${indent}]`;
  const entries = Object.entries(value).filter(([, x]) => x !== undefined);
  return `{\n${entries.map(([k, x]) => `${next}${JSON.stringify(k)}: ${formatJson(x, next)}`).join(',\n')}\n${indent}}`;
}

const json = (status: number, value: unknown): ProjectApiResponse => ({ status, body: JSON.stringify(value) });
const ok = (value: Record<string, unknown> = {}): ProjectApiResponse => json(200, { ok: true, ...value });
const fail = (status: number, error: string): ProjectApiResponse => json(status, { ok: false, error });
const raw = (body: string): ProjectApiResponse => ({ status: 200, body });

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A JSON file read with GET and written with POST after `validate` accepts the posted value. */
async function jsonFileRoute(
  pfs: ProjectFs,
  method: string,
  body: string,
  rel: string,
  missing: string,
  validate: (v: Record<string, unknown>) => string | null,
  format: (v: unknown) => string,
  result: (v: Record<string, unknown>) => Record<string, unknown>,
): Promise<ProjectApiResponse> {
  if (method === 'GET') return raw((await pfs.readText(rel)) ?? missing);
  if (method !== 'POST') return fail(405, 'Use GET or POST.');
  const parsed = JSON.parse(body);
  const error = parsed && typeof parsed === 'object' ? validate(parsed) : 'Expected a JSON object.';
  if (error) return fail(400, error);
  await pfs.writeText(rel, `${format(parsed)}\n`);
  return ok(result(parsed));
}

/**
 * Handles one `/__api/...` request. Returns null when `pathname` is not an API route of this module (the host then
 * answers it itself, e.g. the dev server's `open-asset`).
 */
export async function handleProjectApi(
  pfs: ProjectFs,
  method: string,
  url: URL,
  body: string,
): Promise<ProjectApiResponse | null> {
  const route = url.pathname.replace(/^\/__api\//, '').replace(/\/$/, '');
  try {
    switch (route) {
      // POST: base entity definitions (array)
      case 'entities': {
        if (method !== 'POST') return null;
        const parsed = JSON.parse(body);
        if (!Array.isArray(parsed)) return fail(400, 'Expected JSON array.');
        await pfs.writeText('public/data/entities.json', `${JSON.stringify(parsed, null, 2)}\n`);
        return ok({ count: parsed.length });
      }

      // GET / POST ?id=<id>: one scene file
      case 'scene': {
        const id = url.searchParams.get('id') ?? '';
        if (!ID_RE.test(id)) return fail(400, `Invalid scene id '${id}'.`);
        const rel = `public/data/scenes/${id}.json`;
        if (method === 'GET') {
          const text = await pfs.readText(rel);
          return text === null ? fail(404, `No scene file for '${id}'.`) : raw(text);
        }
        if (method !== 'POST') return fail(405, 'Use GET or POST.');
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.size || !parsed.ground) {
          return fail(400, 'Expected a scene object with size and ground.');
        }
        await pfs.writeText(rel, `${formatJson(parsed)}\n`);
        return ok({ path: rel });
      }

      // POST [{ id, name }]: scenes/index.json (Create New Scene)
      case 'scene-index': {
        if (method !== 'POST') return fail(405, 'Use POST.');
        const list = JSON.parse(body);
        const valid = Array.isArray(list) && list.length > 0 && list.every((e) =>
          e && typeof e.id === 'string' && ID_RE.test(e.id) && typeof e.name === 'string');
        if (!valid) return fail(400, 'Expected a non-empty [{ id, name }] list.');
        const entries = (list as { id: string; name: string }[]).map((e) => ({ id: e.id, name: e.name }));
        await pfs.writeText('public/data/scenes/index.json', `${formatJson(entries)}\n`);
        return ok();
      }

      // POST ?id=<id> { name }: renames the scene in index.json and in its own file
      case 'scene-rename': {
        if (method !== 'POST') return fail(405, 'Use POST.');
        const id = url.searchParams.get('id') ?? '';
        const rel = `public/data/scenes/${id}.json`;
        const sceneText = ID_RE.test(id) ? await pfs.readText(rel) : null;
        if (sceneText === null) return fail(404, `No scene file for '${id}'.`);
        const name = String(JSON.parse(body)?.name ?? '').trim();
        if (!name) return fail(400, 'Expected { name }.');
        const scene = JSON.parse(sceneText);
        scene.name = name;
        await pfs.writeText(rel, `${formatJson(scene)}\n`);
        const indexRel = 'public/data/scenes/index.json';
        const list = JSON.parse((await pfs.readText(indexRel)) ?? '[]') as { id: string; name: string }[];
        const entry = list.find((e) => e.id === id);
        if (entry) entry.name = name;
        else list.push({ id, name });
        await pfs.writeText(indexRel, `${formatJson(list)}\n`);
        return ok();
      }

      // POST ?id=<id>: deletes the scene file and its entry in index.json (the last scene can't be deleted)
      case 'scene-delete': {
        if (method !== 'POST') return fail(405, 'Use POST.');
        const id = url.searchParams.get('id') ?? '';
        if (!ID_RE.test(id)) return fail(400, `Invalid scene id '${id}'.`);
        const indexRel = 'public/data/scenes/index.json';
        const list = JSON.parse((await pfs.readText(indexRel)) ?? '[]') as { id: string; name: string }[];
        const rest = list.filter((e) => e.id !== id);
        if (rest.length === 0) return fail(400, 'The last scene can\'t be deleted.');
        await pfs.writeText(indexRel, `${formatJson(rest)}\n`);
        await pfs.deleteFile(`public/data/scenes/${id}.json`);
        return ok();
      }

      // GET / POST { gridHints }: per-asset frame / grid overrides of the Asset Catalog
      case 'catalog-overrides':
        return await jsonFileRoute(pfs, method, body, 'public/data/catalog-overrides.json', '{"gridHints":{}}',
          (v) => (typeof v.gridHints === 'object' && !Array.isArray(v) ? null : 'Expected { gridHints: { [assetId]: GridHint } }.'),
          (v) => JSON.stringify(v, null, 2),
          (v) => ({ count: Object.keys(v.gridHints as object).length }));

      // POST { name, png: base64, meta }: baked glyph atlas (Text Lab)
      case 'font-atlas': {
        if (method !== 'POST') return null;
        const parsed = JSON.parse(body);
        const name = String(parsed?.name ?? '');
        if (!ID_RE.test(name) || typeof parsed.png !== 'string' || typeof parsed.meta !== 'object') {
          return fail(400, 'Expected { name: [A-Za-z0-9_-]+, png: base64, meta: object }.');
        }
        await pfs.writeBytes(`public/fonts/baked/${name}.png`, base64ToBytes(parsed.png));
        await pfs.writeText(`public/fonts/baked/${name}.json`, `${JSON.stringify(parsed.meta)}\n`);
        return ok({ path: `public/fonts/baked/${name}` });
      }

      // POST { path: 'library/<...>.png', png: base64, data: object, register?: { fromUrl } }: a spritesheet and its
      // animation sidecar (<name>.json, src/spriteAnimations.ts) from the Sprite editor. `register` (Save as, a new
      // layer) adds the new image to public/library/catalog.json, copying the catalog entry of the sheet it was made
      // from. `dataOnly: true` (no png) writes only the sidecar JSON.
      case 'sprite-sheet': {
        if (method !== 'POST') return fail(405, 'Use POST.');
        const parsed = JSON.parse(body);
        const path = String(parsed?.path ?? '');
        if (!/^library\/[A-Za-z0-9_\-./ ]+\.png$/.test(path) || path.split('/').some((p) => p === '..' || p === '.' || !p)) {
          return fail(400, `Invalid sheet path '${path}' (expected library/<folders>/<name>.png).`);
        }
        // `data` null: a plain image with no animation data, only the PNG is written
        const hasData = !!parsed.data && typeof parsed.data === 'object';
        if (!hasData && (parsed.data !== null || parsed.dataOnly === true)) {
          return fail(400, 'Expected { path, png: base64, data: object | null }.');
        }
        if (parsed.dataOnly === true) {
          // Only the animation JSON (e.g. the sheet's layer links changed, its pixels are left as they are on disk)
          await pfs.writeText(`public/${path.replace(/\.png$/, '.json')}`, `${formatJson(parsed.data)}\n`);
          return ok({ path: `public/${path.replace(/\.png$/, '.json')}` });
        }
        if (typeof parsed.png !== 'string') return fail(400, 'Expected { path, png: base64, data: object }.');
        const bytes = base64ToBytes(parsed.png);
        await pfs.writeBytes(`public/${path}`, bytes);
        if (hasData) await pfs.writeText(`public/${path.replace(/\.png$/, '.json')}`, `${formatJson(parsed.data)}\n`);
        const fromUrl = typeof parsed.register?.fromUrl === 'string' ? parsed.register.fromUrl as string : null;
        if (fromUrl) {
          const catRel = 'public/library/catalog.json';
          const catText = await pfs.readText(catRel);
          if (catText !== null) {
            const cat = JSON.parse(catText);
            const items = Array.isArray(cat.items) ? cat.items as Record<string, unknown>[] : [];
            const id = path.slice('library/'.length);
            const from = items.find((i) => i.url === fromUrl);
            if (from && !items.some((i) => i.id === id)) {
              const cell = parsed.data?.cell as { w?: number; h?: number } | undefined;
              const w = Number(parsed.width) || Number(from.width), h = Number(parsed.height) || Number(from.height);
              const fw = Number(cell?.w), fh = Number(cell?.h);
              const grid = fw > 0 && fh > 0 && w % fw === 0 && h % fh === 0
                ? { cols: w / fw, rows: h / fh, frameW: fw, frameH: fh, axis: 'row', frameCount: w / fw, layout: `${w / fw}x${h / fh} (${fw}x${fh})` }
                : from.gridHint ?? null;
              const parts = id.replace(/\.png$/, '').split('/');
              items.push({
                ...from, id, name: parts.slice(-2).join(' / '), path: `public/${path}`, url: `/${path}`,
                width: w, height: h, sizeBytes: bytes.length, gridHint: grid,
              });
              items.sort((a, b) => String(a.category).localeCompare(String(b.category))
                || String(a.packId).localeCompare(String(b.packId)) || String(a.id).localeCompare(String(b.id)));
              cat.items = items;
              cat.totalCount = items.length;
              await pfs.writeText(catRel, `${JSON.stringify(cat, null, 2)}\n`);
            }
          }
        }
        return ok({ path: `public/${path}` });
      }

      // GET: names of the baked atlases (a .json with its .png)
      case 'font-atlases': {
        const files = await pfs.listFiles('public/fonts/baked');
        const names = files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
          .filter((n) => files.includes(`${n}.png`));
        return ok({ names });
      }

      case 'text-styles':
        return await jsonFileRoute(pfs, method, body, 'public/data/textStyles.json', '{"version":1,"styles":[]}',
          (v) => (Array.isArray(v.styles) ? null : 'Expected { version, styles: [] }.'),
          (v) => formatJson(v),
          (v) => ({ count: (v.styles as unknown[]).length }));

      case 'variables':
        return await jsonFileRoute(pfs, method, body, 'public/data/variables.json', '{"version":1,"variables":[]}',
          (v) => (Array.isArray(v.variables) ? null : 'Expected { version, variables: [] }.'),
          (v) => formatJson(v),
          (v) => ({ count: (v.variables as unknown[]).length }));

      case 'sequences':
        return await jsonFileRoute(pfs, method, body, 'public/data/sequences.json',
          '{"version":1,"sequences":[]}',
          (v) => (Array.isArray(v.sequences) ? null : 'Expected { version, sequences: [] }.'),
          (v) => formatJson(v),
          (v) => ({ sequences: (v.sequences as unknown[]).length }));

      case 'lighting-presets':
        if (method !== 'POST') return fail(405, 'Use POST.');
        return await jsonFileRoute(pfs, method, body, 'public/data/lightingPresets.json', '',
          (v) => (Array.isArray(v.presets) ? null : 'Expected { version, presets: [] }.'),
          (v) => formatJson(v),
          (v) => ({ count: (v.presets as unknown[]).length }));

      default:
        return null;
    }
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : String(err));
  }
}
