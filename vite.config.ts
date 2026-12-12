import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// COOP/COEP headers enable SharedArrayBuffer for multi-threaded Web Workers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Dev-only middleware allowing Entity Editor to explicitly save to public/data/entities.json. */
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

export default defineConfig(({ mode }) => {
  // Compile-time debug directive: true in dev (or `vite build --mode debug`), false in production builds.
  // Rollup/esbuild dead-code eliminates every `if (__DEBUG__)` block and strips `#ifdef DEBUG` in WGSL!
  const isDebug = mode !== 'production';

  return {
    plugins: [entitiesSavePlugin(), catalogOverridesSavePlugin(), fontAtlasSavePlugin(), assetOpenPlugin()],
    define: {
      __DEBUG__: JSON.stringify(isDebug),
    },
    server: { headers: crossOriginIsolation },
    preview: { headers: crossOriginIsolation },
    build: {
      rollupOptions: {
        input: isDebug
          ? { main: 'index.html', catalog: 'catalog.html', entities: 'entities.html', text: 'text.html' }
          : { main: 'index.html' },
      },
    },
  };
});
