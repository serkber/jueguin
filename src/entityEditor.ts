// Entity Editor — Live WebGPU preview + interactive sub-tile (8x8px) shadow & collision footprint editor.
// Shares the exact same SpriteBatcher, Lighting Presets, and EntityDef registry as the main game.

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
  getDirShadow,
  loadEntitiesAsync,
  makeBottomRectMask,
  resizeMask,
  saveEntitiesToDisk,
  shadowBaseFromMask,
  type EntityCategory,
  type EntityDef,
  type FacingDir,
} from './entities';

import batchShader from './batch.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import debugRectShader from './debug_rect.wgsl?raw';

type GridEditMode = 'none' | 'collision' | 'shadow';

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
  const canvas = document.querySelector<HTMLCanvasElement>('#preview-canvas')!;
  const gpu = await initGpu(canvas);

  const batcher = new SpriteBatcher(gpu.device, gpu.format);
  batcher.registerPipeline('sprite-alpha', 'batch.wgsl', batchShader, 'alpha', undefined, 'read-write');
  batcher.registerPipeline('shadow-cast', 'shadow_cast.wgsl', shadowCastShader, 'max', 'rgba8unorm', 'none');
  batcher.registerPipeline('shadow-blur', 'shadow_blur.wgsl', shadowBlurShader, 'replace', 'rgba8unorm', 'none');
  batcher.registerPipeline('debug-rect', 'debug_rect.wgsl', debugRectShader, 'alpha', undefined, 'always');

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
  let selectedId = entities[0].id;
  let editMode: GridEditMode = 'none';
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
        if (e.id !== selectedId) shadowDir = 'down';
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
    `;

    drawSheetMiniPreview();

    // Wire inspector fields
    const byId = <T extends HTMLElement>(id: string) => elInspector.querySelector<T>(`#${id}`)!;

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
    if (editMode === 'none') return;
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

  canvas.addEventListener('mousedown', (e) => {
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
  });

  window.addEventListener('mouseup', () => { painting = false; });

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
        upright: ent.category !== 'decal',
        volumeShape: ent.shadowShape,
        volumeDepth: previewShadow.depth,
        shadowBase: shadowBaseFromMask(previewShadow.cells, ent.w, ent.h),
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

    // 3. Interactive Sub-Tile (8x8px) Footprint Grid Overlay when editing
    if (editMode !== 'none') {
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
