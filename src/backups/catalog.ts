// Interactive CC0 Asset Catalog, Tile/Grid Inspector, Spritesheet Animator & Role Tagger.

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
  packs: { id: string; name: string }[];
  categories: string[];
  items: AssetItem[];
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
  const resp = await fetch('/library/catalog.json');
  if (!resp.ok) throw new Error(`Failed to load /library/catalog.json (HTTP ${resp.status}). Run: npm.cmd run assets:fetch`);
  const catalog: CatalogData = await resp.json();

  let assignments = loadAssignments();
  let activeCategory = 'ALL';
  let activePack = 'ALL';
  let onlyAssigned = false;
  let searchQuery = '';
  let thumbZoom = 3;
  let bgClass = 'bg-checker';
  let selectedItem: AssetItem | null = null;
  let activeImage: HTMLImageElement | null = null;
  let pinnedCell: { col: number; row: number } | null = null;
  let animPlaying = true;
  let cardAudio: HTMLAudioElement | null = null;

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

  const sheetViewport = document.querySelector<HTMLDivElement>('#sheet-viewport')!;
  const sheetCanvas = document.querySelector<HTMLCanvasElement>('#sheet-canvas')!;
  const sheetCtx = sheetCanvas.getContext('2d')!;
  const sheetZoomEl = document.querySelector<HTMLSelectElement>('#sheet-zoom')!;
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
    // Categories
    catListEl.innerHTML = '';
    const catOrder = ['Characters', 'Monsters', 'Tilesets & Props', 'Weapons', 'Items', 'FX & Particles', 'UI & Fonts', 'Audio', 'Misc']
      .filter((c) => catalog.categories.includes(c));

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

    // Packs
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
        img.style.width = `${item.width * thumbZoom}px`;
        img.style.height = `${item.height * thumbZoom}px`;
        thumb.appendChild(img);
      } else {
        const playBtn = document.createElement('button');
        playBtn.textContent = '▶ Play Audio';
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (cardAudio) {
            cardAudio.pause();
            cardAudio = null;
          }
          cardAudio = new Audio(item.url);
          cardAudio.play();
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
      const copyBtn = document.createElement('button');
      copyBtn.className = 'mini-btn';
      copyBtn.textContent = 'Path';
      copyBtn.title = 'Copy asset path';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(item.path);
        showToast(`Copied ${item.path}`);
      });
      sub.append(packSpan, copyBtn);
      body.append(title, sub);

      card.append(thumb, body);
      card.addEventListener('click', () => openInspector(item));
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

  function drawSheetCanvas(highlightFrame?: { col: number; row: number }): void {
    if (!activeImage || !selectedItem) return;
    const zoom = Number(sheetZoomEl.value) || 3;
    const w = activeImage.naturalWidth;
    const h = activeImage.naturalHeight;
    sheetCanvas.width = w * zoom;
    sheetCanvas.height = h * zoom;
    sheetCtx.imageSmoothingEnabled = false;
    sheetCtx.clearRect(0, 0, sheetCanvas.width, sheetCanvas.height);
    sheetCtx.drawImage(activeImage, 0, 0, sheetCanvas.width, sheetCanvas.height);

    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);

    if (gridEnabledEl.checked) {
      sheetCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      sheetCtx.lineWidth = 1;
      sheetCtx.beginPath();
      for (let x = 0; x <= w; x += gw) {
        sheetCtx.moveTo(x * zoom + 0.5, 0);
        sheetCtx.lineTo(x * zoom + 0.5, h * zoom);
      }
      for (let y = 0; y <= h; y += gh) {
        sheetCtx.moveTo(0, y * zoom + 0.5);
        sheetCtx.lineTo(w * zoom, y * zoom + 0.5);
      }
      sheetCtx.stroke();
    }

    if (highlightFrame) {
      sheetCtx.strokeStyle = '#facc15';
      sheetCtx.lineWidth = 2;
      sheetCtx.strokeRect(
        highlightFrame.col * gw * zoom + 1,
        highlightFrame.row * gh * zoom + 1,
        gw * zoom - 2,
        gh * zoom - 2,
      );
    }

    if (pinnedCell) {
      sheetCtx.strokeStyle = '#10b981';
      sheetCtx.lineWidth = 2;
      sheetCtx.strokeRect(
        pinnedCell.col * gw * zoom + 1,
        pinnedCell.row * gh * zoom + 1,
        gw * zoom - 2,
        gh * zoom - 2,
      );
    }
  }

  function openInspector(item: AssetItem): void {
    selectedItem = item;
    pinnedCell = null;
    workspace.classList.remove('no-inspector');
    inspectorEl.classList.remove('hidden');

    inspTitle.textContent = item.name;
    const kb = (item.sizeBytes / 1024).toFixed(1);
    inspMeta.textContent = item.type === 'image'
      ? `${item.category} · ${item.packName} · ${item.width}×${item.height}px · ${kb} KB`
      : `${item.category} · ${item.packName} · ${item.ext.toUpperCase()} · ${kb} KB`;
    inspPath.textContent = item.path;

    const asg = assignments[item.id];
    inputRole.value = asg?.role ?? '';
    inputNote.value = asg?.note ?? '';
    renderRoleChips();

    if (item.type === 'image') {
      imgToolsEl.style.display = 'flex';
      audioToolsEl.style.display = 'none';
      inspAudio.pause();

      // Smart defaults from gridHint
      const hint = item.gridHint;
      const defaultFw = hint?.frameW ?? (item.width % 16 === 0 && item.height % 16 === 0 ? 16 : item.width);
      const defaultFh = hint?.frameH ?? (item.width % 16 === 0 && item.height % 16 === 0 ? 16 : item.height);
      gridWEl.value = String(defaultFw);
      gridHEl.value = String(defaultFh);
      animAxisEl.value = hint?.axis === 'col' ? 'col' : 'row';
      animTrackEl.value = '0';
      animFramesEl.value = String(hint?.frameCount ?? Math.max(1, animAxisEl.value === 'col'
        ? Math.floor(item.height / defaultFh)
        : Math.floor(item.width / defaultFw)));

      // Choose comfortable zoom so huge tilesets don't start at 1800px wide
      sheetZoomEl.value = item.width > 256 ? '2' : item.width > 96 ? '3' : '4';

      const img = new Image();
      img.onload = () => {
        if (selectedItem?.id !== item.id) return;
        activeImage = img;
        drawSheetCanvas();
      };
      img.src = item.url;
    } else {
      activeImage = null;
      imgToolsEl.style.display = 'none';
      audioToolsEl.style.display = 'flex';
      inspAudio.src = item.url;
      inspAudio.play().catch(() => {});
    }

    renderGrid();
  }

  function refresh(): void {
    updateAssignedHeader();
    renderSidebars();
    renderGrid();
  }

  // Sheet hover & click cell coordinates
  function cellFromMouse(e: MouseEvent): { col: number; row: number; px: number; py: number } | null {
    if (!activeImage) return null;
    const rect = sheetCanvas.getBoundingClientRect();
    const zoom = Number(sheetZoomEl.value) || 3;
    const px = Math.floor((e.clientX - rect.left) / zoom);
    const py = Math.floor((e.clientY - rect.top) / zoom);
    if (px < 0 || py < 0 || px >= activeImage.naturalWidth || py >= activeImage.naturalHeight) return null;
    const gw = Math.max(1, Number(gridWEl.value) || 16);
    const gh = Math.max(1, Number(gridHEl.value) || 16);
    return { col: Math.floor(px / gw), row: Math.floor(py / gh), px, py };
  }

  sheetCanvas.addEventListener('mousemove', (e) => {
    const c = cellFromMouse(e);
    if (!c) return;
    coordReadout.textContent = `Cell (col ${c.col}, row ${c.row}) · Pixel (${c.px}, ${c.py}) — click to select track/cell`;
  });

  sheetCanvas.addEventListener('click', (e) => {
    const c = cellFromMouse(e);
    if (!c) return;
    pinnedCell = { col: c.col, row: c.row };
    // Set the animation track to whichever column/row the user clicked!
    animTrackEl.value = String(animAxisEl.value === 'col' ? c.col : c.row);
    coordReadout.textContent = `Pinned cell (col ${c.col}, row ${c.row}) · Track set to ${animTrackEl.value}`;
    drawSheetCanvas();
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

      const previewScale = Math.max(1, Math.min(6, Math.floor(110 / Math.max(gw, gh))));
      const cw = gw * previewScale;
      const ch = gh * previewScale;
      if (animCanvas.width !== cw || animCanvas.height !== ch) {
        animCanvas.width = cw;
        animCanvas.height = ch;
      }
      animCtx.imageSmoothingEnabled = false;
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
    inspAudio.pause();
    inspectorEl.classList.add('hidden');
    workspace.classList.add('no-inspector');
    renderGrid();
  });

  document.querySelector('#btn-copy-path')!.addEventListener('click', () => {
    if (!selectedItem) return;
    navigator.clipboard.writeText(selectedItem.path);
    showToast(`Copied ${selectedItem.path}`);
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
