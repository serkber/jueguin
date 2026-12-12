// __DEBUG__-only Scene → Inspector → Background tab: paints the scene's ground in the viewport.
//
// Two layers, edited with the same tools:
//   Paint:     terrains. While the mouse moves over the ground, the result floats on the map (not applied yet).
//              Edges are tiled by themselves (corner-based autotiling, src/groundTerrain.ts + the tileset's
//              terrain file public/data/tilesets/<tileset>.json); an edge tile with no piece for its corner mix
//              isn't painted (it keeps its tile: a hard cut, shown red). Holding the right button opens a radial
//              menu around the cursor with every terrain, the ones that fit in that tile without hard cuts framed
//              green: move toward one (it previews on the map) and release to pick it; release in the middle or
//              Esc cancels. Erase paints the scene's most common terrain back.
//   Collision: background collision on the 8px collision grid, apart from the entities' own. Draw blocks, Erase
//              (or the right button) frees.
// Tools: Brush (size x size cells, drag), Rectangle / Ellipse (drag a box; filled, or an outline `size` cells
// thick), Line (drag; `size` cells wide). The viewport mouse is routed here by the DebugPanel while this tab is open
// (edit mode only). Every stroke / shape is one undo step and marks the scene dirty (saved with Save).

import { COLLISION_CELL, TILE, type VillageLevel } from './level';
import { loadTerrainSet, planTerrainPaintCells, terrainSetUrl, TerrainCorners, type TerrainPaintPlan, type TerrainSet } from './groundTerrain';
import type { SpriteBatcher } from './spriteBatcher';

type Layer = 'paint' | 'collision';
type ShapeTool = 'brush' | 'rect' | 'ellipse' | 'line';
type Tint = [number, number, number, number];
type Cell = [number, number];

const TINT_BLOCKED: Tint = [1.0, 0.45, 0.12, 0.42];
const TINT_BRUSH: Tint = [1.0, 1.0, 1.0, 0.9];
const TINT_BRUSH_ERASE: Tint = [1.0, 0.4, 0.4, 0.9];
/** Cells a shape covers (before release). */
const TINT_GHOST: Tint = [1.0, 1.0, 1.0, 0.16];
const TINT_GHOST_ERASE: Tint = [1.0, 0.35, 0.35, 0.3];
/** Cells around the brush with no tile for the new edge: left as they are (a hard cut). */
const TINT_UNPAINTABLE: Tint = [1.0, 0.25, 0.25, 0.35];
const TOOL_KEY = 'jueguin.background.tool.v1';
const MAX_SIZE = 8;

const TOOLS: { id: ShapeTool; label: string; title: string }[] = [
  { id: 'brush', label: 'Brush', title: 'Paint while dragging' },
  { id: 'rect', label: 'Rectangle', title: 'Drag a box' },
  { id: 'ellipse', label: 'Ellipse', title: 'Drag a box: the ellipse inside it' },
  { id: 'line', label: 'Line', title: 'Drag a straight line' },
];

const CSS = `
#tab-background .bg-tools { display: flex; gap: 4px; margin-bottom: 6px; }
#tab-background .bg-tools .dbg-btn { flex: 1; }
#tab-background .bg-off { opacity: 0.35; }
#tab-background .bg-note { font-size: 10.5px; color: var(--muted); line-height: 1.45; }
#tab-background .bg-note b { color: #c9c9d1; font-weight: 600; }
.bg-radial { position: fixed; z-index: 1000; width: 0; height: 0; pointer-events: none; }
.bg-radial-item {
  position: absolute; box-sizing: content-box; width: 36px; height: 36px; margin: -20px 0 0 -20px;
  border: 2px solid #3a3a42;
  transition: transform 60ms ease-out;
}
.bg-radial-item canvas { display: block; width: 36px; height: 36px; image-rendering: pixelated; }
.bg-radial-item.fits { border-color: #4cd964; }
.bg-radial-item.hot { transform: scale(1.3); z-index: 1; }
.bg-radial-label {
  position: absolute; transform: translate(-50%, -50%); white-space: nowrap; padding: 2px 6px; border-radius: 3px;
  background: rgba(24, 24, 28, 0.92); border: 1px solid rgba(255, 255, 255, 0.12); color: #e4e4ea;
  font: 11px/1.3 system-ui, sans-serif;
}
.bg-radial-label:empty { display: none; }
`;
/** Radial menu: distance (px) the mouse must move from the center before an option is picked. */
const RADIAL_DEAD_ZONE = 16;

export interface BackgroundInspectorHooks {
  /** The scene was edited (marks it dirty and makes an undo step). */
  onEdited: () => void;
  /** Painting only happens in edit mode. */
  isEditing: () => boolean;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Cells of a straight line between two cells (Bresenham). */
function lineCells(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  let [x, y] = a;
  const dx = Math.abs(b[0] - x);
  const dy = -Math.abs(b[1] - y);
  const sx = x < b[0] ? 1 : -1;
  const sy = y < b[1] ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push([x, y]);
    if (x === b[0] && y === b[1]) return out;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

export class BackgroundInspector {
  private isActive = false;

  private layer: Layer = 'paint';
  private tool: ShapeTool = 'brush';
  /** Brush size, line width and shape outline thickness, in cells. */
  private size = 1;
  /** Rectangle / Ellipse: filled (true) or an outline `size` cells thick. */
  private filled = true;
  private erase = false;
  private terrainId = '';
  /** Draw the scene's entities while this tab is open (off: only the ground, to paint under them). */
  private showEntities = true;

  private set: TerrainSet | null = null;
  private setUrl = '';
  private sheet: HTMLImageElement | null = null;
  private sheetUrl = '';
  /** Terrain per tile corner of the open scene (from the scene file, or guessed from its tiles). */
  private corners: TerrainCorners | null = null;

  /** Mouse held: brush strokes paint as they go, shapes are applied on release. */
  private stroke: { erase: boolean; start: Cell; end: Cell; lastX: number; lastY: number; base: string } | null = null;
  private hover: { x: number; y: number } | null = null;
  /** Cells the current brush / shape covers (grid of the current layer). */
  private ghost: Cell[] = [];
  /** Paint: floating plan of the ghost cells, and what it was planned for. */
  private preview: { plan: TerrainPaintPlan; key: string } | null = null;
  /** Paint: the open radial terrain menu (right button held). */
  private menu: {
    el: HTMLElement;
    label: HTMLElement;
    cx: number;
    cy: number;
    cells: Cell[];
    options: { id: string; angle: number; plan: TerrainPaintPlan; el: HTMLElement }[];
    hot: number;
    detach: () => void;
  } | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly level: VillageLevel,
    private readonly hooks: BackgroundInspectorHooks,
  ) {
    // Always rewrite the rules: after a hot reload the old <style> would otherwise keep the previous CSS
    let style = document.getElementById('background-inspector-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'background-inspector-style';
      document.head.appendChild(style);
    }
    style.textContent = CSS;
    try {
      const saved = JSON.parse(localStorage.getItem(TOOL_KEY) ?? '{}') as {
        layer?: string; tool?: string; size?: number; filled?: boolean; terrain?: string; showEntities?: boolean;
      };
      // Older prefs kept the layer in `tool`
      if (saved.layer === 'collision' || saved.tool === 'collision') this.layer = 'collision';
      if (TOOLS.some((t) => t.id === saved.tool)) this.tool = saved.tool as ShapeTool;
      if (typeof saved.size === 'number') this.size = Math.max(1, Math.min(MAX_SIZE, Math.round(saved.size)));
      if (typeof saved.filled === 'boolean') this.filled = saved.filled;
      if (typeof saved.terrain === 'string') this.terrainId = saved.terrain;
      if (typeof saved.showEntities === 'boolean') this.showEntities = saved.showEntities;
    } catch {
      // Defaults
    }
    this.applyEntityVisibility();
    this.render();
    void this.loadAssets();
  }

  /** Set by the DebugPanel: the tab is visible (overlay drawn, viewport mouse routed here). */
  get active(): boolean {
    return this.isActive;
  }

  set active(on: boolean) {
    if (on === this.isActive) return;
    this.isActive = on;
    this.applyEntityVisibility();
    if (!on) {
      this.stroke = null;
      this.closeMenu(false);
      this.clearPreview();
    }
  }

  /** The level loaded a scene (open, undo / redo, Stop, Discard): re-read its terrain and tileset. */
  onSceneReloaded(): void {
    this.stroke = null;
    this.corners = null;
    this.preview = null; // the level dropped its preview with the old ground
    this.closeMenu(false);
    void this.loadAssets();
  }

  /** Entities are hidden only in edit mode while this tab is open with `Show entities` off. */
  private applyEntityVisibility(): void {
    this.level.hideEntities = () => this.isActive && !this.showEntities && this.hooks.isEditing();
  }

  get stroking(): boolean {
    return this.stroke !== null;
  }

  // --- Grid ---

  /** Cell size of the current layer (ground tile or collision cell). */
  private get unit(): number {
    return this.layer === 'paint' ? TILE : COLLISION_CELL;
  }

  private cellOf(world: { x: number; y: number }): Cell {
    return [Math.floor(world.x / this.unit), Math.floor(world.y / this.unit)];
  }

  /** size x size cells centered on (c, r). */
  private brushCells(c: number, r: number): Cell[] {
    const n = this.size;
    const c0 = c - Math.floor((n - 1) / 2);
    const r0 = r - Math.floor((n - 1) / 2);
    const out: Cell[] = [];
    for (let y = r0; y < r0 + n; y++) for (let x = c0; x < c0 + n; x++) out.push([x, y]);
    return out;
  }

  /** Cells of the current tool's shape from cell a to cell b. */
  private shapeCells(a: Cell, b: Cell): Cell[] {
    const out = new Map<string, Cell>();
    const add = (c: number, r: number) => out.set(`${c},${r}`, [c, r]);
    const n = this.size;
    if (this.tool === 'brush' || this.tool === 'line') {
      for (const [c, r] of lineCells(a, b)) for (const [x, y] of this.brushCells(c, r)) add(x, y);
      return [...out.values()];
    }
    const c0 = Math.min(a[0], b[0]);
    const c1 = Math.max(a[0], b[0]);
    const r0 = Math.min(a[1], b[1]);
    const r1 = Math.max(a[1], b[1]);
    if (this.tool === 'rect') {
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const edge = Math.min(c - c0, c1 - c, r - r0, r1 - r);
          if (this.filled || edge < n) add(c, r);
        }
      }
      return [...out.values()];
    }
    // Ellipse inside the box (cell centers); the outline is what's left out of the ellipse shrunk by `size`
    const cx = (c0 + c1 + 1) / 2;
    const cy = (r0 + r1 + 1) / 2;
    const rx = (c1 - c0 + 1) / 2;
    const ry = (r1 - r0 + 1) / 2;
    const inside = (c: number, r: number, ex: number, ey: number) =>
      ex > 0 && ey > 0 && ((c + 0.5 - cx) / ex) ** 2 + ((r + 0.5 - cy) / ey) ** 2 <= 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (inside(c, r, rx, ry) && (this.filled || !inside(c, r, rx - n, ry - n))) add(c, r);
      }
    }
    return [...out.values()];
  }

  // --- Viewport input (routed by the DebugPanel) ---

  setHover(world: { x: number; y: number } | null): void {
    if (this.menu) return; // the menu previews its own tile
    this.hover = world;
    this.updateGhost();
  }

  /**
   * Left button: draws (or erases, with Erase on). Right button: terrain menu (Paint) or erases (Collision).
   * `client`: the mouse in page pixels (places the menu).
   */
  beginStroke(world: { x: number; y: number }, button: number, client?: { x: number; y: number }): void {
    if (!this.hooks.isEditing() || this.menu || this.stroke) return;
    const right = button === 2;
    if (right && this.layer === 'paint') {
      if (client) this.openMenu(world, client);
      return;
    }
    const cell = this.cellOf(world);
    const erase = this.erase || right;
    this.stroke = { erase, start: cell, end: cell, lastX: world.x, lastY: world.y, base: erase ? this.baseTerrain() : '' };
    this.hover = world;
    if (this.tool === 'brush') this.apply(this.brushCells(cell[0], cell[1]));
    this.updateGhost(true);
  }

  strokeTo(world: { x: number; y: number }): void {
    const s = this.stroke;
    if (!s) return;
    this.hover = world;
    const cell = this.cellOf(world);
    if (this.tool === 'brush') {
      // Every cell between the last two mouse events, so fast drags leave no holes
      const from = this.cellOf({ x: s.lastX, y: s.lastY });
      if (from[0] !== cell[0] || from[1] !== cell[1]) this.apply(this.shapeCells(from, cell));
      s.lastX = world.x;
      s.lastY = world.y;
    }
    s.end = cell;
    this.updateGhost();
  }

  endStroke(): void {
    const s = this.stroke;
    if (!s) return;
    if (this.tool !== 'brush') this.apply(this.shapeCells(s.start, s.end));
    this.stroke = null;
    this.updateGhost(true);
  }

  /** Draws / erases `cells` on the current layer. */
  private apply(cells: Cell[]): void {
    const s = this.stroke;
    if (!s || cells.length === 0) return;
    let changed = false;
    if (this.layer === 'collision') {
      for (const [c, r] of cells) changed = this.level.setGroundBlocked(c, r, !s.erase) || changed;
    } else {
      changed = this.paintTerrain(s.erase ? s.base : this.terrainId, cells);
    }
    if (changed) {
      this.hooks.onEdited();
      if (this.layer === 'collision') this.renderCollisionStats();
    }
  }

  /** The scene's most common terrain (what Erase paints back on the Paint layer). */
  private baseTerrain(): string {
    const corners = this.ensureCorners();
    if (!corners) return this.terrainId;
    const count = new Map<string, number>();
    for (const id of corners.ids) if (id) count.set(id, (count.get(id) ?? 0) + 1);
    let best = this.terrainId;
    let most = -1;
    for (const [id, n] of count) {
      if (n > most) {
        most = n;
        best = id;
      }
    }
    return best;
  }

  private planCells(id: string, cells: Cell[]): TerrainPaintPlan | null {
    const set = this.set;
    if (!set || !set.get(id)) return null;
    const corners = this.ensureCorners();
    if (!corners) return null;
    return planTerrainPaintCells(set, corners, id, cells, 0);
  }

  private paintTerrain(id: string, cells: Cell[]): boolean {
    const plan = this.planCells(id, cells);
    const corners = this.corners;
    if (!plan || !corners || plan.corners.size === 0) return false;
    this.clearPreview();
    for (const [v, t] of plan.corners) corners.ids[v] = t;
    const cols = this.level.mapCols;
    for (const [cell, tile] of plan.cells) this.level.setGroundTileId(cell % cols, Math.floor(cell / cols), tile);
    this.level.setGroundTerrain(corners.serialize());
    return true;
  }

  /** Recomputes the cells under the brush / shape and, on the Paint layer, the floating preview of painting them. */
  private updateGhost(force = false): void {
    if (this.menu) return;
    const h = this.hover;
    if (!this.isActive || !h || !this.hooks.isEditing()) {
      this.ghost = [];
      this.clearPreview();
      return;
    }
    const s = this.stroke;
    const here = this.cellOf(h);
    // While dragging a shape: the shape so far; otherwise what one click would draw here
    this.ghost = s && this.tool !== 'brush'
      ? this.shapeCells(s.start, s.end)
      : this.tool === 'brush' ? this.brushCells(here[0], here[1]) : this.shapeCells(here, here);
    if (this.layer !== 'paint') {
      this.clearPreview();
      return;
    }
    const id = (s ? s.erase : this.erase) ? (s?.base || this.baseTerrain()) : this.terrainId;
    const key = `${id}|${this.ghost.map((c) => c.join(',')).join(';')}`;
    if (!force && this.preview?.key === key) return;
    const plan = this.planCells(id, this.ghost);
    this.preview = plan ? { plan, key } : null;
    this.level.setGroundPreview(plan?.cells ?? null);
  }

  private clearPreview(): void {
    if (this.preview) this.level.setGroundPreview(null);
    this.preview = null;
  }

  // --- Radial terrain menu (Paint, right button held) ---

  /** Every terrain, related ones next to each other (groups first). */
  private terrainOrder(): string[] {
    const set = this.set;
    if (!set) return [];
    const grouped = set.groups.flatMap((g) => g.terrains).filter((id) => set.get(id));
    return [...grouped, ...set.terrains.map((t) => t.id).filter((id) => !grouped.includes(id))];
  }

  private openMenu(world: { x: number; y: number }, client: { x: number; y: number }): void {
    const set = this.set;
    if (!set) return;
    const [c0, r0] = this.cellOf(world);
    if (c0 < 0 || r0 < 0 || c0 >= this.level.mapCols || r0 >= this.level.mapRows) return;
    const cells = this.tool === 'brush' ? this.brushCells(c0, r0) : [[c0, r0] as Cell];
    // Every terrain; the ones that fit here completely (no hard cut around the tile) are marked green
    const fits = this.terrainOrder()
      .map((id) => ({ id, plan: this.planCells(id, cells) }))
      .filter((o): o is { id: string; plan: TerrainPaintPlan } => o.plan !== null);
    if (fits.length === 0) return;

    const el = document.createElement('div');
    el.className = 'bg-radial';
    el.style.left = `${client.x}px`;
    el.style.top = `${client.y}px`;
    const radius = Math.max(80, (fits.length * 52) / (2 * Math.PI));
    const options = fits.map((o, i) => {
      // First option straight up, then clockwise
      const angle = -Math.PI / 2 + (i / fits.length) * Math.PI * 2;
      const t = set.get(o.id)!;
      const item = document.createElement('div');
      item.className = `bg-radial-item${o.id === this.terrainId ? ' current' : ''}${o.plan.blocked.length === 0 ? ' fits' : ''}`;
      item.style.left = `${Math.cos(angle) * radius}px`;
      item.style.top = `${Math.sin(angle) * radius}px`;
      const cv = document.createElement('canvas');
      cv.width = TILE;
      cv.height = TILE;
      cv.style.background = t.color;
      this.drawTile(cv, t.tile);
      item.appendChild(cv);
      el.appendChild(item);
      return { id: o.id, angle, plan: o.plan, el: item };
    });
    const label = document.createElement('div');
    label.className = 'bg-radial-label';
    el.appendChild(label);
    document.body.appendChild(el);

    const onMove = (e: MouseEvent) => this.menuMove(e.clientX, e.clientY);
    const onUp = (e: MouseEvent) => {
      if (e.button === 2) this.closeMenu(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeMenu(false);
      }
    };
    // Releasing the right button over a dock must not open the browser's context menu
    const onContext = (e: Event) => e.preventDefault();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('contextmenu', onContext, true);
    const detach = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKey, true);
      // The context menu event comes right after the mouseup
      setTimeout(() => window.removeEventListener('contextmenu', onContext, true), 100);
    };

    this.menu = { el, label, cx: client.x, cy: client.y, cells, options, hot: -1, detach };
    this.hover = { x: (c0 + 0.5) * TILE, y: (r0 + 0.5) * TILE };
    this.setMenuHot(-1);
  }

  private menuMove(x: number, y: number): void {
    const m = this.menu;
    if (!m) return;
    const dx = x - m.cx;
    const dy = y - m.cy;
    if (Math.hypot(dx, dy) < RADIAL_DEAD_ZONE) {
      this.setMenuHot(-1);
      return;
    }
    // Nearest option by direction
    const a = Math.atan2(dy, dx);
    let best = -1;
    let bestDiff = Infinity;
    m.options.forEach((o, i) => {
      const diff = Math.abs(Math.atan2(Math.sin(a - o.angle), Math.cos(a - o.angle)));
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    });
    this.setMenuHot(best);
  }

  /** Highlights option `i` (-1: none) and previews it on the map (none: the current terrain). */
  private setMenuHot(i: number): void {
    const m = this.menu;
    if (!m || (i === m.hot && i !== -1)) return;
    m.hot = i;
    m.options.forEach((o, j) => o.el.classList.toggle('hot', j === i));
    const o = m.options[i];
    m.label.textContent = o ? (this.set?.get(o.id)?.name ?? o.id) : '';
    const plan = o ? o.plan : this.planCells(this.terrainId, m.cells);
    this.preview = plan ? { plan, key: '' } : null;
    this.level.setGroundPreview(plan?.cells ?? null);
  }

  /** Closes the menu; `pick`: select the highlighted terrain (if any). */
  private closeMenu(pick: boolean): void {
    const m = this.menu;
    if (!m) return;
    this.menu = null;
    m.detach();
    m.el.remove();
    const o = pick ? m.options[m.hot] : undefined;
    if (o) {
      this.terrainId = o.id;
      this.savePrefs();
    }
    this.updateGhost(true);
  }

  private ensureCorners(): TerrainCorners | null {
    if (this.corners) return this.corners;
    const set = this.set;
    if (!set) return null;
    const lv = this.level;
    const saved = lv.getGroundTerrain();
    this.corners = saved
      ? TerrainCorners.parse(lv.mapCols, lv.mapRows, saved, set)
      : TerrainCorners.infer(lv.mapCols, lv.mapRows, (c, r) => lv.getGroundTileId(c, r), set);
    return this.corners;
  }

  // --- Overlay (Layer 5, debug-rect) ---

  renderOverlay(batcher: SpriteBatcher, zoom: number): void {
    if (!this.isActive || !this.hooks.isEditing()) return;
    const rect = (x: number, y: number, w: number, h: number, tint: Tint) => batcher.submit({
      texture: this.level.texShadow,
      pipelineId: 'debug-rect',
      layer: 5,
      layerName: '5 · Background editor',
      x, y, width: w, height: h,
      pivotX: 0,
      pivotY: 0,
      tint,
      uv: [0, 0, 1, 1],
    });
    const t = Math.max(0.5, 1.5 / zoom);
    const outline = (x: number, y: number, w: number, h: number, tint: Tint) => {
      rect(x - t, y - t, w + 2 * t, t, tint);
      rect(x - t, y + h, w + 2 * t, t, tint);
      rect(x - t, y, t, h, tint);
      rect(x + w, y, t, h, tint);
    };

    // Background collision: always shown while this tab is open
    const g = this.level.collisionGrid;
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        if (g.groundFlags[r * g.cols + c] !== 0) rect(c * COLLISION_CELL, r * COLLISION_CELL, COLLISION_CELL, COLLISION_CELL, TINT_BLOCKED);
      }
    }

    if (!this.hover || this.menu) return;
    const u = this.unit;
    const erase = this.stroke ? this.stroke.erase : this.erase;
    if (this.tool === 'brush' && this.ghost.length > 0) {
      // The brush square
      const [c0, r0] = this.ghost[0];
      outline(c0 * u, r0 * u, this.size * u, this.size * u, erase ? TINT_BRUSH_ERASE : TINT_BRUSH);
    } else {
      for (const [c, r] of this.ghost) rect(c * u, r * u, u, u, erase ? TINT_GHOST_ERASE : TINT_GHOST);
    }
    // Paint: cells around the brush with no tile for the new edge stay as they are (a hard cut)
    if (this.layer === 'paint') {
      const cols = this.level.mapCols;
      for (const cell of this.preview?.plan.blocked ?? []) {
        rect((cell % cols) * TILE, Math.floor(cell / cols) * TILE, TILE, TILE, TINT_UNPAINTABLE);
      }
    }
  }

  // --- Assets ---

  private async loadAssets(): Promise<void> {
    const url = this.level.groundTilesetUrl;
    if (url !== this.sheetUrl) {
      this.sheetUrl = url;
      const img = new Image();
      img.src = url;
      try {
        await img.decode();
        if (this.sheetUrl === url) this.sheet = img;
      } catch {
        if (this.sheetUrl === url) this.sheet = null;
      }
    }
    if (url !== this.setUrl) {
      this.setUrl = url;
      this.set = await loadTerrainSet(url).catch(() => null);
    }
    if (this.set) {
      this.terrainId = this.set.canonical(this.terrainId);
      if (!this.set.get(this.terrainId)) this.terrainId = this.set.terrains[0]?.id ?? '';
    }
    this.render();
  }

  // --- UI ---

  private savePrefs(): void {
    localStorage.setItem(TOOL_KEY, JSON.stringify({
      layer: this.layer, tool: this.tool, size: this.size, filled: this.filled, terrain: this.terrainId,
      showEntities: this.showEntities,
    }));
  }

  private render(): void {
    const btn = (attr: string, value: string, on: boolean, label: string, title: string) =>
      `<button class="dbg-btn mini${on ? ' active' : ''}" ${attr}="${value}" title="${esc(title)}">${label}</button>`;
    const shape = this.tool === 'rect' || this.tool === 'ellipse';
    const sizeLabel = this.tool === 'brush' ? 'Size' : this.tool === 'line' ? 'Width' : 'Border';
    const missingSet = this.layer === 'paint' && !this.set && this.setUrl
      ? `<div class="bg-note">No terrain file for this tileset (<span class="mono">${esc(terrainSetUrl(this.level.groundTilesetUrl))}</span>).
          Generate it with <span class="mono">python tools/build-tileset-terrains.py</span>.</div>`
      : '';

    this.root.innerHTML = `
      <div class="dbg-sec">
        <div class="sec-title"><span>Background</span></div>
        <div class="bg-tools">
          ${btn('data-layer', 'paint', this.layer === 'paint', 'Paint', 'Paint terrains (right-click in the viewport: terrain palette)')}
          ${btn('data-layer', 'collision', this.layer === 'collision', 'Collision', "Background collision (8px cells), apart from the entities' own")}
        </div>
        <label class="chk-row" title="Draw the scene's entities while this tab is open (off: only the ground, to paint under them)">
          <input id="bg-show-entities" type="checkbox" ${this.showEntities ? 'checked' : ''} />
          <span>Show entities</span>
        </label>
        ${this.layer === 'paint' ? '<div class="bg-note"><b>Right-click</b> in the viewport shows the terrain palette.</div>' : ''}
        ${missingSet}
      </div>
      <div class="dbg-sec">
        <div class="sec-title"><span>Tool</span></div>
        <div class="bg-tools">${TOOLS.map((t) => btn('data-shape', t.id, this.tool === t.id, t.label, t.title)).join('')}</div>
        <div class="slider-row${shape && this.filled ? ' bg-off' : ''}">
          <span class="s-lbl">${sizeLabel}</span>
          <input id="bg-size" type="range" min="1" max="${MAX_SIZE}" step="1" value="${this.size}" ${shape && this.filled ? 'disabled' : ''} />
          <span id="bg-size-val" class="mono" style="min-width:38px;text-align:right;">${this.size}</span>
        </div>
        ${shape ? `
          <label class="chk-row">
            <input id="bg-filled" type="checkbox" ${this.filled ? 'checked' : ''} />
            <span>Filled</span>
          </label>` : ''}
        <div class="bg-tools">
          ${btn('data-mode', 'draw', !this.erase, 'Draw', this.layer === 'paint' ? 'Paint the picked terrain' : 'Block cells')}
          ${btn('data-mode', 'erase', this.erase, 'Erase', this.layer === 'paint' ? "Paint the scene's most common terrain back" : 'Free cells (also the right button)')}
        </div>
      </div>
      ${this.layer === 'collision' ? `
      <div class="dbg-sec">
        <div class="btn-row">
          <button id="bg-col-clear" class="dbg-btn mini" title="Free every background collision cell">Clear all</button>
          <span id="bg-col-stats" class="bg-note"></span>
        </div>
      </div>` : ''}`;

    const changed = () => {
      this.savePrefs();
      this.render();
      this.updateGhost(true);
    };
    this.root.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((b) => b.addEventListener('click', () => {
      this.layer = b.dataset.layer as Layer;
      changed();
    }));
    this.root.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((b) => b.addEventListener('click', () => {
      this.tool = b.dataset.shape as ShapeTool;
      changed();
    }));
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => {
      this.erase = b.dataset.mode === 'erase';
      changed();
    }));
    const size = this.root.querySelector<HTMLInputElement>('#bg-size')!;
    size.addEventListener('input', () => {
      this.size = Number(size.value);
      this.root.querySelector('#bg-size-val')!.textContent = String(this.size);
      this.savePrefs();
      this.updateGhost(true);
    });
    this.root.querySelector<HTMLInputElement>('#bg-show-entities')!.addEventListener('change', (e) => {
      this.showEntities = (e.target as HTMLInputElement).checked;
      this.applyEntityVisibility();
      this.savePrefs();
    });
    this.root.querySelector<HTMLInputElement>('#bg-filled')?.addEventListener('change', (e) => {
      this.filled = (e.target as HTMLInputElement).checked;
      changed();
    });
    this.root.querySelector('#bg-col-clear')?.addEventListener('click', () => {
      const g = this.level.collisionGrid;
      let any = false;
      for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) any = this.level.setGroundBlocked(c, r, false) || any;
      if (any) this.hooks.onEdited();
      this.renderCollisionStats();
    });
    this.renderCollisionStats();
  }

  private renderCollisionStats(): void {
    const el = this.root.querySelector('#bg-col-stats');
    if (!el) return;
    const n = this.level.collisionGrid.groundFlags.reduce((s, f) => s + (f !== 0 ? 1 : 0), 0);
    el.textContent = `${n} blocked cell${n === 1 ? '' : 's'}`;
  }

  /** Draws tileset tile `tile` into a 16x16 canvas (once the sheet is loaded). */
  private drawTile(cv: HTMLCanvasElement, tile: number): void {
    const img = this.sheet;
    if (!img) return;
    const cols = Math.max(1, Math.floor(img.width / TILE));
    const ctx = cv.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, (tile % cols) * TILE, Math.floor(tile / cols) * TILE, TILE, TILE, 0, 0, TILE, TILE);
  }
}
