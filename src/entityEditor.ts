// Entity Editor — Live WebGPU preview + interactive sub-tile (8x8px) shadow & collision footprint editor.
// Shares the exact same SpriteBatcher, Lighting Presets, and EntityDef registry as the main game.

import { behavioursHtml, wireBehaviours } from './behaviourInspector';
import { mountTopbar } from './topbar';
import { initGpu, loadTextureInfo, resizeCanvasToDisplay, type TextureInfo } from './gpu';
import { SpriteBatcher, type VolumeShape } from './spriteBatcher';
import { cloneLightingSettings, loadLightingPresets } from './lightingPresets';
import {
  autoGenerateMaskFromImage,
  deriveShadowDepthFromMask,
  ENTITY_CELL_PX,
  ENTITY_SUBDIV,
  ENTITY_TILE,
  FACING_DIRS,
  getDefaultEntities,
  cloneLight,
  getDirShadow,
  makeDefaultLight,
  resolveEntityLight,
  loadEntitiesAsync,
  makeBottomRectMask,
  resizeMask,
  saveEntitiesToDisk,
  shadowBaseFromMask,
  shadowSpanXFromMask,
  type EntityCategory,
  type EntityDef,
  type EntityLight,
  type FacingDir,
} from './entities';

import batchShader from './batch.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import debugRectShader from './debug_rect.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';

type GridEditMode = 'none' | 'collision' | 'shadow' | 'light';

function rgbToHex(c: [number, number, number]): string {
  return '#' + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function uvFromTiles(tex: TextureInfo, col: number, row: number, wTiles: number, hTiles: number): [number, number, number, number] {
  const epsX = 0.02 / tex.width;
  const epsY = 0.02 / tex.height;
  return [
    (col * ENTITY_TILE) / tex.width + epsX,
    (row * ENTITY_TILE) / tex.height + epsY,
    ((col + wTiles) * ENTITY_TILE) / tex.width - epsX,
    ((row + hTiles) * ENTITY_TILE) / tex.height - epsY,
  ];
}

/** Source rect (px) of the idle frame facing `dir` for entities with a directional spritesheet. */
function idleFrameRect(ent: EntityDef, dir: FacingDir): { x: number; y: number; w: number; h: number } | null {
  const s = ent.sprite;
  if (!s) return null;
  return { x: s.idle.cols[dir] * s.frameW, y: s.idle.row * s.frameH, w: s.frameW, h: s.frameH };
}

function uvFromPxRect(tex: TextureInfo, r: { x: number; y: number; w: number; h: number }): [number, number, number, number] {
  const epsX = 0.02 / tex.width;
  const epsY = 0.02 / tex.height;
  return [r.x / tex.width + epsX, r.y / tex.height + epsY, (r.x + r.w) / tex.width - epsX, (r.y + r.h) / tex.height - epsY];
}

const DIR_LABEL: Record<FacingDir, string> = { down: 'Down', left: 'Left', right: 'Right', up: 'Up' };

async function main() {
  mountTopbar('entities');
  const canvas = document.querySelector<HTMLCanvasElement>('#preview-canvas')!;
  const gpu = await initGpu(canvas);

  const batcher = new SpriteBatcher(gpu.device, gpu.format);
  batcher.registerPipeline('sprite-alpha', 'batch.wgsl', batchShader, 'alpha', undefined, 'read-write');
  batcher.registerPipeline('shadow-cast', 'shadow_cast.wgsl', shadowCastShader, 'max', 'rgba8unorm', 'none');
  batcher.registerPipeline('shadow-blur', 'shadow_blur.wgsl', shadowBlurShader, 'replace', 'rgba8unorm', 'none');
  batcher.registerPipeline('debug-rect', 'debug_rect.wgsl', debugRectShader, 'alpha', undefined, 'always');
  batcher.registerPipeline('fx-additive', 'fx_glow.wgsl', fxGlowShader, 'additive', undefined, 'read-only');

  // Texture & HTMLImage caches keyed by URL so custom spritesheets load seamlessly
  const gpuTexCache = new Map<string, TextureInfo>();
  const imgCache = new Map<string, HTMLImageElement>();

  async function getTex(url: string): Promise<TextureInfo | null> {
    const clean = url.trim();
    if (!clean) return null;
    const cached = gpuTexCache.get(clean);
    if (cached) return cached;
    try {
      const info = await loadTextureInfo(gpu.device, clean);
      gpuTexCache.set(clean, info);
      return info;
    } catch {
      return null;
    }
  }

  async function getImage(url: string): Promise<HTMLImageElement | null> {
    const clean = url.trim();
    if (!clean) return null;
    const cached = imgCache.get(clean);
    if (cached) return cached;
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { imgCache.set(clean, img); resolve(img); };
      img.onerror = () => resolve(null);
      img.src = clean;
    });
  }

  const texFloor = (await getTex('/library/ninja-world/map/tileset_floor.png'))!;
  const texDummy = (await getTex('/library/ninja-world/character/Shadow.png'))!;

  let entities = await loadEntitiesAsync();
  // `?entity=<id>` (e.g. the Scene inspector's "Edit base" link) preselects that entity
  const requestedId = new URLSearchParams(location.search).get('entity');
  let selectedId = entities.find((e) => e.id === requestedId)?.id ?? entities[0].id;
  let editMode: GridEditMode = 'none';
  /** Index into the selected entity's `lights` being edited / placed (-1 = none). */
  let selectedLight = -1;
  let previewZoom = 5;
  let orbitSun = false;
  let hasUnsavedChanges = false;
  let currentAlbedoTex: TextureInfo | null = null;
  let currentAlbedoImg: HTMLImageElement | null = null;
  // Facing direction whose shadow footprint is shown / edited (only for entities with a directional `sprite`)
  let shadowDir: FacingDir = 'down';

  // Preview stage origin: entity bottom-center sits at (0, 14) in world px
  const ENT_WORLD_X = 0;
  const ENT_WORLD_Y = 14;

  const elList = document.querySelector<HTMLElement>('#entity-list')!;
  const elSearch = document.querySelector<HTMLInputElement>('#ent-search')!;
  const elCatFilter = document.querySelector<HTMLSelectElement>('#ent-cat-filter')!;
  const elInspector = document.querySelector<HTMLElement>('#inspector-pane')!;
  const elSaveStatus = document.querySelector<HTMLElement>('#save-status')!;
  const elBtnSave = document.querySelector<HTMLButtonElement>('#btn-save')!;
  const elBtnDiscard = document.querySelector<HTMLButtonElement>('#btn-discard')!;
  const elBanner = document.querySelector<HTMLElement>('#edit-banner')!;

  const elPreset = document.querySelector<HTMLSelectElement>('#pv-preset')!;
  const elAngle = document.querySelector<HTMLInputElement>('#pv-angle')!;
  const elAngleVal = document.querySelector<HTMLElement>('#pv-angle-val')!;
  const elOrbit = document.querySelector<HTMLInputElement>('#pv-orbit')!;
  const elZoom = document.querySelector<HTMLInputElement>('#pv-zoom')!;
  const elZoomVal = document.querySelector<HTMLElement>('#pv-zoom-val')!;
  const elNormals = document.querySelector<HTMLInputElement>('#pv-normals')!;

  // Populate Lighting Presets from shared registry (including user's saved custom presets!)
  const presets = loadLightingPresets();
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.builtIn ? p.name : `${p.name} *`;
    elPreset.appendChild(opt);
  }
  elPreset.value = 'default';

  const applyPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    Object.assign(batcher.lighting, cloneLightingSettings(p.settings));
    batcher.lighting.pointLightX = 36;
    batcher.lighting.pointLightY = -10;
    elAngle.value = String(Math.round(batcher.lighting.sunAngleDeg));
    elAngleVal.textContent = `${Math.round(batcher.lighting.sunAngleDeg)}°`;
  };
  applyPreset('default');

  elPreset.addEventListener('change', () => applyPreset(elPreset.value));
  elAngle.addEventListener('input', () => {
    batcher.lighting.sunAngleDeg = Number(elAngle.value);
    elAngleVal.textContent = `${elAngle.value}°`;
  });
  elOrbit.addEventListener('change', () => { orbitSun = elOrbit.checked; });
  elZoom.addEventListener('input', () => {
    previewZoom = Number(elZoom.value);
    elZoomVal.textContent = `${previewZoom}×`;
  });
  elNormals.addEventListener('change', () => { batcher.lighting.showNormals = elNormals.checked; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    previewZoom = Math.max(2, Math.min(9, previewZoom + (e.deltaY < 0 ? 0.5 : -0.5)));
    elZoom.value = String(previewZoom);
    elZoomVal.textContent = `${previewZoom}×`;
  }, { passive: false });

  function getSelected(): EntityDef {
    return entities.find((e) => e.id === selectedId) ?? entities[0];
  }

  /** Direction being edited; always `down` (the base footprint) for entities without a directional sprite. */
  function editDir(ent: EntityDef): FacingDir {
    return ent.sprite ? shadowDir : 'down';
  }

  /** Shadow mask shown for the edited direction (read-only use: may be the inherited `down` mask). */
  function shownShadowCells(ent: EntityDef): number[] {
    return getDirShadow(ent, editDir(ent)).cells;
  }

  /** Writable shadow mask for the edited direction; creates the override from the `down` mask on first edit. */
  function ownShadowCells(ent: EntityDef): number[] {
    const dir = editDir(ent);
    if (dir === 'down') return ent.shadowCells;
    ent.shadowByDir ??= {};
    let own = ent.shadowByDir[dir];
    if (!own) {
      own = { cells: [...ent.shadowCells], depth: ent.shadowDepth };
      ent.shadowByDir[dir] = own;
    }
    return own.cells;
  }

  function setShadowFootprint(ent: EntityDef, cells: number[], depth: number): void {
    const dir = editDir(ent);
    if (dir === 'down') {
      ent.shadowCells = cells;
      ent.shadowDepth = depth;
      return;
    }
    ent.shadowByDir ??= {};
    ent.shadowByDir[dir] = { cells, depth };
  }

  function setShadowDepth(ent: EntityDef, depth: number): void {
    const dir = editDir(ent);
    if (dir === 'down') {
      ent.shadowDepth = depth;
      return;
    }
    ownShadowCells(ent);
    ent.shadowByDir![dir]!.depth = depth;
  }

  /** Drops the edited direction's override so it inherits the `down` footprint again. */
  function resetDirToDown(ent: EntityDef): void {
    const dir = editDir(ent);
    if (dir === 'down' || !ent.shadowByDir) return;
    delete ent.shadowByDir[dir];
    if (Object.keys(ent.shadowByDir).length === 0) delete ent.shadowByDir;
  }

  function resizeShadowOverrides(ent: EntityDef, nextW: number, nextH: number): void {
    if (!ent.shadowByDir) return;
    for (const d of FACING_DIRS) {
      const s = ent.shadowByDir[d];
      if (s) s.cells = resizeMask(s.cells, ent.w, ent.h, nextW, nextH);
    }
  }

  function setDirty(dirty: boolean, msg?: string): void {
    hasUnsavedChanges = dirty;
    elBtnSave.classList.toggle('dirty', dirty);
    elBtnDiscard.disabled = !dirty;
    elSaveStatus.textContent = msg ?? (dirty ? 'Unsaved *' : 'Saved');
  }

  function persist(msg?: string): void {
    setDirty(true, msg ? `${msg} (unsaved *)` : 'Unsaved *');
  }

  async function saveNow(): Promise<void> {
    elSaveStatus.textContent = 'Saving...';
    const res = await saveEntitiesToDisk(entities);
    if (res.ok) {
      setDirty(false, 'Saved to entities.json');
    } else {
      elSaveStatus.textContent = `Save failed: ${res.error ?? 'unknown'}`;
    }
  }

  async function syncEntityTextures(): Promise<void> {
    const ent = getSelected();
    const albedo = await getTex(ent.albedoUrl);
    const normal = ent.normalUrl ? await getTex(ent.normalUrl) : null;
    if (albedo) {
      albedo.normalMap = normal ?? undefined;
    }
    currentAlbedoTex = albedo;
    currentAlbedoImg = await getImage(ent.albedoUrl);
    drawSheetMiniPreview();
  }

  function setEditMode(mode: GridEditMode): void {
    editMode = editMode === mode ? 'none' : mode;
    updateEditBanner();
    renderInspector();
  }

  function updateEditBanner(): void {
    if (editMode === 'none') {
      elBanner.classList.add('hidden');
      canvas.style.cursor = 'default';
      return;
    }
    elBanner.classList.remove('hidden');
    canvas.style.cursor = 'crosshair';
    if (editMode === 'light') {
      elBanner.textContent = `Placing Light ${selectedLight + 1} · Left-click / drag: move the light source · Esc: done`;
      return;
    }
    const label = editMode === 'collision' ? 'Collision Footprint (8×8px)' : 'Shadow Footprint (8×8px)';
    elBanner.textContent = `Editing ${label} · Left-drag: paint · Right-drag: erase · Esc: done`;
  }

  function renderList(): void {
    const q = elSearch.value.trim().toLowerCase();
    const cat = elCatFilter.value;
    elList.innerHTML = '';

    for (const e of entities) {
      if (cat !== 'all' && e.category !== cat) continue;
      if (q && !e.name.toLowerCase().includes(q) && !e.id.toLowerCase().includes(q)) continue;

      const row = document.createElement('div');
      row.className = `ent-item${e.id === selectedId ? ' active' : ''}`;
      row.innerHTML = `<span>${e.name}</span><span class="ent-meta">${e.w}&times;${e.h}</span>`;
      row.addEventListener('click', () => {
        if (e.id !== selectedId) {
          shadowDir = 'down';
          selectedLight = -1;
          if (editMode === 'light') { editMode = 'none'; updateEditBanner(); }
        }
        selectedId = e.id;
        renderList();
        renderInspector();
        void syncEntityTextures();
      });
      elList.appendChild(row);
    }
  }

  function countMask(mask: number[]): number {
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
    return n;
  }

  function drawSheetMiniPreview(): void {
    const sc = document.querySelector<HTMLCanvasElement>('#sheet-canvas');
    if (!sc || !currentAlbedoImg) return;
    const ent = getSelected();
    sc.width = currentAlbedoImg.width;
    sc.height = currentAlbedoImg.height;
    const ctx = sc.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, sc.width, sc.height);
    ctx.drawImage(currentAlbedoImg, 0, 0);

    // Highlight selected entity tile rectangle (or the idle frame of the edited direction)
    const r = idleFrameRect(ent, editDir(ent))
      ?? { x: ent.col * ENTITY_TILE, y: ent.row * ENTITY_TILE, w: ent.w * ENTITY_TILE, h: ent.h * ENTITY_TILE };
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = '#ff6b57';
    ctx.lineWidth = 2;
    ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
  }

  function renderInspector(): void {
    const ent = getSelected();
    const lights = ent.lights ?? [];
    const totalCells = ent.w * ENTITY_SUBDIV * ent.h * ENTITY_SUBDIV;
    const colCount = countMask(ent.collisionCells);
    const dir = editDir(ent);
    const dirShadow = getDirShadow(ent, dir);
    const shCount = countMask(dirShadow.cells);
    const hasOwn = dir !== 'down' && !!ent.shadowByDir?.[dir];
    const dirRow = ent.sprite
      ? `<div class="btn-row" title="Each facing direction of the spritesheet can have its own shadow footprint">
          ${FACING_DIRS.map((d) => `<button class="btn mini${d === dir ? ' sh-active' : ''}" data-dir="${d}">${DIR_LABEL[d]}${d !== 'down' && ent.shadowByDir?.[d] ? ' *' : ''}</button>`).join('')}
        </div>
        <div class="muted" style="font-size:11px;display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span>${dir === 'down' ? 'Base footprint (used by directions without their own)' : hasOwn ? 'Own footprint' : 'Same as Down · edit to override'}</span>
          ${hasOwn ? '<button id="btn-sh-use-down" class="btn mini">Use Down</button>' : ''}
        </div>`
      : '';

    elInspector.innerHTML = `
      <div class="sec">
        <div class="sec-title"><span>Entity</span><span class="mono">${ent.id}</span></div>
        <div class="field-row">
          <span class="field-lbl">Name</span>
          <input id="f-name" type="text" value="${ent.name}" />
        </div>
        <div class="field-row">
          <span class="field-lbl">Category</span>
          <select id="f-cat">
            <option value="building"${ent.category === 'building' ? ' selected' : ''}>Building</option>
            <option value="prop"${ent.category === 'prop' ? ' selected' : ''}>Prop / Statue</option>
            <option value="nature"${ent.category === 'nature' ? ' selected' : ''}>Nature</option>
            <option value="animal"${ent.category === 'animal' ? ' selected' : ''}>Animal</option>
            <option value="character"${ent.category === 'character' ? ' selected' : ''}>Character</option>
            <option value="decal"${ent.category === 'decal' ? ' selected' : ''}>Ground Decal</option>
          </select>
        </div>
        <label class="chk-row" title="In game: E lifts it when facing it, E / Space throws it (it lands as a prop and knocks out creatures it falls on)">
          <input id="f-throwable" type="checkbox" ${ent.throwable ? 'checked' : ''} /><span>Throwable</span>
        </label>
        <label class="chk-row" title="Draw the whole sprite with its own colors, ignoring ambient, lights, shadows and AO (fire, glowing FX)">
          <input id="f-unlit" type="checkbox" ${ent.unlit ? 'checked' : ''} /><span>Unlit</span>
        </label>
      </div>

      <div class="sec">
        <div class="sec-title"><span>Spritesheet &amp; Coords</span><span class="mono">${ent.w * 16}&times;${ent.h * 16}px</span></div>
        <div class="field-row">
          <span class="field-lbl">Albedo</span>
          <input id="f-albedo" type="text" value="${ent.albedoUrl}" />
        </div>
        <div class="field-row">
          <span class="field-lbl">Normal</span>
          <input id="f-normal" type="text" value="${ent.normalUrl}" placeholder="(none)" />
        </div>
        <div class="coord-grid">
          <label class="coord-cell"><span>Col</span><input id="f-col" type="number" min="0" value="${ent.col}" /></label>
          <label class="coord-cell"><span>Row</span><input id="f-row" type="number" min="0" value="${ent.row}" /></label>
          <label class="coord-cell"><span>W (tiles)</span><input id="f-w" type="number" min="1" max="12" value="${ent.w}" /></label>
          <label class="coord-cell"><span>H (tiles)</span><input id="f-h" type="number" min="1" max="12" value="${ent.h}" /></label>
        </div>
        <div class="sheet-stage" title="Click on spritesheet to set Col / Row">
          <canvas id="sheet-canvas"></canvas>
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">
          <span>Shadow Footprint</span>
          <span id="sh-count" class="mono">${shCount}/${totalCells}</span>
        </div>
        ${dirRow}
        <div class="btn-row" style="justify-content:space-between;">
          <label class="chk-row"><input id="f-cast" type="checkbox" ${ent.castShadow ? 'checked' : ''} /><span>Cast shadow</span></label>
          <label class="chk-row"><input id="f-sao" type="checkbox" ${ent.receiveSpriteAo ? 'checked' : ''} /><span>Sprite AO</span></label>
        </div>
        <div class="field-row">
          <span class="field-lbl">Shape</span>
          <select id="f-shape">
            <option value="box"${ent.shadowShape === 'box' ? ' selected' : ''}>Box (structures)</option>
            <option value="cylinder"${ent.shadowShape === 'cylinder' ? ' selected' : ''}>Cylinder (organic)</option>
          </select>
        </div>
        <div class="field-row">
          <span class="field-lbl">Depth</span>
          <input id="f-depth" type="range" min="0.06" max="0.78" step="0.02" value="${dirShadow.depth}" />
          <span id="f-depth-val" class="mono" style="min-width:34px;text-align:right;">${dirShadow.depth.toFixed(2)}</span>
        </div>
        <div class="btn-row">
          <button id="btn-sh-edit" class="btn mini${editMode === 'shadow' ? ' sh-active' : ''}">${editMode === 'shadow' ? 'Done Editing' : 'Edit Grid'}</button>
          <button id="btn-sh-auto" class="btn mini">Auto</button>
          <button id="btn-sh-clear" class="btn mini">Clear</button>
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">
          <span>Collision Footprint</span>
          <span id="col-count" class="mono">${colCount}/${totalCells}</span>
        </div>
        <div class="muted" style="font-size:11px;">Sub-tile grid (${ent.w * 2}&times;${ent.h * 2} cells · 8&times;8px each)</div>
        <div class="btn-row">
          <button id="btn-col-edit" class="btn mini${editMode === 'collision' ? ' col-active' : ''}">${editMode === 'collision' ? 'Done Editing' : 'Edit Grid'}</button>
          <button id="btn-col-auto" class="btn mini">Auto</button>
          <button id="btn-col-clear" class="btn mini">Clear</button>
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">
          <span>Lights</span>
          <span class="mono">${lights.length}</span>
        </div>
        ${lights.length === 0 ? '<div class="muted" style="font-size:11px;">No lights. Add torches, lamps or fire glows.</div>' : ''}
        ${lights.map((l, li) => lightCardHtml(l, li)).join('')}
        <div class="btn-row">
          <button id="btn-light-add" class="btn mini">+ Add light</button>
        </div>
      </div>
      ${ent.behaviours?.length ? `
      <div class="sec" id="sec-behaviours">
        <div class="sec-title">
          <span>Behaviours</span>
          <span class="mono">${ent.behaviours.length}</span>
        </div>
        ${behavioursHtml(ent)}
      </div>` : ''}
    `;

    drawSheetMiniPreview();

    // Wire inspector fields
    const byId = <T extends HTMLElement>(id: string) => elInspector.querySelector<T>(`#${id}`)!;

    const secBehaviours = elInspector.querySelector<HTMLElement>('#sec-behaviours');
    if (secBehaviours) {
      wireBehaviours(secBehaviours, (type, key, value) => {
        const b = ent.behaviours?.find((x) => x.type === type);
        if (!b) return;
        b.params[key] = value;
        persist();
      });
    }

    byId<HTMLInputElement>('f-name').addEventListener('input', (ev) => {
      ent.name = (ev.target as HTMLInputElement).value;
      renderList();
      persist();
    });
    byId<HTMLSelectElement>('f-cat').addEventListener('change', (ev) => {
      ent.category = (ev.target as HTMLSelectElement).value as EntityCategory;
      renderList();
      persist();
    });
    byId<HTMLInputElement>('f-throwable').addEventListener('change', (ev) => {
      // Only store the flag when set, so other entities stay unchanged in entities.json
      if ((ev.target as HTMLInputElement).checked) ent.throwable = true;
      else delete ent.throwable;
      persist();
    });
    byId<HTMLInputElement>('f-unlit').addEventListener('change', (ev) => {
      // Only store the flag when set, so other entities stay unchanged in entities.json
      if ((ev.target as HTMLInputElement).checked) ent.unlit = true;
      else delete ent.unlit;
      persist();
    });
    byId<HTMLInputElement>('f-albedo').addEventListener('change', (ev) => {
      ent.albedoUrl = (ev.target as HTMLInputElement).value.trim();
      void syncEntityTextures();
      persist();
    });
    byId<HTMLInputElement>('f-normal').addEventListener('change', (ev) => {
      ent.normalUrl = (ev.target as HTMLInputElement).value.trim();
      void syncEntityTextures();
      persist();
    });

    const wireInt = (id: string, onChange: (n: number) => void) => {
      byId<HTMLInputElement>(id).addEventListener('input', (ev) => {
        const n = Math.max(0, Math.floor(Number((ev.target as HTMLInputElement).value) || 0));
        onChange(n);
        drawSheetMiniPreview();
        persist();
      });
    };
    wireInt('f-col', (n) => { ent.col = n; });
    wireInt('f-row', (n) => { ent.row = n; });
    wireInt('f-w', (n) => {
      const nextW = Math.max(1, Math.min(12, n));
      ent.shadowCells = resizeMask(ent.shadowCells, ent.w, ent.h, nextW, ent.h);
      resizeShadowOverrides(ent, nextW, ent.h);
      ent.collisionCells = resizeMask(ent.collisionCells, ent.w, ent.h, nextW, ent.h);
      ent.w = nextW;
      renderList();
      renderInspector();
    });
    wireInt('f-h', (n) => {
      const nextH = Math.max(1, Math.min(12, n));
      ent.shadowCells = resizeMask(ent.shadowCells, ent.w, ent.h, ent.w, nextH);
      resizeShadowOverrides(ent, ent.w, nextH);
      ent.collisionCells = resizeMask(ent.collisionCells, ent.w, ent.h, ent.w, nextH);
      ent.h = nextH;
      renderList();
      renderInspector();
    });

    // Click on mini spritesheet to pick (col, row)
    byId<HTMLCanvasElement>('sheet-canvas').addEventListener('click', (ev) => {
      const sc = ev.currentTarget as HTMLCanvasElement;
      const rect = sc.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / rect.width) * sc.width;
      const py = ((ev.clientY - rect.top) / rect.height) * sc.height;
      ent.col = Math.max(0, Math.floor(px / ENTITY_TILE));
      ent.row = Math.max(0, Math.floor(py / ENTITY_TILE));
      byId<HTMLInputElement>('f-col').value = String(ent.col);
      byId<HTMLInputElement>('f-row').value = String(ent.row);
      drawSheetMiniPreview();
      persist();
    });

    byId<HTMLInputElement>('f-cast').addEventListener('change', (ev) => {
      ent.castShadow = (ev.target as HTMLInputElement).checked;
      persist();
    });
    byId<HTMLInputElement>('f-sao').addEventListener('change', (ev) => {
      ent.receiveSpriteAo = (ev.target as HTMLInputElement).checked;
      persist();
    });
    byId<HTMLSelectElement>('f-shape').addEventListener('change', (ev) => {
      ent.shadowShape = (ev.target as HTMLSelectElement).value as VolumeShape;
      persist();
    });
    const elDepth = byId<HTMLInputElement>('f-depth');
    const elDepthVal = byId<HTMLElement>('f-depth-val');
    elDepth.addEventListener('input', () => {
      setShadowDepth(ent, Number(elDepth.value));
      elDepthVal.textContent = Number(elDepth.value).toFixed(2);
      persist();
    });

    for (const btn of elInspector.querySelectorAll<HTMLButtonElement>('[data-dir]')) {
      btn.addEventListener('click', () => {
        shadowDir = btn.dataset.dir as FacingDir;
        renderInspector();
      });
    }
    elInspector.querySelector('#btn-sh-use-down')?.addEventListener('click', () => {
      resetDirToDown(ent);
      persist(`${DIR_LABEL[dir]} uses Down`);
      renderInspector();
    });

    byId('btn-sh-edit').addEventListener('click', () => setEditMode('shadow'));
    byId('btn-sh-auto').addEventListener('click', () => {
      if (!currentAlbedoImg) return;
      const res = autoGenerateMaskFromImage(currentAlbedoImg, ent, 'shadow', idleFrameRect(ent, dir) ?? undefined);
      setShadowFootprint(ent, res.mask, res.depth);
      if (countMask(res.mask) > 0) ent.castShadow = true;
      else if (dir === 'down' && !ent.shadowByDir) ent.castShadow = false;
      persist('Auto shadow');
      renderInspector();
    });
    byId('btn-sh-clear').addEventListener('click', () => {
      ownShadowCells(ent).fill(0);
      persist('Cleared');
      renderInspector();
    });

    byId('btn-col-edit').addEventListener('click', () => setEditMode('collision'));
    byId('btn-col-auto').addEventListener('click', () => {
      if (!currentAlbedoImg) return;
      const res = autoGenerateMaskFromImage(currentAlbedoImg, ent, 'collision', idleFrameRect(ent, 'down') ?? undefined);
      ent.collisionCells = res.mask;
      persist('Auto collision');
      renderInspector();
    });
    byId('btn-col-clear').addEventListener('click', () => {
      ent.collisionCells.fill(0);
      persist('Cleared');
      renderInspector();
    });

    wireLights(ent);
  }

  /** HTML for one light's editor card (`li` = index in ent.lights). */
  function lightCardHtml(l: EntityLight, li: number): string {
    const sel = li === selectedLight;
    const placing = editMode === 'light' && sel;
    const slider = (key: string, label: string, min: number, max: number, step: number, value: number, digits: number) => `
      <div class="field-row">
        <span class="field-lbl">${label}</span>
        <input type="range" data-li="${li}" data-lk="${key}" min="${min}" max="${max}" step="${step}" value="${value}" />
        <span id="lv-${li}-${key}" class="mono" style="min-width:34px;text-align:right;">${value.toFixed(digits)}</span>
      </div>`;
    return `
      <div class="light-card" data-li-card="${li}" style="border-top:1px solid #2a2a31;padding-top:6px;margin-top:6px;${sel ? 'border-left:2px solid #ffb347;padding-left:6px;' : ''}">
        <div class="btn-row" style="justify-content:space-between;">
          <span class="mono" style="font-size:11px;">Light ${li + 1}</span>
          <span style="display:flex;gap:4px;">
            <button class="btn mini${placing ? ' sh-active' : ''}" data-light-place="${li}" title="Click / drag on the preview to move the light source">${placing ? 'Done' : 'Place'}</button>
            <button class="btn mini" data-light-dup="${li}" title="Duplicate this light">Dup</button>
            <button class="btn mini" data-light-del="${li}" title="Remove this light">&times;</button>
          </span>
        </div>
        <div class="coord-grid">
          <label class="coord-cell"><span>X (px)</span><input type="number" step="1" data-li="${li}" data-lk="x" value="${Math.round(l.x)}" /></label>
          <label class="coord-cell"><span>Y (px)</span><input type="number" step="1" data-li="${li}" data-lk="y" value="${Math.round(l.y)}" /></label>
        </div>
        <div class="field-row">
          <span class="field-lbl">Color</span>
          <input type="color" data-li="${li}" data-lk="color" value="${rgbToHex(l.color)}" />
        </div>
        ${slider('intensity', 'Intensity', 0, 3, 0.05, l.intensity, 2)}
        ${slider('radius', 'Radius', 8, 240, 1, l.radius, 0)}
        ${slider('height', 'Height', 0, 96, 1, l.height, 0)}
        ${slider('flicker', 'Flicker', 0, 1, 0.05, l.flicker, 2)}
        ${slider('flickerSpeed', 'Flicker Hz', 0.5, 20, 0.5, l.flickerSpeed, 1)}
        <label class="chk-row"><input type="checkbox" data-li="${li}" data-lk="glow" ${l.glow ? 'checked' : ''} /><span>Glow orb</span></label>
        ${slider('glowSize', 'Glow size', 2, 48, 1, l.glowSize, 0)}
        <label class="chk-row" title="Each shadow-casting light costs one shadow-atlas tile"><input type="checkbox" data-li="${li}" data-lk="castShadow" ${l.castShadow ? 'checked' : ''} /><span>Cast shadows</span></label>
        <div class="field-row">
          <span class="field-lbl">Shadow</span>
          <input type="color" data-li="${li}" data-lk="shadowColor" value="${rgbToHex(l.shadowColor)}" />
        </div>
        ${slider('shadowIntensity', 'Shadow int.', 0, 1.5, 0.05, l.shadowIntensity, 2)}
      </div>`;
  }

  /** Wires the Lights section of the inspector for `ent`. */
  function wireLights(ent: EntityDef): void {
    const lights = ent.lights ?? [];
    elInspector.querySelector('#btn-light-add')?.addEventListener('click', () => {
      ent.lights ??= [];
      // Default spot: horizontally centered, a third of the way down the sprite
      ent.lights.push(makeDefaultLight(Math.round(ent.w * ENTITY_TILE * 0.5), Math.round(ent.h * ENTITY_TILE * 0.33)));
      selectedLight = ent.lights.length - 1;
      editMode = 'light';
      updateEditBanner();
      persist('Light added');
      renderInspector();
    });
    for (const card of elInspector.querySelectorAll<HTMLElement>('[data-li-card]')) {
      card.addEventListener('mousedown', () => {
        const li = Number(card.dataset.liCard);
        if (li !== selectedLight) {
          selectedLight = li;
          if (editMode === 'light') updateEditBanner();
          card.style.borderLeft = '2px solid #ffb347';
          card.style.paddingLeft = '6px';
          for (const other of elInspector.querySelectorAll<HTMLElement>('[data-li-card]')) {
            if (other !== card) { other.style.borderLeft = ''; other.style.paddingLeft = ''; }
          }
        }
      });
    }
    for (const btn of elInspector.querySelectorAll<HTMLButtonElement>('[data-light-place]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightPlace);
        const wasPlacing = editMode === 'light' && selectedLight === li;
        selectedLight = li;
        editMode = wasPlacing ? 'none' : 'light';
        updateEditBanner();
        renderInspector();
      });
    }
    for (const btn of elInspector.querySelectorAll<HTMLButtonElement>('[data-light-dup]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightDup);
        const copy = cloneLight(lights[li]);
        copy.x += 4;
        lights.splice(li + 1, 0, copy);
        selectedLight = li + 1;
        persist('Light duplicated');
        renderInspector();
      });
    }
    for (const btn of elInspector.querySelectorAll<HTMLButtonElement>('[data-light-del]')) {
      btn.addEventListener('click', () => {
        const li = Number(btn.dataset.lightDel);
        lights.splice(li, 1);
        if (lights.length === 0) delete ent.lights;
        if (selectedLight >= lights.length) selectedLight = lights.length - 1;
        if (selectedLight < 0 && editMode === 'light') { editMode = 'none'; updateEditBanner(); }
        persist('Light removed');
        renderInspector();
      });
    }
    for (const input of elInspector.querySelectorAll<HTMLInputElement>('[data-lk]')) {
      const li = Number(input.dataset.li);
      const key = input.dataset.lk as keyof EntityLight;
      // Checkboxes commit on change; sliders, numbers and color pickers update live while dragging
      input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => {
        const l = lights[li];
        if (!l) return;
        if (input.type === 'checkbox') {
          (l as unknown as Record<string, boolean>)[key] = input.checked;
        } else if (input.type === 'color') {
          (l as unknown as Record<string, [number, number, number]>)[key] = hexToRgb(input.value);
        } else {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return;
          (l as unknown as Record<string, number>)[key] = v;
          const label = elInspector.querySelector<HTMLElement>(`#lv-${li}-${key}`);
          if (label) label.textContent = v.toFixed(Number(input.step) >= 1 ? 0 : (Number(input.step) >= 0.5 ? 1 : 2));
        }
        persist();
      });
    }
  }

  /** Moves the selected light's source to the preview-canvas point under the mouse (sprite px, rounded). */
  function placeSelectedLight(clientX: number, clientY: number): void {
    const ent = getSelected();
    const l = ent.lights?.[selectedLight];
    if (!l) return;
    const rect = canvas.getBoundingClientRect();
    const worldX = (clientX - rect.left - rect.width * 0.5) / previewZoom;
    const worldY = (clientY - rect.top - rect.height * 0.5) / previewZoom;
    const leftX = ENT_WORLD_X - (ent.w * ENTITY_TILE) * 0.5;
    const topY = ENT_WORLD_Y - ent.h * ENTITY_TILE;
    l.x = Math.round(Math.max(-ENTITY_TILE, Math.min(ent.w * ENTITY_TILE + ENTITY_TILE, worldX - leftX)));
    l.y = Math.round(Math.max(-ENTITY_TILE, Math.min(ent.h * ENTITY_TILE + ENTITY_TILE, worldY - topY)));
    const xIn = elInspector.querySelector<HTMLInputElement>(`[data-li="${selectedLight}"][data-lk="x"]`);
    const yIn = elInspector.querySelector<HTMLInputElement>(`[data-li="${selectedLight}"][data-lk="y"]`);
    if (xIn) xIn.value = String(l.x);
    if (yIn) yIn.value = String(l.y);
    persist();
  }
  // Interactive Sub-Tile Grid Painting directly on the live WebGPU preview canvas!
  let painting = false;
  let paintValue = 1;

  function pickSubTileCell(clientX: number, clientY: number): { c: number; r: number; gw: number; gh: number } | null {
    const ent = getSelected();
    const rect = canvas.getBoundingClientRect();
    const cssX = clientX - rect.left - rect.width * 0.5;
    const cssY = clientY - rect.top - rect.height * 0.5;
    const worldX = cssX / previewZoom;
    const worldY = cssY / previewZoom;

    const leftX = ENT_WORLD_X - (ent.w * ENTITY_TILE) * 0.5;
    const topY = ENT_WORLD_Y - ent.h * ENTITY_TILE;
    const gw = ent.w * ENTITY_SUBDIV;
    const gh = ent.h * ENTITY_SUBDIV;

    const c = Math.floor((worldX - leftX) / ENTITY_CELL_PX);
    const r = Math.floor((worldY - topY) / ENTITY_CELL_PX);
    if (c < 0 || c >= gw || r < 0 || r >= gh) return null;
    return { c, r, gw, gh };
  }

  function paintCellAt(clientX: number, clientY: number, value: number): void {
    if (editMode !== 'collision' && editMode !== 'shadow') return;
    const hit = pickSubTileCell(clientX, clientY);
    if (!hit) return;
    const ent = getSelected();
    const idx = hit.r * hit.gw + hit.c;
    const shown = editMode === 'collision' ? ent.collisionCells : shownShadowCells(ent);
    if (shown[idx] === value) return;
    const hadOwn = editDir(ent) === 'down' || !!ent.shadowByDir?.[editDir(ent)];
    const mask = editMode === 'collision' ? ent.collisionCells : ownShadowCells(ent);
    mask[idx] = value;

    if (editMode === 'shadow') {
      const depth = deriveShadowDepthFromMask(mask, ent.w, ent.h);
      setShadowDepth(ent, depth);
      if (!hadOwn) renderInspector(); // first edit of this direction: show it as overridden
      const dEl = elInspector.querySelector<HTMLInputElement>('#f-depth');
      const dVal = elInspector.querySelector<HTMLElement>('#f-depth-val');
      if (dEl) dEl.value = String(depth);
      if (dVal) dVal.textContent = depth.toFixed(2);
      const cnt = elInspector.querySelector<HTMLElement>('#sh-count');
      if (cnt) cnt.textContent = `${countMask(mask)}/${mask.length}`;
    } else {
      const cnt = elInspector.querySelector<HTMLElement>('#col-count');
      if (cnt) cnt.textContent = `${countMask(mask)}/${mask.length}`;
    }
    persist();
  }

  canvas.addEventListener('contextmenu', (e) => {
    if (editMode !== 'none') e.preventDefault();
  });

  let placingLight = false;

  canvas.addEventListener('mousedown', (e) => {
    if (editMode === 'light') {
      if (e.button !== 0) return;
      e.preventDefault();
      placingLight = true;
      placeSelectedLight(e.clientX, e.clientY);
      return;
    }
    if (editMode === 'none') return;
    const hit = pickSubTileCell(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    const ent = getSelected();
    const mask = editMode === 'collision' ? ent.collisionCells : shownShadowCells(ent);
    painting = true;
    paintValue = e.button === 2 ? 0 : (mask[hit.r * hit.gw + hit.c] ? 0 : 1);
    paintCellAt(e.clientX, e.clientY, paintValue);
  });

  window.addEventListener('mousemove', (e) => {
    if (batcher.lighting.mode === 'point' && e.target === canvas) {
      const rect = canvas.getBoundingClientRect();
      batcher.lighting.pointLightX = (e.clientX - rect.left - rect.width * 0.5) / previewZoom;
      batcher.lighting.pointLightY = (e.clientY - rect.top - rect.height * 0.5) / previewZoom;
    }
    if (painting) {
      paintCellAt(e.clientX, e.clientY, paintValue);
    }
    if (placingLight) {
      placeSelectedLight(e.clientX, e.clientY);
    }
  });

  window.addEventListener('mouseup', () => { painting = false; placingLight = false; });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
      e.preventDefault();
      void saveNow();
      return;
    }
    if (e.code === 'Escape' && editMode !== 'none') {
      editMode = 'none';
      updateEditBanner();
      renderInspector();
    }
  });

  // Top bar actions
  elSearch.addEventListener('input', renderList);
  elCatFilter.addEventListener('change', renderList);

  elBtnSave.addEventListener('click', () => { void saveNow(); });
  elBtnDiscard.addEventListener('click', async () => {
    if (!hasUnsavedChanges) return;
    entities = await loadEntitiesAsync();
    if (!entities.some((e) => e.id === selectedId)) selectedId = entities[0].id;
    setDirty(false, 'Reloaded from JSON');
    renderList();
    renderInspector();
    void syncEntityTextures();
  });

  document.querySelector('#btn-new')!.addEventListener('click', () => {
    const id = `entity_${Date.now().toString(36).slice(-4)}`;
    const next: EntityDef = {
      id,
      name: 'New Entity',
      category: 'prop',
      albedoUrl: '/library/ninja-world/map/tileset_village_abandoned.png',
      normalUrl: '/library/ninja-world/map/tileset_village_abandoned_n.png',
      col: 2,
      row: 3,
      w: 1,
      h: 2,
      castShadow: true,
      receiveSpriteAo: true,
      shadowShape: 'box',
      shadowDepth: 0.4,
      shadowCells: makeBottomRectMask(1, 2, 1, 1),
      collisionCells: makeBottomRectMask(1, 2, 1, 0.5),
    };
    entities.push(next);
    selectedId = id;
    persist('Created');
    renderList();
    renderInspector();
    void syncEntityTextures();
  });

  document.querySelector('#btn-export')!.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(entities, null, 2));
      elSaveStatus.textContent = 'JSON copied!';
    } catch {
      elSaveStatus.textContent = 'Copy failed';
    }
  });

  document.querySelector('#btn-reset')!.addEventListener('click', () => {
    if (!window.confirm('Reset all entity definitions back to defaults? (Click Save to write to disk)')) return;
    entities = getDefaultEntities();
    selectedId = entities[0].id;
    editMode = 'none';
    updateEditBanner();
    setDirty(true, 'Defaults loaded (unsaved *)');
    renderList();
    renderInspector();
    void syncEntityTextures();
  });

  renderList();
  elList.querySelector('.ent-item.active')?.scrollIntoView({ block: 'center' });
  renderInspector();
  await syncEntityTextures();

  // Live WebGPU preview loop
  let last = performance.now();
  let elapsed = 0;

  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    elapsed += dt;

    if (orbitSun && batcher.lighting.mode === 'directional') {
      batcher.lighting.sunAngleDeg = (batcher.lighting.sunAngleDeg + dt * 32) % 360;
      const deg = Math.round(batcher.lighting.sunAngleDeg);
      elAngle.value = String(deg);
      elAngleVal.textContent = `${deg}°`;
    }

    resizeCanvasToDisplay(canvas);
    const dpr = window.devicePixelRatio || 1;
    const physicalZoom = previewZoom * dpr;

    batcher.begin();

    // 1. Cozy grass & dirt stage floor underneath the previewed entity
    for (let r = -6; r <= 6; r++) {
      for (let c = -8; c <= 8; c++) {
        const isCenterDirt = c >= -2 && c <= 2 && r >= -1 && r <= 2;
        let tc = 11, tr = 12;
        if (isCenterDirt) {
          const dx = c === -2 ? 0 : c === 2 ? 2 : 1;
          const dy = r === -1 ? 0 : r === 2 ? 2 : 1;
          tc = 11 + dx;
          tr = 7 + dy;
        }
        batcher.submit({
          texture: texFloor,
          layer: 0,
          layerName: '0 · Preview Ground',
          x: c * ENTITY_TILE,
          y: r * ENTITY_TILE,
          width: ENTITY_TILE,
          height: ENTITY_TILE,
          pivotX: 0,
          pivotY: 0,
          uv: uvFromTiles(texFloor, tc, tr, 1, 1),
        });
      }
    }

    // 2. Selected Entity with real shadows, normal maps & Sprite Ground AO
    const ent = getSelected();
    const previewShadow = getDirShadow(ent, editDir(ent));
    const previewFrame = idleFrameRect(ent, editDir(ent));
    if (currentAlbedoTex) {
      batcher.submit({
        texture: currentAlbedoTex,
        layer: 3,
        layerName: '3 · Preview Entity',
        castShadow: ent.castShadow,
        receiveSpriteAo: ent.receiveSpriteAo,
        unlit: ent.unlit,
        upright: ent.category !== 'decal',
        volumeShape: ent.shadowShape,
        volumeDepth: previewShadow.depth,
        shadowBase: shadowBaseFromMask(previewShadow.cells, ent.w, ent.h),
        shadowSpanX: shadowSpanXFromMask(previewShadow.cells, ent.w, ent.h),
        ySort: true,
        sortY: ENT_WORLD_Y,
        x: ENT_WORLD_X,
        y: ENT_WORLD_Y,
        width: ent.w * ENTITY_TILE,
        height: ent.h * ENTITY_TILE,
        pivotX: 0.5,
        pivotY: 1.0,
        // Directional spritesheets preview the idle frame of the edited direction, fitted to the w x h grid
        uv: previewFrame
          ? uvFromPxRect(currentAlbedoTex, previewFrame)
          : uvFromTiles(currentAlbedoTex, ent.col, ent.row, ent.w, ent.h),
      });
    }

    // 2b. Entity lights (same resolution as the game), glow orbs, and source / ground markers while placing
    if (ent.lights && batcher.lighting.enabled) {
      const rect = {
        x: ENT_WORLD_X - (ent.w * ENTITY_TILE) * 0.5,
        y: ENT_WORLD_Y - ent.h * ENTITY_TILE,
        w: ent.w * ENTITY_TILE,
        h: ent.h * ENTITY_TILE,
      };
      ent.lights.forEach((l, li) => {
        const r = resolveEntityLight(l, rect, rect.w, rect.h, elapsed, li * 1.7);
        batcher.submitLight({
          mode: 'point',
          x: r.x,
          y: r.y,
          height: r.height,
          radius: l.radius,
          directColor: l.color,
          directIntensity: r.intensity,
          shadowColor: l.shadowColor,
          shadowIntensity: l.shadowIntensity,
          castShadow: l.castShadow,
        });
        if (l.glow) {
          const size = l.glowSize * (0.8 + 0.2 * r.pulse);
          batcher.submit({
            texture: texDummy,
            pipelineId: 'fx-additive',
            layer: 4,
            layerName: '4 · Light Glow',
            x: r.sourceX,
            y: r.sourceY,
            width: size,
            height: size,
            pivotX: 0.5,
            pivotY: 0.5,
            tint: [l.color[0], l.color[1], l.color[2], Math.min(1, 0.35 + 0.65 * r.pulse)],
            uv: [0, 0, 1, 1],
          });
        }
        if (editMode === 'light') {
          const on = li === selectedLight;
          const tint: [number, number, number, number] = on ? [1.0, 0.7, 0.28, 1.0] : [0.85, 0.88, 0.95, 0.6];
          const mark = (x: number, y: number, s: number) => batcher.submit({
            texture: texDummy, pipelineId: 'debug-rect', layer: 5, layerName: '5 · Light Markers',
            x, y, width: s, height: s, pivotX: 0.5, pivotY: 0.5, tint, uv: [0, 0, 1, 1],
          });
          mark(r.sourceX, r.sourceY, on ? 3 : 2);
          if (on && l.height > 0) {
            // Thin stem down to where the light sits on the ground
            batcher.submit({
              texture: texDummy, pipelineId: 'debug-rect', layer: 5, layerName: '5 · Light Markers',
              x: r.sourceX, y: r.sourceY, width: 0.3, height: r.y - r.sourceY, pivotX: 0.5, pivotY: 0,
              tint: [1.0, 0.7, 0.28, 0.6], uv: [0, 0, 1, 1],
            });
            mark(r.x, r.y, 1.5);
          }
        }
      });
    }

    // 3. Interactive Sub-Tile (8x8px) Footprint Grid Overlay when editing
    if (editMode === 'collision' || editMode === 'shadow') {
      const gw = ent.w * ENTITY_SUBDIV;
      const gh = ent.h * ENTITY_SUBDIV;
      const leftX = ENT_WORLD_X - (ent.w * ENTITY_TILE) * 0.5;
      const topY = ENT_WORLD_Y - ent.h * ENTITY_TILE;
      const mask = editMode === 'collision' ? ent.collisionCells : previewShadow.cells;
      const activeTint: [number, number, number, number] = editMode === 'collision'
        ? [0.96, 0.30, 0.26, 0.92]
        : [0.46, 0.58, 1.00, 0.92];
      const emptyTint: [number, number, number, number] = [0.85, 0.88, 0.95, 0.22];

      for (let r = 0; r < gh; r++) {
        for (let c = 0; c < gw; c++) {
          const on = mask[r * gw + c] === 1;
          batcher.submit({
            texture: texDummy,
            pipelineId: 'debug-rect',
            layer: 5,
            layerName: '5 · Footprint Grid',
            x: leftX + c * ENTITY_CELL_PX,
            y: topY + r * ENTITY_CELL_PX,
            width: ENTITY_CELL_PX,
            height: ENTITY_CELL_PX,
            pivotX: 0,
            pivotY: 0,
            tint: on ? activeTint : emptyTint,
            uv: [0, 0, 1, 1],
          });
        }
      }
    }

    const encoder = gpu.device.createCommandEncoder({ label: 'entity-preview-frame' });
    batcher.renderFrame(encoder, gpu.context.getCurrentTexture().createView(), {
      screenW: canvas.width,
      screenH: canvas.height,
      cameraX: 0,
      cameraY: 0,
      zoom: physicalZoom,
      time: elapsed,
      pixelSnap: true,
      clearColor: { r: 0.08, g: 0.11, b: 0.09, a: 1 },
    });
    gpu.device.queue.submit([encoder.finish()]);

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
});
