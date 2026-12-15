// Text editor (texts.html): Scene-editor-style floating docks over a full-viewport WebGPU preview stage.
//   - Left dock (F3): Text Styles list (filter, + Add / Dup / Remove)
//   - Bottom-center dock (F4): Animations workspace (Intro / Idle / Outro)
//   - Right dock (F1): Inspector for the selected text style
// Explicit Save (Ctrl+S) / Discard and snapshot undo / redo (Ctrl+Z / Ctrl+Y), like the Scene editor; dev-only page (saves through /__api/text-styles).
import './projectBoot';
import { installDockResizers } from './dockResize';
import { initGpu, resizeCanvasToDisplay, type Gpu } from './gpu';
import { installGlobalErrorHandlers, reportError } from './errorOverlay';
import { mountTopbar, setTopbarDirty } from './topbar';
import { installDraftGuard, readDraft, writeDraft } from './editorDrafts';
import { UndoHistory, isTextEditing } from './undoHistory';
import { TextAnimationEditor } from './textAnimationEditor';
import { TextRenderer } from './textRenderer';
import {
  DEFAULT_TEXT_FONT,
  TEXT_STYLE_ID_RE,
  defaultTextStyle,
  parseTextStylesFile,
  toGlyphInstance,
  toRendererStyle,
  toShapeOptions,
  type TextAlign,
  type TextStyleDef,
} from './textStyles';

const SELECTED_KEY = 'jueguin.textEditor.selected';
const PREVIEW_KEY = 'jueguin.textEditor.preview.v1';
const DOCK_SIZES_KEY = 'jueguin.textEditor.dockSizes.v1';
const ZOOMS = [0.5, 1, 2, 3, 4];

interface PreviewSettings {
  zoom: number;
  background: string;
}

const preview: PreviewSettings = { zoom: 1, background: '#2c3a30' };
try {
  Object.assign(preview, JSON.parse(localStorage.getItem(PREVIEW_KEY) ?? '{}'));
} catch { /* keep defaults */ }
const savePreview = () => localStorage.setItem(PREVIEW_KEY, JSON.stringify(preview));

let styles: TextStyleDef[] = [];
let savedJson = '';
let selected: TextStyleDef | null = null;
let fonts: string[] = [DEFAULT_TEXT_FONT];
let saving = false;
let filterText = '';
let lastSelId = '';

const outlinerDock = document.getElementById('outliner-root') as HTMLElement;
const browserDock = document.getElementById('browser-root') as HTMLElement;
const inspectorDock = document.getElementById('debug-root') as HTMLElement;
const listEl = document.getElementById('style-list') as HTMLDivElement;
const countEl = document.getElementById('style-count') as HTMLSpanElement;
const filterEl = document.getElementById('style-filter') as HTMLInputElement;
const inspectorEl = document.getElementById('inspector') as HTMLElement;
const stageBarEl = document.getElementById('stage-bar') as HTMLDivElement;
const stageInfoEl = document.getElementById('stage-info') as HTMLDivElement;
const canvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
const btnAdd = document.getElementById('btn-add') as HTMLButtonElement;
const btnDup = document.getElementById('btn-dup') as HTMLButtonElement;
const btnDel = document.getElementById('btn-del') as HTMLButtonElement;

// ---------- Docks (collapse + F1 / F3 / F4 + resize handles, matching Scene editor) ----------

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

const animEditor = new TextAnimationEditor(browserDock, () => edited());
installDockResizers(undefined, DOCK_SIZES_KEY);

// Top bar: same actions and look as the Scene editor (Undo / Redo, status pill, Save turning green when dirty, Discard)
const topbar = mountTopbar('text');
topbar.right.innerHTML = `
  <a class="tb-nav" href="${import.meta.env.BASE_URL}text.html" title="Glyph atlas tests and Bake">Text Lab</a>
  <button id="tx-undo" class="tb-btn" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
  <button id="tx-redo" class="tb-btn" title="Redo (Ctrl+Y / Ctrl+Shift+Z)" disabled>&#8631;</button>
  <span id="tx-status" class="save-pill">Saved</span>
  <button id="tx-save" class="tb-btn" title="Save the text styles (public/data/textStyles.json) (Ctrl+S)">Save</button>
  <button id="tx-discard" class="tb-btn" title="Discard unsaved changes and reload the text styles from disk" disabled>Discard</button>`;
const topEl = <T extends HTMLElement>(id: string) => topbar.root.querySelector<T>(`#${id}`)!;
const btnUndo = topEl<HTMLButtonElement>('tx-undo');
const btnRedo = topEl<HTMLButtonElement>('tx-redo');
const statusEl = topEl<HTMLSpanElement>('tx-status');
const btnSave = topEl<HTMLButtonElement>('tx-save');
const btnDiscard = topEl<HTMLButtonElement>('tx-discard');
// Buttons shouldn't keep keyboard focus
for (const b of [btnUndo, btnRedo, btnSave, btnDiscard]) b.addEventListener('mousedown', (e) => e.preventDefault());

// ---------- Data ----------

const serialize = () => JSON.stringify({ version: 1, styles });
const isDirty = () => serialize() !== savedJson;

function idProblem(def: TextStyleDef): string | null {
  if (!TEXT_STYLE_ID_RE.test(def.id)) return 'Id may only use letters, digits, - and _.';
  if (styles.some((s) => s !== def && s.id === def.id)) return `Id '${def.id}' is used by another style.`;
  return null;
}

function slugify(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'style';
}

function uniqueId(base: string): string {
  const slug = slugify(base);
  let id = slug;
  for (let n = 2; styles.some((s) => s.id === id); n++) id = `${slug}-${n}`;
  return id;
}

/** Loads the text styles from disk; with `restoreDraft` (page load), puts back this tab's unsaved ones. */
async function loadStyles(restoreDraft = false): Promise<void> {
  const [stylesResp, fontsResp] = await Promise.all([fetch('/__api/text-styles'), fetch('/__api/font-atlases')]);
  if (!stylesResp.ok) throw new Error(`GET /__api/text-styles failed (HTTP ${stylesResp.status}).`);
  styles = parseTextStylesFile(await stylesResp.json());
  savedJson = serialize();
  const draft = restoreDraft ? readDraft<unknown>('text') : null;
  if (draft) styles = parseTextStylesFile(draft);
  if (fontsResp.ok) {
    const names = (await fontsResp.json()).names as string[] | undefined;
    if (names?.length) fonts = names;
  }
  const wanted = selected?.id ?? localStorage.getItem(SELECTED_KEY);
  select(styles.find((s) => s.id === wanted) ?? styles[0] ?? null);
  cancelCommit();
  // Undo goes back to the file from restored changes
  const current = captureEntry();
  history = new UndoHistory(current.json === savedJson ? current : { ...current, json: savedJson });
  if (current.json !== savedJson) history.push(current);
  const dirty = isDirty();
  setDirty(dirty, dirty ? 'Unsaved changes restored *' : undefined);
}

/** Writes the unsaved text styles as this page's draft (src/editorDrafts.ts), or removes it. */
function storeDraft(): boolean {
  // Not loaded yet: the draft on storage is still to be restored
  if (!history) return true;
  const json = serialize();
  return writeDraft('text', json !== savedJson ? JSON.parse(json) : null);
}

async function save(): Promise<void> {
  if (saving) return;
  flushCommit();
  const bad = styles.map(idProblem).find((p) => p);
  if (bad) {
    statusEl.textContent = `Not saved: ${bad}`;
    return;
  }
  saving = true;
  try {
    const body = serialize();
    const resp = await fetch('/__api/text-styles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const result = await resp.json().catch(() => ({}));
    if (!resp.ok || !result.ok) throw new Error(result.error ?? `HTTP ${resp.status}`);
    savedJson = body;
    setDirty(false, 'Saved textStyles.json');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Save failed: ${msg}`;
    reportError('Text styles save', msg);
  } finally {
    saving = false;
    syncToolbar();
  }
}

async function discard(): Promise<void> {
  flushCommit();
  if (!isDirty()) return;
  if (!window.confirm('Discard unsaved changes to the text styles and reload them from disk?')) return;
  try {
    await loadStyles();
  } catch (err) {
    reportError('Text styles', err instanceof Error ? err.message : String(err));
  }
}

// ---------- Undo / redo (same rules as the Scene editor) ----------

/** One undo step: every style (as saved) and the selected style's index. */
interface HistoryEntry {
  json: string;
  sel: number;
}

/** Quiet time after the last edit before it becomes an undo step (when no mouse button is held). */
const COMMIT_DELAY_MS = 400;
let history: UndoHistory<HistoryEntry> | null = null;
let commitPending = false;
let commitTimer = 0;
let pointerHeld = false;
/** Index of the style the pending edit changed (the selection may move before it is committed). */
let editSel = -1;

const captureEntry = (): HistoryEntry => ({ json: serialize(), sel: selected ? styles.indexOf(selected) : -1 });

function scheduleCommit(delayMs: number): void {
  window.clearTimeout(commitTimer);
  commitTimer = window.setTimeout(() => {
    // Still dragging a slider: the release schedules the commit
    if (pointerHeld) return;
    commitEdit();
  }, delayMs);
}

function cancelCommit(): void {
  window.clearTimeout(commitTimer);
  commitPending = false;
}

/** Turns a pending edit into an undo step right away (before undo / save / discard). */
function flushCommit(): void {
  if (commitPending) commitEdit();
}

function commitEdit(): void {
  window.clearTimeout(commitTimer);
  if (!commitPending || !history) return;
  commitPending = false;
  const entry: HistoryEntry = { json: serialize(), sel: editSel };
  // Edited and set back by hand (or a no-op edit): no new step
  if (entry.json !== history.present.json) history.push(entry);
  syncToolbar();
}

function applyEntry(entry: HistoryEntry, sel: number, verb: string): void {
  styles = parseTextStylesFile(JSON.parse(entry.json));
  select(styles[sel] ?? styles[Math.min(Math.max(0, sel), styles.length - 1)] ?? null);
  const dirty = isDirty();
  setDirty(dirty, `${verb} · ${dirty ? 'Unsaved *' : 'Saved'}`);
}

function undo(): void {
  if (!history) return;
  flushCommit();
  // Show the style the undone edit touched (selected when that step was recorded)
  const undoneSel = history.present.sel;
  const entry = history.undo();
  if (entry) applyEntry(entry, undoneSel, 'Undo');
}

function redo(): void {
  if (!history || commitPending) return;
  const entry = history.redo();
  if (entry) applyEntry(entry, entry.sel, 'Redo');
}

// Edits made while a mouse button is held (sliders, colour pickers) become one undo step on release
window.addEventListener('pointerdown', () => { pointerHeld = true; }, { capture: true });
const releasePointer = () => {
  pointerHeld = false;
  if (commitPending) scheduleCommit(0);
};
window.addEventListener('pointerup', releasePointer, { capture: true });
window.addEventListener('pointercancel', releasePointer, { capture: true });
window.addEventListener('blur', releasePointer);

// ---------- Toolbar state ----------

let dirtyShown = false;

function setDirty(dirty: boolean, msg?: string): void {
  dirtyShown = dirty;
  btnSave.classList.toggle('dirty', dirty);
  statusEl.textContent = msg ?? (dirty ? 'Unsaved *' : 'Saved');
  syncToolbar();
  setTopbarDirty(dirty);
  storeDraft();
}

function syncToolbar(): void {
  btnSave.disabled = saving;
  btnDiscard.disabled = saving || !dirtyShown;
  btnDup.disabled = !selected;
  btnDel.disabled = !selected;
  const h = history;
  // A pending edit is undoable too (undo() commits it first)
  btnUndo.disabled = !h || (!h.canUndo && !commitPending);
  btnRedo.disabled = !h || !h.canRedo || commitPending;
  btnUndo.title = `Undo (Ctrl+Z)${h ? ` · ${h.undoCount + (commitPending ? 1 : 0)} steps` : ''}`;
  btnRedo.title = `Redo (Ctrl+Y / Ctrl+Shift+Z)${h ? ` · ${h.redoCount} steps` : ''}`;
}

/** Called after every edit. */
function edited(): void {
  renderList();
  updateWarnings();
  commitPending = true;
  editSel = selected ? styles.indexOf(selected) : -1;
  scheduleCommit(COMMIT_DELAY_MS);
  const dirty = isDirty();
  if (dirty !== dirtyShown || statusEl.textContent !== (dirty ? 'Unsaved *' : 'Saved')) setDirty(dirty);
  else syncToolbar();
}

// ---------- Left dock: Text Styles list ----------

filterEl.addEventListener('input', () => {
  filterText = filterEl.value.trim().toLowerCase();
  renderList();
});

function renderList(): void {
  countEl.textContent = String(styles.length);
  listEl.replaceChildren();
  if (styles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No text styles yet. Use + Add.';
    listEl.append(empty);
    return;
  }
  let shown = 0;
  for (const def of styles) {
    if (filterText && !def.name.toLowerCase().includes(filterText) && !def.id.toLowerCase().includes(filterText)) {
      continue;
    }
    shown++;
    const rowEl = document.createElement('div');
    rowEl.className = `ol-row${def === selected ? ' active' : ''}${idProblem(def) ? ' invalid' : ''}`;
    rowEl.title = `${def.name || '(unnamed)'} (${def.id})`;
    const name = document.createElement('span');
    name.className = 'ol-name';
    name.textContent = def.name || '(unnamed)';
    const id = document.createElement('span');
    id.className = 'ol-meta';
    id.textContent = def.id;
    rowEl.append(name, id);
    rowEl.addEventListener('click', () => select(def));
    listEl.append(rowEl);
  }
  if (shown === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No matching styles.';
    listEl.append(empty);
  }
  const selKey = selected ? `${styles.indexOf(selected)}:${selected.id}` : '';
  if (selKey !== lastSelId) {
    lastSelId = selKey;
    listEl.querySelector('.ol-row.active')?.scrollIntoView({ block: 'nearest' });
  }
}

function select(def: TextStyleDef | null): void {
  selected = def;
  if (def) localStorage.setItem(SELECTED_KEY, def.id);
  renderList();
  renderInspector();
  animEditor.setStyle(def);
  syncToolbar();
}

btnAdd.addEventListener('click', () => {
  const def = defaultTextStyle(uniqueId('new-style'), 'New style');
  styles.push(def);
  select(def);
  edited();
});
btnDup.addEventListener('click', () => {
  if (!selected) return;
  const copy = structuredClone(selected);
  copy.name = `${selected.name} copy`;
  copy.id = uniqueId(`${selected.id}-copy`);
  styles.splice(styles.indexOf(selected) + 1, 0, copy);
  select(copy);
  edited();
});
btnDel.addEventListener('click', () => {
  if (!selected) return;
  const i = styles.indexOf(selected);
  styles.splice(i, 1);
  select(styles[Math.min(i, styles.length - 1)] ?? null);
  edited();
});
btnSave.addEventListener('click', () => void save());
btnDiscard.addEventListener('click', () => void discard());
btnUndo.addEventListener('click', undo);
btnRedo.addEventListener('click', redo);
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.code === 'KeyS') {
    e.preventDefault();
    void save();
  } else if (e.code === 'KeyZ' || e.code === 'KeyY') {
    // Text fields keep their own text undo
    if (isTextEditing(e.target)) return;
    e.preventDefault();
    if (e.code === 'KeyY' || e.shiftKey) redo();
    else undo();
  }
});
// Unsaved changes are kept for the other editor pages and reloads of this tab (src/editorDrafts.ts)
installDraftGuard({ isDirty, store: storeDraft });

// ---------- Right dock: Inspector ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Inspector section; with `toggle` the header gets an enable checkbox that dims the body when off. */
function section(title: string, toggle?: { get: () => boolean; set: (v: boolean) => void }): HTMLDivElement {
  const sec = el('div', 'sec');
  const head = el('div', 'sec-head');
  head.append(el('span', 'sec-title', title));
  const body = el('div', 'sec-body');
  if (toggle) {
    const label = el('label', 'chk');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = toggle.get();
    sec.classList.toggle('off', !box.checked);
    box.addEventListener('change', () => {
      toggle.set(box.checked);
      sec.classList.toggle('off', !box.checked);
      edited();
    });
    label.append(box, 'On');
    head.append(label);
  }
  sec.append(head, body);
  inspectorEl.append(sec);
  return body;
}

function row(parent: HTMLElement, label: string): HTMLDivElement {
  const r = el('div', 'row');
  r.append(el('span', 'lbl', label));
  parent.append(r);
  return r;
}

function textRow(parent: HTMLElement, label: string, get: () => string, set: (v: string) => void): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.value = get();
  input.addEventListener('input', () => {
    set(input.value);
    edited();
  });
  row(parent, label).append(input);
  return input;
}

/** Slider + number box. The slider covers [min, max]; the number box accepts anything >= `hardMin`. */
function numberRow(parent: HTMLElement, label: string, min: number, max: number, step: number,
  get: () => number, set: (v: number) => void, hardMin = -Infinity): void {
  const range = el('input');
  range.type = 'range';
  range.min = String(min);
  range.max = String(max);
  range.step = String(step);
  const box = el('input', 'num');
  box.type = 'number';
  box.step = String(step);
  const sync = () => {
    range.value = String(get());
    box.value = String(get());
  };
  sync();
  range.addEventListener('input', () => {
    set(Number(range.value));
    box.value = range.value;
    edited();
  });
  box.addEventListener('input', () => {
    const v = Number(box.value);
    if (box.value === '' || !Number.isFinite(v)) return;
    set(Math.max(hardMin, v));
    range.value = String(get());
    edited();
  });
  box.addEventListener('change', sync);
  row(parent, label).append(range, box);
}

function colorRow(parent: HTMLElement, label: string, layer: { color: string; alpha: number }): void {
  const pick = el('input');
  pick.type = 'color';
  pick.value = layer.color;
  pick.addEventListener('input', () => {
    layer.color = pick.value;
    edited();
  });
  const r = row(parent, label);
  r.append(pick);
  const alpha = el('div', 'row');
  alpha.style.flex = '1';
  r.append(alpha);
  numberRow(alpha, '', 0, 1, 0.01, () => layer.alpha, (v) => { layer.alpha = Math.min(1, v); }, 0);
  // numberRow adds its own nested row; flatten it into this one
  const nested = alpha.lastElementChild as HTMLElement;
  nested.querySelector('.lbl')?.remove();
  nested.style.flex = '1';
  nested.title = 'Alpha';
}

function selectRow<T extends string>(parent: HTMLElement, label: string, options: { value: T; label: string }[],
  get: () => T, set: (v: T) => void): void {
  const sel = el('select');
  for (const o of options) sel.append(new Option(o.label, o.value));
  sel.value = get();
  sel.addEventListener('change', () => {
    set(sel.value as T);
    edited();
  });
  row(parent, label).append(sel);
}

let spreadNote: HTMLDivElement | null = null;
let idNote: HTMLDivElement | null = null;

function renderInspector(): void {
  inspectorEl.replaceChildren();
  spreadNote = null;
  idNote = null;
  const def = selected;
  if (!def) {
    const sec = section('Text style');
    sec.append(el('div', 'note', 'Select a style in the list, or add one.'));
    return;
  }

  const general = section('Style');
  textRow(general, 'Name', () => def.name, (v) => { def.name = v; });
  textRow(general, 'Id', () => def.id, (v) => { def.id = v.trim(); });
  idNote = el('div', 'note error');
  general.append(idNote);

  const sample = section('Preview text');
  const area = el('textarea');
  area.value = def.sample;
  area.rows = 3;
  area.addEventListener('input', () => {
    def.sample = area.value;
    edited();
  });
  sample.append(area);

  const font = section('Font');
  const fontOptions = [...new Set([...fonts, def.font])].map((f) => ({ value: f, label: f }));
  selectRow(font, 'Atlas', fontOptions, () => def.font, (v) => { def.font = v; });
  numberRow(font, 'Size', 8, 160, 1, () => def.size, (v) => { def.size = v; }, 1);
  numberRow(font, 'Letter spacing', -10, 30, 0.5, () => def.letterSpacing, (v) => { def.letterSpacing = v; });
  numberRow(font, 'Line spacing', -30, 60, 1, () => def.lineSpacing, (v) => { def.lineSpacing = v; });
  selectRow<TextAlign>(font, 'Align', [
    { value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' },
  ], () => def.align, (v) => { def.align = v; });
  font.append(el('div', 'note', 'Spacing and effect sizes are in font atlas px: they scale with Size.'));

  const fill = section('Fill');
  colorRow(fill, 'Color', def.fill);
  numberRow(fill, 'Weight', -4, 8, 0.25, () => def.fill.weight, (v) => { def.fill.weight = v; });
  numberRow(fill, 'Softness', 0, 12, 0.25, () => def.fill.softness, (v) => { def.fill.softness = v; }, 0);

  const outline = section('Outline', { get: () => def.outline.enabled, set: (v) => { def.outline.enabled = v; } });
  colorRow(outline, 'Color', def.outline);
  numberRow(outline, 'Width', 0, 16, 0.25, () => def.outline.width, (v) => { def.outline.width = v; }, 0);

  const glow = section('Glow', { get: () => def.glow.enabled, set: (v) => { def.glow.enabled = v; } });
  colorRow(glow, 'Color', def.glow);
  numberRow(glow, 'Radius', 0, 16, 0.25, () => def.glow.radius, (v) => { def.glow.radius = v; }, 0);
  spreadNote = el('div', 'note warn');
  glow.append(spreadNote);

  const shadow = section('Shadow', { get: () => def.shadow.enabled, set: (v) => { def.shadow.enabled = v; } });
  colorRow(shadow, 'Color', def.shadow);
  numberRow(shadow, 'Offset X', -16, 16, 0.5, () => def.shadow.x, (v) => { def.shadow.x = v; });
  numberRow(shadow, 'Offset Y', -16, 16, 0.5, () => def.shadow.y, (v) => { def.shadow.y = v; });
  numberRow(shadow, 'Softness', 0, 12, 0.25, () => def.shadow.softness, (v) => { def.shadow.softness = v; }, 0);

  updateWarnings();
}

function updateWarnings(): void {
  const def = selected;
  if (!def) return;
  if (idNote) {
    const problem = idProblem(def);
    idNote.textContent = problem ?? '';
    idNote.style.display = problem ? '' : 'none';
  }
  if (spreadNote) {
    const spread = readyRenderers.get(def.font)?.layout.spread;
    const reach = (def.outline.enabled ? def.outline.width : 0) + (def.glow.enabled ? def.glow.radius : 0) + Math.max(0, def.fill.weight);
    const over = spread !== undefined && reach > spread;
    spreadNote.textContent = over
      ? `Outline + glow + weight (${reach}) go past the atlas spread (${spread}): the edge gets clipped.`
      : '';
    spreadNote.style.display = over ? '' : 'none';
  }
}

// ---------- Preview stage ----------

function renderStageBar(): void {
  stageBarEl.replaceChildren();
  stageBarEl.append(el('span', 'lbl', 'Zoom'));
  const zoom = el('select');
  for (const z of ZOOMS) zoom.append(new Option(`${z}x`, String(z)));
  zoom.value = String(ZOOMS.includes(preview.zoom) ? preview.zoom : 1);
  zoom.addEventListener('change', () => {
    preview.zoom = Number(zoom.value);
    savePreview();
  });
  const bg = el('input');
  bg.type = 'color';
  bg.value = preview.background;
  bg.title = 'Preview background (editor only)';
  bg.addEventListener('input', () => {
    preview.background = bg.value;
    savePreview();
  });
  stageBarEl.append(zoom, el('span', 'lbl', 'Bg'), bg);
}

/** Unobstructed stage rect (in canvas-relative CSS px) between the open floating docks. */
function getVisibleStageRect(): { left: number; top: number; width: number; height: number } {
  const cr = canvas.getBoundingClientRect();
  let left = 0;
  let right = cr.width;
  const top = 0;
  let bottom = cr.height;

  if (!outlinerDock.classList.contains('collapsed')) {
    left = Math.max(left, outlinerDock.getBoundingClientRect().right - cr.left);
  }
  if (!inspectorDock.classList.contains('collapsed')) {
    right = Math.min(right, inspectorDock.getBoundingClientRect().left - cr.left);
  }
  if (!browserDock.classList.contains('collapsed')) {
    bottom = Math.min(bottom, browserDock.getBoundingClientRect().top - cr.top);
  }
  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

const rendererPromises = new Map<string, Promise<TextRenderer>>();
const readyRenderers = new Map<string, TextRenderer>();

function getRenderer(gpu: Gpu, font: string): TextRenderer | null {
  if (!rendererPromises.has(font)) {
    const p = TextRenderer.create(gpu.device, gpu.format, `/fonts/baked/${font}`);
    rendererPromises.set(font, p);
    p.then((r) => {
      readyRenderers.set(font, r);
      updateWarnings();
    }, (err) => {
      reportError('Text editor', `Font atlas '${font}' failed to load: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  return readyRenderers.get(font) ?? null;
}

function hexToClear(hex: string): GPUColor {
  const v = parseInt(hex.slice(1), 16);
  return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255, a: 1 };
}

async function start(): Promise<void> {
  installGlobalErrorHandlers();
  renderStageBar();
  const gpu = await initGpu(canvas);
  await loadStyles(true);
  let lastInfo = '';
  let lastFrameMs = performance.now();

  const frame = (nowMs: number) => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    resizeCanvasToDisplay(canvas);
    const W = canvas.width;
    const H = canvas.height;
    const encoder = gpu.device.createCommandEncoder({ label: 'text-editor' });
    const view = gpu.context.getCurrentTexture().createView();
    encoder.beginRenderPass({
      label: 'text-editor-clear',
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: hexToClear(preview.background) }],
    }).end();

    let info = '';
    const def = selected;
    const r = def ? getRenderer(gpu, def.font) : null;
    if (def && r) {
      const dpr = window.devicePixelRatio || 1;
      const shaped = r.shape(def.sample, toShapeOptions(def));
      const animated = animEditor.tickAndPush(dt, r, def, shaped);
      if (!animated) {
        const base = toGlyphInstance(def);
        r.begin();
        for (const g of shaped.glyphs) r.push(g, base);
      }
      const scale = (def.size * dpr * preview.zoom) / r.layout.fontPx;
      const vp = getVisibleStageRect();
      const centerX = (vp.left + vp.width * 0.5) * dpr;
      const centerY = (vp.top + vp.height * 0.5) * dpr;
      const originX = Math.round(centerX - (shaped.width * scale) * 0.5);
      const originY = Math.round(centerY - (shaped.height * scale) * 0.5);
      r.render(encoder, view, W, H, originX, originY, scale, toRendererStyle(def));
      info = `${def.size}px · ${(def.size / r.layout.fontPx).toFixed(3)} of ${r.layout.fontPx}px atlas · ` +
        `${Math.round(shaped.width * scale / dpr)}×${Math.round(shaped.height * scale / dpr)} px · ${shaped.glyphs.length} glyphs`;
    } else if (def) {
      info = `Loading font atlas '${def.font}'...`;
    }
    gpu.device.queue.submit([encoder.finish()]);
    if (info !== lastInfo) {
      stageInfoEl.textContent = info;
      lastInfo = info;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start().catch((err) => reportError('Text editor', err instanceof Error ? err.stack ?? err.message : String(err)));
