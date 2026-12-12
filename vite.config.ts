import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// COOP/COEP headers enable SharedArrayBuffer for multi-threaded Web Workers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Dev-only middleware letting the Scene editor's Save write public/data/entities.json (base entities). */
function entitiesSavePlugin(): Plugin {
  return {
    name: 'jueguin-entities-save',
    configureServer(server) {
      server.middlewares.use('/__api/entities', (req, res, next) => {
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (!Array.isArray(parsed)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected JSON array.' }));
              return;
            }
            const outPath = path.resolve(process.cwd(), 'public/data/entities.json');
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, count: parsed.length }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Pretty JSON for hand-readable data files: arrays of primitives (e.g. a row of ground tiles) and short
 * objects stay on one line, everything else is indented by 2 spaces.
 */
function formatJson(value: unknown, indent = ''): string {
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

/**
 * Dev-only scene file API used by the Scene editor:
 *   GET  /__api/scene?id=<id> -> public/data/scenes/<id>.json read straight from disk
 *   POST /__api/scene?id=<id> -> writes the posted scene object to public/data/scenes/<id>.json
 *   POST /__api/scene-index   -> writes public/data/scenes/index.json (Create New Scene)
 *   POST /__api/scene-rename?id=<id> -> renames a scene in index.json and in its file (Rename Current Scene)
 */
function sceneSavePlugin(): Plugin {
  const scenesDir = path.resolve(process.cwd(), 'public/data/scenes');
  const indexPath = path.join(scenesDir, 'index.json');
  const readBody = (req: import('http').IncomingMessage, done: (body: string) => void) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => done(body));
  };
  const fail = (res: import('http').ServerResponse, status: number, error: string) => {
    res.statusCode = status;
    res.end(JSON.stringify({ ok: false, error }));
  };
  return {
    name: 'jueguin-scene-save',
    configureServer(server) {
      // POST /__api/scene-index -> writes the posted [{ id, name }] list to public/data/scenes/index.json
      server.middlewares.use('/__api/scene-index', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') return fail(res, 405, 'Use POST.');
        readBody(req, (body) => {
          try {
            const list = JSON.parse(body);
            const valid = Array.isArray(list) && list.length > 0 && list.every((e) =>
              e && typeof e.id === 'string' && /^[A-Za-z0-9_-]+$/.test(e.id) && typeof e.name === 'string');
            if (!valid) return fail(res, 400, 'Expected a non-empty [{ id, name }] list.');
            fs.writeFileSync(indexPath, `${formatJson(list.map((e: { id: string; name: string }) => ({ id: e.id, name: e.name })))}\n`, 'utf-8');
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            fail(res, 500, err instanceof Error ? err.message : String(err));
          }
        });
      });
      // POST /__api/scene-rename?id=<id> { name } -> renames the scene in index.json and in its own file
      server.middlewares.use('/__api/scene-rename', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') return fail(res, 405, 'Use POST.');
        const id = new URL(req.url ?? '', 'http://localhost').searchParams.get('id') ?? '';
        const scenePath = path.join(scenesDir, `${id}.json`);
        if (!/^[A-Za-z0-9_-]+$/.test(id) || !fs.existsSync(scenePath)) return fail(res, 404, `No scene file for '${id}'.`);
        readBody(req, (body) => {
          try {
            const name = String(JSON.parse(body)?.name ?? '').trim();
            if (!name) return fail(res, 400, 'Expected { name }.');
            const scene = JSON.parse(fs.readFileSync(scenePath, 'utf-8'));
            scene.name = name;
            fs.writeFileSync(scenePath, `${formatJson(scene)}\n`, 'utf-8');
            const list = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as { id: string; name: string }[];
            const entry = list.find((e) => e.id === id);
            if (entry) entry.name = name;
            else list.push({ id, name });
            fs.writeFileSync(indexPath, `${formatJson(list)}\n`, 'utf-8');
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            fail(res, 500, err instanceof Error ? err.message : String(err));
          }
        });
      });

      server.middlewares.use('/__api/scene', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const url = new URL(req.url ?? '', 'http://localhost');
        const id = url.searchParams.get('id') ?? '';
        if (!/^[A-Za-z0-9_-]+$/.test(id)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error: `Invalid scene id '${id}'.` }));
          return;
        }
        const outPath = path.resolve(process.cwd(), 'public/data/scenes', `${id}.json`);
        if (req.method === 'GET') {
          if (!fs.existsSync(outPath)) {
            res.statusCode = 404;
            res.end(JSON.stringify({ ok: false, error: `No scene file for '${id}'.` }));
            return;
          }
          res.end(fs.readFileSync(outPath, 'utf-8'));
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Use GET or POST.' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.size || !parsed.ground) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected a scene object with size and ground.' }));
              return;
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${formatJson(parsed)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, path: `public/data/scenes/${id}.json` }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Dev-only middleware letting the Asset Catalog explicitly save per-asset frame/grid overrides
 * to public/data/catalog-overrides.json (kept outside public/library so re-fetching assets never wipes them).
 */
function catalogOverridesSavePlugin(): Plugin {
  return {
    name: 'jueguin-catalog-overrides-save',
    configureServer(server) {
      server.middlewares.use('/__api/catalog-overrides', (req, res, next) => {
        const outPath = path.resolve(process.cwd(), 'public/data/catalog-overrides.json');
        if (req.method === 'GET') {
          // Read straight from disk: Vite's public-file cache may not know about a file created after startup
          res.setHeader('Content-Type', 'application/json');
          res.end(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : '{"gridHints":{}}');
          return;
        }
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          try {
            const parsed = JSON.parse(body);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.gridHints !== 'object') {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected { gridHints: { [assetId]: GridHint } }.' }));
              return;
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, count: Object.keys(parsed.gridHints).length }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Dev-only text style API used by the Text editor (texts.html):
 *   GET  /__api/text-styles -> public/data/textStyles.json read straight from disk ({ version, styles: [] } if missing)
 *   POST /__api/text-styles -> writes the posted { version, styles } object
 *   GET  /__api/font-atlases -> { names } of the baked atlases in public/fonts/baked
 */
function textStylesSavePlugin(): Plugin {
  return {
    name: 'jueguin-text-styles-save',
    configureServer(server) {
      server.middlewares.use('/__api/font-atlases', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const dir = path.resolve(process.cwd(), 'public/fonts/baked');
        const names = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
            .filter((n) => fs.existsSync(path.join(dir, `${n}.png`)))
          : [];
        res.end(JSON.stringify({ ok: true, names }));
      });
      server.middlewares.use('/__api/text-styles', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const outPath = path.resolve(process.cwd(), 'public/data/textStyles.json');
        if (req.method === 'GET') {
          res.end(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : '{"version":1,"styles":[]}');
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Use GET or POST.' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.styles)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected { version, styles: [] }.' }));
              return;
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${formatJson(parsed)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, count: parsed.styles.length }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Dev-only middleware letting the Text Lab bake a glyph atlas:
 *   POST /__api/font-atlas { name, png: base64, meta } -> public/fonts/baked/<name>.png + <name>.json
 */
function fontAtlasSavePlugin(): Plugin {
  return {
    name: 'jueguin-font-atlas-save',
    configureServer(server) {
      server.middlewares.use('/__api/font-atlas', (req, res, next) => {
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          try {
            const parsed = JSON.parse(body);
            const name = String(parsed?.name ?? '');
            if (!/^[A-Za-z0-9_-]+$/.test(name) || typeof parsed.png !== 'string' || typeof parsed.meta !== 'object') {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected { name: [A-Za-z0-9_-]+, png: base64, meta: object }.' }));
              return;
            }
            const outDir = path.resolve(process.cwd(), 'public/fonts/baked');
            fs.mkdirSync(outDir, { recursive: true });
            fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(parsed.png, 'base64'));
            fs.writeFileSync(path.join(outDir, `${name}.json`), `${JSON.stringify(parsed.meta)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, path: `public/fonts/baked/${name}` }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Dev-only helpers for the Asset Catalog:
 *   GET /__api/root                                   -> { root } absolute project folder (for "copy full path")
 *   GET /__api/open-asset?path=public/library/...&mode=app|folder
 *       app    = open the file with the OS default app (e.g. the Windows Photos/paint program)
 *       folder = open Explorer with the file selected
 * Only files inside public/ can be opened.
 */
function assetOpenPlugin(): Plugin {
  return {
    name: 'jueguin-asset-open',
    configureServer(server) {
      const root = process.cwd();
      const publicDir = path.resolve(root, 'public');

      server.middlewares.use('/__api/root', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, root, sep: path.sep }));
      });

      server.middlewares.use('/__api/open-asset', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const url = new URL(req.url ?? '', 'http://localhost');
        const rel = url.searchParams.get('path') ?? '';
        const mode = url.searchParams.get('mode') === 'folder' ? 'folder' : 'app';
        const abs = path.resolve(root, rel);
        if (!abs.startsWith(publicDir + path.sep) || !fs.existsSync(abs)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error: `Not an asset inside public/: ${rel}` }));
          return;
        }
        try {
          const opts = { detached: true, stdio: 'ignore' as const, windowsVerbatimArguments: true };
          if (process.platform === 'win32') {
            const arg = mode === 'folder' ? `/select,"${abs}"` : `"${abs}"`;
            spawn('explorer.exe', [arg], opts).on('error', () => {}).unref();
          } else if (process.platform === 'darwin') {
            spawn('open', mode === 'folder' ? ['-R', abs] : [abs], opts).on('error', () => {}).unref();
          } else {
            spawn('xdg-open', [mode === 'folder' ? path.dirname(abs) : abs], opts).on('error', () => {}).unref();
          }
          res.end(JSON.stringify({ ok: true, path: abs }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
      });
    },
  };
}

/**
 * Dev-only dialogues API used by the Dialogue editor (dialogues.html):
 *   GET  /__api/dialogues -> public/data/dialogues.json read straight from disk
 *   POST /__api/dialogues -> writes { version, participants, dialogues } formatted cleanly
 */
function dialoguesSavePlugin(): Plugin {
  return {
    name: 'jueguin-dialogues-save',
    configureServer(server) {
      server.middlewares.use('/__api/dialogues', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const outPath = path.resolve(process.cwd(), 'public/data/dialogues.json');
        if (req.method === 'GET') {
          res.end(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : '{"version":1,"participants":[],"dialogues":[]}');
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Use GET or POST.' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.participants) || !Array.isArray(parsed.dialogues)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected { version, participants: [], dialogues: [] }.' }));
              return;
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${formatJson(parsed)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, dialogues: parsed.dialogues.length, participants: parsed.participants.length }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

/**
 * Dev-only lighting preset API used by the Scene Inspector (Lighting -> Preset):
 *   POST /__api/lighting-presets -> writes { version, presets: [] } to public/data/lightingPresets.json
 * (the file is read as a static asset, /data/lightingPresets.json).
 */
function lightingPresetsSavePlugin(): Plugin {
  return {
    name: 'jueguin-lighting-presets-save',
    configureServer(server) {
      server.middlewares.use('/__api/lighting-presets', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Use POST.' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.presets)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: 'Expected { version, presets: [] }.' }));
              return;
            }
            const outPath = path.resolve(process.cwd(), 'public/data/lightingPresets.json');
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, `${formatJson(parsed)}\n`, 'utf-8');
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, count: parsed.presets.length }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Compile-time debug directive: true in dev (or `vite build --mode debug`), false in production builds.
  // Rollup/esbuild dead-code eliminates every `if (__DEBUG__)` block and strips `#ifdef DEBUG` in WGSL!
  const isDebug = mode !== 'production';

  return {
    plugins: [entitiesSavePlugin(), sceneSavePlugin(), catalogOverridesSavePlugin(), fontAtlasSavePlugin(), textStylesSavePlugin(), dialoguesSavePlugin(), lightingPresetsSavePlugin(), assetOpenPlugin()],
    define: {
      __DEBUG__: JSON.stringify(isDebug),
    },
    server: { headers: crossOriginIsolation },
    preview: { headers: crossOriginIsolation },
    build: {
      rollupOptions: {
        input: isDebug
          ? { main: 'index.html', catalog: 'catalog.html', text: 'text.html', texts: 'texts.html', dialogues: 'dialogues.html' }
          : { main: 'index.html' },
      },
    },
  };
});
