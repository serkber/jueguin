// Folder service worker: while a project folder is picked (src/projectStorage.ts), answers the site's static data
// requests (/data/..., /library/..., /fonts/..., /assets/...) with the files of that folder's public/ instead of
// the server's copies, so every <img>, fetch(), Audio and FontFace sees the user's own files. Saving goes through
// the page (projectStorage.ts runs the /__api routes against the folder), this worker only reads.
//
// Registered as a module worker with the site's base path as scope ('/' in dev, '/<repo>/' on GitHub Pages). Data
// files and code use root paths (/data/..., /library/...), so both /data/... and /<repo>/data/... are served.
// No folder picked = every request goes to the network as usual.

import { folderPermission, getProjectFolder } from './projectFolderDb';

interface FetchEventLike extends Event {
  request: Request;
  respondWith(response: Promise<Response>): void;
}
interface ExtendableEventLike extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface ServiceWorkerScopeLike {
  addEventListener(type: 'fetch', fn: (e: FetchEventLike) => void): void;
  addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEventLike) => void): void;
  addEventListener(type: 'message', fn: (e: MessageEvent) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  location: Location;
  registration: { scope: string };
}

const sw = self as unknown as ServiceWorkerScopeLike;
/** Site base path, e.g. '/' or '/jueguin/'. */
const BASE = new URL(sw.registration.scope).pathname;

/** Top-level public/ folders served from the picked folder. Missing files fall back to the network, except data/. */
const SERVED_DIRS = ['data', 'library', 'fonts', 'assets'];
const AUTHORITATIVE_DIRS = ['data'];

const CONTENT_TYPES: Record<string, string> = {
  json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain', md: 'text/markdown',
};

let folder: Promise<FileSystemDirectoryHandle | null> | null = null;
const currentFolder = () => (folder ??= getProjectFolder());

sw.addEventListener('install', (e) => e.waitUntil(sw.skipWaiting()));
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));
// The page posts this after picking or forgetting a folder
sw.addEventListener('message', (e) => {
  if (e.data === 'jueguin-folder-changed') folder = null;
});

async function fileAt(root: FileSystemDirectoryHandle, segments: string[]): Promise<File | null> {
  try {
    let dir = root;
    for (const seg of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(seg);
    return await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
  } catch {
    return null;
  }
}

async function serveFromFolder(request: Request, root: FileSystemDirectoryHandle, segments: string[]): Promise<Response> {
  const authoritative = AUTHORITATIVE_DIRS.includes(segments[0]);
  // The site's own copy lives under the base path
  const fromSite = () => fetch(new URL(BASE + segments.map(encodeURIComponent).join('/'), sw.location.origin).href);
  if ((await folderPermission(root)) !== 'granted') {
    // On a new visit the browser asks for the folder again, and the page's own code bundles (/<base>/assets/*.js,
    // the same top folder as the project's public/assets) must still load to show that "Reconnect" screen.
    if (!authoritative) return fromSite();
    return new Response('Project folder permission not granted. Reload the page and reconnect the folder.', { status: 503 });
  }
  const file = await fileAt(root, ['public', ...segments]);
  if (!file) {
    if (authoritative) return new Response('Not found in the project folder.', { status: 404 });
    return fromSite();
  }
  const ext = segments[segments.length - 1].split('.').pop()?.toLowerCase() ?? '';
  return new Response(file, {
    headers: {
      'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
}

sw.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin || url.searchParams.has('import')) return;
  const pathname = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length - 1) : url.pathname;
  const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (segments.length < 2 || !SERVED_DIRS.includes(segments[0]) || segments.includes('..')) return;
  e.respondWith((async () => {
    const root = await currentFolder();
    return root ? serveFromFolder(request, root, segments) : fetch(request);
  })());
});
