// Where the editors read and save the project's files:
//   - 'server': the Vite dev server (`npx vite`): static files + the /__api routes of vite.config.ts.
//   - 'folder': a project folder the user picked in Chrome / Edge (File System Access API), for running the editors
//     from a static site with no server. The folder service worker (src/storageSw.ts) serves public/ files from it,
//     and fetch() calls to /__api/... are answered here by the same routes (src/projectApi.ts) run on the folder.
//
// `initProjectStorage()` runs before a page loads any data (src/projectBoot.ts). Without a dev server and with no
// folder picked yet, it shows the "Open project folder" screen and waits.

import { handleProjectApi, type ProjectFs } from './projectApi';
import { clearProjectFolder, folderPermission, getProjectFolder, setProjectFolder } from './projectFolderDb';

export type ProjectStorageMode = 'server' | 'folder';

let mode: ProjectStorageMode = 'server';
let folderName = '';
let serverAvailable = true;

export function projectStorageMode(): ProjectStorageMode {
  return mode;
}

/** Site base path: '/' in dev, '/<repo>/' on GitHub Pages. The worker controls every page under it. */
const BASE = import.meta.env.BASE_URL;
const SW_URL = import.meta.env.DEV ? '/src/storageSw.ts' : `${BASE}storage-sw.js`;
const RELOAD_GUARD_KEY = 'jueguin.projectStorage.reloaded';
/** GitHub repo ("owner/name") whose ZIP the start screen offers; set by the Pages workflow (VITE_GITHUB_REPO). */
const GITHUB_REPO: string = import.meta.env.VITE_GITHUB_REPO || 'serkber/jueguin';
const PROJECT_ZIP_URL = `https://github.com/${GITHUB_REPO}/archive/refs/heads/main.zip`;

type DirHandle = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };

function folderSupported(): boolean {
  return 'serviceWorker' in navigator && 'showDirectoryPicker' in window;
}

/** True when the Vite dev server's project API answers (false on a static host). */
async function hasDevServer(): Promise<boolean> {
  try {
    const res = await fetch('/__api/font-atlases', { cache: 'no-store' });
    if (!res.ok) return false;
    const body = await res.json() as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}

// --- Folder file access -------------------------------------------------------------------------------------

async function dirAt(root: FileSystemDirectoryHandle, segments: string[], create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    let dir = root;
    for (const seg of segments) dir = await dir.getDirectoryHandle(seg, { create });
    return dir;
  } catch {
    return null;
  }
}

function splitPath(rel: string): string[] {
  const segments = rel.split('/').filter(Boolean);
  if (segments.includes('..')) throw new Error(`Invalid project path '${rel}'.`);
  return segments;
}

function folderFs(root: FileSystemDirectoryHandle): ProjectFs {
  const write = async (rel: string, data: string | Uint8Array): Promise<void> => {
    const segments = splitPath(rel);
    const dir = await dirAt(root, segments.slice(0, -1), true);
    if (!dir) throw new Error(`Could not create the folder of '${rel}'.`);
    const file = await dir.getFileHandle(segments[segments.length - 1], { create: true });
    const out = await file.createWritable();
    await out.write(data as FileSystemWriteChunkType);
    await out.close();
  };
  return {
    async readText(rel) {
      const segments = splitPath(rel);
      const dir = await dirAt(root, segments.slice(0, -1), false);
      try {
        return dir ? await (await (await dir.getFileHandle(segments[segments.length - 1])).getFile()).text() : null;
      } catch {
        return null;
      }
    },
    writeText: write,
    writeBytes: write,
    async listFiles(rel) {
      const dir = await dirAt(root, splitPath(rel), false) as DirHandle | null;
      const names: string[] = [];
      if (dir) for await (const entry of dir.values()) if (entry.kind === 'file') names.push(entry.name);
      return names;
    },
    async deleteFile(rel) {
      const segments = splitPath(rel);
      const dir = await dirAt(root, segments.slice(0, -1), false);
      try {
        await dir?.removeEntry(segments[segments.length - 1]);
      } catch (err) {
        if ((err as DOMException)?.name !== 'NotFoundError') throw err;
      }
    },
  };
}

/** Answers fetch() calls to /__api/... from the picked folder; other requests go out unchanged. */
function installFolderApi(root: FileSystemDirectoryHandle): void {
  const pfs = folderFs(root);
  const networkFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/__api/')) return networkFetch(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const body = init?.body != null ? await new Response(init.body).text() : input instanceof Request ? await input.text() : '';
    const result = await handleProjectApi(pfs, method, url, body);
    const headers = { 'Content-Type': 'application/json' };
    if (!result) {
      return new Response(JSON.stringify({ ok: false, error: 'Only available with the dev server.' }), { status: 501, headers });
    }
    return new Response(result.body, { status: result.status, headers });
  };
}

/** Start-up stage shown by the boot watchdog (vite.config.ts) if the page hangs; 'screen' = waiting for the user. */
function bootStage(stage: string): void {
  (window as unknown as { __jueguinBoot?: string }).__jueguinBoot = stage;
}

// --- Service worker -----------------------------------------------------------------------------------------

/** Registers the folder service worker and waits until it controls this page. */
async function ensureFolderWorker(): Promise<void> {
  bootStage('registering the folder service worker');
  // updateViaCache 'none' + update(): pick up a new worker (and its imports) as soon as a new version is published
  const reg = await navigator.serviceWorker.register(SW_URL, { type: 'module', scope: BASE, updateViaCache: 'none' });
  reg.update().catch(() => {});
  bootStage('waiting for the folder service worker to start');
  await navigator.serviceWorker.ready;
  bootStage('waiting for the folder service worker to control the page');
  reg.active?.postMessage('jueguin-folder-changed');
  if (navigator.serviceWorker.controller) {
    sessionStorage.removeItem(RELOAD_GUARD_KEY);
    return;
  }
  // First install: the worker claims open pages on activation
  const claimed = await new Promise<boolean>((resolve) => {
    navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true });
    setTimeout(() => resolve(!!navigator.serviceWorker.controller), 3000);
  });
  if (claimed) return;
  // A hard reload (Ctrl+Shift+R) bypasses service workers: reload once normally
  if (!sessionStorage.getItem(RELOAD_GUARD_KEY)) {
    sessionStorage.setItem(RELOAD_GUARD_KEY, '1');
    location.reload();
    await new Promise(() => {});
  }
  throw new Error('The folder service worker does not control this page.');
}

async function stopFolderWorker(): Promise<void> {
  for (const reg of await navigator.serviceWorker.getRegistrations()) {
    if (reg.active?.scriptURL.endsWith(SW_URL)) await reg.unregister();
  }
}

// --- Folder picking -----------------------------------------------------------------------------------------

/** Lets the user pick the project folder (the one holding public/data). Throws with a readable message. */
async function pickFolder(): Promise<FileSystemDirectoryHandle> {
  const picker = (window as unknown as {
    showDirectoryPicker(o: { id: string; mode: 'readwrite' }): Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  const handle = await picker({ id: 'jueguin-project', mode: 'readwrite' });
  if (!(await dirAt(handle, ['public', 'data'], false))) {
    throw new Error(`"${handle.name}" is not a Jueguin project folder: it has no public/data folder inside. Pick the folder you downloaded (the one with index.html and public/).`);
  }
  if ((await folderPermission(handle)) !== 'granted' && (await folderPermission(handle, true)) !== 'granted') {
    throw new Error('The browser did not allow editing that folder.');
  }
  return handle;
}

/** Picks a (new) project folder and reloads the page with it. */
export async function changeProjectFolder(): Promise<void> {
  const handle = await pickFolder();
  await setProjectFolder(handle);
  await ensureFolderWorker();
  location.reload();
}

/** Stops using the picked folder (back to the dev server) and reloads. */
export async function forgetProjectFolder(): Promise<void> {
  await clearProjectFolder();
  await stopFolderWorker();
  location.reload();
}

// --- Start screen -------------------------------------------------------------------------------------------

const OVERLAY_CSS = `
#project-folder-overlay {
  position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center;
  background: #111114; font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; color: #e4e4e7;
}
#project-folder-overlay .pf-box {
  width: 440px; max-width: calc(100vw - 32px); padding: 20px 22px; background: #18181c;
  border: 1px solid rgba(255,255,255,0.10); border-radius: 4px; user-select: text;
}
#project-folder-overlay h1 { margin: 0 0 8px; font-size: 14px; font-weight: 600; color: #f4f4f5; }
#project-folder-overlay p { margin: 0 0 12px; color: #a1a1aa; }
#project-folder-overlay code { font: 11px ui-monospace, Consolas, monospace; color: #d4d4d8; }
#project-folder-overlay .pf-actions { display: flex; gap: 8px; margin-top: 16px; }
#project-folder-overlay button {
  font: inherit; font-size: 12px; color: #e4e4e7; background: #1f1f23; cursor: pointer;
  border: 1px solid rgba(255,255,255,0.12); border-radius: 3px; padding: 5px 12px;
}
#project-folder-overlay button:hover { background: #28282d; border-color: rgba(255,255,255,0.2); }
#project-folder-overlay button.primary { background: rgba(74,185,118,0.24); border-color: rgba(96,214,142,0.65); color: #d7ffe7; }
#project-folder-overlay .pf-error { margin-top: 12px; color: #fca5a5; white-space: pre-wrap; }
#project-folder-overlay ol { margin: 0 0 4px; padding-left: 20px; color: #a1a1aa; }
#project-folder-overlay li { margin-bottom: 6px; }
#project-folder-overlay a.pf-download {
  display: inline-block; margin-top: 4px; color: #e4e4e7; text-decoration: none; background: #1f1f23;
  border: 1px solid rgba(255,255,255,0.12); border-radius: 3px; padding: 4px 10px;
}
#project-folder-overlay a.pf-download:hover { background: #28282d; border-color: rgba(255,255,255,0.2); }
`;

interface OverlayAction {
  label: string;
  primary?: boolean;
  /** Resolves the screen with a folder, or throws to show the error and stay. */
  run: () => Promise<FileSystemDirectoryHandle | 'server'>;
}

function showStartScreen(title: string, html: string, actions: OverlayAction[]): Promise<FileSystemDirectoryHandle | 'server'> {
  const style = document.createElement('style');
  style.textContent = OVERLAY_CSS;
  const overlay = document.createElement('div');
  overlay.id = 'project-folder-overlay';
  overlay.innerHTML = `<div class="pf-box"><h1></h1><div class="pf-text">${html}</div><div class="pf-actions"></div><div class="pf-error"></div></div>`;
  overlay.querySelector('h1')!.textContent = title;
  const errorEl = overlay.querySelector<HTMLElement>('.pf-error')!;
  const attach = () => document.body.append(style, overlay);
  if (document.body) attach();
  else document.addEventListener('DOMContentLoaded', attach, { once: true });

  bootStage('screen');
  return new Promise((resolve) => {
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.textContent = action.label;
      if (action.primary) btn.className = 'primary';
      btn.addEventListener('click', () => {
        errorEl.textContent = '';
        action.run().then((result) => {
          bootStage('opening the project folder');
          overlay.remove();
          style.remove();
          resolve(result);
        }, (err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return; // picker closed
          errorEl.textContent = err instanceof Error ? err.message : String(err);
        });
      });
      overlay.querySelector('.pf-actions')!.appendChild(btn);
    }
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const pickAction = (label: string): OverlayAction => ({
  label,
  primary: true,
  run: async () => {
    const handle = await pickFolder();
    await setProjectFolder(handle);
    return handle;
  },
});

/**
 * Decides where this page reads and saves files, asking for the project folder when needed. Must finish before
 * the page fetches any project data.
 */
export async function initProjectStorage(): Promise<void> {
  if (!folderSupported()) {
    serverAvailable = await hasDevServer();
    if (serverAvailable) return;
    // A static host (GitHub Pages) without the File System Access API (Firefox, Safari, Brave by default): the
    // project's files can't be read, so say so instead of failing on the first texture.
    await showStartScreen('This browser can\'t open project folders',
      '<p>The editors read and save the project in a folder on your computer, and this browser doesn\'t let web ' +
      'pages do that.</p><p>Open this page in <b>Chrome</b> or <b>Edge</b> on a computer.</p>',
      []);
    return;
  }
  bootStage('reading the saved project folder');
  let handle = await getProjectFolder();

  if (!handle) {
    serverAvailable = await hasDevServer();
    if (serverAvailable) return;
    const picked = await showStartScreen('Jueguin editors',
      '<p>The editors work on a copy of the project on your computer. Everything you save is written there.</p>' +
      '<ol>' +
      `<li>Download the project (first time only).<br><a class="pf-download" href="${PROJECT_ZIP_URL}" download>Download project (ZIP)</a></li>` +
      '<li>Unzip it (right click → <code>Extract All…</code>).</li>' +
      '<li>Open the unzipped folder (the one with <code>public/</code> inside).</li>' +
      '</ol>',
      [pickAction('Open project folder…')]);
    if (picked === 'server') return;
    handle = picked;
  } else if ((await folderPermission(handle)) !== 'granted') {
    // The browser asks again after a restart: a click is needed to grant access
    serverAvailable = await hasDevServer();
    const stored = handle;
    const actions: OverlayAction[] = [
      {
        label: `Continue with "${stored.name}"`,
        primary: true,
        run: async () => {
          if ((await folderPermission(stored, true)) !== 'granted') throw new Error('The browser did not allow editing that folder.');
          return stored;
        },
      },
      { ...pickAction('Pick another folder…'), primary: false },
    ];
    if (serverAvailable) {
      actions.push({
        label: 'Use the dev server',
        run: async () => {
          await clearProjectFolder();
          await stopFolderWorker();
          return 'server';
        },
      });
    }
    const picked = await showStartScreen('Reconnect the project folder',
      `<p>Jueguin saves into <code>${escapeHtml(stored.name)}</code>. Allow the browser to edit it again to continue.</p>`,
      actions);
    if (picked === 'server') return;
    handle = picked;
  } else {
    serverAvailable = await hasDevServer();
  }

  await ensureFolderWorker();
  installFolderApi(handle);
  mode = 'folder';
  folderName = handle.name;
}

// --- Top bar badge ------------------------------------------------------------------------------------------

/** Small top-bar control showing where files are saved, with change / stop actions. */
export function createStorageBadge(): HTMLElement | null {
  if (!folderSupported()) return null;
  const wrap = document.createElement('span');
  wrap.className = 'tb-storage';
  const btn = document.createElement('button');
  btn.className = 'tb-btn';
  btn.textContent = mode === 'folder' ? `Folder: ${folderName}` : 'Dev server';
  btn.title = mode === 'folder'
    ? `Files are read from and saved to the folder "${folderName}". Click to change.`
    : 'Files are read from and saved by the dev server. Click to use a project folder instead.';
  const menu = document.createElement('div');
  menu.className = 'tb-storage-menu';
  menu.hidden = true;
  const item = (label: string, fn: () => Promise<void>) => {
    const b = document.createElement('button');
    b.className = 'tb-btn';
    b.textContent = label;
    b.addEventListener('click', () => {
      menu.hidden = true;
      fn().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        alert(err instanceof Error ? err.message : String(err));
      });
    });
    menu.appendChild(b);
  };
  item(mode === 'folder' ? 'Change folder…' : 'Open project folder…', changeProjectFolder);
  if (mode === 'folder' && serverAvailable) item('Use the dev server', forgetProjectFolder);
  btn.addEventListener('click', () => { menu.hidden = !menu.hidden; });
  document.addEventListener('pointerdown', (e) => {
    if (!wrap.contains(e.target as Node)) menu.hidden = true;
  });
  wrap.append(btn, menu);
  return wrap;
}

export const STORAGE_BADGE_CSS = `
#app-topbar .tb-storage { position: relative; margin-left: 8px; }
#app-topbar .tb-storage > .tb-btn { color: #9898a2; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#app-topbar .tb-storage-menu {
  position: absolute; top: calc(100% + 4px); left: 0; display: flex; flex-direction: column; gap: 4px;
  padding: 6px; background: #18181c; border: 1px solid rgba(255,255,255,0.12); border-radius: 3px; z-index: 40;
}
#app-topbar .tb-storage-menu[hidden] { display: none; }
#app-topbar .tb-storage-menu .tb-btn { text-align: left; white-space: nowrap; }
`;
