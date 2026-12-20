// __DEBUG__-only texture picker popup of the Scene editor: a compact catalog (the shared src/assetBrowser.ts grid)
// opened from the base entity Inspector's "Select texture..." button, so unsaved scene edits are never lost by
// leaving the page.
//   Step 1  "Select the texture for entity X": filters + thumbnail grid; the bottom bar shows the selection and the
//           green Accept button turns on once an image is picked (double-click accepts too).
//   Step 2  Tilesets only, "Select your entity's area": the tileset is drawn large with a 16px grid and the user
//           drags over the tiles that make up the entity. "Select tiles..." opens the picker straight here.
// Cancel (or Esc) closes it and changes nothing.

import { AssetBrowser } from './assetBrowser';
import { isTilesetAsset, loadAssetCatalog, type AssetItem } from './assetCatalog';

/** Area of a tileset in 16px tiles. */
export interface TileArea {
  col: number;
  row: number;
  w: number;
  h: number;
}

export interface AssetPickResult {
  item: AssetItem;
  /** Set for tilesets: the tiles the user selected. */
  area?: TileArea;
}

export interface AssetPickRequest {
  /** Shown in the title: "Select the texture for entity <name>". */
  entityName: string;
  /** The entity's current texture URL (preselected). */
  currentUrl?: string;
  /** The entity's current tile rect (preselected in step 2 when the same tileset is picked). */
  currentArea?: TileArea;
  /** Tile size in px (16). */
  tile: number;
  /**
   * 'area' ("Select tiles..."): open straight in step 2 on the current tileset (`currentUrl`); Back still leads to
   * the texture list. Falls back to step 1 when the texture is not a catalog tileset.
   */
  start?: 'texture' | 'area';
  /** Replaces the step 1 title ("Select the texture for entity <name>"), as plain text. */
  title?: string;
  /** Never ask for a tileset area: any image is accepted as it is (e.g. the Sprite editor opening a spritesheet). */
  noArea?: boolean;
  /** Only list (and accept) the images `test` accepts; `label` says which (shown under the title). */
  only?: { test: (item: AssetItem) => boolean; label: string };
}

const STYLE_ID = 'asset-picker-style';
const CSS = `
.ap-overlay {
  position: fixed; inset: var(--topbar-h, 0px) 0 0 0; z-index: 60;
  background: rgba(6, 6, 8, 0.62); display: flex; align-items: center; justify-content: center;
}
.ap-window {
  width: min(1280px, calc(100vw - 48px)); height: min(860px, calc(100vh - var(--topbar-h, 0px) - 48px));
  background: #17171a; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 4px;
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.6);
  display: flex; flex-direction: column; overflow: hidden; color: var(--text, #e4e4e7);
  font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; font-variant-numeric: tabular-nums;
}
.ap-head {
  display: flex; align-items: center; gap: 12px; padding: 12px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.09); background: #1c1c20; flex-shrink: 0;
}
.ap-step {
  font: 10.5px ui-monospace, Consolas, monospace; color: #9cc7ff; border: 1px solid rgba(122, 180, 255, 0.4);
  border-radius: 3px; padding: 1px 6px; white-space: nowrap;
}
.ap-title { font-size: 15px; font-weight: 600; color: #fff; }
.ap-title b { color: #ffe2b0; font-weight: 600; }
.ap-sub { color: var(--muted, #82828b); font-size: 11.5px; margin-left: auto; text-align: right; }
.ap-body { flex: 1; min-height: 0; display: flex; }
.ap-filters {
  width: 220px; flex-shrink: 0; display: flex; flex-direction: column; min-height: 0;
  border-right: 1px solid rgba(255, 255, 255, 0.09);
}
.ap-grid { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }

.ap-area { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.ap-area-bar {
  display: flex; align-items: center; gap: 8px; padding: 5px 10px; flex-shrink: 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06); font-size: 11px; color: var(--muted, #82828b);
}
.ap-area-bar .ap-zoom { font: 10.5px ui-monospace, Consolas, monospace; min-width: 30px; text-align: center; color: #d4d4d8; }
.ap-area-scroll { flex: 1; min-height: 0; overflow: auto; position: relative; }
.ap-area-inner { width: max-content; min-width: 100%; min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 16px; }
.ap-area canvas { display: block; image-rendering: pixelated; cursor: crosshair; }

.ap-foot {
  display: flex; align-items: center; gap: 8px; padding: 9px 16px; flex-shrink: 0;
  border-top: 1px solid rgba(255, 255, 255, 0.09); background: #1c1c20;
}
.ap-sel { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; }
.ap-sel-thumb {
  width: 40px; height: 40px; flex-shrink: 0; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 3px;
  display: flex; align-items: center; justify-content: center; overflow: hidden; background: #0e0e10;
}
.ap-sel-thumb img { max-width: 100%; max-height: 100%; image-rendering: pixelated; }
.ap-sel-text { min-width: 0; display: flex; flex-direction: column; }
.ap-sel-name { color: #f4f4f5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-sel-meta { font: 10.5px ui-monospace, Consolas, monospace; color: var(--muted, #82828b); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-btn {
  font: inherit; font-size: 12px; color: #e4e4e7; background: #1f1f23;
  border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 3px; padding: 5px 14px; cursor: pointer;
}
.ap-btn:hover:not(:disabled) { background: #28282d; border-color: rgba(255, 255, 255, 0.22); }
.ap-btn:disabled { opacity: 0.4; cursor: default; }
.ap-btn.accept:not(:disabled) { background: rgba(74, 185, 118, 0.3); border-color: rgba(96, 214, 142, 0.8); color: #e2ffee; font-weight: 600; }
.ap-btn.accept:hover:not(:disabled) { background: rgba(74, 185, 118, 0.42); }
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** One picker per page; the asset grid is built once and kept between openings. */
let browser: AssetBrowser | null = null;
/** The catalog `browser` lists (a reloaded catalog gets a new browser). */
let browserCatalog: object | null = null;
let openPromise: Promise<AssetPickResult | null> | null = null;

/** Opens the picker; resolves with the choice, or null when cancelled. */
export function pickEntityTexture(req: AssetPickRequest): Promise<AssetPickResult | null> {
  openPromise ??= runPicker(req).finally(() => { openPromise = null; });
  return openPromise;
}

async function runPicker(req: AssetPickRequest): Promise<AssetPickResult | null> {
  ensureStyles();
  const { catalog } = await loadAssetCatalog();

  const overlay = document.createElement('div');
  overlay.className = 'ap-overlay';
  overlay.innerHTML = `
    <div class="ap-window" role="dialog" aria-modal="true">
      <div class="ap-head">
        <span class="ap-step"></span>
        <span class="ap-title"></span>
        <span class="ap-sub"></span>
      </div>
      <div class="ap-body"></div>
      <div class="ap-foot">
        <div class="ap-sel">
          <div class="ap-sel-thumb"></div>
          <div class="ap-sel-text"><span class="ap-sel-name"></span><span class="ap-sel-meta"></span></div>
        </div>
        <button class="ap-btn" data-act="back" style="display:none;">&larr; Back</button>
        <button class="ap-btn" data-act="cancel">Cancel</button>
        <button class="ap-btn accept" data-act="accept" disabled>Accept</button>
      </div>
    </div>`;
  const q = <T extends HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const stepEl = q('.ap-step');
  const titleEl = q('.ap-title');
  const subEl = q('.ap-sub');
  const bodyEl = q('.ap-body');
  const selThumb = q('.ap-sel-thumb');
  const selName = q('.ap-sel-name');
  const selMeta = q('.ap-sel-meta');
  const btnBack = q<HTMLButtonElement>('[data-act="back"]');
  const btnCancel = q<HTMLButtonElement>('[data-act="cancel"]');
  const btnAccept = q<HTMLButtonElement>('[data-act="accept"]');

  let selected: AssetItem | null = null;
  let step: 'asset' | 'area' = 'asset';
  let area: AreaSelector | null = null;
  let finish: (r: AssetPickResult | null) => void = () => {};
  const done = new Promise<AssetPickResult | null>((resolve) => { finish = resolve; });

  const showSelection = () => {
    if (!selected) {
      selThumb.innerHTML = '';
      selName.textContent = 'Nothing selected';
      selMeta.textContent = 'Click an image to select it (double-click accepts).';
      btnAccept.disabled = true;
      btnAccept.textContent = 'Accept';
      return;
    }
    selThumb.innerHTML = `<img src="${esc(selected.url)}" alt="" />`;
    selName.textContent = selected.name;
    const tileset = !req.noArea && isTilesetAsset(selected);
    if (step === 'area') {
      const a = area?.area;
      selMeta.textContent = a
        ? `${selected.width}×${selected.height}px tileset · area col ${a.col}, row ${a.row} · ${a.w}×${a.h} tiles (${a.w * req.tile}×${a.h * req.tile}px)`
        : `${selected.width}×${selected.height}px tileset · drag over the tiles of the entity`;
      btnAccept.disabled = !a;
      btnAccept.textContent = 'Accept';
    } else {
      selMeta.textContent = `${selected.id} · ${selected.width}×${selected.height}px${selected.gridHint ? ` · ${selected.gridHint.layout}` : ''}${tileset ? ' · tileset' : ''}`;
      btnAccept.disabled = selected.type !== 'image' || (!!req.only && !req.only.test(selected));
      btnAccept.textContent = tileset ? 'Accept · pick area →' : 'Accept';
    }
  };

  const showAssetStep = () => {
    step = 'asset';
    area?.destroy();
    area = null;
    stepEl.textContent = '1 / texture';
    titleEl.innerHTML = req.title ? esc(req.title) : `Select the texture for entity <b>${esc(req.entityName)}</b>`;
    subEl.textContent = req.only?.label ?? (req.noArea ? '' : 'Tilesets ask for the entity\'s area next.');
    btnBack.style.display = 'none';
    bodyEl.innerHTML = '';
    const filters = document.createElement('div');
    filters.className = 'ap-filters';
    filters.appendChild(browser!.filtersEl);
    const grid = document.createElement('div');
    grid.className = 'ap-grid';
    grid.appendChild(browser!.gridHostEl);
    bodyEl.append(filters, grid);
    if (selected) browser!.setSelected(selected, true);
    showSelection();
  };

  const showAreaStep = (item: AssetItem) => {
    step = 'area';
    stepEl.textContent = '2 / area';
    titleEl.innerHTML = `Select your entity's area <span style="color:var(--muted,#82828b);font-weight:400;font-size:12px;">in ${esc(item.name)}</span>`;
    subEl.textContent = 'Drag over the tiles · wheel: zoom · middle drag: pan';
    btnBack.style.display = '';
    bodyEl.innerHTML = '';
    const initial = item.url === req.currentUrl ? req.currentArea : undefined;
    area = new AreaSelector(item, req.tile, initial, () => showSelection());
    bodyEl.appendChild(area.el);
    showSelection();
  };

  const accept = () => {
    if (btnAccept.disabled || !selected) return;
    if (step === 'asset') {
      if (!req.noArea && isTilesetAsset(selected)) {
        showAreaStep(selected);
        return;
      }
      finish({ item: selected });
    } else if (area?.area) {
      finish({ item: selected, area: { ...area.area } });
    }
  };

  if (browserCatalog !== catalog) browser = null;
  browser ??= new AssetBrowser(catalog, { types: ['image'], storageKey: 'jueguin.scene.assetPicker.v1' });
  browserCatalog = catalog;
  // Re-bind the callbacks to this opening (the browser outlives it)
  browser.setCallbacks({
    onSelect: (item) => {
      selected = item;
      showSelection();
    },
    onActivate: (item) => {
      selected = item;
      showSelection();
      accept();
    },
  });

  browser.setItemFilter(req.only?.test ?? null);
  selected = req.currentUrl ? browser.selectByUrl(req.currentUrl) : null;
  if (selected && req.only && !req.only.test(selected)) selected = null;
  if (!selected) browser.setSelected(null);

  btnBack.addEventListener('click', showAssetStep);
  btnCancel.addEventListener('click', () => finish(null));
  btnAccept.addEventListener('click', accept);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) finish(null);
  });

  // Keep every key away from the Scene editor while the picker is open (Del, Ctrl+Z, F1...); typing still works
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    const typing = e.target instanceof HTMLInputElement && e.target.type !== 'range';
    if (e.key === 'Escape') {
      e.preventDefault();
      if (step === 'area') showAssetStep();
      else finish(null);
    } else if (e.key === 'Enter' && !typing) {
      e.preventDefault();
      accept();
    } else if ((e.ctrlKey || e.metaKey) && ['s', 'z', 'y', 'p'].includes(e.key.toLowerCase())) {
      e.preventDefault();
    } else if (e.code.startsWith('F') && /^F\d+$/.test(e.code) && e.code !== 'F5' && e.code !== 'F12') {
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);

  document.body.appendChild(overlay);
  if (req.start === 'area' && selected && isTilesetAsset(selected)) {
    showAreaStep(selected);
  } else {
    showAssetStep();
    if (!selected) browser.focusSearch();
  }

  const result = await done;
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('keyup', onKeyUp, true);
  (area as AreaSelector | null)?.destroy();
  // Detach the shared browser before removing the popup so it can be reused next time
  browser.setItemFilter(null);
  browser.filtersEl.remove();
  browser.gridHostEl.remove();
  overlay.remove();
  return result;
}

/** Step 2: the tileset drawn large with a tile grid; drag to select a rectangle of whole tiles. */
class AreaSelector {
  readonly el: HTMLElement;
  area: TileArea | null;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scrollEl: HTMLElement;
  private readonly zoomEl: HTMLElement;
  private readonly img = new Image();
  private scale = 1;
  private hover: { col: number; row: number } | null = null;
  private drag: { col: number; row: number } | null = null;
  private readonly cols: number;
  private readonly rows: number;
  private readonly ro: ResizeObserver;
  private checker: CanvasPattern | null = null;

  constructor(private readonly item: AssetItem, private readonly tile: number, initial: TileArea | undefined, private readonly onChange: () => void) {
    this.cols = Math.max(1, Math.floor(item.width / tile));
    this.rows = Math.max(1, Math.floor(item.height / tile));
    this.area = initial && initial.col + initial.w <= this.cols && initial.row + initial.h <= this.rows ? { ...initial } : null;

    this.el = document.createElement('div');
    this.el.className = 'ap-area';
    this.el.innerHTML = `
      <div class="ap-area-bar">
        <span>${this.cols}&times;${this.rows} tiles of ${tile}px</span>
        <span style="margin-left:auto;">Zoom</span>
        <button class="ap-btn" data-z="-1" style="padding:1px 8px;">&minus;</button>
        <span class="ap-zoom"></span>
        <button class="ap-btn" data-z="1" style="padding:1px 8px;">+</button>
        <button class="ap-btn" data-z="fit" style="padding:1px 8px;">Fit</button>
      </div>
      <div class="ap-area-scroll"><div class="ap-area-inner"><canvas></canvas></div></div>`;
    this.canvas = this.el.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.scrollEl = this.el.querySelector('.ap-area-scroll')!;
    this.zoomEl = this.el.querySelector('.ap-zoom')!;

    for (const b of this.el.querySelectorAll<HTMLButtonElement>('[data-z]')) {
      b.addEventListener('click', () => {
        if (b.dataset.z === 'fit') this.fit();
        else this.setScale(this.scale + Number(b.dataset.z));
      });
    }
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onUp(e));
    this.canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.draw();
    });
    this.scrollEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setScale(this.scale + (e.deltaY < 0 ? 1 : -1), e);
    }, { passive: false });
    this.wirePan();

    this.img.onload = () => {
      this.fit();
      if (this.area) this.reveal(this.area);
    };
    this.img.src = item.url;
    let first = true;
    this.ro = new ResizeObserver(() => {
      // The popup is attached after construction: fit once it has a size
      if (first && this.img.complete && this.img.naturalWidth > 0 && this.scrollEl.clientWidth > 0) {
        first = false;
        this.fit();
        if (this.area) this.reveal(this.area);
      }
    });
    this.ro.observe(this.scrollEl);
  }

  destroy(): void {
    this.ro.disconnect();
  }

  private fit(): void {
    const availW = Math.max(64, this.scrollEl.clientWidth - 40);
    const availH = Math.max(64, this.scrollEl.clientHeight - 40);
    const raw = Math.min(availW / this.item.width, availH / this.item.height);
    this.setScale(Math.max(1, Math.floor(raw)));
  }

  private setScale(s: number, anchor?: MouseEvent): void {
    const next = Math.max(1, Math.min(12, Math.round(s)));
    const rect = this.canvas.getBoundingClientRect();
    // Image point under the cursor (zoom toward it)
    const ax = anchor ? (anchor.clientX - rect.left) / this.scale : 0;
    const ay = anchor ? (anchor.clientY - rect.top) / this.scale : 0;
    this.scale = next;
    this.zoomEl.textContent = `${next}×`;
    this.draw();
    if (anchor) {
      const r2 = this.canvas.getBoundingClientRect();
      this.scrollEl.scrollLeft += r2.left + ax * next - anchor.clientX;
      this.scrollEl.scrollTop += r2.top + ay * next - anchor.clientY;
    }
  }

  private reveal(a: TileArea): void {
    const t = this.tile * this.scale;
    const cx = this.canvas.offsetLeft + (a.col + a.w / 2) * t;
    const cy = this.canvas.offsetTop + (a.row + a.h / 2) * t;
    this.scrollEl.scrollLeft = cx - this.scrollEl.clientWidth / 2;
    this.scrollEl.scrollTop = cy - this.scrollEl.clientHeight / 2;
  }

  private wirePan(): void {
    let pan: { x: number; y: number; sl: number; st: number } | null = null;
    this.scrollEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      pan = { x: e.clientX, y: e.clientY, sl: this.scrollEl.scrollLeft, st: this.scrollEl.scrollTop };
      this.scrollEl.setPointerCapture(e.pointerId);
    });
    this.scrollEl.addEventListener('pointermove', (e) => {
      if (!pan) return;
      this.scrollEl.scrollLeft = pan.sl - (e.clientX - pan.x);
      this.scrollEl.scrollTop = pan.st - (e.clientY - pan.y);
    });
    const end = () => { pan = null; };
    this.scrollEl.addEventListener('pointerup', end);
    this.scrollEl.addEventListener('pointercancel', end);
    // No autoscroll cursor on middle click
    this.scrollEl.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  }

  private cellAt(e: PointerEvent): { col: number; row: number } {
    const rect = this.canvas.getBoundingClientRect();
    const t = this.tile * this.scale;
    return {
      col: Math.max(0, Math.min(this.cols - 1, Math.floor((e.clientX - rect.left) / t))),
      row: Math.max(0, Math.min(this.rows - 1, Math.floor((e.clientY - rect.top) / t))),
    };
  }

  private setAreaFrom(a: { col: number; row: number }, b: { col: number; row: number }): void {
    const col = Math.min(a.col, b.col);
    const row = Math.min(a.row, b.row);
    this.area = { col, row, w: Math.abs(a.col - b.col) + 1, h: Math.abs(a.row - b.row) + 1 };
    this.onChange();
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = this.cellAt(e);
    this.setAreaFrom(this.drag, this.drag);
    this.draw();
  }

  private onMove(e: PointerEvent): void {
    const c = this.cellAt(e);
    this.hover = c;
    if (this.drag) this.setAreaFrom(this.drag, c);
    this.draw();
  }

  private onUp(e: PointerEvent): void {
    if (!this.drag) return;
    this.setAreaFrom(this.drag, this.cellAt(e));
    this.drag = null;
    this.draw();
  }

  private draw(): void {
    if (!this.img.complete || this.img.naturalWidth === 0) return;
    const s = this.scale;
    const w = this.item.width * s;
    const h = this.item.height * s;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    // Checker behind transparent pixels
    this.checker ??= makeChecker(ctx);
    ctx.fillStyle = this.checker;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(this.img, 0, 0, w, h);

    const t = this.tile * s;
    if (t >= 6) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let c = 0; c <= this.cols; c++) {
        ctx.moveTo(c * t + 0.5, 0);
        ctx.lineTo(c * t + 0.5, this.rows * t);
      }
      for (let r = 0; r <= this.rows; r++) {
        ctx.moveTo(0, r * t + 0.5);
        ctx.lineTo(this.cols * t, r * t + 0.5);
      }
      ctx.stroke();
    }

    const a = this.area;
    if (a) {
      const x = a.col * t;
      const y = a.row * t;
      const aw = a.w * t;
      const ah = a.h * t;
      // Dim everything outside the selection
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(0, 0, w, y);
      ctx.fillRect(0, y + ah, w, h - y - ah);
      ctx.fillRect(0, y, x, ah);
      ctx.fillRect(x + aw, y, w - x - aw, ah);
      ctx.strokeStyle = '#6be3a0';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, aw - 2, ah - 2);
    }
    if (this.hover && !this.drag) {
      ctx.strokeStyle = 'rgba(122, 180, 255, 0.9)';
      ctx.lineWidth = 1;
      ctx.strokeRect(this.hover.col * t + 0.5, this.hover.row * t + 0.5, t - 1, t - 1);
    }
  }
}

function makeChecker(ctx: CanvasRenderingContext2D): CanvasPattern {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const g = c.getContext('2d')!;
  g.fillStyle = '#26262b';
  g.fillRect(0, 0, 16, 16);
  g.fillStyle = '#2e2e34';
  g.fillRect(8, 0, 8, 8);
  g.fillRect(0, 8, 8, 8);
  return ctx.createPattern(c, 'repeat')!;
}
