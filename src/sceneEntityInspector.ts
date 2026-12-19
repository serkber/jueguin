// __DEBUG__-only Scene → Inspector → Entities tab: owns the editor selection (the Outliner, the viewport and the
// Entity browser select through it) and shows what is selected, like Unity's Inspector:
//   - an entity INSTANCE (the player is one too): its Transform and Behaviours (src/behaviours.ts). Edits apply to
//     that instance only: on its first edit it gets its own copy of the base definition (saved inline in the scene
//     file); "Revert to base" drops the copy and "Overwrite base" copies it into the base entity. Behaviour edits
//     apply live, even while playing (Stop reverts them).
//   - a BASE entity (clicked in the Entity browser, or "Edit base" on an instance): sprite, rendering, collision,
//     lights and behaviours of the shared definition (src/baseEntityInspector.ts), saved to entities.json.

import { Wander } from './actor';
import { BaseEntityInspector } from './baseEntityInspector';
import { behavioursHtml, variableOptions, wireBehaviours, type EntityOption } from './behaviourInspector';
import { addBehaviour, removeBehaviour } from './behaviours';
import type { Camera2D } from './camera';
import { loadSequencesFile } from './sequences';
import { PLAYER_ENTITY_ID, cloneEntity, ENTITY_TILE, makeBlankEntity, uniqueEntityId, type EntityDef } from './entities';
import type { PlacedProp, VillageLevel } from './level';
import type { SpriteBatcher } from './spriteBatcher';

export type SceneSelection = { kind: 'prop'; prop: PlacedProp } | { kind: 'base'; def: EntityDef } | null;

const OUTLINE_TINT: [number, number, number, number] = [1.0, 0.82, 0.25, 0.95];
/** Instances of the selected base entity. */
const BASE_OUTLINE_TINT: [number, number, number, number] = [0.55, 0.75, 1.0, 0.75];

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
  private readonly base: BaseEntityInspector;
  private sequenceOptions: EntityOption[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly level: VillageLevel,
    private readonly camera: Camera2D,
    private readonly hooks: { onEdited: () => void; isEditing: () => boolean },
    sceneBatcher: SpriteBatcher,
    signal?: AbortSignal,
  ) {
    this.root.innerHTML = '<div id="ei-detail"></div>';
    this.elDetail = this.root.querySelector('#ei-detail')!;
    this.base = new BaseEntityInspector(level, sceneBatcher, {
      onEdited: () => this.hooks.onEdited(),
      changed: () => this.changed(),
      deleteBase: (def) => this.deleteBase(def),
    }, signal, () => this.sequenceOptions);
    this.render();
    void this.refreshSequenceOptions();
    window.addEventListener('focus', () => void this.refreshSequenceOptions(), { signal });
  }

  private async refreshSequenceOptions(): Promise<void> {
    try {
      const file = await loadSequencesFile('/__api/sequences').catch(() => loadSequencesFile());
      const next = file.sequences.map((d) => ({ id: d.id, name: d.name }));
      if (JSON.stringify(next) !== JSON.stringify(this.sequenceOptions)) {
        this.sequenceOptions = next;
        this.renderDetail();
      }
    } catch {
      // Keep previous options
    }
  }

  select(sel: SceneSelection): void {
    this.selection = sel;
    this.render();
  }

  /** Selected instance, if the selection is one. */
  get selectedProp(): PlacedProp | null {
    return this.selection?.kind === 'prop' ? this.selection.prop : null;
  }

  /** Selected base entity, if the selection is one. */
  get selectedBase(): EntityDef | null {
    return this.selection?.kind === 'base' ? this.selection.def : null;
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

  /** The base entity "Duplicate" copies: the selected base, or the base of the selected instance. */
  get duplicableBase(): EntityDef | null {
    const sel = this.selection;
    if (sel?.kind === 'base') return sel.def;
    if (sel?.kind === 'prop') return this.level.getEntityDef(sel.prop.baseId) ?? null;
    return null;
  }

  /** Entity browser "Create Entity": a blank base entity, selected, with the texture picker opened on it. */
  createBase(): void {
    const id = uniqueEntityId('new_entity', (x) => !!this.level.getEntityDef(x));
    const def = makeBlankEntity(id, 'New entity');
    this.level.addEntityDef(def);
    this.hooks.onEdited();
    this.select({ kind: 'base', def });
    void this.base.selectTexture(def);
  }

  /**
   * Base entity Inspector "Delete": removes the base entity and every instance of it in the open scene (one undo
   * step; Save entities writes entities.json). Other scenes skip their instances of it when they load.
   */
  deleteBase(def: EntityDef): void {
    if (def.id === PLAYER_ENTITY_ID || !this.level.getEntityDef(def.id)) return;
    const instances = this.level.getProps().filter((p) => p.baseId === def.id);
    const msg = `Delete the base entity "${def.name || def.id}" (${def.id})?` +
      (instances.length ? `\n\nIts ${instances.length} instance${instances.length === 1 ? '' : 's'} in this scene will be removed too.` : '') +
      '\nOther scenes that use it will skip it when they load.\n\nUndo with Ctrl+Z. "Save entities" writes the change to entities.json.';
    if (!window.confirm(msg)) return;
    for (const p of instances) this.level.removeEntityInstance(p);
    this.level.removeEntityDef(def.id);
    this.select(null);
    this.hooks.onEdited();
    this.changed();
  }

  /** Entity browser "Duplicate": a copy of `src` under a new id, selected. */
  duplicateBase(src: EntityDef): void {
    const def = cloneEntity(src);
    def.id = uniqueEntityId(`${src.id}_copy`, (x) => !!this.level.getEntityDef(x));
    def.name = `${src.name} copy`;
    this.level.addEntityDef(def);
    this.hooks.onEdited();
    this.select({ kind: 'base', def });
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
    const sel = this.selection;
    if (sel?.kind === 'prop' && !this.level.getProps().includes(sel.prop)) this.selection = null;
    if (sel?.kind === 'base' && !this.level.getEntityDefs().includes(sel.def)) this.selection = null;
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
    const t = Math.max(0.5, 1.5 / this.camera.zoom);
    const outline = (p: PlacedProp, tint: [number, number, number, number]) => {
      const r = propSpriteRect(p);
      const rect = (x: number, y: number, w: number, h: number) => batcher.submit({
        texture: this.level.texShadow,
        pipelineId: 'debug-rect',
        layer: 5,
        layerName: '5 · Selection',
        x, y, width: w, height: h,
        pivotX: 0,
        pivotY: 0,
        tint,
        uv: [0, 0, 1, 1],
      });
      rect(r.x - t, r.y - t, r.w + 2 * t, t);
      rect(r.x - t, r.y + r.h, r.w + 2 * t, t);
      rect(r.x - t, r.y, t, r.h);
      rect(r.x + r.w, r.y, t, r.h);
      // Anchor (bottom-center / feet) marker
      rect(p.x - 1.5, p.y - 1.5, 3, 3);
    };
    if (sel.kind === 'prop') {
      outline(sel.prop, OUTLINE_TINT);
    } else {
      // Every instance that follows the selected base
      for (const p of this.level.getProps()) if (p.stamp === sel.def) outline(p, BASE_OUTLINE_TINT);
    }
  }

  /** Deletes the selected instance (Delete key in the viewport). */
  deleteSelected(): void {
    const prop = this.selectedProp;
    if (!prop) return;
    this.level.removeEntityInstance(prop);
    this.selection = null;
    this.hooks.onEdited();
    this.render();
  }

  selectionPos(): { x: number; y: number } | null {
    return this.selectedProp;
  }

  render(): void {
    this.renderDetail();
    this.changed();
  }

  private renderDetail(): void {
    const sel = this.selection;
    if (sel?.kind === 'base') {
      this.base.show(this.elDetail, sel.def);
      return;
    }
    this.base.hide();
    if (!sel) {
      this.elDetail.innerHTML = `<div class="dbg-sec"><span class="muted">Nothing selected. Pick an instance in the Outliner or click a sprite in the scene; click an entity in the Entities browser below to edit its base, or drag it into the scene to add one.</span></div>`;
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
          ${hasBase ? `<button id="ei-edit-base" class="dbg-btn mini" title="Show the base entity in the Inspector (sprite, rendering, collision, lights, behaviours)">Edit base &rarr;</button>` : '<span class="muted">(base missing)</span>'}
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
        ${behavioursHtml(d, entityOptions, this.sequenceOptions, variableOptions(this.level))}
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
      const prop = this.selectedProp;
      if (!prop) return;
      prop.x = x;
      prop.y = y;
      prop.actor?.get(Wander)?.setHome(x, y);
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
    this.elDetail.querySelector('#ei-edit-base')?.addEventListener('click', () => {
      const def = this.level.getEntityDef(p.baseId);
      if (def) this.select({ kind: 'base', def });
    });
    q('ei-revert').addEventListener('click', () => {
      if (!this.level.revertInstanceToBase(p)) return;
      this.hooks.onEdited();
      this.render();
    });

    q('ei-overwrite').addEventListener('click', () => {
      if (!window.confirm(`Overwrite the base entity '${p.baseId}' with this instance's copy?\n\nEvery instance using the base changes too. Save writes it to entities.json.`)) return;
      if (!this.level.overwriteBaseWith(p)) return;
      this.hooks.onEdited();
      this.render();
      const st = this.elDetail.querySelector<HTMLElement>('#ei-status');
      if (st) st.textContent = `Base '${p.baseId}' updated: this instance uses it again.`;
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
