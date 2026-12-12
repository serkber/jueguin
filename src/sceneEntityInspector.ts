// __DEBUG__-only Scene → Inspector → Entities tab: edits the selected entity instance (or the player) and owns
// the editor selection (the Outliner and the viewport select through it). Edits apply to that instance only: on its first edit the instance gets its
// own copy of the base entity definition (saved inline in the scene file); "Revert to base" drops the copy.
// Footprint grids and spritesheet animation are still authored on the base entity in the Entity Editor.
// Behaviour parameters (src/behaviours.ts) are edited the same way, live: changes made while playing apply at once.

import { behavioursHtml, wireBehaviours } from './behaviourInspector';
import type { Camera2D } from './camera';
import {
  ENTITY_SUBDIV,
  ENTITY_TILE,
  makeDefaultLight,
  resizeMask,
  type EntityCategory,
  type EntityDef,
  type EntityLight,
} from './entities';
import type { PlacedProp, VillageLevel } from './level';
import type { SpriteBatcher, VolumeShape } from './spriteBatcher';

export type SceneSelection = { kind: 'prop'; prop: PlacedProp } | { kind: 'player' } | null;

const CATEGORIES: { id: EntityCategory; label: string }[] = [
  { id: 'building', label: 'Building' },
  { id: 'prop', label: 'Prop / Statue' },
  { id: 'nature', label: 'Nature' },
  { id: 'animal', label: 'Animal' },
  { id: 'character', label: 'Character' },
  { id: 'decal', label: 'Ground Decal' },
];

const OUTLINE_TINT: [number, number, number, number] = [1.0, 0.82, 0.25, 0.95];

function rgbToHex(rgb: [number, number, number]): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function countMask(mask: readonly number[]): number {
  let n = 0;
  for (const v of mask) if (v) n++;
  return n;
}

/** World rect (top-left + size, px) where a prop's sprite is drawn. */
export function propSpriteRect(p: PlacedProp): { x: number; y: number; w: number; h: number } {
  const s = p.stamp.sprite;
  if (s) return { x: p.x - s.frameW * 0.5, y: p.y + (s.footOffset ?? 0) - s.frameH, w: s.frameW, h: s.frameH };
  const w = p.stamp.w * ENTITY_TILE;
  const h = p.stamp.h * ENTITY_TILE;
  return { x: p.x - w * 0.5, y: p.y - h, w, h };
}

export class SceneEntityInspector {
  selection: SceneSelection = null;
  private readonly elDetail: HTMLElement;
  /** Called after anything the Outliner shows changed (selection, positions, names, instances added / removed). */
  private readonly listeners: (() => void)[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly level: VillageLevel,
    private readonly camera: Camera2D,
    private readonly hooks: { onEdited: () => void; isEditing: () => boolean },
  ) {
    this.root.innerHTML = '<div id="ei-detail"></div>';
    this.elDetail = this.root.querySelector('#ei-detail')!;
    this.render();
  }

  select(sel: SceneSelection): void {
    this.selection = sel;
    this.render();
  }

  /** Subscribes to selection / instance list changes (the Outliner). */
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Notifies the listeners that the instance list or the selection changed. */
  changed(): void {
    for (const fn of this.listeners) fn();
  }

  /** Adds an instance of a base entity at a world position, selects it and marks the scene edited. */
  addInstance(baseId: string, x: number, y: number): void {
    const prop = this.level.addEntityInstance(baseId, x, y);
    if (!prop) return;
    this.hooks.onEdited();
    this.select({ kind: 'prop', prop });
  }

  /** Centers the camera on the selection. */
  focusSelection(): void {
    const pos = this.selectionPos();
    if (!pos) return;
    this.camera.followPlayer = false;
    this.camera.snapImmediate(pos.x, pos.y - 16);
  }

  /** Re-validates the selection after the scene was reloaded (Stop / Reset / Discard / scene switch). */
  onSceneReloaded(): void {
    if (this.selection?.kind === 'prop' && !this.level.getProps().includes(this.selection.prop)) {
      this.selection = null;
    }
    this.render();
  }

  /** Cheap refresh of the position fields while the selection is being dragged in the viewport. */
  refreshTransform(): void {
    const pos = this.selectionPos();
    if (!pos) return;
    const x = this.elDetail.querySelector<HTMLInputElement>('#ei-x');
    const y = this.elDetail.querySelector<HTMLInputElement>('#ei-y');
    if (x && document.activeElement !== x) x.value = String(Math.round(pos.x * 100) / 100);
    if (y && document.activeElement !== y) y.value = String(Math.round(pos.y * 100) / 100);
    const tile = this.elDetail.querySelector<HTMLElement>('#ei-tile');
    if (tile) tile.textContent = `${(pos.x / ENTITY_TILE).toFixed(2)}, ${(pos.y / ENTITY_TILE).toFixed(2)}`;
    this.changed();
  }

  /** Selection outline (Layer 5, debug-rect pipeline). */
  renderOverlay(batcher: SpriteBatcher): void {
    const sel = this.selection;
    if (!sel) return;
    const r = sel.kind === 'prop'
      ? propSpriteRect(sel.prop)
      : this.playerRect();
    const t = Math.max(0.5, 1.5 / this.camera.zoom);
    const rect = (x: number, y: number, w: number, h: number) => batcher.submit({
      texture: this.level.texShadow,
      pipelineId: 'debug-rect',
      layer: 5,
      layerName: '5 · Selection',
      x, y, width: w, height: h,
      pivotX: 0,
      pivotY: 0,
      tint: OUTLINE_TINT,
      uv: [0, 0, 1, 1],
    });
    rect(r.x - t, r.y - t, r.w + 2 * t, t);
    rect(r.x - t, r.y + r.h, r.w + 2 * t, t);
    rect(r.x - t, r.y, t, r.h);
    rect(r.x + r.w, r.y, t, r.h);
    // Anchor (bottom-center / feet) marker
    const ax = sel.kind === 'prop' ? sel.prop.x : this.level.player.x;
    const ay = sel.kind === 'prop' ? sel.prop.y : this.level.player.y;
    rect(ax - 1.5, ay - 1.5, 3, 3);
  }

  /** World rect of the player sprite (follows it while playing). */
  private playerRect(): { x: number; y: number; w: number; h: number } {
    const pl = this.level.player;
    const s = pl.def.sprite;
    const w = s?.frameW ?? ENTITY_TILE;
    const h = s?.frameH ?? ENTITY_TILE;
    return { x: pl.x - w * 0.5, y: pl.y + (s?.footOffset ?? 0) - h, w, h };
  }

  /** Deletes the selected instance (Delete key in the viewport). */
  deleteSelected(): void {
    if (this.selection?.kind !== 'prop') return;
    this.level.removeEntityInstance(this.selection.prop);
    this.selection = null;
    this.hooks.onEdited();
    this.render();
  }

  selectionPos(): { x: number; y: number } | null {
    if (!this.selection) return null;
    return this.selection.kind === 'prop' ? this.selection.prop : this.level.spawn;
  }

  render(): void {
    this.renderDetail();
    this.changed();
  }

  private renderDetail(): void {
    const sel = this.selection;
    if (!sel) {
      this.elDetail.innerHTML = `<div class="dbg-sec"><span class="muted">Nothing selected. Pick an instance in the Outliner or click a sprite in the scene; add new ones from the Entities browser below.</span></div>`;
      return;
    }
    if (sel.kind === 'player') {
      this.renderPlayerDetail();
      return;
    }

    const p = sel.prop;
    const d = p.stamp;
    const lights = d.lights ?? [];
    const totalCells = d.w * ENTITY_SUBDIV * d.h * ENTITY_SUBDIV;
    const hasBase = !!this.level.getEntityDef(p.baseId);
    this.elDetail.innerHTML = `
      <div class="dbg-sec">
        <div class="sec-title">
          <span>Instance #${p.id}</span>
          <span id="ei-badge" class="tag">${p.local ? 'Own copy' : 'Uses base'}</span>
        </div>
        <div class="row-between">
          <span class="muted">Base <code class="mono">${esc(p.baseId)}</code></span>
          ${hasBase ? `<a class="dbg-link" href="/entities.html?entity=${encodeURIComponent(p.baseId)}" title="Open the base entity in the Entity Editor">Edit base &rarr;</a>` : '<span class="muted">(base missing)</span>'}
        </div>
        <div id="ei-local-note" class="muted${p.local ? '' : ' hidden'}" style="font-size:10.5px;">
          This instance has its own copy of the entity: edits to the base don't reach it.
        </div>
        <div class="btn-row">
          <button id="ei-dup" class="dbg-btn mini">Duplicate</button>
          <button id="ei-del" class="dbg-btn mini">Delete</button>
          <button id="ei-revert" class="dbg-btn mini${p.local && hasBase ? '' : ' hidden'}" title="Drop this instance's copy and use the base entity again">Revert to base</button>
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Transform</span></div>
        ${this.transformHtml(p)}
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Entity</span></div>
        <div class="field-row"><span class="field-lbl">Name</span><input id="ei-name" class="dbg-input" type="text" value="${esc(d.name)}" /></div>
        <div class="field-row"><span class="field-lbl">Category</span>
          <select id="ei-cat" style="flex:1;">${CATEGORIES.map((c) => `<option value="${c.id}"${c.id === d.category ? ' selected' : ''}>${c.label}</option>`).join('')}</select>
        </div>
        <label class="chk-row"><input id="ei-throwable" type="checkbox" ${d.throwable ? 'checked' : ''} /><span>Throwable</span></label>
        <label class="chk-row"><input id="ei-unlit" type="checkbox" ${d.unlit ? 'checked' : ''} /><span>Unlit</span></label>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Spritesheet &amp; Coords</span><span class="mono">${d.w * 16}&times;${d.h * 16}px</span></div>
        <div class="field-row"><span class="field-lbl">Albedo</span><input id="ei-albedo" class="dbg-input" type="text" value="${esc(d.albedoUrl)}" /></div>
        <div class="field-row"><span class="field-lbl">Normal</span><input id="ei-normal" class="dbg-input" type="text" value="${esc(d.normalUrl)}" placeholder="(none)" /></div>
        <div class="coord-grid">
          <label class="coord-cell"><span>Col</span><input id="ei-col" class="dbg-input" type="number" min="0" value="${d.col}" /></label>
          <label class="coord-cell"><span>Row</span><input id="ei-row" class="dbg-input" type="number" min="0" value="${d.row}" /></label>
          <label class="coord-cell"><span>W (tiles)</span><input id="ei-w" class="dbg-input" type="number" min="1" max="12" value="${d.w}" /></label>
          <label class="coord-cell"><span>H (tiles)</span><input id="ei-h" class="dbg-input" type="number" min="1" max="12" value="${d.h}" /></label>
        </div>
        ${d.sprite ? '<div class="muted" style="font-size:10.5px;">Animated spritesheet: frames come from the base entity\'s sprite setup.</div>' : ''}
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Shadow</span><span class="mono">${countMask(d.shadowCells)}/${totalCells}</span></div>
        <div class="btn-row" style="justify-content:space-between;">
          <label class="chk-row"><input id="ei-cast" type="checkbox" ${d.castShadow ? 'checked' : ''} /><span>Cast shadow</span></label>
          <label class="chk-row"><input id="ei-sao" type="checkbox" ${d.receiveSpriteAo ? 'checked' : ''} /><span>Sprite AO</span></label>
        </div>
        <div class="field-row"><span class="field-lbl">Shape</span>
          <select id="ei-shape" style="flex:1;">
            <option value="box"${d.shadowShape === 'box' ? ' selected' : ''}>Box (structures)</option>
            <option value="cylinder"${d.shadowShape === 'cylinder' ? ' selected' : ''}>Cylinder (organic)</option>
          </select>
        </div>
        <div class="slider-row">
          <span class="s-lbl">Depth</span>
          <input id="ei-depth" type="range" min="0.06" max="0.78" step="0.02" value="${d.shadowDepth}" />
          <span id="ei-depth-val" class="mono" style="min-width:38px;text-align:right;">${d.shadowDepth.toFixed(2)}</span>
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Collision</span><span id="ei-col-count" class="mono">${countMask(d.collisionCells)}/${totalCells}</span></div>
        <div class="btn-row">
          <button id="ei-col-clear" class="dbg-btn mini" title="This instance won't block movement">Clear</button>
          <span class="muted" style="font-size:10.5px;">Paint the 8&times;8px grid on the base entity in the Entity Editor.</span>
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Lights</span><span class="mono">${lights.length}</span></div>
        ${lights.map((l, li) => this.lightHtml(l, li)).join('')}
        <div class="btn-row"><button id="ei-light-add" class="dbg-btn mini">+ Add light</button></div>
      </div>
      ${this.behavioursSectionHtml(d)}
    `;
    this.wireTransform();
    this.wirePropDetail(p);
  }

  private behavioursSectionHtml(d: EntityDef): string {
    const n = d.behaviours?.length ?? 0;
    if (n === 0) return '';
    return `
      <div class="dbg-sec" id="ei-behaviours">
        <div class="sec-title"><span>Behaviours</span><span class="mono">${n}</span></div>
        ${behavioursHtml(d)}
      </div>`;
  }

  /** The player instance: transform + behaviours (edits give it its own copy of the entity, like any instance). */
  private renderPlayerDetail(): void {
    const level = this.level;
    const d = level.player.def;
    const local = level.playerLocal;
    const baseId = level.playerBaseId;
    const hasBase = !!level.getEntityDef(baseId);
    this.elDetail.innerHTML = `
      <div class="dbg-sec">
        <div class="sec-title">
          <span>${esc(d.name)}</span>
          <span id="ei-badge" class="tag">${local ? 'Own copy' : 'Uses base'}</span>
        </div>
        <div class="row-between">
          <span class="muted">Base <code class="mono">${esc(baseId)}</code></span>
          ${hasBase ? `<a class="dbg-link" href="/entities.html?entity=${encodeURIComponent(baseId)}" title="Open the base entity in the Entity Editor">Edit base &rarr;</a>` : '<span class="muted">(base missing)</span>'}
        </div>
        <div id="ei-local-note" class="muted${local ? '' : ' hidden'}" style="font-size:10.5px;">
          The player in this scene has its own copy of the entity: edits to the base don't reach it.
        </div>
        <div class="btn-row">
          <button id="ei-revert" class="dbg-btn mini${local && hasBase ? '' : ' hidden'}" title="Drop this scene's copy and use the base entity again">Revert to base</button>
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Transform</span><span class="muted">${this.hooks.isEditing() ? 'Start position' : 'Start position (playing)'}</span></div>
        ${this.transformHtml(level.spawn)}
      </div>
      ${this.behavioursSectionHtml(d) || '<div class="dbg-sec"><span class="muted">No behaviours.</span></div>'}
    `;
    this.wireTransform();
    const q = <T extends HTMLElement>(id: string) => this.elDetail.querySelector<T>(`#${id}`)!;
    q('ei-revert').addEventListener('click', () => {
      if (!level.revertPlayerToBase()) return;
      this.hooks.onEdited();
      this.render();
    });
    const sec = this.elDetail.querySelector<HTMLElement>('#ei-behaviours');
    if (sec) {
      wireBehaviours(sec, (type, key, value) => {
        const wasLocal = level.playerLocal;
        level.makePlayerLocal();
        const b = level.player.def.behaviours?.find((x) => x.type === type);
        if (b) b.params[key] = value;
        this.hooks.onEdited();
        if (!wasLocal) {
          q('ei-badge').textContent = 'Own copy';
          q('ei-local-note').classList.remove('hidden');
          if (hasBase) q('ei-revert').classList.remove('hidden');
        }
      });
    }
  }

  private transformHtml(pos: { x: number; y: number }): string {
    return `
      <div class="coord-grid" style="grid-template-columns:1fr 1fr;">
        <label class="coord-cell"><span>X (px)</span><input id="ei-x" class="dbg-input" type="number" step="1" value="${Math.round(pos.x * 100) / 100}" /></label>
        <label class="coord-cell"><span>Y (px, feet)</span><input id="ei-y" class="dbg-input" type="number" step="1" value="${Math.round(pos.y * 100) / 100}" /></label>
      </div>
      <div class="row-between">
        <span class="muted">Tile <span id="ei-tile" class="mono">${(pos.x / ENTITY_TILE).toFixed(2)}, ${(pos.y / ENTITY_TILE).toFixed(2)}</span></span>
        <span class="btn-row">
          <button id="ei-snap" class="dbg-btn mini" title="Snap to the 8px collision grid">Snap 8px</button>
          <button id="ei-focus" class="dbg-btn mini" title="Center the camera on it">Focus</button>
        </span>
      </div>`;
  }

  private lightHtml(l: EntityLight, li: number): string {
    const slider = (key: string, label: string, min: number, max: number, step: number, value: number, digits: number) => `
      <div class="slider-row">
        <span class="s-lbl">${label}</span>
        <input type="range" data-li="${li}" data-lk="${key}" min="${min}" max="${max}" step="${step}" value="${value}" />
        <span id="ei-lv-${li}-${key}" class="mono" style="min-width:38px;text-align:right;">${value.toFixed(digits)}</span>
      </div>`;
    return `
      <div class="ei-light">
        <div class="row-between">
          <span class="mono">Light ${li + 1}</span>
          <span class="btn-row">
            <input type="color" data-li="${li}" data-lk="color" value="${rgbToHex(l.color)}" title="Light color" />
            <button class="dbg-btn mini" data-light-del="${li}" title="Remove this light">&times;</button>
          </span>
        </div>
        <div class="coord-grid" style="grid-template-columns:1fr 1fr;">
          <label class="coord-cell"><span>X (px in sprite)</span><input class="dbg-input" type="number" step="1" data-li="${li}" data-lk="x" value="${Math.round(l.x)}" /></label>
          <label class="coord-cell"><span>Y (px in sprite)</span><input class="dbg-input" type="number" step="1" data-li="${li}" data-lk="y" value="${Math.round(l.y)}" /></label>
        </div>
        ${slider('intensity', 'Intensity', 0, 3, 0.05, l.intensity, 2)}
        ${slider('radius', 'Radius', 8, 240, 1, l.radius, 0)}
        ${slider('height', 'Height', 0, 96, 1, l.height, 0)}
        ${slider('flicker', 'Flicker', 0, 1, 0.05, l.flicker, 2)}
        <div class="btn-row" style="gap:10px;">
          <label class="chk-row"><input type="checkbox" data-li="${li}" data-lk="glow" ${l.glow ? 'checked' : ''} /><span>Glow orb</span></label>
          <label class="chk-row"><input type="checkbox" data-li="${li}" data-lk="castShadow" ${l.castShadow ? 'checked' : ''} /><span>Cast shadows</span></label>
        </div>
      </div>`;
  }

  private wireTransform(): void {
    const q = <T extends HTMLElement>(id: string) => this.elDetail.querySelector<T>(`#${id}`)!;
    const setPos = (x: number, y: number) => {
      const sel = this.selection;
      if (!sel) return;
      if (sel.kind === 'prop') {
        sel.prop.x = x;
        sel.prop.y = y;
        if (sel.prop.roam) {
          sel.prop.roam.homeX = x;
          sel.prop.roam.homeY = y;
        }
        this.level.rebuildCollisionGrid();
      } else {
        this.level.spawn.x = x;
        this.level.spawn.y = y;
        if (this.hooks.isEditing()) this.level.resetPlayer();
      }
      this.hooks.onEdited();
      this.refreshTransform();
    };
    const elX = q<HTMLInputElement>('ei-x');
    const elY = q<HTMLInputElement>('ei-y');
    const onInput = () => {
      const x = Number(elX.value);
      const y = Number(elY.value);
      if (Number.isFinite(x) && Number.isFinite(y)) setPos(x, y);
    };
    elX.addEventListener('change', onInput);
    elY.addEventListener('change', onInput);
    q('ei-snap').addEventListener('click', () => {
      const pos = this.selectionPos();
      if (pos) setPos(Math.round(pos.x / 8) * 8, Math.round(pos.y / 8) * 8);
    });
    q('ei-focus').addEventListener('click', () => this.focusSelection());
  }

  private wirePropDetail(p: PlacedProp): void {
    const q = <T extends HTMLElement>(id: string) => this.elDetail.querySelector<T>(`#${id}`)!;

    /** Applies an edit to this instance's own copy of the entity (created on the first edit). */
    const edit = (fn: (d: EntityDef) => void, opts: { rerender?: boolean } = {}) => {
      const wasLocal = p.local;
      this.level.makeInstanceLocal(p);
      fn(p.stamp);
      this.level.rebuildCollisionGrid();
      this.hooks.onEdited();
      if (opts.rerender) {
        this.render();
      } else if (!wasLocal) {
        q('ei-badge').textContent = 'Own copy';
        q('ei-local-note').classList.remove('hidden');
        if (this.level.getEntityDef(p.baseId)) q('ei-revert').classList.remove('hidden');
        this.changed();
      }
    };

    q('ei-dup').addEventListener('click', () => {
      const copy = this.level.addEntityInstance(p.baseId, p.x + 16, p.y, p.local ? p.stamp : undefined);
      if (!copy) return;
      this.hooks.onEdited();
      this.select({ kind: 'prop', prop: copy });
    });
    q('ei-del').addEventListener('click', () => this.deleteSelected());
    q('ei-revert').addEventListener('click', () => {
      if (!this.level.revertInstanceToBase(p)) return;
      this.hooks.onEdited();
      this.render();
    });

    q<HTMLInputElement>('ei-name').addEventListener('input', (e) => {
      edit((d) => { d.name = (e.target as HTMLInputElement).value; });
      this.changed();
    });
    q<HTMLSelectElement>('ei-cat').addEventListener('change', (e) => {
      edit((d) => { d.category = (e.target as HTMLSelectElement).value as EntityCategory; });
    });
    q<HTMLInputElement>('ei-throwable').addEventListener('change', (e) => {
      edit((d) => {
        if ((e.target as HTMLInputElement).checked) d.throwable = true;
        else delete d.throwable;
      });
    });
    q<HTMLInputElement>('ei-unlit').addEventListener('change', (e) => {
      edit((d) => {
        if ((e.target as HTMLInputElement).checked) d.unlit = true;
        else delete d.unlit;
      });
    });
    q<HTMLInputElement>('ei-albedo').addEventListener('change', (e) => {
      edit((d) => { d.albedoUrl = (e.target as HTMLInputElement).value.trim(); });
      void this.level.ensureEntityTexture(p.stamp);
    });
    q<HTMLInputElement>('ei-normal').addEventListener('change', (e) => {
      edit((d) => { d.normalUrl = (e.target as HTMLInputElement).value.trim(); });
      void this.level.ensureEntityTexture(p.stamp);
    });

    const wireInt = (id: string, fn: (d: EntityDef, n: number) => void, rerender = false) => {
      q<HTMLInputElement>(id).addEventListener('change', (e) => {
        const n = Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0));
        edit((d) => fn(d, n), { rerender });
      });
    };
    wireInt('ei-col', (d, n) => { d.col = n; });
    wireInt('ei-row', (d, n) => { d.row = n; });
    wireInt('ei-w', (d, n) => {
      const w = Math.max(1, Math.min(12, n));
      d.shadowCells = resizeMask(d.shadowCells, d.w, d.h, w, d.h);
      d.collisionCells = resizeMask(d.collisionCells, d.w, d.h, w, d.h);
      delete d.shadowByDir;
      d.w = w;
    }, true);
    wireInt('ei-h', (d, n) => {
      const h = Math.max(1, Math.min(12, n));
      d.shadowCells = resizeMask(d.shadowCells, d.w, d.h, d.w, h);
      d.collisionCells = resizeMask(d.collisionCells, d.w, d.h, d.w, h);
      delete d.shadowByDir;
      d.h = h;
    }, true);

    q<HTMLInputElement>('ei-cast').addEventListener('change', (e) => {
      edit((d) => { d.castShadow = (e.target as HTMLInputElement).checked; });
    });
    q<HTMLInputElement>('ei-sao').addEventListener('change', (e) => {
      edit((d) => { d.receiveSpriteAo = (e.target as HTMLInputElement).checked; });
    });
    q<HTMLSelectElement>('ei-shape').addEventListener('change', (e) => {
      edit((d) => { d.shadowShape = (e.target as HTMLSelectElement).value as VolumeShape; });
    });
    const elDepth = q<HTMLInputElement>('ei-depth');
    elDepth.addEventListener('input', () => {
      edit((d) => { d.shadowDepth = Number(elDepth.value); });
      q('ei-depth-val').textContent = Number(elDepth.value).toFixed(2);
    });
    q('ei-col-clear').addEventListener('click', () => edit((d) => { d.collisionCells.fill(0); }, { rerender: true }));

    // Lights
    q('ei-light-add').addEventListener('click', () => {
      edit((d) => {
        d.lights ??= [];
        d.lights.push(makeDefaultLight(d.w * ENTITY_TILE * 0.5, d.h * ENTITY_TILE * 0.5));
      }, { rerender: true });
    });
    for (const btn of this.elDetail.querySelectorAll<HTMLButtonElement>('[data-light-del]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightDel);
        edit((d) => {
          d.lights?.splice(li, 1);
          if (d.lights && d.lights.length === 0) delete d.lights;
        }, { rerender: true });
      });
    }
    for (const el of this.elDetail.querySelectorAll<HTMLInputElement>('input[data-lk]')) {
      const li = Number(el.dataset.li);
      const key = el.dataset.lk as keyof EntityLight;
      const evt = el.type === 'checkbox' || el.type === 'number' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        edit((d) => {
          const l = d.lights?.[li];
          if (!l) return;
          if (key === 'color') l.color = hexToRgb(el.value);
          else if (key === 'glow' || key === 'castShadow') l[key] = el.checked;
          else if (key === 'x' || key === 'y' || key === 'intensity' || key === 'radius' || key === 'height' || key === 'flicker') {
            l[key] = Number(el.value);
          }
        });
        const val = this.elDetail.querySelector<HTMLElement>(`#ei-lv-${li}-${String(key)}`);
        if (val) {
          const n = Number(el.value);
          val.textContent = key === 'radius' || key === 'height' ? n.toFixed(0) : n.toFixed(2);
        }
      });
    }

    // Behaviours
    const sec = this.elDetail.querySelector<HTMLElement>('#ei-behaviours');
    if (sec) {
      wireBehaviours(sec, (type, key, value) => {
        edit((d) => {
          const b = d.behaviours?.find((x) => x.type === type);
          if (b) b.params[key] = value;
        });
      });
    }
  }
}
