import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { handleProjectApi, type ProjectFs } from './src/projectApi';

// COOP/COEP headers enable SharedArrayBuffer for multi-threaded Web Workers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// Lets the folder service worker (served from /src/storageSw.ts in dev) control the whole site.
const serviceWorkerScope = { 'Service-Worker-Allowed': '/' };

/** Node file system access for the shared project API, rooted at the project folder. */
function nodeProjectFs(root: string): ProjectFs {
  const abs = (rel: string) => path.resolve(root, rel);
  return {
    async readText(rel) {
      return fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf-8') : null;
    },
    async writeText(rel, text) {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), text, 'utf-8');
    },
    async writeBytes(rel, bytes) {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), bytes);
    },
    async listFiles(rel) {
      const dir = abs(rel);
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : [];
    },
    async deleteFile(rel) {
      fs.rmSync(abs(rel), { force: true });
    },
  };
}

/**
 * Dev-only project save API (`/__api/entities`, `scene`, `scene-index`, `scene-rename`, `scene-delete`, `catalog-overrides`,
 * `font-atlas`, `font-atlases`, `text-styles`, `sequences`, `variables`, `lighting-presets`). The routes live in
 * src/projectApi.ts, shared with the folder service worker used when the editors run without this server.
 */
function projectApiPlugin(): Plugin {
  return {
    name: 'jueguin-project-api',
    configureServer(server) {
      const pfs = nodeProjectFs(process.cwd());
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/__api/')) return next();
        let body = '';
        req.on('data', (chunk) => { body += String(chunk); });
        req.on('end', () => {
          const url = new URL(req.url ?? '', 'http://localhost');
          handleProjectApi(pfs, req.method ?? 'GET', url, body).then((result) => {
            if (!result) return next();
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = result.status;
            res.end(result.body);
          }, next);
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
 * Editor builds only: a plain inline script in every page's <head>, outside the bundles and outside the folder
 * service worker's reach. If the page hasn't reached the project-folder step after a few seconds (a stale service
 * worker blocking the code, a start-up that hangs), it says where it stopped and offers to reset the service worker
 * and reload. Stages come from `window.__jueguinBoot` (src/projectBoot.ts, src/projectStorage.ts).
 */
function bootWatchdogPlugin(isDebug: boolean): Plugin {
  const script = `(() => {
  setTimeout(() => {
    const stage = window.__jueguinBoot;
    if (stage === 'done' || stage === 'screen') return;
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;background:#111114;font:12px/1.5 system-ui,sans-serif;color:#e4e4e7';
    box.innerHTML = '<div style="width:440px;max-width:calc(100vw - 32px);padding:20px 22px;background:#18181c;border:1px solid rgba(255,255,255,.1);border-radius:4px;user-select:text">'
      + '<h1 style="margin:0 0 8px;font-size:14px">The editor did not start</h1>'
      + '<p style="color:#a1a1aa;margin:0 0 12px">Stopped at: <code></code>. A service worker left by an older version of the editors can block it. Resetting it does not touch your project folder.</p>'
      + '<button style="font:inherit;color:#d7ffe7;background:rgba(74,185,118,.24);border:1px solid rgba(96,214,142,.65);border-radius:3px;padding:5px 12px;cursor:pointer">Reset and reload</button></div>';
    box.querySelector('code').textContent = stage ? String(stage) : 'loading the code (it never ran)';
    box.querySelector('button').onclick = async () => {
      if ('serviceWorker' in navigator) for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
      location.reload();
    };
    document.body.appendChild(box);
  }, 8000);
})();`;
  return {
    name: 'jueguin-boot-watchdog',
    transformIndexHtml(html) {
      return isDebug ? html.replace('</head>', `<script>${script}</script>\n</head>`) : html;
    },
  };
}

export default defineConfig(({ mode }) => {
  // Compile-time debug directive: true in dev (or `vite build --mode debug`), false in production builds.
  // Rollup/esbuild dead-code eliminates every `if (__DEBUG__)` block and strips `#ifdef DEBUG` in WGSL!
  const isDebug = mode !== 'production';

  return {
    plugins: [projectApiPlugin(), assetOpenPlugin(), bootWatchdogPlugin(isDebug)],
    define: {
      __DEBUG__: JSON.stringify(isDebug),
    },
    server: { headers: { ...crossOriginIsolation, ...serviceWorkerScope } },
    preview: { headers: crossOriginIsolation },
    build: {
      rollupOptions: {
        input: isDebug
          ? {
            main: 'index.html', catalog: 'catalog.html', text: 'text.html', texts: 'texts.html', sequences: 'sequences.html',
            sprites: 'sprites.html',
            // Folder service worker (src/projectStorage.ts): must sit at the site root to control every page
            'storage-sw': 'src/storageSw.ts',
          }
          : { main: 'index.html' },
        output: {
          entryFileNames: (chunk) => (chunk.name === 'storage-sw' ? 'storage-sw.js' : 'assets/[name]-[hash].js'),
        },
      },
    },
  };
});
