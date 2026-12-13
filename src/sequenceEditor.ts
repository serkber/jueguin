// Dialogue editor (dialogues.html): Scene-editor-style floating docks over an interactive left-to-right node graph.
//   - Left dock (F3): Dialogues list (filter, + Add / Dup / Remove)
//   - Bottom-center dock (F4): Participants explorer (click to edit in Inspector, drag onto nodes or top cast bar)
//   - Auxiliary top stage bar: Participants active in the selected dialogue (draggable onto nodes for quick access)
//   - Center stage: Pan/zoom node graph (pull right output socket ● to connect or open spawn menu: Dialogue, Decision;
//     an unconnected output ends the dialogue)
//   - Right dock (F1): Context-sensitive Inspector (Dialogue, Node, or Participant + CC0 Faceset library picker)

import './projectBoot';
import {
  createDefaultDialogue,
  createDefaultParticipant,
  createDialogueNode,
  DEFAULT_DIALOGUE_TEXT_STYLE,
  DIALOGUE_NODE_SPECS,
  getDialogueCastIds,
  parseDialoguesFile,
  type DialogueDef,
  type DialogueNodeDef,
  type DialogueNodeType,
  type DialogueParticipantDef,
} from './dialogues';
import { installDockResizers } from './dockResize';
import { installGlobalErrorHandlers, reportError } from './errorOverlay';
import { parseTextStylesFile, TEXT_STYLE_ID_RE, type TextStyleDef } from './textStyles';
import { mountTopbar } from './topbar';
import { isTextEditing, UndoHistory } from './undoHistory';

const SELECTED_DLG_KEY = 'jueguin.dialogueEditor.selected';
const DOCK_SIZES_KEY = 'jueguin.dialogueEditor.dockSizes.v1';
const DRAG_PARTICIPANT = 'application/x-jueguin-participant';
const SVG_NS = 'http://www.w3.org/2000/svg';

type EditorSelection =
  | { kind: 'dialogue' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'participant'; participantId: string };

interface CatalogPortraitItem {
  name: string;
  url: string;
  category: string;
  isFaceset: boolean;
}

// ---------- State ----------

let participants: DialogueParticipantDef[] = [];
let dialogues: DialogueDef[] = [];
let activeDialogue: DialogueDef | null = null;
let selection: EditorSelection = { kind: 'dialogue' };
let textStyles: TextStyleDef[] = [];
let catalogPortraits: CatalogPortraitItem[] | null = null;
let catalogLoading = false;
let portraitPickerOpen = false;
let portraitSearch = '';

let savedJson = '';
let saving = false;
let dlgFilter = '';
let partFilter = '';
let lastDlgSelKey = '';

// Graph viewport transform
let panX = 280;
let panY = 90;
let zoom = 1;
let spaceHeld = false;

// Pending socket drag / spawn menu state
interface PendingSpawn {
  sourceNodeId: string | null;
  slotKey: string | null; // 'next' or choice.id
  worldX: number;
  worldY: number;
  startWorldX?: number;
  startWorldY?: number;
}
let pendingSpawn: PendingSpawn | null = null;

// ---------- DOM ----------

const outlinerDock = document.getElementById('outliner-root') as HTMLElement;
const browserDock = document.getElementById('browser-root') as HTMLElement;
const inspectorDock = document.getElementById('debug-root') as HTMLElement;

const dlgListEl = document.getElementById('dlg-list') as HTMLDivElement;
const dlgCountEl = document.getElementById('dlg-count') as HTMLSpanElement;
const dlgFilterEl = document.getElementById('dlg-filter') as HTMLInputElement;
const btnDlgAdd = document.getElementById('btn-dlg-add') as HTMLButtonElement;
const btnDlgDup = document.getElementById('btn-dlg-dup') as HTMLButtonElement;
const btnDlgDel = document.getElementById('btn-dlg-del') as HTMLButtonElement;

const partGridEl = document.getElementById('part-grid') as HTMLDivElement;
const partCountEl = document.getElementById('part-count') as HTMLSpanElement;
const partFilterEl = document.getElementById('part-filter') as HTMLInputElement;
const btnPartAdd = document.getElementById('btn-part-add') as HTMLButtonElement;
const btnPartDup = document.getElementById('btn-part-dup') as HTMLButtonElement;
const btnPartDel = document.getElementById('btn-part-del') as HTMLButtonElement;

const stageEl = document.getElementById('graph-stage') as HTMLDivElement;
const worldEl = document.getElementById('graph-world') as HTMLDivElement;
const wiresSvg = document.getElementById('graph-wires') as unknown as SVGSVGElement;
const nodesEl = document.getElementById('graph-nodes') as HTMLDivElement;

const castBarEl = document.getElementById('stage-cast-bar') as HTMLDivElement;
const castListEl = document.getElementById('cast-list') as HTMLDivElement;
const btnAddNode = document.getElementById('btn-add-node') as HTMLButtonElement;
const btnFit = document.getElementById('btn-fit') as HTMLButtonElement;
const zoomReadoutEl = document.getElementById('zoom-readout') as HTMLSpanElement;
const spawnMenuEl = document.getElementById('spawn-menu') as HTMLDivElement;

const inspectorEl = document.getElementById('inspector') as HTMLElement;

// ---------- Docks & Shared Topbar ----------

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

setupDock(outlinerDock, 'F3', 'outliner-collapsed');
setupDock(browserDock, 'F4', 'browser-collapsed');
setupDock(inspectorDock, 'F1', 'inspector-collapsed');
installDockResizers(undefined, DOCK_SIZES_KEY);

const topbar = mountTopbar('dialogues');
topbar.right.innerHTML = `
  <button id="dg-undo" class="tb-btn" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
  <button id="dg-redo" class="tb-btn" title="Redo (Ctrl+Y / Ctrl+Shift+Z)" disabled>&#8631;</button>
  <span id="dg-status" class="save-pill">Saved</span>
  <button id="dg-save" class="tb-btn" title="Save dialogues and participants (public/data/dialogues.json) (Ctrl+S)">Save</button>
  <button id="dg-discard" class="tb-btn" title="Discard unsaved changes and reload from disk" disabled>Discard</button>`;
const topEl = <T extends HTMLElement>(id: string) => topbar.root.querySelector<T>(`#${id}`)!;
const btnUndo = topEl<HTMLButtonElement>('dg-undo');
const btnRedo = topEl<HTMLButtonElement>('dg-redo');
const statusEl = topEl<HTMLSpanElement>('dg-status');
const btnSave = topEl<HTMLButtonElement>('dg-save');
const btnDiscard = topEl<HTMLButtonElement>('dg-discard');
for (const b of [btnUndo, btnRedo, btnSave, btnDiscard, btnAddNode, btnFit]) {
  b.addEventListener('mousedown', (e) => e.preventDefault());
}

// ---------- Helpers & Validation ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function slugify(name: string, fallback = 'item'): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || fallback;
}

function uniqueId(base: string, existing: { id: string }[]): string {
  const slug = slugify(base);
  let id = slug;
  for (let n = 2; existing.some((x) => x.id === id); n++) id = `${slug}_${n}`;
  return id;
}

function nextNodeId(dlg: DialogueDef): string {
  for (let n = 1; ; n++) {
    const id = `n${n}`;
    if (!dlg.nodes.some((x) => x.id === id)) return id;
  }
}

function nextChoiceId(node: DialogueNodeDef): string {
  for (let n = 1; ; n++) {
    const id = `c${n}`;
    if (!node.choices.some((x) => x.id === id)) return id;
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return parts.slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
}

function dialogueIdProblem(def: DialogueDef): string | null {
  if (!TEXT_STYLE_ID_RE.test(def.id)) return 'Dialogue id may only use letters, digits, - and _.';
  if (dialogues.some((d) => d !== def && d.id === def.id)) return `Dialogue id '${def.id}' is already in use.`;
  return null;
}

function participantIdProblem(def: DialogueParticipantDef): string | null {
  if (!TEXT_STYLE_ID_RE.test(def.id)) return 'Participant id may only use letters, digits, - and _.';
  if (participants.some((p) => p !== def && p.id === def.id)) return `Participant id '${def.id}' is already in use.`;
  return null;
}

function findParticipant(id: string): DialogueParticipantDef | undefined {
  return participants.find((p) => p.id === id);
}

// ---------- Persistence & Undo / Redo ----------

const serialize = () => JSON.stringify({ version: 1, participants, dialogues });
const isDirty = () => serialize() !== savedJson;

interface HistoryEntry {
  json: string;
  dlgIdx: number;
  sel: EditorSelection;
}

const COMMIT_DELAY_MS = 400;
let history: UndoHistory<HistoryEntry> | null = null;
let commitPending = false;
let commitTimer = 0;
let pointerHeld = false;
let dirtyShown = false;

function captureEntry(): HistoryEntry {
  return {
    json: serialize(),
    dlgIdx: activeDialogue ? dialogues.indexOf(activeDialogue) : -1,
    sel: structuredClone(selection),
  };
}

function scheduleCommit(delayMs: number): void {
  window.clearTimeout(commitTimer);
  commitTimer = window.setTimeout(() => {
    if (pointerHeld) return;
    commitEdit();
  }, delayMs);
}

function cancelCommit(): void {
  window.clearTimeout(commitTimer);
  commitPending = false;
}

function flushCommit(): void {
  if (commitPending) commitEdit();
}

function commitEdit(): void {
  window.clearTimeout(commitTimer);
  if (!commitPending || !history) return;
  commitPending = false;
  const entry = captureEntry();
  if (entry.json !== history.present.json) history.push(entry);
  syncToolbar();
}

function applyEntry(entry: HistoryEntry, verb: string): void {
  const parsed = parseDialoguesFile(JSON.parse(entry.json));
  participants = parsed.participants;
  dialogues = parsed.dialogues;
  activeDialogue = dialogues[entry.dlgIdx] ?? dialogues[Math.max(0, Math.min(entry.dlgIdx, dialogues.length - 1))] ?? null;
  selection = validateSelection(entry.sel);
  closeSpawnMenu();
  renderAll(true);
  const dirty = isDirty();
  setDirty(dirty, `${verb} · ${dirty ? 'Unsaved *' : 'Saved'}`);
}

function undo(): void {
  if (!history) return;
  flushCommit();
  const entry = history.undo();
  if (entry) applyEntry(entry, 'Undo');
}

function redo(): void {
  if (!history || commitPending) return;
  const entry = history.redo();
  if (entry) applyEntry(entry, 'Redo');
}

window.addEventListener('pointerdown', () => { pointerHeld = true; }, { capture: true });
const releasePointer = () => {
  pointerHeld = false;
  if (commitPending) scheduleCommit(0);
};
window.addEventListener('pointerup', releasePointer, { capture: true });
window.addEventListener('pointercancel', releasePointer, { capture: true });
window.addEventListener('blur', releasePointer);

function setDirty(dirty: boolean, msg?: string): void {
  dirtyShown = dirty;
  btnSave.classList.toggle('dirty', dirty);
  statusEl.textContent = msg ?? (dirty ? 'Unsaved *' : 'Saved');
  syncToolbar();
}

function syncToolbar(): void {
  btnSave.disabled = saving;
  btnDiscard.disabled = saving || !dirtyShown;
  btnDlgDup.disabled = !activeDialogue;
  btnDlgDel.disabled = !activeDialogue;
  const selPart = selection.kind === 'participant' ? findParticipant(selection.participantId) : undefined;
  btnPartDup.disabled = !selPart;
  btnPartDel.disabled = !selPart;
  btnAddNode.disabled = !activeDialogue;
  btnFit.disabled = !activeDialogue || activeDialogue.nodes.length === 0;

  const h = history;
  btnUndo.disabled = !h || (!h.canUndo && !commitPending);
  btnRedo.disabled = !h || !h.canRedo || commitPending;
  btnUndo.title = `Undo (Ctrl+Z)${h ? ` · ${h.undoCount + (commitPending ? 1 : 0)} steps` : ''}`;
  btnRedo.title = `Redo (Ctrl+Y / Ctrl+Shift+Z)${h ? ` · ${h.redoCount} steps` : ''}`;
}

function edited(): void {
  commitPending = true;
  scheduleCommit(COMMIT_DELAY_MS);
  const dirty = isDirty();
  if (dirty !== dirtyShown || statusEl.textContent !== (dirty ? 'Unsaved *' : 'Saved')) setDirty(dirty);
  else syncToolbar();
}

async function loadAll(): Promise<void> {
  const [dlgResp, stylesResp] = await Promise.all([
    fetch('/__api/dialogues'),
    fetch('/__api/text-styles').catch(() => fetch('/data/textStyles.json')),
  ]);
  if (!dlgResp.ok) throw new Error(`GET /__api/dialogues failed (HTTP ${dlgResp.status}).`);
  const parsed = parseDialoguesFile(await dlgResp.json());
  participants = parsed.participants;
  dialogues = parsed.dialogues;
  savedJson = serialize();

  if (stylesResp.ok) {
    textStyles = parseTextStylesFile(await stylesResp.json());
  }

  const wantedId = activeDialogue?.id ?? localStorage.getItem(SELECTED_DLG_KEY);
  activeDialogue = dialogues.find((d) => d.id === wantedId) ?? dialogues[0] ?? null;
  if (activeDialogue) localStorage.setItem(SELECTED_DLG_KEY, activeDialogue.id);
  selection = activeDialogue?.entryNodeId
    ? { kind: 'node', nodeId: activeDialogue.entryNodeId }
    : { kind: 'dialogue' };

  cancelCommit();
  history = new UndoHistory(captureEntry());
  setDirty(false);
  renderAll(true);
  requestAnimationFrame(() => fitGraphToView());
}

async function save(): Promise<void> {
  if (saving) return;
  flushCommit();
  const badDlg = dialogues.map(dialogueIdProblem).find((p) => p);
  if (badDlg) {
    statusEl.textContent = `Not saved: ${badDlg}`;
    return;
  }
  const badPart = participants.map(participantIdProblem).find((p) => p);
  if (badPart) {
    statusEl.textContent = `Not saved: ${badPart}`;
    return;
  }
  saving = true;
  syncToolbar();
  try {
    const body = serialize();
    const resp = await fetch('/__api/dialogues', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const result = await resp.json().catch(() => ({}));
    if (!resp.ok || !result.ok) throw new Error(result.error ?? `HTTP ${resp.status}`);
    savedJson = body;
    setDirty(false, 'Saved dialogues.json');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Save failed: ${msg}`;
    reportError('Dialogues save', msg);
  } finally {
    saving = false;
    syncToolbar();
  }
}

async function discard(): Promise<void> {
  flushCommit();
  if (!isDirty()) return;
  if (!window.confirm('Discard unsaved changes to dialogues and participants and reload from disk?')) return;
  try {
    await loadAll();
  } catch (err) {
    reportError('Dialogues load', err instanceof Error ? err.message : String(err));
  }
}

async function ensureCatalogPortraits(): Promise<void> {
  if (catalogPortraits || catalogLoading) return;
  catalogLoading = true;
  try {
    const resp = await fetch('/library/catalog.json');
    if (!resp.ok) return;
    const data = (await resp.json()) as { items?: { name?: string; url?: string; category?: string; type?: string }[] };
    const items = Array.isArray(data.items) ? data.items : [];
    catalogPortraits = items
      .filter((it) => it.type === 'image' && typeof it.url === 'string')
      .map((it) => {
        const url = it.url!;
        const name = it.name ?? url;
        const isFaceset = /face|portrait|avatar/i.test(url);
        return { name, url, category: it.category ?? '', isFaceset };
      })
      .sort((a, b) => Number(b.isFaceset) - Number(a.isFaceset) || a.name.localeCompare(b.name));
    if (selection.kind === 'participant' && portraitPickerOpen) renderInspector();
  } catch {
    // Catalog is optional
  } finally {
    catalogLoading = false;
  }
}

// ---------- Selection ----------

function validateSelection(sel: EditorSelection): EditorSelection {
  if (sel.kind === 'participant') {
    return findParticipant(sel.participantId) ? sel : { kind: 'dialogue' };
  }
  if (sel.kind === 'node') {
    return activeDialogue?.nodes.some((n) => n.id === sel.nodeId) ? sel : { kind: 'dialogue' };
  }
  return { kind: 'dialogue' };
}

function select(next: EditorSelection): void {
  selection = validateSelection(next);
  renderDialogueList();
  renderParticipantGrid();
  renderCastBar();
  updateNodeSelectionClasses();
  renderInspector();
  syncToolbar();
}

function selectDialogue(dlg: DialogueDef | null): void {
  const changed = activeDialogue !== dlg;
  activeDialogue = dlg;
  if (dlg) localStorage.setItem(SELECTED_DLG_KEY, dlg.id);
  closeSpawnMenu();
  selection = { kind: 'dialogue' };
  renderAll(true);
  if (changed && dlg && dlg.nodes.length > 0) {
    requestAnimationFrame(() => fitGraphToView());
  }
}

// ---------- Left Dock: Dialogues List ----------

dlgFilterEl.addEventListener('input', () => {
  dlgFilter = dlgFilterEl.value.trim().toLowerCase();
  renderDialogueList();
});

function renderDialogueList(): void {
  dlgCountEl.textContent = String(dialogues.length);
  dlgListEl.replaceChildren();
  if (dialogues.length === 0) {
    dlgListEl.append(el('div', 'empty', 'No dialogues yet. Use + Add.'));
    return;
  }
  let shown = 0;
  for (const dlg of dialogues) {
    if (dlgFilter && !dlg.name.toLowerCase().includes(dlgFilter) && !dlg.id.toLowerCase().includes(dlgFilter)) {
      continue;
    }
    shown++;
    const row = el('div', `ol-row${dlg === activeDialogue ? ' active' : ''}${dialogueIdProblem(dlg) ? ' invalid' : ''}`);
    row.title = `${dlg.name} (${dlg.id}) · ${dlg.nodes.length} nodes`;
    row.append(
      el('span', 'ol-name', dlg.name || '(unnamed)'),
      el('span', 'ol-meta', `${dlg.nodes.length}n`),
    );
    row.addEventListener('click', () => {
      if (activeDialogue !== dlg) selectDialogue(dlg);
      else select({ kind: 'dialogue' });
    });
    dlgListEl.append(row);
  }
  if (shown === 0) dlgListEl.append(el('div', 'empty', 'No matching dialogues.'));

  const key = activeDialogue ? `${dialogues.indexOf(activeDialogue)}:${activeDialogue.id}` : '';
  if (key !== lastDlgSelKey) {
    lastDlgSelKey = key;
    dlgListEl.querySelector('.ol-row.active')?.scrollIntoView({ block: 'nearest' });
  }
}

btnDlgAdd.addEventListener('click', () => {
  const id = uniqueId('dialogue', dialogues);
  const dlg = createDefaultDialogue(id, `Dialogue_${dialogues.length + 1}`);
  dialogues.push(dlg);
  selectDialogue(dlg);
  edited();
});

btnDlgDup.addEventListener('click', () => {
  if (!activeDialogue) return;
  const copy = structuredClone(activeDialogue);
  copy.name = `${activeDialogue.name}_copy`;
  copy.id = uniqueId(`${activeDialogue.id}_copy`, dialogues);
  dialogues.splice(dialogues.indexOf(activeDialogue) + 1, 0, copy);
  selectDialogue(copy);
  edited();
});

btnDlgDel.addEventListener('click', () => {
  if (!activeDialogue) return;
  if (activeDialogue.nodes.length > 1 && !window.confirm(`Delete dialogue "${activeDialogue.name}"?`)) return;
  const idx = dialogues.indexOf(activeDialogue);
  dialogues.splice(idx, 1);
  selectDialogue(dialogues[Math.min(idx, dialogues.length - 1)] ?? null);
  edited();
});

// ---------- Bottom Dock: Participants Explorer ----------

partFilterEl.addEventListener('input', () => {
  partFilter = partFilterEl.value.trim().toLowerCase();
  renderParticipantGrid();
});

function createAvatarContent(part: DialogueParticipantDef | undefined, emptyCls: string): HTMLElement {
  if (part?.portrait) {
    const img = document.createElement('img');
    img.src = part.portrait;
    img.alt = part.name;
    return img;
  }
  return el('span', emptyCls, part ? initials(part.name) : '?');
}

function wireParticipantDragSource(elem: HTMLElement, participantId: string): void {
  elem.draggable = true;
  elem.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(DRAG_PARTICIPANT, participantId);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
  });
}

function renderParticipantGrid(): void {
  partCountEl.textContent = String(participants.length);
  partGridEl.replaceChildren();
  if (participants.length === 0) {
    partGridEl.append(el('div', 'empty', 'No participants yet. Use + Add.'));
    return;
  }
  const selPartId = selection.kind === 'participant' ? selection.participantId : '';
  for (const part of participants) {
    if (partFilter && !part.name.toLowerCase().includes(partFilter) && !part.id.toLowerCase().includes(partFilter)) {
      continue;
    }
    const tile = el('div', `eb-tile${part.id === selPartId ? ' active' : ''}${participantIdProblem(part) ? ' invalid' : ''}`);
    tile.title = `${part.name} (${part.id})\nClick: inspect & edit · Drag onto a dialogue node to assign speaker`;
    const thumb = el('div', 'eb-thumb');
    thumb.append(createAvatarContent(part, 'eb-thumb-empty'));
    const name = el('div', 'eb-name', part.name || '(unnamed)');
    tile.append(thumb, name);
    wireParticipantDragSource(tile, part.id);
    tile.addEventListener('click', () => select({ kind: 'participant', participantId: part.id }));
    partGridEl.append(tile);
  }
}

btnPartAdd.addEventListener('click', () => {
  const id = uniqueId('npc', participants);
  const part = createDefaultParticipant(id, `NPC ${participants.length + 1}`);
  participants.push(part);
  select({ kind: 'participant', participantId: part.id });
  edited();
});

btnPartDup.addEventListener('click', () => {
  if (selection.kind !== 'participant') return;
  const src = findParticipant(selection.participantId);
  if (!src) return;
  const copy = structuredClone(src);
  copy.name = `${src.name} copy`;
  copy.id = uniqueId(`${src.id}_copy`, participants);
  participants.splice(participants.indexOf(src) + 1, 0, copy);
  select({ kind: 'participant', participantId: copy.id });
  edited();
});

function deleteParticipant(part: DialogueParticipantDef): void {
  const usedCount = dialogues.reduce(
    (acc, d) => acc + d.nodes.filter((n) => n.speakerId === part.id).length,
    0,
  );
  if (usedCount > 0 && !window.confirm(`"${part.name}" is assigned to ${usedCount} node(s). Remove anyway?`)) {
    return;
  }
  const idx = participants.indexOf(part);
  if (idx >= 0) participants.splice(idx, 1);
  for (const d of dialogues) {
    d.participants = d.participants.filter((id) => id !== part.id);
    for (const n of d.nodes) {
      if (n.speakerId === part.id) n.speakerId = '';
    }
  }
  select({ kind: 'dialogue' });
  renderAll(true);
  edited();
}

btnPartDel.addEventListener('click', () => {
  if (selection.kind !== 'participant') return;
  const part = findParticipant(selection.participantId);
  if (part) deleteParticipant(part);
});

// ---------- Auxiliary Top Bar: Active Dialogue Cast ----------

function renderCastBar(): void {
  castListEl.replaceChildren();
  if (!activeDialogue) {
    castListEl.append(el('span', 'cast-empty', 'Select or create a dialogue'));
    return;
  }
  const validSet = new Set(participants.map((p) => p.id));
  const castIds = getDialogueCastIds(activeDialogue, validSet);
  if (castIds.length === 0) {
    castListEl.append(el('span', 'cast-empty', 'Drag participants onto a node (or here) to build the cast'));
    return;
  }
  const selPartId = selection.kind === 'participant' ? selection.participantId : '';
  const usedInNodes = new Set(activeDialogue.nodes.map((n) => n.speakerId).filter(Boolean));

  for (const id of castIds) {
    const part = findParticipant(id);
    if (!part) continue;
    const chip = el('div', `cast-chip${part.id === selPartId ? ' active' : ''}`);
    chip.title = `${part.name} (${part.id})\nDrag onto any node to set speaker · Click to inspect`;
    const av = el('div', 'cast-avatar');
    av.append(createAvatarContent(part, 'cast-avatar-fallback'));
    const label = el('span', undefined, part.name || part.id);
    chip.append(av, label);

    // If pinned manually and not yet used in any node, offer an unpin × button
    if (!usedInNodes.has(part.id) && activeDialogue.participants.includes(part.id)) {
      const unpin = el('span', 'dock-hint', '×');
      unpin.title = 'Unpin from dialogue';
      unpin.style.paddingLeft = '2px';
      unpin.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!activeDialogue) return;
        activeDialogue.participants = activeDialogue.participants.filter((p) => p !== part.id);
        renderCastBar();
        edited();
      });
      chip.append(unpin);
    }

    wireParticipantDragSource(chip, part.id);
    chip.addEventListener('click', () => select({ kind: 'participant', participantId: part.id }));
    castListEl.append(chip);
  }
}

castBarEl.addEventListener('dragover', (e) => {
  if (!activeDialogue || !e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  castBarEl.classList.add('drop-hover');
});
castBarEl.addEventListener('dragleave', () => castBarEl.classList.remove('drop-hover'));
castBarEl.addEventListener('drop', (e) => {
  castBarEl.classList.remove('drop-hover');
  const partId = e.dataTransfer?.getData(DRAG_PARTICIPANT);
  if (!partId || !activeDialogue || !findParticipant(partId)) return;
  e.preventDefault();
  if (!activeDialogue.participants.includes(partId)) {
    activeDialogue.participants.push(partId);
    renderCastBar();
    if (selection.kind === 'dialogue') renderInspector();
    edited();
  }
});

// ---------- Center Stage: Pan, Zoom, Nodes & Wires ----------

function applyWorldTransform(): void {
  worldEl.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  const step = 24 * zoom;
  stageEl.style.backgroundSize = `${step}px ${step}px`;
  stageEl.style.backgroundPosition = `${panX}px ${panY}px`;
  zoomReadoutEl.textContent = `${Math.round(zoom * 100)}%`;
}

function screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
  const rect = stageEl.getBoundingClientRect();
  return {
    x: (clientX - rect.left - panX) / zoom,
    y: (clientY - rect.top - panY) / zoom,
  };
}

function getUnobstructedStageRect(): { left: number; top: number; width: number; height: number } {
  const sr = stageEl.getBoundingClientRect();
  let left = 0;
  let right = sr.width;
  let top = castBarEl.getBoundingClientRect().bottom - sr.top + 8;
  let bottom = sr.height;

  if (!outlinerDock.classList.contains('collapsed')) {
    left = Math.max(left, outlinerDock.getBoundingClientRect().right - sr.left);
  }
  if (!inspectorDock.classList.contains('collapsed')) {
    right = Math.min(right, inspectorDock.getBoundingClientRect().left - sr.left);
  }
  if (!browserDock.classList.contains('collapsed')) {
    bottom = Math.min(bottom, browserDock.getBoundingClientRect().top - sr.top);
  }
  top = Math.max(0, top);
  return { left, top, width: Math.max(80, right - left), height: Math.max(80, bottom - top) };
}

function fitGraphToView(): void {
  if (!activeDialogue || activeDialogue.nodes.length === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of activeDialogue.nodes) {
    const elNode = nodesEl.querySelector<HTMLElement>(`[data-node-id="${n.id}"]`);
    const w = elNode ? elNode.offsetWidth : 250;
    const h = elNode ? elNode.offsetHeight : 110;
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + h);
  }

  const vp = getUnobstructedStageRect();
  const pad = 48;
  const graphW = Math.max(120, maxX - minX);
  const graphH = Math.max(80, maxY - minY);
  zoom = Math.min(1.15, Math.max(0.35, Math.min((vp.width - pad * 2) / graphW, (vp.height - pad * 2) / graphH)));
  panX = Math.round(vp.left + (vp.width - graphW * zoom) * 0.5 - minX * zoom);
  panY = Math.round(vp.top + (vp.height - graphH * zoom) * 0.5 - minY * zoom);
  applyWorldTransform();
  renderWires();
}

btnFit.addEventListener('click', fitGraphToView);

btnAddNode.addEventListener('click', (e) => {
  if (!activeDialogue) return;
  const vp = getUnobstructedStageRect();
  const sr = stageEl.getBoundingClientRect();
  const centerClientX = sr.left + vp.left + vp.width * 0.5;
  const centerClientY = sr.top + vp.top + vp.height * 0.5;
  const wPos = screenToWorld(centerClientX, centerClientY);
  const btnRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  openSpawnMenu(btnRect.left, btnRect.bottom + 6, {
    sourceNodeId: null,
    slotKey: null,
    worldX: wPos.x - 120,
    worldY: wPos.y - 45,
  });
});

// Pan & Zoom on #graph-stage
stageEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  closeSpawnMenu();
  const rect = stageEl.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const wx = (mx - panX) / zoom;
  const wy = (my - panY) / zoom;
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  zoom = Math.min(2.2, Math.max(0.3, zoom * factor));
  panX = mx - wx * zoom;
  panY = my - wy * zoom;
  applyWorldTransform();
  renderWires();
}, { passive: false });

stageEl.addEventListener('pointerdown', (e) => {
  const onBackground = e.target === stageEl || e.target === worldEl || e.target === nodesEl;
  const middle = e.button === 1;
  const leftPan = e.button === 0 && (onBackground || spaceHeld);
  if (!middle && !leftPan) return;

  closeSpawnMenu();
  e.preventDefault();
  stageEl.setPointerCapture(e.pointerId);
  stageEl.classList.add('panning');
  const startX = e.clientX;
  const startY = e.clientY;
  const basePanX = panX;
  const basePanY = panY;
  let moved = false;

  const onMove = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
    panX = basePanX + dx;
    panY = basePanY + dy;
    applyWorldTransform();
  };
  const onUp = () => {
    stageEl.classList.remove('panning');
    stageEl.removeEventListener('pointermove', onMove);
    stageEl.removeEventListener('pointerup', onUp);
    stageEl.removeEventListener('pointercancel', onUp);
    if (!moved && e.button === 0 && onBackground) {
      select({ kind: 'dialogue' });
    }
  };
  stageEl.addEventListener('pointermove', onMove);
  stageEl.addEventListener('pointerup', onUp);
  stageEl.addEventListener('pointercancel', onUp);
});

// Drop participant on empty canvas -> creates a Dialogue node assigned to that speaker
stageEl.addEventListener('dragover', (e) => {
  if (!activeDialogue || !e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
stageEl.addEventListener('drop', (e) => {
  if ((e.target as HTMLElement).closest('.dlg-node')) return;
  const partId = e.dataTransfer?.getData(DRAG_PARTICIPANT);
  if (!partId || !activeDialogue || !findParticipant(partId)) return;
  e.preventDefault();
  const wPos = screenToWorld(e.clientX, e.clientY);
  const node = createDialogueNode('line', nextNodeId(activeDialogue), wPos.x - 120, wPos.y - 36);
  node.speakerId = partId;
  activeDialogue.nodes.push(node);
  if (!activeDialogue.entryNodeId) activeDialogue.entryNodeId = node.id;
  renderGraph();
  renderCastBar();
  renderDialogueList();
  select({ kind: 'node', nodeId: node.id });
  edited();
});

// ---------- Node Cards & Sockets ----------

function setSocketTarget(node: DialogueNodeDef, slotKey: string, targetId: string | null): void {
  if (slotKey === 'next') {
    node.next = targetId;
  } else {
    const ch = node.choices.find((c) => c.id === slotKey);
    if (ch) ch.next = targetId;
  }
}

function getSocketTarget(node: DialogueNodeDef, slotKey: string): string | null {
  if (slotKey === 'next') return node.next;
  return node.choices.find((c) => c.id === slotKey)?.next ?? null;
}

function socketCenterWorld(sockEl: HTMLElement): { x: number; y: number } {
  const sr = stageEl.getBoundingClientRect();
  const r = sockEl.getBoundingClientRect();
  return {
    x: (r.left + r.width * 0.5 - sr.left - panX) / zoom,
    y: (r.top + r.height * 0.5 - sr.top - panY) / zoom,
  };
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function updateNodeSelectionClasses(): void {
  const selNodeId = selection.kind === 'node' ? selection.nodeId : '';
  nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
    card.classList.toggle('selected', card.dataset.nodeId === selNodeId);
  });
}

function renderGraph(): void {
  nodesEl.replaceChildren();
  wiresSvg.replaceChildren();
  if (!activeDialogue) return;

  const selNodeId = selection.kind === 'node' ? selection.nodeId : '';

  for (const node of activeDialogue.nodes) {
    const card = el('div', `dlg-node type-${node.type}${node.id === selNodeId ? ' selected' : ''}`);
    card.dataset.nodeId = node.id;
    card.style.left = `${node.x}px`;
    card.style.top = `${node.y}px`;

    // Left Input Socket
    const inSock = el('div', 'node-socket in');
    inSock.dataset.inNode = node.id;
    inSock.title = `Input (${node.id})`;
    card.append(inSock);

    // Header
    const head = el('div', 'node-head');
    const part = node.speakerId ? findParticipant(node.speakerId) : undefined;
    const portrait = el('div', 'node-portrait');
    portrait.append(createAvatarContent(part, 'node-portrait-empty'));

    const headText = el('div', 'node-head-text');
    const speakerEl = el(
      'div',
      `node-speaker${part ? '' : ' unassigned'}`,
      part ? part.name || part.id : 'Drop participant...',
    );
    const sub = el('div', 'node-sub');
    sub.append(el('span', undefined, `#${node.id}`));
    if (node.textStyle && node.textStyle !== DEFAULT_DIALOGUE_TEXT_STYLE) {
      sub.append(el('span', undefined, `· ${node.textStyle}`));
    }
    headText.append(speakerEl, sub);
    head.append(portrait, headText);

    if (activeDialogue.entryNodeId === node.id) {
      head.append(el('span', 'node-badge start', 'START'));
    }
    if (node.type === 'choice') {
      head.append(el('span', 'node-badge choice', 'DECISION'));
    }
    card.append(head);

    // Body + Output Socket(s)
    if (node.type === 'line') {
      const hasText = node.text.trim().length > 0;
      const body = el('div', `node-body${hasText ? '' : ' empty-text'}`, hasText ? node.text : 'Empty dialogue line...');
      const outSock = el('div', `node-socket out${node.next ? ' connected' : ' end'}`);
      outSock.dataset.outNode = node.id;
      outSock.dataset.outSlot = 'next';
      outSock.title = 'Drag to connect or create next node';
      wireOutputSocketDrag(outSock, node, 'next');
      body.append(outSock);
      card.append(body);
    } else if (node.type === 'choice') {
      if (node.text.trim()) {
        card.append(el('div', 'node-prompt', node.text));
      }
      const choicesWrap = el('div', 'node-choices');
      node.choices.forEach((ch, idx) => {
        const row = el('div', 'node-choice-row');
        row.append(
          el('span', 'node-choice-idx', `${idx + 1}.`),
          el('span', 'node-choice-txt', ch.text || '(empty choice)'),
        );
        const outSock = el('div', `node-socket out${ch.next ? ' connected' : ' end'}`);
        outSock.dataset.outNode = node.id;
        outSock.dataset.outSlot = ch.id;
        outSock.title = `Choice ${idx + 1}: drag to connect or create node`;
        wireOutputSocketDrag(outSock, node, ch.id);
        row.append(outSock);
        choicesWrap.append(row);
      });
      card.append(choicesWrap);
    }

    // Dragging a participant onto this node assigns speakerId
    card.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      card.classList.add('drop-hover');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-hover'));
    card.addEventListener('drop', (e) => {
      card.classList.remove('drop-hover');
      const partId = e.dataTransfer?.getData(DRAG_PARTICIPANT);
      if (!partId || !findParticipant(partId)) return;
      e.preventDefault();
      e.stopPropagation();
      node.speakerId = partId;
      renderGraph();
      renderCastBar();
      select({ kind: 'node', nodeId: node.id });
      edited();
    });

    // Dragging the node card to reposition it
    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || spaceHeld) return;
      if ((e.target as HTMLElement).classList.contains('node-socket')) return;
      closeSpawnMenu();
      e.stopPropagation();
      e.preventDefault();
      card.setPointerCapture(e.pointerId);

      if (selection.kind !== 'node' || selection.nodeId !== node.id) {
        select({ kind: 'node', nodeId: node.id });
      }

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startNodeX = node.x;
      const startNodeY = node.y;

      const onMove = (ev: PointerEvent) => {
        let nx = startNodeX + (ev.clientX - startClientX) / zoom;
        let ny = startNodeY + (ev.clientY - startClientY) / zoom;
        if (ev.shiftKey) {
          nx = Math.round(nx / 16) * 16;
          ny = Math.round(ny / 16) * 16;
        } else {
          nx = Math.round(nx);
          ny = Math.round(ny);
        }
        if (nx === node.x && ny === node.y) return;
        node.x = nx;
        node.y = ny;
        card.style.left = `${nx}px`;
        card.style.top = `${ny}px`;
        renderWires();
        edited();
      };
      const onUp = () => {
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerup', onUp);
        card.removeEventListener('pointercancel', onUp);
      };
      card.addEventListener('pointermove', onMove);
      card.addEventListener('pointerup', onUp);
      card.addEventListener('pointercancel', onUp);
    });

    nodesEl.append(card);
  }

  renderWires();
}

function renderWires(): void {
  wiresSvg.replaceChildren();
  if (!activeDialogue) return;

  // Mark connected input sockets
  const connectedInputs = new Set<string>();
  for (const node of activeDialogue.nodes) {
    if (node.type === 'line' && node.next) connectedInputs.add(node.next);
    if (node.type === 'choice') {
      for (const ch of node.choices) {
        if (ch.next) connectedInputs.add(ch.next);
      }
    }
  }
  nodesEl.querySelectorAll<HTMLElement>('.node-socket.in').forEach((s) => {
    s.classList.toggle('connected', connectedInputs.has(s.dataset.inNode ?? ''));
  });

  const drawConnection = (srcNode: DialogueNodeDef, slotKey: string, targetId: string) => {
    const outEl = nodesEl.querySelector<HTMLElement>(`.node-socket.out[data-out-node="${srcNode.id}"][data-out-slot="${slotKey}"]`);
    const inEl = nodesEl.querySelector<HTMLElement>(`.node-socket.in[data-in-node="${targetId}"]`);
    if (!outEl || !inEl) return;
    const p1 = socketCenterWorld(outEl);
    const p2 = socketCenterWorld(inEl);
    const d = bezierPath(p1.x, p1.y, p2.x, p2.y);

    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'wire-group');

    const vis = document.createElementNS(SVG_NS, 'path');
    vis.setAttribute('class', 'wire-path');
    vis.setAttribute('d', d);

    const hit = document.createElementNS(SVG_NS, 'path');
    hit.setAttribute('class', 'wire-hit');
    hit.setAttribute('d', d);
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = 'Click wire to disconnect';
    hit.appendChild(title);
    hit.addEventListener('click', (e) => {
      e.stopPropagation();
      setSocketTarget(srcNode, slotKey, null);
      renderGraph();
      if (selection.kind === 'node' && selection.nodeId === srcNode.id) renderInspector();
      edited();
    });

    g.append(vis, hit);
    wiresSvg.appendChild(g);
  };

  for (const node of activeDialogue.nodes) {
    if (node.type === 'line' && node.next) {
      drawConnection(node, 'next', node.next);
    } else if (node.type === 'choice') {
      for (const ch of node.choices) {
        if (ch.next) drawConnection(node, ch.id, ch.next);
      }
    }
  }

  // Keep draft wire visible while the spawn menu is open
  if (pendingSpawn && pendingSpawn.startWorldX !== undefined && pendingSpawn.startWorldY !== undefined) {
    const draft = document.createElementNS(SVG_NS, 'path');
    draft.setAttribute('class', 'wire-draft');
    draft.setAttribute('d', bezierPath(pendingSpawn.startWorldX, pendingSpawn.startWorldY, pendingSpawn.worldX, pendingSpawn.worldY));
    wiresSvg.appendChild(draft);
  }
}

// Pulling from an output socket ● ("la bolita")
function wireOutputSocketDrag(sockEl: HTMLElement, sourceNode: DialogueNodeDef, slotKey: string): void {
  sockEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !activeDialogue) return;
    closeSpawnMenu();
    e.stopPropagation();
    e.preventDefault();
    sockEl.setPointerCapture(e.pointerId);

    const start = socketCenterWorld(sockEl);
    const draft = document.createElementNS(SVG_NS, 'path');
    draft.setAttribute('class', 'wire-draft');
    wiresSvg.appendChild(draft);

    let snapTargetNodeId: string | null = null;
    const clearSnapHighlight = () => {
      nodesEl.querySelectorAll('.dlg-node.snap-target').forEach((n) => n.classList.remove('snap-target'));
    };

    const onMove = (ev: PointerEvent) => {
      clearSnapHighlight();
      snapTargetNodeId = null;
      let end = screenToWorld(ev.clientX, ev.clientY);

      const under = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const targetCard = under?.closest<HTMLElement>('.dlg-node');
      if (targetCard && targetCard.dataset.nodeId && targetCard.dataset.nodeId !== sourceNode.id) {
        snapTargetNodeId = targetCard.dataset.nodeId;
        targetCard.classList.add('snap-target');
        const targetIn = targetCard.querySelector<HTMLElement>('.node-socket.in');
        if (targetIn) end = socketCenterWorld(targetIn);
      }
      draft.setAttribute('d', bezierPath(start.x, start.y, end.x, end.y));
    };

    const onUp = (ev: PointerEvent) => {
      clearSnapHighlight();
      sockEl.removeEventListener('pointermove', onMove);
      sockEl.removeEventListener('pointerup', onUp);
      sockEl.removeEventListener('pointercancel', onUp);
      draft.remove();

      if (snapTargetNodeId) {
        setSocketTarget(sourceNode, slotKey, snapTargetNodeId);
        renderGraph();
        if (selection.kind === 'node' && selection.nodeId === sourceNode.id) renderInspector();
        edited();
        return;
      }

      // Released on empty space -> open floating Create Node menu at cursor
      const dropWorld = screenToWorld(ev.clientX, ev.clientY);
      openSpawnMenu(ev.clientX, ev.clientY, {
        sourceNodeId: sourceNode.id,
        slotKey,
        worldX: dropWorld.x,
        worldY: dropWorld.y,
        startWorldX: start.x,
        startWorldY: start.y,
      });
    };

    sockEl.addEventListener('pointermove', onMove);
    sockEl.addEventListener('pointerup', onUp);
    sockEl.addEventListener('pointercancel', onUp);
  });
}

// ---------- Floating Spawn Menu ----------

function openSpawnMenu(clientX: number, clientY: number, ctx: PendingSpawn): void {
  if (!activeDialogue) return;
  pendingSpawn = ctx;
  renderWires();

  spawnMenuEl.replaceChildren();
  spawnMenuEl.append(el('div', 'spawn-head', ctx.sourceNodeId ? 'Connect to new...' : 'Create node...'));

  for (const spec of DIALOGUE_NODE_SPECS) {
    const btn = el('button', 'spawn-item');
    btn.append(
      el('span', 'spawn-item-title', spec.label),
      el('span', 'spawn-item-desc', spec.description),
    );
    btn.addEventListener('click', () => spawnNodeFromMenu(spec.type));
    spawnMenuEl.append(btn);
  }

  if (ctx.sourceNodeId && ctx.slotKey) {
    const srcNode = activeDialogue.nodes.find((n) => n.id === ctx.sourceNodeId);
    if (srcNode && getSocketTarget(srcNode, ctx.slotKey)) {
      const disc = el('button', 'spawn-item danger');
      disc.append(
        el('span', 'spawn-item-title', 'Disconnect'),
        el('span', 'spawn-item-desc', 'Remove existing connection'),
      );
      disc.addEventListener('click', () => {
        setSocketTarget(srcNode, ctx.slotKey!, null);
        closeSpawnMenu();
        renderGraph();
        if (selection.kind === 'node' && selection.nodeId === srcNode.id) renderInspector();
        edited();
      });
      spawnMenuEl.append(disc);
    }
  }

  spawnMenuEl.classList.remove('hidden');
  const mw = spawnMenuEl.offsetWidth || 200;
  const mh = spawnMenuEl.offsetHeight || 160;
  spawnMenuEl.style.left = `${Math.min(window.innerWidth - mw - 8, Math.max(8, clientX))}px`;
  spawnMenuEl.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(48, clientY))}px`;
}

function closeSpawnMenu(): void {
  if (!pendingSpawn && spawnMenuEl.classList.contains('hidden')) return;
  pendingSpawn = null;
  spawnMenuEl.classList.add('hidden');
  renderWires();
}

function spawnNodeFromMenu(type: DialogueNodeType): void {
  if (!activeDialogue || !pendingSpawn) return;
  const ctx = pendingSpawn;
  const node = createDialogueNode(type, nextNodeId(activeDialogue), ctx.worldX, ctx.worldY - 18);
  activeDialogue.nodes.push(node);
  if (!activeDialogue.entryNodeId) activeDialogue.entryNodeId = node.id;

  if (ctx.sourceNodeId && ctx.slotKey) {
    const src = activeDialogue.nodes.find((n) => n.id === ctx.sourceNodeId);
    if (src) setSocketTarget(src, ctx.slotKey, node.id);
  }

  pendingSpawn = null;
  spawnMenuEl.classList.add('hidden');
  renderGraph();
  renderDialogueList();
  select({ kind: 'node', nodeId: node.id });
  edited();

  // Convenience: focus text box immediately when spawning a new Dialogue line
  if (type === 'line') {
    inspectorEl.querySelector<HTMLTextAreaElement>('[data-node-text]')?.focus();
  }
}

window.addEventListener('pointerdown', (e) => {
  if (!spawnMenuEl.classList.contains('hidden') && !spawnMenuEl.contains(e.target as Node)) {
    closeSpawnMenu();
  }
});

// ---------- Node Operations ----------

function deleteNode(node: DialogueNodeDef): void {
  if (!activeDialogue) return;
  const idx = activeDialogue.nodes.indexOf(node);
  if (idx < 0) return;
  activeDialogue.nodes.splice(idx, 1);

  for (const other of activeDialogue.nodes) {
    if (other.next === node.id) other.next = null;
    for (const ch of other.choices) {
      if (ch.next === node.id) ch.next = null;
    }
  }
  if (activeDialogue.entryNodeId === node.id) {
    const sorted = [...activeDialogue.nodes].sort((a, b) => a.x - b.x);
    activeDialogue.entryNodeId = sorted[0]?.id ?? null;
  }

  renderGraph();
  renderCastBar();
  renderDialogueList();
  select({ kind: 'dialogue' });
  edited();
}

function duplicateNode(node: DialogueNodeDef): void {
  if (!activeDialogue) return;
  const copy = structuredClone(node);
  copy.id = nextNodeId(activeDialogue);
  copy.x += 36;
  copy.y += 36;
  copy.next = null;
  for (const ch of copy.choices) ch.next = null;
  activeDialogue.nodes.push(copy);
  renderGraph();
  renderDialogueList();
  select({ kind: 'node', nodeId: copy.id });
  edited();
}

// ---------- Right Dock: Context-Sensitive Inspector ----------

function makeSection(title: string, actionEl?: HTMLElement): HTMLDivElement {
  const sec = el('div', 'sec');
  const head = el('div', 'sec-head');
  head.append(el('span', 'sec-title', title));
  if (actionEl) head.append(actionEl);
  const body = el('div', undefined);
  body.style.display = 'flex';
  body.style.flexDirection = 'column';
  body.style.gap = '7px';
  sec.append(head, body);
  inspectorEl.append(sec);
  return body;
}

function makeRow(parent: HTMLElement, label: string): HTMLDivElement {
  const r = el('div', 'row');
  r.append(el('span', 'lbl', label));
  parent.append(r);
  return r;
}

function renderInspector(): void {
  inspectorEl.replaceChildren();
  const sel = selection;

  if (sel.kind === 'participant') {
    const part = findParticipant(sel.participantId);
    if (part) {
      renderParticipantInspector(part);
      return;
    }
  }

  if (!activeDialogue) {
    const body = makeSection('Inspector');
    body.append(el('div', 'note', 'Select a dialogue on the left or a participant below.'));
    return;
  }

  if (sel.kind === 'node') {
    const node = activeDialogue.nodes.find((n) => n.id === sel.nodeId);
    if (node) {
      renderNodeInspector(activeDialogue, node);
      return;
    }
  }

  renderDialogueInspector(activeDialogue);
}

function renderDialogueInspector(dlg: DialogueDef): void {
  const general = makeSection('Dialogue');

  const nameInput = el('input');
  nameInput.type = 'text';
  nameInput.value = dlg.name;
  nameInput.addEventListener('input', () => {
    dlg.name = nameInput.value;
    renderDialogueList();
    edited();
  });
  makeRow(general, 'Name').append(nameInput);

  const idInput = el('input');
  idInput.type = 'text';
  idInput.value = dlg.id;
  const idErr = el('div', 'note error');
  const syncIdErr = () => {
    const prob = dialogueIdProblem(dlg);
    idErr.textContent = prob ?? '';
    idErr.style.display = prob ? '' : 'none';
  };
  syncIdErr();
  idInput.addEventListener('input', () => {
    dlg.id = idInput.value.trim();
    localStorage.setItem(SELECTED_DLG_KEY, dlg.id);
    syncIdErr();
    renderDialogueList();
    edited();
  });
  makeRow(general, 'Id').append(idInput);
  general.append(idErr);

  const startSel = el('select');
  if (dlg.nodes.length === 0) {
    startSel.append(new Option('(No nodes)', ''));
    startSel.disabled = true;
  } else {
    for (const n of dlg.nodes) {
      const part = n.speakerId ? findParticipant(n.speakerId) : undefined;
      const snippet = n.text ? ` — ${n.text.slice(0, 22)}` : '';
      startSel.append(new Option(`#${n.id} (${part?.name ?? n.type})${snippet}`, n.id));
    }
    startSel.value = dlg.entryNodeId ?? '';
  }
  startSel.addEventListener('change', () => {
    dlg.entryNodeId = startSel.value || null;
    renderGraph();
    edited();
  });
  makeRow(general, 'Start node').append(startSel);

  const notesSec = makeSection('Designer notes');
  const notesArea = el('textarea');
  notesArea.rows = 3;
  notesArea.placeholder = 'Optional context or trigger notes...';
  notesArea.value = dlg.notes;
  notesArea.addEventListener('input', () => {
    dlg.notes = notesArea.value;
    edited();
  });
  notesSec.append(notesArea);

  const summary = makeSection('Summary');
  const validIds = new Set(participants.map((p) => p.id));
  const cast = getDialogueCastIds(dlg, validIds)
    .map((id) => findParticipant(id)?.name || id)
    .join(', ');
  summary.append(
    el('div', 'note', `Nodes: ${dlg.nodes.length}`),
    el('div', 'note', `Participants: ${cast || 'None assigned yet'}`),
  );
}

function renderNodeInspector(dlg: DialogueDef, node: DialogueNodeDef): void {
  const spec = DIALOGUE_NODE_SPECS.find((s) => s.type === node.type);
  const isStart = dlg.entryNodeId === node.id;

  const actions = el('div', 'btn-row');
  const btnStart = el('button', `dbg-btn mini${isStart ? ' active' : ''}`, isStart ? '✓ Start' : 'Set Start');
  btnStart.title = 'Start the dialogue at this node';
  btnStart.addEventListener('click', () => {
    dlg.entryNodeId = node.id;
    renderGraph();
    renderInspector();
    edited();
  });
  actions.append(btnStart);
  const btnDup = el('button', 'dbg-btn mini', 'Dup');
  btnDup.title = 'Duplicate node';
  btnDup.addEventListener('click', () => duplicateNode(node));
  const btnDel = el('button', 'dbg-btn mini', 'Delete');
  btnDel.title = 'Delete node (Del)';
  btnDel.addEventListener('click', () => deleteNode(node));
  actions.append(btnDup, btnDel);

  const headSec = makeSection(`${spec?.label ?? node.type} Node · #${node.id}`, actions);

  // Speaker selector (prioritizing active dialogue cast at top)
  const spkSel = el('select');
  spkSel.append(new Option('(Unassigned)', ''));

  const validIds = new Set(participants.map((p) => p.id));
  const castIds = new Set(getDialogueCastIds(dlg, validIds));
  if (castIds.size > 0) {
    const grpCast = document.createElement('optgroup');
    grpCast.label = 'In this dialogue';
    for (const id of castIds) {
      const p = findParticipant(id);
      if (p) grpCast.append(new Option(p.name || p.id, p.id));
    }
    spkSel.append(grpCast);
  }
  const others = participants.filter((p) => !castIds.has(p.id));
  if (others.length > 0) {
    const grpAll = document.createElement('optgroup');
    grpAll.label = castIds.size > 0 ? 'Other participants' : 'Participants';
    for (const p of others) grpAll.append(new Option(p.name || p.id, p.id));
    spkSel.append(grpAll);
  }
  spkSel.value = node.speakerId;
  spkSel.addEventListener('change', () => {
    node.speakerId = spkSel.value;
    renderGraph();
    renderCastBar();
    edited();
  });
  makeRow(headSec, 'Speaker').append(spkSel);

  // Text style selector (defaults to 'dialogue')
  const styleSel = el('select');
  const styleIds = new Set(textStyles.map((s) => s.id));
  if (!styleIds.has(DEFAULT_DIALOGUE_TEXT_STYLE)) {
    styleSel.append(new Option('Dialogue (dialogue)', DEFAULT_DIALOGUE_TEXT_STYLE));
  }
  for (const s of textStyles) {
    styleSel.append(new Option(`${s.name} (${s.id})`, s.id));
  }
  if (node.textStyle && !styleIds.has(node.textStyle) && node.textStyle !== DEFAULT_DIALOGUE_TEXT_STYLE) {
    styleSel.append(new Option(`${node.textStyle} (missing)`, node.textStyle));
  }
  styleSel.value = node.textStyle || DEFAULT_DIALOGUE_TEXT_STYLE;
  styleSel.addEventListener('change', () => {
    node.textStyle = styleSel.value;
    renderGraph();
    edited();
  });
  makeRow(headSec, 'Text style').append(styleSel);

  if (node.type === 'line') {
    const textSec = makeSection('Dialogue text');
    const area = el('textarea');
    area.rows = 4;
    area.dataset.nodeText = '1';
    area.placeholder = 'Write what the speaker says...';
    area.value = node.text;
    area.addEventListener('input', () => {
      node.text = area.value;
      // Update node text on canvas in place without losing textarea focus
      const cardBody = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${node.id}"] .node-body`);
      if (cardBody) {
        const outSock = cardBody.querySelector('.node-socket.out');
        const hasTxt = node.text.trim().length > 0;
        cardBody.classList.toggle('empty-text', !hasTxt);
        cardBody.textContent = hasTxt ? node.text : 'Empty dialogue line...';
        if (outSock) cardBody.append(outSock);
      }
      renderWires();
      edited();
    });
    textSec.append(area);

    const flowSec = makeSection('Output');
    flowSec.append(buildTargetLinkRow(dlg, node, 'next', node.next));
  } else if (node.type === 'choice') {
    const promptSec = makeSection('Optional prompt');
    const promptArea = el('textarea');
    promptArea.rows = 2;
    promptArea.placeholder = 'Optional prompt shown above the choices...';
    promptArea.value = node.text;
    promptArea.addEventListener('input', () => {
      node.text = promptArea.value;
      renderGraph();
      edited();
    });
    promptSec.append(promptArea);

    const btnAddChoice = el('button', 'dbg-btn mini', '+ Add decision');
    btnAddChoice.addEventListener('click', () => {
      node.choices.push({
        id: nextChoiceId(node),
        text: `Option ${node.choices.length + 1}`,
        next: null,
      });
      renderGraph();
      renderInspector();
      edited();
    });
    const choicesSec = makeSection(`Decisions (${node.choices.length})`, btnAddChoice);

    node.choices.forEach((ch, idx) => {
      const card = el('div', 'choice-edit-card');
      const top = el('div', 'choice-edit-head');
      top.append(el('span', 'choice-edit-idx', `#${idx + 1}`));

      const input = el('input');
      input.type = 'text';
      input.style.flex = '1';
      input.value = ch.text;
      input.placeholder = `Decision ${idx + 1} text...`;
      input.addEventListener('input', () => {
        ch.text = input.value;
        const rows = nodesEl.querySelectorAll<HTMLElement>(`.dlg-node[data-node-id="${node.id}"] .node-choice-txt`);
        if (rows[idx]) rows[idx].textContent = ch.text || '(empty choice)';
        edited();
      });
      top.append(input);

      const btnUp = el('button', 'dbg-btn mini', '↑');
      btnUp.disabled = idx === 0;
      btnUp.title = 'Move up';
      btnUp.addEventListener('click', () => {
        [node.choices[idx - 1], node.choices[idx]] = [node.choices[idx], node.choices[idx - 1]];
        renderGraph();
        renderInspector();
        edited();
      });

      const btnDown = el('button', 'dbg-btn mini', '↓');
      btnDown.disabled = idx === node.choices.length - 1;
      btnDown.title = 'Move down';
      btnDown.addEventListener('click', () => {
        [node.choices[idx + 1], node.choices[idx]] = [node.choices[idx], node.choices[idx + 1]];
        renderGraph();
        renderInspector();
        edited();
      });

      const btnRem = el('button', 'dbg-btn mini', '×');
      btnRem.disabled = node.choices.length <= 1;
      btnRem.title = 'Remove decision';
      btnRem.addEventListener('click', () => {
        node.choices.splice(idx, 1);
        renderGraph();
        renderInspector();
        edited();
      });

      top.append(btnUp, btnDown, btnRem);
      card.append(top, buildTargetLinkRow(dlg, node, ch.id, ch.next));
      choicesSec.append(card);
    });
  }
}

function buildTargetLinkRow(dlg: DialogueDef, srcNode: DialogueNodeDef, slotKey: string, targetId: string | null): HTMLElement {
  const r = el('div', 'row');
  r.append(el('span', 'lbl', 'Leads to'));
  if (!targetId) {
    r.append(el('span', 'note', 'End of dialogue (drag ● on node to connect)'));
    return r;
  }
  const target = dlg.nodes.find((n) => n.id === targetId);
  const btnJump = el('button', 'dbg-btn mini', target ? `#${target.id} (${target.type})` : `#${targetId}`);
  btnJump.title = 'Select target node';
  btnJump.addEventListener('click', () => select({ kind: 'node', nodeId: targetId }));

  const btnClear = el('button', 'dbg-btn mini', '×');
  btnClear.title = 'Disconnect';
  btnClear.addEventListener('click', () => {
    setSocketTarget(srcNode, slotKey, null);
    renderGraph();
    renderInspector();
    edited();
  });
  r.append(btnJump, btnClear);
  return r;
}

function renderParticipantInspector(part: DialogueParticipantDef): void {
  const btnDel = el('button', 'dbg-btn mini', 'Delete');
  btnDel.addEventListener('click', () => deleteParticipant(part));
  const general = makeSection('Participant', btnDel);

  const nameInput = el('input');
  nameInput.type = 'text';
  nameInput.value = part.name;
  nameInput.addEventListener('input', () => {
    part.name = nameInput.value;
    renderParticipantGrid();
    renderCastBar();
    renderGraph();
    edited();
  });
  makeRow(general, 'Name').append(nameInput);

  const idInput = el('input');
  idInput.type = 'text';
  idInput.value = part.id;
  const idErr = el('div', 'note error');
  const syncIdErr = () => {
    const prob = participantIdProblem(part);
    idErr.textContent = prob ?? '';
    idErr.style.display = prob ? '' : 'none';
  };
  syncIdErr();
  idInput.addEventListener('change', () => {
    const nextId = idInput.value.trim();
    const oldId = part.id;
    if (!nextId || nextId === oldId) {
      idInput.value = oldId;
      return;
    }
    part.id = nextId;
    if (!participantIdProblem(part)) {
      // Keep every reference across all dialogues intact when renaming an id
      for (const d of dialogues) {
        d.participants = d.participants.map((p) => (p === oldId ? nextId : p));
        for (const n of d.nodes) {
          if (n.speakerId === oldId) n.speakerId = nextId;
        }
      }
      selection = { kind: 'participant', participantId: nextId };
    }
    syncIdErr();
    renderParticipantGrid();
    renderCastBar();
    renderGraph();
    edited();
  });
  makeRow(general, 'Id').append(idInput);
  general.append(idErr);

  // Portrait section + CC0 library Faceset picker
  const portraitSec = makeSection('Portrait');
  const hero = el('div', 'portrait-hero');
  const box = el('div', 'portrait-box');
  box.append(createAvatarContent(part, 'eb-thumb-empty'));

  const heroControls = el('div', undefined);
  heroControls.style.flex = '1';
  heroControls.style.display = 'flex';
  heroControls.style.flexDirection = 'column';
  heroControls.style.gap = '6px';

  const urlInput = el('input');
  urlInput.type = 'text';
  urlInput.placeholder = '/library/.../Faceset.png';
  urlInput.value = part.portrait;

  const refreshPortraitVisuals = () => {
    box.replaceChildren(createAvatarContent(part, 'eb-thumb-empty'));
    renderParticipantGrid();
    renderCastBar();
    renderGraph();
  };

  urlInput.addEventListener('input', () => {
    part.portrait = urlInput.value.trim();
    refreshPortraitVisuals();
    edited();
  });

  const btnRow = el('div', 'btn-row');
  const btnBrowse = el('button', `dbg-btn mini${portraitPickerOpen ? ' active' : ''}`, portraitPickerOpen ? 'Hide library' : 'Browse facesets...');
  btnBrowse.addEventListener('click', () => {
    portraitPickerOpen = !portraitPickerOpen;
    if (portraitPickerOpen) void ensureCatalogPortraits();
    renderInspector();
  });
  const btnClear = el('button', 'dbg-btn mini', 'Clear');
  btnClear.addEventListener('click', () => {
    part.portrait = '';
    urlInput.value = '';
    refreshPortraitVisuals();
    if (portraitPickerOpen) renderInspector();
    edited();
  });
  btnRow.append(btnBrowse, btnClear);
  heroControls.append(urlInput, btnRow);
  hero.append(box, heroControls);
  portraitSec.append(hero);

  if (portraitPickerOpen) {
    void ensureCatalogPortraits();
    const picker = el('div', 'portrait-picker');
    const search = el('input', 'dbg-input');
    search.type = 'text';
    search.placeholder = 'Search facesets or sprites...';
    search.value = portraitSearch;

    const grid = el('div', 'portrait-grid');
    const populateGrid = () => {
      grid.replaceChildren();
      if (!catalogPortraits) {
        grid.append(el('div', 'note', 'Loading catalog...'));
        return;
      }
      const q = portraitSearch.trim().toLowerCase();
      const matches = catalogPortraits
        .filter((it) => (q ? it.name.toLowerCase().includes(q) || it.url.toLowerCase().includes(q) : it.isFaceset))
        .slice(0, 96);
      if (matches.length === 0) {
        grid.append(el('div', 'note', 'No matching images.'));
        return;
      }
      for (const it of matches) {
        const opt = el('div', `portrait-opt${part.portrait === it.url ? ' active' : ''}`);
        const shortName = it.url.split('/').slice(-2).join('/').replace(/\/Faceset/i, '');
        opt.title = `${shortName}\n${it.url}`;
        const img = document.createElement('img');
        img.src = it.url;
        img.loading = 'lazy';
        opt.append(img, el('span', undefined, shortName));
        opt.addEventListener('click', () => {
          part.portrait = it.url;
          urlInput.value = it.url;
          refreshPortraitVisuals();
          grid.querySelectorAll('.portrait-opt.active').forEach((x) => x.classList.remove('active'));
          opt.classList.add('active');
          edited();
        });
        grid.append(opt);
      }
    };
    search.addEventListener('input', () => {
      portraitSearch = search.value;
      populateGrid();
    });
    populateGrid();
    picker.append(search, grid);
    portraitSec.append(picker);
  }

  // Usage summary
  const usedDlgs = dialogues.filter((d) => d.participants.includes(part.id) || d.nodes.some((n) => n.speakerId === part.id));
  const usedNodes = dialogues.reduce((acc, d) => acc + d.nodes.filter((n) => n.speakerId === part.id).length, 0);
  const usageSec = makeSection('Usage');
  usageSec.append(
    el('div', 'note', `Assigned to ${usedNodes} node(s) across ${usedDlgs.length} dialogue(s).`),
    el('div', 'note', 'Drag this participant from the bottom bar onto any dialogue node to assign them as speaker.'),
  );
}

// ---------- Global Shortcuts & Render All ----------

function renderAll(rebuildInspector = false): void {
  applyWorldTransform();
  renderDialogueList();
  renderParticipantGrid();
  renderCastBar();
  renderGraph();
  if (rebuildInspector) renderInspector();
  syncToolbar();
}

btnSave.addEventListener('click', () => void save());
btnDiscard.addEventListener('click', () => void discard());
btnUndo.addEventListener('click', undo);
btnRedo.addEventListener('click', redo);

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !isTextEditing(e.target)) {
    spaceHeld = true;
  }
  if (e.code === 'Escape') {
    closeSpawnMenu();
  }
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyS') {
      e.preventDefault();
      void save();
    } else if (e.code === 'KeyZ' || e.code === 'KeyY') {
      if (isTextEditing(e.target)) return;
      e.preventDefault();
      if (e.code === 'KeyY' || e.shiftKey) redo();
      else undo();
    }
    return;
  }
  if (isTextEditing(e.target)) return;

  if (e.code === 'KeyF') {
    e.preventDefault();
    fitGraphToView();
  } else if (e.code === 'Delete' || e.code === 'Backspace') {
    const sel = selection;
    if (sel.kind === 'node' && activeDialogue) {
      const node = activeDialogue.nodes.find((n) => n.id === sel.nodeId);
      if (node) {
        e.preventDefault();
        deleteNode(node);
      }
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') spaceHeld = false;
});
window.addEventListener('blur', () => {
  spaceHeld = false;
});
window.addEventListener('resize', () => renderWires());
window.addEventListener('beforeunload', (e) => {
  if (isDirty()) e.preventDefault();
});

// ---------- Boot ----------

installGlobalErrorHandlers();
loadAll().catch((err) => reportError('Dialogue editor', err instanceof Error ? err.stack ?? err.message : String(err)));
