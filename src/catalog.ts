// Interactive CC0 Asset Catalog, Tile/Grid Inspector, Spritesheet Animator & Role Tagger.

import { mountTopbar } from './topbar';

interface GridHint {
  cols: number;
  rows: number;
  frameW: number;
  frameH: number;
  axis: 'col' | 'row' | 'tile';
  frameCount: number;
  layout: string;
}

interface AssetItem {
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

interface CatalogData {
  generatedAt: string;
  license: string;
  totalCount: number;
  packs: { id: string; name: string; license?: string; author?: string; sourceUrl?: string; mirrorUrl?: string }[];
  categories: string[];
  items: AssetItem[];
}

interface CatalogOverrides {
  gridHints: Record<string, GridHint>;
}

interface Assignment {
  role: string;
  note: string;
}

const STORAGE_KEY = 'jueguin.assetAssignments.v1';
const ROLE_PRESETS = [
  'Player', 'NPC', 'Enemy', 'Boss',
  'Ground Tileset', 'Wall Tileset', 'Props',
  'Weapon', 'Item', 'VFX', 'UI / HUD', 'Font', 'SFX', 'Music',
];

function loadAssignments(): Record<string, Assignment> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveAssignments(map: Record<string, Assignment>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

function showToast(msg: string): void {
  const el = document.querySelector<HTMLDivElement>('#toast')!;
  el.textContent = msg;
  el.classList.add('show');
  window.setTimeout(() => el.classList.remove('show'), 1700);
}

async function main() {
  mountTopbar('catalog');
  const resp = await fetch('/library/catalog.json');
  if (!resp.ok) throw new Error(`Failed to load /library/catalog.json (HTTP ${resp.status}). Run: npm.cmd run assets:fetch`);
  const catalog: CatalogData = await resp.json();

  // Per-asset frame/grid overrides saved from this tool (public/data/catalog-overrides.json, served by the dev API)
  // win over auto-detected hints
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

  // Absolute project folder from the dev server (so "copy path" gives E:\...\public\library\... on Windows)
  let projectRoot: { root: string; sep: string } | null = null;
  try {
    const r = await fetch('/__api/root');
    if (r.ok) projectRoot = await r.json();
  } catch {
    projectRoot = null;
  }

  function toFullPath(item: AssetItem): string {
    if (!projectRoot) return item.path;
    const rel = projectRoot.sep === '\\' ? item.path.replace(/\//g, '\\') : item.path;
    return `${projectRoot.root}${projectRoot.sep}${rel}`;
  }

  async function copyFullPath(item: AssetItem): Promise<void> {
    const full = toFullPath(item);
    await navigator.clipboard.writeText(full);
    showToast(`Copied ${full}`);
  }

  /** Opens an asset with the OS default app (or shows it in Explorer); falls back to a browser tab. */
  async function openAsset(item: AssetItem, mode: 'app' | 'folder'): Promise<void> {
    try {
      const r = await fetch(`/__api/open-asset?path=${encodeURIComponent(item.path)}&mode=${mode}`);
      const json = await r.json().catch(() => ({ ok: false }));
      if (r.ok && json.ok) {
        showToast(mode === 'folder' ? `Shown in folder: ${item.name}` : `Opened ${item.name}`);
        return;
      }
      showToast(`Could not open via dev server (${json.error ?? r.status}); opening in a tab`);
    } catch {
      showToast('Dev server API unavailable; opening in a tab');
    }
    window.open(item.url, '_blank');
  }

  let assignments = loadAssignments();
  let activeCategory = 'ALL';
  let activePack = 'ALL';
  let onlyAssigned = false;
  let searchQuery = '';
  let thumbZoom = 3;
  let bgClass = 'bg-checker';
  let selectedItem: AssetItem | null = null;
  let activeImage: HTMLImageElement | null = null;
  let currentSheetScale = 1;
  let pinnedCell: { col: number; row: number } | null = null;
  let animPlaying = true;

  // Unified audio playback state: inspAudio is the SINGLE audio player so the right-hand
  // control and grid card buttons are always 100% in sync.
  let loadedAudioId: string | null = null;

  // DOM elements
  const workspace = document.querySelector<HTMLDivElement>('#workspace')!;
  const searchEl = document.querySelector<HTMLInputElement>('#search')!;
  const catListEl = document.querySelector<HTMLDivElement>('#category-list')!;
  const packListEl = document.querySelector<HTMLDivElement>('#pack-list')!;
  const gridEl = document.querySelector<HTMLDivElement>('#asset-grid')!;
  const summaryEl = document.querySelector<HTMLSpanElement>('#results-summary')!;
  const assignedCountEl = document.querySelector<HTMLSpanElement>('#assigned-count')!;
  const btnFilterAssigned = document.querySelector<HTMLButtonElement>('#btn-filter-assigned')!;
  const btnCopyBrief = document.querySelector<HTMLButtonElement>('#btn-copy-brief')!;
  const btnClearAssigned = document.querySelector<HTMLButtonElement>('#btn-clear-assigned')!;

  // Inspector elements
  const inspectorEl = document.querySelector<HTMLElement>('#inspector')!;
  const inspTitle = document.querySelector<HTMLHeadingElement>('#insp-title')!;
  const inspMeta = document.querySelector<HTMLDivElement>('#insp-meta')!;
  const inspPath = document.querySelector<HTMLSpanElement>('#insp-path')!;
  const roleChipsEl = document.querySelector<HTMLDivElement>('#role-chips')!;
  const inputRole = document.querySelector<HTMLInputElement>('#input-role')!;
  const inputNote = document.querySelector<HTMLInputElement>('#input-note')!;
  const imgToolsEl = document.querySelector<HTMLDivElement>('#insp-image-tools')!;
  const audioToolsEl = document.querySelector<HTMLDivElement>('#insp-audio-tools')!;
  const inspAudio = document.querySelector<HTMLAudioElement>('#insp-audio')!;
  const audioLoopEl = document.querySelector<HTMLInputElement>('#audio-loop')!;
  const audioTrackLabel = document.querySelector<HTMLSpanElement>('#audio-track-label')!;
  const audioStatusEl = document.querySelector<HTMLSpanElement>('#audio-status')!;

  const sheetViewport = document.querySelector<HTMLDivElement>('#sheet-viewport')!;
  const sheetCanvas = document.querySelector<HTMLCanvasElement>('#sheet-canvas')!;
  const sheetCtx = sheetCanvas.getContext('2d')!;
  const sheetZoomEl = document.querySelector<HTMLSelectElement>('#sheet-zoom')!;
  const btnSheetFit = document.querySelector<HTMLButtonElement>('#btn-sheet-fit')!;
  const gridEnabledEl = document.querySelector<HTMLInputElement>('#grid-enabled')!;
  const gridWEl = document.querySelector<HTMLInputElement>('#grid-w')!;
  const gridHEl = document.querySelector<HTMLInputElement>('#grid-h')!;
  const coordReadout = document.querySelector<HTMLDivElement>('#coord-readout')!;

  const animStage = document.querySelector<HTMLDivElement>('#anim-stage')!;
  const animCanvas = document.querySelector<HTMLCanvasElement>('#anim-canvas')!;
  const animCtx = animCanvas.getContext('2d')!;
  const animAxisEl = document.querySelector<HTMLSelectElement>('#anim-axis')!;
  const animTrackEl = document.querySelector<HTMLInputElement>('#anim-track')!;
  const animFramesEl = document.querySelector<HTMLInputElement>('#anim-frames')!;
  const animFpsEl = document.querySelector<HTMLInputElement>('#anim-fps')!;
  const btnAnimToggle = document.querySelector<HTMLButtonElement>('#btn-anim-toggle')!;
  const framesStatusEl = document.querySelector<HTMLSpanElement>('#frames-status')!;
  const btnFramesSave = document.querySelector<HTMLButtonElement>('#btn-frames-save')!;
  const btnFramesDiscard = document.querySelector<HTMLButtonElement>('#btn-frames-discard')!;
  let framesDirty = false;

  function stopAudio(): void {
    inspAudio.pause();
    inspAudio.currentTime = 0;
    syncAudioUi();
  }

  function syncAudioUi(): void {
    const isPlaying = Boolean(loadedAudioId) && !inspAudio.paused && !inspAudio.ended;
    audioStatusEl.textContent = isPlaying ? 'Playing' : loadedAudioId ? 'Paused' : 'Stopped';
    audioStatusEl.classList.toggle('playing', isPlaying);

    // Update play/pause labels on visible audio cards without rebuilding the DOM
    gridEl.querySelectorAll<HTMLButtonElement>('button[data-audio-id]').forEach((btn) => {
      const active = btn.dataset.audioId === loadedAudioId && isPlaying;
      btn.textContent = active ? '⏸ Pause' : '▶ Play Audio';
      btn.classList.toggle('active', active);
    });
  }

  inspAudio.addEventListener('play', syncAudioUi);
  inspAudio.addEventListener('pause', syncAudioUi);
  inspAudio.addEventListener('ended', syncAudioUi);
  audioLoopEl.addEventListener('change', () => {
    inspAudio.loop = audioLoopEl.checked;
  });

  function updateAssignedHeader(): void {
    const count = Object.keys(assignments).length;
    assignedCountEl.textContent = String(count);
    btnFilterAssigned.classList.toggle('active', onlyAssigned);
  }

  function matchesFilters(item: AssetItem): boolean {
    if (onlyAssigned && !assignments[item.id]) return false;
    if (activeCategory !== 'ALL' && item.category !== activeCategory) return false;
    if (activePack !== 'ALL' && item.packId !== activePack) return false;
    if (searchQuery) {
      const asg = assignments[item.id];
      const hay = `${item.name} ${item.id} ${item.category} ${item.packName} ${item.width}x${item.height} ${item.gridHint?.layout ?? ''} ${asg?.role ?? ''} ${asg?.note ?? ''}`.toLowerCase();
      for (const token of searchQuery.toLowerCase().split(/\s+/)) {
        if (token && !hay.includes(token)) return false;
      }
    }
    return true;
  }

  function renderSidebars(): void {
    catListEl.innerHTML = '';
    const preferredOrder = ['Characters', 'Animals', 'Monsters', 'Tilesets & Props', 'Weapons', 'Items', 'FX & Particles', 'UI & Fonts', 'Audio', 'Misc'];
    // Known categories first in a fixed order, then any new category from catalog.json so none is ever hidden.
    const catOrder = [
      ...preferredOrder.filter((c) => catalog.categories.includes(c)),
      ...catalog.categories.filter((c) => !preferredOrder.includes(c)),
    ];

    const makePill = (label: string, count: number, active: boolean, onClick: () => void) => {
      const b = document.createElement('button');
      b.className = `pill${active ? ' active' : ''}`;
      b.innerHTML = `<span>${label}</span><span class="count">${count}</span>`;
      b.addEventListener('click', onClick);
      return b;
    };

    catListEl.appendChild(makePill('All Assets', catalog.items.length, activeCategory === 'ALL' && !onlyAssigned, () => {
      activeCategory = 'ALL';
      onlyAssigned = false;
      refresh();
    }));

    const assignedTotal = Object.keys(assignments).length;
    catListEl.appendChild(makePill('★ Assigned', assignedTotal, onlyAssigned, () => {
      onlyAssigned = !onlyAssigned;
      refresh();
    }));

    for (const cat of catOrder) {
      const cnt = catalog.items.filter((i) => i.category === cat).length;
      catListEl.appendChild(makePill(cat, cnt, !onlyAssigned && activeCategory === cat, () => {
        activeCategory = cat;
        onlyAssigned = false;
        refresh();
      }));
    }

    packListEl.innerHTML = '';
    packListEl.appendChild(makePill('All Packs', catalog.items.length, activePack === 'ALL', () => {
      activePack = 'ALL';
      refresh();
    }));
    for (const p of catalog.packs) {
      const cnt = catalog.items.filter((i) => i.packId === p.id).length;
      const shortName = p.name.replace(/\s*\([^)]*\)/, '');
      packListEl.appendChild(makePill(shortName, cnt, activePack === p.id, () => {
        activePack = p.id;
        refresh();
      }));
    }
  }

  function renderGrid(): void {
    const filtered = catalog.items.filter(matchesFilters);
    summaryEl.textContent = `Showing ${filtered.length} of ${catalog.totalCount} CC0 assets`;
    gridEl.innerHTML = '';

    const isPlayingNow = Boolean(loadedAudioId) && !inspAudio.paused && !inspAudio.ended;
    const frag = document.createDocumentFragment();

    for (const item of filtered) {
      const asg = assignments[item.id];
      const card = document.createElement('div');
      card.className = `card${selectedItem?.id === item.id ? ' selected' : ''}${asg ? ' is-assigned' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = `card-thumb ${bgClass}`;

      if (asg) {
        const rb = document.createElement('span');
        rb.className = 'badge-role';
        rb.textContent = asg.role;
        thumb.appendChild(rb);
      }

      const corner = document.createElement('span');
      corner.className = 'badge-corner';
      corner.textContent = item.type === 'image' ? `${item.width}×${item.height}` : item.ext.toUpperCase();
      thumb.appendChild(corner);

      if (item.gridHint) {
        const gb = document.createElement('span');
        gb.className = 'badge-grid';
        gb.textContent = item.gridHint.layout;
        thumb.appendChild(gb);
      }

      if (item.type === 'image') {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.src = item.url;
        img.alt = item.name;
        // Scale up by thumbZoom for small pixel art, but always fit proportionally inside the 168x114 card box
        const s = Math.min(thumbZoom, 168 / Math.max(1, item.width), 114 / Math.max(1, item.height));
        img.style.width = `${Math.max(1, Math.round(item.width * s))}px`;
        img.style.height = `${Math.max(1, Math.round(item.height * s))}px`;
        thumb.appendChild(img);
      } else {
        const activeThis = loadedAudioId === item.id && isPlayingNow;
        const playBtn = document.createElement('button');
        playBtn.dataset.audioId = item.id;
        playBtn.className = activeThis ? 'active' : '';
        playBtn.textContent = activeThis ? '⏸ Pause' : '▶ Play Audio';
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (loadedAudioId === item.id && selectedItem?.id === item.id) {
            if (inspAudio.paused) inspAudio.play().catch(() => {});
            else inspAudio.pause();
          } else {
            // Always open in right-hand inspector so controls & metadata reflect what is playing
            openInspector(item, true);
          }
        });
        thumb.appendChild(playBtn);
      }

      const body = document.createElement('div');
      body.className = 'card-body';

      const title = document.createElement('div');
      title.className = 'card-title';
      title.title = item.id;
      title.textContent = item.name;

      const sub = document.createElement('div');
      sub.className = 'card-sub';
      const packSpan = document.createElement('span');
      packSpan.textContent = `${item.category} · ${item.packId}`;
      const openBtn = document.createElement('button');
      openBtn.className = 'mini-btn';
      openBtn.textContent = 'Open';
      openBtn.title = 'Open with the default app';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void openAsset(item, 'app');
      });
      const copyBtn = document.createElement('button');
      copyBtn.className = 'mini-btn';
      copyBtn.textContent = 'Path';
      copyBtn.title = 'Copy full asset path';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void copyFullPath(item);
      });
      sub.append(packSpan, openBtn, copyBtn);
      body.append(title, sub);

      card.append(thumb, body);
      card.addEventListener('click', () => openInspector(item, item.type === 'audio'));
      frag.appendChild(card);
    }
    gridEl.appendChild(frag);
  }

  function renderRoleChips(): void {
    roleChipsEl.innerHTML = '';
    const current = inputRole.value.trim();
    for (const preset of ROLE_PRESETS) {
      const b = document.createElement('button');
      b.className = `role-chip${current.toLowerCase() === preset.toLowerCase() ? ' active' : ''}`;
      b.textContent = preset;
      b.addEventListener('click', () => {
        inputRole.value = preset;
        renderRoleChips();
        saveCurrentAssignment();
      });
      roleChipsEl.appendChild(b);
    }
  }

  function saveCurrentAssignment(): void {
    if (!selectedItem) return;
    const role = inputRole.value.trim();
    const note = inputNote.value.trim();
    if (!role) {
      delete assignments[selectedItem.id];
      saveAssignments(assignments);
      showToast('Removed assignment');
    } else {
      assignments[selectedItem.id] = { role, note };
      saveAssignments(assignments);
      showToast(`Assigned "${role}"`);
    }
    renderRoleChips();
    refresh();
  }

  function computeSheetScale(w: number, h: number): number {
    const mode = sheetZoomEl.value;
    btnSheetFit.classList.toggle('active', mode === 'fit');
    sheetCanvas.classList.toggle('is-zoomed', mode !== 'fit');
    if (mode !== 'fit') return Number(mode) || 1;

    const availW = Math.max(80, sheetViewport.clientWidth - 20);
    const availH = Math.max(80, sheetViewport.clientHeight - 20);
    const raw = Math.min(availW / Math.max(1, w), availH / Math.max(1, h), 8);
    // Prefer integer magnification when upscaling small sprites so pixels stay even
    return raw >= 1.5 ? Math.floor(raw) : raw;
  }

  function drawSheetCanvas(highlightFrame?: { col: number; row: number }): void {
    if (!activeImage || !selectedItem) return;
    const w = activeImage.naturalWidth;
    const h = activeImage.naturalHeight;
    const scale = computeSheetScale(w, h);
    currentSheetScale = scale;

    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    if (sheetCanvas.width !== cw || sheetCanvas.height !== ch) {
      sheetCanvas.width = cw;
      sheetCanvas.height = ch;
    }

    // Use smooth downsampling when fitting huge sheets (< 1x) so thin 1px outlines don't vanish,
    // and strict nearest-neighbor when at >= 1x so pixel art is razor-sharp.
    sheetCtx.imageSmoothingEnabled = scale < 1;
    sheetCtx.clearRect(0, 0, cw, ch);
    sheetCtx.drawImage(activeImage, 0, 0, cw, ch);

    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);

    // Draw grid lines whenever cells are at least 6 screen pixels wide so dense grids don't turn solid cyan
    if (gridEnabledEl.checked && gw * scale >= 6 && gh * scale >= 6) {
      sheetCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      sheetCtx.lineWidth = 1;
      sheetCtx.beginPath();
      for (let x = 0; x <= w; x += gw) {
        const sx = Math.round(x * scale) + 0.5;
        sheetCtx.moveTo(sx, 0);
        sheetCtx.lineTo(sx, ch);
      }
      for (let y = 0; y <= h; y += gh) {
        const sy = Math.round(y * scale) + 0.5;
        sheetCtx.moveTo(0, sy);
        sheetCtx.lineTo(cw, sy);
      }
      sheetCtx.stroke();
    }

    if (highlightFrame) {
      sheetCtx.strokeStyle = '#facc15';
      sheetCtx.lineWidth = 2;
      sheetCtx.strokeRect(
        Math.round(highlightFrame.col * gw * scale) + 1,
        Math.round(highlightFrame.row * gh * scale) + 1,
        Math.max(2, Math.round(gw * scale) - 2),
        Math.max(2, Math.round(gh * scale) - 2),
      );
    }

    if (pinnedCell) {
      sheetCtx.strokeStyle = '#10b981';
      sheetCtx.lineWidth = 2;
      sheetCtx.strokeRect(
        Math.round(pinnedCell.col * gw * scale) + 1,
        Math.round(pinnedCell.row * gh * scale) + 1,
        Math.max(2, Math.round(gw * scale) - 2),
        Math.max(2, Math.round(gh * scale) - 2),
      );
    }
  }

  function scrollSheetToImagePoint(px: number, py: number): void {
    const targetLeft = sheetCanvas.offsetLeft + px * currentSheetScale - sheetViewport.clientWidth / 2;
    const targetTop = sheetCanvas.offsetTop + py * currentSheetScale - sheetViewport.clientHeight / 2;
    sheetViewport.scrollTo({
      left: Math.max(0, targetLeft),
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }

  function setSheetFit(): void {
    sheetZoomEl.value = 'fit';
    drawSheetCanvas();
    sheetViewport.scrollTo({ left: 0, top: 0 });
    coordReadout.textContent = 'Click any region on the sheet to zoom into it (right-click to Fit)';
  }

  /** Fills W/H/axis/frames from the item's saved (or auto-detected) hint and clears the dirty flag. */
  function loadFrameInputs(item: AssetItem): void {
    const hint = item.gridHint;
    const defaultFw = hint?.frameW ?? (item.width % 16 === 0 && item.height % 16 === 0 ? 16 : item.width);
    const defaultFh = hint?.frameH ?? (item.width % 16 === 0 && item.height % 16 === 0 ? 16 : item.height);
    gridWEl.value = String(defaultFw);
    gridHEl.value = String(defaultFh);
    animAxisEl.value = hint?.axis === 'col' ? 'col' : 'row';
    animFramesEl.value = String(hint?.frameCount ?? Math.max(1, animAxisEl.value === 'col'
      ? Math.floor(item.height / defaultFh)
      : Math.floor(item.width / defaultFw)));
    setFramesDirty(false);
  }

  function setFramesDirty(dirty: boolean): void {
    framesDirty = dirty;
    framesStatusEl.textContent = dirty ? '● Unsaved' : 'Saved';
    framesStatusEl.classList.toggle('dirty', dirty);
    btnFramesSave.disabled = !dirty;
    btnFramesDiscard.disabled = !dirty;
  }

  async function saveFrames(): Promise<void> {
    const item = selectedItem;
    if (!item || item.type !== 'image' || !framesDirty) return;
    const frameW = Math.max(1, Math.round(Number(gridWEl.value) || 1));
    const frameH = Math.max(1, Math.round(Number(gridHEl.value) || 1));
    const axis: GridHint['axis'] = animAxisEl.value === 'col' ? 'col' : 'row';
    const frameCount = Math.max(1, Math.round(Number(animFramesEl.value) || 1));
    const cols = axis === 'row' ? frameCount : Math.max(1, Math.floor(item.width / frameW));
    const rows = axis === 'col' ? frameCount : Math.max(1, Math.floor(item.height / frameH));
    const hint: GridHint = { cols, rows, frameW, frameH, axis, frameCount, layout: `${cols}x${rows} (${frameW}x${frameH})` };

    const next: CatalogOverrides = { gridHints: { ...overrides.gridHints, [item.id]: hint } };
    try {
      const r = await fetch('/__api/catalog-overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
    } catch (err) {
      showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    overrides = next;
    item.gridHint = hint;
    setFramesDirty(false);
    renderGrid();
    showToast(`Saved frames for ${item.name}: ${hint.layout}`);
  }

  function discardFrames(): void {
    if (!selectedItem || selectedItem.type !== 'image') return;
    loadFrameInputs(selectedItem);
    drawSheetCanvas();
  }

  function openInspector(item: AssetItem, autoPlayAudio = false): void {
    if (framesDirty && selectedItem && selectedItem.id !== item.id
      && !window.confirm(`Discard unsaved frame settings for "${selectedItem.name}"?`)) return;
    if (!selectedItem || selectedItem.id !== item.id) setFramesDirty(false);
    selectedItem = item;
    pinnedCell = null;
    workspace.classList.remove('no-inspector');
    inspectorEl.classList.remove('hidden');

    inspTitle.textContent = item.name;
    const kb = (item.sizeBytes / 1024).toFixed(1);
    const pack = catalog.packs.find((p) => p.id === item.packId);
    const license = item.license ?? pack?.license ?? catalog.license;
    inspMeta.textContent = item.type === 'image'
      ? `${item.category} · ${item.packName} · ${item.width}×${item.height}px · ${kb} KB · ${license}`
      : `${item.category} · ${item.packName} · ${item.ext.toUpperCase()} · ${kb} KB · ${license}`;
    inspMeta.title = pack?.sourceUrl ? `Source: ${pack.sourceUrl}${pack.author ? ` (by ${pack.author})` : ''}` : '';
    inspPath.textContent = toFullPath(item);

    const asg = assignments[item.id];
    inputRole.value = asg?.role ?? '';
    inputNote.value = asg?.note ?? '';
    renderRoleChips();

    if (item.type === 'image') {
      // Stop any playing sound when switching to an image so audio never lingers out-of-sync
      if (loadedAudioId) {
        stopAudio();
      }
      imgToolsEl.style.display = 'flex';
      audioToolsEl.style.display = 'none';

      animTrackEl.value = '0';
      loadFrameInputs(item);

      // Always adapt to frame by default so large spritesheets are 100% visible immediately
      sheetZoomEl.value = 'fit';
      coordReadout.textContent = 'Click any region on the sheet to zoom into it (right-click to Fit)';

      const img = new Image();
      img.onload = () => {
        if (selectedItem?.id !== item.id) return;
        activeImage = img;
        sheetViewport.scrollTo({ left: 0, top: 0 });
        drawSheetCanvas();
      };
      img.src = item.url;
    } else {
      activeImage = null;
      imgToolsEl.style.display = 'none';
      audioToolsEl.style.display = 'flex';

      audioTrackLabel.textContent = `${item.name} (${item.ext.toUpperCase()})`;
      audioTrackLabel.title = item.path;

      if (loadedAudioId !== item.id) {
        inspAudio.pause();
        loadedAudioId = item.id;
        inspAudio.src = item.url;
        inspAudio.loop = audioLoopEl.checked;
        inspAudio.load();
      }
      if (autoPlayAudio) {
        inspAudio.currentTime = 0;
        inspAudio.play().catch(() => syncAudioUi());
      }
      syncAudioUi();
    }

    renderGrid();
  }

  function refresh(): void {
    updateAssignedHeader();
    renderSidebars();
    renderGrid();
  }

  function cellFromMouse(e: MouseEvent): { col: number; row: number; px: number; py: number } | null {
    if (!activeImage || currentSheetScale <= 0) return null;
    const rect = sheetCanvas.getBoundingClientRect();
    const px = Math.floor((e.clientX - rect.left) / currentSheetScale);
    const py = Math.floor((e.clientY - rect.top) / currentSheetScale);
    if (px < 0 || py < 0 || px >= activeImage.naturalWidth || py >= activeImage.naturalHeight) return null;
    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);
    return { col: Math.floor(px / gw), row: Math.floor(py / gh), px, py };
  }

  sheetCanvas.addEventListener('mousemove', (e) => {
    const c = cellFromMouse(e);
    if (!c) return;
    const hint = sheetZoomEl.value === 'fit' ? 'click to zoom here' : 'right-click to Fit';
    coordReadout.textContent = `Cell (col ${c.col}, row ${c.row}) · Pixel (${c.px}, ${c.py}) — ${hint}`;
  });

  sheetCanvas.addEventListener('click', (e) => {
    const c = cellFromMouse(e);
    if (!c || !activeImage) return;
    pinnedCell = { col: c.col, row: c.row };
    animTrackEl.value = String(animAxisEl.value === 'col' ? c.col : c.row);

    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);

    // If currently in Fit mode (or zoomed out), zoom directly into the clicked section!
    if (sheetZoomEl.value === 'fit') {
      const cellDim = Math.max(gw, gh);
      const targetZoom = cellDim >= 96 ? '2' : cellDim >= 32 ? '3' : '4';
      sheetZoomEl.value = targetZoom;
    }

    drawSheetCanvas();
    // Center the viewport on the center of the clicked cell
    const centerPx = c.col * gw + gw * 0.5;
    const centerPy = c.row * gh + gh * 0.5;
    scrollSheetToImagePoint(centerPx, centerPy);
    coordReadout.textContent = `Zoomed to cell (col ${c.col}, row ${c.row}) · Track ${animTrackEl.value} (right-click to Fit)`;
  });

  // Right-click on the zoomed sheet snaps back to Fit view
  sheetCanvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    setSheetFit();
  });

  btnSheetFit.addEventListener('click', setSheetFit);

  window.addEventListener('resize', () => {
    if (activeImage && sheetZoomEl.value === 'fit') drawSheetCanvas();
  });

  // Live animation loop
  function tickAnim(now: number): void {
    if (activeImage && selectedItem?.type === 'image') {
      const gw = Math.max(1, Number(gridWEl.value) || 16);
      const gh = Math.max(1, Number(gridHEl.value) || 16);
      const maxCols = Math.max(1, Math.floor(activeImage.naturalWidth / gw));
      const maxRows = Math.max(1, Math.floor(activeImage.naturalHeight / gh));
      const axis = animAxisEl.value;
      const track = Math.max(0, Number(animTrackEl.value) || 0);
      const maxFrames = axis === 'col' ? maxRows : maxCols;
      const frames = Math.min(maxFrames, Math.max(1, Number(animFramesEl.value) || 1));
      const fps = Math.max(1, Number(animFpsEl.value) || 8);
      const step = animPlaying ? Math.floor((now / 1000) * fps) % frames : 0;

      const col = axis === 'col' ? Math.min(track, maxCols - 1) : step;
      const row = axis === 'col' ? step : Math.min(track, maxRows - 1);

      // Scale small frames up crisply, and fit large frames (e.g. 158x173 battle sprites) inside the 120px stage
      const fitStage = Math.min(260 / gw, 120 / gh, 6);
      const previewScale = fitStage >= 1.5 ? Math.floor(fitStage) : fitStage;
      const cw = Math.max(1, Math.round(gw * previewScale));
      const ch = Math.max(1, Math.round(gh * previewScale));
      if (animCanvas.width !== cw || animCanvas.height !== ch) {
        animCanvas.width = cw;
        animCanvas.height = ch;
      }
      animCtx.imageSmoothingEnabled = previewScale < 1;
      animCtx.clearRect(0, 0, cw, ch);
      animCtx.drawImage(activeImage, col * gw, row * gh, gw, gh, 0, 0, cw, ch);

      if (frames > 1) drawSheetCanvas({ col, row });
    }
    requestAnimationFrame(tickAnim);
  }
  requestAnimationFrame(tickAnim);

  // Wire controls
  searchEl.addEventListener('input', () => {
    searchQuery = searchEl.value.trim();
    renderGrid();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      searchEl.focus();
    } else if (e.key === 'Escape' && selectedItem) {
      selectedItem = null;
      activeImage = null;
      stopAudio();
      inspectorEl.classList.add('hidden');
      workspace.classList.add('no-inspector');
      renderGrid();
    }
  });

  document.querySelectorAll<HTMLButtonElement>('button[data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      thumbZoom = Number(btn.dataset.zoom);
      document.querySelectorAll('button[data-zoom]').forEach((b) => b.classList.toggle('active', b === btn));
      renderGrid();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('button[data-bg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.bg!;
      sheetViewport.classList.remove(bgClass);
      animStage.classList.remove(bgClass);
      bgClass = next;
      sheetViewport.classList.add(bgClass);
      animStage.classList.add(bgClass);
      document.querySelectorAll('button[data-bg]').forEach((b) => b.classList.toggle('active', b === btn));
      renderGrid();
    });
  });

  btnFilterAssigned.addEventListener('click', () => {
    onlyAssigned = !onlyAssigned;
    refresh();
  });

  btnCopyBrief.addEventListener('click', () => {
    const entries = Object.entries(assignments);
    if (entries.length === 0) {
      showToast('Assign at least one asset first!');
      return;
    }
    const itemById = new Map(catalog.items.map((i) => [i.id, i]));
    const lines = ['Selected assets for Jueguin:'];
    for (const [id, asg] of entries) {
      const it = itemById.get(id);
      const dims = it?.type === 'image' ? ` (${it.width}x${it.height}${it.gridHint ? `, ${it.gridHint.layout}` : ''})` : '';
      const note = asg.note ? ` — ${asg.note}` : '';
      lines.push(`- **${asg.role}**: \`public/library/${id}\`${dims}${note}`);
    }
    navigator.clipboard.writeText(lines.join('\n'));
    showToast(`Copied ${entries.length} assigned asset(s) for chat!`);
  });

  btnClearAssigned.addEventListener('click', () => {
    if (Object.keys(assignments).length === 0) return;
    assignments = {};
    saveAssignments(assignments);
    if (selectedItem) {
      inputRole.value = '';
      inputNote.value = '';
      renderRoleChips();
    }
    onlyAssigned = false;
    refresh();
    showToast('Cleared all assignments');
  });

  document.querySelector('#btn-close-insp')!.addEventListener('click', () => {
    selectedItem = null;
    activeImage = null;
    stopAudio();
    inspectorEl.classList.add('hidden');
    workspace.classList.add('no-inspector');
    renderGrid();
  });

  document.querySelector('#btn-copy-path')!.addEventListener('click', () => {
    if (selectedItem) void copyFullPath(selectedItem);
  });
  document.querySelector('#btn-open-app')!.addEventListener('click', () => {
    if (selectedItem) void openAsset(selectedItem, 'app');
  });
  document.querySelector('#btn-open-folder')!.addEventListener('click', () => {
    if (selectedItem) void openAsset(selectedItem, 'folder');
  });
  document.querySelector('#btn-open-tab')!.addEventListener('click', () => {
    if (selectedItem) window.open(selectedItem.url, '_blank');
  });

  document.querySelector('#btn-save-role')!.addEventListener('click', saveCurrentAssignment);
  inputRole.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCurrentAssignment(); });
  inputNote.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCurrentAssignment(); });
  inputRole.addEventListener('input', renderRoleChips);

  document.querySelector('#btn-remove-role')!.addEventListener('click', () => {
    inputRole.value = '';
    inputNote.value = '';
    saveCurrentAssignment();
  });

  [sheetZoomEl, gridEnabledEl, gridWEl, gridHEl].forEach((el) => {
    el.addEventListener('input', () => drawSheetCanvas());
  });
  [gridWEl, gridHEl, animAxisEl, animFramesEl].forEach((el) => {
    el.addEventListener('input', () => setFramesDirty(true));
  });
  btnFramesSave.addEventListener('click', () => { void saveFrames(); });
  btnFramesDiscard.addEventListener('click', discardFrames);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveFrames();
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (framesDirty) e.preventDefault();
  });

  btnAnimToggle.addEventListener('click', () => {
    animPlaying = !animPlaying;
    btnAnimToggle.textContent = animPlaying ? 'Pause' : 'Play';
    btnAnimToggle.classList.toggle('active', animPlaying);
  });

  refresh();
}

main().catch((err) => {
  console.error(err);
  document.querySelector('#results-summary')!.textContent = `Error: ${err.message}`;
});
