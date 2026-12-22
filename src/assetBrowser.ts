// Shared asset browser UI of the CC0 catalog: a filter list (search, pinned filters, categories, packs) and a
// thumbnail grid with a thumbnail-size slider and a background picker. The Catalog page (src/catalog.ts) puts the
// two parts in its left dock and centre stage; the Scene editor's texture picker (src/assetPicker.ts) puts them in
// its popup. Styles are injected once and use the dev tools' CSS variables (with fallbacks).

import {
  assetSizeLabel,
  matchesQuery,
  orderedCategories,
  shortPackName,
  type AssetItem,
  type CatalogData,
} from './assetCatalog';

const STYLE_ID = 'asset-browser-style';
const CSS = `
.ab-filters { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ab-search-row { padding: 6px 8px; border-bottom: 1px solid var(--line, rgba(255,255,255,0.06)); display: flex; gap: 4px; }
.ab-search-row input { flex: 1; min-width: 0; }
.ab-filter-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 3px 3px 8px; }
.ab-group-title {
  padding: 8px 8px 3px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em;
  color: var(--muted, #82828b);
}
.ab-row {
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  padding: 3px 7px; border-radius: 2px; cursor: pointer; font-size: 11.5px; color: #d4d4d8;
  border: 1px solid transparent; user-select: none;
}
.ab-row:hover { background: var(--bg-hover, #28282d); }
.ab-row.active { background: #2b2b32; border-color: rgba(255, 255, 255, 0.16); color: #fff; }
.ab-row .ab-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ab-row .ab-count { font: 10px ui-monospace, Consolas, monospace; color: var(--muted, #82828b); }

.ab-grid-host { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ab-grid-bar {
  display: flex; align-items: center; gap: 10px; padding: 5px 10px; flex-shrink: 0;
  border-bottom: 1px solid var(--line, rgba(255,255,255,0.06)); font-size: 11px; color: var(--muted, #82828b);
}
.ab-grid-bar .ab-summary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: text; }
.ab-grid-bar label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.ab-grid-bar input[type="range"] { width: 110px; }
.ab-grid-bar .ab-size-val { font: 10.5px ui-monospace, Consolas, monospace; min-width: 34px; text-align: right; }
.ab-grid-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 8px; }
.ab-grid {
  display: grid; gap: 6px;
  grid-template-columns: repeat(auto-fill, minmax(var(--ab-thumb, 120px), 1fr));
}
.ab-empty { padding: 18px 10px; color: var(--dim, #5c5c66); font-size: 11.5px; }

.ab-card {
  display: flex; flex-direction: column; min-width: 0; cursor: pointer; user-select: none;
  background: rgba(255, 255, 255, 0.02); border: 1px solid var(--line-outer, rgba(255,255,255,0.09)); border-radius: 3px;
  overflow: hidden;
}
.ab-card:hover { border-color: rgba(255, 255, 255, 0.24); }
.ab-card.selected { border-color: #7ab4ff; box-shadow: 0 0 0 1px #7ab4ff; }
.ab-card.marked { border-color: rgba(96, 214, 142, 0.65); }
.ab-thumb {
  position: relative; height: calc(var(--ab-thumb, 120px) * 0.78);
  display: flex; align-items: center; justify-content: center; overflow: hidden;
}
.ab-thumb img { display: block; image-rendering: pixelated; }
.ab-badge {
  position: absolute; font: 9.5px ui-monospace, Consolas, monospace; padding: 1px 4px; border-radius: 2px;
  background: rgba(14, 14, 16, 0.82); color: #d4d4d8; pointer-events: none; white-space: nowrap;
}
.ab-badge.tr { top: 3px; right: 3px; }
.ab-badge.bl { bottom: 3px; left: 3px; color: #9cc7ff; }
.ab-badge.tl {
  top: 3px; left: 3px; background: rgba(74, 185, 118, 0.85); color: #04140a; font-weight: 600;
  max-width: calc(100% - 60px); overflow: hidden; text-overflow: ellipsis;
}
.ab-card-body {
  display: flex; align-items: center; gap: 4px; padding: 3px 6px; min-height: 22px;
  border-top: 1px solid var(--line, rgba(255,255,255,0.06));
}
.ab-card-title { flex: 1; min-width: 0; font-size: 11px; color: #d4d4d8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ab-card-body .dbg-btn.mini { padding: 0 5px; font-size: 10px; line-height: 16px; flex-shrink: 0; }
.ab-audio-btn { font-size: 11px; }

.ab-bg-checker {
  background-color: #2a2a30;
  background-image:
    linear-gradient(45deg, #34343b 25%, transparent 25%), linear-gradient(-45deg, #34343b 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #34343b 75%), linear-gradient(-45deg, transparent 75%, #34343b 75%);
  background-size: 12px 12px; background-position: 0 0, 0 6px, 6px -6px, -6px 0;
}
.ab-bg-grass { background: #45734d; }
.ab-bg-dark { background: #0b0b0d; }
.ab-bg-light { background: #e4e4e7; }
`;

export const ASSET_BG_OPTIONS = [
  { id: 'ab-bg-checker', label: 'Checker' },
  { id: 'ab-bg-grass', label: 'Grass' },
  { id: 'ab-bg-dark', label: 'Dark' },
  { id: 'ab-bg-light', label: 'Light' },
] as const;

export type AssetBg = (typeof ASSET_BG_OPTIONS)[number]['id'];

export function ensureAssetBrowserStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A toggle shown above the categories (e.g. the Catalog page's "★ Assigned"). */
export interface PinnedFilter {
  id: string;
  label: string;
  test: (item: AssetItem) => boolean;
}

export interface AssetBrowserOptions {
  /** Only list these asset types (the texture picker lists images only). */
  types?: AssetItem['type'][];
  /** localStorage key for the thumbnail size / background. */
  storageKey: string;
  pinnedFilters?: PinnedFilter[];
  /** Extra searchable text per asset (e.g. its assigned role). */
  extraSearch?: (item: AssetItem) => string;
  /** Lets the page decorate a card (badges, buttons). Called on every grid rebuild. */
  decorateCard?: (item: AssetItem, card: HTMLElement, thumb: HTMLElement, body: HTMLElement) => void;
  onSelect?: (item: AssetItem) => void;
  /** Double-click on a card. */
  onActivate?: (item: AssetItem) => void;
  /** The thumbnail background changed (pages reuse it for their own previews). */
  onBackground?: (bg: AssetBg) => void;
}

interface Prefs {
  thumb: number;
  bg: AssetBg;
}

const THUMB_MIN = 64;
const THUMB_MAX = 280;

export class AssetBrowser {
  readonly filtersEl: HTMLElement;
  readonly gridHostEl: HTMLElement;
  private readonly searchEl: HTMLInputElement;
  private readonly filterScrollEl: HTMLElement;
  private readonly summaryEl: HTMLElement;
  private readonly scrollEl: HTMLElement;
  private readonly gridEl: HTMLElement;
  private readonly sizeEl: HTMLInputElement;
  private readonly sizeValEl: HTMLElement;
  private readonly bgEl: HTMLSelectElement;
  private readonly items: AssetItem[];
  private readonly byId: Map<string, AssetItem>;
  private readonly cards = new Map<string, HTMLElement>();
  private category = 'ALL';
  private pack = 'ALL';
  private query = '';
  private pinned: string | null = null;
  private selectedId: string | null = null;
  /** Extra filter of one opening (e.g. only images of one size), on top of the user's filters; null = none. */
  private itemFilter: ((item: AssetItem) => boolean) | null = null;
  private prefs: Prefs;

  constructor(private readonly catalog: CatalogData, private readonly opts: AssetBrowserOptions) {
    ensureAssetBrowserStyles();
    this.items = opts.types ? catalog.items.filter((i) => opts.types!.includes(i.type)) : catalog.items;
    this.byId = new Map(this.items.map((i) => [i.id, i]));
    this.prefs = this.loadPrefs();

    this.filtersEl = document.createElement('div');
    this.filtersEl.className = 'ab-filters';
    this.filtersEl.innerHTML = `
      <div class="ab-search-row"><input class="dbg-input" type="search" placeholder="Search name, size (16x16), pack... ( / )" /></div>
      <div class="ab-filter-scroll"></div>`;
    this.searchEl = this.filtersEl.querySelector('input')!;
    this.filterScrollEl = this.filtersEl.querySelector('.ab-filter-scroll')!;

    this.gridHostEl = document.createElement('div');
    this.gridHostEl.className = 'ab-grid-host';
    this.gridHostEl.innerHTML = `
      <div class="ab-grid-bar">
        <span class="ab-summary"></span>
        <label title="Thumbnail size">Size <input type="range" min="${THUMB_MIN}" max="${THUMB_MAX}" step="4" /><span class="ab-size-val">0px</span></label>
        <label>Bg <select>${ASSET_BG_OPTIONS.map((b) => `<option value="${b.id}">${b.label}</option>`).join('')}</select></label>
      </div>
      <div class="ab-grid-scroll"><div class="ab-grid"></div></div>`;
    this.summaryEl = this.gridHostEl.querySelector('.ab-summary')!;
    this.scrollEl = this.gridHostEl.querySelector('.ab-grid-scroll')!;
    this.gridEl = this.gridHostEl.querySelector('.ab-grid')!;
    this.sizeEl = this.gridHostEl.querySelector('input[type="range"]')!;
    this.sizeValEl = this.gridHostEl.querySelector('.ab-size-val')!;
    this.bgEl = this.gridHostEl.querySelector('select')!;

    this.sizeEl.value = String(this.prefs.thumb);
    this.bgEl.value = this.prefs.bg;
    this.applyThumbSize();

    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value.trim();
      this.renderGrid();
    });
    this.sizeEl.addEventListener('input', () => {
      this.prefs.thumb = Number(this.sizeEl.value);
      this.applyThumbSize();
      this.savePrefs();
    });
    this.bgEl.addEventListener('change', () => {
      this.prefs.bg = this.bgEl.value as AssetBg;
      for (const card of this.cards.values()) this.setCardBg(card);
      this.savePrefs();
      this.opts.onBackground?.(this.prefs.bg);
    });

    this.renderFilters();
    this.renderGrid();
  }

  /** Replaces the selection callbacks (the Scene's texture picker reuses one browser across openings). */
  setCallbacks(cb: Pick<AssetBrowserOptions, 'onSelect' | 'onActivate'>): void {
    this.opts.onSelect = cb.onSelect;
    this.opts.onActivate = cb.onActivate;
  }

  get selected(): AssetItem | null {
    return this.selectedId ? this.byId.get(this.selectedId) ?? null : null;
  }

  get background(): AssetBg {
    return this.prefs.bg;
  }

  focusSearch(): void {
    this.searchEl.focus();
    this.searchEl.select();
  }

  /** Selects an asset by URL (e.g. the entity's current texture), revealing it in the grid. */
  selectByUrl(url: string): AssetItem | null {
    const item = this.items.find((i) => i.url === url) ?? null;
    this.setSelected(item, true);
    return item;
  }

  setSelected(item: AssetItem | null, reveal = false): void {
    const prev = this.selectedId ? this.cards.get(this.selectedId) : undefined;
    prev?.classList.remove('selected');
    this.selectedId = item?.id ?? null;
    if (!item) return;
    let card = this.cards.get(item.id);
    if (!card && reveal) {
      // Filtered out: show everything so the selection is visible
      this.category = 'ALL';
      this.pack = 'ALL';
      this.pinned = null;
      this.query = '';
      this.searchEl.value = '';
      this.renderFilters();
      this.renderGrid();
      card = this.cards.get(item.id);
    }
    card?.classList.add('selected');
    if (reveal && card) card.scrollIntoView({ block: 'center' });
  }

  /** Lists only the assets `test` accepts (null: all of them again). */
  setItemFilter(test: ((item: AssetItem) => boolean) | null): void {
    this.itemFilter = test;
    this.renderGrid();
  }

  /** Rebuilds the filter list and the grid (counts / badges changed). */
  refresh(): void {
    this.renderFilters();
    this.renderGrid();
  }

  /** Rebuilds the grid only, keeping the scroll position. */
  renderGrid(): void {
    const scroll = this.scrollEl.scrollTop;
    const filtered = this.items.filter((i) => this.matches(i));
    this.summaryEl.textContent = `${filtered.length} of ${this.items.length} assets`;
    this.cards.clear();
    this.gridEl.innerHTML = '';
    if (filtered.length === 0) {
      this.gridEl.innerHTML = '<div class="ab-empty">No assets match the filters.</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of filtered) frag.appendChild(this.makeCard(item));
    this.gridEl.appendChild(frag);
    this.scrollEl.scrollTop = scroll;
  }

  private matches(item: AssetItem): boolean {
    if (this.pinned) {
      const f = this.opts.pinnedFilters?.find((p) => p.id === this.pinned);
      if (f && !f.test(item)) return false;
    }
    if (this.itemFilter && !this.itemFilter(item)) return false;
    if (this.category !== 'ALL' && item.category !== this.category) return false;
    if (this.pack !== 'ALL' && item.packId !== this.pack) return false;
    return matchesQuery(item, this.query, this.opts.extraSearch?.(item) ?? '');
  }

  private renderFilters(): void {
    const row = (label: string, count: number, active: boolean, onClick: () => void) => {
      const el = document.createElement('div');
      el.className = `ab-row${active ? ' active' : ''}`;
      el.innerHTML = `<span class="ab-name">${esc(label)}</span><span class="ab-count">${count}</span>`;
      el.addEventListener('click', onClick);
      return el;
    };
    const title = (text: string) => {
      const el = document.createElement('div');
      el.className = 'ab-group-title';
      el.textContent = text;
      return el;
    };
    const frag = document.createDocumentFragment();
    frag.appendChild(title('Categories'));
    frag.appendChild(row('All assets', this.items.length, this.category === 'ALL' && !this.pinned, () => {
      this.category = 'ALL';
      this.pinned = null;
      this.refresh();
    }));
    for (const f of this.opts.pinnedFilters ?? []) {
      frag.appendChild(row(f.label, this.items.filter(f.test).length, this.pinned === f.id, () => {
        this.pinned = this.pinned === f.id ? null : f.id;
        this.refresh();
      }));
    }
    for (const cat of orderedCategories(this.catalog)) {
      const cnt = this.items.filter((i) => i.category === cat).length;
      if (cnt === 0) continue;
      frag.appendChild(row(cat, cnt, this.category === cat, () => {
        this.category = this.category === cat ? 'ALL' : cat;
        this.refresh();
      }));
    }
    frag.appendChild(title('Packs'));
    frag.appendChild(row('All packs', this.items.length, this.pack === 'ALL', () => {
      this.pack = 'ALL';
      this.refresh();
    }));
    for (const p of this.catalog.packs) {
      const cnt = this.items.filter((i) => i.packId === p.id).length;
      if (cnt === 0) continue;
      frag.appendChild(row(shortPackName(p.name), cnt, this.pack === p.id, () => {
        this.pack = this.pack === p.id ? 'ALL' : p.id;
        this.refresh();
      }));
    }
    this.filterScrollEl.innerHTML = '';
    this.filterScrollEl.appendChild(frag);
  }

  private makeCard(item: AssetItem): HTMLElement {
    const card = document.createElement('div');
    card.className = `ab-card${item.id === this.selectedId ? ' selected' : ''}`;
    card.title = item.id;

    const thumb = document.createElement('div');
    thumb.className = 'ab-thumb';
    thumb.innerHTML = `<span class="ab-badge tr">${assetSizeLabel(item)}</span>${item.gridHint ? `<span class="ab-badge bl">${esc(item.gridHint.layout)}</span>` : ''}`;
    if (item.type === 'image') {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = item.url;
      img.alt = item.name;
      thumb.prepend(img);
      this.sizeImage(img, item);
    }

    const body = document.createElement('div');
    body.className = 'ab-card-body';
    body.innerHTML = `<span class="ab-card-title">${esc(item.name)}</span>`;

    card.append(thumb, body);
    this.setCardBg(card);
    this.opts.decorateCard?.(item, card, thumb, body);
    card.addEventListener('click', () => {
      this.setSelected(item);
      this.opts.onSelect?.(item);
    });
    card.addEventListener('dblclick', () => this.opts.onActivate?.(item));
    this.cards.set(item.id, card);
    return card;
  }

  private setCardBg(card: HTMLElement): void {
    const thumb = card.querySelector<HTMLElement>('.ab-thumb');
    if (!thumb) return;
    for (const b of ASSET_BG_OPTIONS) thumb.classList.toggle(b.id, b.id === this.prefs.bg);
  }

  /** Fits the image in the thumbnail box; small pixel art is enlarged by a whole factor so pixels stay even. */
  private sizeImage(img: HTMLImageElement, item: AssetItem): void {
    const boxW = this.prefs.thumb - 10;
    const boxH = this.prefs.thumb * 0.78 - 10;
    const raw = Math.min(boxW / Math.max(1, item.width), boxH / Math.max(1, item.height));
    const s = raw >= 1 ? Math.floor(raw) : raw;
    img.style.width = `${Math.max(1, Math.round(item.width * s))}px`;
    img.style.height = `${Math.max(1, Math.round(item.height * s))}px`;
  }

  private applyThumbSize(): void {
    this.gridEl.style.setProperty('--ab-thumb', `${this.prefs.thumb}px`);
    this.gridHostEl.style.setProperty('--ab-thumb', `${this.prefs.thumb}px`);
    this.sizeValEl.textContent = `${this.prefs.thumb}px`;
    for (const [id, card] of this.cards) {
      const img = card.querySelector<HTMLImageElement>('.ab-thumb img');
      const item = this.byId.get(id);
      if (img && item) this.sizeImage(img, item);
    }
  }

  private loadPrefs(): Prefs {
    const fallback: Prefs = { thumb: 132, bg: 'ab-bg-checker' };
    try {
      const raw = JSON.parse(localStorage.getItem(this.opts.storageKey) ?? '{}');
      const thumb = Number(raw.thumb);
      return {
        thumb: Number.isFinite(thumb) ? Math.max(THUMB_MIN, Math.min(THUMB_MAX, thumb)) : fallback.thumb,
        bg: ASSET_BG_OPTIONS.some((b) => b.id === raw.bg) ? raw.bg : fallback.bg,
      };
    } catch {
      return fallback;
    }
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(this.opts.storageKey, JSON.stringify(this.prefs));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
}
