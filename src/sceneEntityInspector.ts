// __DEBUG__-only Scene → Inspector → Entities tab: edits the selected entity instance (the player is one too) and
// owns the editor selection (the Outliner and the viewport select through it). Shows the instance's Transform and its
// Behaviours (src/behaviours.ts), like Unity's Inspector. Edits apply to that instance only: on its first edit the
// instance gets its own copy of the base entity definition (saved inline in the scene file); "Revert to base" drops
// the copy and "Overwrite base" writes it into entities.json for every instance of the base. Behaviour edits apply
// live, even while playing (Stop reverts them unless the base was overwritten). Sprite, shadow, collision and lights
// are authored on the base entity in the Entity Editor.

import { Wander } from './actor';
import { behavioursHtml, wireBehaviours } from './behaviourInspector';
import { addBehaviour, removeBehaviour } from './behaviours';
import type { Camera2D } from './camera';
import { ENTITY_TILE } from './entities';
import type { PlacedProp, VillageLevel } from './level';
import type { SpriteBatcher } from './spriteBatcher';

export type SceneSelection = { kind: 'prop'; prop: PlacedProp } | null;

const OUTLINE_TINT: [number, number, number, number] = [1.0, 0.82, 0.25, 0.95];

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
    if (this.selection && !this.level.getProps().includes(this.selection.prop)) {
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
    const r = propSpriteRect(sel.prop);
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
    rect(sel.prop.x - 1.5, sel.prop.y - 1.5, 3, 3);
  }

  /** Deletes the selected instance (Delete key in the viewport). */
  deleteSelected(): void {
    if (!this.selection) return;
    this.level.removeEntityInstance(this.selection.prop);
    this.selection = null;
    this.hooks.onEdited();
    this.render();
  }

  selectionPos(): { x: number; y: number } | null {
    return this.selection?.prop ?? null;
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

    const p = sel.prop;
    const d = p.stamp;
    const hasBase = !!this.level.getEntityDef(p.baseId);
    const nBehaviours = d.behaviours?.length ?? 0;
    const entityOptions = this.level.getEntityDefs().map((e) => ({ id: e.id, name: e.name }));
    this.elDetail.innerHTML = `
      <div class="dbg-sec">
        <div class="sec-title">
          <span>${esc(d.name)} <span class="mono muted">#${p.id}</span></span>
          <span id="ei-badge" class="tag">${p.local ? 'Own copy' : 'Uses base'}</span>
        </div>
        <div class="row-between">
          <span class="muted">Base <code class="mono">${esc(p.baseId)}</code></span>
          ${hasBase ? `<a class="dbg-link" href="/entities.html?entity=${encodeURIComponent(p.baseId)}" title="Open the base entity in the Entity Editor (sprite, shadow, collision, lights)">Edit base &rarr;</a>` : '<span class="muted">(base missing)</span>'}
        </div>
        <div id="ei-local-note" class="muted${p.local ? '' : ' hidden'}" style="font-size:10.5px;">
          This instance has its own copy of the entity: edits to the base don't reach it.
        </div>
        <div class="btn-row">
          <button id="ei-dup" class="dbg-btn mini">Duplicate</button>
          <button id="ei-del" class="dbg-btn mini">Delete</button>
          <button id="ei-revert" class="dbg-btn mini${p.local && hasBase ? '' : ' hidden'}" title="Drop this instance's copy and use the base entity again">Revert to base</button>
          <button id="ei-overwrite" class="dbg-btn mini${p.local && hasBase ? '' : ' hidden'}" title="Save this instance's copy as the base entity (entities.json): every instance of it changes">Overwrite base</button>
        </div>
        <div id="ei-status" class="muted" style="font-size:10.5px;"></div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Transform</span></div>
        ${this.transformHtml(p)}
      </div>

      <div class="dbg-sec" id="ei-behaviours">
        <div class="sec-title"><span>Behaviours</span><span class="mono">${nBehaviours}</span></div>
        ${behavioursHtml(d, entityOptions)}
      </div>
    `;
    this.wireTransform();
    this.wireDetail(p);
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

  private wireTransform(): void {
    const q = <T extends HTMLElement>(id: string) => this.elDetail.querySelector<T>(`#${id}`)!;
    const setPos = (x: number, y: number) => {
      const sel = this.selection;
      if (!sel) return;
      sel.prop.x = x;
      sel.prop.y = y;
      sel.prop.actor?.get(Wander)?.setHome(x, y);
      this.level.rebuildCollisionGrid();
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

  private wireDetail(p: PlacedProp): void {
    const q = <T extends HTMLElement>(id: string) => this.elDetail.querySelector<T>(`#${id}`)!;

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

    q('ei-overwrite').addEventListener('click', () => {
      if (!window.confirm(`Overwrite the base entity '${p.baseId}' in entities.json with this instance's copy?\n\nEvery instance using the base changes too. Unsaved edits to it in an open Entity Editor tab would overwrite this when saved.`)) return;
      const status = q('ei-status');
      status.textContent = 'Saving entities.json...';
      void this.level.overwriteBaseWith(p).then((res) => {
        if (!res.ok) {
          status.textContent = `Overwrite failed: ${res.error ?? 'unknown'}`;
          return;
        }
        this.hooks.onEdited();
        this.render();
        const st = this.elDetail.querySelector<HTMLElement>('#ei-status');
        if (st) {
          st.textContent = this.hooks.isEditing()
            ? `Base '${p.baseId}' saved to entities.json. This instance now uses it: save the scene to keep that.`
            : `Base '${p.baseId}' saved to entities.json.`;
        }
      });
    });

    /** The first edit gives the instance its own copy of the entity. */
    const editOwnCopy = (fn: () => void, rerender: boolean) => {
      const wasLocal = p.local;
      this.level.makeInstanceLocal(p);
      fn();
      this.hooks.onEdited();
      if (rerender) {
        this.render();
      } else if (!wasLocal) {
        q('ei-badge').textContent = 'Own copy';
        q('ei-local-note').classList.remove('hidden');
        if (this.level.getEntityDef(p.baseId)) {
          q('ei-revert').classList.remove('hidden');
          q('ei-overwrite').classList.remove('hidden');
        }
        this.changed();
      }
    };
    wireBehaviours(q('ei-behaviours'), {
      onChange: (type, key, value) => editOwnCopy(() => {
        const b = p.stamp.behaviours?.find((x) => x.type === type);
        if (b) b.params[key] = value;
      }, false),
      onAdd: (type) => editOwnCopy(() => {
        addBehaviour(p.stamp, type);
        this.level.syncActor(p);
      }, true),
      onRemove: (type) => editOwnCopy(() => {
        removeBehaviour(p.stamp, type);
        this.level.syncActor(p);
      }, true),
    });
  }
}
