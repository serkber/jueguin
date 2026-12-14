// Sequence editor (sequences.html): Scene-editor-style floating docks over an interactive left-to-right node graph.
//   - Left dock (F3): Sequences list (filter, + Add / Dup / Remove)
//   - Bottom-center dock (F4): Participants explorer (click to edit in Inspector, drag onto nodes or top cast bar)
//   - Auxiliary top stage bar: Participants active in the selected sequence (draggable onto nodes for quick access)
//   - Center stage: Pan/zoom node graph (pull right output socket ● to connect or open spawn menu: Sequence, Decision;
//     an unconnected output ends its branch; one output may start several nodes in parallel)
//   - Right dock (F1): Context-sensitive Inspector (Sequence, Node, or Participant + CC0 Faceset library picker)
//   - Subgraphs: select cards, RMB → Create subgraph (Ctrl+G) boxes them into a named card (visual only, nestable);
//     double-click opens one, ⬑ Up / Esc goes back. RMB on cards also copies / pastes (Ctrl+C / Ctrl+X / Ctrl+V).
//   - Scene backdrop: a sequence tied to a scene (Inspector → Scene) shows it behind the graph, like Blender's
//     compositor backdrop (src/sceneBackdrop.ts; middle-drag off the nodes or Alt + drag pans it, Alt + wheel zooms it, Alt+F frames it). Action
//     nodes (Move to tile, Move to entity, Move in direction, Jump) pick their entity / destination on it: the picker button, then a click on the map.

import './projectBoot';
import {
  createDefaultSequence,
  createDefaultParticipant,
  createSequenceNode,
  DEFAULT_DIALOGUE_TEXT_STYLE,
  defaultMoveParams,
  defaultMoveDirParams,
  moveDirectionStep,
  MOVE_DIRECTIONS,
  type MoveDirection,
  type SequenceMoveDirParams,
  defaultMoveToParams,
  defaultJumpParams,
  defaultSoundParams,
  defaultSetVariableParams,
  defaultIfVariableParams,
  describeVariableNode,
  nodeVariable,
  groupChain,
  isInsideGroup,
  normalizeSequenceNode,
  removeLinksTo,
  SEQUENCE_NODE_SPECS,
  getSequenceCastIds,
  blockingIssues,
  sequenceEntities,
  startNodes,
  canReach,
  isActionNode,
  nodeOutputs,
  nodeSuccessors,
  successorMap,
  validateSequence,
  type SequenceIssue,
  parseSequencesFile,
  type SequenceDef,
  type SequenceGroupDef,
  type SequenceSetVariableParams,
  type SequenceIfVariableParams,
  type DeclaredVariables,
  type SequenceMoveParams,
  type SequenceMoveToParams,
  type SequenceJumpParams,
  type SequenceSoundParams,
  type SequenceNodeDef,
  type SequenceNodeType,
  type SequenceParticipantDef,
} from './sequences';
import { SequencePlayer } from './sequencePlayer';
import { installDockResizers } from './dockResize';
import { dockViewportRect, installDockViewport } from './dockViewport';
import { installGlobalErrorHandlers, reportError } from './errorOverlay';
import { TILE } from './level';
import { loadSceneData, loadSceneIndex, type SceneIndexEntry } from './scene';
import { SceneBackdrop, type BackdropDraw, type Tint } from './sceneBackdrop';
import { sayText, stopSpeech } from './sfx';
import { TextRenderer } from './textRenderer';
import { DEFAULT_TEXT_FONT, parseTextStylesFile, TEXT_STYLE_ID_RE, type TextStyleDef } from './textStyles';
import { mountTopbar } from './topbar';
import { isTextEditing, UndoHistory } from './undoHistory';
import {
  GameVariables,
  loadVariablesForEditor,
  VARIABLE_COMPARE_OPS,
  VARIABLE_NAME_RE,
  parseVariableRef,
  variableRef,
  type VariableCompareOp,
  type VariableDef,
  type VariableScope,
} from './variables';

const SELECTED_DLG_KEY = 'jueguin.sequenceEditor.selected';
const BACKDROP_OPACITY_KEY = 'jueguin.sequenceEditor.backdropOpacity.v1';
const DOCK_SIZES_KEY = 'jueguin.sequenceEditor.dockSizes.v1';
const DRAG_PARTICIPANT = 'application/x-jueguin-participant';
const SVG_NS = 'http://www.w3.org/2000/svg';

type EditorSelection =
  | { kind: 'sequence' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'participant'; participantId: string };

interface CatalogPortraitItem {
  name: string;
  url: string;
  category: string;
  isFaceset: boolean;
}

// ---------- State ----------

let participants: SequenceParticipantDef[] = [];
let sequences: SequenceDef[] = [];
let activeSequence: SequenceDef | null = null;
let selection: EditorSelection = { kind: 'sequence' };
/** Every selected node / subgraph of the level on screen (box selection, Shift / Ctrl + click); the Inspector shows
 *  `selection`, the last one picked. */
const selectedNodes = new Set<string>();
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

/** Mouse over the stage (client px), or null: where Ctrl+V pastes. */
let stageMouse: { x: number; y: number } | null = null;

// Pending socket drag / spawn menu state
interface PendingSpawn {
  /** Links the output the wire was pulled from to a node (null: a plain Create node menu). */
  link: ((targetId: string) => void) | null;
  /** That output's links, for "Disconnect all". */
  links: SocketLinks | null;
  worldX: number;
  worldY: number;
  startWorldX?: number;
  startWorldY?: number;
}
let pendingSpawn: PendingSpawn | null = null;

/** Problems of the active sequence (validateSequence): red nodes + help boxes; the game won't start it. */
let issues: SequenceIssue[] = [];

// Scene backdrop + map picking for action nodes
let sceneIndex: SceneIndexEntry[] = [];
/** Picking on the map: what for, and for which node. */
/** What a map pick sets: `entity` (the entity that moves), `target` (Move to tile: a tile), `targetEntity` (Move to
 *  entity: the entity it walks up to). */
type PickKind = 'entity' | 'target' | 'targetEntity';
let picking: { kind: PickKind; nodeId: string } | null = null;
/** Mouse over the stage, in backdrop world px (null: off the stage). */
let backdropHover: { x: number; y: number } | null = null;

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
const crumbsEl = document.getElementById('graph-crumbs') as HTMLDivElement;
const btnAddNode = document.getElementById('btn-add-node') as HTMLButtonElement;
const btnFit = document.getElementById('btn-fit') as HTMLButtonElement;
const zoomReadoutEl = document.getElementById('zoom-readout') as HTMLSpanElement;
const spawnMenuEl = document.getElementById('spawn-menu') as HTMLDivElement;

const inspectorEl = document.getElementById('inspector') as HTMLElement;
const backdropCanvas = document.getElementById('scene-backdrop') as HTMLCanvasElement;
const backdropToolsEl = document.getElementById('backdrop-tools') as HTMLElement;
const backdropOpacityEl = document.getElementById('bd-opacity') as HTMLInputElement;
const btnBackdropFit = document.getElementById('bd-fit') as HTMLButtonElement;
const pickBannerEl = document.getElementById('pick-banner') as HTMLElement;
const btnSimulate = document.getElementById('btn-simulate') as HTMLButtonElement;
const simStatusEl = document.getElementById('sim-status') as HTMLElement;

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

const topbar = mountTopbar('sequences');
topbar.right.innerHTML = `
  <button id="dg-undo" class="tb-btn" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
  <button id="dg-redo" class="tb-btn" title="Redo (Ctrl+Y / Ctrl+Shift+Z)" disabled>&#8631;</button>
  <span id="dg-status" class="save-pill">Saved</span>
  <button id="dg-save" class="tb-btn" title="Save sequences and participants (public/data/sequences.json) (Ctrl+S)">Save</button>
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

/** First free `n<k>` id (never a node's or a subgraph's). */
function nextNodeId(dlg: Pick<SequenceDef, 'nodes' | 'groups'>): string {
  for (let n = 1; ; n++) {
    const id = `n${n}`;
    if (!dlg.nodes.some((x) => x.id === id) && !dlg.groups.some((x) => x.id === id)) return id;
  }
}

/** First free `g<k>` id (never a node's or a subgraph's). */
function nextGroupId(dlg: Pick<SequenceDef, 'nodes' | 'groups'>): string {
  for (let n = 1; ; n++) {
    const id = `g${n}`;
    if (!dlg.nodes.some((x) => x.id === id) && !dlg.groups.some((x) => x.id === id)) return id;
  }
}

function nextChoiceId(node: SequenceNodeDef): string {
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

function sequenceIdProblem(def: SequenceDef): string | null {
  if (!TEXT_STYLE_ID_RE.test(def.id)) return 'Sequence id may only use letters, digits, - and _.';
  if (sequences.some((d) => d !== def && d.id === def.id)) return `Sequence id '${def.id}' is already in use.`;
  return null;
}

function participantIdProblem(def: SequenceParticipantDef): string | null {
  if (!TEXT_STYLE_ID_RE.test(def.id)) return 'Participant id may only use letters, digits, - and _.';
  if (participants.some((p) => p !== def && p.id === def.id)) return `Participant id '${def.id}' is already in use.`;
  return null;
}

function findParticipant(id: string): SequenceParticipantDef | undefined {
  return participants.find((p) => p.id === id);
}

// ---------- Persistence & Undo / Redo ----------

const serialize = () => JSON.stringify({ version: 1, participants, sequences });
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
    dlgIdx: activeSequence ? sequences.indexOf(activeSequence) : -1,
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
  const parsed = parseSequencesFile(JSON.parse(entry.json));
  participants = parsed.participants;
  sequences = parsed.sequences;
  activeSequence = sequences[entry.dlgIdx] ?? sequences[Math.max(0, Math.min(entry.dlgIdx, sequences.length - 1))] ?? null;
  selection = validateSelection(entry.sel);
  if (currentGroup && !activeSequence?.groups.some((g) => g.id === currentGroup)) currentGroup = '';
  closeSpawnMenu();
  renderAll(true);
  const dirty = isDirty();
  setDirty(dirty, `${verb} · ${dirty ? 'Unsaved *' : 'Saved'}`);
}

function undo(): void {
  if (!history || isSimulating()) return;
  flushCommit();
  const entry = history.undo();
  if (entry) applyEntry(entry, 'Undo');
}

function redo(): void {
  if (!history || commitPending || isSimulating()) return;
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
  btnDlgDup.disabled = !activeSequence;
  btnDlgDel.disabled = !activeSequence;
  const selPart = selection.kind === 'participant' ? findParticipant(selection.participantId) : undefined;
  btnPartDup.disabled = !selPart;
  btnPartDel.disabled = !selPart;
  btnAddNode.disabled = !activeSequence || isSimulating();
  btnFit.disabled = !activeSequence || activeSequence.nodes.length === 0;

  const h = history;
  btnUndo.disabled = !h || (!h.canUndo && !commitPending) || isSimulating();
  btnRedo.disabled = !h || !h.canRedo || commitPending || isSimulating();
  syncSimControls();
  btnUndo.title = `Undo (Ctrl+Z)${h ? ` · ${h.undoCount + (commitPending ? 1 : 0)} steps` : ''}`;
  btnRedo.title = `Redo (Ctrl+Y / Ctrl+Shift+Z)${h ? ` · ${h.redoCount} steps` : ''}`;
}

function edited(): void {
  refreshValidation();
  commitPending = true;
  scheduleCommit(COMMIT_DELAY_MS);
  const dirty = isDirty();
  if (dirty !== dirtyShown || statusEl.textContent !== (dirty ? 'Unsaved *' : 'Saved')) setDirty(dirty);
  else syncToolbar();
}

async function loadAll(): Promise<void> {
  const [dlgResp, stylesResp] = await Promise.all([
    fetch('/__api/sequences'),
    fetch('/__api/text-styles').catch(() => fetch('/data/textStyles.json')),
  ]);
  if (!dlgResp.ok) throw new Error(`GET /__api/sequences failed (HTTP ${dlgResp.status}).`);
  const parsed = parseSequencesFile(await dlgResp.json());
  participants = parsed.participants;
  sequences = parsed.sequences;
  savedJson = serialize();

  if (stylesResp.ok) {
    textStyles = parseTextStylesFile(await stylesResp.json());
  }
  sceneIndex = await loadSceneIndex().catch(() => []);
  await refreshDeclaredVariables(false);

  const wantedId = activeSequence?.id ?? localStorage.getItem(SELECTED_DLG_KEY);
  activeSequence = sequences.find((d) => d.id === wantedId) ?? sequences[0] ?? null;
  if (activeSequence) localStorage.setItem(SELECTED_DLG_KEY, activeSequence.id);
  if (currentGroup && !activeSequence?.groups.some((g) => g.id === currentGroup)) currentGroup = '';
  selectedNodes.clear();
  const firstStart = activeSequence ? startNodes(activeSequence)[0] : undefined;
  selection = firstStart && itemLevel(firstStart) === currentGroup ? { kind: 'node', nodeId: firstStart } : { kind: 'sequence' };

  cancelCommit();
  history = new UndoHistory(captureEntry());
  setDirty(false);
  renderAll(true);
  requestAnimationFrame(() => fitGraphToView());
}

async function save(): Promise<void> {
  if (saving) return;
  flushCommit();
  const badDlg = sequences.map(sequenceIdProblem).find((p) => p);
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
    const resp = await fetch('/__api/sequences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const result = await resp.json().catch(() => ({}));
    if (!resp.ok || !result.ok) throw new Error(result.error ?? `HTTP ${resp.status}`);
    savedJson = body;
    setDirty(false, 'Saved sequences.json');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Save failed: ${msg}`;
    reportError('Sequences save', msg);
  } finally {
    saving = false;
    syncToolbar();
  }
}

async function discard(): Promise<void> {
  flushCommit();
  if (!isDirty()) return;
  if (!window.confirm('Discard unsaved changes to sequences and participants and reload from disk?')) return;
  try {
    await loadAll();
  } catch (err) {
    reportError('Sequences load', err instanceof Error ? err.message : String(err));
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
    return findParticipant(sel.participantId) ? sel : { kind: 'sequence' };
  }
  if (sel.kind === 'node') {
    return activeSequence?.nodes.some((n) => n.id === sel.nodeId) ? sel : { kind: 'sequence' };
  }
  if (sel.kind === 'group') {
    return activeSequence?.groups.some((g) => g.id === sel.groupId) ? sel : { kind: 'sequence' };
  }
  return { kind: 'sequence' };
}

/**
 * Selects `next` (just that node / subgraph; one in another level opens that level, centred on it); with `keepNodes`
 * the other selected cards stay selected too.
 */
function select(next: EditorSelection, keepNodes = false): void {
  selection = validateSelection(next);
  const itemId = selectedItemId();
  const lvl = itemId ? itemLevel(itemId) : null;
  if (lvl !== null && lvl !== currentGroup) {
    enterLevel(lvl, itemId);
    keepNodes = false;
  }
  if (!keepNodes) selectedNodes.clear();
  if (itemId) selectedNodes.add(itemId);
  renderSequenceList();
  renderParticipantGrid();
  renderCastBar();
  updateNodeSelectionClasses();
  renderInspector();
  syncToolbar();
}

function selectSequence(dlg: SequenceDef | null): void {
  const changed = activeSequence !== dlg;
  if (changed) stopSimulation();
  if (changed) {
    currentGroup = '';
    selectedNodes.clear();
  }
  activeSequence = dlg;
  if (dlg) localStorage.setItem(SELECTED_DLG_KEY, dlg.id);
  closeSpawnMenu();
  selection = { kind: 'sequence' };
  renderAll(true);
  if (changed && dlg && dlg.nodes.length > 0) {
    requestAnimationFrame(() => fitGraphToView());
  }
}

// ---------- Left Dock: Sequences List ----------

dlgFilterEl.addEventListener('input', () => {
  dlgFilter = dlgFilterEl.value.trim().toLowerCase();
  renderSequenceList();
});

function renderSequenceList(): void {
  dlgCountEl.textContent = String(sequences.length);
  dlgListEl.replaceChildren();
  if (sequences.length === 0) {
    dlgListEl.append(el('div', 'empty', 'No sequences yet. Use + Add.'));
    return;
  }
  let shown = 0;
  for (const dlg of sequences) {
    if (dlgFilter && !dlg.name.toLowerCase().includes(dlgFilter) && !dlg.id.toLowerCase().includes(dlgFilter)) {
      continue;
    }
    shown++;
    const row = el('div', `ol-row${dlg === activeSequence ? ' active' : ''}${sequenceIdProblem(dlg) ? ' invalid' : ''}`);
    row.title = `${dlg.name} (${dlg.id}) · ${dlg.nodes.length} nodes`;
    row.append(
      el('span', 'ol-name', dlg.name || '(unnamed)'),
      el('span', 'ol-meta', `${dlg.nodes.length}n`),
    );
    const warn = el('span', 'ol-issues');
    setIssueBadge(warn, dlg === activeSequence ? issues : validateSequence(dlg, declaredVariables(dlg)));
    row.append(warn);
    row.addEventListener('click', () => {
      if (activeSequence !== dlg) selectSequence(dlg);
      else select({ kind: 'sequence' });
    });
    dlgListEl.append(row);
  }
  if (shown === 0) dlgListEl.append(el('div', 'empty', 'No matching sequences.'));

  const key = activeSequence ? `${sequences.indexOf(activeSequence)}:${activeSequence.id}` : '';
  if (key !== lastDlgSelKey) {
    lastDlgSelKey = key;
    dlgListEl.querySelector('.ol-row.active')?.scrollIntoView({ block: 'nearest' });
  }
}

btnDlgAdd.addEventListener('click', () => {
  const id = uniqueId('sequence', sequences);
  const dlg = createDefaultSequence(id, `Sequence_${sequences.length + 1}`);
  sequences.push(dlg);
  selectSequence(dlg);
  edited();
});

btnDlgDup.addEventListener('click', () => {
  if (!activeSequence) return;
  const copy = structuredClone(activeSequence);
  copy.name = `${activeSequence.name}_copy`;
  copy.id = uniqueId(`${activeSequence.id}_copy`, sequences);
  sequences.splice(sequences.indexOf(activeSequence) + 1, 0, copy);
  selectSequence(copy);
  edited();
});

btnDlgDel.addEventListener('click', () => {
  if (!activeSequence) return;
  if (activeSequence.nodes.length > 1 && !window.confirm(`Delete sequence "${activeSequence.name}"?`)) return;
  const idx = sequences.indexOf(activeSequence);
  sequences.splice(idx, 1);
  selectSequence(sequences[Math.min(idx, sequences.length - 1)] ?? null);
  edited();
});

// ---------- Bottom Dock: Participants Explorer ----------

partFilterEl.addEventListener('input', () => {
  partFilter = partFilterEl.value.trim().toLowerCase();
  renderParticipantGrid();
});

function createAvatarContent(part: SequenceParticipantDef | undefined, emptyCls: string): HTMLElement {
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
    tile.title = `${part.name} (${part.id})\nClick: inspect & edit · Drag onto a sequence node to assign speaker`;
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

function deleteParticipant(part: SequenceParticipantDef): void {
  const usedCount = sequences.reduce(
    (acc, d) => acc + d.nodes.filter((n) => n.speakerId === part.id).length,
    0,
  );
  if (usedCount > 0 && !window.confirm(`"${part.name}" is assigned to ${usedCount} node(s). Remove anyway?`)) {
    return;
  }
  const idx = participants.indexOf(part);
  if (idx >= 0) participants.splice(idx, 1);
  for (const d of sequences) {
    d.participants = d.participants.filter((id) => id !== part.id);
    for (const n of d.nodes) {
      if (n.speakerId === part.id) n.speakerId = '';
    }
  }
  select({ kind: 'sequence' });
  renderAll(true);
  edited();
}

btnPartDel.addEventListener('click', () => {
  if (selection.kind !== 'participant') return;
  const part = findParticipant(selection.participantId);
  if (part) deleteParticipant(part);
});

// ---------- Auxiliary Top Bar: Active Sequence Cast ----------

function renderCastBar(): void {
  castListEl.replaceChildren();
  if (!activeSequence) {
    castListEl.append(el('span', 'cast-empty', 'Select or create a sequence'));
    return;
  }
  const validSet = new Set(participants.map((p) => p.id));
  const castIds = getSequenceCastIds(activeSequence, validSet);
  if (castIds.length === 0) {
    castListEl.append(el('span', 'cast-empty', 'Drag participants onto a node (or here) to build the cast'));
    return;
  }
  const selPartId = selection.kind === 'participant' ? selection.participantId : '';
  const usedInNodes = new Set(activeSequence.nodes.map((n) => n.speakerId).filter(Boolean));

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
    if (!usedInNodes.has(part.id) && activeSequence.participants.includes(part.id)) {
      const unpin = el('span', 'dock-hint', '×');
      unpin.title = 'Unpin from sequence';
      unpin.style.paddingLeft = '2px';
      unpin.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!activeSequence) return;
        activeSequence.participants = activeSequence.participants.filter((p) => p !== part.id);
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
  if (!activeSequence || isSimulating() || !e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  castBarEl.classList.add('drop-hover');
});
castBarEl.addEventListener('dragleave', () => castBarEl.classList.remove('drop-hover'));
castBarEl.addEventListener('drop', (e) => {
  castBarEl.classList.remove('drop-hover');
  const partId = e.dataTransfer?.getData(DRAG_PARTICIPANT);
  if (!partId || !activeSequence || !findParticipant(partId)) return;
  e.preventDefault();
  if (!activeSequence.participants.includes(partId)) {
    activeSequence.participants.push(partId);
    renderCastBar();
    if (selection.kind === 'sequence') renderInspector();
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

/** Frames the cards of the level on screen. */
function fitGraphToView(): void {
  if (!activeSequence) return;
  const items: { id: string; x: number; y: number }[] = levelItems();
  if (items.length === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of items) {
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
  if (!activeSequence) return;
  const vp = getUnobstructedStageRect();
  const sr = stageEl.getBoundingClientRect();
  const centerClientX = sr.left + vp.left + vp.width * 0.5;
  const centerClientY = sr.top + vp.top + vp.height * 0.5;
  const wPos = screenToWorld(centerClientX, centerClientY);
  const btnRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  openSpawnMenu(btnRect.left, btnRect.bottom + 6, {
    link: null,
    links: null,
    worldX: wPos.x - 120,
    worldY: wPos.y - 45,
  });
});

// Pan & Zoom on #graph-stage
stageEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  closeSpawnMenu();
  // Alt + wheel (or any wheel while picking on the map) zooms the scene backdrop instead of the graph
  if (backdrop.loaded && (e.altKey || picking)) {
    backdrop.zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.15 : 1 / 1.15);
    return;
  }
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

// Mouse on the stage:
//   LMB drag on the background: selection box (Shift / Ctrl adds to the selection); LMB click: deselect
//   MMB drag: pans the graph over a node (or with no scene), the scene backdrop anywhere else
//   Space + LMB drag: pans the graph; Alt + LMB drag: pans the scene
//   RMB: add-node menu at the cursor
stageEl.addEventListener('pointerdown', (e) => {
  if (backdropPointerDown(e)) return;
  const onBackground = e.target === stageEl || e.target === worldEl || e.target === nodesEl;
  if (e.button === 0 && onBackground && !spaceHeld) {
    beginSelectionBox(e);
    return;
  }
  const middle = e.button === 1;
  const leftPan = e.button === 0 && spaceHeld;
  if (!middle && !leftPan) return;

  closeSpawnMenu();
  e.preventDefault();
  stageEl.setPointerCapture(e.pointerId);
  stageEl.classList.add('panning');
  const startX = e.clientX;
  const startY = e.clientY;
  const basePanX = panX;
  const basePanY = panY;

  const onMove = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    panX = basePanX + dx;
    panY = basePanY + dy;
    applyWorldTransform();
  };
  const onUp = () => {
    stageEl.classList.remove('panning');
    stageEl.removeEventListener('pointermove', onMove);
    stageEl.removeEventListener('pointerup', onUp);
    stageEl.removeEventListener('pointercancel', onUp);
  };
  stageEl.addEventListener('pointermove', onMove);
  stageEl.addEventListener('pointerup', onUp);
  stageEl.addEventListener('pointercancel', onUp);
});

// Drop participant on empty canvas -> creates a Sequence node assigned to that speaker
stageEl.addEventListener('dragover', (e) => {
  if (!activeSequence || !e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
stageEl.addEventListener('drop', (e) => {
  if ((e.target as HTMLElement).closest('.dlg-node')) return;
  const partId = e.dataTransfer?.getData(DRAG_PARTICIPANT);
  if (!partId || !activeSequence || !findParticipant(partId)) return;
  e.preventDefault();
  const wPos = screenToWorld(e.clientX, e.clientY);
  const node = createSequenceNode('line', nextNodeId(activeSequence), wPos.x - 120, wPos.y - 36);
  node.speakerId = partId;
  addNodeHere(node);
  renderGraph();
  renderCastBar();
  renderSequenceList();
  select({ kind: 'node', nodeId: node.id });
  edited();
});

// ---------- Graph Levels (Subgraphs) ----------
//
// Subgraphs (SequenceGroupDef) are visual only: links still go from node to node and the game runs the flat graph.
// The editor shows one level at a time (`currentGroup`, '' = the top level). In its parent level a subgraph is a card
// with one input socket per inner node linked from outside it (its entries) and one output socket per inner output
// linked to something outside it (its exits); links crossing its border are drawn only there, not inside it.
// Double-click a subgraph card to open it; ⬑ Up (top left) or Esc goes back.

let currentGroup = '';
/** Camera of each level left (`<sequence id>|<group id>`), restored when coming back to it. */
const levelViews = new Map<string, { panX: number; panY: number; zoom: number }>();

type GraphItem = SequenceNodeDef | SequenceGroupDef;

function findNode(id: string): SequenceNodeDef | undefined {
  return activeSequence?.nodes.find((n) => n.id === id);
}

function findGroup(id: string): SequenceGroupDef | undefined {
  return activeSequence?.groups.find((g) => g.id === id);
}

function findItem(id: string): GraphItem | undefined {
  return findNode(id) ?? findGroup(id);
}

/** Selection for a node or subgraph id. */
function itemSelection(id: string): EditorSelection {
  return findGroup(id) ? { kind: 'group', groupId: id } : { kind: 'node', nodeId: id };
}

/** The node or subgraph the Inspector shows ('' when it shows something else). */
function selectedItemId(): string {
  return selection.kind === 'node' ? selection.nodeId : selection.kind === 'group' ? selection.groupId : '';
}

/** Level (subgraph id, '' = top) a node or subgraph sits in, or null when there's no such item. */
function itemLevel(id: string): string | null {
  const item = findItem(id);
  return item ? item.group ?? '' : null;
}

function levelNodes(): SequenceNodeDef[] {
  return activeSequence ? activeSequence.nodes.filter((n) => (n.group ?? '') === currentGroup) : [];
}

function levelGroups(): SequenceGroupDef[] {
  return activeSequence ? activeSequence.groups.filter((g) => (g.group ?? '') === currentGroup) : [];
}

function levelItems(): GraphItem[] {
  return [...levelNodes(), ...levelGroups()];
}

/** True when node `nodeId` is inside subgraph `groupId` at any depth ('' holds every node). */
function nodeInside(nodeId: string, groupId: string): boolean {
  if (!groupId) return true;
  const n = findNode(nodeId);
  return !!n && !!activeSequence && isInsideGroup(activeSequence, n.group, groupId);
}

/** Every node inside subgraph `groupId` (any depth). */
function nodesInside(groupId: string): SequenceNodeDef[] {
  return activeSequence ? activeSequence.nodes.filter((n) => nodeInside(n.id, groupId)) : [];
}

/** Every subgraph inside `groupId` (any depth), not counting itself. */
function groupsInside(groupId: string): SequenceGroupDef[] {
  const seq = activeSequence;
  return seq ? seq.groups.filter((g) => g.id !== groupId && isInsideGroup(seq, g.group, groupId)) : [];
}

/** What stands for node `nodeId` at the current level: itself, the subgraph card holding it, or null (outside). */
function repAt(nodeId: string): { kind: 'node' | 'group'; id: string } | null {
  const n = findNode(nodeId);
  if (!n || !activeSequence) return null;
  if ((n.group ?? '') === currentGroup) return { kind: 'node', id: n.id };
  const chain = groupChain(activeSequence, n.group ?? '');
  const i = currentGroup === '' ? chain.length : chain.indexOf(currentGroup);
  return i > 0 ? { kind: 'group', id: chain[i - 1] } : null;
}

interface GroupExit {
  src: SequenceNodeDef;
  slot: string;
  /** `<node id>:<slot>`. */
  key: string;
  /** Its targets outside the subgraph. */
  outside: string[];
}

interface GroupPorts {
  /** Inner nodes linked from outside. */
  entries: string[];
  exits: GroupExit[];
}

/** Links crossing the border of subgraph `groupId`. */
function groupPorts(groupId: string): GroupPorts {
  const entries: string[] = [];
  const exits = new Map<string, GroupExit>();
  if (!activeSequence || !groupId) return { entries, exits: [] };
  for (const node of activeSequence.nodes) {
    const srcIn = nodeInside(node.id, groupId);
    for (const out of nodeOutputs(node)) {
      for (const t of out.targets) {
        const tIn = nodeInside(t, groupId);
        if (!srcIn && tIn && !entries.includes(t)) entries.push(t);
        if (srcIn && !tIn) {
          const key = `${node.id}:${out.slot}`;
          const exit = exits.get(key) ?? { src: node, slot: out.slot, key, outside: [] };
          exit.outside.push(t);
          exits.set(key, exit);
        }
      }
    }
  }
  return { entries, exits: [...exits.values()] };
}

/**
 * Nodes a link dropped on subgraph card `groupId` goes to: its entries when it has some, else its first nodes (those
 * nothing inside it links into).
 */
function groupDropTargets(groupId: string): string[] {
  const ports = portsCache.get(groupId) ?? groupPorts(groupId);
  if (ports.entries.length > 0) return [...ports.entries];
  const inner = nodesInside(groupId);
  const linked = new Set<string>();
  for (const n of inner) for (const t of nodeSuccessors(n)) if (t !== n.id) linked.add(t);
  const roots = inner.filter((n) => !linked.has(n.id)).map((n) => n.id);
  if (roots.length > 0 || inner.length === 0) return roots;
  return [[...inner].sort((a, b) => a.x - b.x || a.y - b.y)[0].id];
}

/** "#n3 Dialogue · Villager" style label of a node. */
function nodeShortLabel(id: string): string {
  const n = findNode(id);
  if (!n) return `#${id}`;
  if (n.type === 'line' && n.speakerId) return `#${n.id} ${findParticipant(n.speakerId)?.name || n.speakerId}`;
  return `#${n.id} ${SEQUENCE_NODE_SPECS.find((s) => s.type === n.type)?.label ?? n.type}`;
}

/** Label of an output slot beyond the node itself ('' for a single output). */
function slotLabel(node: SequenceNodeDef, slot: string): string {
  if (node.type === 'choice') return node.choices.find((c) => c.id === slot)?.text || slot;
  if (node.type === 'ifVariable') return slot === 'else' ? 'False' : 'True';
  return '';
}

function levelKey(groupId: string): string {
  return `${activeSequence?.id ?? ''}|${groupId}`;
}

/** Shows level `groupId` ('' = top); centres `focusId` there, or restores the level's camera (or frames it). */
function enterLevel(groupId: string, focusId?: string): void {
  if (!activeSequence) return;
  if (groupId && !findGroup(groupId)) groupId = '';
  levelViews.set(levelKey(currentGroup), { panX, panY, zoom });
  closeSpawnMenu();
  currentGroup = groupId;
  selectedNodes.clear();
  renderGraph();
  syncToolbar();
  const saved = levelViews.get(levelKey(groupId));
  if (focusId) focusItem(focusId);
  else if (saved) {
    ({ panX, panY, zoom } = saved);
    applyWorldTransform();
    renderWires();
  } else {
    fitGraphToView();
  }
}

/** Opens subgraph `groupId` (its card double-clicked). */
function openGroup(groupId: string): void {
  if (!findGroup(groupId)) return;
  enterLevel(groupId);
  select({ kind: 'sequence' });
}

/** Back to the level holding the open subgraph, with its card selected. */
function goUp(): void {
  if (!currentGroup) return;
  const from = currentGroup;
  enterLevel(findGroup(from)?.group ?? '');
  select({ kind: 'group', groupId: from });
}

/** Pans (same zoom) so the card of `id` sits in the middle of the free stage area. */
function focusItem(id: string): void {
  const item = findItem(id);
  if (!item) return;
  const card = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${id}"]`);
  const w = card?.offsetWidth ?? 250;
  const h = card?.offsetHeight ?? 110;
  const vp = getUnobstructedStageRect();
  panX = Math.round(vp.left + vp.width * 0.5 - (item.x + w * 0.5) * zoom);
  panY = Math.round(vp.top + vp.height * 0.5 - (item.y + h * 0.5) * zoom);
  applyWorldTransform();
  renderWires();
}

/** Top-left of the stage bar: ⬑ Up and the path of open subgraphs (each one clickable). */
function renderCrumbs(): void {
  crumbsEl.replaceChildren();
  const seq = activeSequence;
  crumbsEl.classList.toggle('hidden', !seq || !currentGroup);
  if (!seq || !currentGroup) return;
  const up = el('button', 'dbg-btn mini crumb-up', '⬑ Up');
  up.title = 'Back to the level above (Esc)';
  up.addEventListener('mousedown', (e) => e.preventDefault());
  up.addEventListener('click', goUp);
  crumbsEl.append(up);
  const chain = groupChain(seq, currentGroup).reverse();
  const top = el('button', 'crumb', seq.name || 'Top');
  top.title = 'Top level of the sequence';
  top.addEventListener('click', () => enterLevel(''));
  crumbsEl.append(top);
  for (const gid of chain) {
    crumbsEl.append(el('span', 'crumb-sep', '›'));
    const g = findGroup(gid);
    const b = el('button', `crumb${gid === currentGroup ? ' current' : ''}`, g?.name || gid);
    b.addEventListener('click', () => enterLevel(gid));
    crumbsEl.append(b);
  }
}

// ---------- Node Cards & Sockets ----------

/** Link list of an output slot ('next', 'else' (If variable's False) or a choice id); every linked node starts together. */
function socketTargets(node: SequenceNodeDef, slotKey: string): string[] {
  if (slotKey === 'next') return node.next;
  if (slotKey === 'else' && node.type === 'ifVariable') return (node.elseNext ??= []);
  return node.choices.find((c) => c.id === slotKey)?.next ?? [];
}

function addLink(node: SequenceNodeDef, slotKey: string, targetId: string): void {
  const list = socketTargets(node, slotKey);
  if (!list.includes(targetId)) list.push(targetId);
}

/** Removes one link (or all of the slot's when `targetId` is null). */
function removeLink(node: SequenceNodeDef, slotKey: string, targetId: string | null): void {
  const list = socketTargets(node, slotKey);
  if (targetId === null) list.length = 0;
  else {
    const i = list.indexOf(targetId);
    if (i >= 0) list.splice(i, 1);
  }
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
  const primary = selectedItemId();
  nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
    const id = card.dataset.nodeId ?? '';
    card.classList.toggle('selected', selectedNodes.has(id));
    card.classList.toggle('primary', id === primary && selectedNodes.size > 1);
  });
}

/** Replaces (or, `additive`, extends) the selection of nodes / subgraphs; the Inspector shows `primary`. */
function selectNodes(ids: readonly string[], additive: boolean, primary?: string): void {
  if (!additive) selectedNodes.clear();
  for (const id of ids) selectedNodes.add(id);
  const cur = selectedItemId();
  const keep = cur && selectedNodes.has(cur) ? cur : undefined;
  const main = primary ?? keep ?? ids[ids.length - 1] ?? [...selectedNodes].pop();
  if (main) select(itemSelection(main), true);
  else select({ kind: 'sequence' });
}

/** Shift / Ctrl + click on a card: adds it to the selection, or takes it out. */
function toggleNodeSelected(id: string): void {
  if (!selectedNodes.has(id)) {
    selectNodes([id], true, id);
    return;
  }
  selectedNodes.delete(id);
  const rest = [...selectedNodes];
  if (selectedItemId() === id) {
    if (rest.length > 0) select(itemSelection(rest[rest.length - 1]), true);
    else select({ kind: 'sequence' });
  } else {
    updateNodeSelectionClasses();
  }
}

/** Socket elements of the cards on screen, by `out|node|<id>|<slot>`, `in|node|<id>`, `out|exit|<group>|<key>` and
 *  `in|entry|<group>|<node>`. */
const socketEls = new Map<string, HTMLElement>();
/** Ports of the subgraphs on screen, rebuilt with the graph. */
const portsCache = new Map<string, GroupPorts>();

function renderGraph(): void {
  nodesEl.replaceChildren();
  wiresSvg.replaceChildren();
  socketEls.clear();
  portsCache.clear();
  if (activeSequence && currentGroup && !findGroup(currentGroup)) currentGroup = '';
  renderCrumbs();
  if (!activeSequence) return;

  const ids = new Set(levelItems().map((i) => i.id));
  for (const id of [...selectedNodes]) if (!ids.has(id)) selectedNodes.delete(id);
  const starts = new Set(startNodes(activeSequence));

  for (const node of levelNodes()) nodesEl.append(buildNodeCard(node, starts));
  for (const g of levelGroups()) {
    portsCache.set(g.id, groupPorts(g.id));
    nodesEl.append(buildGroupCard(g, starts));
  }

  updateNodeSelectionClasses();
  renderWires();
  refreshValidation();
  updateSimHighlights();
}

/** An output socket of `node`'s `slot` on its own card. */
function makeOutSocket(node: SequenceNodeDef, slot: string, title: string): HTMLElement {
  const outSock = el('div', `node-socket out${socketTargets(node, slot).length > 0 ? ' connected' : ' end'}`);
  outSock.dataset.outNode = node.id;
  outSock.dataset.outSlot = slot;
  outSock.title = title;
  socketEls.set(`out|node|${node.id}|${slot}`, outSock);
  wireOutputSocketDrag(outSock, node.id, (t) => addLink(node, slot, t), {
    has: () => socketTargets(node, slot).length > 0,
    clear: () => removeLink(node, slot, null),
  });
  return outSock;
}

function buildNodeCard(node: SequenceNodeDef, starts: ReadonlySet<string>): HTMLElement {
  const card = el('div', `dlg-node type-${node.type}${selectedNodes.has(node.id) ? ' selected' : ''}`);
  card.dataset.nodeId = node.id;
  card.style.left = `${node.x}px`;
  card.style.top = `${node.y}px`;

  // Left Input Socket
  const inSock = el('div', 'node-socket in');
  inSock.dataset.inNode = node.id;
  inSock.title = `Input (${node.id})`;
  socketEls.set(`in|node|${node.id}`, inSock);
  card.append(inSock);

  // Header
  const head = el('div', 'node-head');
  const action = ACTION_CARDS[node.type];
  const isAction = !!action;
  const part = !isAction && node.speakerId ? findParticipant(node.speakerId) : undefined;
  const portrait = el('div', 'node-portrait');
  if (action) portrait.append(el('span', `node-action-icon ${action.cls}`, action.icon));
  else portrait.append(createAvatarContent(part, 'node-portrait-empty'));

  const headText = el('div', 'node-head-text');
  const speakerEl = action
    ? el('div', 'node-speaker', SEQUENCE_NODE_SPECS.find((sp) => sp.type === node.type)?.label ?? node.type)
    : el(
        'div',
        `node-speaker${part ? '' : ' unassigned'}`,
        part ? part.name || part.id : 'Drop participant...',
      );
  const sub = el('div', 'node-sub');
  sub.append(el('span', undefined, `#${node.id}`));
  if (!isAction && node.textStyle && node.textStyle !== DEFAULT_DIALOGUE_TEXT_STYLE) {
    sub.append(el('span', undefined, `· ${node.textStyle}`));
  }
  headText.append(speakerEl, sub);
  head.append(portrait, headText);

  if (starts.has(node.id)) {
    const badge = el('span', 'node-badge start', 'START');
    badge.title = starts.size > 1
      ? 'Nothing links into this node: it starts the sequence, together with the other START nodes'
      : 'Nothing links into this node: the sequence starts here';
    head.append(badge);
  }
  if (node.type === 'choice') {
    head.append(el('span', 'node-badge choice', 'DECISION'));
  }
  if (action) {
    head.append(el('span', `node-badge ${action.cls}`, SEQUENCE_NODE_SPECS.find((sp) => sp.type === node.type)?.badge ?? ''));
  }
  card.append(head);

  // Body + Output Socket(s)
  if (action) {
    const body = el('div', 'node-body');
    action.fill(body, node);
    card.append(body);
    if (node.type === 'ifVariable') {
      const wrap = el('div', 'node-choices');
      for (const [slot, label] of [['next', 'True'], ['else', 'False']] as const) {
        const row = el('div', `node-choice-row branch-${slot}`);
        row.append(el('span', 'node-choice-txt', label));
        row.append(makeOutSocket(node, slot, `${label}: drag to connect or create node`));
        wrap.append(row);
      }
      card.append(wrap);
    } else {
      body.append(makeOutSocket(node, 'next', 'Drag to connect or create next node'));
    }
  } else if (node.type === 'line') {
    const hasText = node.text.trim().length > 0;
    const body = el('div', `node-body${hasText ? '' : ' empty-text'}`, hasText ? node.text : 'Empty dialogue line...');
    body.append(makeOutSocket(node, 'next', 'Drag to connect or create next node'));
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
      row.append(makeOutSocket(node, ch.id, `Choice ${idx + 1}: drag to connect or create node`));
      choicesWrap.append(row);
    });
    card.append(choicesWrap);
  }

  // Dragging a participant onto this node assigns speakerId
  card.addEventListener('dragover', (e) => {
    if (isAction || isSimulating() || !e.dataTransfer?.types.includes(DRAG_PARTICIPANT)) return;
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

  wireCardInteractions(card, node);
  return card;
}

/** A subgraph's card in its parent level: name, size, entry sockets (left) and exit sockets (right). */
function buildGroupCard(g: SequenceGroupDef, starts: ReadonlySet<string>): HTMLElement {
  const ports = portsCache.get(g.id) ?? groupPorts(g.id);
  const card = el('div', `dlg-node type-group${selectedNodes.has(g.id) ? ' selected' : ''}`);
  card.dataset.nodeId = g.id;
  card.dataset.group = '1';
  card.style.left = `${g.x}px`;
  card.style.top = `${g.y}px`;

  const inner = nodesInside(g.id);
  if (ports.entries.length === 0) {
    // No link comes in yet: one plain input, a drop on the card links to its first nodes
    const inSock = el('div', 'node-socket in');
    inSock.title = 'Drop a link here: it goes to the subgraph\'s first nodes';
    card.append(inSock);
  }

  const head = el('div', 'node-head');
  const portrait = el('div', 'node-portrait');
  portrait.append(el('span', 'node-action-icon group', '▦'));
  const headText = el('div', 'node-head-text');
  headText.append(el('div', 'node-speaker', g.name || 'Subgraph'));
  const sub = el('div', 'node-sub');
  const innerGroups = groupsInside(g.id).length;
  sub.append(el('span', undefined, `#${g.id} · ${inner.length} node${inner.length === 1 ? '' : 's'}${innerGroups ? ` · ${innerGroups} sub` : ''}`));
  headText.append(sub);
  head.append(portrait, headText);
  if (inner.some((n) => starts.has(n.id))) {
    const badge = el('span', 'node-badge start', 'START');
    badge.title = 'A node inside starts the sequence';
    head.append(badge);
  }
  head.append(el('span', 'node-badge group', 'SUBGRAPH'));
  card.append(head);

  const portsEl = el('div', 'group-ports');
  const rows = Math.max(ports.entries.length, ports.exits.length);
  for (let i = 0; i < rows; i++) {
    const row = el('div', 'group-port-row');
    const entry = ports.entries[i];
    const left = el('div', 'group-port in');
    if (entry) {
      left.dataset.entry = entry;
      const sock = el('div', 'node-socket in connected');
      sock.title = `Goes into ${nodeShortLabel(entry)}`;
      socketEls.set(`in|entry|${g.id}|${entry}`, sock);
      left.append(sock, el('span', 'group-port-lbl', nodeShortLabel(entry)));
    }
    const exit = ports.exits[i];
    const right = el('div', 'group-port out');
    if (exit) {
      const extra = slotLabel(exit.src, exit.slot);
      right.append(el('span', 'group-port-lbl', `${nodeShortLabel(exit.src.id)}${extra ? ` · ${extra}` : ''}`));
      const sock = el('div', 'node-socket out connected');
      sock.dataset.exit = exit.key;
      sock.title = `Output of ${nodeShortLabel(exit.src.id)}${extra ? ` (${extra})` : ''}: drag to connect it to more nodes`;
      socketEls.set(`out|exit|${g.id}|${exit.key}`, sock);
      wireOutputSocketDrag(sock, g.id, (t) => addLink(exit.src, exit.slot, t), {
        has: () => true,
        clear: () => {
          for (const t of exit.outside) removeLink(exit.src, exit.slot, t);
        },
      });
      right.append(sock);
    }
    row.append(left, right);
    portsEl.append(row);
  }
  if (rows === 0) portsEl.append(el('div', 'group-hint', inner.length ? 'No links in or out yet' : 'Empty'));
  card.append(portsEl);
  card.append(el('div', 'group-hint', 'Double-click to open'));

  card.addEventListener('dblclick', (e) => {
    if ((e.target as HTMLElement).classList.contains('node-socket')) return;
    e.stopPropagation();
    openGroup(g.id);
  });
  wireCardInteractions(card, g);
  return card;
}

/** Click / drag on a node or subgraph card: selects it (Shift / Ctrl toggles), dragging moves every selected card. */
function wireCardInteractions(card: HTMLElement, item: GraphItem): void {
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || spaceHeld) return;
    if ((e.target as HTMLElement).classList.contains('node-socket')) return;
    closeSpawnMenu();
    e.stopPropagation();
    e.preventDefault();
    card.setPointerCapture(e.pointerId);

    // Shift / Ctrl + click adds the card to the selection or takes it out (no drag)
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      toggleNodeSelected(item.id);
      return;
    }
    if (selectedNodes.has(item.id) && selectedNodes.size > 1) {
      if (selectedItemId() !== item.id) select(itemSelection(item.id), true);
    } else if (selectedItemId() !== item.id || selectedNodes.size > 1) {
      select(itemSelection(item.id));
    }
    if (isSimulating()) return; // cards can be selected, not moved

    // Every selected card moves with this one (Shift snaps this one to 16 px, the others keep their offsets)
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const moving = levelItems()
      .filter((i) => selectedNodes.has(i.id))
      .map((i) => ({ i, x: i.x, y: i.y, card: nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${i.id}"]`) }));
    const startX = item.x;
    const startY = item.y;

    const onMove = (ev: PointerEvent) => {
      let nx = startX + (ev.clientX - startClientX) / zoom;
      let ny = startY + (ev.clientY - startClientY) / zoom;
      if (ev.shiftKey) {
        nx = Math.round(nx / 16) * 16;
        ny = Math.round(ny / 16) * 16;
      } else {
        nx = Math.round(nx);
        ny = Math.round(ny);
      }
      if (nx === item.x && ny === item.y) return;
      const dx = nx - startX;
      const dy = ny - startY;
      for (const m of moving) {
        m.i.x = m.x + dx;
        m.i.y = m.y + dy;
        if (m.card) {
          m.card.style.left = `${m.i.x}px`;
          m.card.style.top = `${m.i.y}px`;
        }
      }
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
}

/** Re-checks the active sequence and marks its problem nodes red (cheap: runs after every edit). */
function refreshValidation(): void {
  issues = activeSequence ? validateSequence(activeSequence, declaredVariables()) : [];
  const bad = new Map<string, string[]>();
  const warned = new Map<string, string[]>();
  for (const i of issues) {
    const into = i.warning ? warned : bad;
    for (const id of i.nodeIds) into.set(id, [...(into.get(id) ?? []), i.message]);
  }
  nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
    const id = card.dataset.nodeId ?? '';
    // A subgraph card shows the problems of every node inside it
    const ids = card.dataset.group ? nodesInside(id).map((n) => n.id) : [id];
    const msgs = ids.flatMap((x) => bad.get(x) ?? []);
    const warns = ids.flatMap((x) => warned.get(x) ?? []);
    card.classList.toggle('invalid', msgs.length > 0);
    card.classList.toggle('warned', msgs.length === 0 && warns.length > 0);
    card.title = [...new Set([...msgs, ...warns])].join('\n');
  });
  syncSimControls();
  const meta = dlgListEl.querySelector<HTMLElement>('.ol-row.active .ol-issues');
  if (meta) setIssueBadge(meta, issues);
}

/** The sequence list's issue badge: problems (red, the game won't start it) or only warnings (amber). */
function setIssueBadge(badge: HTMLElement, list: readonly SequenceIssue[]): void {
  const errors = blockingIssues(list).length;
  const warnings = list.length - errors;
  badge.textContent = errors > 0 ? `${errors}⚠` : warnings > 0 ? `${warnings}!` : '';
  badge.classList.toggle('warn-only', errors === 0 && warnings > 0);
  badge.title = errors > 0
    ? `${errors} problem(s): the game won't start this sequence`
    : warnings > 0 ? `${warnings} warning(s): it plays, but something looks wrong` : '';
}

/** Help boxes for the problems about `nodeId` (all problems when null). */
function appendIssueBoxes(parent: HTMLElement, nodeId: string | null): void {
  for (const i of issues) {
    if (nodeId !== null && !i.nodeIds.includes(nodeId)) continue;
    const box = el('div', `helpbox ${i.warning ? 'warning' : 'error'}`);
    box.append(el('b', undefined, '⚠ '), document.createTextNode(i.message));
    if (nodeId === null && i.nodeIds.length > 0) {
      box.style.cursor = 'pointer';
      box.title = 'Select the node';
      box.addEventListener('click', () => select({ kind: 'node', nodeId: i.nodeIds[0] }));
    }
    parent.append(box);
  }
}

function renderWires(): void {
  wiresSvg.replaceChildren();
  const seq = activeSequence;
  if (!seq) return;

  // Mark connected input sockets
  const connectedInputs = new Set<string>();
  for (const node of seq.nodes) {
    for (const id of nodeSuccessors(node)) connectedInputs.add(id);
  }
  nodesEl.querySelectorAll<HTMLElement>('.node-socket.in[data-in-node]').forEach((s) => {
    s.classList.toggle('connected', connectedInputs.has(s.dataset.inNode ?? ''));
  });

  // Links drawn between the same two sockets (e.g. into a subgraph card) share one wire
  interface Bundle { outEl: HTMLElement; inEl: HTMLElement; links: { node: SequenceNodeDef; slot: string; target: string }[] }
  const bundles = new Map<HTMLElement, Map<HTMLElement, Bundle>>();
  for (const node of seq.nodes) {
    const srcRep = repAt(node.id);
    for (const out of nodeOutputs(node)) {
      for (const target of out.targets) {
        const tgtRep = repAt(target);
        // Links crossing the border of the open subgraph show only in the level above (on its card's sockets)
        if (!srcRep || !tgtRep) continue;
        if (srcRep.kind === 'group' && tgtRep.kind === 'group' && srcRep.id === tgtRep.id) continue;
        const outEl = srcRep.kind === 'node'
          ? socketEls.get(`out|node|${node.id}|${out.slot}`)
          : socketEls.get(`out|exit|${srcRep.id}|${node.id}:${out.slot}`);
        const inEl = tgtRep.kind === 'node'
          ? socketEls.get(`in|node|${target}`)
          : socketEls.get(`in|entry|${tgtRep.id}|${target}`);
        if (!outEl || !inEl) continue;
        let byIn = bundles.get(outEl);
        if (!byIn) bundles.set(outEl, (byIn = new Map()));
        let b = byIn.get(inEl);
        if (!b) byIn.set(inEl, (b = { outEl, inEl, links: [] }));
        b.links.push({ node, slot: out.slot, target });
      }
    }
  }

  for (const byIn of bundles.values()) {
    for (const b of byIn.values()) {
      const p1 = socketCenterWorld(b.outEl);
      const p2 = socketCenterWorld(b.inEl);
      const d = bezierPath(p1.x, p1.y, p2.x, p2.y);

      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'wire-group');
      g.setAttribute('data-link', b.links.map((l) => `${l.node.id}>${l.target}`).join(' '));

      const vis = document.createElementNS(SVG_NS, 'path');
      vis.setAttribute('class', 'wire-path');
      vis.setAttribute('d', d);

      const hit = document.createElementNS(SVG_NS, 'path');
      hit.setAttribute('class', 'wire-hit');
      hit.setAttribute('d', d);
      const title = document.createElementNS(SVG_NS, 'title');
      title.textContent = b.links.length > 1 ? `Click wire to disconnect (${b.links.length} links)` : 'Click wire to disconnect';
      hit.appendChild(title);
      hit.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isSimulating()) return;
        for (const l of b.links) removeLink(l.node, l.slot, l.target);
        renderGraph();
        if (b.links.some((l) => l.node.id === selectedItemId())) renderInspector();
        edited();
      });

      g.append(vis, hit);
      wiresSvg.appendChild(g);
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

/**
 * Where a link dragged from an output and released at (clientX, clientY) goes: a node card (its input) or a subgraph
 * card (the entry under the pointer, else its entries / first nodes). `anchor` is the socket the draft wire snaps to.
 * Null over nothing (or its own card).
 */
function dropTargetAt(clientX: number, clientY: number, ownerId: string): { ids: string[]; anchor: HTMLElement | null; card: HTMLElement } | null {
  const under = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  if (!under) return null;
  const card = under.closest<HTMLElement>('.dlg-node');
  const id = card?.dataset.nodeId;
  if (!card || !id || id === ownerId) return null;
  if (card.dataset.group) {
    const row = under.closest<HTMLElement>('[data-entry]');
    if (row?.dataset.entry) return { ids: [row.dataset.entry], anchor: row.querySelector<HTMLElement>('.node-socket.in'), card };
    const ids = groupDropTargets(id);
    return ids.length > 0 ? { ids, anchor: card.querySelector<HTMLElement>('.node-socket.in'), card } : null;
  }
  return { ids: [id], anchor: card.querySelector<HTMLElement>(':scope > .node-socket.in'), card };
}

/** What an output socket's "Disconnect all" does (null: the socket offers none). */
interface SocketLinks {
  has: () => boolean;
  clear: () => void;
}

// Pulling from an output socket ● ("la bolita")
function wireOutputSocketDrag(sockEl: HTMLElement, ownerId: string, link: (targetId: string) => void, links: SocketLinks | null): void {
  sockEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !activeSequence || isSimulating()) return;
    closeSpawnMenu();
    e.stopPropagation();
    e.preventDefault();
    sockEl.setPointerCapture(e.pointerId);

    const start = socketCenterWorld(sockEl);
    const draft = document.createElementNS(SVG_NS, 'path');
    draft.setAttribute('class', 'wire-draft');
    wiresSvg.appendChild(draft);

    let snap: string[] | null = null;
    const clearSnapHighlight = () => {
      nodesEl.querySelectorAll('.snap-target').forEach((n) => n.classList.remove('snap-target'));
    };

    const onMove = (ev: PointerEvent) => {
      clearSnapHighlight();
      snap = null;
      let end = screenToWorld(ev.clientX, ev.clientY);
      const hit = dropTargetAt(ev.clientX, ev.clientY, ownerId);
      if (hit) {
        snap = hit.ids;
        hit.card.classList.add('snap-target');
        if (hit.anchor) end = socketCenterWorld(hit.anchor);
      }
      draft.setAttribute('d', bezierPath(start.x, start.y, end.x, end.y));
    };

    const onUp = (ev: PointerEvent) => {
      clearSnapHighlight();
      sockEl.removeEventListener('pointermove', onMove);
      sockEl.removeEventListener('pointerup', onUp);
      sockEl.removeEventListener('pointercancel', onUp);
      draft.remove();

      if (snap) {
        for (const id of snap) link(id);
        renderGraph();
        if (!isTextEditing(document.activeElement)) renderInspector();
        edited();
        return;
      }

      // Released on empty space -> open floating Create Node menu at cursor
      const dropWorld = screenToWorld(ev.clientX, ev.clientY);
      openSpawnMenu(ev.clientX, ev.clientY, {
        link,
        links,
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

// ---------- Selection Box ----------

const selectBoxEl = el('div');
selectBoxEl.id = 'select-box';
selectBoxEl.className = 'hidden';
stageEl.append(selectBoxEl);

/** LMB drag on the graph background draws a box; cards it touches get selected on release. A click deselects. */
function beginSelectionBox(e: PointerEvent): void {
  closeSpawnMenu();
  e.preventDefault();
  stageEl.setPointerCapture(e.pointerId);
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  const sr = stageEl.getBoundingClientRect();
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  let box = { l: x0, t: y0, r: x0, b: y0 };

  const onMove = (ev: PointerEvent) => {
    if (!moved && Math.abs(ev.clientX - x0) <= 3 && Math.abs(ev.clientY - y0) <= 3) return;
    moved = true;
    box = { l: Math.min(x0, ev.clientX), t: Math.min(y0, ev.clientY), r: Math.max(x0, ev.clientX), b: Math.max(y0, ev.clientY) };
    selectBoxEl.classList.remove('hidden');
    selectBoxEl.style.left = `${box.l - sr.left}px`;
    selectBoxEl.style.top = `${box.t - sr.top}px`;
    selectBoxEl.style.width = `${box.r - box.l}px`;
    selectBoxEl.style.height = `${box.b - box.t}px`;
  };
  const onUp = () => {
    stageEl.removeEventListener('pointermove', onMove);
    stageEl.removeEventListener('pointerup', onUp);
    stageEl.removeEventListener('pointercancel', onUp);
    selectBoxEl.classList.add('hidden');
    if (!moved) {
      // While simulating, a click on the stage advances the sequence like a click in the game
      if (sim?.hud.active) sim.hud.confirm();
      else if (!additive) select({ kind: 'sequence' });
      return;
    }
    const hits: string[] = [];
    nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
      const r = card.getBoundingClientRect();
      if (r.right >= box.l && r.left <= box.r && r.bottom >= box.t && r.top <= box.b) hits.push(card.dataset.nodeId ?? '');
    });
    if (hits.length > 0 || !additive) selectNodes(hits, additive);
  };
  stageEl.addEventListener('pointermove', onMove);
  stageEl.addEventListener('pointerup', onUp);
  stageEl.addEventListener('pointercancel', onUp);
}

// ---------- Floating Menus (spawn / card context menu) ----------

function menuItem(title: string, desc: string, onClick: () => void, opts: { danger?: boolean; disabled?: boolean } = {}): HTMLButtonElement {
  const btn = el('button', `spawn-item${opts.danger ? ' danger' : ''}`);
  btn.disabled = !!opts.disabled;
  btn.append(el('span', 'spawn-item-title', title), el('span', 'spawn-item-desc', desc));
  btn.addEventListener('click', () => {
    if (btn.disabled) return;
    onClick();
  });
  return btn;
}

/** Shows the floating menu at the cursor (kept inside the window). */
function showMenuAt(clientX: number, clientY: number): void {
  spawnMenuEl.classList.remove('hidden');
  const mw = spawnMenuEl.offsetWidth || 200;
  const mh = spawnMenuEl.offsetHeight || 160;
  spawnMenuEl.style.left = `${Math.min(window.innerWidth - mw - 8, Math.max(8, clientX))}px`;
  spawnMenuEl.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(48, clientY))}px`;
}

function openSpawnMenu(clientX: number, clientY: number, ctx: PendingSpawn): void {
  if (!activeSequence) return;
  pendingSpawn = ctx;
  renderWires();

  spawnMenuEl.replaceChildren();
  spawnMenuEl.append(el('div', 'spawn-head', ctx.link ? 'Connect to new...' : 'Create node...'));

  if (!ctx.link && readClipboard()) {
    const at = { x: ctx.worldX, y: ctx.worldY - 18 };
    spawnMenuEl.append(menuItem('Paste', `${clipboardSummary()} here (Ctrl+V)`, () => {
      closeSpawnMenu();
      pasteClipboard(at);
    }));
    spawnMenuEl.append(el('div', 'spawn-sep'));
  }

  for (const spec of SEQUENCE_NODE_SPECS) {
    spawnMenuEl.append(menuItem(spec.label, spec.description, () => spawnNodeFromMenu(spec.type)));
  }

  if (ctx.links?.has()) {
    const links = ctx.links;
    spawnMenuEl.append(menuItem('Disconnect all', 'Remove every link of this output', () => {
      links.clear();
      closeSpawnMenu();
      renderGraph();
      renderInspector();
      edited();
    }, { danger: true }));
  }

  showMenuAt(clientX, clientY);
}

/** Right-click on a card: copy / paste / subgraph actions on the selected cards. */
function openItemMenu(clientX: number, clientY: number): void {
  if (!activeSequence || selectedNodes.size === 0) return;
  pendingSpawn = null;
  const ids = [...selectedNodes];
  const single = ids.length === 1 ? findGroup(ids[0]) : undefined;
  const what = ids.length === 1 ? (single ? `subgraph "${single.name}"` : nodeShortLabel(ids[0])) : `${ids.length} items`;
  const at = screenToWorld(clientX, clientY);

  spawnMenuEl.replaceChildren();
  spawnMenuEl.append(el('div', 'spawn-head', what));
  spawnMenuEl.append(menuItem('Copy', 'Ctrl+C', () => {
    closeSpawnMenu();
    copySelection();
  }));
  spawnMenuEl.append(menuItem('Cut', 'Ctrl+X', () => {
    closeSpawnMenu();
    if (copySelection()) deleteItems(ids);
  }));
  spawnMenuEl.append(menuItem('Paste', readClipboard() ? `${clipboardSummary()} (Ctrl+V)` : 'Nothing copied yet', () => {
    closeSpawnMenu();
    pasteClipboard(at);
  }, { disabled: !readClipboard() }));
  spawnMenuEl.append(el('div', 'spawn-sep'));
  spawnMenuEl.append(menuItem('Create subgraph', 'Put the selection inside a new named subgraph (Ctrl+G)', () => {
    closeSpawnMenu();
    createSubgraph(ids);
  }));
  if (single) {
    spawnMenuEl.append(menuItem('Open subgraph', 'Edit what is inside (double-click)', () => {
      closeSpawnMenu();
      openGroup(single.id);
    }));
    spawnMenuEl.append(menuItem('Ungroup', 'Put its contents back in this level', () => {
      closeSpawnMenu();
      ungroup(single.id);
    }));
  }
  spawnMenuEl.append(el('div', 'spawn-sep'));
  spawnMenuEl.append(menuItem('Delete', 'Del', () => {
    closeSpawnMenu();
    deleteItems(ids);
  }, { danger: true }));

  showMenuAt(clientX, clientY);
}

function closeSpawnMenu(): void {
  if (!pendingSpawn && spawnMenuEl.classList.contains('hidden')) return;
  pendingSpawn = null;
  spawnMenuEl.classList.add('hidden');
  renderWires();
}

/** Adds `node` to the level on screen. */
function addNodeHere(node: SequenceNodeDef): void {
  if (!activeSequence) return;
  if (currentGroup) node.group = currentGroup;
  activeSequence.nodes.push(node);
}

function spawnNodeFromMenu(type: SequenceNodeType): void {
  if (!activeSequence || !pendingSpawn) return;
  const ctx = pendingSpawn;
  const node = createSequenceNode(type, nextNodeId(activeSequence), ctx.worldX, ctx.worldY - 18);
  addNodeHere(node);
  ctx.link?.(node.id);

  pendingSpawn = null;
  spawnMenuEl.classList.add('hidden');
  renderGraph();
  renderSequenceList();
  select({ kind: 'node', nodeId: node.id });
  edited();

  // Convenience: focus text box immediately when spawning a new Dialogue line (or the variable of a variable node)
  if (type === 'line') {
    inspectorEl.querySelector<HTMLTextAreaElement>('[data-node-text]')?.focus();
  } else if (type === 'setVariable' || type === 'ifVariable') {
    inspectorEl.querySelector<HTMLInputElement>('[data-var-name]')?.focus();
  }
}

window.addEventListener('pointerdown', (e) => {
  if (!spawnMenuEl.classList.contains('hidden') && !spawnMenuEl.contains(e.target as Node)) {
    closeSpawnMenu();
  }
});

// ---------- Node Operations ----------

function deleteNode(node: SequenceNodeDef): void {
  deleteItems([node.id]);
}

/** Deletes nodes and subgraphs (a subgraph with everything inside it), and every link into them. */
function deleteItems(ids: readonly string[]): void {
  const seq = activeSequence;
  if (!seq || ids.length === 0) return;
  const goneGroups = new Set<string>();
  for (const id of ids) {
    if (!findGroup(id)) continue;
    goneGroups.add(id);
    for (const g of groupsInside(id)) goneGroups.add(g.id);
  }
  const gone = new Set(ids.filter((id) => findNode(id)));
  for (const n of seq.nodes) if (n.group && goneGroups.has(n.group)) gone.add(n.id);
  if (gone.size === 0 && goneGroups.size === 0) return;
  seq.nodes = seq.nodes.filter((n) => !gone.has(n.id));
  seq.groups = seq.groups.filter((g) => !goneGroups.has(g.id));
  removeLinksTo(seq, gone);

  renderGraph();
  renderCastBar();
  renderSequenceList();
  select({ kind: 'sequence' });
  edited();
}

function duplicateNode(node: SequenceNodeDef): void {
  if (!activeSequence) return;
  const copy = structuredClone(node);
  copy.id = nextNodeId(activeSequence);
  copy.x += 36;
  copy.y += 36;
  copy.next = [];
  if (copy.elseNext) copy.elseNext = [];
  for (const ch of copy.choices) ch.next = [];
  activeSequence.nodes.push(copy);
  renderGraph();
  renderSequenceList();
  select({ kind: 'node', nodeId: copy.id });
  edited();
}

// ---------- Subgraphs: create / ungroup ----------

/** Puts nodes / subgraphs `ids` (of the level on screen) into a new subgraph placed where they were. */
function createSubgraph(ids: readonly string[]): void {
  const seq = activeSequence;
  if (!seq || isSimulating()) return;
  const items = ids.map(findItem).filter((i): i is GraphItem => !!i && (i.group ?? '') === currentGroup);
  if (items.length === 0) return;
  const id = nextGroupId(seq);
  let n = seq.groups.length + 1;
  while (seq.groups.some((g) => g.name === `Subgraph ${n}`)) n++;
  const g: SequenceGroupDef = {
    id,
    name: `Subgraph ${n}`,
    x: Math.round(Math.min(...items.map((i) => i.x))),
    y: Math.round(Math.min(...items.map((i) => i.y))),
    ...(currentGroup ? { group: currentGroup } : {}),
  };
  seq.groups.push(g);
  for (const item of items) item.group = id;
  renderGraph();
  select({ kind: 'group', groupId: id });
  edited();
  const name = inspectorEl.querySelector<HTMLInputElement>('[data-group-name]');
  name?.focus();
  name?.select();
}

/** Dissolves subgraph `groupId`: its contents go back to the level holding it, laid out where its card was. */
function ungroup(groupId: string): void {
  const seq = activeSequence;
  const g = findGroup(groupId);
  if (!seq || !g || isSimulating()) return;
  const children: GraphItem[] = [
    ...seq.nodes.filter((n) => n.group === groupId),
    ...seq.groups.filter((x) => x.group === groupId),
  ];
  const dx = children.length > 0 ? g.x - Math.min(...children.map((c) => c.x)) : 0;
  const dy = children.length > 0 ? g.y - Math.min(...children.map((c) => c.y)) : 0;
  for (const c of children) {
    c.x += dx;
    c.y += dy;
    if (g.group) c.group = g.group;
    else delete c.group;
  }
  seq.groups = seq.groups.filter((x) => x.id !== groupId);
  renderGraph();
  selectNodes(children.filter((c) => (c.group ?? '') === currentGroup).map((c) => c.id), false);
  edited();
}

// ---------- Copy / Paste ----------
//
// Copies the selected cards (a subgraph with everything inside it) and the links between them; links to anything left
// out are dropped. The clipboard lives in localStorage, so it works across sequences, tabs and reloads.

const CLIPBOARD_KEY = 'jueguin.sequenceEditor.clipboard.v1';

interface GraphClipboard {
  kind: 'jueguin-sequence-graph';
  nodes: SequenceNodeDef[];
  groups: SequenceGroupDef[];
}

function readClipboard(): GraphClipboard | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null') as Partial<GraphClipboard> | null;
    if (!raw || raw.kind !== 'jueguin-sequence-graph' || !Array.isArray(raw.nodes) || !Array.isArray(raw.groups)) return null;
    if (raw.nodes.length === 0 && raw.groups.length === 0) return null;
    return raw as GraphClipboard;
  } catch {
    return null;
  }
}

function clipboardSummary(): string {
  const clip = readClipboard();
  if (!clip) return '';
  const n = clip.nodes.length;
  const g = clip.groups.length;
  return [n ? `${n} node${n === 1 ? '' : 's'}` : '', g ? `${g} subgraph${g === 1 ? '' : 's'}` : ''].filter(Boolean).join(' + ');
}

/** Copies the selected cards; false when nothing is selected. */
function copySelection(): boolean {
  const seq = activeSequence;
  if (!seq || selectedNodes.size === 0) return false;
  const groupIds = new Set<string>();
  for (const id of selectedNodes) {
    if (!findGroup(id)) continue;
    groupIds.add(id);
    for (const g of groupsInside(id)) groupIds.add(g.id);
  }
  const nodeIds = new Set(seq.nodes.filter((n) => selectedNodes.has(n.id) || (n.group && groupIds.has(n.group))).map((n) => n.id));
  const keep = (list: string[]) => list.filter((id) => nodeIds.has(id));
  const nodes = seq.nodes.filter((n) => nodeIds.has(n.id)).map((n) => {
    const c = structuredClone(n);
    c.next = keep(c.next);
    if (c.elseNext) c.elseNext = keep(c.elseNext);
    for (const ch of c.choices) ch.next = keep(ch.next);
    if (!c.group || !groupIds.has(c.group)) delete c.group;
    return c;
  });
  const groups = seq.groups.filter((g) => groupIds.has(g.id)).map((g) => {
    const c = structuredClone(g);
    if (!c.group || !groupIds.has(c.group)) delete c.group;
    return c;
  });
  const clip: GraphClipboard = { kind: 'jueguin-sequence-graph', nodes, groups };
  localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(clip));
  statusEl.textContent = `Copied ${clipboardSummary()}`;
  return true;
}

/** Pastes the clipboard into the level on screen, its top-left at `at` (world px), with new ids; selects it. */
function pasteClipboard(at: { x: number; y: number }): void {
  const seq = activeSequence;
  const clip = readClipboard();
  if (!seq || !clip || isSimulating()) return;
  const nodes = clip.nodes.map((n, i) => normalizeSequenceNode(n, `p${i + 1}`));
  const groups = clip.groups.map((g) => structuredClone(g));
  const nodeMap = new Map<string, string>();
  const groupMap = new Map<string, string>();
  // New ids, kept clear of each other as they are handed out
  const taken = { nodes: [...seq.nodes], groups: [...seq.groups] };
  for (const g of groups) {
    const id = nextGroupId({ ...seq, ...taken });
    groupMap.set(g.id, id);
    taken.groups.push({ ...g, id });
  }
  for (const n of nodes) {
    const id = nextNodeId({ ...seq, ...taken });
    nodeMap.set(n.id, id);
    taken.nodes.push({ ...n, id });
  }
  const top = [...nodes, ...groups].filter((i) => !i.group || !groupMap.has(i.group));
  const dx = top.length > 0 ? at.x - Math.min(...top.map((i) => i.x)) : 0;
  const dy = top.length > 0 ? at.y - Math.min(...top.map((i) => i.y)) : 0;
  const relink = (list: string[]) => list.filter((id) => nodeMap.has(id)).map((id) => nodeMap.get(id)!);
  const place = (item: GraphItem) => {
    const parent = item.group ? groupMap.get(item.group) : undefined;
    if (parent) {
      item.group = parent;
    } else {
      item.x = Math.round(item.x + dx);
      item.y = Math.round(item.y + dy);
      if (currentGroup) item.group = currentGroup;
      else delete item.group;
    }
  };
  for (const g of groups) {
    place(g);
    g.id = groupMap.get(g.id)!;
  }
  for (const n of nodes) {
    place(n);
    n.id = nodeMap.get(n.id)!;
    n.next = relink(n.next);
    if (n.elseNext) n.elseNext = relink(n.elseNext);
    for (const ch of n.choices) ch.next = relink(ch.next);
  }
  seq.nodes.push(...nodes);
  seq.groups.push(...groups);
  renderGraph();
  renderSequenceList();
  renderCastBar();
  selectNodes([...nodes, ...groups].filter((i) => (i.group ?? '') === currentGroup).map((i) => i.id), false);
  edited();
  statusEl.textContent = `Pasted ${clipboardSummary()}`;
}

/** Where Ctrl+V pastes: under the mouse when it is over the stage, else in the middle of the free stage area. */
function pastePoint(): { x: number; y: number } {
  if (stageMouse) return screenToWorld(stageMouse.x, stageMouse.y);
  const vp = getUnobstructedStageRect();
  const sr = stageEl.getBoundingClientRect();
  const w = screenToWorld(sr.left + vp.left + vp.width * 0.5, sr.top + vp.top + vp.height * 0.5);
  return { x: w.x - 120, y: w.y - 45 };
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

  if (!activeSequence) {
    const body = makeSection('Inspector');
    body.append(el('div', 'note', 'Select a sequence on the left or a participant below.'));
    return;
  }

  if (sel.kind === 'node') {
    const node = activeSequence.nodes.find((n) => n.id === sel.nodeId);
    if (node) {
      renderNodeInspector(activeSequence, node);
      return;
    }
  }
  if (sel.kind === 'group') {
    const g = findGroup(sel.groupId);
    if (g) {
      renderGroupInspector(g);
      return;
    }
  }

  renderSequenceInspector(activeSequence);
}

function renderGroupInspector(g: SequenceGroupDef): void {
  const actions = el('div', 'btn-row');
  const btnOpen = el('button', 'dbg-btn mini', 'Open');
  btnOpen.title = 'Edit what is inside (double-click the card)';
  btnOpen.addEventListener('click', () => openGroup(g.id));
  const btnUngroup = el('button', 'dbg-btn mini', 'Ungroup');
  btnUngroup.title = 'Put its contents back in this level';
  btnUngroup.addEventListener('click', () => ungroup(g.id));
  const btnDel = el('button', 'dbg-btn mini', 'Delete');
  btnDel.title = 'Delete the subgraph and everything inside it (Del)';
  btnDel.addEventListener('click', () => deleteItems([g.id]));
  actions.append(btnOpen, btnUngroup, btnDel);
  const sec = makeSection(`Subgraph · #${g.id}`, actions);

  const nameInput = el('input');
  nameInput.type = 'text';
  nameInput.value = g.name;
  nameInput.dataset.groupName = '1';
  nameInput.addEventListener('input', () => {
    g.name = nameInput.value;
    const title = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${g.id}"] .node-speaker`);
    if (title) title.textContent = g.name || 'Subgraph';
    renderCrumbs();
    edited();
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') nameInput.blur();
  });
  makeRow(sec, 'Name').append(nameInput);

  const inner = nodesInside(g.id);
  const ports = portsCache.get(g.id) ?? groupPorts(g.id);
  const innerIds = new Set(inner.map((n) => n.id));
  const own = issues.filter((i) => i.nodeIds.some((id) => innerIds.has(id)));
  for (const i of own) {
    const box = el('div', `helpbox ${i.warning ? 'warning' : 'error'}`);
    box.append(el('b', undefined, '⚠ '), document.createTextNode(i.message));
    box.style.cursor = 'pointer';
    box.title = 'Select the node';
    box.addEventListener('click', () => select({ kind: 'node', nodeId: i.nodeIds.find((id) => innerIds.has(id)) ?? i.nodeIds[0] }));
    sec.append(box);
  }
  const subs = groupsInside(g.id).length;
  sec.append(el('div', 'note', `${inner.length} node(s)${subs ? ` and ${subs} subgraph(s)` : ''} inside · ${ports.entries.length} input(s), ${ports.exits.length} output(s).`));
  sec.append(el('div', 'note', 'A subgraph only tidies up the graph: links still go from node to node and the game runs them as if the box weren\'t there. Links into it show as its inputs (left), links out of it as its outputs (right). Drop a wire on the card to link to its inputs (or to its first nodes when it has none).'));
}

function renderSequenceInspector(dlg: SequenceDef): void {
  const general = makeSection('Sequence');

  const nameInput = el('input');
  nameInput.type = 'text';
  nameInput.value = dlg.name;
  nameInput.addEventListener('input', () => {
    dlg.name = nameInput.value;
    renderSequenceList();
    edited();
  });
  makeRow(general, 'Name').append(nameInput);

  const idInput = el('input');
  idInput.type = 'text';
  idInput.value = dlg.id;
  const idErr = el('div', 'note error');
  const syncIdErr = () => {
    const prob = sequenceIdProblem(dlg);
    idErr.textContent = prob ?? '';
    idErr.style.display = prob ? '' : 'none';
  };
  syncIdErr();
  idInput.addEventListener('input', () => {
    dlg.id = idInput.value.trim();
    localStorage.setItem(SELECTED_DLG_KEY, dlg.id);
    syncIdErr();
    renderSequenceList();
    edited();
  });
  makeRow(general, 'Id').append(idInput);
  general.append(idErr);

  general.append(el('div', 'note', 'Starts at the nodes nothing links into (marked START); several start together.'));

  const sceneSel = el('select');
  sceneSel.append(new Option('(None)', ''));
  for (const sc of sceneIndex) sceneSel.append(new Option(`${sc.name} (${sc.id})`, sc.id));
  if (dlg.scene && !sceneIndex.some((sc) => sc.id === dlg.scene)) sceneSel.append(new Option(`${dlg.scene} (missing)`, dlg.scene));
  sceneSel.value = dlg.scene;
  sceneSel.title = "Scene this sequence plays in: shown behind the graph, and the one whose entities its action nodes move";
  sceneSel.addEventListener('change', () => {
    dlg.scene = sceneSel.value;
    syncBackdrop();
    renderGraph();
    edited();
  });
  makeRow(general, 'Scene').append(sceneSel);
  waitCheckbox(general, dlg.lockPlayer, 'Lock the player while it plays',
    'On (cutscene): the player can\'t move or act until it ends. Off: the player keeps control (e.g. a villager reacting to something).',
    (v) => { dlg.lockPlayer = v; edited(); });

  if (issues.length > 0) {
    const errors = blockingIssues(issues).length;
    const probSec = makeSection(`Problems (${issues.length})`);
    probSec.append(el('div', 'note', errors > 0
      ? "The game won't start this sequence until the red ones are fixed (it can still be saved). Amber ones are warnings."
      : 'Warnings only: the sequence plays, but check them.'));
    appendIssueBoxes(probSec, null);
  }

  renderVariablesSection(dlg);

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
  const cast = getSequenceCastIds(dlg, validIds)
    .map((id) => findParticipant(id)?.name || id)
    .join(', ');
  summary.append(
    el('div', 'note', `Nodes: ${dlg.nodes.length}`),
    el('div', 'note', `Participants: ${cast || 'None assigned yet'}`),
  );
}

function renderNodeInspector(dlg: SequenceDef, node: SequenceNodeDef): void {
  const spec = SEQUENCE_NODE_SPECS.find((s) => s.type === node.type);
  const actions = el('div', 'btn-row');
  const btnDup = el('button', 'dbg-btn mini', 'Dup');
  btnDup.title = 'Duplicate node';
  btnDup.addEventListener('click', () => duplicateNode(node));
  const btnDel = el('button', 'dbg-btn mini', 'Delete');
  btnDel.title = 'Delete node (Del)';
  btnDel.addEventListener('click', () => deleteNode(node));
  actions.append(btnDup, btnDel);

  const headSec = makeSection(`${spec?.label ?? node.type} Node · #${node.id}`, actions);
  appendIssueBoxes(headSec, node.id);
  if (selectedNodes.size > 1) {
    headSec.append(el('div', 'note', `${selectedNodes.size} nodes selected (drag one to move them all, Del deletes them). Showing #${node.id}.`));
  }

  if (ACTION_CARDS[node.type]) {
    if (node.type === 'move') renderMoveInspector(dlg, node, headSec);
    else if (node.type === 'moveTo') renderMoveToInspector(dlg, node, headSec);
    else if (node.type === 'moveDir') renderMoveDirInspector(dlg, node, headSec);
    else if (node.type === 'jump') renderJumpInspector(dlg, node, headSec);
    else if (node.type === 'sound') renderSoundInspector(node, headSec);
    else if (node.type === 'setVariable' || node.type === 'ifVariable') renderVariableInspector(node, headSec);
    else if (node.type === 'changeScene') renderChangeSceneInspector(node, headSec);
    else renderWaitInspector(node, headSec);
    const flowSec = makeSection(node.type === 'ifVariable' ? 'Outputs' : 'Output');
    if (node.type === 'ifVariable') {
      flowSec.append(buildTargetLinkRow(dlg, node, 'next', node.next, 'True'));
      flowSec.append(buildTargetLinkRow(dlg, node, 'else', node.elseNext ?? [], 'False'));
    } else {
      flowSec.append(buildTargetLinkRow(dlg, node, 'next', node.next));
    }
    return;
  }

  // Speaker selector (prioritizing active sequence cast at top)
  const spkSel = el('select');
  spkSel.append(new Option('(Unassigned)', ''));

  const validIds = new Set(participants.map((p) => p.id));
  const castIds = new Set(getSequenceCastIds(dlg, validIds));
  if (castIds.size > 0) {
    const grpCast = document.createElement('optgroup');
    grpCast.label = 'In this sequence';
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
        next: [],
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

/** The links of one output: each target (select / disconnect), or the note that this output ends the branch. */
function buildTargetLinkRow(dlg: SequenceDef, srcNode: SequenceNodeDef, slotKey: string, targets: readonly string[], label?: string): HTMLElement {
  const r = el('div', 'row');
  r.style.alignItems = 'flex-start';
  r.append(el('span', 'lbl', label ?? (targets.length > 1 ? 'Starts (parallel)' : 'Leads to')));
  const list = el('div', 'link-list');
  if (targets.length === 0) {
    list.append(el('span', 'note', 'Ends this branch (drag ● to connect; one output can start several nodes)'));
  }
  for (const targetId of [...targets]) {
    const item = el('div', 'link-item');
    const target = dlg.nodes.find((n) => n.id === targetId);
    const where = target?.group && target.group !== srcNode.group ? ` · in ${findGroup(target.group)?.name ?? target.group}` : '';
    const label = target ? `#${target.id} (${SEQUENCE_NODE_SPECS.find((sp) => sp.type === target.type)?.label ?? target.type})${where}` : `#${targetId}`;
    const btnJump = el('button', 'dbg-btn mini', label);
    btnJump.title = where ? 'Select target node (opens its subgraph)' : 'Select target node';
    btnJump.addEventListener('click', () => select({ kind: 'node', nodeId: targetId }));
    const btnClear = el('button', 'dbg-btn mini', '×');
    btnClear.title = 'Disconnect';
    btnClear.addEventListener('click', () => {
      removeLink(srcNode, slotKey, targetId);
      renderGraph();
      renderInspector();
      edited();
    });
    item.append(btnJump, btnClear);
    list.append(item);
  }
  r.append(list);
  return r;
}

function renderParticipantInspector(part: SequenceParticipantDef): void {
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
      // Keep every reference across all sequences intact when renaming an id
      for (const d of sequences) {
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
  const usedDlgs = sequences.filter((d) => d.participants.includes(part.id) || d.nodes.some((n) => n.speakerId === part.id));
  const usedNodes = sequences.reduce((acc, d) => acc + d.nodes.filter((n) => n.speakerId === part.id).length, 0);
  const usageSec = makeSection('Usage');
  usageSec.append(
    el('div', 'note', `Assigned to ${usedNodes} node(s) across ${usedDlgs.length} sequence(s).`),
    el('div', 'note', 'Drag this participant from the bottom bar onto any sequence node to assign them as speaker.'),
  );
}

// ---------- Scene Backdrop & Map Picking ----------

const backdrop = new SceneBackdrop(backdropCanvas);
installDockViewport();
// The backdrop canvas already fills the area the docks leave free: only the cast bar floats over its top
backdrop.getFreeRect = () => {
  const r = dockViewportRect(backdropCanvas);
  const top = Math.max(r.top, castBarEl.getBoundingClientRect().bottom + 8);
  return { left: r.left, top, width: r.width, height: r.bottom - top };
};
backdrop.onSceneChanged = () => {
  // Scene variables as the backdrop just read them from its file
  const world = backdrop.world;
  if (world) sceneVarDefs.set(world.sceneId, world.sceneVariables.defs.map((d) => ({ ...d })));
  refreshValidation();
  // Entity names on Move cards / in the Inspector come from the loaded scene
  renderGraph();
  if (!isTextEditing(document.activeElement)) renderInspector();
};

const BD_ENTITY_FAINT: Tint = [1.0, 1.0, 1.0, 0.28];
const BD_HOT: Tint = [0.3, 0.85, 0.4, 1.0];
const BD_ENTITY: Tint = [0.48, 0.71, 1.0, 1.0];
const BD_TARGET: Tint = [0.33, 0.85, 0.9, 1.0];
const BD_PATH: Tint = [0.85, 0.95, 1.0, 0.9];

function applyBackdropOpacity(percent: number): void {
  stageEl.style.setProperty('--backdrop-opacity', String(Math.max(0, Math.min(100, percent)) / 100));
}
{
  const saved = Number(localStorage.getItem(BACKDROP_OPACITY_KEY) ?? '55');
  const v = Number.isFinite(saved) ? saved : 55;
  backdropOpacityEl.value = String(v);
  applyBackdropOpacity(v);
  backdropOpacityEl.addEventListener('input', () => {
    applyBackdropOpacity(Number(backdropOpacityEl.value));
    localStorage.setItem(BACKDROP_OPACITY_KEY, backdropOpacityEl.value);
  });
  btnBackdropFit.addEventListener('click', () => backdrop.fit());
}

/** Shows the active sequence's scene behind the graph (or nothing). */
function syncBackdrop(): void {
  const id = activeSequence?.scene ?? '';
  backdropToolsEl.classList.toggle('hidden', !id);
  if (id === backdrop.currentSceneId) return;
  if (picking) endPick(false);
  stopSimulation();
  backdrop.setScene(id).catch((err) => reportError('Scene backdrop', err instanceof Error ? err.stack ?? err.message : String(err)));
}

function moveOf(node: SequenceNodeDef): SequenceMoveParams {
  return (node.move ??= defaultMoveParams());
}

/** Tile (col, row) a Move target stands on (feet at the tile's bottom center). */
function targetTile(t: { x: number; y: number }): { c: number; r: number } {
  return { c: Math.floor(t.x / TILE), r: Math.floor((t.y - 1) / TILE) };
}

function entityLabel(uid: string): string {
  const e = uid ? backdrop.entity(uid) : null;
  return e ? `${e.name} · ${uid}` : uid;
}

function targetLabel(t: { x: number; y: number } | null): string {
  if (!t) return '';
  const { c, r } = targetTile(t);
  return `Tile ${c}, ${r}`;
}

/** Starts picking `kind` on the map for Move node `node` (the graph steps aside until a click or Esc). */
function startPick(kind: PickKind, node: SequenceNodeDef): void {
  if (!backdrop.loaded) return;
  closeSpawnMenu();
  picking = { kind, nodeId: node.id };
  document.body.classList.add('picking');
  const what = kind === 'entity'
    ? '<b>Click an entity</b> on the map to move'
    : kind === 'targetEntity'
      ? '<b>Click the entity</b> to walk up to'
      : '<b>Click the destination tile</b>';
  pickBannerEl.innerHTML = `${what} · wheel zooms · middle-drag pans · <kbd>Esc</kbd> cancels`;
  pickBannerEl.classList.remove('hidden');
  renderInspector();
}

function endPick(rerender = true): void {
  if (!picking) return;
  picking = null;
  document.body.classList.remove('picking');
  pickBannerEl.classList.add('hidden');
  if (rerender) renderInspector();
}

/** Applies the pick at world point `w` (ignored where there is nothing to pick). */
function commitPick(w: { x: number; y: number }): void {
  const pk = picking;
  const node = pk && activeSequence?.nodes.find((n) => n.id === pk.nodeId);
  if (!pk || !node) {
    endPick();
    return;
  }
  if (node.type === 'jump' || node.type === 'moveDir') {
    const e = backdrop.entityAt(w.x, w.y);
    if (!e) return;
    if (node.type === 'jump') jumpOf(node).entity = e.uid;
    else moveDirOf(node).entity = e.uid;
    endPick(false);
    renderGraph();
    select({ kind: 'node', nodeId: node.id });
    edited();
    return;
  }
  if (node.type === 'moveTo') {
    const e = backdrop.entityAt(w.x, w.y);
    if (!e) return;
    const mt = moveToOf(node);
    if (pk.kind === 'targetEntity') mt.target = e.uid;
    else mt.entity = e.uid;
    endPick(false);
    renderGraph();
    select({ kind: 'node', nodeId: node.id });
    edited();
    return;
  }
  const m = moveOf(node);
  if (pk.kind === 'entity') {
    const e = backdrop.entityAt(w.x, w.y);
    if (!e) return;
    m.entity = e.uid;
  } else {
    const size = backdrop.worldSize;
    if (!size || w.x < 0 || w.y < 0 || w.x >= size.w || w.y >= size.h) return;
    const c = Math.floor(w.x / TILE);
    const r = Math.floor(w.y / TILE);
    m.target = { x: c * TILE + TILE / 2, y: (r + 1) * TILE };
  }
  endPick(false);
  renderGraph();
  select({ kind: 'node', nodeId: node.id });
  edited();
}

backdrop.overlay = (d: BackdropDraw) => {
  const tileRect = (c: number, r: number, tint: Tint) => d.rect(c * TILE, r * TILE, TILE, TILE, tint);
  const h = backdropHover;
  if (picking?.kind === 'entity' || picking?.kind === 'targetEntity') {
    const hot = h ? backdrop.entityAt(h.x, h.y) : null;
    for (const e of backdrop.entities()) {
      const r = e.rect;
      d.rect(r.x, r.y, r.w, r.h, e.uid === hot?.uid ? BD_HOT : BD_ENTITY_FAINT);
    }
  } else if (picking?.kind === 'target' && h) {
    const size = backdrop.worldSize;
    if (size && h.x >= 0 && h.y >= 0 && h.x < size.w && h.y < size.h) {
      tileRect(Math.floor(h.x / TILE), Math.floor(h.y / TILE), BD_HOT);
    }
  }
  // The selected Move node: its entity, the path and the destination tile
  const sel = selection;
  const node = sel.kind === 'node' ? activeSequence?.nodes.find((n) => n.id === sel.nodeId) : undefined;
  if (node?.type === 'moveDir' && node.moveDir?.entity) {
    // Move in direction: the entity, the path and the tile it ends on (from where it stands now)
    const md = node.moveDir;
    const ent = backdrop.entity(md.entity);
    if (!ent || picking?.kind === 'entity') return;
    d.rect(ent.rect.x, ent.rect.y, ent.rect.w, ent.rect.h, BD_ENTITY);
    const { dx, dy } = moveDirectionStep(md.dir);
    const ex = ent.x + dx * md.distance * TILE;
    const ey = ent.y + dy * md.distance * TILE;
    tileRect(Math.floor(ex / TILE), Math.ceil(ey / TILE) - 1, BD_TARGET);
    d.dots(ent.x, ent.y - TILE / 2, ex, ey - TILE / 2, BD_PATH);
    return;
  }
  if (node?.type === 'jump' && node.jump?.entity) {
    const ent = backdrop.entity(node.jump.entity);
    if (ent && picking?.kind !== 'entity') d.rect(ent.rect.x, ent.rect.y, ent.rect.w, ent.rect.h, BD_ENTITY);
    return;
  }
  if (node?.type === 'moveTo' && node.moveTo) {
    // Move to entity: the walker, the entity it walks up to, and the tile it would stop on right now
    const mt = node.moveTo;
    const walker = mt.entity ? backdrop.entity(mt.entity) : null;
    const goal = mt.target ? backdrop.entity(mt.target) : null;
    if (goal && picking?.kind !== 'targetEntity') d.rect(goal.rect.x, goal.rect.y, goal.rect.w, goal.rect.h, BD_TARGET);
    if (walker && picking?.kind !== 'entity') d.rect(walker.rect.x, walker.rect.y, walker.rect.w, walker.rect.h, BD_ENTITY);
    const stop = walker && goal ? backdrop.world?.approachPoint(mt.entity, mt.target) : null;
    if (walker && stop) {
      tileRect(Math.floor(stop.x / TILE), Math.ceil(stop.y / TILE) - 1, BD_TARGET);
      d.dots(walker.x, walker.y - TILE / 2, stop.x, stop.y - TILE / 2, BD_PATH);
    }
    return;
  }
  if (node?.type !== 'move' || !node.move) return;
  const m = node.move;
  const ent = m.entity ? backdrop.entity(m.entity) : null;
  if (ent && picking?.kind !== 'entity') d.rect(ent.rect.x, ent.rect.y, ent.rect.w, ent.rect.h, BD_ENTITY);
  if (m.target) {
    const { c, r } = targetTile(m.target);
    tileRect(c, r, BD_TARGET);
    if (ent) d.dots(ent.x, ent.y - TILE / 2, m.target.x, m.target.y - TILE / 2, BD_PATH);
  }
};

/** Backdrop handling of a stage pointerdown; true when it took the event (picking, or Alt + drag panning). */
function backdropPointerDown(e: PointerEvent): boolean {
  if (!backdrop.loaded) return false;
  const onNode = !!(e.target as Element | null)?.closest?.('.dlg-node');
  const pan = picking
    ? e.button === 1 || e.button === 2 || e.altKey
    : (e.altKey && e.button === 0) || (e.button === 1 && !onNode);
  if (picking && e.button === 0 && !e.altKey) {
    e.preventDefault();
    commitPick(backdrop.clientToWorld(e.clientX, e.clientY));
    return true;
  }
  if (!pan) return !!picking;
  e.preventDefault();
  closeSpawnMenu();
  stageEl.setPointerCapture(e.pointerId);
  let lastX = e.clientX;
  let lastY = e.clientY;
  const onMove = (ev: PointerEvent) => {
    backdrop.pan(ev.clientX - lastX, ev.clientY - lastY);
    lastX = ev.clientX;
    lastY = ev.clientY;
  };
  const onUp = () => {
    stageEl.removeEventListener('pointermove', onMove);
    stageEl.removeEventListener('pointerup', onUp);
    stageEl.removeEventListener('pointercancel', onUp);
  };
  stageEl.addEventListener('pointermove', onMove);
  stageEl.addEventListener('pointerup', onUp);
  stageEl.addEventListener('pointercancel', onUp);
  return true;
}

stageEl.addEventListener('pointermove', (e) => {
  backdropHover = backdrop.loaded ? backdrop.clientToWorld(e.clientX, e.clientY) : null;
  stageMouse = { x: e.clientX, y: e.clientY };
});
stageEl.addEventListener('pointerleave', () => {
  backdropHover = null;
  stageMouse = null;
});
// RMB on a node / subgraph card: Copy / Paste / Create subgraph... on the selection (the card joins it, or becomes it
// when it wasn't selected). RMB elsewhere: add-node menu (with Paste) at the cursor.
stageEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (picking || isSimulating() || !activeSequence) return;
  const card = (e.target as HTMLElement).closest<HTMLElement>('.dlg-node');
  const id = card?.dataset.nodeId;
  if (id) {
    if (!selectedNodes.has(id)) select(itemSelection(id));
    openItemMenu(e.clientX, e.clientY);
    return;
  }
  const w = screenToWorld(e.clientX, e.clientY);
  openSpawnMenu(e.clientX, e.clientY, { link: null, links: null, worldX: w.x, worldY: w.y + 18 });
});

// ---------- Move Nodes (Move to tile / Move to entity / Move in direction) ----------

/** Walking speed row of the Move nodes: slider 0..10 + number, in tiles per second (0 = jump there). */
function speedRow(parent: HTMLElement, value: number, onChange: (v: number) => void): void {
  numberRow(parent, 'Speed', value, { min: 0, max: 10, step: 0.1, unit: 'tiles/s' }, (v) => onChange(Math.max(0, Math.round(v * 100) / 100)));
}

const MOVE_DIRECTION_LABELS: Record<MoveDirection, string> = {
  up: '↑ Up', down: '↓ Down', left: '← Left', right: '→ Right',
  'up-left': '↖ Up-left', 'up-right': '↗ Up-right', 'down-left': '↙ Down-left', 'down-right': '↘ Down-right',
};

function moveDirOf(node: SequenceNodeDef): SequenceMoveDirParams {
  return (node.moveDir ??= defaultMoveDirParams());
}

function renderMoveDirInspector(dlg: SequenceDef, node: SequenceNodeDef, sec: HTMLElement): void {
  const m = moveDirOf(node);
  const canPick = !!dlg.scene && backdrop.loaded;
  if (!dlg.scene) sec.append(el('div', 'note', 'Assign a scene to this sequence (select the sequence → Scene) to pick the entity on the map.'));
  entityPickRow(sec, node, canPick, 'Entity', 'entity', m.entity, 'Pick the entity that walks on the scene backdrop');
  if (m.entity && backdrop.loaded && !backdrop.entity(m.entity)) sec.append(el('div', 'note error', `Entity '${m.entity}' is not in scene '${dlg.scene}'.`));
  const changed = () => {
    updateMoveCard(node);
    edited();
  };
  const dirSel = el('select');
  for (const d of MOVE_DIRECTIONS) dirSel.append(new Option(MOVE_DIRECTION_LABELS[d], d));
  dirSel.value = m.dir;
  dirSel.style.flex = '1';
  dirSel.addEventListener('change', () => {
    m.dir = dirSel.value as MoveDirection;
    changed();
  });
  makeRow(sec, 'Direction').append(dirSel);
  numberRow(sec, 'Distance', m.distance, { min: 0, max: 20, step: 0.5, unit: 'tiles' }, (v) => { m.distance = Math.max(0, v); changed(); });
  speedRow(sec, m.speed, (v) => { m.speed = v; changed(); });
  waitCheckbox(sec, m.wait, 'Wait until it arrives', 'On: the sequence goes on when the entity arrives. Off: right away, while it walks.', (v) => { m.wait = v; changed(); });
  sec.append(el('div', 'note', 'Walks from wherever the entity is when the node runs (diagonals: the distance along both axes). Walls don\'t stop it; the edge of the scene does.'));
}

function fillMoveDirCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const m = moveDirOf(node);
  body.append(
    cardRow('Entity', m.entity ? entityLabel(m.entity) : 'Pick an entity', !m.entity),
    cardRow('Go', `${MOVE_DIRECTION_LABELS[m.dir]} · ${m.distance} tiles`),
    cardRow('Speed', `${m.speed} tiles/s${m.wait ? ' · wait' : ' · no wait'}`),
  );
}

// ---------- Move to Tile Node Inspector ----------

function renderMoveInspector(dlg: SequenceDef, node: SequenceNodeDef, sec: HTMLElement): void {
  const m = moveOf(node);
  const canPick = !!dlg.scene && backdrop.loaded;
  if (!dlg.scene) {
    sec.append(el('div', 'note', 'Assign a scene to this sequence (select the sequence → Scene) to pick the entity and its destination on the map.'));
  }

  const pickRow = (label: string, kind: PickKind, value: string, placeholder: string, title: string) => {
    const r = makeRow(sec, label);
    const wrap = el('div', 'pick-row');
    wrap.style.flex = '1';
    const val = el('span', `pick-val${value ? '' : ' missing'}`, value || placeholder);
    val.title = value;
    const active = picking?.kind === kind && picking.nodeId === node.id;
    const btn = el('button', `dbg-btn mini pick-btn${active ? ' active' : ''}`, active ? 'Picking…' : '⌖ Pick');
    btn.title = title;
    btn.disabled = !canPick;
    btn.addEventListener('click', () => (active ? endPick() : startPick(kind, node)));
    wrap.append(val, btn);
    r.append(wrap);
  };
  pickRow('Entity', 'entity', entityLabel(m.entity), 'None', 'Pick the entity on the scene backdrop');
  pickRow('Destination', 'target', targetLabel(m.target), 'None', 'Pick the destination tile on the scene backdrop');
  if (m.entity && backdrop.loaded && !backdrop.entity(m.entity)) {
    sec.append(el('div', 'note error', `Entity '${m.entity}' is not in scene '${dlg.scene}'.`));
  }

  speedRow(sec, m.speed, (v) => {
    m.speed = v;
    updateMoveCard(node);
    edited();
  });

  const waitLbl = el('label', 'chk-row');
  const waitChk = el('input');
  waitChk.type = 'checkbox';
  waitChk.checked = m.wait;
  waitChk.addEventListener('change', () => {
    m.wait = waitChk.checked;
    updateMoveCard(node);
    edited();
  });
  waitLbl.append(waitChk, el('span', undefined, 'Wait until it arrives'));
  waitLbl.title = 'On: the sequence goes on when the entity arrives. Off: right away, while it walks.';
  sec.append(waitLbl);
}

/** Duration slider + number (seconds, 0..`max` on the slider, any value typed); `onChange` gets the new value. */
function durationRow(parent: HTMLElement, value: number, max: number, onChange: (v: number) => void): void {
  const r = makeRow(parent, 'Duration');
  const range = el('input');
  range.type = 'range';
  range.min = '0';
  range.max = String(max);
  range.step = '0.1';
  range.style.flex = '1';
  const numIn = el('input');
  numIn.type = 'number';
  numIn.min = '0';
  numIn.step = '0.1';
  numIn.style.width = '58px';
  range.value = String(Math.min(max, value));
  numIn.value = String(value);
  const set = (v: number, from: HTMLInputElement) => {
    const d = Math.max(0, Math.round(v * 100) / 100);
    if (from !== range) range.value = String(Math.min(max, d));
    if (from !== numIn) numIn.value = String(d);
    onChange(d);
  };
  range.addEventListener('input', () => set(Number(range.value), range));
  numIn.addEventListener('input', () => {
    if (numIn.value !== '' && Number.isFinite(Number(numIn.value))) set(Number(numIn.value), numIn);
  });
  r.append(range, numIn, el('span', 'note', 's'));
}

// ---------- Wait Node ----------

function waitOf(node: SequenceNodeDef): { duration: number } {
  return (node.wait ??= { duration: 1 });
}

function renderWaitInspector(node: SequenceNodeDef, sec: HTMLElement): void {
  const w = waitOf(node);
  durationRow(sec, w.duration, 10, (v) => {
    w.duration = v;
    const body = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${node.id}"] .node-body`);
    if (body) {
      const sock = body.querySelector('.node-socket.out');
      body.replaceChildren();
      fillWaitCardBody(body, node);
      if (sock) body.append(sock);
    }
    edited();
  });
  sec.append(el('div', 'note', 'Pauses this branch: its output fires after the duration. Nodes in other branches keep running.'));
}

function fillWaitCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const r = el('div', 'node-move-row');
  r.append(el('span', 'k', 'Time'), el('span', 'v', `${waitOf(node).duration}s`));
  body.append(r);
}

// ---------- Change scene Node ----------

function changeSceneOf(node: SequenceNodeDef): { scene: string; spawnId: number } {
  return (node.changeScene ??= { scene: '', spawnId: 1 });
}

function refreshActionCard(node: SequenceNodeDef): void {
  const body = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${node.id}"] .node-body`);
  if (!body) return;
  const sock = body.querySelector('.node-socket.out');
  body.replaceChildren();
  ACTION_CARDS[node.type]?.fill(body, node);
  if (sock) body.append(sock);
}

function renderChangeSceneInspector(node: SequenceNodeDef, sec: HTMLElement): void {
  const c = changeSceneOf(node);
  const sceneSel = document.createElement('select');
  sceneSel.append(new Option('(pick a scene)', ''));
  for (const sc of sceneIndex) sceneSel.append(new Option(`${sc.name} (${sc.id})`, sc.id));
  if (c.scene && !sceneIndex.some((sc) => sc.id === c.scene)) sceneSel.append(new Option(`${c.scene} (missing)`, c.scene));
  sceneSel.value = c.scene;
  sceneSel.addEventListener('change', () => {
    c.scene = sceneSel.value;
    refreshActionCard(node);
    edited();
  });
  makeRow(sec, 'Scene').append(sceneSel);
  numberRow(sec, 'Spawn id', c.spawnId, { min: 1, max: 50, step: 1, unit: '', integer: true }, (v) => {
    c.spawnId = Math.max(1, Math.round(v));
    refreshActionCard(node);
    edited();
  });
  sec.append(el('div', 'note', 'Fades out and moves the player to the Spawn Point with this id in the scene (the sequence goes on meanwhile; end it here).'));
}

function fillChangeSceneCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const c = changeSceneOf(node);
  body.append(cardRow('Scene', c.scene || 'Pick a scene', !c.scene), cardRow('Spawn', String(c.spawnId)));
}

/** Text rows of a Move node card. */
// ---------- Action node cards ----------

/** Card look of each action node type: icon, colour class (CSS .node-badge.<cls>, .type-*), body rows. */
const ACTION_CARDS: Partial<Record<SequenceNodeType, { icon: string; cls: string; fill: (body: HTMLElement, node: SequenceNodeDef) => void }>> = {
  move: { icon: '➜', cls: 'move', fill: (b, n) => fillMoveCardBody(b, n) },
  moveTo: { icon: '➜', cls: 'move', fill: (b, n) => fillMoveToCardBody(b, n) },
  moveDir: { icon: '➜', cls: 'move', fill: (b, n) => fillMoveDirCardBody(b, n) },
  jump: { icon: '⤒', cls: 'jump', fill: (b, n) => fillJumpCardBody(b, n) },
  sound: { icon: '♪', cls: 'sound', fill: (b, n) => fillSoundCardBody(b, n) },
  wait: { icon: '⏱', cls: 'wait', fill: (b, n) => fillWaitCardBody(b, n) },
  setVariable: { icon: 'x=', cls: 'var', fill: (b, n) => fillVariableCardBody(b, n) },
  ifVariable: { icon: 'x?', cls: 'var', fill: (b, n) => fillVariableCardBody(b, n) },
  changeScene: { icon: '⇥', cls: 'scene', fill: (b, n) => fillChangeSceneCardBody(b, n) },
};

// ---------- Variable Nodes (Set variable / If variable) ----------
//
// Two scopes (src/variables.ts): global variables (public/data/variables.json) and scene variables (declared in the
// sequence's scene file, `scene:name`), both declared in the Scene editor (Inspector → Variables). The simulation
// keeps its own values: global ones in `simVars`, scene ones in the backdrop scene's store (saved per scene in
// `simSceneValues` when the scene resets after a run). They stay between Simulate runs until Reset, to try "the
// second time".

/** Declared global variables (defaults) + the simulation's current values. */
const simVars = new GameVariables();
/** Scene variables declared in each scene file (loaded for the scenes sequences use). */
const sceneVarDefs = new Map<string, VariableDef[]>();
/** Scene variable values left by the last simulation run in each scene (until Reset). */
const simSceneValues = new Map<string, Map<string, number>>();

function declaredVariables(dlg: SequenceDef | null = activeSequence): DeclaredVariables {
  const scene = dlg?.scene ? sceneVarDefs.get(dlg.scene) : undefined;
  return { global: new Set(simVars.defs.map((d) => d.name)), scene: scene ? new Set(scene.map((d) => d.name)) : undefined };
}

/** (Re-)reads variables.json and the scene variables of every scene a sequence uses; re-renders when they changed. */
async function refreshDeclaredVariables(render = true): Promise<void> {
  let changed = false;
  const defs = await loadVariablesForEditor().catch(() => null);
  if (defs && JSON.stringify(defs) !== JSON.stringify(simVars.defs)) {
    const values = simVars.entries();
    simVars.setDefs(defs);
    for (const [k, v] of values) if (v !== simVars.defaultOf(k)) simVars.set(k, v);
    changed = true;
  }
  const ids = [...new Set(sequences.map((d) => d.scene).filter(Boolean))];
  await Promise.all(ids.map(async (id) => {
    const scene = await loadSceneData(id).catch(() => null);
    if (!scene) return;
    const vars = scene.variables ?? [];
    if (JSON.stringify(vars) === JSON.stringify(sceneVarDefs.get(id))) return;
    sceneVarDefs.set(id, vars);
    changed = true;
  }));
  if (!changed || !render) return;
  refreshValidation();
  renderSequenceList();
  if (!isTextEditing(document.activeElement)) renderInspector();
}
window.addEventListener('focus', () => void refreshDeclaredVariables());

/** Value of the variable `ref` in the editor's simulation (defaults before any run). */
function simValue(dlg: SequenceDef, ref: string): number {
  const { scope, name } = parseVariableRef(ref);
  if (scope === 'global') return simVars.get(name);
  const world = backdrop.world;
  if (sim && world && world.sceneId === dlg.scene) return world.sceneVariables.get(name);
  const kept = simSceneValues.get(dlg.scene)?.get(name);
  return kept ?? sceneVarDefs.get(dlg.scene)?.find((d) => d.name === name)?.value ?? 0;
}

function setVariableOf(node: SequenceNodeDef): SequenceSetVariableParams {
  return (node.setVariable ??= defaultSetVariableParams());
}

function ifVariableOf(node: SequenceNodeDef): SequenceIfVariableParams {
  return (node.ifVariable ??= defaultIfVariableParams());
}

/** Declared names of one scope first, then other names sequences use in it (sorted), for the name suggestions. */
function knownVariables(scope: VariableScope, dlg: SequenceDef): string[] {
  const declared = scope === 'global'
    ? simVars.defs.map((d) => d.name)
    : (sceneVarDefs.get(dlg.scene) ?? []).map((d) => d.name);
  const used = new Set<string>();
  for (const d of sequences) {
    if (scope === 'scene' && d.scene !== dlg.scene) continue;
    for (const n of d.nodes) {
      const r = parseVariableRef(nodeVariable(n));
      if (r.name && r.scope === scope) used.add(r.name);
    }
  }
  return [...declared, ...[...used].filter((v) => !declared.includes(v)).sort((a, b) => a.localeCompare(b))];
}

function renderVariableInspector(node: SequenceNodeDef, sec: HTMLElement): void {
  const dlg = activeSequence;
  if (!dlg) return;
  const p = node.type === 'setVariable' ? setVariableOf(node) : ifVariableOf(node);
  const changed = () => {
    updateMoveCard(node);
    refreshValidation();
    edited();
  };
  let { scope, name } = parseVariableRef(p.variable);
  // A new node points at the sequence's scene by default (narrowest scope), when it has one
  if (!p.variable && dlg.scene) scope = 'scene';

  const scopeRow = makeRow(sec, 'Scope');
  const scopeSel = el('select');
  scopeSel.append(new Option('Scene', 'scene'), new Option('Global', 'global'));
  scopeSel.value = scope;
  scopeSel.style.flex = '1';
  scopeSel.title = 'Scene: a variable of this sequence\'s scene (only that scene sees it, back to its default when the scene loads). Global: shared by the whole game.';
  scopeRow.append(scopeSel);

  const nameRow = makeRow(sec, 'Variable');
  const nameIn = el('input');
  nameIn.type = 'text';
  nameIn.value = name;
  nameIn.placeholder = 'e.g. pigKilled';
  nameIn.style.flex = '1';
  nameIn.dataset.varName = '1';
  nameIn.spellcheck = false;
  const list = el('datalist');
  list.id = 'variable-names';
  const fillList = () => {
    list.replaceChildren(...knownVariables(scope, dlg).map((v) => new Option(v, v)));
  };
  fillList();
  nameIn.setAttribute('list', list.id);
  const nameErr = el('div', 'note error');
  const syncErr = () => {
    const declared = declaredVariables(dlg);
    const set = scope === 'scene' ? declared.scene : declared.global;
    const msg = name !== '' && !VARIABLE_NAME_RE.test(name)
      ? 'Letters, digits, _ - and . only (no spaces).'
      : scope === 'scene' && !dlg.scene
        ? 'Scene variables need the sequence to have a scene (select the sequence → Scene).'
        : name !== '' && set && !set.has(name)
          ? `Not declared in the Scene editor (Inspector → Variables → ${scope === 'scene' ? 'Scene' : 'Global'}): it starts at 0.`
          : '';
    nameErr.textContent = msg;
    nameErr.style.display = msg ? '' : 'none';
  };
  const commit = () => {
    p.variable = name ? variableRef(scope, name) : '';
    syncErr();
    changed();
  };
  syncErr();
  scopeSel.addEventListener('change', () => {
    scope = scopeSel.value === 'global' ? 'global' : 'scene';
    fillList();
    commit();
  });
  nameIn.addEventListener('input', () => {
    name = nameIn.value.trim();
    commit();
  });
  nameRow.append(nameIn, list);
  sec.append(nameErr);

  const opRow = makeRow(sec, node.type === 'setVariable' ? 'Do' : 'Is');
  const opSel = el('select');
  if (node.type === 'setVariable') {
    opSel.append(new Option('Set to', 'set'), new Option('Add', 'add'));
  } else {
    const names: Record<VariableCompareOp, string> = { '==': '= equal to', '!=': '≠ not equal to', '>': '> greater than', '>=': '≥ at least', '<': '< less than', '<=': '≤ at most' };
    for (const op of VARIABLE_COMPARE_OPS) opSel.append(new Option(names[op], op));
  }
  opSel.value = p.op;
  opSel.style.flex = '1';
  const valIn = el('input');
  valIn.type = 'number';
  valIn.step = '1';
  valIn.value = String(p.value);
  valIn.style.width = '64px';
  opSel.addEventListener('change', () => {
    if (node.type === 'setVariable') setVariableOf(node).op = opSel.value === 'add' ? 'add' : 'set';
    else ifVariableOf(node).op = opSel.value as VariableCompareOp;
    changed();
  });
  valIn.addEventListener('input', () => {
    if (valIn.value === '' || !Number.isFinite(Number(valIn.value))) return;
    p.value = Number(valIn.value);
    changed();
  });
  opRow.append(opSel, valIn);

  sec.append(el('div', 'note', node.type === 'setVariable'
    ? 'Variables are named numbers declared in the Scene editor (Inspector → Variables): scene ones belong to this sequence\'s scene, global ones to the whole game. Use 1 / 0 for yes / no, Add 1 to count. Finishes at once.'
    : 'Reads the variable and goes on by True or False. Finishes at once. E.g. "pigKilled at least 1": True after the first time.'));
  if (p.variable) sec.append(el('div', 'note', `In the simulation now: ${p.variable} = ${simValue(dlg, p.variable)} (select the sequence to reset).`));
}

function fillVariableCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const name = nodeVariable(node);
  body.append(cardRow(node.type === 'setVariable' ? 'Set' : 'If', name ? describeVariableNode(node) : 'Pick a variable', !name));
}

/** Puts every simulated variable back to its default (global and every scene's). */
function resetSimVariables(): void {
  simVars.reset();
  simSceneValues.clear();
  backdrop.world?.sceneVariables.reset();
}

/** Sequence Inspector: the variables this sequence uses, with their values in the editor's simulation. */
function renderVariablesSection(dlg: SequenceDef): void {
  const used = [...new Set(dlg.nodes.map(nodeVariable).filter(Boolean))].sort();
  if (used.length === 0) return;
  const btnReset = el('button', 'dbg-btn mini', 'Reset');
  btnReset.title = 'Put every variable of the simulation back to its default (they stay between Simulate runs until then)';
  btnReset.addEventListener('click', () => {
    resetSimVariables();
    renderInspector();
  });
  const sec = makeSection('Variables', btnReset);
  const declared = declaredVariables(dlg);
  for (const ref of used) {
    const { scope, name } = parseVariableRef(ref);
    const r = makeRow(sec, ref);
    const now = simValue(dlg, ref);
    const def = scope === 'global' ? simVars.defaultOf(name) : sceneVarDefs.get(dlg.scene)?.find((d) => d.name === name)?.value ?? 0;
    const set = scope === 'scene' ? declared.scene : declared.global;
    r.append(el('span', 'note', `${now}${now !== def ? ` (default ${def})` : ''}${set && !set.has(name) ? ' · not declared' : ''}`));
  }
  sec.append(el('div', 'note', 'Values in the editor\'s simulation: they stay between Simulate runs (to try "the second time") until Reset. Defaults are set in the Scene editor (Inspector → Variables).'));
}

function cardRow(k: string, v: string, missing = false): HTMLElement {
  const r = el('div', 'node-move-row');
  r.append(el('span', 'k', k), el('span', `v${missing ? ' missing' : ''}`, v));
  return r;
}

/** Slider + number row; `onChange` gets the rounded value. */
function numberRow(parent: HTMLElement, label: string, value: number, o: { min: number; max: number; step: number; unit: string; integer?: boolean }, onChange: (v: number) => void): void {
  const r = makeRow(parent, label);
  const range = el('input');
  range.type = 'range';
  range.min = String(o.min);
  range.max = String(o.max);
  range.step = String(o.step);
  range.style.flex = '1';
  const numIn = el('input');
  numIn.type = 'number';
  numIn.step = String(o.step);
  numIn.style.width = '58px';
  range.value = String(value);
  numIn.value = String(value);
  const set = (v: number, from: HTMLInputElement) => {
    const d = o.integer ? Math.round(v) : Math.round(v * 100) / 100;
    if (from !== range) range.value = String(d);
    if (from !== numIn) numIn.value = String(d);
    onChange(d);
  };
  range.addEventListener('input', () => set(Number(range.value), range));
  numIn.addEventListener('input', () => {
    if (numIn.value !== '' && Number.isFinite(Number(numIn.value))) set(Number(numIn.value), numIn);
  });
  r.append(range, numIn);
  if (o.unit) r.append(el('span', 'note', o.unit));
}

function waitCheckbox(sec: HTMLElement, value: boolean, label: string, title: string, onChange: (v: boolean) => void): void {
  const lbl = el('label', 'chk-row');
  const chk = el('input');
  chk.type = 'checkbox';
  chk.checked = value;
  chk.addEventListener('change', () => onChange(chk.checked));
  lbl.append(chk, el('span', undefined, label));
  lbl.title = title;
  sec.append(lbl);
}

// ---------- Jump Node ----------

function jumpOf(node: SequenceNodeDef): SequenceJumpParams {
  return (node.jump ??= defaultJumpParams());
}

function renderJumpInspector(dlg: SequenceDef, node: SequenceNodeDef, sec: HTMLElement): void {
  const j = jumpOf(node);
  const canPick = !!dlg.scene && backdrop.loaded;
  if (!dlg.scene) sec.append(el('div', 'note', 'Assign a scene to this sequence (select the sequence → Scene) to pick the entity on the map.'));
  entityPickRow(sec, node, canPick, 'Entity', 'entity', j.entity, 'Pick the entity that jumps on the scene backdrop');
  if (j.entity && backdrop.loaded && !backdrop.entity(j.entity)) sec.append(el('div', 'note error', `Entity '${j.entity}' is not in scene '${dlg.scene}'.`));
  const changed = () => {
    updateMoveCard(node);
    edited();
  };
  numberRow(sec, 'Hops', j.hops, { min: 1, max: 10, step: 1, unit: '', integer: true }, (v) => { j.hops = Math.max(1, v); changed(); });
  numberRow(sec, 'Height', j.height, { min: 0, max: 16, step: 1, unit: 'px' }, (v) => { j.height = Math.max(0, v); changed(); });
  numberRow(sec, 'Hop time', j.hopTime, { min: 0.1, max: 1, step: 0.05, unit: 's' }, (v) => { j.hopTime = Math.max(0.05, v); changed(); });
  waitCheckbox(sec, j.wait, 'Wait for the last hop', 'On: the sequence goes on after the last hop. Off: right away.', (v) => { j.wait = v; changed(); });
  sec.append(el('div', 'note', 'Hops in place (jump pose when its spritesheet has one). Its behaviours pause meanwhile. Pair it with a Sound node from the same output to shout on every hop.'));
}

function fillJumpCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const j = jumpOf(node);
  body.append(
    cardRow('Entity', j.entity ? entityLabel(j.entity) : 'Pick an entity', !j.entity),
    cardRow('Hops', `${j.hops} × ${j.height}px · ${j.hopTime}s${j.wait ? ' · wait' : ' · no wait'}`),
  );
}

// ---------- Sound Node ----------

function soundOf(node: SequenceNodeDef): SequenceSoundParams {
  return (node.sound ??= defaultSoundParams());
}

function renderSoundInspector(node: SequenceNodeDef, sec: HTMLElement): void {
  const so = soundOf(node);
  const changed = () => {
    updateMoveCard(node);
    edited();
  };
  const textRow = makeRow(sec, 'Text');
  const txt = el('input');
  txt.type = 'text';
  txt.value = so.text;
  txt.placeholder = 'O! O! O! O!';
  txt.style.flex = '1';
  txt.addEventListener('input', () => { so.text = txt.value; changed(); });
  textRow.append(txt);

  const voiceRow = makeRow(sec, 'Voice');
  const voiceSel = el('select');
  voiceSel.append(new Option('Synth (babble, game voice)', 'synth'), new Option('Speech (browser reads it)', 'speech'));
  voiceSel.value = so.voice;
  voiceSel.style.flex = '1';
  voiceSel.addEventListener('change', () => { so.voice = voiceSel.value === 'speech' ? 'speech' : 'synth'; changed(); });
  voiceRow.append(voiceSel);

  numberRow(sec, 'Pitch', so.pitch, { min: 60, max: 400, step: 1, unit: 'Hz' }, (v) => { so.pitch = v; changed(); });
  numberRow(sec, 'Rate', so.rate, { min: 0.5, max: 12, step: 0.1, unit: 'syl/s' }, (v) => { so.rate = Math.max(0.5, v); changed(); });
  numberRow(sec, 'Rise', so.rise, { min: -30, max: 30, step: 1, unit: '%' }, (v) => { so.rise = v; changed(); });
  numberRow(sec, 'Volume', so.volume, { min: 0, max: 1, step: 0.05, unit: '' }, (v) => { so.volume = Math.max(0, Math.min(1, v)); changed(); });
  waitCheckbox(sec, so.wait, 'Wait until it finishes', 'On: the sequence goes on when the voice ends. Off: right away.', (v) => { so.wait = v; changed(); });

  const btnTest = el('button', 'dbg-btn mini', '▶ Test');
  btnTest.title = 'Say it now';
  btnTest.addEventListener('click', () => {
    stopSpeech();
    sayText(so.text, so);
  });
  sec.append(btnTest);
  sec.append(el('div', 'note', so.voice === 'synth'
    ? 'Synth: one voiced syllable per vowel group (A E I O U), punctuation pauses, each syllable Rise % higher than the last. "O O O O" at 3.3 syl/s and 6 % is the old Seek Player hop shout; match Rate to 1 / Hop time of a Jump node to shout on every hop.'
    : "Speech: the browser's text-to-speech reads the text (Pitch and Rate are mapped onto its voice; Rise doesn't apply). The voice depends on the browser and system."));
}

function fillSoundCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const so = soundOf(node);
  body.append(
    cardRow('Says', so.text.trim() ? `"${so.text}"` : 'Write a text', !so.text.trim()),
    cardRow('Voice', `${so.voice} · ${so.pitch}Hz · ${so.rate}/s${so.wait ? ' · wait' : ''}`),
  );
}

// ---------- Move to Entity Node ----------

function moveToOf(node: SequenceNodeDef): SequenceMoveToParams {
  return (node.moveTo ??= defaultMoveToParams());
}

/** Entity pick row of an action node's Inspector (value + ⌖ Pick button). */
function entityPickRow(sec: HTMLElement, node: SequenceNodeDef, canPick: boolean, label: string, kind: PickKind, uid: string, title: string): void {
  const r = makeRow(sec, label);
  const wrap = el('div', 'pick-row');
  wrap.style.flex = '1';
  const val = el('span', `pick-val${uid ? '' : ' missing'}`, uid ? entityLabel(uid) : 'None');
  val.title = uid;
  const active = picking?.kind === kind && picking.nodeId === node.id;
  const btn = el('button', `dbg-btn mini pick-btn${active ? ' active' : ''}`, active ? 'Picking…' : '⌖ Pick');
  btn.title = title;
  btn.disabled = !canPick;
  btn.addEventListener('click', () => (active ? endPick() : startPick(kind, node)));
  wrap.append(val, btn);
  r.append(wrap);
}

function renderMoveToInspector(dlg: SequenceDef, node: SequenceNodeDef, sec: HTMLElement): void {
  const m = moveToOf(node);
  const canPick = !!dlg.scene && backdrop.loaded;
  if (!dlg.scene) {
    sec.append(el('div', 'note', 'Assign a scene to this sequence (select the sequence → Scene) to pick both entities on the map.'));
  }
  entityPickRow(sec, node, canPick, 'Entity', 'entity', m.entity, 'Pick the entity that walks on the scene backdrop');
  entityPickRow(sec, node, canPick, 'Up to', 'targetEntity', m.target, 'Pick the entity to walk up to on the scene backdrop');
  for (const uid of [m.entity, m.target]) {
    if (uid && backdrop.loaded && !backdrop.entity(uid)) sec.append(el('div', 'note error', `Entity '${uid}' is not in scene '${dlg.scene}'.`));
  }

  speedRow(sec, m.speed, (v) => {
    m.speed = v;
    updateMoveCard(node);
    edited();
  });

  const waitLbl = el('label', 'chk-row');
  const waitChk = el('input');
  waitChk.type = 'checkbox';
  waitChk.checked = m.wait;
  waitChk.addEventListener('change', () => {
    m.wait = waitChk.checked;
    updateMoveCard(node);
    edited();
  });
  waitLbl.append(waitChk, el('span', undefined, 'Wait until it arrives'));
  waitLbl.title = 'On: the sequence goes on when the entity arrives. Off: right away, while it walks.';
  sec.append(waitLbl);
  sec.append(el('div', 'note', 'Stops on the free tile next to the other entity that is nearest to it (sides before diagonals) and turns to face it. The tile is chosen when the node runs, so it follows the other entity if it moved before.'));
}

function fillMoveToCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const m = moveToOf(node);
  const row = (k: string, v: string, missing: boolean) => {
    const r = el('div', 'node-move-row');
    r.append(el('span', 'k', k), el('span', `v${missing ? ' missing' : ''}`, v));
    return r;
  };
  body.append(
    row('Entity', m.entity ? entityLabel(m.entity) : 'Pick an entity', !m.entity),
    row('Up to', m.target ? entityLabel(m.target) : 'Pick an entity', !m.target),
    row('Speed', `${m.speed} tiles/s${m.wait ? ' · wait' : ' · no wait'}`, false),
  );
}

function fillMoveCardBody(body: HTMLElement, node: SequenceNodeDef): void {
  const m = moveOf(node);
  const row = (k: string, v: string, missing: boolean) => {
    const r = el('div', 'node-move-row');
    r.append(el('span', 'k', k), el('span', `v${missing ? ' missing' : ''}`, v));
    return r;
  };
  body.append(
    row('Entity', m.entity ? entityLabel(m.entity) : 'Pick an entity', !m.entity),
    row('To', m.target ? targetLabel(m.target) : 'Pick a destination', !m.target),
    row('Speed', `${m.speed} tiles/s${m.wait ? ' · wait' : ' · no wait'}`, false),
  );
}

/** Refreshes a Move card's rows in place (keeps Inspector focus). */
function updateMoveCard(node: SequenceNodeDef): void {
  const body = nodesEl.querySelector<HTMLElement>(`.dlg-node[data-node-id="${node.id}"] .node-body`);
  if (!body) return;
  const sock = body.querySelector('.node-socket.out');
  body.replaceChildren();
  ACTION_CARDS[node.type]?.fill(body, node);
  if (sock) body.append(sock);
}

// ---------- Sequence Simulation ----------
//
// Simulate runs the active sequence on the scene backdrop exactly like the game: the scene simulates
// (VillageLevel.update), the game's own SequencePlayer runs the graph and draws its box over the scene, action nodes act
// on the scene. Nodes show what runs (green), what waits (amber) and what already ran (✓); a link flashes when a
// branch goes through it. Editing is locked meanwhile; Stop puts the scene back as it was loaded.
// Advance text with E / Space / Enter or a click on the stage; W / S or the arrows pick a decision.

interface SimState {
  hud: SequencePlayer;
  dlgId: string;
  time: number;
  /** Sim time each running node started. */
  starts: Map<string, number>;
  /** Nodes that finished at least once. */
  done: Set<string>;
  /** `from>to` links a branch went through, with the sim time. */
  hotLinks: Map<string, number>;
  finished: boolean;
}

let sim: SimState | null = null;
let simHud: SequencePlayer | null = null;
const simTextRenderers = new Map<string, TextRenderer>();
const simTextRendererLoads = new Map<string, Promise<TextRenderer | null>>();
const SIM_LINK_FLASH = 0.7;

function isSimulating(): boolean {
  return sim !== null;
}

function ensureSimHud(): SequencePlayer | null {
  if (simHud) return simHud;
  const device = backdrop.gpuDevice;
  const format = backdrop.gpuFormat;
  if (!device || !format) return null;
  const ensure = (font: string): Promise<TextRenderer | null> => {
    let p = simTextRendererLoads.get(font);
    if (!p) {
      p = TextRenderer.create(device, format, `/fonts/baked/${font}`).then(
        (r) => {
          simTextRenderers.set(font, r);
          return r;
        },
        (err) => {
          console.warn(`[Simulate] Font atlas '${font}' unavailable:`, err);
          return null;
        },
      );
      simTextRendererLoads.set(font, p);
    }
    return p;
  };
  void ensure(DEFAULT_TEXT_FONT);
  simHud = new SequencePlayer(device, format, backdropCanvas, (font) => simTextRenderers.get(font) ?? null, ensure);
  return simHud;
}

/** Why Simulate can't start now ('' when it can). */
function simBlocker(): string {
  const dlg = activeSequence;
  if (!dlg) return 'Select a sequence.';
  if (!dlg.scene) return 'Give the sequence a scene first (select the sequence → Scene).';
  if (!backdrop.loaded || backdrop.currentSceneId !== dlg.scene) return 'The scene is still loading.';
  const errors = blockingIssues(issues).length;
  if (errors > 0) return `Fix the ${errors} problem(s) first (select the sequence to see them).`;
  return '';
}

function syncSimControls(): void {
  const blocker = simBlocker();
  btnSimulate.textContent = sim ? '■ Stop' : '▶ Simulate';
  btnSimulate.classList.toggle('active', !!sim);
  btnSimulate.disabled = !sim && !!blocker;
  btnSimulate.title = sim
    ? 'Stop the simulation and put the scene back as it was'
    : blocker || 'Run this sequence on its scene like the game would (editing is locked meanwhile)';
  simStatusEl.textContent = simStatusText();
}

function simStatusText(): string {
  if (!sim) return '';
  const dlg = activeSequence;
  const used = dlg ? [...new Set(dlg.nodes.map(nodeVariable).filter(Boolean))] : [];
  const vars = dlg ? used.map((k) => `${k}=${simValue(dlg, k)}`).join(' ') : '';
  return `${sim.finished ? 'Finished · Stop to reset' : 'Simulating · E / Space / click advances'}${vars ? ` · ${vars}` : ''}`;
}

function startSimulation(): void {
  const dlg = activeSequence;
  const world = backdrop.world;
  if (sim || !dlg || simBlocker() || !world) return;
  const hud = ensureSimHud();
  if (!hud) return;
  flushCommit();
  endPick(false);
  closeSpawnMenu();
  // The graph as it is now (editing is locked anyway)
  hud.setData(parseSequencesFile(JSON.parse(serialize())), textStyles);
  hud.actions = {
    runAction: (_d, node) => world.runSequenceAction(node),
    isEntityDead: (_d, uid) => world.isDead(uid),
  };
  // The simulation's own variables: On Die (Set variable) in the simulated scene writes the same ones. Scene
  // variables left by the last run in this scene come back (the scene reset after it put them to their defaults).
  world.variables = simVars;
  for (const [k, v] of simSceneValues.get(world.sceneId) ?? []) world.sceneVariables.set(k, v);
  hud.variables = world.variableStores;
  const state: SimState = { hud, dlgId: dlg.id, time: 0, starts: new Map(), done: new Set(), hotLinks: new Map(), finished: false };
  hud.onFlow = (e) => {
    if (e.type === 'start') {
      state.starts.set(e.nodeId, state.time);
    } else {
      state.done.add(e.nodeId);
      for (const t of e.targets) state.hotLinks.set(`${e.nodeId}>${t}`, state.time);
    }
  };
  sim = state;
  world.sequenceActive = true; // like a game sequence: Wander pauses for the speaker, the player follows lockPlayer
  world.sequenceLocksPlayer = dlg.lockPlayer;
  world.heldUids = new Set(sequenceEntities(dlg));
  backdrop.simulating = true;
  document.body.classList.add('simulating');
  if (!hud.start(dlg.id)) state.finished = true;
  renderInspector();
  syncToolbar();
}

function stopSimulation(): void {
  if (!sim) return;
  sim.hud.close();
  sim.hud.onFlow = null;
  sim = null;
  backdrop.simulating = false;
  const world = backdrop.world;
  if (world) simSceneValues.set(world.sceneId, new Map(world.sceneVariables.entries()));
  backdrop.resetScene();
  document.body.classList.remove('simulating');
  clearSimHighlights();
  renderInspector();
  syncToolbar();
}

function clearSimHighlights(): void {
  nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
    card.classList.remove('sim-running', 'sim-waiting', 'sim-done');
    card.querySelector('.sim-progress')?.remove();
    if (!card.classList.contains('invalid')) card.title = '';
  });
  wiresSvg.querySelectorAll('.wire-group.sim-hot').forEach((g) => g.classList.remove('sim-hot'));
}

/** Seconds a running action node lasts (null: no fixed length). */
function simNodeDuration(node: SequenceNodeDef): number | null {
  if (node.type === 'wait') return node.wait?.duration ?? 0;
  if (node.type === 'jump') return node.jump?.wait ? node.jump.hops * node.jump.hopTime : null;
  if (node.type === 'moveDir' && node.moveDir?.wait && node.moveDir.speed > 0) {
    const { dx, dy } = moveDirectionStep(node.moveDir.dir);
    return (Math.hypot(dx, dy) * node.moveDir.distance) / node.moveDir.speed;
  }
  return null;
}

function updateSimHighlights(): void {
  const s = sim;
  const dlg = activeSequence;
  if (!s || !dlg) return;
  const flow = s.hud.flow;
  const running = new Set([...flow.running, ...(flow.showing ? [flow.showing] : [])]);
  const pending = new Set(flow.pending);
  const succ = successorMap(dlg);
  nodesEl.querySelectorAll<HTMLElement>('.dlg-node').forEach((card) => {
    const id = card.dataset.nodeId ?? '';
    if (card.dataset.group) {
      // A subgraph card shows what runs inside it
      const inner = nodesInside(id).map((n) => n.id);
      const r = inner.some((x) => running.has(x));
      const w = !r && inner.some((x) => pending.has(x));
      card.classList.toggle('sim-running', r);
      card.classList.toggle('sim-waiting', w);
      card.classList.toggle('sim-done', !r && !w && inner.some((x) => s.done.has(x)));
      return;
    }
    const node = dlg.nodes.find((n) => n.id === id);
    const isRunning = running.has(id);
    const isWaiting = pending.has(id);
    card.classList.toggle('sim-running', isRunning);
    card.classList.toggle('sim-waiting', isWaiting);
    card.classList.toggle('sim-done', s.done.has(id) && !isRunning && !isWaiting);
    // Progress bar on timed actions
    const dur = isRunning && node ? simNodeDuration(node) : null;
    let bar = card.querySelector<HTMLElement>('.sim-progress');
    if (dur !== null && dur > 0) {
      if (!bar) {
        bar = el('div', 'sim-progress');
        bar.append(el('div', 'sim-progress-fill'));
        card.append(bar);
      }
      const k = Math.min(1, (s.time - (s.starts.get(id) ?? s.time)) / dur);
      (bar.firstElementChild as HTMLElement).style.width = `${Math.round(k * 100)}%`;
    } else {
      bar?.remove();
    }
    // What a waiting node waits for
    if (isWaiting) {
      const blockers = [...running, ...pending].filter((a) => a !== id && canReach(succ, a, id));
      card.title = blockers.length > 0
        ? `Waiting for ${blockers.map((b) => `#${b}`).join(', ')}`
        : running.size > 0 && node && !isActionNode(node) ? 'Waiting for the dialogue box' : 'Waiting';
    } else if (!card.classList.contains('invalid')) {
      card.title = '';
    }
  });
  wiresSvg.querySelectorAll<SVGGElement>('.wire-group').forEach((g) => {
    const hot = (g.getAttribute('data-link') ?? '').split(' ').some((l) => {
      const at = s.hotLinks.get(l);
      return at !== undefined && s.time - at < SIM_LINK_FLASH;
    });
    g.classList.toggle('sim-hot', hot);
  });
}

backdrop.onFrame = (dt) => {
  const s = sim;
  if (!s) return;
  s.time += dt;
  const world = backdrop.world;
  if (world) world.sequenceActive = true;
  if (s.hud.active) {
    s.hud.update(dt);
  } else if (!s.finished) {
    s.finished = true;
    syncSimControls();
  }
  const status = simStatusText();
  if (simStatusEl.textContent !== status) simStatusEl.textContent = status;
  updateSimHighlights();
};

backdrop.afterRender = (encoder, view, w, h, dpr) => {
  if (sim?.hud.active) sim.hud.render(encoder, view, w, h, dpr);
};

btnSimulate.addEventListener('click', () => (sim ? stopSimulation() : startSimulation()));

// ---------- Global Shortcuts & Render All ----------

function renderAll(rebuildInspector = false): void {
  syncBackdrop();
  applyWorldTransform();
  renderSequenceList();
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
    const menuOpen = !spawnMenuEl.classList.contains('hidden');
    closeSpawnMenu();
    if (picking) {
      e.preventDefault();
      endPick();
    } else if (!menuOpen && currentGroup && !isTextEditing(e.target)) {
      e.preventDefault();
      goUp();
    }
  }
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyS') {
      e.preventDefault();
      void save();
    } else if ((e.code === 'KeyC' || e.code === 'KeyX') && !isTextEditing(e.target) && !picking) {
      if (selectedNodes.size === 0 || (e.code === 'KeyX' && isSimulating())) return;
      e.preventDefault();
      const ids = [...selectedNodes];
      if (copySelection() && e.code === 'KeyX') deleteItems(ids);
    } else if (e.code === 'KeyV' && !isTextEditing(e.target) && !picking && !isSimulating()) {
      if (!readClipboard()) return;
      e.preventDefault();
      closeSpawnMenu();
      pasteClipboard(pastePoint());
    } else if (e.code === 'KeyG' && !isTextEditing(e.target) && !isSimulating()) {
      e.preventDefault();
      if (selectedNodes.size > 0) createSubgraph([...selectedNodes]);
    } else if (e.code === 'KeyZ' || e.code === 'KeyY') {
      if (isTextEditing(e.target)) return;
      e.preventDefault();
      if (e.code === 'KeyY' || e.shiftKey) redo();
      else undo();
    }
    return;
  }
  if (isTextEditing(e.target)) return;

  if (e.code === 'KeyF' && e.altKey) {
    e.preventDefault();
    backdrop.fit();
  } else if (e.code === 'KeyF') {
    e.preventDefault();
    fitGraphToView();
  } else if ((e.code === 'Delete' || e.code === 'Backspace') && !isSimulating()) {
    if (activeSequence && selectedNodes.size > 0) {
      e.preventDefault();
      deleteItems([...selectedNodes]);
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
loadAll().catch((err) => reportError('Sequence editor', err instanceof Error ? err.stack ?? err.message : String(err)));
