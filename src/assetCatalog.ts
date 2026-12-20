// Shared data layer of the CC0 asset catalog (public/library/catalog.json): types, loading (with the per-asset
// frame overrides saved from the Catalog page), search matching and small helpers. Used by the Catalog page
// (src/catalog.ts) and the Scene editor's texture picker (src/assetPicker.ts) through src/assetBrowser.ts.

export interface GridHint {
  cols: number;
  rows: number;
  frameW: number;
  frameH: number;
  axis: 'col' | 'row' | 'tile';
  frameCount: number;
  layout: string;
}

export interface AssetItem {
  id: string;
  name: string;
  path: string;
  url: string;
  packId: string;
  packName: string;
  category: string;
  license?: string;
  type: 'image' | 'audio';
  ext: string;
  width: number;
  height: number;
  sizeBytes: number;
  gridHint: GridHint | null;
}

export interface AssetPack {
  id: string;
  name: string;
  license?: string;
  author?: string;
  sourceUrl?: string;
  mirrorUrl?: string;
}

export interface CatalogData {
  generatedAt: string;
  license: string;
  totalCount: number;
  packs: AssetPack[];
  categories: string[];
  items: AssetItem[];
}

export interface CatalogOverrides {
  gridHints: Record<string, GridHint>;
}

export interface LoadedCatalog {
  catalog: CatalogData;
  overrides: CatalogOverrides;
}

/** Category holding tilesets (an entity picks its area out of them). */
export const TILESET_CATEGORY = 'Tilesets & Props';

const PREFERRED_CATEGORY_ORDER = [
  'Characters', 'Animals', 'Monsters', TILESET_CATEGORY, 'Weapons', 'Items', 'FX & Particles', 'UI & Fonts', 'Audio', 'Misc',
];

let loading: Promise<LoadedCatalog> | null = null;
let loaded: LoadedCatalog | null = null;

/** The catalog if this page already loaded it (null until `loadAssetCatalog()` resolves). */
export function loadedAssetCatalog(): LoadedCatalog | null {
  return loaded;
}

/** Makes the next `loadAssetCatalog()` read catalog.json again (after a page added entries to it, e.g. Save as). */
export function forgetAssetCatalog(): void {
  loading = null;
  loaded = null;
}

/** Loads catalog.json once per page (later calls share the same promise) and applies the saved grid overrides. */
export function loadAssetCatalog(): Promise<LoadedCatalog> {
  loading ??= (async () => {
    const resp = await fetch('/library/catalog.json', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`Failed to load /library/catalog.json (HTTP ${resp.status}). Run: npm.cmd run assets:fetch`);
    const catalog: CatalogData = await resp.json();

    // Per-asset frame/grid overrides saved from the Catalog page (public/data/catalog-overrides.json, served by the
    // dev API) win over auto-detected hints
    let overrides: CatalogOverrides = { gridHints: {} };
    try {
      const r = await fetch('/__api/catalog-overrides', { cache: 'no-store' });
      if (r.ok) overrides = await r.json();
      overrides.gridHints ??= {};
    } catch {
      overrides = { gridHints: {} };
    }
    for (const item of catalog.items) {
      const o = overrides.gridHints[item.id];
      if (o) item.gridHint = o;
    }
    loaded = { catalog, overrides };
    return loaded;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

/** Known categories first in a fixed order, then any other category from catalog.json so none is ever hidden. */
export function orderedCategories(catalog: CatalogData): string[] {
  return [
    ...PREFERRED_CATEGORY_ORDER.filter((c) => catalog.categories.includes(c)),
    ...catalog.categories.filter((c) => !PREFERRED_CATEGORY_ORDER.includes(c)),
  ];
}

/** Pack name without its "(author)" suffix. */
export function shortPackName(name: string): string {
  return name.replace(/\s*\([^)]*\)/, '');
}

/** True when every whitespace-separated token of `query` appears in the asset's searchable text (plus `extra`). */
export function matchesQuery(item: AssetItem, query: string, extra = ''): boolean {
  if (!query) return true;
  const hay = `${item.name} ${item.id} ${item.category} ${item.packName} ${item.width}x${item.height} ${item.gridHint?.layout ?? ''} ${extra}`.toLowerCase();
  for (const token of query.toLowerCase().split(/\s+/)) {
    if (token && !hay.includes(token)) return false;
  }
  return true;
}

/** Tilesets are picked from by area (the entity is a rectangle of tiles inside them). */
export function isTilesetAsset(item: AssetItem): boolean {
  return item.type === 'image' && (item.category === TILESET_CATEGORY || /tile ?set|tiles/i.test(item.id));
}

/**
 * True when `url` is a tileset in the loaded catalog; textures outside the catalog go by their path. null while the
 * catalog is not loaded yet.
 */
export function isTilesetUrl(url: string): boolean | null {
  if (!loaded) return null;
  const item = loaded.catalog.items.find((i) => i.url === url);
  return item ? isTilesetAsset(item) : /tile ?set|tiles/i.test(url);
}

/** Short size / grid label shown on thumbnails. */
export function assetSizeLabel(item: AssetItem): string {
  return item.type === 'image' ? `${item.width}×${item.height}` : item.ext.toUpperCase();
}
