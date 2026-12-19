// Shared top bar for the dev tools: Scene · Catalog · Text · Sequences · Sprites navigation on the left, a centered slot
// (e.g. the Scene's Play / Pause / Reset / Stop toolbar) and a right slot for page actions (Save, Discard...).
//
// Usage: put `<header id="app-topbar"></header>` (optionally with `.tb-center` / `.tb-right` children holding
// the page's own controls) at the top of <body>, then call `mountTopbar('<page>')`.
//
// Pages with unsaved changes show in bold with a `*`: the open page through setTopbarDirty(), the others through the
// drafts they left in this browser tab (src/editorDrafts.ts).

import { hasDraft, onDraftsChanged, type DraftKey } from './editorDrafts';
import { createStorageBadge, STORAGE_BADGE_CSS } from './projectStorage';

export type TopbarPage = 'scene' | 'catalog' | 'text' | 'sequences' | 'sprites';

// Relative to the site's base path ('/' in dev, '/<repo>/' on GitHub Pages)
const BASE = import.meta.env.BASE_URL;
const NAV: { page: TopbarPage; label: string; href: string }[] = [
  { page: 'scene', label: 'Scene', href: BASE },
  { page: 'catalog', label: 'Catalog', href: `${BASE}catalog.html` },
  { page: 'text', label: 'Text', href: `${BASE}texts.html` },
  { page: 'sequences', label: 'Sequences', href: `${BASE}sequences.html` },
  { page: 'sprites', label: 'Sprites', href: `${BASE}sprites.html` },
];

/** The drafts each page restores on load (base entities are edited by the Scene and the Sequence editor). */
const PAGE_DRAFTS: Record<TopbarPage, DraftKey[]> = {
  scene: ['scene', 'entities'],
  catalog: ['catalog'],
  text: ['text'],
  sequences: ['sequences', 'entities'],
  sprites: ['sprites'],
};

export const TOPBAR_HEIGHT = 40;

const TOPBAR_CSS = `
:root { --topbar-h: ${TOPBAR_HEIGHT}px; }
#app-topbar {
  height: var(--topbar-h); flex-shrink: 0; box-sizing: border-box;
  display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px;
  padding: 0 12px; background: #18181c; border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; color: #e4e4e7;
  font-variant-numeric: tabular-nums; position: relative; z-index: 30;
}
#app-topbar .tb-left, #app-topbar .tb-center, #app-topbar .tb-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
#app-topbar .tb-right { justify-content: flex-end; }
#app-topbar .tb-brand { font-weight: 600; font-size: 12.5px; color: #f4f4f5; margin-right: 8px; letter-spacing: 0.01em; }
#app-topbar .tb-nav {
  color: #9898a2; text-decoration: none; font-size: 11.5px; font-weight: 500;
  padding: 4px 10px; border: 1px solid transparent; border-radius: 3px;
}
#app-topbar .tb-nav:hover { color: #e4e4e7; background: #2a2a30; }
#app-topbar .tb-nav.active { color: #fff; background: #2c2c33; border-color: rgba(255, 255, 255, 0.18); }
#app-topbar .tb-nav.unsaved { font-weight: 700; color: #e4e4e7; }
#app-topbar .tb-nav.active.unsaved { color: #fff; }
/* Shared page actions (Undo / Redo, status pill, Save / Discard): Save turns green while there are unsaved changes */
#app-topbar .tb-btn, #app-topbar select {
  font: inherit; font-size: 11px; color: #e4e4e7; background: #1f1f23;
  border: 1px solid rgba(255,255,255,0.10); border-radius: 3px; padding: 3px 8px; cursor: pointer;
}
#app-topbar .tb-btn:hover:not(:disabled), #app-topbar select:hover { background: #28282d; border-color: rgba(255,255,255,0.18); }
#app-topbar .tb-btn:disabled { opacity: 0.4; cursor: default; }
#app-topbar .tb-btn.dirty { background: rgba(74, 185, 118, 0.24); border-color: rgba(96, 214, 142, 0.65); color: #d7ffe7; }
#app-topbar .save-pill { font: 11px ui-monospace, Consolas, monospace; color: #82828b; margin-right: 4px; white-space: nowrap; }
`;

export interface TopbarSlots {
  root: HTMLElement;
  center: HTMLElement;
  right: HTMLElement;
}

/** Fills `#app-topbar` (creating it at the top of <body> if missing) and returns its center / right slots. */
export function mountTopbar(active: TopbarPage): TopbarSlots {
  if (!document.getElementById('app-topbar-style')) {
    const style = document.createElement('style');
    style.id = 'app-topbar-style';
    style.textContent = TOPBAR_CSS + (__DEBUG__ ? STORAGE_BADGE_CSS : '');
    document.head.appendChild(style);
  }

  let root = document.getElementById('app-topbar');
  if (!root) {
    root = document.createElement('header');
    root.id = 'app-topbar';
    document.body.prepend(root);
  }
  document.body.classList.add('has-topbar');

  let center = root.querySelector<HTMLElement>(':scope > .tb-center');
  let right = root.querySelector<HTMLElement>(':scope > .tb-right');
  root.querySelector(':scope > .tb-left')?.remove();

  const left = document.createElement('nav');
  left.className = 'tb-left';
  left.innerHTML =
    `<span class="tb-brand">Jueguin</span>` +
    NAV.map((n) => `<a class="tb-nav${n.page === active ? ' active' : ''}" data-page="${n.page}" href="${n.href}">${n.label}</a>`).join('');
  // Where files are saved (dev server or project folder), see src/projectStorage.ts
  const badge = __DEBUG__ ? createStorageBadge() : null;
  if (badge) left.appendChild(badge);

  if (!center) {
    center = document.createElement('div');
    center.className = 'tb-center';
  }
  if (!right) {
    right = document.createElement('div');
    right.className = 'tb-right';
  }
  // Fixed order: left, center, right (grid columns)
  root.append(left, center, right);
  activePage = active;
  if (__DEBUG__) {
    if (!marksWatched) {
      marksWatched = true;
      onDraftsChanged(syncUnsavedMarks);
    }
    syncUnsavedMarks();
  }
  return { root, center, right };
}

let activePage: TopbarPage | null = null;
let activeDirty = false;
let marksWatched = false;

/** The open page has unsaved changes: its nav link turns bold with a `*`. */
export function setTopbarDirty(dirty: boolean): void {
  if (dirty === activeDirty) return;
  activeDirty = dirty;
  syncUnsavedMarks();
}

function syncUnsavedMarks(): void {
  for (const n of NAV) {
    const link = document.querySelector<HTMLAnchorElement>(`#app-topbar .tb-nav[data-page="${n.page}"]`);
    if (!link) continue;
    const unsaved = n.page === activePage ? activeDirty : PAGE_DRAFTS[n.page].some(hasDraft);
    link.classList.toggle('unsaved', unsaved);
    link.textContent = unsaved ? `${n.label} *` : n.label;
    link.title = unsaved ? `${n.label}: unsaved changes (kept while this browser tab stays open)` : '';
  }
}
