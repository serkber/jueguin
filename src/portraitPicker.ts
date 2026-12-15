// __DEBUG__ dialogue portrait controls shared by the editors: a portrait preview box and a searchable picker of the
// CC0 library's images (facesets first, public/library/catalog.json). Used by the base entity Inspector's Dialogue
// section (src/baseEntityInspector.ts), which both the Scene editor and the Sequence editor show.

const STYLE_ID = 'portrait-picker-style';
const CSS = `
.portrait-hero { display: flex; align-items: center; gap: 10px; }
.portrait-box {
  width: 68px; height: 68px; border-radius: 3px; flex-shrink: 0;
  border: 1px solid var(--line-input, #3a3a42);
  background-color: #111113;
  background-image:
    linear-gradient(45deg, #18181b 25%, transparent 25%), linear-gradient(-45deg, #18181b 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #18181b 75%), linear-gradient(-45deg, transparent 75%, #18181b 75%);
  background-size: 10px 10px; background-position: 0 0, 0 5px, 5px -5px, -5px 0;
  display: flex; align-items: center; justify-content: center; overflow: hidden;
  font: 13px ui-monospace, Consolas, monospace; color: var(--muted, #8a8a93);
}
.portrait-box img { width: 56px; height: 56px; object-fit: contain; image-rendering: pixelated; }
.portrait-picker {
  display: flex; flex-direction: column; gap: 6px;
  border: 1px solid var(--line-outer, #2c2c33); border-radius: 3px; padding: 6px;
  background: rgba(14, 14, 16, 0.65);
}
.portrait-grid {
  max-height: 196px; overflow-y: auto;
  display: grid; grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); gap: 4px;
}
.portrait-opt {
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  padding: 4px 2px; border-radius: 2px; cursor: pointer;
  background: var(--bg-input, #1f1f24); border: 1px solid transparent;
}
.portrait-opt:hover { background: var(--bg-hover, #2a2a30); border-color: rgba(255, 255, 255, 0.2); }
.portrait-opt.active { border-color: #7ab4ff; background: #262b36; }
.portrait-opt img { width: 34px; height: 34px; object-fit: contain; image-rendering: pixelated; }
.portrait-opt span {
  font-size: 9px; color: var(--muted, #8a8a93); max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
`;

export function ensurePortraitStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

interface CatalogImage {
  name: string;
  url: string;
  isFaceset: boolean;
}

let catalogImages: Promise<CatalogImage[]> | null = null;
/** Search text kept across Inspector re-renders. */
let lastSearch = '';

function loadCatalogImages(): Promise<CatalogImage[]> {
  catalogImages ??= fetch('/library/catalog.json')
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((data: { items?: { name?: string; url?: string; type?: string }[] }) =>
      (Array.isArray(data.items) ? data.items : [])
        .filter((it) => it.type === 'image' && typeof it.url === 'string')
        .map((it) => ({ name: it.name ?? it.url!, url: it.url!, isFaceset: /face|portrait|avatar/i.test(it.url!) }))
        .sort((a, b) => Number(b.isFaceset) - Number(a.isFaceset) || a.name.localeCompare(b.name)))
    .catch(() => []);
  return catalogImages;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length === 0 ? '?' : parts.slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
}

/** Fills `box` with the portrait image, or the name's initials when there is none. */
export function fillPortraitBox(box: HTMLElement, portrait: string, name: string): void {
  box.replaceChildren();
  if (portrait) {
    const img = document.createElement('img');
    img.src = portrait;
    img.alt = name;
    box.append(img);
  } else {
    box.textContent = initials(name);
  }
}

/** Searchable grid of the library's images (facesets when the search is empty); a click calls `onPick(url)`. */
export function createPortraitPicker(current: () => string, onPick: (url: string) => void): HTMLElement {
  ensurePortraitStyles();
  const picker = document.createElement('div');
  picker.className = 'portrait-picker';
  const search = document.createElement('input');
  search.className = 'dbg-input';
  search.type = 'text';
  search.placeholder = 'Search facesets or sprites...';
  search.value = lastSearch;
  const grid = document.createElement('div');
  grid.className = 'portrait-grid';
  picker.append(search, grid);

  const note = (text: string) => {
    const n = document.createElement('div');
    n.className = 'be-sub';
    n.textContent = text;
    grid.replaceChildren(n);
  };
  let items: CatalogImage[] | null = null;
  const populate = () => {
    if (!items) {
      note('Loading catalog...');
      return;
    }
    const q = lastSearch.trim().toLowerCase();
    const matches = items
      .filter((it) => (q ? it.name.toLowerCase().includes(q) || it.url.toLowerCase().includes(q) : it.isFaceset))
      .slice(0, 96);
    if (matches.length === 0) {
      note('No matching images.');
      return;
    }
    grid.replaceChildren();
    for (const it of matches) {
      const opt = document.createElement('div');
      opt.className = `portrait-opt${current() === it.url ? ' active' : ''}`;
      const shortName = it.url.split('/').slice(-2).join('/').replace(/\/Faceset/i, '');
      opt.title = `${shortName}\n${it.url}`;
      const img = document.createElement('img');
      img.src = it.url;
      img.loading = 'lazy';
      const label = document.createElement('span');
      label.textContent = shortName;
      opt.append(img, label);
      opt.addEventListener('click', () => {
        grid.querySelectorAll('.portrait-opt.active').forEach((x) => x.classList.remove('active'));
        opt.classList.add('active');
        onPick(it.url);
      });
      grid.append(opt);
    }
  };
  search.addEventListener('input', () => {
    lastSearch = search.value;
    populate();
  });
  populate();
  void loadCatalogImages().then((list) => {
    items = list;
    populate();
  });
  return picker;
}
