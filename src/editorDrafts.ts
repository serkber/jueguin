// __DEBUG__-only editor drafts: what an editor page has not saved yet survives going to another editor page (top bar
// Scene · Catalog · Text · Sequences) and reloading, so switching pages doesn't ask to confirm losing changes.
//
// Drafts live in sessionStorage: one browser tab keeps its own (two tabs on the same editor never overwrite each
// other's), and closing the tab drops them, so closing (or leaving the site) still asks first. Each page:
//   - writes its draft (or null when it has nothing unsaved) when its dirty state changes, after Save / Discard and
//     when the page unloads (installDraftGuard),
//   - reads it once on load, on top of the files as they are on disk (an undo step back to the file),
//   - and the top bar shows every page holding unsaved changes in bold with a `*` (src/topbar.ts).
//
// Base entities (entities.json) are edited by both the Scene and the Sequence editor: their unsaved edits are one
// shared draft (`entities`), merged per entity over the file on load (mergeEntityDefs), so both pages see them.

import { cloneEntity, mergeEntityDefs, type EntityDef } from './entities';

export type DraftKey = 'scene' | 'entities' | 'sequences' | 'text' | 'catalog' | 'sprites';

const PREFIX = 'jueguin.draft.';
const VIEW_PREFIX = 'jueguin.view.';

const listeners = new Set<() => void>();

/** Calls `fn` whenever a draft is written or removed (the top bar's unsaved markers). */
export function onDraftsChanged(fn: () => void): void {
  listeners.add(fn);
}

export function hasDraft(key: DraftKey): boolean {
  try {
    return sessionStorage.getItem(PREFIX + key) !== null;
  } catch {
    return false;
  }
}

export function readDraft<T>(key: DraftKey): T | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Stores `value` as the page's draft (null removes it). False when it couldn't be stored (storage full). */
export function writeDraft(key: DraftKey, value: unknown): boolean {
  const had = hasDraft(key);
  let ok = true;
  try {
    if (value === null || value === undefined) sessionStorage.removeItem(PREFIX + key);
    else sessionStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[drafts] Could not keep the unsaved ${key} changes for other pages:`, err);
    // A stale draft must not come back later
    try { sessionStorage.removeItem(PREFIX + key); } catch { /* storage unavailable */ }
    ok = false;
  }
  if (had !== hasDraft(key)) for (const fn of listeners) fn();
  return ok;
}

/** A small piece of per-tab view state (open scene, selected asset...), kept like the drafts. */
export function readViewState(name: string): string | null {
  try {
    return sessionStorage.getItem(VIEW_PREFIX + name);
  } catch {
    return null;
  }
}

export function writeViewState(name: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(VIEW_PREFIX + name);
    else sessionStorage.setItem(VIEW_PREFIX + name, value);
  } catch { /* storage unavailable */ }
}

// ---------- Shared base entity draft ----------

interface EntitiesDraft {
  version: 1;
  /** Every base entity as the page had it. */
  defs: readonly EntityDef[];
  /** Each entity as it was on disk when the page loaded it (which ones the page changed, see mergeEntityDefs). */
  baseline: [string, string][];
}

/** Stores the unsaved base entity edits (`dirty` false removes them). */
export function writeEntitiesDraft(dirty: boolean, defs: readonly EntityDef[], baseline: ReadonlyMap<string, string>): boolean {
  return writeDraft('entities', dirty ? { version: 1, defs, baseline: [...baseline] } satisfies EntitiesDraft : null);
}

/**
 * The base entities with the unsaved edits of the entity draft applied over `disk` (per entity: the draft's version
 * where it changed it, the file's otherwise), or null when there is no draft. New objects, safe to hand to a level.
 */
export function applyEntitiesDraft(disk: readonly EntityDef[]): EntityDef[] | null {
  const draft = readDraft<EntitiesDraft>('entities');
  if (!draft || !Array.isArray(draft.defs) || !Array.isArray(draft.baseline)) return null;
  return mergeEntityDefs(draft.defs, new Map(draft.baseline), disk).map(cloneEntity);
}

// ---------- Leaving the page ----------

/** Set for a moment when the page is about to be replaced by another page of this site in the same tab. */
let staysInTab = false;
let staysTimer = 0;
let navWatchInstalled = false;

function markStaysInTab(): void {
  staysInTab = true;
  window.clearTimeout(staysTimer);
  // A cancelled navigation doesn't leave the flag on
  staysTimer = window.setTimeout(() => { staysInTab = false; }, 3000);
}

function installNavigationWatch(): void {
  if (navWatchInstalled) return;
  navWatchInstalled = true;
  // Links to other pages of the site opened in this tab (top bar Scene · Catalog · Text · Sequences, Text Lab...)
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    if (new URL(a.href, location.href).origin === location.origin) markStaysInTab();
  }, true);
  // Reload keeps sessionStorage too
  window.addEventListener('keydown', (e) => {
    if (e.code === 'F5' || ((e.ctrlKey || e.metaKey) && e.code === 'KeyR')) markStaysInTab();
  }, true);
}

/**
 * Keeps a page's unsaved changes when it unloads: `store()` writes its drafts (true = stored). Going to another page of
 * the site in this tab (or reloading with F5 / Ctrl+R) then needs no confirmation; closing the tab or leaving the
 * site still asks while `isDirty()`, since the tab's drafts go with it.
 */
export function installDraftGuard(opts: { isDirty: () => boolean; store: () => boolean; signal?: AbortSignal }): void {
  installNavigationWatch();
  window.addEventListener('beforeunload', (e) => {
    const stored = opts.store();
    if (!opts.isDirty() || (stored && staysInTab)) return;
    e.preventDefault();
    e.returnValue = '';
  }, { signal: opts.signal });
  // Back / forward cache and mobile browsers may skip beforeunload
  window.addEventListener('pagehide', () => { opts.store(); }, { signal: opts.signal });
}
