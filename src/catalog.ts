// CC0 Asset Catalog page (catalog.html): Filters dock (left, F3), the shared asset grid (src/assetBrowser.ts) in the
// centre stage, and the Inspector (right, F1) with the tile grid inspector, animation preview, frame overrides
// (Save frames / Ctrl+S), audio preview and role tagging. Same floating-dock layout as the Scene and Text editors.

import './projectBoot';
import { projectStorageMode } from './projectStorage';
import { AssetBrowser, type AssetBg } from './assetBrowser';
import { loadAssetCatalog, type AssetItem, type CatalogOverrides, type GridHint } from './assetCatalog';
import { installDockResizers } from './dockResize';
import { mountTopbar, setTopbarDirty } from './topbar';
import { installDraftGuard, readDraft, readViewState, writeDraft, writeViewState } from './editorDrafts';

/** Unsaved frame settings of the selected asset, kept for the other editor pages (src/editorDrafts.ts). */
interface CatalogDraft {
  version: 1;
  itemId: string;
  frameW: string;
  frameH: string;
  axis: string;
  frameCount: string;
}

interface Assignment {
  role: string;
  note: string;
}

const STORAGE_KEY = 'jueguin.assetAssignments.v1';
const DOCK_SIZES_KEY = 'jueguin.catalog.dockSizes.v1';
const BROWSER_PREFS_KEY = 'jueguin.catalog.browser.v1';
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

function setupDock(dock: HTMLElement, hotkey: string, bodyCollapsedClass: string): void {
  const toggle = () => {
    const collapsed = dock.classList.toggle('collapsed');
    document.body.classList.toggle(bodyCollapsedClass, collapsed);
  };
  dock.querySelector('.dock-collapse')?.addEventListener('click', toggle);
  window.addEventListener('keydown', (e) => {
    if (e.code === hotkey) {
      e.preventDefault();
      toggle();
    }
  });
}

async function main() {
  const topbar = mountTopbar('catalog');
  topbar.right.innerHTML = `
    <button id="btn-copy-brief" class="tb-btn" title="Copy a Markdown list of the assigned assets to paste into chat">Copy assigned for chat</button>
    <button id="btn-clear-assigned" class="tb-btn" title="Clear all role assignments">Clear roles</button>`;
  for (const b of topbar.right.querySelectorAll('button')) b.addEventListener('mousedown', (e) => e.preventDefault());

  setupDock(document.querySelector<HTMLElement>('#outliner-root')!, 'F3', 'outliner-collapsed');
  setupDock(document.querySelector<HTMLElement>('#debug-root')!, 'F1', 'inspector-collapsed');
  installDockResizers(undefined, DOCK_SIZES_KEY);

  const { catalog, overrides: loadedOverrides } = await loadAssetCatalog();
  let overrides: CatalogOverrides = loadedOverrides;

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

  /**
   * Opens an asset in a new browser tab. With a project folder the file only exists for this page (its service
   * worker reads it from the folder), so the tab gets a blob copy.
   */
  async function openInTab(url: string): Promise<void> {
    if (projectStorageMode() !== 'folder') {
      window.open(url, '_blank');
      return;
    }
    const tab = window.open('', '_blank');
    const blob = await (await fetch(url)).blob();
    if (tab) tab.location.href = URL.createObjectURL(blob);
  }

  /** Opens an asset with the OS default app (or shows it in Explorer); falls back to a browser tab. */
  async function openAsset(item: AssetItem, mode: 'app' | 'folder'): Promise<void> {
    // Without the dev server (project folder picked in the browser) there is no way to launch OS apps
    if (projectStorageMode() === 'folder') {
      await openInTab(item.url);
      return;
    }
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
    await openInTab(item.url);
  }

  let assignments = loadAssignments();
  let selectedItem: AssetItem | null = null;
  let activeImage: HTMLImageElement | null = null;
  let currentSheetScale = 1;
  let pinnedCell: { col: number; row: number } | null = null;
  let animPlaying = true;
  let framesDirty = false;
  /** The selection / draft of this browser tab was restored (before that, nothing may overwrite them). */
  let restored = false;

  // Unified audio playback state: inspAudio is the SINGLE audio player so the Inspector control and the grid card
  // buttons are always in sync.
  let loadedAudioId: string | null = null;

  // Inspector elements
  const inspEmpty = document.querySelector<HTMLElement>('#insp-empty')!;
  const inspContent = document.querySelector<HTMLElement>('#insp-content')!;
  const inspTitle = document.querySelector<HTMLElement>('#insp-title')!;
  const inspMeta = document.querySelector<HTMLElement>('#insp-meta')!;
  const inspPath = document.querySelector<HTMLElement>('#insp-path')!;
  const roleChipsEl = document.querySelector<HTMLDivElement>('#role-chips')!;
  const inputRole = document.querySelector<HTMLInputElement>('#input-role')!;
  const inputNote = document.querySelector<HTMLInputElement>('#input-note')!;
  const imgToolsEl = document.querySelector<HTMLElement>('#insp-image-tools')!;
  const audioToolsEl = document.querySelector<HTMLElement>('#insp-audio-tools')!;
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

  // --- Asset grid (shared with the Scene editor's texture picker) ---

  const isAudioPlaying = () => Boolean(loadedAudioId) && !inspAudio.paused && !inspAudio.ended;

  const browser = new AssetBrowser(catalog, {
    storageKey: BROWSER_PREFS_KEY,
    pinnedFilters: [{ id: 'assigned', label: '★ Assigned', test: (i) => !!assignments[i.id] }],
    extraSearch: (i) => `${assignments[i.id]?.role ?? ''} ${assignments[i.id]?.note ?? ''}`,
    decorateCard: (item, card, thumb, body) => {
      const asg = assignments[item.id];
      if (asg) {
        card.classList.add('marked');
        const rb = document.createElement('span');
        rb.className = 'ab-badge tl';
        rb.textContent = asg.role;
        thumb.appendChild(rb);
      }
      if (item.type === 'audio') {
        const active = loadedAudioId === item.id && isAudioPlaying();
        const play = document.createElement('button');
        play.className = `dbg-btn mini ab-audio-btn${active ? ' active' : ''}`;
        play.dataset.audioId = item.id;
        play.textContent = active ? '❚❚ Pause' : '▶ Play';
        play.addEventListener('click', (e) => {
          e.stopPropagation();
          if (loadedAudioId === item.id && selectedItem?.id === item.id) {
            if (inspAudio.paused) inspAudio.play().catch(() => {});
            else inspAudio.pause();
          } else {
            browser.setSelected(item);
            openInspector(item, true);
          }
        });
        thumb.appendChild(play);
      }
      const mk = (label: string, title: string, fn: () => void) => {
        const b = document.createElement('button');
        b.className = 'dbg-btn mini';
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          fn();
        });
        b.addEventListener('dblclick', (e) => e.stopPropagation());
        return b;
      };
      body.append(
        mk('Open', 'Open with the default app', () => void openAsset(item, 'app')),
        mk('Path', 'Copy the full asset path', () => void copyFullPath(item)),
      );
    },
    onSelect: (item) => openInspector(item, item.type === 'audio'),
    onBackground: (bg) => applyPreviewBg(bg),
  });

  const filtersBody = document.querySelector<HTMLElement>('#filters-body')!;
  filtersBody.appendChild(browser.filtersEl);
  const stage = document.querySelector<HTMLElement>('#stage')!;
  stage.innerHTML = '';
  stage.appendChild(browser.gridHostEl);

  let previewBg: AssetBg = browser.background;
  function applyPreviewBg(bg: AssetBg): void {
    for (const el of [sheetViewport, animStage]) {
      el.classList.remove(previewBg);
      el.classList.add(bg);
    }
    previewBg = bg;
  }
  sheetViewport.classList.add(previewBg);
  animStage.classList.add(previewBg);

  // --- Audio ---

  function stopAudio(): void {
    inspAudio.pause();
    inspAudio.currentTime = 0;
    syncAudioUi();
  }

  function syncAudioUi(): void {
    const playing = isAudioPlaying();
    audioStatusEl.textContent = playing ? 'Playing' : loadedAudioId ? 'Paused' : 'Stopped';
    audioStatusEl.classList.toggle('playing', playing);
    // Update the play / pause labels on visible audio cards without rebuilding the grid
    browser.gridHostEl.querySelectorAll<HTMLButtonElement>('button[data-audio-id]').forEach((btn) => {
      const active = btn.dataset.audioId === loadedAudioId && playing;
      btn.textContent = active ? '❚❚ Pause' : '▶ Play';
      btn.classList.toggle('active', active);
    });
  }

  inspAudio.addEventListener('play', syncAudioUi);
  inspAudio.addEventListener('pause', syncAudioUi);
  inspAudio.addEventListener('ended', syncAudioUi);
  audioLoopEl.addEventListener('change', () => {
    inspAudio.loop = audioLoopEl.checked;
  });

  // --- Roles ---

  function renderRoleChips(): void {
    roleChipsEl.innerHTML = '';
    const current = inputRole.value.trim();
    for (const preset of ROLE_PRESETS) {
      const b = document.createElement('button');
      b.className = `dbg-btn mini role-chip${current.toLowerCase() === preset.toLowerCase() ? ' active' : ''}`;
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
    browser.refresh();
  }

  // --- Sheet & tile grid ---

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

    // Smooth downsampling when fitting huge sheets (< 1x) so thin outlines don't vanish, nearest-neighbour at >= 1x
    sheetCtx.imageSmoothingEnabled = scale < 1;
    sheetCtx.clearRect(0, 0, cw, ch);
    sheetCtx.drawImage(activeImage, 0, 0, cw, ch);

    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);

    // Grid lines only when cells are at least 6 screen px wide, so dense grids don't turn solid
    if (gridEnabledEl.checked && gw * scale >= 6 && gh * scale >= 6) {
      sheetCtx.strokeStyle = 'rgba(122, 180, 255, 0.45)';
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

    const cellRect = (c: { col: number; row: number }, color: string) => {
      sheetCtx.strokeStyle = color;
      sheetCtx.lineWidth = 2;
      sheetCtx.strokeRect(
        Math.round(c.col * gw * scale) + 1,
        Math.round(c.row * gh * scale) + 1,
        Math.max(2, Math.round(gw * scale) - 2),
        Math.max(2, Math.round(gh * scale) - 2),
      );
    };
    if (highlightFrame) cellRect(highlightFrame, '#facc15');
    if (pinnedCell) cellRect(pinnedCell, '#6be3a0');
  }

  function scrollSheetToImagePoint(px: number, py: number): void {
    const targetLeft = sheetCanvas.offsetLeft + px * currentSheetScale - sheetViewport.clientWidth / 2;
    const targetTop = sheetCanvas.offsetTop + py * currentSheetScale - sheetViewport.clientHeight / 2;
    sheetViewport.scrollTo({ left: Math.max(0, targetLeft), top: Math.max(0, targetTop), behavior: 'smooth' });
  }

  const FIT_HINT = 'Click a cell to zoom into it (right-click: Fit)';

  function setSheetFit(): void {
    sheetZoomEl.value = 'fit';
    drawSheetCanvas();
    sheetViewport.scrollTo({ left: 0, top: 0 });
    coordReadout.textContent = FIT_HINT;
  }

  /** Fills W/H/axis/frames from the item's saved (or auto-detected) hint and clears the dirty flag. */
  function loadFrameInputs(item: AssetItem): void {
    const hint = item.gridHint;
    const tiles16 = item.width % 16 === 0 && item.height % 16 === 0;
    const defaultFw = hint?.frameW ?? (tiles16 ? 16 : item.width);
    const defaultFh = hint?.frameH ?? (tiles16 ? 16 : item.height);
    gridWEl.value = String(defaultFw);
    gridHEl.value = String(defaultFh);
    animAxisEl.value = hint?.axis === 'col' ? 'col' : 'row';
    animFramesEl.value = String(hint?.frameCount ?? Math.max(1, animAxisEl.value === 'col'
      ? Math.floor(item.height / defaultFh)
      : Math.floor(item.width / defaultFw)));
    setFramesDirty(false);
  }

  /** Writes the selected asset's unsaved frame settings as this page's draft, or removes it. */
  function storeDraft(): boolean {
    if (!restored) return true;
    const item = selectedItem;
    return writeDraft('catalog', framesDirty && item ? {
      version: 1,
      itemId: item.id,
      frameW: gridWEl.value,
      frameH: gridHEl.value,
      axis: animAxisEl.value,
      frameCount: animFramesEl.value,
    } satisfies CatalogDraft : null);
  }

  function setFramesDirty(dirty: boolean): void {
    framesDirty = dirty;
    setTopbarDirty(dirty);
    storeDraft();
    framesStatusEl.textContent = dirty ? 'Unsaved *' : 'Saved';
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
    browser.renderGrid();
    showToast(`Saved frames for ${item.name}: ${hint.layout}`);
  }

  function discardFrames(): void {
    if (!selectedItem || selectedItem.type !== 'image') return;
    loadFrameInputs(selectedItem);
    drawSheetCanvas();
  }

  // --- Inspector ---

  function closeInspector(): void {
    selectedItem = null;
    if (restored) writeViewState('catalog', null);
    activeImage = null;
    stopAudio();
    inspContent.style.display = 'none';
    inspEmpty.style.display = '';
    browser.setSelected(null);
  }

  function openInspector(item: AssetItem, autoPlayAudio = false): void {
    if (framesDirty && selectedItem && selectedItem.id !== item.id
      && !window.confirm(`Discard unsaved frame settings for "${selectedItem.name}"?`)) {
      browser.setSelected(selectedItem);
      return;
    }
    if (!selectedItem || selectedItem.id !== item.id) setFramesDirty(false);
    selectedItem = item;
    if (restored) writeViewState('catalog', item.id);
    pinnedCell = null;
    inspEmpty.style.display = 'none';
    inspContent.style.display = '';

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
      // Stop any playing sound when switching to an image so audio never lingers
      if (loadedAudioId) stopAudio();
      imgToolsEl.style.display = '';
      audioToolsEl.style.display = 'none';

      animTrackEl.value = '0';
      loadFrameInputs(item);
      // Fit by default so large spritesheets are fully visible immediately
      sheetZoomEl.value = 'fit';
      coordReadout.textContent = FIT_HINT;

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
      audioToolsEl.style.display = '';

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
    const hint = sheetZoomEl.value === 'fit' ? 'click to zoom' : 'right-click: Fit';
    coordReadout.textContent = `Cell ${c.col}, ${c.row} · px ${c.px}, ${c.py} · ${hint}`;
  });

  sheetCanvas.addEventListener('click', (e) => {
    const c = cellFromMouse(e);
    if (!c || !activeImage) return;
    pinnedCell = { col: c.col, row: c.row };
    animTrackEl.value = String(animAxisEl.value === 'col' ? c.col : c.row);

    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);
    // In Fit mode, zoom straight into the clicked cell
    if (sheetZoomEl.value === 'fit') {
      const cellDim = Math.max(gw, gh);
      sheetZoomEl.value = cellDim >= 96 ? '2' : cellDim >= 32 ? '3' : '4';
    }
    drawSheetCanvas();
    scrollSheetToImagePoint(c.col * gw + gw * 0.5, c.row * gh + gh * 0.5);
    coordReadout.textContent = `Zoomed to cell ${c.col}, ${c.row} · track ${animTrackEl.value} · right-click: Fit`;
  });

  sheetCanvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    setSheetFit();
  });
  btnSheetFit.addEventListener('click', setSheetFit);

  // Refit when the window, the Inspector width or the (vertically resizable) sheet viewport change
  new ResizeObserver(() => {
    if (activeImage && sheetZoomEl.value === 'fit') drawSheetCanvas();
  }).observe(sheetViewport);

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

      // Scale small frames up crisply, and fit large frames inside the stage
      const fitStage = Math.min(Math.max(80, animStage.clientWidth - 14) / gw, 120 / gh, 6);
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

  // --- Controls ---

  window.addEventListener('keydown', (e) => {
    const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
    if (e.key === '/' && !typing) {
      e.preventDefault();
      browser.focusSearch();
    } else if (e.key === 'Escape' && selectedItem && !typing) {
      closeInspector();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveFrames();
    }
  });
  // Unsaved frame settings are kept for the other editor pages and reloads of this tab (src/editorDrafts.ts)
  installDraftGuard({ isDirty: () => framesDirty, store: storeDraft });

  document.querySelector('#btn-copy-brief')!.addEventListener('click', () => {
    const entries = Object.entries(assignments);
    if (entries.length === 0) {
      showToast('Assign at least one asset first');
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
    void navigator.clipboard.writeText(lines.join('\n'));
    showToast(`Copied ${entries.length} assigned asset(s)`);
  });

  document.querySelector('#btn-clear-assigned')!.addEventListener('click', () => {
    if (Object.keys(assignments).length === 0) return;
    if (!window.confirm('Clear every role assignment?')) return;
    assignments = {};
    saveAssignments(assignments);
    if (selectedItem) {
      inputRole.value = '';
      inputNote.value = '';
      renderRoleChips();
    }
    browser.refresh();
    showToast('Cleared all assignments');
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
    if (selectedItem) void openInTab(selectedItem.url);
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

  btnAnimToggle.addEventListener('click', () => {
    animPlaying = !animPlaying;
    btnAnimToggle.textContent = animPlaying ? 'Pause' : 'Play';
    btnAnimToggle.classList.toggle('active', animPlaying);
  });

  // Back from another editor page (or a reload): the asset this tab had selected, with its unsaved frame settings
  const draft = readDraft<CatalogDraft>('catalog');
  const restoreId = draft?.itemId ?? readViewState('catalog');
  const restoreItem = restoreId ? catalog.items.find((i) => i.id === restoreId) : undefined;
  if (restoreItem) {
    browser.setSelected(restoreItem);
    openInspector(restoreItem);
    if (draft && draft.itemId === restoreItem.id && restoreItem.type === 'image') {
      gridWEl.value = draft.frameW;
      gridHEl.value = draft.frameH;
      animAxisEl.value = draft.axis;
      animFramesEl.value = draft.frameCount;
      drawSheetCanvas();
      setFramesDirty(true);
    }
  }
  restored = true;
  storeDraft();
}

main().catch((err) => {
  console.error(err);
  const el = document.querySelector('#stage-status');
  if (el) el.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
});
