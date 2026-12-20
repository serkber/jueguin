// __DEBUG__-only Scene Inspector view of a BASE entity (picked by clicking it in the Entity browser, or with
// "Edit base" on an instance). Sections:
//   Entity     name, category, how many instances use it
//   Dialogue   name + portrait shown when it speaks in a sequence (EntityDef.dialogue); either one makes the entity a
//              participant (listed in the Sequence editor's Participants bar). Portrait library picker: portraitPicker.ts
//   Sprite     live preview (src/entityPreviewViewport.ts: WebGPU, scene lighting, flat grey ground, mouse pan /
//              zoom, resizable, sticks to the top while scrolling): pick an animation and a facing direction, step
//              frame by frame or play it. Below it the textures (albedo / normal map paths) and "Select texture...",
//              which opens the catalog picker popup (src/assetPicker.ts); for tilesets the user then drags the
//              entity's area (its col / row / w / h tile rect)
//   Rendering  unlit, cast shadow, sprite AO, shadow shape / depth and the shadow footprint
//   Collision  the 8x8px collision footprint
//   Lights     point lights attached to the entity
//   Behaviours Unity-style components (src/behaviours.ts)
// Footprints and light positions are edited directly in the preview ("Edit grid" / "Place"). Edits change the shared definition in place, so every instance without its own copy
// follows them live; the Scene editor's Save writes entities.json. Edits made while playing are kept on Stop.

import { isTilesetUrl, loadAssetCatalog } from './assetCatalog';
import { pickEntityTexture } from './assetPicker';
import { behavioursHtml, variableOptions, wireBehaviours, type EntityOption } from './behaviourInspector';
import { addBehaviour, removeBehaviour } from './behaviours';
import {
  PLAYER_ENTITY_ID,
  autoGenerateMaskFromImage,
  cloneLight,
  ENTITY_SUBDIV,
  ENTITY_TILE,
  entityAnimClips,
  FACING_DIRS,
  getDirShadow,
  hasOwnDirShadow,
  isDialogueParticipant,
  isSpriteFlipped,
  makeDefaultLight,
  ownDirShadowCells,
  resetDirShadowToDown,
  makeBottomRectMask,
  resizeMask,
  sheetAnimLayout,
  loadEntitySheet,
  sheetSpriteLayout,
  clipFrameAt,
  clipFrameStart,
  setDirShadow,
  setDirShadowDepth,
  setSpriteFlipped,
  shadowEditDir,
  staticFrameRect,
  type EntityAnimId,
  type EntityCategory,
  type EntityDef,
  type EntityLight,
  type SheetAnimLayout,
  type FacingDir,
} from './entities';
import { EntityPreviewViewport, type PreviewEditMode } from './entityPreviewViewport';
import { fogShadowHtml, wireFogShadow } from './fog';
import { createPortraitPicker, ensurePortraitStyles, fillPortraitBox } from './portraitPicker';
import { sheetImage } from './entityThumbs';
import type { VillageLevel } from './level';
import type { SpriteBatcher, VolumeShape } from './spriteBatcher';

const STYLE_ID = 'base-entity-inspector-style';
const CSS = `
.be-preview {
  position: sticky; top: 0; z-index: 2; background: #161618;
  padding: 8px 12px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px;
}
.be-anim { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.be-anim select { flex: 1; min-width: 90px; }
.be-frame { min-width: 44px; text-align: center; color: var(--muted); }
.be-sub { font-size: 10.5px; color: var(--muted); }
.be-light { display: flex; flex-direction: column; gap: 5px; border-top: 1px solid var(--line); padding-top: 6px; }
.be-light.on { border-left: 2px solid #ffb347; padding-left: 6px; }
.dbg-btn.editing { background: #3a3220; border-color: rgba(255, 190, 90, 0.6); color: #ffe2b0; }
.be-tex { padding-top: 8px; }
.be-tex-btns { flex-wrap: nowrap; }
.be-tex .be-select { flex: 1; padding: 4px 7px; }
/* Pages other than the Scene editor (Sequence editor) don't style these: same look as its Inspector, scoped here */
.be-root { display: flex; flex-direction: column; }
.be-root .dbg-sec { padding: 10px 12px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
.be-root .sec-title {
  font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted);
  display: flex; justify-content: space-between; align-items: center; margin-bottom: 1px;
}
.be-root .field-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; }
.be-root .field-row .field-lbl { color: var(--muted); min-width: 78px; }
.be-root .field-row .dbg-input { flex: 1; }
.be-root .coord-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.be-root .coord-cell { display: flex; flex-direction: column; gap: 2px; }
.be-root .coord-cell span { font-size: 10px; color: var(--muted); }
.be-root .coord-cell .dbg-input { width: 100%; text-align: center; font-family: ui-monospace, Consolas, monospace; }
.be-root .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.be-root .btn-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.be-root .slider-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; }
.be-root .slider-row .s-lbl { color: var(--muted); min-width: 78px; }
.be-root .slider-row input[type="range"] { flex: 1; }
.be-root .chk-row { display: flex; align-items: center; gap: 7px; cursor: pointer; font-size: 11.5px; color: #d4d4d8; }
.be-root .chk-row input[type="checkbox"] { accent-color: #a1a1aa; margin: 0; }
.be-root .mono { font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
.be-root .muted { color: var(--muted); }
.be-root .tag {
  font-size: 10px; padding: 1px 5px; border-radius: 2px; background: rgba(255, 255, 255, 0.07); color: #d4d4d8;
  font-family: ui-monospace, Consolas, monospace;
}
.be-root .hidden { display: none !important; }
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

function rgbToHex(c: [number, number, number]): string {
  return '#' + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function countMask(mask: number[]): number {
  let n = 0;
  for (const v of mask) if (v) n++;
  return n;
}

const CATEGORIES: { id: EntityCategory; label: string }[] = [
  { id: 'building', label: 'Building' },
  { id: 'prop', label: 'Prop / Statue' },
  { id: 'nature', label: 'Nature' },
  { id: 'animal', label: 'Animal' },
  { id: 'character', label: 'Character' },
  { id: 'decal', label: 'Ground decal' },
  { id: 'trigger', label: 'Trigger (editor only)' },
];

const DIR_LABEL: Record<FacingDir, string> = { down: 'Down', left: 'Left', right: 'Right', up: 'Up' };

export interface BaseInspectorHooks {
  /** Something saved in entities.json changed (dirty + undo step). */
  onEdited: () => void;
  /** Names / categories / the instance list may have changed (Outliner, Entity browser). */
  changed: () => void;
  /** Deletes the base entity (asks first); without it the Inspector shows no Delete button. */
  deleteBase?: (def: EntityDef) => void;
}

export class BaseEntityInspector {
  private def: EntityDef | null = null;
  private el: HTMLElement | null = null;
  private dir: FacingDir = 'down';
  private anim: EntityAnimId = 'static';
  private frame = 0;
  private playing = false;
  private playStart = 0;
  private rafId = 0;
  private selectedLight = -1;
  /** What "Edit grid" / "Place" is editing in the preview. */
  private editMode: PreviewEditMode | null = null;
  private readonly view: EntityPreviewViewport;
  /** Dialogue section: the portrait library picker is open. */
  private portraitPickerOpen = false;

  constructor(
    private readonly level: VillageLevel,
    sceneBatcher: SpriteBatcher,
    private readonly hooks: BaseInspectorHooks,
    signal?: AbortSignal,
    private readonly getSequenceOptions: () => readonly EntityOption[] = () => [],
  ) {
    ensureStyles();
    ensurePortraitStyles();
    this.view = new EntityPreviewViewport(sceneBatcher, level, () => this.previewState(), {
      onEdit: (mode, structural) => this.onPreviewEdit(mode, structural),
      onDone: () => this.setEditMode(null),
    }, signal);
    signal?.addEventListener('abort', () => cancelAnimationFrame(this.rafId));
  }

  get shown(): EntityDef | null {
    return this.def;
  }

  /** Renders `def` into `el` (keeps the view state when it is the same entity). */
  show(el: HTMLElement, def: EntityDef): void {
    if (def !== this.def) {
      this.def = def;
      this.dir = 'down';
      this.anim = entityAnimClips(def)[0].id;
      this.frame = 0;
      this.playing = entityAnimClips(def)[0].frames > 1;
      this.playStart = performance.now();
      this.selectedLight = -1;
      this.editMode = null;
    }
    this.el = el;
    el.classList.add('be-root');
    this.render();
    if (isTilesetUrl(def.albedoUrl) === null) {
      void loadAssetCatalog().then(() => { if (this.def === def && this.el) this.render(); }).catch(() => {});
    }
  }

  /** The Inspector shows something else now. */
  hide(): void {
    this.def = null;
    this.el = null;
    this.playing = false;
    this.editMode = null;
    cancelAnimationFrame(this.rafId);
    this.view.stop();
  }

  private previewState() {
    const def = this.def;
    if (!def) return null;
    return { def, anim: this.anim, dir: this.dir, frame: this.frame, mode: this.editMode, lightIndex: this.selectedLight };
  }

  render(): void {
    const def = this.def;
    const el = this.el;
    if (!def || !el) return;
    const clips = entityAnimClips(def);
    if (!clips.some((c) => c.id === this.anim)) this.anim = clips[0].id;
    const clip = clips.find((c) => c.id === this.anim)!;
    const lights = def.lights ?? [];
    const props = this.level.getProps().filter((p) => p.baseId === def.id);
    const own = props.filter((p) => p.local).length;
    const totalCells = def.w * ENTITY_SUBDIV * def.h * ENTITY_SUBDIV;
    const shDir = shadowEditDir(def, this.dir);
    const shadow = getDirShadow(def, shDir);
    const mode = this.editMode;
    const editBtn = (m: PreviewEditMode, id: string) =>
      `<button id="${id}" class="dbg-btn mini${mode === m ? ' editing' : ''}" title="Paint it in the preview">${mode === m ? 'Done' : 'Edit grid'}</button>`;
    const flipped = isSpriteFlipped(def, this.dir);
    const flipTitle = def.sprite ? `Mirror the ${DIR_LABEL[this.dir]} view horizontally (each direction on its own)` : 'Mirror the sprite horizontally';
    const flipBtn = `<button id="be-flip" class="dbg-btn mini${flipped ? ' active' : ''}" style="margin-left:auto" title="${flipTitle}">Flip H</button>`;
    const dirButtons = def.sprite
      ? `<div class="btn-row">${FACING_DIRS.map((d) => `<button class="dbg-btn mini${d === this.dir ? ' active' : ''}" data-be-dir="${d}"
          title="Facing ${d}${isSpriteFlipped(def, d) ? ' (flipped)' : ''}">${DIR_LABEL[d]}${d !== 'down' && def.shadowByDir?.[d] ? '*' : ''}</button>`).join('')}${flipBtn}</div>`
      : `<div class="btn-row">${flipBtn}</div>`;

    el.innerHTML = `
      <div class="dbg-sec">
        <div class="sec-title"><span>Base entity</span><span class="tag">${esc(def.id)}</span><button class="dbg-btn mini" style="margin-left:auto;text-transform:none;letter-spacing:normal;font-weight:normal" data-save-entities title="Save the base entities (public/data/entities.json). Green while they have unsaved edits; the scene's Save doesn't write them">Save entities</button>${this.hooks.deleteBase && def.id !== PLAYER_ENTITY_ID ? `<button id="be-delete" class="dbg-btn mini be-delete" style="margin-left:4px;color:#e57373;text-transform:none;letter-spacing:normal;font-weight:normal" title="Delete this base entity (and its instances in this scene). Undo with Ctrl+Z; Save entities writes it">Delete</button>` : ''}</div>
        <div class="field-row"><span class="field-lbl">Name</span><input id="be-name" class="dbg-input" type="text" value="${esc(def.name)}" /></div>
        <div class="field-row"><span class="field-lbl">Category</span>
          <select id="be-cat">${CATEGORIES.map((c) => `<option value="${c.id}"${c.id === def.category ? ' selected' : ''}>${c.label}</option>`).join('')}</select>
        </div>
        <span class="be-sub">${props.length === 0 ? 'No instances in this scene.' : `${props.length} instance${props.length === 1 ? '' : 's'} in this scene${own ? ` (${own} with their own copy, not affected)` : ''}.`}</span>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Dialogue</span><span id="be-dlg-state" class="mono"></span></div>
        <div class="portrait-hero">
          <div id="be-dlg-box" class="portrait-box"></div>
          <div style="flex:1;display:flex;flex-direction:column;gap:6px;min-width:0;">
            <input id="be-dlg-name" class="dbg-input" type="text" placeholder="Name in the dialogue box" value="${esc(def.dialogue?.name ?? '')}" />
            <input id="be-dlg-portrait" class="dbg-input mono" type="text" placeholder="/library/.../Faceset.png" value="${esc(def.dialogue?.portrait ?? '')}" />
            <div class="btn-row">
              <button id="be-dlg-browse" class="dbg-btn mini${this.portraitPickerOpen ? ' active' : ''}">${this.portraitPickerOpen ? 'Hide library' : 'Browse facesets&hellip;'}</button>
              <button id="be-dlg-clear" class="dbg-btn mini" title="Clear the name and the portrait (no longer a participant)">Clear</button>
            </div>
          </div>
        </div>
        <span class="be-sub">With a name or a portrait the entity is a participant: it can speak in sequences.</span>
        <div id="be-dlg-picker"></div>
      </div>

      <div class="be-preview">
        <div class="sec-title"><span>Sprite</span><span class="mono">${def.sprite ? `${def.sprite.frameW}&times;${def.sprite.frameH}px` : `${def.w * ENTITY_TILE}&times;${def.h * ENTITY_TILE}px`}</span></div>
        <div id="be-view-slot"></div>
        <div class="be-anim">
          <select id="be-anim" title="Animation">${clips.map((c) => `<option value="${c.id}"${c.id === this.anim ? ' selected' : ''}>${c.label}${c.frames > 1 ? ` · ${c.frames}f @ ${c.fps}fps` : ''}</option>`).join('')}</select>
          <button id="be-prev" class="dbg-btn mini" title="Previous frame"${clip.frames > 1 ? '' : ' disabled'}>&#9664;</button>
          <span id="be-frame" class="be-frame mono"></span>
          <button id="be-next" class="dbg-btn mini" title="Next frame"${clip.frames > 1 ? '' : ' disabled'}>&#9654;</button>
          <button id="be-play" class="dbg-btn mini" title="Play / pause"${clip.frames > 1 ? '' : ' disabled'}>${this.playing ? '&#10074;&#10074;' : 'Play'}</button>
        </div>
        ${dirButtons}
      </div>
      <div class="dbg-sec be-tex">
        <div class="field-row"><span class="field-lbl">Albedo</span><input id="be-albedo" class="dbg-input mono" type="text" value="${esc(def.albedoUrl)}" /></div>
        <div class="field-row"><span class="field-lbl">Normal</span><input id="be-normal" class="dbg-input mono" type="text" value="${esc(def.normalUrl)}" placeholder="(none)" /></div>
        ${def.sprite?.sheet ? `
        <div class="field-row" title="Sheet drawn under the albedo's for idle / walk / run (the albedo is then the upper body)"><span class="field-lbl">Legs</span><input id="be-part-legs" class="dbg-input mono" type="text" value="${esc(def.sprite.parts?.legs ?? '')}" placeholder="(none)" /></div>
        <div class="field-row" title="Sheet of whole-body one-shot animations (strike, dig, throw...) drawn on their own"><span class="field-lbl">Actions</span><input id="be-part-actions" class="dbg-input mono" type="text" value="${esc(def.sprite.parts?.actions ?? '')}" placeholder="(none)" /></div>
        <div class="field-row" title="Sheet with the head on its own, drawn on every frame that has a head anchor (Sprite editor's Anchor tool)"><span class="field-lbl">Head</span><input id="be-part-head" class="dbg-input mono" type="text" value="${esc(def.sprite.parts?.head ?? '')}" placeholder="(none)" /></div>` : ''}
        ${def.sprite ? '' : `<span class="be-sub">Area: col ${def.col}, row ${def.row} &middot; ${def.w}&times;${def.h} tiles</span>`}
        <div class="btn-row be-tex-btns">
          <button id="be-select-tex" class="dbg-btn be-select" title="Pick the texture from the asset catalog (tilesets: then select the entity's area)">Select texture&hellip;</button>
          ${!def.sprite && isTilesetUrl(def.albedoUrl) ? '<button id="be-select-tiles" class="dbg-btn be-select" title="Pick other tiles of this tileset for the entity">Select tiles&hellip;</button>' : ''}
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Rendering</span></div>
        <label class="chk-row" title="Draw the sprite with its own colours, ignoring ambient, lights, shadows and AO (fire, glowing FX)">
          <input id="be-unlit" type="checkbox"${def.unlit ? ' checked' : ''} /><span>Unlit</span></label>
        <label class="chk-row"><input id="be-cast" type="checkbox"${def.castShadow ? ' checked' : ''} /><span>Cast shadow</span></label>
        <label class="chk-row" title="Vertical ground AO darkening the bottom of the sprite (off for characters)">
          <input id="be-sao" type="checkbox"${def.receiveSpriteAo ? ' checked' : ''} /><span>Sprite AO</span></label>
        <div class="field-row"><span class="field-lbl">Shadow shape</span>
          <select id="be-shape">
            <option value="box"${def.shadowShape === 'box' ? ' selected' : ''}>Box (structures)</option>
            <option value="cylinder"${def.shadowShape === 'cylinder' ? ' selected' : ''}>Cylinder (organic)</option>
          </select>
        </div>
        <div class="slider-row"><span class="s-lbl">Depth</span>
          <input id="be-depth" type="range" min="0.04" max="0.78" step="0.02" value="${shadow.depth}" />
          <span id="be-depth-val" class="mono" style="min-width:38px;text-align:right;">${shadow.depth.toFixed(2)}</span>
        </div>
        <div class="row-between">
          <span class="be-sub">Shadow footprint${def.sprite ? ` · ${DIR_LABEL[shDir]}${shDir === 'down' ? ' (base)' : hasOwnDirShadow(def, shDir) ? ' (own)' : ' (same as Down)'}` : ''}</span>
          <span id="be-sh-count" class="mono">${countMask(shadow.cells)}/${totalCells}</span>
        </div>
        <div class="btn-row">
          ${editBtn('shadow', 'be-sh-edit')}
          <button id="be-sh-auto" class="dbg-btn mini" title="Generate from the sprite's opaque pixels">Auto</button>
          <button id="be-sh-clear" class="dbg-btn mini">Clear</button>
          ${shDir !== 'down' && hasOwnDirShadow(def, shDir) ? '<button id="be-sh-down" class="dbg-btn mini" title="Drop this direction\'s own footprint">Use Down</button>' : ''}
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Collision</span><span id="be-col-count" class="mono">${countMask(def.collisionCells)}/${totalCells}</span></div>
        <span class="be-sub">Sub-tile grid ${def.w * ENTITY_SUBDIV}&times;${def.h * ENTITY_SUBDIV} cells, 8&times;8px each.</span>
        <div class="btn-row">
          ${editBtn('collision', 'be-col-edit')}
          <button id="be-col-auto" class="dbg-btn mini" title="Generate from the sprite's opaque pixels">Auto</button>
          <button id="be-col-clear" class="dbg-btn mini">Clear</button>
        </div>
      </div>

      <div class="dbg-sec">
        <div class="sec-title"><span>Lights</span><span class="mono">${lights.length}</span></div>
        ${lights.length === 0 ? '<span class="be-sub">No lights. Add torches, lamps or fire glows.</span>' : ''}
        ${lights.map((l, li) => this.lightHtml(l, li, mode === 'light' && this.selectedLight === li)).join('')}
        <div class="btn-row"><button id="be-light-add" class="dbg-btn mini">+ Add light</button></div>
      </div>

      <div class="dbg-sec" id="be-behaviours">
        <div class="sec-title"><span>Behaviours</span><span class="mono">${def.behaviours?.length ?? 0}</span></div>
        ${behavioursHtml(def, this.level.getEntityDefs().map((e) => ({ id: e.id, name: e.name })), this.getSequenceOptions(), variableOptions(this.level))}
      </div>`;

    // The preview panel is kept across renders (its canvas holds the GPU context)
    el.querySelector('#be-view-slot')!.replaceWith(this.view.el);
    this.view.start();
    this.wire(el, def);
    this.updateFrameLabel();
    if (this.playing) this.startLoop();
  }

  // --- Sprite preview ---

  private clip() {
    return entityAnimClips(this.def!).find((c) => c.id === this.anim)!;
  }

  private updateFrameLabel(): void {
    const frameEl = this.el?.querySelector<HTMLElement>('#be-frame');
    if (frameEl) frameEl.textContent = `${this.frame + 1}/${this.clip().frames}`;
  }

  private startLoop(): void {
    cancelAnimationFrame(this.rafId);
    const tick = (now: number) => {
      if (!this.playing || !this.def || !this.view.el.isConnected) return;
      const clip = this.clip();
      if (clip.frames > 1 && clip.fps > 0) {
        // The preview loops every clip (one-shot ones too), with their own frame timings
        const f = clipFrameAt({ ...clip, once: false }, now - this.playStart);
        if (f !== this.frame) {
          this.frame = f;
          this.updateFrameLabel();
        }
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private setPlaying(on: boolean): void {
    this.playing = on && this.clip().frames > 1;
    const btn = this.el?.querySelector<HTMLButtonElement>('#be-play');
    if (btn) btn.innerHTML = this.playing ? '&#10074;&#10074;' : 'Play';
    if (this.playing) {
      // Continue from the frame shown
      this.playStart = performance.now() - clipFrameStart(this.clip(), this.frame);
      this.startLoop();
    } else {
      cancelAnimationFrame(this.rafId);
    }
  }

  // --- Edits ---

  /**
   * Reports an edit. `structural`: instances must re-sync (behaviours, collision mask, textures); otherwise the
   * renderer reads the change from the shared definition by itself.
   */
  private edited(structural: boolean): void {
    if (structural && this.def) this.level.baseDefChanged(this.def);
    this.hooks.onEdited();
  }

  private setEditMode(mode: PreviewEditMode | null): void {
    this.editMode = mode;
    this.render();
  }

  /** "Edit grid" / "Place" toggles that edit mode in the preview. */
  private toggleEdit(mode: PreviewEditMode, lightIndex = this.selectedLight): void {
    const same = this.editMode === mode && (mode !== 'light' || this.selectedLight === lightIndex);
    this.selectedLight = lightIndex;
    this.setEditMode(same ? null : mode);
  }

  private onPreviewEdit(mode: PreviewEditMode, structural: boolean): void {
    const def = this.def;
    const el = this.el;
    if (!def || !el) return;
    this.edited(mode === 'collision');
    if (structural) {
      this.render();
      return;
    }
    // Cheap refresh of the numbers the preview edit changed
    const totalCells = def.w * ENTITY_SUBDIV * def.h * ENTITY_SUBDIV;
    if (mode === 'collision') {
      const c = el.querySelector<HTMLElement>('#be-col-count');
      if (c) c.textContent = `${countMask(def.collisionCells)}/${totalCells}`;
    } else if (mode === 'shadow') {
      const s = getDirShadow(def, shadowEditDir(def, this.dir));
      const c = el.querySelector<HTMLElement>('#be-sh-count');
      if (c) c.textContent = `${countMask(s.cells)}/${totalCells}`;
      const d = el.querySelector<HTMLInputElement>('#be-depth');
      const dv = el.querySelector<HTMLElement>('#be-depth-val');
      if (d) d.value = String(s.depth);
      if (dv) dv.textContent = s.depth.toFixed(2);
    } else {
      const li = this.selectedLight;
      const l = def.lights?.[li];
      if (!l) return;
      const x = el.querySelector<HTMLInputElement>(`[data-li="${li}"][data-lk="x"]`);
      const y = el.querySelector<HTMLInputElement>(`[data-li="${li}"][data-lk="y"]`);
      if (x) x.value = String(l.x);
      if (y) y.value = String(l.y);
    }
  }

  private wire(el: HTMLElement, def: EntityDef): void {
    const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`#${id}`)!;

    // Entity
    const elName = q<HTMLInputElement>('be-name');
    elName.addEventListener('input', () => {
      def.name = elName.value;
      this.edited(false);
      this.hooks.changed();
    });
    const elCat = q<HTMLSelectElement>('be-cat');
    elCat.addEventListener('change', () => {
      def.category = elCat.value as EntityCategory;
      this.edited(false);
      this.hooks.changed();
    });

    // Dialogue
    const dlgName = q<HTMLInputElement>('be-dlg-name');
    const dlgPortrait = q<HTMLInputElement>('be-dlg-portrait');
    const dlgBox = q<HTMLElement>('be-dlg-box');
    const dlgState = q<HTMLElement>('be-dlg-state');
    const syncDialogue = () => {
      fillPortraitBox(dlgBox, def.dialogue?.portrait ?? '', def.dialogue?.name || def.name);
      dlgState.textContent = isDialogueParticipant(def) ? 'participant' : '';
    };
    const setDialogue = (name: string, portrait: string) => {
      // Only stored when set, so other entities stay unchanged in entities.json
      if (name.trim() || portrait.trim()) def.dialogue = { name, portrait: portrait.trim() };
      else delete def.dialogue;
      syncDialogue();
      this.edited(false);
      this.hooks.changed();
    };
    syncDialogue();
    dlgName.addEventListener('input', () => setDialogue(dlgName.value, dlgPortrait.value));
    dlgPortrait.addEventListener('input', () => setDialogue(dlgName.value, dlgPortrait.value));
    q('be-dlg-clear').addEventListener('click', () => {
      dlgName.value = '';
      dlgPortrait.value = '';
      setDialogue('', '');
    });
    q('be-dlg-browse').addEventListener('click', () => {
      this.portraitPickerOpen = !this.portraitPickerOpen;
      this.render();
    });
    if (this.portraitPickerOpen) {
      q('be-dlg-picker').replaceWith(createPortraitPicker(() => def.dialogue?.portrait ?? '', (url) => {
        dlgPortrait.value = url;
        setDialogue(dlgName.value, url);
      }));
    }

    // Sprite
    const wireUrl = (id: string, set: (v: string) => void) => {
      const input = q<HTMLInputElement>(id);
      input.addEventListener('change', () => {
        set(input.value.trim());
        this.edited(true);
        this.hooks.changed();
        this.render();
      });
    };
    wireUrl('be-albedo', (v) => { def.albedoUrl = v; });
    wireUrl('be-normal', (v) => { def.normalUrl = v; });
    // Sheet parts (src/animator.ts): legs under the albedo's upper body, actions drawn on their own, the head on top
    for (const part of ['legs', 'actions', 'head'] as const) {
      if (!el.querySelector(`#be-part-${part}`)) continue;
      wireUrl(`be-part-${part}`, (v) => {
        const sprite = def.sprite;
        if (!sprite) return;
        const parts = { ...sprite.parts };
        if (v) parts[part] = v;
        else delete parts[part];
        if (Object.keys(parts).length > 0) sprite.parts = parts;
        else delete sprite.parts;
        if (v) void loadEntitySheet(v);
      });
    }
    q('be-select-tex').addEventListener('click', () => { void this.selectTexture(def); });
    el.querySelector('#be-delete')?.addEventListener('click', () => this.hooks.deleteBase?.(def));
    el.querySelector('#be-select-tiles')?.addEventListener('click', () => { void this.selectTexture(def, 'area'); });
    const elAnim = q<HTMLSelectElement>('be-anim');
    elAnim.addEventListener('change', () => {
      this.anim = elAnim.value as EntityAnimId;
      this.frame = 0;
      this.playing = this.clip().frames > 1;
      this.playStart = performance.now();
      this.render();
    });
    const step = (delta: number) => {
      const n = this.clip().frames;
      this.setPlaying(false);
      this.frame = (this.frame + delta + n) % n;
      this.updateFrameLabel();
    };
    q('be-prev').addEventListener('click', () => step(-1));
    q('be-next').addEventListener('click', () => step(1));
    q('be-play').addEventListener('click', () => this.setPlaying(!this.playing));
    for (const btn of el.querySelectorAll<HTMLButtonElement>('[data-be-dir]')) {
      btn.addEventListener('click', () => {
        this.dir = btn.dataset.beDir as FacingDir;
        this.render();
      });
    }
    q('be-flip').addEventListener('click', () => {
      setSpriteFlipped(def, this.dir, !isSpriteFlipped(def, this.dir));
      this.edited(true); // the collision grid moves for static entities
      this.hooks.changed();
      this.render();
    });

    // Rendering
    q<HTMLInputElement>('be-unlit').addEventListener('change', (e) => {
      // Only stored when set, so other entities stay unchanged in entities.json
      if ((e.target as HTMLInputElement).checked) def.unlit = true;
      else delete def.unlit;
      this.edited(false);
    });
    q<HTMLInputElement>('be-cast').addEventListener('change', (e) => {
      def.castShadow = (e.target as HTMLInputElement).checked;
      this.edited(false);
    });
    q<HTMLInputElement>('be-sao').addEventListener('change', (e) => {
      def.receiveSpriteAo = (e.target as HTMLInputElement).checked;
      this.edited(false);
    });
    q<HTMLSelectElement>('be-shape').addEventListener('change', (e) => {
      def.shadowShape = (e.target as HTMLSelectElement).value as VolumeShape;
      this.edited(false);
    });
    const elDepth = q<HTMLInputElement>('be-depth');
    elDepth.addEventListener('input', () => {
      const hadOwn = hasOwnDirShadow(def, this.dir);
      setDirShadowDepth(def, this.dir, Number(elDepth.value));
      q('be-depth-val').textContent = Number(elDepth.value).toFixed(2);
      this.edited(false);
      if (!hadOwn) this.render(); // this direction now has its own footprint
    });
    const image = () => {
      const img = sheetImage(def.albedoUrl);
      return img.complete && img.naturalWidth > 0 ? img : null;
    };
    q('be-sh-edit').addEventListener('click', () => this.toggleEdit('shadow'));
    q('be-sh-auto').addEventListener('click', () => {
      const img = image();
      if (!img) return;
      const dir = shadowEditDir(def, this.dir);
      const res = autoGenerateMaskFromImage(img, def, 'shadow', def.sprite ? staticFrameRect(def, dir) : undefined);
      setDirShadow(def, dir, res.mask, res.depth);
      if (countMask(res.mask) > 0) def.castShadow = true;
      this.edited(false);
      this.render();
    });
    q('be-sh-clear').addEventListener('click', () => {
      ownDirShadowCells(def, this.dir).fill(0);
      this.edited(false);
      this.render();
    });
    el.querySelector('#be-sh-down')?.addEventListener('click', () => {
      resetDirShadowToDown(def, this.dir);
      this.edited(false);
      this.render();
    });

    // Collision
    q('be-col-edit').addEventListener('click', () => this.toggleEdit('collision'));
    q('be-col-auto').addEventListener('click', () => {
      const img = image();
      if (!img) return;
      const res = autoGenerateMaskFromImage(img, def, 'collision', def.sprite ? staticFrameRect(def, 'down') : undefined);
      def.collisionCells = res.mask;
      this.edited(true);
      this.render();
    });
    q('be-col-clear').addEventListener('click', () => {
      def.collisionCells.fill(0);
      this.edited(true);
      this.render();
    });

    this.wireLights(el, def);

    // Behaviours
    wireBehaviours(q('be-behaviours'), {
      onChange: (type, key, value) => {
        const b = def.behaviours?.find((x) => x.type === type);
        if (!b) return;
        b.params[key] = value;
        this.edited(false);
      },
      onAdd: (type) => {
        addBehaviour(def, type);
        this.edited(true);
        this.render();
      },
      onRemove: (type) => {
        removeBehaviour(def, type);
        this.edited(true);
        this.render();
      },
    });
  }

  // --- Texture picker ---

  /** "Select texture...": the catalog picker popup, then applies the texture (and the tileset area) to `def`. */
  async selectTexture(def: EntityDef, start: 'texture' | 'area' = 'texture'): Promise<void> {
    const res = await pickEntityTexture({
      start,
      entityName: def.name || def.id,
      currentUrl: def.albedoUrl,
      currentArea: def.sprite ? undefined : { col: def.col, row: def.row, w: def.w, h: def.h },
      tile: ENTITY_TILE,
    });
    if (!res) return;
    const { item, area } = res;
    const oldW = def.w;
    const oldH = def.h;
    const sameSheet = item.url === def.albedoUrl;
    let layout: SheetAnimLayout | null = null;
    let masksSet = false;
    // A sheet with an animation JSON next to it (src/spriteAnimations.ts) makes a generic animated entity
    const sheetData = area ? null : await loadEntitySheet(item.url);
    // A generic-sheet entity given an image without animation data starts over as a plain entity
    if (!sheetData && def.sprite?.sheet) {
      delete def.sprite;
      delete def.shadowByDir;
    }

    if (area) {
      // A tileset area: a static entity drawn from that tile rect
      def.col = area.col;
      def.row = area.row;
      def.w = area.w;
      def.h = area.h;
      delete def.sprite;
      delete def.shadowByDir;
    } else if (sheetData) {
      const sprite = sheetSpriteLayout(sheetData);
      const w = Math.max(1, Math.ceil(sprite.frameW / ENTITY_TILE));
      const h = Math.max(1, Math.ceil(sprite.frameH / ENTITY_TILE));
      const wasSheet = !!def.sprite?.sheet && def.w === w && def.h === h;
      if (def.sprite?.sheet && def.sprite.parts) sprite.parts = { ...def.sprite.parts }; // keeps its legs / actions sheets
      def.sprite = sprite;
      def.col = 0;
      def.row = 0;
      def.w = w;
      def.h = h;
      if (!wasSheet) {
        // Same defaults as a character sheet: cylinder shadow and collision under the feet, no sprite AO. The masks sit
        // on the frame's bottom, which the pivot's empty rows (footOffset) shift down onto the feet.
        if (def.category !== 'animal') def.category = 'character';
        def.castShadow = true;
        def.receiveSpriteAo = false;
        def.shadowShape = 'cylinder';
        def.shadowDepth = 0.25;
        def.shadowCells = makeBottomRectMask(w, h, 1, 0.5);
        def.collisionCells = makeBottomRectMask(w, h, 1, 0.5);
        delete def.shadowByDir;
        masksSet = true;
      }
    } else if (def.sprite && item.gridHint) {
      // Animated entity: keep its clip layout, take the frame size from the sheet's grid
      def.sprite.frameW = item.gridHint.frameW;
      def.sprite.frameH = item.gridHint.frameH;
    } else if ((layout = sheetAnimLayout(item.gridHint, item.category))) {
      // A static entity given a character / animal spritesheet becomes animated, with the defaults that kind of
      // entity uses (directional clips, cylinder shadow and collision under the feet, no sprite AO)
      const w = Math.max(1, Math.ceil(layout.sprite.frameW / ENTITY_TILE));
      const h = Math.max(1, Math.ceil(layout.sprite.frameH / ENTITY_TILE));
      def.sprite = layout.sprite;
      def.category = layout.kind;
      def.col = 0;
      def.row = 0;
      def.w = w;
      def.h = h;
      def.castShadow = true;
      def.receiveSpriteAo = false;
      def.shadowShape = 'cylinder';
      def.shadowDepth = layout.kind === 'animal' ? 0.35 : 0.25;
      def.shadowCells = makeBottomRectMask(w, h, w, 0.5);
      def.collisionCells = makeBottomRectMask(w, h, w, 0.5);
      delete def.shadowByDir;
      masksSet = true;
    } else {
      // A single image (or a sheet's first frame) as a static entity
      delete def.sprite;
      delete def.shadowByDir;
      const fw = item.gridHint?.frameW ?? item.width;
      const fh = item.gridHint?.frameH ?? item.height;
      def.col = 0;
      def.row = 0;
      def.w = Math.max(1, Math.ceil(fw / ENTITY_TILE));
      def.h = Math.max(1, Math.ceil(fh / ENTITY_TILE));
    }

    if (!masksSet && (def.w !== oldW || def.h !== oldH)) {
      def.collisionCells = resizeMask(def.collisionCells, oldW, oldH, def.w, def.h);
      def.shadowCells = resizeMask(def.shadowCells, oldW, oldH, def.w, def.h);
      for (const d of FACING_DIRS) {
        const own = def.shadowByDir?.[d];
        if (own) own.cells = resizeMask(own.cells, oldW, oldH, def.w, def.h);
      }
    }
    def.albedoUrl = item.url;
    if (!sameSheet) def.normalUrl = await findNormalMap(item.url);

    this.edited(true);
    this.hooks.changed();
    if (this.def === def) this.render();
  }

  // --- Lights ---

  private lightHtml(l: EntityLight, li: number, placing: boolean): string {
    const slider = (key: keyof EntityLight, label: string, min: number, max: number, step: number, digits: number) => `
      <div class="slider-row"><span class="s-lbl">${label}</span>
        <input type="range" data-li="${li}" data-lk="${key}" data-digits="${digits}" min="${min}" max="${max}" step="${step}" value="${l[key] as number}" />
        <span id="be-lv-${li}-${key}" class="mono" style="min-width:38px;text-align:right;">${(l[key] as number).toFixed(digits)}</span>
      </div>`;
    return `
      <div class="be-light${li === this.selectedLight ? ' on' : ''}" data-li-card="${li}">
        <div class="row-between">
          <span class="mono">Light ${li + 1}</span>
          <span class="btn-row">
            <button class="dbg-btn mini${placing ? ' editing' : ''}" data-light-place="${li}" title="Move it in the preview next to the Inspector">${placing ? 'Done' : 'Place'}</button>
            <button class="dbg-btn mini" data-light-dup="${li}" title="Duplicate">Dup</button>
            <button class="dbg-btn mini" data-light-del="${li}" title="Remove">&times;</button>
          </span>
        </div>
        <div class="coord-grid" style="grid-template-columns:1fr 1fr auto auto;align-items:end;">
          <label class="coord-cell"><span>X (px)</span><input class="dbg-input" type="number" step="1" data-li="${li}" data-lk="x" value="${Math.round(l.x)}" /></label>
          <label class="coord-cell"><span>Y (px)</span><input class="dbg-input" type="number" step="1" data-li="${li}" data-lk="y" value="${Math.round(l.y)}" /></label>
          <label class="coord-cell"><span>Color</span><input type="color" data-li="${li}" data-lk="color" value="${rgbToHex(l.color)}" /></label>
          <label class="coord-cell"><span>Shadow</span><input type="color" data-li="${li}" data-lk="shadowColor" value="${rgbToHex(l.shadowColor)}" /></label>
        </div>
        ${slider('intensity', 'Intensity', 0, 3, 0.05, 2)}
        ${slider('radius', 'Radius', 8, 240, 1, 0)}
        ${slider('height', 'Height', 0, 96, 1, 0)}
        ${slider('flicker', 'Flicker', 0, 1, 0.05, 2)}
        ${slider('flickerSpeed', 'Flicker Hz', 0.5, 20, 0.5, 1)}
        <label class="chk-row"><input type="checkbox" data-li="${li}" data-lk="glow"${l.glow ? ' checked' : ''} /><span>Glow orb</span></label>
        ${slider('glowSize', 'Glow size', 2, 48, 1, 0)}
        <label class="chk-row" title="Each shadow-casting light costs one shadow-atlas tile"><input type="checkbox" data-li="${li}" data-lk="castShadow"${l.castShadow ? ' checked' : ''} /><span>Cast shadows</span></label>
        ${slider('shadowIntensity', 'Shadow int.', 0, 1.5, 0.05, 2)}
        <label class="chk-row" title="Fog shadows: the shadow casters' silhouettes, smeared along this light, remove fog (when the scene has Fog on). Each one costs a smear per pixel."><input type="checkbox" data-lfog="${li}"${l.fogShadow.enabled ? ' checked' : ''} /><span>Affects fog</span></label>
        <div data-fs-root="${li}"${l.fogShadow.enabled ? '' : ' style="display:none"'}>${fogShadowHtml(l.fogShadow)}</div>
      </div>`;
  }

  private wireLights(el: HTMLElement, def: EntityDef): void {
    el.querySelector('#be-light-add')?.addEventListener('click', () => {
      def.lights ??= [];
      // Horizontally centered, a third of the way down the sprite
      def.lights.push(makeDefaultLight(Math.round(def.w * ENTITY_TILE * 0.5), Math.round(def.h * ENTITY_TILE * 0.33)));
      this.selectedLight = def.lights.length - 1;
      this.editMode = 'light';
      this.edited(false);
      this.render();
    });
    for (const card of el.querySelectorAll<HTMLElement>('[data-li-card]')) {
      card.addEventListener('mousedown', () => {
        const li = Number(card.dataset.liCard);
        if (li === this.selectedLight) return;
        this.selectedLight = li;
        for (const other of el.querySelectorAll<HTMLElement>('[data-li-card]')) other.classList.toggle('on', other === card);
      });
    }
    for (const btn of el.querySelectorAll<HTMLButtonElement>('[data-light-place]')) {
      btn.addEventListener('click', () => {
        this.toggleEdit('light', Number(btn.dataset.lightPlace));
      });
    }
    for (const btn of el.querySelectorAll<HTMLButtonElement>('[data-light-dup]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightDup);
        const lights = def.lights ?? [];
        const copy = cloneLight(lights[li]);
        copy.x += 4;
        lights.splice(li + 1, 0, copy);
        this.selectedLight = li + 1;
        this.edited(false);
        this.render();
      });
    }
    for (const btn of el.querySelectorAll<HTMLButtonElement>('[data-light-del]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightDel);
        const lights = def.lights ?? [];
        lights.splice(li, 1);
        if (lights.length === 0) delete def.lights;
        if (this.selectedLight >= lights.length) this.selectedLight = lights.length - 1;
        if (this.editMode === 'light' && this.selectedLight < 0) this.editMode = null;
        this.edited(false);
        this.render();
      });
    }
    // Each light's fog shadows (fog.ts), live; the options show only while "Affects fog" is ticked
    for (const root of el.querySelectorAll<HTMLElement>('[data-fs-root]')) {
      const li = Number(root.dataset.fsRoot);
      wireFogShadow(root, () => def.lights?.[li]?.fogShadow, () => this.edited(false));
      el.querySelector<HTMLInputElement>(`input[data-lfog="${li}"]`)?.addEventListener('change', (e) => {
        const on = (e.target as HTMLInputElement).checked;
        const l = def.lights?.[li];
        if (l) l.fogShadow.enabled = on;
        root.style.display = on ? '' : 'none';
        this.edited(false);
      });
    }
    for (const input of el.querySelectorAll<HTMLInputElement>('input[data-lk]')) {
      const li = Number(input.dataset.li);
      const key = input.dataset.lk as keyof EntityLight;
      // Checkboxes and typed numbers commit on change; sliders and colour pickers update live
      const evt = input.type === 'checkbox' || input.type === 'number' ? 'change' : 'input';
      input.addEventListener(evt, () => {
        const l = def.lights?.[li];
        if (!l) return;
        const rec = l as unknown as Record<string, unknown>;
        if (input.type === 'checkbox') {
          rec[key] = input.checked;
        } else if (input.type === 'color') {
          rec[key] = hexToRgb(input.value);
        } else {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return;
          rec[key] = v;
          const label = el.querySelector<HTMLElement>(`#be-lv-${li}-${key}`);
          if (label) label.textContent = v.toFixed(Number(input.dataset.digits ?? 0));
        }
        this.edited(false);
      });
    }
  }
}

/** `<name>_n.png` next to the albedo when it exists (the project's normal map naming), else ''. */
async function findNormalMap(albedoUrl: string): Promise<string> {
  const url = albedoUrl.replace(/\.png$/i, '_n.png');
  if (url === albedoUrl) return '';
  try {
    const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return r.ok && (r.headers.get('content-type') ?? '').startsWith('image/') ? url : '';
  } catch {
    return '';
  }
}
