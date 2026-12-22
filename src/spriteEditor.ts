// Sprite editor (sprites.html): opens a spritesheet from the asset catalog, shows the animations its sidecar JSON
// describes (src/spriteAnimations.ts: N named animations x N facing directions) and edits its pixels.
//   - Top bar (right): Undo / Redo, status, Open... (Ctrl+O, the catalog picker the Scene editor uses for entity
//     textures), Save (Ctrl+S), Save as..., Discard.
//   - Left strip, Tools: Select (Rectangle M, Mask B: paint the selection, Lasso L), Draw (Pencil P, Line U; Symmetry X: mirrored left-right / top-bottom / both), Edit (Move V).
//   - Palette: a floating window over the centre (drag it by its title) with 6 colour slots; left click on a slot makes
//     it the Pencil's colour, right click changes it (colour picker); on the frame, the left button paints with the active one, the right button picks the colour under the
//     cursor into it.
//   - Tool options bar (top of the centre): changes with the tool (selection mode, brush size / shape, All frames and
//     its layer intensity...).
//   - Right dock (F1, Spritesheet): the whole sheet with one labelled box per animation / direction strip; click a box
//     to select it, a second click picks the frame under the cursor.
//   - Same dock, lower half: the selected strip's animation name and direction (editable: they move the strip into that
//     animation / direction), Frames (lengthen / shorten), Duplicate animation, New animation…, Delete (structural
//     edits: undo steps holding the whole layout, StructSnap; new strips go in the first free gap of the cell grid or
//     new rows), then its controls (See previous frame with
//     its opacity, Mirror from <other side> on a left / right strip, Mirror V / H all frames, in place, on the layer
//     being painted if one is), then Layers: the strip's layers topmost first and Base sheet at the bottom (always
//     shown), other images of the strip's size drawn over its frames. Click a row to paint on it, drag one to reorder
//     (the strip's `layers` order in the sheet's JSON, also the game's drawing order), + adds one (a new image, or one
//     of the catalog of that size); each layer has its own Save, and removing one only drops the link. The i button
//     shows all the data (strip, layers, sheet).
//   - Copy / Cut / Paste (Ctrl+C / X / V): the selected pixels of the current frame; a paste floats where it was
//     copied from (Move tool drags it, arrows nudge it) until Enter or any other edit places it, Esc drops it.
//   - Centre: the selected strip's current frame, large; frame stepping and playback below it. With "All frames" on,
//     every frame of the strip is drawn on top of the others (additive, each at the chosen intensity) and selecting,
//     moving and deleting act on the same pixels of every frame.
//
// Pixels: the whole sheet is one ImageData (the source of truth) mirrored into an offscreen canvas for drawing; a frame
// is just a rect of it, so no per-frame textures are needed. Undo stores the changed rects (before / after), not
// whole-sheet snapshots; selection changes are undo steps too. The selection is a mask in frame-local pixels, shared
// by every frame of the strip. The frame view zooms with the mouse wheel (toward the cursor; the page itself never zooms)
// and pans with the middle button.
import './projectBoot';
import { pickEntityTexture } from './assetPicker';
import { forgetAssetCatalog } from './assetCatalog';
import { installDockResizers } from './dockResize';
import { installDockViewport } from './dockViewport';
import { installDraftGuard, readDraft, writeDraft } from './editorDrafts';
import { installGlobalErrorHandlers, reportError } from './errorOverlay';
import { isTextEditing } from './undoHistory';
import { mountTopbar, setTopbarDirty } from './topbar';
import { askLayerSource, askNewAnimation } from './spriteLayerDialog';
import {
  DEFAULT_FRAME_MS,
  HEAD_ANCHOR,
  NECK_ANCHOR,
  SPRITE_DIRS,
  stripAnchor,
  type AnchorPoint,
  frameDuration,
  frameRect,
  loadSpriteSheetData,
  parseSpriteSheetData,
  serializeSpriteSheetData,
  spriteClips,
  spriteDataUrl,
  stripRect,
  type SpriteAnimation,
  type SpriteClip,
  type SpriteDir,
  type SpriteLayerLink,
  type SpriteStrip,
  type SpriteSheetData,
} from './spriteAnimations';

const DOCK_SIZES_KEY = 'jueguin.spriteEditor.dockSizes.v1';
const LAST_SHEET_KEY = 'jueguin.spriteEditor.lastSheet.v1';
const VIEW_KEY = 'jueguin.spriteEditor.view.v2';
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
const UNDO_LIMIT = 200;

type Tool = 'rect' | 'mask' | 'lasso' | 'pencil' | 'line' | 'move' | 'anchor';
type Symmetry = 'off' | 'h' | 'v' | 'hv';
/** Tools that paint with the palette's active colour and the pencil size (left paints, right picks a colour). */
const isPaintTool = (t: Tool) => t === 'pencil' || t === 'line';
type Rgba = [number, number, number, number];
type SelMode = 'new' | 'add' | 'subtract';

interface Prefs {
  /** Sheet zoom in the right dock; 0 = fit the dock's width. */
  zoom: number;
  boxes: boolean;
  cells: boolean;
  tool: Tool;
  selMode: SelMode;
  brushSize: number;
  brushShape: 'square' | 'round';
  brushErase: boolean;
  /** Select / move / delete act on every frame of the strip, all drawn on top of each other. */
  allFrames: boolean;
  /** Intensity of each frame layer while "All frames" is on (0..1). */
  layerIntensity: number;
  /** Onion skin: the previous frame (on the first one, the last) drawn faded over the current one. */
  onion: boolean;
  /** Onion skin opacity (0.05..1). */
  onionAlpha: number;
  pencilSize: number;
  /** Pencil / Line symmetry: every stamp is also painted mirrored left-right (`h`, around the line x = pivot.x, or the
   *  frame centre without a pivot), upside down (`v`, around the frame centre) or both. */
  symmetry: Symmetry;
  /** The palette's colour slots; alpha 0 = paints transparent (erases). */
  palette: Rgba[];
  activeColor: number;
  /** Top-left of the floating palette window in the centre view (css px); null = bottom left. */
  palettePos: { x: number; y: number } | null;
  /** Anchor tool: the anchor being edited (`head` on bodies, `neck` on heads, or any name). */
  anchorName: string;
  /** Anchor tool: a head sheet drawn on the `head` anchor ('' = none) and whether it shows. */
  anchorPreview: string;
  anchorPreviewOn: boolean;
}

const PALETTE_SLOTS = 6;
const DEFAULT_PALETTE: Rgba[] = [
  [26, 28, 44, 255], [244, 244, 244, 255], [177, 62, 83, 255], [59, 93, 201, 255], [56, 183, 100, 255], [0, 0, 0, 0],
];

const prefs: Prefs = {
  zoom: 0, boxes: true, cells: false, tool: 'rect', selMode: 'new', brushSize: 3, brushShape: 'square',
  brushErase: false, allFrames: false, layerIntensity: 0.45, onion: false, onionAlpha: 0.35,
  pencilSize: 1,
  symmetry: 'off',
  palette: DEFAULT_PALETTE.map((c) => [...c] as Rgba),
  activeColor: 0,
  palettePos: null,
  anchorName: HEAD_ANCHOR,
  anchorPreview: '',
  anchorPreviewOn: true,
};
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}'));
} catch { /* defaults */ }
if (!Array.isArray(prefs.palette)) prefs.palette = [];
if (!['off', 'h', 'v', 'hv'].includes(prefs.symmetry)) prefs.symmetry = 'off';
// Older prefs had 4 colours: keep them, fill the new slots with the defaults
prefs.palette = DEFAULT_PALETTE.map((c, i) => [...(prefs.palette[i] ?? c)] as Rgba);
prefs.onionAlpha = Math.min(1, Math.max(0.05, Number(prefs.onionAlpha) || 0.35));
prefs.activeColor = Math.min(PALETTE_SLOTS - 1, Math.max(0, Math.round(prefs.activeColor) || 0));
const savePrefs = () => localStorage.setItem(VIEW_KEY, JSON.stringify(prefs));

interface Rect { x: number; y: number; w: number; h: number }

// ---------- State ----------

let sheetUrl = '';
/** Pixels of the whole sheet (source of truth) and the canvas they are drawn from. */
let pix: ImageData | null = null;
const src = document.createElement('canvas');
const srcCtx = src.getContext('2d', { willReadFrequently: true })!;
let data: SpriteSheetData | null = null;
let clips: SpriteClip[] = [];
let selected: SpriteClip | null = null;
/** The sheet has no animations: `clips` is one made-up strip, the whole image as a single frame (never saved). */
let wholeImage = false;

/** The whole image as one frame, so a sprite with no animation data can be edited too. */
function wholeImageClip(w: number, h: number): SpriteClip {
  const strip = { x: 0, y: 0, w, h, frames: 1, axis: 'row' as const };
  return { anim: { name: 'Whole image', loop: false, frameMs: 100, directions: { none: strip } }, dir: 'none', strip };
}
let hovered: SpriteClip | null = null;
let frame = 0;
let playing = false;
let playTimer = 0;
let loadToken = 0;

/** Selection mask in frame-local pixels (1 = selected), sized like the selected strip's frames; null = nothing. */
let sel: Uint8Array | null = null;
let selW = 0, selH = 0;

/**
 * A layer of a strip: another image of the strip's size, drawn over its frames. `link` is the entry in
 * the strip's `layers` (part of the sheet's JSON); the pixels live in their own canvas, like the sheet's.
 */
interface Layer {
  link: SpriteLayerLink;
  clip: SpriteClip;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** null while loading, or when the image is missing / of another size (`status`). */
  pix: ImageData | null;
  status: 'loading' | 'ok' | 'missing' | 'size';
  visible: boolean;
  /** Like the sheet's version / savedVersion (-1: not on disk as it is, e.g. a new layer). */
  version: number;
  savedVersion: number;
  /** The image's own sidecar JSON when it had one (kept as is on save), else null (one is generated). */
  fileJson: Record<string, unknown> | null;
  /** The image exists on disk (false for a new layer until its first save). */
  onDisk: boolean;
}
let layers: Layer[] = [];
/** The layer the tools paint on (null: the sheet itself). */
let editLayer: Layer | null = null;
/** The sheet's own pixels are drawn in the frame view (Layers → Base sheet's eye; not saved, back on when a sheet opens). */
let baseVisible = true;
/** The sheet's layer links as on disk (JSON of every strip's `layers`), to tell when the sheet's JSON is unsaved. */
let savedLinks = '';

interface SelSnap { mask: Uint8Array | null; w: number; h: number }
interface UndoPatch {
  id: number;
  label: string;
  /** Where the rects are: a layer, or null for the sheet. */
  surface: Layer | null;
  rects: { r: Rect; before: Uint8ClampedArray; after: Uint8ClampedArray }[];
  /** Selection before / after the step (selection-only steps have no rects). */
  sel?: { before: SelSnap; after: SelSnap };
  /** Structural step (animations added / moved / resized / deleted): the whole layout before / after. */
  struct?: { before: StructSnap; after: StructSnap };
}
const undoStack: UndoPatch[] = [];
const redoStack: UndoPatch[] = [];
let patchSeq = 0;
/** Id of the last applied patch that changed pixels (0: the file as loaded) and the one that matches the file on disk
 *  (-1: none). Selection-only steps don't change it, so selecting never makes the sheet unsaved. */
let version = 0;
let savedVersion = 0;
let saving = false;

// ---------- DOM ----------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const inspectorDock = $('debug-root');
const infoEl = $('info');
const sheetNameEl = $('sheet-name');
const sheetScroll = $('sheet-scroll');
const sheetCanvas = $<HTMLCanvasElement>('sheet-canvas');
const sheetEmpty = $('sheet-empty');
const zoomReadout = $('zoom-readout');
const showBoxes = $<HTMLInputElement>('show-boxes');
const showCells = $<HTMLInputElement>('show-cells');
const toolbarEl = $('toolbar');
const optionsEl = $('tool-options');
const frameView = $('frame-view');
const frameCanvas = $<HTMLCanvasElement>('frame-canvas');
const frameEmpty = $('frame-empty');
const frameTop = $('frame-top');
const frameTitle = $('frame-title');
const frameDir = $('frame-dir');
const frameBar = $('frame-bar');
const frameReadout = $('frame-readout');
const playBtn = frameBar.querySelector<HTMLButtonElement>('[data-act="play"]')!;
const paletteEl = $('palette');
const paletteInput = $<HTMLInputElement>('palette-input');
const viewZoomEl = $('view-zoom');
const viewFitBtn = $<HTMLButtonElement>('view-fit');
const mirrorBtn = $<HTMLButtonElement>('btn-mirror');
const flipBtn = $<HTMLButtonElement>('btn-flip');
const flipVBtn = $<HTMLButtonElement>('btn-flip-v');
const animTitle = $('anim-title');
const animHead = animTitle.parentElement!;
const animNameEl = $<HTMLInputElement>('anim-name');
const animDirEl = $<HTMLSelectElement>('anim-dir');
const animFramesEl = $<HTMLInputElement>('anim-frames');
const dupBtn = $<HTMLButtonElement>('btn-anim-dup');
const newAnimBtn = $<HTMLButtonElement>('btn-anim-new');
const delAnimBtn = $<HTMLButtonElement>('btn-anim-del');
const NEW_ANIM_TITLE = newAnimBtn.title;
const compactBtn = $<HTMLButtonElement>('btn-compact');
const animControls = $('anim-controls');
const onionAlphaEl = $<HTMLInputElement>('onion-alpha');
const infoBtn = $<HTMLButtonElement>('btn-info');
const drawTopBtn = $<HTMLButtonElement>('btn-add-layer');
const DRAW_TOP_TITLE = drawTopBtn.title;
const onionBtn = $<HTMLButtonElement>('btn-onion');
const layersSection = $('layers');
const layersEl = $('layer-rows');

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const noFocus = (b: HTMLElement) => b.addEventListener('mousedown', (e) => e.preventDefault());

// ---------- Top bar ----------

const topbar = mountTopbar('sprites');
topbar.right.innerHTML = `
  <button id="btn-undo" class="tb-btn" title="Undo (Ctrl+Z)">&#8630;</button>
  <button id="btn-redo" class="tb-btn" title="Redo (Ctrl+Y)">&#8631;</button>
  <span id="save-pill" class="save-pill"></span>
  <button id="btn-open" class="tb-btn" title="Open a spritesheet from the asset catalog (Ctrl+O)">Open&hellip;</button>
  <button id="btn-save" class="tb-btn" title="Save the sheet and its animation JSON (Ctrl+S)">Save</button>
  <button id="btn-save-as" class="tb-btn" title="Save as a new sheet next to this one (added to the catalog)">Save as&hellip;</button>
  <button id="btn-discard" class="tb-btn" title="Drop the unsaved changes and reload the sheet from disk">Discard</button>`;
topbar.center.innerHTML = '<span id="tb-file" class="tb-file"></span>';
const btnUndo = $<HTMLButtonElement>('btn-undo');
const btnRedo = $<HTMLButtonElement>('btn-redo');
const savePill = $('save-pill');
const btnOpen = $<HTMLButtonElement>('btn-open');
const btnSave = $<HTMLButtonElement>('btn-save');
const btnSaveAs = $<HTMLButtonElement>('btn-save-as');
const btnDiscard = $<HTMLButtonElement>('btn-discard');
const tbFile = $('tb-file');
for (const b of [btnUndo, btnRedo, btnOpen, btnSave, btnSaveAs, btnDiscard]) noFocus(b);
btnUndo.addEventListener('click', () => undo());
btnRedo.addEventListener('click', () => redo());
btnOpen.addEventListener('click', () => void openFromCatalog());
btnSave.addEventListener('click', () => void save());
btnSaveAs.addEventListener('click', () => void saveAs());
btnDiscard.addEventListener('click', () => void discard());

const linksJson = () => JSON.stringify(clips.map((c) => c.strip.layers ?? []));
const layerDirty = (l: Layer) => l.version !== l.savedVersion;
/** The sheet itself: its pixels or its JSON (layer links). */
const sheetDirty = () => version !== savedVersion || (!!pix && linksJson() !== savedLinks);
const isDirty = () => sheetDirty() || layers.some(layerDirty);

function refreshDirty(): void {
  const dirty = isDirty();
  btnSave.classList.toggle('dirty', dirty);
  btnSave.disabled = !pix || saving;
  btnSaveAs.disabled = !pix || saving;
  btnDiscard.disabled = !pix || !dirty;
  btnUndo.disabled = !undoStack.length;
  btnRedo.disabled = !redoStack.length;
  savePill.textContent = !pix ? '' : saving ? 'Saving…' : dirty ? 'Unsaved *' : 'Saved';
  setTopbarDirty(dirty);
  scheduleDraft();
  renderLayers();
  renderStructControls();
}

// ---------- Docks (collapse + F1 / F4 + resize handles) ----------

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
setupDock(inspectorDock, 'F1', 'inspector-collapsed');
installDockViewport();
installDockResizers(undefined, DOCK_SIZES_KEY);

// ---------- Drafts (unsaved pixels survive moving between editor pages) ----------

interface SpritesDraft {
  url: string;
  png: string;
  data: Record<string, unknown> | null;
  /** Unsaved layers' pixels, by image URL. */
  layers?: { image: string; png: string }[];
}
let draftTimer = 0;

function storeDraft(): boolean {
  clearTimeout(draftTimer);
  if (!pix) return true;  // still loading: keep whatever draft there is
  placeFloating();
  if (!isDirty()) return writeDraft('sprites', null);
  const draft: SpritesDraft = {
    url: sheetUrl, png: src.toDataURL('image/png'), data: data ? serializeSpriteSheetData(data) : null,
    layers: layers.filter((l) => l.pix && layerDirty(l)).map((l) => ({ image: l.link.image, png: l.canvas.toDataURL('image/png') })),
  };
  return writeDraft('sprites', draft);
}
function scheduleDraft(): void {
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(storeDraft, 400);
}
installDraftGuard({ isDirty, store: storeDraft });

// ---------- Loading / saving ----------

function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  return img.decode().then(() => img);
}

async function openFromCatalog(): Promise<void> {
  if (isDirty() && !window.confirm('The open sheet has unsaved changes. Open another one and lose them?')) return;
  const pick = await pickEntityTexture({
    entityName: '', title: 'Open a spritesheet', noArea: true, tile: 16, currentUrl: sheetUrl || undefined,
  });
  if (pick) await openSheet(pick.item.url);
}

async function openSheet(url: string, opts: { restoreDraft?: boolean } = {}): Promise<void> {
  const token = ++loadToken;
  stop();
  sheetUrl = url;
  localStorage.setItem(LAST_SHEET_KEY, url);
  tbFile.textContent = url;
  tbFile.title = url;
  sheetNameEl.textContent = url.split('/').pop() ?? '';
  pix = null;
  data = null;
  clips = [];
  wholeImage = false;
  layers = [];
  editLayer = null;
  baseVisible = true;
  floating = null;
  savedLinks = '';
  selected = null;
  hovered = null;
  frame = 0;
  clearSelection(false);
  undoStack.length = 0;
  redoStack.length = 0;
  version = savedVersion = 0;
  refreshAll();

  const draft = opts.restoreDraft ? readDraft<SpritesDraft>('sprites') : null;
  const useDraft = draft && draft.url === url ? draft : null;
  let img: HTMLImageElement;
  try {
    // Cache-busted: the file may have just been saved
    img = await loadImage(useDraft ? useDraft.png : `${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`);
  } catch {
    if (token !== loadToken) return;
    reportError('Sprites', `Could not load the image ${url}`);
    refreshAll();
    return;
  }
  let sheetData: SpriteSheetData | null = null;
  try {
    sheetData = useDraft?.data ? parseSpriteSheetData(useDraft.data, url.split('/').pop()) : await loadSpriteSheetData(url);
  } catch (err) {
    reportError('Sprites', `Could not read ${spriteDataUrl(url)}: ${String(err)}`);
  }
  if (token !== loadToken) return;
  src.width = img.width;
  src.height = img.height;
  srcCtx.clearRect(0, 0, src.width, src.height);
  srcCtx.drawImage(img, 0, 0);
  pix = srcCtx.getImageData(0, 0, src.width, src.height);
  data = sheetData;
  clips = data ? spriteClips(data) : [];
  wholeImage = clips.length === 0;
  if (wholeImage) clips = [wholeImageClip(src.width, src.height)];
  selected = clips[0] ?? null;
  savedLinks = linksJson();
  if (useDraft) savedVersion = -1;  // restored unsaved pixels: dirty until saved or discarded
  loadLayers(token, useDraft?.layers ?? []);
  refreshAll();
  refreshDirty();
}

function makeLayer(link: SpriteLayerLink, clip: SpriteClip): Layer {
  const canvas = document.createElement('canvas');
  const r = stripRect(clip.strip);
  canvas.width = r.w;
  canvas.height = r.h;
  return {
    link, clip, canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })!, pix: null, status: 'loading',
    visible: true, version: 0, savedVersion: 0, fileJson: null, onDisk: true,
  };
}

/** Loads one layer's image into its canvas (or a draft's unsaved pixels); a wrong size keeps it unusable. */
async function fillLayer(l: Layer, imageUrl: string): Promise<boolean> {
  let img: HTMLImageElement;
  try {
    img = await loadImage(imageUrl);
  } catch {
    l.status = 'missing';
    return false;
  }
  if (img.width !== l.canvas.width || img.height !== l.canvas.height) {
    l.status = 'size';
    return false;
  }
  l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
  l.ctx.drawImage(img, 0, 0);
  l.pix = l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
  l.status = 'ok';
  return true;
}

/** The image's own sidecar JSON, raw (kept when the layer is saved), or null. */
async function readLayerJson(imageUrl: string): Promise<Record<string, unknown> | null> {
  try {
    const resp = await fetch(spriteDataUrl(imageUrl), { cache: 'no-store' });
    if (!resp.ok) return null;
    const j = await resp.json();
    return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Creates and loads the layers every strip links to (after a sheet was opened). */
function loadLayers(token: number, drafts: { image: string; png: string }[]): void {
  for (const clip of clips) {
    for (const link of clip.strip.layers ?? []) {
      const l = makeLayer(link, clip);
      layers.push(l);
      const draft = drafts.find((d) => d.image === link.image);
      void (async () => {
        const [okFill, json] = await Promise.all([
          fillLayer(l, draft ? draft.png : `${link.image}${link.image.includes('?') ? '&' : '?'}v=${Date.now()}`),
          readLayerJson(link.image),
        ]);
        if (token !== loadToken) return;
        l.fileJson = json;
        if (okFill && draft) l.savedVersion = -1;
        redrawPixels();
        refreshDirty();
      })();
    }
  }
}

function sheetPath(url: string): string | null {
  const path = new URL(url, location.origin).pathname.replace(/^\/+/, '');
  return /^library\/.+\.png$/i.test(path) ? decodeURIComponent(path) : null;
}

async function pngBase64(canvas: HTMLCanvasElement = src): Promise<string> {
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('Could not encode the PNG.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fileData(imageName: string): Record<string, unknown> {
  if (data) return serializeSpriteSheetData({ ...data, image: imageName });
  return { format: 'jueguin-sprite', version: 1, image: imageName, cell: { w: src.width, h: src.height }, animations: [] };
}

/** POSTs a sheet (or only its JSON) to the save API; false (error reported) when it failed. */
async function postSheet(url: string, body: () => Promise<Record<string, unknown>>): Promise<boolean> {
  const path = sheetPath(url);
  if (!path || !pix) {
    reportError('Sprites', `Only sheets in public/library can be saved (${url}).`);
    return false;
  }
  saving = true;
  refreshDirty();
  try {
    const resp = await fetch('/__api/sprite-sheet', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, ...await body() }),
    });
    const out = await resp.json().catch(() => ({}));
    if (!resp.ok || !out.ok) throw new Error(out.error ?? `HTTP ${resp.status}`);
    // Save as / a new layer may have added it to catalog.json: Open… and the layer picker read it again
    forgetAssetCatalog();
    return true;
  } catch (err) {
    // Keep the unsaved pixels (sheet and layers) in this tab's draft right away, so a reload can't lose them
    const kept = storeDraft();
    const offline = err instanceof TypeError;
    reportError('Sprites', offline
      ? `Save failed: the dev server is not answering (${String(err)}). Start it again (npx.cmd vite --port 5173 --strictPort) and press Save: `
        + (kept ? 'your changes stay in this tab and survive a reload.' : 'keep this tab open, your changes could not be stored as a draft.')
      : `Save failed: ${String(err)}`);
    return false;
  } finally {
    saving = false;
    refreshDirty();
  }
}

async function writeSheet(url: string, register: boolean): Promise<boolean> {
  const name = url.split('/').pop()!;
  return postSheet(url, async () => ({
    // A plain image (no animation data) gets no sidecar JSON
    png: await pngBase64(), data: data ? fileData(decodeURIComponent(name)) : null, width: src.width, height: src.height,
    ...(register ? { register: { fromUrl: sheetUrl } } : {}),
  }));
}

/** Writes only the sheet's JSON (its layer links), leaving its pixels on disk as they are. */
async function writeSheetJson(): Promise<boolean> {
  const name = sheetUrl.split('/').pop()!;
  if (!await postSheet(sheetUrl, async () => ({ dataOnly: true, data: fileData(decodeURIComponent(name)) }))) return false;
  savedLinks = linksJson();
  writeDraftIfClean();
  refreshDirty();
  return true;
}

/** The sidecar JSON a layer image gets: one animation (the strip's), its frames from (0, 0). */
function layerFileData(l: Layer): Record<string, unknown> {
  const fileName = decodeURIComponent(l.link.image.split('/').pop()!);
  if (l.fileJson) return { ...l.fileJson, image: fileName };
  const { anim, dir, strip } = l.clip;
  return serializeSpriteSheetData({
    image: fileName,
    cell: { w: strip.w, h: strip.h },
    pivot: data?.pivot,
    animations: [{
      name: anim.name, loop: anim.loop, frameMs: Array.isArray(anim.frameMs) ? [...anim.frameMs] : anim.frameMs,
      directions: { [dir]: { x: 0, y: 0, w: strip.w, h: strip.h, frames: strip.frames, axis: strip.axis } },
    }],
    meta: { layerOf: { sheet: sheetUrl, animation: anim.name, direction: dir, name: l.link.name } },
    source: 'native',
  });
}

/** Writes a layer's PNG + JSON (a new one is added to the catalog as a copy of the sheet's entry). */
async function writeLayer(l: Layer): Promise<boolean> {
  if (!l.pix) return false;
  const ok = await postSheet(l.link.image, async () => ({
    png: await pngBase64(l.canvas), data: layerFileData(l), width: l.canvas.width, height: l.canvas.height,
    register: { fromUrl: sheetUrl },
  }));
  if (ok) {
    l.savedVersion = l.version;
    l.fileJson ??= layerFileData(l);
    l.onDisk = true;
  }
  return ok;
}

/** Drops the draft once nothing is unsaved. */
function writeDraftIfClean(): void {
  if (!isDirty()) writeDraft('sprites', null);
}

/** A layer's Save: its file, and the sheet's JSON too when the link isn't on disk yet. */
async function saveLayer(l: Layer): Promise<void> {
  if (saving || !await writeLayer(l)) return;
  if (linksJson() !== savedLinks) await writeSheetJson();
  writeDraftIfClean();
  refreshDirty();
}

/** Save (Ctrl+S): every unsaved layer, then the sheet (pixels + JSON). */
async function save(): Promise<void> {
  flushAnchorNudge();
  if (!pix || saving) return;
  placeFloating();
  for (const l of layers) if (l.pix && layerDirty(l) && !await writeLayer(l)) return;
  if (await writeSheet(sheetUrl, false)) {
    savedVersion = version;
    savedLinks = linksJson();
    if (data) data.image = sheetUrl.split('/').pop()!;
    writeDraftIfClean();
    refreshDirty();
  }
}

/**
 * Whether an image file exists. A missing file can still answer 200 (the dev server's fallback serves index.html),
 * so only an image response counts.
 */
async function imageExists(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return r.ok && (r.headers.get('content-type') ?? '').startsWith('image/');
  } catch {
    return false;
  }
}

async function saveAs(): Promise<void> {
  if (!pix || saving) return;
  const base = sheetUrl.split('/').pop()!.replace(/\.png$/i, '');
  const name = window.prompt('Save the sheet as (same folder, letters, digits, - and _):', `${base}_copy`)?.trim();
  if (!name) return;
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    window.alert('Use only letters, digits, - and _.');
    return;
  }
  const url = sheetUrl.replace(/[^/]+$/, `${name}.png`);
  const exists = await imageExists(url);
  if (exists && !window.confirm(`${name}.png already exists. Overwrite it?`)) return;
  if (await writeSheet(url, !exists)) {
    sheetUrl = url;
    localStorage.setItem(LAST_SHEET_KEY, url);
    tbFile.textContent = url;
    tbFile.title = url;
    sheetNameEl.textContent = `${name}.png`;
    if (data) data.image = `${name}.png`;
    savedVersion = version;
    savedLinks = linksJson();
    writeDraftIfClean();
    refreshDirty();
  }
}

async function discard(): Promise<void> {
  if (!pix || !isDirty()) return;
  if (!window.confirm('Drop every unsaved change and reload the sheet from disk?')) return;
  writeDraft('sprites', null);
  await openSheet(sheetUrl);
}

// ---------- Pixels & undo ----------

/** Pixels / canvas the tools edit: the open layer's, or the sheet's. */
const surfacePix = (s: Layer | null = editLayer) => (s ? s.pix! : pix!);
const surfaceCtx = (s: Layer | null = editLayer) => (s ? s.ctx : srcCtx);

/** Rect of frame `i` of the selected strip on the edited surface (a layer starts at the strip's first frame). */
function editFrameRect(i: number): Rect {
  const r = frameRect(selected!.strip, i);
  return editLayer ? { ...r, x: r.x - selected!.strip.x, y: r.y - selected!.strip.y } : r;
}

function readRect(r: Rect, s: Layer | null = editLayer): Uint8ClampedArray {
  const img = surfacePix(s);
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const o = ((r.y + y) * img.width + r.x) * 4;
    out.set(img.data.subarray(o, o + r.w * 4), y * r.w * 4);
  }
  return out;
}

function writeRect(r: Rect, buf: Uint8ClampedArray, s: Layer | null = editLayer): void {
  const img = surfacePix(s);
  for (let y = 0; y < r.h; y++) {
    img.data.set(buf.subarray(y * r.w * 4, (y + 1) * r.w * 4), ((r.y + y) * img.width + r.x) * 4);
  }
  surfaceCtx(s).putImageData(img, 0, 0, r.x, r.y, r.w, r.h);
}

function snapSel(): SelSnap {
  return { mask: hasSelection() ? new Uint8Array(sel!) : null, w: selW, h: selH };
}

function sameSel(a: SelSnap, b: SelSnap): boolean {
  if (!a.mask || !b.mask) return !a.mask && !b.mask;
  return a.w === b.w && a.h === b.h && a.mask.every((v, i) => v === b.mask![i]);
}

function restoreSel(s: SelSnap): void {
  sel = s.mask ? new Uint8Array(s.mask) : null;
  if (s.mask) {
    selW = s.w;
    selH = s.h;
  }
  selEdges = null;
}

/** Id of the newest undo step that changed pixels of a surface (0 = none). */
function pixelVersion(s: Layer | null): number {
  for (let i = undoStack.length - 1; i >= 0; i--) {
    const p = undoStack[i];
    if ((p.rects.length || p.struct) && p.surface === s) return p.id;
  }
  return 0;
}

function refreshVersions(): void {
  version = pixelVersion(null);
  for (const l of layers) l.version = pixelVersion(l);
}

/** Records an edit of `rects` already written to the pixels (`before` = their content before it) and / or a selection
 *  change (`selBefore` = the selection before it; the current one is the after). One undo step. */
function pushPatch(label: string, rects: { r: Rect; before: Uint8ClampedArray }[], selBefore?: SelSnap): void {
  const changed = rects
    .map(({ r, before }) => ({ r, before, after: readRect(r) }))
    .filter((p) => p.after.some((v, i) => v !== p.before[i]));
  const selAfter = selBefore ? snapSel() : null;
  const selChange = selBefore && selAfter && !sameSel(selBefore, selAfter) ? { before: selBefore, after: selAfter } : undefined;
  if (!changed.length && !selChange) return;
  const patch: UndoPatch = { id: ++patchSeq, label, surface: editLayer, rects: changed, sel: selChange };
  undoStack.push(patch);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  if (changed.length) {
    if (editLayer) editLayer.version = patch.id;
    else version = patch.id;
  }
  refreshDirty();
}

function undo(): void {
  flushAnchorNudge();
  placeFloating();
  const p = undoStack.pop();
  if (!p || !pix) return;
  stop();
  if (p.struct) restoreStruct(p.struct.before);
  for (const { r, before } of p.rects) writeRect(r, before, p.surface);
  if (p.sel) restoreSel(p.sel.before);
  redoStack.push(p);
  refreshVersions();
  if (p.struct) refreshAll();
  refreshDirty();
  redrawPixels();
}

function redo(): void {
  flushAnchorNudge();
  placeFloating();
  const p = redoStack.pop();
  if (!p || !pix) return;
  stop();
  if (p.struct) restoreStruct(p.struct.after);
  for (const { r, after } of p.rects) writeRect(r, after, p.surface);
  if (p.sel) restoreSel(p.sel.after);
  undoStack.push(p);
  refreshVersions();
  if (p.struct) refreshAll();
  refreshDirty();
  redrawPixels();
}

/** Frame rects the edit tools act on: every frame of the strip with "All frames" on, else the current one. */
function targetRects(): Rect[] {
  if (!selected) return [];
  if (!prefs.allFrames) return [editFrameRect(frame)];
  return Array.from({ length: selected.strip.frames }, (_, i) => editFrameRect(i));
}

// ---------- Selection ----------

function frameSize(): { w: number; h: number } {
  return selected ? { w: selected.strip.w, h: selected.strip.h } : { w: 0, h: 0 };
}

function hasSelection(): boolean {
  return !!sel && sel.some((v) => v);
}

function ensureMask(): Uint8Array {
  const { w, h } = frameSize();
  if (!sel || selW !== w || selH !== h) {
    sel = new Uint8Array(w * h);
    selW = w;
    selH = h;
  }
  return sel;
}

/** Drops the selection; `redraw` (a user's Deselect) also makes it an undo step. */
function clearSelection(redraw = true): void {
  if (redraw) placeFloating();
  const before = redraw ? snapSel() : null;
  sel = null;
  selEdges = null;
  if (!redraw) return;
  pushPatch('Deselect', [], before!);
  drawFrame();
}

/** Combines a new shape (mask of the frame's size) into the selection. */
function applySelection(shape: Uint8Array, mode: SelMode): void {
  placeFloating();
  const before = snapSel();
  const m = ensureMask();
  for (let i = 0; i < m.length; i++) {
    if (mode === 'new') m[i] = shape[i];
    else if (mode === 'add') m[i] = m[i] | shape[i];
    else if (shape[i]) m[i] = 0;
  }
  selEdges = null;
  pushPatch('Select', [], before);
  drawFrame();
}

function selectAll(): void {
  const { w, h } = frameSize();
  if (!w) return;
  applySelection(new Uint8Array(w * h).fill(1), 'new');
}

function invertSelection(): void {
  if (!selected) return;
  placeFloating();
  const before = snapSel();
  const m = ensureMask();
  for (let i = 0; i < m.length; i++) m[i] = m[i] ? 0 : 1;
  selEdges = null;
  pushPatch('Invert selection', [], before);
  drawFrame();
}

/** Mode of a new rectangle / lasso: Shift adds, Alt subtracts, else the options bar's mode. */
function modeFor(e: PointerEvent | MouseEvent): SelMode {
  return e.shiftKey ? 'add' : e.altKey ? 'subtract' : prefs.selMode;
}

/** Boundary of the selection as merged horizontal / vertical edges in frame pixels (marching ants). */
let selEdges: { x1: number; y1: number; x2: number; y2: number }[] | null = null;

function selectionEdges(): { x1: number; y1: number; x2: number; y2: number }[] {
  if (selEdges) return selEdges;
  const out: { x1: number; y1: number; x2: number; y2: number }[] = [];
  if (!sel) return (selEdges = out);
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < selW && y < selH ? sel![y * selW + x] : 0);
  // Horizontal edges between rows y-1 and y
  for (let y = 0; y <= selH; y++) {
    let start = -1;
    for (let x = 0; x <= selW; x++) {
      const edge = x < selW && at(x, y) !== at(x, y - 1);
      if (edge && start < 0) start = x;
      if (!edge && start >= 0) { out.push({ x1: start, y1: y, x2: x, y2: y }); start = -1; }
    }
  }
  // Vertical edges between columns x-1 and x
  for (let x = 0; x <= selW; x++) {
    let start = -1;
    for (let y = 0; y <= selH; y++) {
      const edge = y < selH && at(x, y) !== at(x - 1, y);
      if (edge && start < 0) start = y;
      if (!edge && start >= 0) { out.push({ x1: x, y1: start, x2: x, y2: y }); start = -1; }
    }
  }
  return (selEdges = out);
}

/** Clears the selected pixels (Delete) in the target frames. */
function deleteSelected(): void {
  if (floating) return cancelFloating();  // Del on a paste not placed yet: drop it
  if (!selected || !pix || !hasSelection()) return;
  const rects = targetRects();
  const befores = rects.map((r) => ({ r, before: readRect(r) }));
  for (const r of rects) {
    const buf = readRect(r);
    for (let i = 0; i < sel!.length; i++) if (sel![i]) buf.fill(0, i * 4, i * 4 + 4);
    writeRect(r, buf);
  }
  pushPatch('Delete', befores);
  redrawPixels();
}

// ---------- Copy / paste ----------

/** Copied pixels: the selection's bounding box in frame px (`x`, `y`: where it was) with its mask. */
interface ClipboardPixels { x: number; y: number; w: number; h: number; px: Uint8ClampedArray; mask: Uint8Array }
let clipboard: ClipboardPixels | null = null;

/**
 * A paste not placed yet: drawn over the target frames at (x, y) on top of what they had (`before`), the selection
 * showing its shape. The Move tool drags it; Enter or any other edit places it (one undo step), Esc drops it.
 */
interface Floating {
  clip: ClipboardPixels;
  x: number;
  y: number;
  rects: Rect[];
  before: Uint8ClampedArray[];
  selBefore: SelSnap;
  surface: Layer | null;
}
let floating: Floating | null = null;

/** Ctrl+C / Ctrl+X: the selected pixels of the current frame (the whole frame without a selection). */
function copySelection(cut: boolean): void {
  placeFloating();
  if (!selected || !pix) return;
  const { w, h } = frameSize();
  const mask = hasSelection() && selW === w && selH === h ? sel! : new Uint8Array(w * h).fill(1);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return;
  const fr = editFrameRect(frame);
  const buf = readRect(fr);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const px = new Uint8ClampedArray(cw * ch * 4);
  const m = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = (y + y0) * w + x + x0;
      if (!mask[si]) continue;
      m[y * cw + x] = 1;
      px.set(buf.subarray(si * 4, si * 4 + 4), (y * cw + x) * 4);
    }
  }
  clipboard = { x: x0, y: y0, w: cw, h: ch, px, mask: m };
  if (cut) {
    const out = new Uint8ClampedArray(buf);
    for (let i = 0; i < mask.length; i++) if (mask[i]) out.fill(0, i * 4, i * 4 + 4);
    writeRect(fr, out);
    pushPatch('Cut', [{ r: fr, before: buf }]);
    redrawPixels();
  }
  renderOptions();
}

/** Ctrl+V: the copied pixels float where they were copied from (kept inside the frame), with the Move tool. */
function pasteClipboard(): void {
  placeFloating();
  if (!clipboard || !selected || !pix) return;
  stop();
  if (tool !== 'move') setTool('move');
  const { w, h } = frameSize();
  const c = clipboard;
  const rects = targetRects();
  floating = {
    clip: c, x: Math.max(0, Math.min(c.x, w - c.w)), y: Math.max(0, Math.min(c.y, h - c.h)),
    rects, before: rects.map((r) => readRect(r)), selBefore: snapSel(), surface: editLayer,
  };
  applyFloating();
  renderOptions();
  redrawPixels();
}

/** Writes the floating paste over its frames and makes the selection its shape. */
function applyFloating(): void {
  const f = floating;
  if (!f) return;
  const { w, h } = frameSize();
  const c = f.clip;
  const m = new Uint8Array(w * h);
  f.rects.forEach((r, k) => {
    const out = new Uint8ClampedArray(f.before[k]);
    for (let y = 0; y < c.h; y++) {
      const ty = y + f.y;
      if (ty < 0 || ty >= h) continue;
      for (let x = 0; x < c.w; x++) {
        const tx = x + f.x;
        const ci = y * c.w + x;
        if (tx < 0 || tx >= w || !c.mask[ci]) continue;
        m[ty * w + tx] = 1;
        if (c.px[ci * 4 + 3] === 0) continue;  // transparent pixels keep what is under them
        out.set(c.px.subarray(ci * 4, ci * 4 + 4), (ty * w + tx) * 4);
      }
    }
    writeRect(r, out, f.surface);
  });
  sel = m;
  selW = w;
  selH = h;
  selEdges = null;
}

function moveFloating(x: number, y: number): void {
  if (!floating || (x === floating.x && y === floating.y)) return;
  floating.x = x;
  floating.y = y;
  applyFloating();
  redrawPixels();
}

/** Places the floating paste for good (one undo step with the selection change). */
function placeFloating(): void {
  const f = floating;
  if (!f) return;
  floating = null;
  pushPatch('Paste', f.rects.map((r, k) => ({ r, before: f.before[k] })), f.selBefore);
  renderOptions();
  drawFrame();
}

/** Esc: drops the floating paste, the frames and the selection back as they were. */
function cancelFloating(): void {
  const f = floating;
  if (!f) return;
  floating = null;
  f.rects.forEach((r, k) => writeRect(r, f.before[k], f.surface));
  restoreSel(f.selBefore);
  renderOptions();
  redrawPixels();
}

// ---------- Tools ----------

let tool: Tool = prefs.tool;

function setTool(t: Tool): void {
  if (t !== 'move') placeFloating();
  tool = t;
  prefs.tool = t;
  savePrefs();
  for (const b of toolbarEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) b.classList.toggle('active', b.dataset.tool === t);
  frameCanvas.className = `tool-${t}`;
  updatePencilCursor();
  renderOptions();
  drawFrame();
}

toolbarEl.addEventListener('mousedown', (e) => e.preventDefault());
toolbarEl.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tool]')?.dataset.tool as Tool | undefined;
  if (t) setTool(t);
});

const TOOL_NAMES: Record<Tool, string> = {
  rect: 'Rectangle', mask: 'Mask', lasso: 'Lasso', pencil: 'Pencil', line: 'Line', move: 'Move', anchor: 'Anchor',
};

function renderOptions(): void {
  const seg = (name: string, value: string, options: [string, string, string][]) =>
    `<span class="seg" data-seg="${name}">${options.map(([v, label, title]) =>
      `<button class="dbg-btn mini${v === value ? ' active' : ''}" data-v="${v}" title="${esc(title)}">${label}</button>`).join('')}</span>`;
  const allFrames = `
    <span class="opt-sep"></span>
    <label class="chk" title="Show every frame of the animation on top of each other (additive) and select / move / delete in all of them">
      <input type="checkbox" data-opt="allFrames"${prefs.allFrames ? ' checked' : ''} /> Select all frames</label>
    ${prefs.allFrames ? `<span class="opt-group" title="Intensity of each frame layer"><span class="opt-lbl">Layer intensity</span>
      <input type="range" min="0.05" max="1" step="0.05" value="${prefs.layerIntensity}" data-opt="layerIntensity" /></span>` : ''}`;
  const clipButtons = `
    <span class="opt-sep"></span>
    <button class="dbg-btn mini" data-act="copy" title="Copy the selected pixels of this frame, the whole frame without a selection (Ctrl+C)">Copy</button>
    <button class="dbg-btn mini" data-act="cut" title="Copy and clear the selected pixels of this frame (Ctrl+X)">Cut</button>
    <button class="dbg-btn mini" data-act="paste" ${clipboard ? '' : 'disabled'}
      title="Paste where it was copied from, floating: drag it with Move, Enter places it, Esc drops it (Ctrl+V)">Paste</button>`;
  const selButtons = `
    <span class="opt-sep"></span>
    <button class="dbg-btn mini" data-act="all" title="Select every pixel (Ctrl+A)">All</button>
    <button class="dbg-btn mini" data-act="none" title="Deselect (Ctrl+D, Esc)">None</button>
    <button class="dbg-btn mini" data-act="invert" title="Invert the selection (Ctrl+Shift+I)">Invert</button>` + clipButtons;
  const symmetryGroup = `<span class="opt-group"><span class="opt-lbl">Symmetry</span>${seg('symmetry', prefs.symmetry, [
    ['off', 'Off', 'No symmetry (X cycles the modes)'],
    ['h', '⇆', 'Left-right: also paints mirrored around the pivot line (between the pivot pixel and the one left of it; the frame centre without a pivot)'],
    ['v', '⇅', 'Top-bottom: also paints mirrored around the frame centre'],
    ['hv', 'Both', 'Both: four mirrored copies'],
  ])}</span>`;
  let html = `<span class="opt-name">${TOOL_NAMES[tool]}</span>`;
  if (tool === 'rect' || tool === 'lasso') {
    html += `<span class="opt-group"><span class="opt-lbl">Mode</span>${seg('selMode', prefs.selMode, [
      ['new', 'New', 'Replace the selection'], ['add', 'Add', 'Add to the selection (or hold Shift)'], ['subtract', 'Subtract', 'Remove from the selection (or hold Alt)'],
    ])}</span>` + allFrames + selButtons +
      `<span class="opt-hint">${tool === 'rect' ? 'Drag a box' : 'Draw around the pixels'} · Shift adds · Alt subtracts · Del clears</span>`;
  } else if (tool === 'mask') {
    html += `<span class="opt-group"><span class="opt-lbl">Size</span>
        <input type="range" min="1" max="32" step="1" value="${prefs.brushSize}" data-opt="brushSize" /></span>
      <span class="opt-group"><span class="opt-lbl">Shape</span>${seg('brushShape', prefs.brushShape, [
        ['square', 'Square', 'Square brush'], ['round', 'Round', 'Round brush'],
      ])}</span>
      <span class="opt-group">${seg('brushErase', prefs.brushErase ? 'erase' : 'paint', [
        ['paint', 'Paint', 'Paint pixels into the selection'], ['erase', 'Erase', 'Remove pixels from the selection (or hold Alt / right button)'],
      ])}</span>` + allFrames + selButtons +
      '<span class="opt-hint">Paint the selection · Alt or right button erases · [ ] size</span>';
  } else if (tool === 'pencil') {
    html += `<span class="opt-group"><span class="opt-lbl">Size</span>
        <input type="range" min="1" max="16" step="1" value="${prefs.pencilSize}" data-opt="pencilSize" /></span>` +
      symmetryGroup + allFrames.replace('Select all frames', 'All frames') +
      '<span class="opt-hint">Left paints · right picks a colour · [ ] size · X symmetry · paints only inside a selection</span>';
  } else if (tool === 'line') {
    html += `<span class="opt-group"><span class="opt-lbl">Size</span>
        <input type="range" min="1" max="16" step="1" value="${prefs.pencilSize}" data-opt="pencilSize" /></span>` +
      symmetryGroup + allFrames.replace('Select all frames', 'All frames') +
      '<span class="opt-hint">Drag from start to end · Shift snaps to 45° · right picks a colour · [ ] size · X symmetry · paints only inside a selection</span>';
  } else if (tool === 'anchor') {
    html += anchorOptionsHtml();
  } else {
    html += allFrames.replace('Select all frames', 'All frames') + clipButtons +
      (floating
        ? '<span class="opt-hint">Pasted: drag or arrows move it · Enter places it · Esc drops it</span>'
        : '<span class="opt-hint">Drag to move the selection (the whole frame if nothing is selected) · arrows nudge 1 px, Shift 10</span>');
  }
  optionsEl.innerHTML = html;
}

optionsEl.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault();
});
optionsEl.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const segBtn = t.closest<HTMLElement>('.seg [data-v]');
  if (segBtn) {
    const name = segBtn.parentElement!.dataset.seg!;
    const v = segBtn.dataset.v!;
    if (name === 'selMode') prefs.selMode = v as SelMode;
    else if (name === 'brushShape') prefs.brushShape = v as Prefs['brushShape'];
    else if (name === 'brushErase') prefs.brushErase = v === 'erase';
    else if (name === 'symmetry') prefs.symmetry = v as Symmetry;
    savePrefs();
    renderOptions();
    return;
  }
  const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
  if (act?.startsWith('anchor-')) {
    anchorAction(act);
    return;
  }
  if (act === 'all') selectAll();
  else if (act === 'none') clearSelection();
  else if (act === 'invert') invertSelection();
  else if (act === 'copy') copySelection(false);
  else if (act === 'cut') copySelection(true);
  else if (act === 'paste') pasteClipboard();
});
optionsEl.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.dataset.opt !== 'anchorName') return;
  flushAnchorNudge();
  const v = el.value === '+' ? (window.prompt('Name of the new anchor (e.g. head, neck, hand):', '') ?? '').trim() : el.value;
  if (v && /^[A-Za-z0-9_-]+$/.test(v)) prefs.anchorName = v;
  savePrefs();
  renderOptions();
  drawFrame();
});
optionsEl.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  const opt = el.dataset.opt;
  if (opt === 'brushSize') prefs.brushSize = Math.max(1, Math.round(Number(el.value)));
  else if (opt === 'pencilSize') prefs.pencilSize = Math.max(1, Math.round(Number(el.value)));
  else if (opt === 'layerIntensity') prefs.layerIntensity = Math.min(1, Math.max(0.05, Number(el.value)));
  else if (opt === 'anchorPreviewOn') prefs.anchorPreviewOn = el.checked;
  else if (opt === 'allFrames') {
    placeFloating();
    prefs.allFrames = el.checked;
    renderOptions();
  } else return;
  savePrefs();
  drawFrame();
});

// ---------- Centre view: layout + pointer ----------

/** Where the current frame is drawn in the centre canvas (device px). */
let view = { ox: 0, oy: 0, scale: 1, w: 0, h: 0 };
/** Frame zoom (device px per sheet pixel; 0 = the largest whole scale that fits) and pan (device px). */
let viewZoom = 0;
let viewPan = { x: 0, y: 0 };
const FRAME_ZOOMS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64];

/** Zooms the frame view one step, keeping the frame pixel under (mx, my) (canvas device px) where it is. */
function zoomFrameAt(dir: 1 | -1, mx: number, my: number): void {
  if (!selected || !pix) return;
  const cur = view.scale;
  const next = dir > 0 ? FRAME_ZOOMS.find((z) => z > cur) : [...FRAME_ZOOMS].reverse().find((z) => z < cur);
  if (!next) return;
  const fx = (mx - view.ox) / cur, fy = (my - view.oy) / cur;
  const dpr = window.devicePixelRatio || 1;
  const dw = view.w * next, dh = view.h * next;
  viewZoom = next;
  viewPan = {
    x: mx - fx * next - (frameCanvas.width - dw) / 2,
    y: my - fy * next - ((frameCanvas.height - dh) / 2 + 4 * dpr),
  };
  drawFrame();
}

function fitFrame(): void {
  viewZoom = 0;
  viewPan = { x: 0, y: 0 };
  drawFrame();
}

// The mouse wheel zooms the frame toward the cursor (with or without Ctrl)
frameCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = frameCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (e.deltaY !== 0) zoomFrameAt(e.deltaY < 0 ? 1 : -1, (e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr);
}, { passive: false });
// Ctrl + wheel (and trackpad pinch) never zooms the page itself; the views zoom instead
window.addEventListener('wheel', (e) => {
  if (e.ctrlKey) e.preventDefault();
}, { passive: false });
viewFitBtn.addEventListener('mousedown', (e) => e.preventDefault());
viewFitBtn.addEventListener('click', fitFrame);
let cursor: { x: number; y: number } | null = null;  // frame px (float) under the mouse
let cursorPx: { x: number; y: number } | null = null;  // the mouse on the centre canvas (device px)

function toFrame(e: PointerEvent | MouseEvent): { x: number; y: number } {
  const r = frameCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  return { x: ((e.clientX - r.left) * dpr - view.ox) / view.scale, y: ((e.clientY - r.top) * dpr - view.oy) / view.scale };
}

type Drag =
  | { kind: 'rect'; x0: number; y0: number; x1: number; y1: number; mode: SelMode }
  | { kind: 'lasso'; pts: { x: number; y: number }[]; mode: SelMode }
  | { kind: 'mask'; erase: boolean; last: { x: number; y: number }; selBefore: SelSnap }
  | { kind: 'pan'; x: number; y: number; panX: number; panY: number }
  | { kind: 'pencil'; rects: Rect[]; before: Uint8ClampedArray[]; last: { x: number; y: number }; useSel: boolean }
  | { kind: 'float'; x0: number; y0: number; fx: number; fy: number }
  | { kind: 'line'; rects: Rect[]; before: Uint8ClampedArray[]; a: { x: number; y: number }; b: { x: number; y: number }; useSel: boolean }
  | { kind: 'pick' }
  | { kind: 'anchor'; before: StructSnap; changed: boolean }
  | { kind: 'move'; x0: number; y0: number; dx: number; dy: number; rects: Rect[]; base: Uint8ClampedArray[]; lifted: Uint8ClampedArray[];
      before: Uint8ClampedArray[]; mask: Uint8Array };
let drag: Drag | null = null;

const clampPx = (v: number, max: number) => Math.min(max - 1, Math.max(0, Math.floor(v)));

function stampBrush(cx: number, cy: number, erase: boolean): void {
  const m = ensureMask();
  const size = prefs.brushSize;
  const r = size / 2;
  const x0 = Math.floor(cx - r + 0.5), y0 = Math.floor(cy - r + 0.5);
  for (let y = y0; y < y0 + size; y++) {
    for (let x = x0; x < x0 + size; x++) {
      if (x < 0 || y < 0 || x >= selW || y >= selH) continue;
      if (prefs.brushShape === 'round' && size > 2) {
        const dx = x + 0.5 - (x0 + r), dy = y + 0.5 - (y0 + r);
        if (dx * dx + dy * dy > r * r) continue;
      }
      m[y * selW + x] = erase ? 0 : 1;
    }
  }
  selEdges = null;
}

function brushLine(a: { x: number; y: number }, b: { x: number; y: number }, erase: boolean): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    stampBrush(Math.floor(a.x + (b.x - a.x) * t), Math.floor(a.y + (b.y - a.y) * t), erase);
  }
}

function lassoMask(pts: { x: number; y: number }[]): Uint8Array {
  const { w, h } = frameSize();
  const out = new Uint8Array(w * h);
  if (pts.length < 3) return out;
  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i], b = pts[j];
        if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      }
      if (inside) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Writes the move preview: each target frame = its base with the lifted pixels shifted by (dx, dy) on top. */
function applyMove(d: Extract<Drag, { kind: 'move' }>): void {
  const { w, h } = frameSize();
  d.rects.forEach((r, k) => {
    const out = new Uint8ClampedArray(d.base[k]);
    const lifted = d.lifted[k];
    for (let y = 0; y < h; y++) {
      const ty = y + d.dy;
      if (ty < 0 || ty >= h) continue;
      for (let x = 0; x < w; x++) {
        const tx = x + d.dx;
        if (tx < 0 || tx >= w) continue;
        const s = (y * w + x) * 4;
        if (!d.mask[y * w + x] || lifted[s + 3] === 0) continue;
        out.set(lifted.subarray(s, s + 4), (ty * w + tx) * 4);
      }
    }
    writeRect(r, out);
  });
}

function shiftedMask(mask: Uint8Array, dx: number, dy: number): Uint8Array {
  const { w, h } = frameSize();
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const tx = x + dx, ty = y + dy;
      if (tx >= 0 && ty >= 0 && tx < w && ty < h) out[ty * w + tx] = 1;
    }
  }
  return out;
}

function startMove(x: number, y: number): Extract<Drag, { kind: 'move' }> | null {
  if (!selected || !pix) return null;
  stop();
  const { w, h } = frameSize();
  const mask = hasSelection() ? new Uint8Array(sel!) : new Uint8Array(w * h).fill(1);
  const rects = targetRects();
  const before = rects.map((r) => readRect(r));
  const lifted = before.map((b) => new Uint8ClampedArray(b));
  const base = before.map((b) => {
    const out = new Uint8ClampedArray(b);
    for (let i = 0; i < mask.length; i++) if (mask[i]) out.fill(0, i * 4, i * 4 + 4);
    return out;
  });
  return { kind: 'move', x0: x, y0: y, dx: 0, dy: 0, rects, base, lifted, before, mask };
}

function finishMove(d: Extract<Drag, { kind: 'move' }>): void {
  const selBefore = snapSel();
  if (hasSelection() && (d.dx || d.dy)) {
    sel = shiftedMask(d.mask, d.dx, d.dy);
    selEdges = null;
  }
  pushPatch('Move', d.rects.map((r, k) => ({ r, before: d.before[k] })), selBefore);
}

function nudge(dx: number, dy: number): void {
  const d = startMove(0, 0);
  if (!d) return;
  d.dx = dx;
  d.dy = dy;
  applyMove(d);
  finishMove(d);
  redrawPixels();
}

frameCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
// No middle-button autoscroll: the middle button pans
frameCanvas.addEventListener('mousedown', (e) => {
  if (e.button === 1) e.preventDefault();
});
frameCanvas.addEventListener('pointerdown', (e) => {
  if (e.button === 1 && selected && pix) {
    // Middle button pans the zoomed frame (from Fit, the current scale becomes the zoom)
    e.preventDefault();
    if (!viewZoom) viewZoom = view.scale;
    frameCanvas.setPointerCapture(e.pointerId);
    drag = { kind: 'pan', x: e.clientX, y: e.clientY, panX: viewPan.x, panY: viewPan.y };
    return;
  }
  if (!selected || !pix || e.button === 1 || (e.button === 2 && tool !== 'mask' && !isPaintTool(tool))) return;
  if (tool === 'anchor') {
    if (e.button !== 0 || !canAnchor()) return;
    flushAnchorNudge();
    stop();
    frameCanvas.setPointerCapture(e.pointerId);
    drag = { kind: 'anchor', before: snapStruct(), changed: false };
    dragAnchor(drag, toFrame(e));
    drawFrame();
    return;
  }
  if (floating && !(tool === 'move' && e.button === 0)) placeFloating();  // any other edit places a paste first
  const p = toFrame(e);
  const { w, h } = frameSize();
  frameCanvas.setPointerCapture(e.pointerId);
  if (tool === 'rect') {
    const x = clampPx(p.x, w), y = clampPx(p.y, h);
    drag = { kind: 'rect', x0: x, y0: y, x1: x, y1: y, mode: modeFor(e) };
  } else if (tool === 'lasso') {
    drag = { kind: 'lasso', pts: [p], mode: modeFor(e) };
  } else if (tool === 'mask') {
    const erase = prefs.brushErase || e.altKey || e.button === 2;
    drag = { kind: 'mask', erase, last: p, selBefore: snapSel() };
    stampBrush(Math.floor(p.x), Math.floor(p.y), erase);
  } else if (isPaintTool(tool) && e.button === 2) {
    drag = { kind: 'pick' };
    pickColor(p);
  } else if (tool === 'pencil') {
    stop();
    const rects = targetRects();
    const { w: fw, h: fh } = frameSize();
    const pt = { x: Math.floor(p.x), y: Math.floor(p.y) };
    drag = { kind: 'pencil', rects, before: rects.map((r) => readRect(r)), last: pt, useSel: hasSelection() && selW === fw && selH === fh };
    paintStamp(drag, pt.x, pt.y);
    scheduleSheet();
  } else if (tool === 'line') {
    stop();
    const rects = targetRects();
    const { w: fw, h: fh } = frameSize();
    const pt = { x: Math.floor(p.x), y: Math.floor(p.y) };
    drag = { kind: 'line', rects, before: rects.map((r) => readRect(r)), a: pt, b: pt, useSel: hasSelection() && selW === fw && selH === fh };
    drawLinePreview(drag);
    scheduleSheet();
  } else if (tool === 'move' && e.button === 0) {
    drag = floating
      ? { kind: 'float', x0: Math.floor(p.x), y0: Math.floor(p.y), fx: floating.x, fy: floating.y }
      : startMove(Math.floor(p.x), Math.floor(p.y));
  }
  drawFrame();
});

frameCanvas.addEventListener('pointermove', (e) => {
  const p = toFrame(e);
  cursor = p;
  const cr = frameCanvas.getBoundingClientRect();
  const cdpr = window.devicePixelRatio || 1;
  cursorPx = { x: (e.clientX - cr.left) * cdpr, y: (e.clientY - cr.top) * cdpr };
  if (!drag) {
    if (tool === 'mask' || isPaintTool(tool)) drawFrame();
    return;
  }
  if (drag.kind === 'pan') {
    viewPan = { x: drag.panX + (e.clientX - drag.x) * cdpr, y: drag.panY + (e.clientY - drag.y) * cdpr };
    drawFrame();
    return;
  }
  const { w, h } = frameSize();
  if (drag.kind === 'rect') {
    drag.x1 = clampPx(p.x, w);
    drag.y1 = clampPx(p.y, h);
  } else if (drag.kind === 'lasso') {
    const last = drag.pts.at(-1)!;
    if (Math.hypot(p.x - last.x, p.y - last.y) > 0.25) drag.pts.push(p);
  } else if (drag.kind === 'mask') {
    brushLine(drag.last, p, drag.erase);
    drag.last = p;
  } else if (drag.kind === 'pick') {
    pickColor(p);
  } else if (drag.kind === 'pencil') {
    const pt = { x: Math.floor(p.x), y: Math.floor(p.y) };
    if (pt.x !== drag.last.x || pt.y !== drag.last.y) {
      paintLine(drag, drag.last, pt);
      drag.last = pt;
      scheduleSheet();
    }
  } else if (drag.kind === 'line') {
    const b = lineEnd(drag.a, { x: Math.floor(p.x), y: Math.floor(p.y) }, e.shiftKey);
    if (b.x !== drag.b.x || b.y !== drag.b.y) {
      drag.b = b;
      drawLinePreview(drag);
      scheduleSheet();
    }
  } else if (drag.kind === 'anchor') {
    dragAnchor(drag, p);
  } else if (drag.kind === 'float') {
    moveFloating(drag.fx + Math.floor(p.x) - drag.x0, drag.fy + Math.floor(p.y) - drag.y0);
  } else if (drag.kind === 'move') {
    const dx = Math.floor(p.x) - drag.x0, dy = Math.floor(p.y) - drag.y0;
    if (dx !== drag.dx || dy !== drag.dy) {
      drag.dx = dx;
      drag.dy = dy;
      applyMove(drag);
      drawSheet();
    }
  }
  drawFrame();
});

function endDrag(e: PointerEvent): void {
  const d = drag;
  drag = null;
  if (!d || !selected) return;
  const { w, h } = frameSize();
  if (d.kind === 'rect') {
    if (d.x0 === d.x1 && d.y0 === d.y1 && d.mode === 'new') {
      clearSelection();
      return;
    }
    const shape = new Uint8Array(w * h);
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
    for (let y = y0; y <= y1; y++) shape.fill(1, y * w + x0, y * w + x1 + 1);
    applySelection(shape, d.mode);
  } else if (d.kind === 'lasso') {
    if (d.pts.length < 3) {
      if (d.mode === 'new') clearSelection();
      return;
    }
    applySelection(lassoMask(d.pts), d.mode);
  } else if (d.kind === 'move') {
    finishMove(d);
    redrawPixels();
  } else if (d.kind === 'pencil' || d.kind === 'line') {
    pushPatch(d.kind === 'line' ? 'Line' : 'Pencil', d.rects.map((r, k) => ({ r, before: d.before[k] })));
    redrawPixels();
  } else if (d.kind === 'mask') {
    pushPatch('Mask', [], d.selBefore);
    drawFrame();
  } else if (d.kind === 'anchor') {
    if (d.changed) pushStruct(`Anchor ${prefs.anchorName}`, d.before);
    refreshAll();
  } else {
    drawFrame();
  }
  if (frameCanvas.hasPointerCapture(e.pointerId)) frameCanvas.releasePointerCapture(e.pointerId);
}
frameCanvas.addEventListener('pointerup', endDrag);
frameCanvas.addEventListener('pointercancel', endDrag);
frameCanvas.addEventListener('pointerleave', () => {
  cursor = null;
  cursorPx = null;
  if (!drag && (tool === 'mask' || isPaintTool(tool))) drawFrame();
});

// ---------- Anchors: per-frame points (where the head sprite goes, the head's neck...) ----------
//
// The Anchor tool (A) sets anchor `prefs.anchorName` of the current frame: click or drag on the frame, arrows nudge
// it. A frame without its own point holds the previous frame's (drawn dashed). With a head sheet picked in the
// options bar, the `head` anchor shows that head on the frame, its `neck` anchor on the point, as the game draws it.

/** Anchors need the sheet's animation data (a strip of its own, saved in the JSON). */
const canAnchor = () => !!data && !!selected && !wholeImage && !saving && !!pix;

/** Sets (or clears, `p` null) the anchor `name` of frame `i`; new lists and maps, so undo snapshots stay intact. */
function setAnchor(strip: SpriteStrip, name: string, i: number, p: AnchorPoint | null): void {
  const list = [...(strip.anchors?.[name] ?? [])];
  while (list.length <= i) list.push(null);
  list[i] = p;
  while (list.length && !list.at(-1)) list.pop();
  const anchors = { ...strip.anchors };
  if (list.length) anchors[name] = list;
  else delete anchors[name];
  if (Object.keys(anchors).length) strip.anchors = anchors;
  else delete strip.anchors;
}

function dragAnchor(d: Extract<Drag, { kind: 'anchor' }>, p: { x: number; y: number }): void {
  if (!selected) return;
  const { w, h } = frameSize();
  const pt = { x: clampPx(p.x, w), y: clampPx(p.y, h) };
  const strip = selected.strip;
  const own = strip.anchors?.[prefs.anchorName]?.[frame];
  if (own && own.x === pt.x && own.y === pt.y) return;
  setAnchor(strip, prefs.anchorName, frame, pt);
  d.changed = true;
}

/** Arrow nudges: one undo step per burst of key presses (written 0.5 s after the last one, or on the next edit). */
let nudgeBefore: StructSnap | null = null;
let nudgeTimer = 0;

function nudgeAnchor(dx: number, dy: number): void {
  if (!selected) return;
  const p = stripAnchor(selected.strip, prefs.anchorName, frame);
  if (!p) return;
  nudgeBefore ??= snapStruct();
  const { w, h } = frameSize();
  setAnchor(selected.strip, prefs.anchorName, frame, {
    x: Math.min(w - 1, Math.max(0, p.x + dx)), y: Math.min(h - 1, Math.max(0, p.y + dy)),
  });
  clearTimeout(nudgeTimer);
  nudgeTimer = window.setTimeout(flushAnchorNudge, 500);
  drawFrame();
}

function flushAnchorNudge(): void {
  clearTimeout(nudgeTimer);
  if (!nudgeBefore) return;
  pushStruct(`Move anchor ${prefs.anchorName}`, nudgeBefore);
  nudgeBefore = null;
  refreshDirty();
}

function anchorAction(act: string): void {
  if (!canAnchor() || !selected) return;
  flushAnchorNudge();
  if (act === 'anchor-preview') {
    void pickAnchorPreview();
    return;
  }
  if (act === 'anchor-preview-clear') {
    prefs.anchorPreview = '';
    savePrefs();
    renderOptions();
    drawFrame();
    return;
  }
  const strip = selected.strip;
  const name = prefs.anchorName;
  const p = stripAnchor(strip, name, frame);
  const before = snapStruct();
  let label = '';
  if (act === 'anchor-all' && p) {
    // Frame 0 only: every other frame holds it
    const anchors = { ...strip.anchors, [name]: [p] };
    strip.anchors = anchors;
    label = `Anchor ${name} on every frame`;
  } else if (act === 'anchor-clear-frame' && strip.anchors?.[name]?.[frame]) {
    setAnchor(strip, name, frame, null);
    label = `Clear anchor ${name} (frame ${frame + 1})`;
  } else if (act === 'anchor-clear-all' && strip.anchors?.[name]) {
    if (!window.confirm(`Remove anchor "${name}" from every frame of ${selected.anim.name} · ${selected.dir}?`)) return;
    const anchors = { ...strip.anchors };
    delete anchors[name];
    if (Object.keys(anchors).length) strip.anchors = anchors;
    else delete strip.anchors;
    label = `Remove anchor ${name}`;
  }
  if (!label) return;
  pushStruct(label, before);
  renderOptions();
  refreshAll();
}

function anchorOptionsHtml(): string {
  if (!canAnchor() || !selected) {
    return '<span class="opt-hint">Anchors are saved in the animation data: open a sheet with animations and select a strip.</span>';
  }
  const strip = selected.strip;
  const names = new Set<string>([HEAD_ANCHOR, NECK_ANCHOR, prefs.anchorName, ...Object.keys(strip.anchors ?? {})]);
  const own = !!strip.anchors?.[prefs.anchorName]?.[frame];
  const any = !!strip.anchors?.[prefs.anchorName];
  const preview = prefs.anchorPreview ? prefs.anchorPreview.split('/').pop()! : '';
  return `<span class="opt-group" title="The anchor being edited: head on a body strip (where the head sprite's neck goes), neck on a head strip">
      <span class="opt-lbl">Anchor</span>
      <select class="dbg-input" data-opt="anchorName">${[...names].map((n) =>
        `<option value="${esc(n)}"${n === prefs.anchorName ? ' selected' : ''}>${esc(n)}</option>`).join('')}
        <option value="+">+ New anchor…</option></select></span>
    <span class="opt-sep"></span>
    <button class="dbg-btn mini" data-act="anchor-all" ${stripAnchor(strip, prefs.anchorName, frame) ? '' : 'disabled'}
      title="Every frame of the strip takes this frame's point">Same on all frames</button>
    <button class="dbg-btn mini" data-act="anchor-clear-frame" ${own ? '' : 'disabled'}
      title="This frame drops its own point and holds the previous frame's">Clear frame</button>
    <button class="dbg-btn mini" data-act="anchor-clear-all" ${any ? '' : 'disabled'}
      title="Remove the anchor from every frame of the strip">Remove</button>
    <span class="opt-sep"></span>
    <span class="opt-group" title="A head sheet drawn on the head anchor, its neck on the point, as the game draws it">
      <label class="chk"><input type="checkbox" data-opt="anchorPreviewOn"${prefs.anchorPreviewOn ? ' checked' : ''} /> Head</label>
      <button class="dbg-btn mini" data-act="anchor-preview">${preview ? esc(preview) : 'Pick…'}</button>
      ${preview ? '<button class="dbg-btn mini" data-act="anchor-preview-clear" title="No head preview">✕</button>' : ''}</span>
    <span class="opt-hint">Click / drag sets this frame's point · arrows nudge 1 px, Shift 10 · dashed = held from an earlier frame</span>`;
}

// Head preview: the picked sheet's image and animation data, loaded once per URL
let anchorPreviewImg: HTMLImageElement | null = null;
let anchorPreviewData: SpriteSheetData | null = null;
let anchorPreviewUrl = '';

async function pickAnchorPreview(): Promise<void> {
  const pick = await pickEntityTexture({
    entityName: '', title: 'Head sheet to preview on the head anchor', noArea: true, tile: 16,
    currentUrl: prefs.anchorPreview || undefined,
  });
  if (!pick) return;
  prefs.anchorPreview = pick.item.url;
  prefs.anchorPreviewOn = true;
  savePrefs();
  renderOptions();
  drawFrame();
}

function anchorPreviewReady(): boolean {
  const url = prefs.anchorPreview;
  if (!url) return false;
  if (url !== anchorPreviewUrl) {
    anchorPreviewUrl = url;
    anchorPreviewImg = null;
    anchorPreviewData = null;
    void Promise.all([loadImage(url), loadSpriteSheetData(url)]).then(([img, d]) => {
      if (anchorPreviewUrl !== url) return;
      anchorPreviewImg = img;
      anchorPreviewData = d;
      drawFrame();
    }).catch(() => { /* no preview */ });
    return false;
  }
  return !!anchorPreviewImg;
}

/** The head frame the game would draw facing `dir`: the `idle` (or first) animation's strip, mirrored from the other
 *  side when it lacks that one. */
function previewHeadFrame(dir: SpriteDir): { r: Rect; mirror: boolean; neck: AnchorPoint } | null {
  const img = anchorPreviewImg!;
  const d = anchorPreviewData;
  if (!d) return { r: { x: 0, y: 0, w: img.width, h: img.height }, mirror: false, neck: { x: Math.floor(img.width / 2), y: img.height - 1 } };
  const anim = d.animations.find((a) => a.name.toLowerCase() === 'idle') ?? d.animations[0];
  if (!anim) return null;
  const opposite = dir === 'left' ? 'right' : dir === 'right' ? 'left' : null;
  let strip = anim.directions[dir];
  let mirror = false;
  if (!strip && opposite && anim.directions[opposite]) {
    strip = anim.directions[opposite];
    mirror = true;
  }
  strip ??= anim.directions.down ?? anim.directions.none ?? Object.values(anim.directions)[0];
  if (!strip) return null;
  const r = frameRect(strip, 0);
  const neck = stripAnchor(strip, NECK_ANCHOR, 0) ?? { x: Math.floor(r.w / 2), y: r.h - 1 };
  return { r, mirror, neck };
}

function drawAnchors(ctx: CanvasRenderingContext2D, dpr: number): void {
  if (!selected || !canAnchor()) return;
  const { ox, oy, scale } = view;
  const strip = selected.strip;
  const names = new Set<string>([prefs.anchorName, ...Object.keys(strip.anchors ?? {})]);
  // The head on the head anchor first, the markers over it
  const headAt = stripAnchor(strip, HEAD_ANCHOR, frame);
  if (headAt && prefs.anchorPreviewOn && anchorPreviewReady()) {
    const hf = previewHeadFrame(selected.dir);
    if (hf) {
      const nx = hf.mirror ? hf.r.w - 1 - hf.neck.x : hf.neck.x;
      const x = ox + (headAt.x - nx) * scale;
      const y = oy + (headAt.y - hf.neck.y) * scale;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (hf.mirror) {
        ctx.translate(x + hf.r.w * scale, y);
        ctx.scale(-1, 1);
        ctx.drawImage(anchorPreviewImg!, hf.r.x, hf.r.y, hf.r.w, hf.r.h, 0, 0, hf.r.w * scale, hf.r.h * scale);
      } else {
        ctx.drawImage(anchorPreviewImg!, hf.r.x, hf.r.y, hf.r.w, hf.r.h, x, y, hf.r.w * scale, hf.r.h * scale);
      }
      ctx.restore();
    }
  }
  ctx.save();
  ctx.lineWidth = Math.max(1, dpr);
  ctx.font = `${Math.round(11 * dpr)}px ui-monospace, monospace`;
  for (const name of names) {
    const p = stripAnchor(strip, name, frame);
    if (!p) continue;
    const held = !strip.anchors?.[name]?.[frame];
    const active = name === prefs.anchorName;
    const color = active ? 'rgba(120, 240, 140, 0.95)' : 'rgba(255, 196, 92, 0.8)';
    const x = ox + p.x * scale, y = oy + p.y * scale;
    const c = { x: x + scale / 2, y: y + scale / 2 };
    const arm = Math.max(6 * dpr, scale * 1.5);
    ctx.strokeStyle = color;
    ctx.setLineDash(held ? [3 * dpr, 3 * dpr] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, scale - 1), Math.max(1, scale - 1));
    ctx.beginPath();
    ctx.moveTo(c.x - arm, c.y); ctx.lineTo(x, c.y);
    ctx.moveTo(x + scale, c.y); ctx.lineTo(c.x + arm, c.y);
    ctx.moveTo(c.x, c.y - arm); ctx.lineTo(c.x, y);
    ctx.moveTo(c.x, y + scale); ctx.lineTo(c.x, c.y + arm);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.fillText(`${name} ${p.x},${p.y}${held ? ' (held)' : ''}`, c.x + arm + 3 * dpr, c.y - 3 * dpr);
  }
  ctx.restore();
}

// ---------- Pencil & palette ----------

const rgbaCss = (c: Rgba) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(3)})`;
const toHex = (c: Rgba) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Fill of a colour slot: a checker under translucent colours (transparent shows a red slash). */
const swatchCss = (c: Rgba) => {
  if (c[3] === 0) return 'linear-gradient(135deg, transparent 45%, #e5484d 45%, #e5484d 55%, transparent 55%), repeating-conic-gradient(#3a3a40 0 25%, #222226 0 50%) 0 0 / 10px 10px';
  const css = rgbaCss(c);
  return `linear-gradient(${css}, ${css}), repeating-conic-gradient(#3a3a40 0 25%, #222226 0 50%) 0 0 / 10px 10px`;
};

/** After the colours or the active one changed. */
function renderPalette(): void {
  paletteEl.classList.toggle('hidden', !pix);
  for (const b of paletteEl.querySelectorAll<HTMLButtonElement>('.sw')) {
    const i = Number(b.dataset.i);
    const c = prefs.palette[i];
    b.style.background = swatchCss(c);
    b.classList.toggle('active', i === prefs.activeColor);
    b.title = (c[3] === 0 ? 'Transparent (paints erase)' : `${toHex(c)}${c[3] < 255 ? ` · alpha ${c[3]}` : ''}`) +
      ' · left click: paint with it · right click: change it';
  }
  placePalette();
  updatePencilCursor();
}

/** Keeps the palette window inside the centre view (at its saved spot, or bottom left). */
function placePalette(): void {
  if (paletteEl.classList.contains('hidden')) return;
  const vw = frameView.clientWidth, vh = frameView.clientHeight;
  const pw = paletteEl.offsetWidth, ph = paletteEl.offsetHeight;
  const gap = 8;
  const pos = prefs.palettePos ?? { x: gap, y: vh - ph - gap };
  const x = Math.round(Math.min(Math.max(0, vw - pw), Math.max(0, pos.x)));
  const y = Math.round(Math.min(Math.max(0, vh - ph), Math.max(0, pos.y)));
  paletteEl.style.left = `${x}px`;
  paletteEl.style.top = `${y}px`;
}

/** The Pencil hides the system cursor: drawPencilCursor() draws it on the canvas at the exact mouse position. */
function updatePencilCursor(): void {
  frameCanvas.style.cursor = isPaintTool(tool) ? 'none' : '';
}

/** Pencil cursor: a white dot on the mouse position and a ball of the active colour below right of it. */
function drawPencilCursor(ctx: CanvasRenderingContext2D, dpr: number): void {
  if (!isPaintTool(tool) || !cursorPx) return;
  const { x, y } = cursorPx;
  const c = prefs.palette[prefs.activeColor];
  const bx = x + 11 * dpr, by = y + 12 * dpr, br = 5.5 * dpr;
  ctx.save();
  ctx.beginPath();
  ctx.arc(bx, by, br + 1.6 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(bx, by, br + 0.8 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(bx, by, br - 0.4 * dpr, 0, Math.PI * 2);
  if (c[3] === 0) {
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = '#e5484d';
    ctx.lineWidth = 1.6 * dpr;
    ctx.beginPath();
    ctx.moveTo(bx - br * 0.7, by + br * 0.7);
    ctx.lineTo(bx + br * 0.7, by - br * 0.7);
    ctx.stroke();
  } else {
    ctx.fillStyle = rgbaCss(c);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(x, y, 2 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = dpr;
  ctx.stroke();
  ctx.restore();
}

function setActiveColor(i: number): void {
  prefs.activeColor = ((i % PALETTE_SLOTS) + PALETTE_SLOTS) % PALETTE_SLOTS;
  savePrefs();
  renderPalette();
}

/** Right button with the Pencil: the colour of the current frame's pixel under the cursor goes into the active swatch. */
function pickColor(p: { x: number; y: number }): void {
  if (!selected || !pix) return;
  const { w, h } = frameSize();
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const f = editFrameRect(frame);
  const img = surfacePix();
  const i = ((f.y + y) * img.width + f.x + x) * 4;
  const d = img.data;
  const c: Rgba = d[i + 3] === 0 ? [0, 0, 0, 0] : [d[i], d[i + 1], d[i + 2], d[i + 3]];
  const cur = prefs.palette[prefs.activeColor];
  if (cur.every((v, k) => v === c[k])) return;
  prefs.palette[prefs.activeColor] = c;
  savePrefs();
  renderPalette();
}

/** Frame-local mirror of column `x` (Symmetry ⇆): around the vertical line x = pivot.x, the left edge of the pivot
 *  pixel (where the engine centres the frame: pivot 36 in a 72 px cell is the line between columns 35 and 36), or
 *  the frame's centre line without a pivot. */
function mirrorX(x: number, w: number): number {
  return data?.pivot ? 2 * data.pivot.x - 1 - x : w - 1 - x;
}

/** The stamp's top-left corners: the one at the cursor plus its mirrors under the current Symmetry. A mirrored square
 *  of `size` px starts at the mirror of its far edge, so it covers exactly the mirrored pixels. */
function stampOrigins(x0: number, y0: number, size: number, w: number, h: number): { x: number; y: number }[] {
  const out = [{ x: x0, y: y0 }];
  const sym = prefs.symmetry;
  const mx = mirrorX(x0 + size - 1, w), my = h - 1 - (y0 + size - 1);
  if (sym === 'h' || sym === 'hv') out.push({ x: mx, y: y0 });
  if (sym === 'v' || sym === 'hv') out.push({ x: x0, y: my });
  if (sym === 'hv') out.push({ x: mx, y: my });
  return out;
}

/** Paints a pencil-size square (top-left aligned around the cursor pixel), and its mirrors under the current
 *  Symmetry, in every target frame. */
function paintStamp(d: { rects: Rect[]; useSel: boolean }, cx: number, cy: number): void {
  if (!pix) return;
  const { w, h } = frameSize();
  const size = prefs.pencilSize;
  const c = prefs.palette[prefs.activeColor];
  const img = surfacePix();
  const px = img.data;
  const origins = stampOrigins(cx - Math.floor((size - 1) / 2), cy - Math.floor((size - 1) / 2), size, w, h);
  for (const r of d.rects) {
    for (const { x: x0, y: y0 } of origins) {
      for (let y = Math.max(0, y0); y < Math.min(h, y0 + size); y++) {
        for (let x = Math.max(0, x0); x < Math.min(w, x0 + size); x++) {
          if (d.useSel && !sel![y * w + x]) continue;
          const i = ((r.y + y) * img.width + r.x + x) * 4;
          px[i] = c[0];
          px[i + 1] = c[1];
          px[i + 2] = c[2];
          px[i + 3] = c[3];
        }
      }
      const dx = Math.max(0, x0), dy = Math.max(0, y0);
      const dw = Math.min(w, x0 + size) - dx, dh = Math.min(h, y0 + size) - dy;
      if (dw > 0 && dh > 0) surfaceCtx().putImageData(img, 0, 0, r.x + dx, r.y + dy, dw, dh);
    }
  }
}

/** Symmetry axes of the Pencil / Line over the frame view: dashed lines through the mirror centre. */
function drawSymmetryAxes(ctx: CanvasRenderingContext2D, dpr: number, ox: number, oy: number, scale: number, w: number, h: number): void {
  if (!isPaintTool(tool) || prefs.symmetry === 'off') return;
  ctx.save();
  ctx.strokeStyle = 'rgba(120, 200, 255, 0.75)';
  ctx.lineWidth = Math.max(1, dpr);
  ctx.setLineDash([4 * dpr, 4 * dpr]);
  ctx.beginPath();
  if (prefs.symmetry !== 'v') {
    // mirrorX(x) = 2a - 1 - x: the axis is the line between columns a - 1 and a (a = pivot, or w / 2)
    const ax = ox + (data?.pivot ? data.pivot.x : w / 2) * scale;
    ctx.moveTo(ax, oy); ctx.lineTo(ax, oy + h * scale);
  }
  if (prefs.symmetry !== 'h') {
    const ay = oy + (h / 2) * scale;
    ctx.moveTo(ox, ay); ctx.lineTo(ox + w * scale, ay);
  }
  ctx.stroke();
  ctx.restore();
}

/** Pixel-perfect line (Bresenham) of stamps from `a` (already painted) to `b`. */
function paintLine(d: { rects: Rect[]; useSel: boolean }, a: { x: number; y: number }, b: { x: number; y: number }): void {
  let x = a.x, y = a.y;
  const dx = Math.abs(b.x - x), dy = -Math.abs(b.y - y);
  const sx = x < b.x ? 1 : -1, sy = y < b.y ? 1 : -1;
  let err = dx + dy;
  while (x !== b.x || y !== b.y) {
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
    paintStamp(d, x, y);
  }
}

/** Line tool: the target frames as they were, with the line from `a` to `b` painted over them. */
function drawLinePreview(d: Extract<Drag, { kind: 'line' }>): void {
  d.rects.forEach((r, k) => writeRect(r, d.before[k]));
  paintStamp(d, d.a.x, d.a.y);
  paintLine(d, d.a, d.b);
}

/** End of a line; with `snap` (Shift) the direction is rounded to the nearest 45°. */
function lineEnd(a: { x: number; y: number }, b: { x: number; y: number }, snap: boolean): { x: number; y: number } {
  if (!snap) return b;
  const dx = b.x - a.x, dy = b.y - a.y;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax > 2 * ay) return { x: b.x, y: a.y };
  if (ay > 2 * ax) return { x: a.x, y: b.y };
  const m = Math.max(ax, ay);
  return { x: a.x + Math.sign(dx) * m, y: a.y + Math.sign(dy) * m };
}

let sheetFrameRaf = 0;
/** Redraws the sheet dock on the next frame (painting changes it on every mouse move). */
function scheduleSheet(): void {
  cancelAnimationFrame(sheetFrameRaf);
  sheetFrameRaf = requestAnimationFrame(() => drawSheet());
}

// Palette window: left click on a slot paints with it, right click opens the colour picker to change it
let paletteEditSlot = 0;
paletteEl.addEventListener('contextmenu', (e) => e.preventDefault());
paletteEl.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const sw = (e.target as HTMLElement).closest<HTMLElement>('.sw');
  if (sw) {
    const i = Number(sw.dataset.i);
    if (e.button === 0) setActiveColor(i);
    else if (e.button === 2) {
      paletteEditSlot = i;
      const c = prefs.palette[i];
      paletteInput.value = c[3] === 0 ? '#000000' : toHex(c);
      if (typeof paletteInput.showPicker === 'function') paletteInput.showPicker();
      else paletteInput.click();
    }
    return;
  }
  // Drag the window by its title
  if (e.button !== 0 || !(e.target as HTMLElement).closest('.palette-head')) return;
  const startX = e.clientX, startY = e.clientY;
  const x0 = paletteEl.offsetLeft, y0 = paletteEl.offsetTop;
  paletteEl.classList.add('dragging');
  const move = (ev: MouseEvent) => {
    prefs.palettePos = { x: x0 + ev.clientX - startX, y: y0 + ev.clientY - startY };
    placePalette();
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    paletteEl.classList.remove('dragging');
    // Store where it really is (clamped), so a later smaller view doesn't remember a spot outside it
    prefs.palettePos = { x: paletteEl.offsetLeft, y: paletteEl.offsetTop };
    savePrefs();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});
paletteInput.addEventListener('input', () => {
  const hex = paletteInput.value;
  prefs.palette[paletteEditSlot] = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
  savePrefs();
  renderPalette();
  drawFrame();
});

// ---------- Selection & playback ----------

function select(clip: SpriteClip | null): void {
  if (clip === selected) return;
  stop();
  placeFloating();
  flushAnchorNudge();
  selected = clip;
  frame = 0;
  if (editLayer && editLayer.clip !== clip) editLayer = null;  // a layer belongs to its strip
  // A selection drawn on frames of another size makes no sense on this strip
  if (sel && (!clip || clip.strip.w !== selW || clip.strip.h !== selH)) clearSelection(false);
  refreshAll();
}

function frameCount(): number {
  return selected?.strip.frames ?? 0;
}

function setFrame(i: number): void {
  const n = frameCount();
  if (!n) return;
  placeFloating();
  flushAnchorNudge();
  frame = ((i % n) + n) % n;
  if (tool === 'anchor') renderOptions();
  drawFrame();
  drawSheet();
  renderReadout();
}

function scheduleNext(): void {
  if (!playing || !selected) return;
  playTimer = window.setTimeout(() => {
    if (!selected) return;
    const n = frameCount();
    if (!selected.anim.loop && frame >= n - 1) {
      stop();
      return;
    }
    setFrame(frame + 1);
    scheduleNext();
  }, frameDuration(selected.anim, frame));
}

function play(): void {
  if (!selected || frameCount() < 2) return;
  if (!selected.anim.loop && frame >= frameCount() - 1) frame = 0;
  playing = true;
  playBtn.innerHTML = '&#10074;&#10074;';
  scheduleNext();
}

function stop(): void {
  playing = false;
  clearTimeout(playTimer);
  playBtn.innerHTML = '&#9654;';
}

frameBar.addEventListener('mousedown', (e) => e.preventDefault());
frameBar.addEventListener('click', (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
  if (!act || !selected) return;
  if (act === 'play') {
    if (playing) stop();
    else play();
    return;
  }
  stop();
  if (act === 'first') setFrame(0);
  else if (act === 'prev') setFrame(frame - 1);
  else if (act === 'next') setFrame(frame + 1);
  else if (act === 'last') setFrame(frameCount() - 1);
});

window.addEventListener('keydown', (e) => {
  // A focused dropdown keeps its own arrow keys
  if (isTextEditing(e.target) || (e.target as HTMLElement | null)?.tagName === 'SELECT' || document.querySelector('.ap-overlay, .sd-overlay')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const run = (fn: () => void) => { e.preventDefault(); fn(); };
  if (ctrl) {
    if (e.code === 'KeyO') return run(() => void openFromCatalog());
    if (e.code === 'KeyS') return run(() => void save());
    if (e.code === 'KeyZ' && !e.shiftKey) return run(undo);
    if (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey)) return run(redo);
    if (e.code === 'KeyC') return run(() => copySelection(false));
    if (e.code === 'KeyX') return run(() => copySelection(true));
    if (e.code === 'KeyV') return run(pasteClipboard);
    if (e.code === 'KeyA') return run(selectAll);
    if (e.code === 'KeyD') return run(() => clearSelection());
    if (e.code === 'KeyI' && e.shiftKey) return run(invertSelection);
    if (e.code === 'Digit0' || e.code === 'Numpad0') return run(fitFrame);
    return;
  }
  if (drag) return;
  const tools: Record<string, Tool> = {
    KeyM: 'rect', KeyB: 'mask', KeyL: 'lasso', KeyP: 'pencil', KeyU: 'line', KeyV: 'move', KeyA: 'anchor',
  };
  if (tools[e.code] && !e.altKey) return run(() => setTool(tools[e.code]));
  if (e.code === 'Escape') return run(() => (floating ? cancelFloating() : clearSelection()));
  if ((e.code === 'Enter' || e.code === 'NumpadEnter') && floating) return run(placeFloating);
  if (e.code === 'Delete' || e.code === 'Backspace') return run(deleteSelected);
  if ((tool === 'mask' || isPaintTool(tool)) && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
    return run(() => {
      const step = e.code === 'BracketRight' ? 1 : -1;
      if (isPaintTool(tool)) prefs.pencilSize = Math.min(16, Math.max(1, prefs.pencilSize + step));
      else prefs.brushSize = Math.min(32, Math.max(1, prefs.brushSize + step));
      savePrefs();
      renderOptions();
      drawFrame();
    });
  }
  if (isPaintTool(tool) && e.code === 'KeyX' && !e.altKey) {
    return run(() => {
      const order: Symmetry[] = ['off', 'h', 'v', 'hv'];
      prefs.symmetry = order[(order.indexOf(prefs.symmetry) + 1) % order.length];
      savePrefs();
      renderOptions();
      drawFrame();
    });
  }
  if (!selected) return;
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (tool === 'anchor' && arrows[e.code] && canAnchor() && stripAnchor(selected.strip, prefs.anchorName, frame)) {
    const k = e.shiftKey ? 10 : 1;
    const [ax, ay] = arrows[e.code];
    return run(() => nudgeAnchor(ax * k, ay * k));
  }
  if (tool === 'move' && arrows[e.code]) {
    const k = e.shiftKey ? 10 : 1;
    const [ax, ay] = arrows[e.code];
    if (floating) return run(() => moveFloating(floating!.x + ax * k, floating!.y + ay * k));
    return run(() => nudge(ax * k, ay * k));
  }
  const keys: Record<string, () => void> = {
    ArrowLeft: () => { stop(); setFrame(frame - 1); },
    ArrowRight: () => { stop(); setFrame(frame + 1); },
    Comma: () => { stop(); setFrame(frame - 1); },
    Period: () => { stop(); setFrame(frame + 1); },
    Home: () => { stop(); setFrame(0); },
    End: () => { stop(); setFrame(frameCount() - 1); },
    Space: () => (playing ? stop() : play()),
  };
  if (keys[e.code]) run(keys[e.code]);
});

// ---------- Right dock: the sheet with one box per strip ----------

/** A distinct colour per animation (golden-angle hues). */
function animColor(clip: SpriteClip, alpha = 1): string {
  const idx = data ? data.animations.indexOf(clip.anim) : 0;
  return `hsla(${Math.round((idx * 137.508 + 200) % 360)}, 80%, 62%, ${alpha})`;
}

function sheetZoom(): number {
  if (!pix) return 1;
  if (prefs.zoom > 0) return prefs.zoom;
  return Math.max(0.1, (sheetScroll.clientWidth - 2) / pix.width);
}

function drawSheet(): void {
  const ctx = sheetCanvas.getContext('2d')!;
  if (!pix) {
    sheetCanvas.style.display = 'none';
    sheetEmpty.textContent = sheetUrl ? 'Loading…' : 'Open a spritesheet (Open… in the top bar, Ctrl+O).';
    zoomReadout.textContent = '';
    return;
  }
  sheetEmpty.textContent = data
    ? clips.length ? '' : 'The JSON has no animations.'
    : `No animation data for this image (${spriteDataUrl(sheetUrl).split('/').pop()} next to it).`;
  sheetCanvas.style.display = 'block';
  const z = sheetZoom();
  zoomReadout.textContent = `${Math.round(z * 100)}%`;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.round(pix.width * z);
  const cssH = Math.round(pix.height * z);
  sheetCanvas.style.width = `${cssW}px`;
  sheetCanvas.style.height = `${cssH}px`;
  if (sheetCanvas.width !== Math.round(cssW * dpr)) sheetCanvas.width = Math.round(cssW * dpr);
  if (sheetCanvas.height !== Math.round(cssH * dpr)) sheetCanvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const cs = 8;
  for (let y = 0; y < cssH; y += cs) {
    for (let x = 0; x < cssW; x += cs) {
      ctx.fillStyle = ((x / cs + y / cs) & 1) ? '#1c1c21' : '#232329';
      ctx.fillRect(x, y, cs, cs);
    }
  }
  ctx.drawImage(src, 0, 0, cssW, cssH);
  for (const clip of clips) {
    for (const l of stripLayers(clip)) {
      if (!l.pix || !l.visible) continue;
      const s0 = l.clip.strip;
      ctx.drawImage(l.canvas, s0.x * z, s0.y * z, l.canvas.width * z, l.canvas.height * z);
    }
  }
  if (!prefs.boxes && !prefs.cells && !selected) return;

  ctx.font = '600 11px -apple-system, "Segoe UI", Inter, sans-serif';
  ctx.textBaseline = 'top';
  for (const clip of clips) {
    const r = stripRect(clip.strip);
    const x = r.x * z, y = r.y * z, w = r.w * z, h = r.h * z;
    const isSel = clip === selected;
    const isHover = clip === hovered;
    if (!prefs.boxes && !isSel) continue;
    if (isSel || isHover) {
      ctx.fillStyle = animColor(clip, isSel ? 0.16 : 0.08);
      ctx.fillRect(x, y, w, h);
    }
    if (prefs.cells && clip.strip.frames > 1) {
      ctx.strokeStyle = animColor(clip, 0.35);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < clip.strip.frames; i++) {
        const f = frameRect(clip.strip, i);
        if (clip.strip.axis === 'col') {
          ctx.moveTo(x, Math.round(f.y * z) + 0.5);
          ctx.lineTo(x + w, Math.round(f.y * z) + 0.5);
        } else {
          ctx.moveTo(Math.round(f.x * z) + 0.5, y);
          ctx.lineTo(Math.round(f.x * z) + 0.5, y + h);
        }
      }
      ctx.stroke();
    }
    ctx.strokeStyle = isSel ? '#ffffff' : animColor(clip, isHover ? 1 : 0.85);
    ctx.lineWidth = isSel ? 2 : 1;
    const inset = ctx.lineWidth / 2;
    ctx.strokeRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset);
    if (isSel) {
      const f = frameRect(clip.strip, frame);
      ctx.strokeStyle = animColor(clip);
      ctx.lineWidth = 2;
      ctx.strokeRect(f.x * z + 3, f.y * z + 3, f.w * z - 6, f.h * z - 6);
    }
    const label = clip.anim.name;
    const tw = ctx.measureText(label).width;
    if (tw + 8 <= w || isSel || isHover) {
      ctx.fillStyle = 'rgba(12, 12, 14, 0.82)';
      ctx.fillRect(x + 1, y + 1, tw + 8, 15);
      ctx.fillStyle = isSel ? '#ffffff' : animColor(clip);
      ctx.fillText(label, x + 5, y + 3);
    }
  }
}

function sheetPoint(e: MouseEvent): { x: number; y: number } {
  const rect = sheetCanvas.getBoundingClientRect();
  const z = sheetZoom();
  return { x: (e.clientX - rect.left) / z, y: (e.clientY - rect.top) / z };
}

function clipAt(e: MouseEvent): SpriteClip | null {
  if (!pix) return null;
  const p = sheetPoint(e);
  let best: SpriteClip | null = null;
  let bestArea = Infinity;
  for (const clip of clips) {
    const r = stripRect(clip.strip);
    if (p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h && r.w * r.h < bestArea) {
      best = clip;
      bestArea = r.w * r.h;
    }
  }
  return best;
}

function frameAt(e: MouseEvent, clip: SpriteClip): number {
  const p = sheetPoint(e);
  for (let i = 0; i < clip.strip.frames; i++) {
    const f = frameRect(clip.strip, i);
    if (p.x >= f.x && p.y >= f.y && p.x < f.x + f.w && p.y < f.y + f.h) return i;
  }
  return -1;
}

sheetCanvas.addEventListener('mousemove', (e) => {
  const c = clipAt(e);
  if (c !== hovered) {
    hovered = c;
    sheetCanvas.title = c ? `${c.anim.name} · ${c.dir}` : '';
    drawSheet();
  }
});
sheetCanvas.addEventListener('mouseleave', () => {
  if (hovered) {
    hovered = null;
    drawSheet();
  }
});
sheetCanvas.addEventListener('click', (e) => {
  const c = clipAt(e);
  if (!c) return;
  if (c === selected) {
    const i = frameAt(e, c);
    if (i >= 0) {
      stop();
      setFrame(i);
    }
    return;
  }
  select(c);
  const i = frameAt(e, c);
  if (i > 0) setFrame(i);
});

function setZoom(z: number): void {
  prefs.zoom = z;
  savePrefs();
  drawSheet();
}
function stepZoom(dir: 1 | -1): void {
  const cur = sheetZoom();
  const next = dir > 0 ? ZOOMS.find((z) => z > cur + 1e-6) : [...ZOOMS].reverse().find((z) => z < cur - 1e-6);
  setZoom(next ?? (dir > 0 ? ZOOMS.at(-1)! : ZOOMS[0]));
}
for (const [id, fn] of [['zoom-in', () => stepZoom(1)], ['zoom-out', () => stepZoom(-1)], ['zoom-fit', () => setZoom(0)]] as const) {
  const b = $<HTMLButtonElement>(id);
  noFocus(b);
  b.addEventListener('click', fn);
}
sheetScroll.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !pix) return;
  e.preventDefault();
  stepZoom(e.deltaY < 0 ? 1 : -1);
}, { passive: false });
showBoxes.checked = prefs.boxes;
showCells.checked = prefs.cells;
showBoxes.addEventListener('change', () => { prefs.boxes = showBoxes.checked; savePrefs(); drawSheet(); });
showCells.addEventListener('change', () => { prefs.cells = showCells.checked; savePrefs(); drawSheet(); });

// ---------- Bottom dock: the selected strip's data ----------

// ---------- Layers (images drawn over a strip) ----------

const fileOf = (url: string) => decodeURIComponent(url.split('/').pop() ?? url);

const EYE_OPEN = '<svg viewBox="0 0 16 16"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2.1" fill="currentColor"/></svg>';
const EYE_SHUT = '<svg viewBox="0 0 16 16"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const eyeButton = (visible: boolean, act: string, what: string) =>
  `<button class="layer-eye${visible ? '' : ' off'}" data-act="${act}" title="${visible ? 'Hide' : 'Show'} ${what}">${visible ? EYE_OPEN : EYE_SHUT}</button>`;

/** The layers of `clip` in drawing order (bottom first), as its strip lists them. */
function stripLayers(clip: SpriteClip): Layer[] {
  const order = clip.strip.layers ?? [];
  return layers.filter((l) => l.clip === clip).sort((a, b) => order.indexOf(a.link) - order.indexOf(b.link));
}

function renderLayers(): void {
  const show = !!pix && !!selected;
  layersSection.hidden = !show;
  drawTopBtn.disabled = saving || !data || wholeImage;
  drawTopBtn.title = wholeImage ? 'Layers belong to an animation strip: this image has no animation data.' : DRAW_TOP_TITLE;
  if (!show) {
    layersEl.innerHTML = '';
    return;
  }
  const problem = (l: Layer) => l.status === 'loading' ? 'loading…'
    : l.status === 'missing' ? 'image not found'
    : l.status === 'size' ? `not ${l.canvas.width} × ${l.canvas.height} px` : '';
  // Topmost first (drawn last), like an image editor's layer list; Base sheet at the bottom
  const rows = stripLayers(selected!).reverse().map((l) => {
    const i = layers.indexOf(l);
    const dirty = l.pix && layerDirty(l);
    const status = problem(l);
    return `<div class="layer-row${l === editLayer ? ' active' : ''}${l.pix ? '' : ' broken'}" data-layer="${i}" draggable="true"
        title="${l.pix ? 'Click to paint on this layer, drag to reorder' : 'This layer can\'t be edited'} · ${esc(fileOf(l.link.image))}">
      ${eyeButton(l.visible, 'eye', 'this layer')}
      <span class="layer-text"><span class="layer-name">${esc(l.link.name)}${dirty ? ' *' : ''}${l.visible ? '' : ' <span class="layer-hidden">hidden</span>'}${status ? ` <span class="layer-hidden${l.pix ? '' : ' layer-err'}">${esc(status)}</span>` : ''}</span></span>
      <button class="dbg-btn mini${dirty ? ' dirty' : ''}" data-act="save" ${dirty && !saving ? '' : 'disabled'}
        title="Save this layer's image (and the link in the sheet's JSON when it is new)">Save</button>
      <button class="dbg-btn mini layer-del" data-act="delete" title="Remove this layer from the strip (a saved image stays on disk)">&#10005;</button>
    </div>`;
  }).join('');
  layersEl.innerHTML = `${rows}
    <div class="layer-row base${editLayer ? '' : ' active'}" data-layer="-1" title="Paint on the sheet itself · ${esc(fileOf(sheetUrl))}">
      ${eyeButton(baseVisible, 'eye-base', 'the sheet\'s own pixels (the frame view only)')}
      <span class="layer-text"><span class="layer-name">Base sheet${baseVisible ? '' : ' <span class="layer-hidden">hidden</span>'}</span></span>
    </div>`;
}

// ---------- Layer drag and drop (reorder) ----------

let dragLayer: Layer | null = null;

function clearDropMarks(): void {
  for (const r of layersEl.querySelectorAll('.drop-above, .drop-below, .dragging')) r.classList.remove('drop-above', 'drop-below', 'dragging');
}

/** Where a drop over `row` puts the dragged layer: above or below it in the list (Base sheet: always above it). */
function dropSide(row: HTMLElement, e: DragEvent): 'above' | 'below' {
  if (row.dataset.layer === '-1') return 'above';
  const r = row.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'above' : 'below';
}

layersEl.addEventListener('dragstart', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.layer-row');
  const l = row ? layers[Number(row.dataset.layer)] : undefined;
  if (!row || !l || drag || saving) {
    e.preventDefault();
    return;
  }
  dragLayer = l;
  row.classList.add('dragging');
  e.dataTransfer?.setData('text/plain', l.link.name);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
});
layersEl.addEventListener('dragover', (e) => {
  if (!dragLayer) return;
  const row = (e.target as HTMLElement).closest<HTMLElement>('.layer-row');
  if (!row) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  const side = dropSide(row, e);
  for (const r of layersEl.querySelectorAll('.drop-above, .drop-below')) if (r !== row) r.classList.remove('drop-above', 'drop-below');
  row.classList.toggle('drop-above', side === 'above');
  row.classList.toggle('drop-below', side === 'below');
});
layersEl.addEventListener('drop', (e) => {
  const moving = dragLayer;
  const row = (e.target as HTMLElement).closest<HTMLElement>('.layer-row');
  if (!moving || !row || !selected) return;
  e.preventDefault();
  const side = dropSide(row, e);
  // The list shows the layers topmost first; the strip keeps them bottom first (the game draws them in that order)
  const shown = stripLayers(selected).reverse().filter((l) => l !== moving);
  const target = layers[Number(row.dataset.layer)];
  let at = target ? shown.indexOf(target) : shown.length;
  if (target && at < 0) return;
  if (target && side === 'below') at++;
  shown.splice(at, 0, moving);
  const next = shown.reverse().map((l) => l.link);
  const strip = selected.strip;
  if (next.length === (strip.layers?.length ?? 0) && next.every((link, i) => strip.layers?.[i] === link)) return;
  placeFloating();
  strip.layers = next;
  refreshAll();
  refreshDirty();
  scheduleDraft();
});
layersEl.addEventListener('dragend', () => {
  dragLayer = null;
  clearDropMarks();
});

function setEditLayer(l: Layer | null): void {
  if (drag || l === editLayer || (l && !l.pix)) return;
  stop();
  placeFloating();
  editLayer = l;
  renderLayers();
  renderMirrorButton();
  renderFlipButton();
  redrawPixels();
}

function deleteLayer(l: Layer): void {
  placeFloating();
  const target = `${l.clip.anim.name} · ${l.clip.dir}`;
  const msg = l.onDisk
    ? `Remove the layer "${l.link.name}" from ${target}?\n\nOnly the link goes (the sheet's JSON changes: Save to keep it); ` +
      `${fileOf(l.link.image)} stays on disk.${l.pix && layerDirty(l) ? '\n\nIts unsaved pixels are lost.' : ''}`
    : `Delete the new layer "${l.link.name}" of ${target}? It was never saved, so its pixels are lost.`;
  if (!window.confirm(msg)) return;
  const strip = l.clip.strip;
  strip.layers = (strip.layers ?? []).filter((x) => x !== l.link);
  if (!strip.layers.length) delete strip.layers;
  layers = layers.filter((x) => x !== l);
  if (editLayer === l) editLayer = null;
  // Its undo steps can't be applied any more
  const keep = (p: UndoPatch) => p.surface !== l;
  const u = undoStack.filter(keep), r = redoStack.filter(keep);
  undoStack.length = 0;
  undoStack.push(...u);
  redoStack.length = 0;
  redoStack.push(...r);
  refreshVersions();
  writeDraftIfClean();
  refreshAll();
}

/** Layers' +: a new layer image for the selected strip, or an existing one of its size from the catalog. */
async function drawOnTop(): Promise<void> {
  if (!selected || !pix || !data || wholeImage || saving) return;
  placeFloating();
  const clip = selected;
  const r = stripRect(clip.strip);
  const base = fileOf(sheetUrl).replace(/\.png$/i, '');
  const slug = (v: string) => v.replace(/[^A-Za-z0-9_-]+/g, '-');
  const fileFor = (name: string) => `${base}_${slug(clip.anim.name)}_${slug(clip.dir)}_${name}.png`;
  const urlFor = (name: string) => sheetUrl.replace(/[^/]+$/, fileFor(name));
  const taken = (url: string) => layers.some((l) => l.link.image === url);
  let defName = 'layer';
  for (let n = 2; taken(urlFor(defName)); n++) defName = `layer${n}`;
  const choice = await askLayerSource({
    target: `${clip.anim.name} · ${clip.dir}`, w: r.w, h: r.h, name: defName, fileFor,
    validate: async (name) => {
      if (!name) return 'Enter a name.';
      if (!/^[A-Za-z0-9_-]+$/.test(name)) return 'Use only letters, digits, - and _.';
      const url = urlFor(name);
      if (taken(url)) return 'This strip already has that layer.';
      const exists = await imageExists(url);
      return exists ? `${fileFor(name)} already exists: pick it with Use existing…, or choose another name.` : null;
    },
  });
  if (!choice || selected !== clip) return;
  let l: Layer;
  if (choice.kind === 'new') {
    l = makeLayer({ name: choice.name, image: urlFor(choice.name) }, clip);
    l.pix = l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
    l.status = 'ok';
    l.savedVersion = -1;
    l.onDisk = false;
  } else {
    const pick = await pickEntityTexture({
      entityName: '', title: `Pick the layer to draw on top of ${clip.anim.name} · ${clip.dir}`, noArea: true, tile: 16,
      only: {
        test: (item) => item.type === 'image' && item.width === r.w && item.height === r.h && item.url !== sheetUrl,
        label: `Only ${r.w} × ${r.h} px images (the strip's size)`,
      },
    });
    if (!pick || selected !== clip) return;
    if (taken(pick.item.url)) {
      window.alert(`${fileOf(pick.item.url)} is already a layer of this strip.`);
      return;
    }
    l = makeLayer({ name: fileOf(pick.item.url).replace(/\.[^.]+$/, ''), image: pick.item.url }, clip);
    const [okFill, json] = await Promise.all([
      fillLayer(l, `${pick.item.url}${pick.item.url.includes('?') ? '&' : '?'}v=${Date.now()}`), readLayerJson(pick.item.url),
    ]);
    if (!okFill) {
      window.alert(l.status === 'size'
        ? `${fileOf(pick.item.url)} isn't ${r.w} × ${r.h} px, the strip's size.`
        : `Could not load ${pick.item.url}.`);
      return;
    }
    l.fileJson = json;
    if (selected !== clip || !pix) return;
  }
  clip.strip.layers = [...(clip.strip.layers ?? []), l.link];
  layers.push(l);
  editLayer = l;
  refreshAll();
}

drawTopBtn.addEventListener('mousedown', (e) => e.preventDefault());
drawTopBtn.addEventListener('click', () => void drawOnTop());
layersEl.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault();
});
layersEl.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const row = t.closest<HTMLElement>('.layer-row');
  if (!row) return;
  const i = Number(row.dataset.layer);
  const l = i >= 0 ? layers[i] : null;
  const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
  if (act === 'eye-base') {
    baseVisible = !baseVisible;
    renderLayers();
    redrawPixels();
  } else if (l && act === 'eye') {
    l.visible = !l.visible;
    renderLayers();
    redrawPixels();
  } else if (l && act === 'save') {
    void saveLayer(l);
  } else if (l && act === 'delete') {
    deleteLayer(l);
  } else if (!act) {
    setEditLayer(l);
  }
});

// ---------- Animation structure: rename / move, new, duplicate, delete, frame count ----------

/** Directions a strip can face, with their labels in the direction dropdowns. */
const DIR_OPTIONS: [SpriteDir, string][] = SPRITE_DIRS.map((d) => [d, d === 'none' ? 'n/a' : d]);
animDirEl.innerHTML = DIR_OPTIONS.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');

/** The sheet's layout (pixels + animation data + layers) before / after a structural edit: one undo step each. */
interface StructSnap {
  w: number;
  h: number;
  px: Uint8ClampedArray;
  data: SpriteSheetData;
  layers: Layer[];
  sel: { name: string; dir: SpriteDir } | null;
}

/** Copy of the animation data with new animation / strip objects; layer links stay the same objects (layers find
 *  their strip by them). */
function cloneSheetData(d: SpriteSheetData): SpriteSheetData {
  return {
    ...d,
    cell: { ...d.cell },
    ...(d.pivot ? { pivot: { ...d.pivot } } : {}),
    animations: d.animations.map((a) => ({
      ...a,
      frameMs: Array.isArray(a.frameMs) ? [...a.frameMs] : a.frameMs,
      directions: Object.fromEntries(Object.entries(a.directions).map(([k, s]) =>
        [k, {
          ...s!,
          ...(s!.layers ? { layers: [...s!.layers] } : {}),
          ...(s!.anchors ? { anchors: { ...s!.anchors } } : {}),
        }])) as SpriteAnimation['directions'],
    })),
  };
}

function snapStruct(): StructSnap {
  return {
    w: pix!.width, h: pix!.height, px: new Uint8ClampedArray(pix!.data), data: cloneSheetData(data!), layers: [...layers],
    sel: selected && !wholeImage ? { name: selected.anim.name, dir: selected.dir } : null,
  };
}

/** Rebuilds the strips after the layout changed, re-attaches the layers to theirs (a layer whose strip is gone is
 *  dropped) and selects `strip` (or the first one). */
function relayout(pick: SpriteStrip | null | ((c: SpriteClip) => boolean)): void {
  clips = data ? spriteClips(data) : [];
  wholeImage = clips.length === 0;
  if (wholeImage) clips = [wholeImageClip(src.width, src.height)];
  layers = layers.filter((l) => {
    const clip = clips.find((c) => c.strip.layers?.includes(l.link));
    if (clip) l.clip = clip;
    return !!clip;
  });
  if (editLayer && !layers.includes(editLayer)) editLayer = null;
  const found = typeof pick === 'function' ? clips.find(pick) : clips.find((c) => c.strip === pick);
  selected = found ?? clips[0] ?? null;
  if (editLayer && editLayer.clip !== selected) editLayer = null;
  frame = Math.min(frame, Math.max(0, frameCount() - 1));
  if (sel && (!selected || selected.strip.w !== selW || selected.strip.h !== selH)) clearSelection(false);
}

function restoreStruct(s: StructSnap): void {
  src.width = s.w;
  src.height = s.h;
  pix = new ImageData(new Uint8ClampedArray(s.px), s.w, s.h);
  srcCtx.putImageData(pix, 0, 0);
  data = cloneSheetData(s.data);
  layers = [...s.layers];
  relayout(s.sel ? (c) => c.anim.name === s.sel!.name && c.dir === s.sel!.dir : null);
}

/** Most structural undo steps kept (each holds two copies of the sheet's pixels). */
const STRUCT_UNDO_LIMIT = 30;

function pushStruct(label: string, before: StructSnap): void {
  const patch: UndoPatch = { id: ++patchSeq, label, surface: null, rects: [], struct: { before, after: snapStruct() } };
  undoStack.push(patch);
  while (undoStack.length > UNDO_LIMIT || undoStack.filter((p) => p.struct).length > STRUCT_UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  version = patch.id;
}

/** Structure can change: a sheet with animation data, nothing being dragged or saved. */
const canRestructure = () => !!pix && !!data && !drag && !saving;

/** Does `r` overlap a strip (other than `ignore`) or hold any non-transparent base pixel outside `ignore`'s strip? */
function isFree(r: Rect, ignore?: SpriteStrip): boolean {
  if (!pix || r.x < 0 || r.y < 0 || r.x + r.w > pix.width || r.y + r.h > pix.height) return false;
  const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const c of clips) if (c.strip !== ignore && !wholeImage && hit(r, stripRect(c.strip))) return false;
  const skip = ignore ? stripRect(ignore) : null;
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      if (skip && x >= skip.x && x < skip.x + skip.w && y >= skip.y && y < skip.y + skip.h) continue;
      if (pix.data[(y * pix.width + x) * 4 + 3] !== 0) return false;
    }
  }
  return true;
}

/** First free spot of the sheet's cell grid for a `w` x `h` rect (top to bottom, left to right), or null. */
function findFreeSpot(w: number, h: number, ignore?: SpriteStrip): { x: number; y: number } | null {
  if (!pix || !data) return null;
  const gw = Math.max(1, data.cell.w), gh = Math.max(1, data.cell.h);
  for (let y = 0; y + h <= pix.height; y += gh) {
    for (let x = 0; x + w <= pix.width; x += gw) {
      if (isFree({ x, y, w, h }, ignore)) return { x, y };
    }
  }
  return null;
}

/** Inserts `n` empty pixel rows at `atY` (the sheet grows); strips from there down move with their pixels. */
function insertRows(atY: number, n: number): void {
  const W = pix!.width, H = pix!.height;
  const out = new ImageData(W, H + n);
  out.data.set(pix!.data.subarray(0, atY * W * 4), 0);
  out.data.set(pix!.data.subarray(atY * W * 4), (atY + n) * W * 4);
  src.height = H + n;
  pix = out;
  srcCtx.putImageData(pix, 0, 0);
  for (const a of data!.animations) for (const s of Object.values(a.directions)) if (s && s.y >= atY) s.y += n;
}

/** A row just below `r` where new rows can go in without cutting a strip in two. */
function rowBelow(r: Rect): number {
  let y = r.y + r.h;
  for (let moved = true; moved;) {
    moved = false;
    for (const c of clips) {
      const s = stripRect(c.strip);
      if (s.y < y && s.y + s.h > y) {
        y = s.y + s.h;
        moved = true;
      }
    }
  }
  return y;
}

function uniqueAnimName(base: string): string {
  const taken = new Set(data!.animations.map((a) => a.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`;
}

const blank = (r: Rect) => new Uint8ClampedArray(r.w * r.h * 4);
const dirLabel = (d: SpriteDir) => (d === 'none' ? 'n/a' : d);

/** Name / direction fields: moves the selected strip to animation `name` facing `dir` (a new animation, or another
 *  existing one that has no strip facing that way). The pixels stay where they are. */
function moveStrip(name: string, dir: SpriteDir): void {
  if (!selected || wholeImage || !canRestructure()) return renderInfo();
  name = name.trim();
  const from = selected.anim, strip = selected.strip;
  if (!name) return renderInfo();
  if (name === from.name && dir === selected.dir) return renderInfo();
  const target = data!.animations.find((a) => a.name === name);
  if (target && target.directions[dir]) {
    window.alert(`"${name}" already has a ${dirLabel(dir)} strip. Pick another direction or name.`);
    return renderInfo();
  }
  stop();
  placeFloating();
  const before = snapStruct();
  delete from.directions[selected.dir];
  const fromIndex = data!.animations.indexOf(from);
  let to = target;
  if (!to) {
    to = { name, loop: from.loop, frameMs: Array.isArray(from.frameMs) ? [...from.frameMs] : from.frameMs, directions: {} };
    data!.animations.splice(fromIndex + 1, 0, to);
  }
  to.directions[dir] = strip;
  if (!Object.keys(from.directions).length) data!.animations.splice(data!.animations.indexOf(from), 1);
  relayout(strip);
  pushStruct(`Move to ${name} · ${dirLabel(dir)}`, before);
  refreshAll();
}

/** Duplicate animation: the selected strip copied as a new animation, beside it when there's room, else on new rows
 *  inserted just below it. */
function duplicateStrip(): void {
  if (!selected || wholeImage || !canRestructure()) return;
  stop();
  placeFloating();
  const before = snapStruct();
  const { anim, dir, strip } = selected;
  const r = stripRect(strip);
  const pixels = readRect(r, null);
  let at = { x: r.x + r.w, y: r.y };
  if (!isFree({ ...at, w: r.w, h: r.h })) {
    const y = rowBelow(r);
    insertRows(y, r.h);
    at = { x: r.x, y };
  }
  writeRect({ ...at, w: r.w, h: r.h }, pixels, null);
  const copy: SpriteStrip = { x: at.x, y: at.y, w: strip.w, h: strip.h, frames: strip.frames, axis: strip.axis };
  const name = uniqueAnimName(`${anim.name}_copy`);
  data!.animations.splice(data!.animations.indexOf(anim) + 1, 0, {
    name, loop: anim.loop, frameMs: Array.isArray(anim.frameMs) ? [...anim.frameMs] : anim.frameMs, directions: { [dir]: copy },
  });
  relayout(copy);
  pushStruct(`Duplicate ${anim.name} · ${dirLabel(dir)}`, before);
  refreshAll();
}

/** New animation…: an empty strip of the sheet's cell size in the first free gap (the sheet grows when none fits). */
async function newAnimation(): Promise<void> {
  if (!canRestructure()) return;
  stop();
  placeFloating();
  const cell = data!.cell;
  const maxFrames = Math.max(1, Math.floor(pix!.width / cell.w));
  const spec = await askNewAnimation({
    name: uniqueAnimName('new'), dir: selected && !wholeImage ? selected.dir : 'down', frames: Math.min(8, maxFrames), maxFrames,
    dirs: DIR_OPTIONS,
    validate: ({ name, dir }) => {
      const a = data?.animations.find((x) => x.name === name);
      return a && a.directions[dir as SpriteDir] ? `"${name}" already has a ${dirLabel(dir as SpriteDir)} strip.` : null;
    },
  });
  if (!spec || !canRestructure()) return;
  const dir = spec.dir as SpriteDir;
  const before = snapStruct();
  const w = cell.w * spec.frames, h = cell.h;
  let at = findFreeSpot(w, h);
  if (!at) {
    at = { x: 0, y: pix!.height };
    insertRows(pix!.height, h);
  }
  const strip: SpriteStrip = { x: at.x, y: at.y, w: cell.w, h: cell.h, frames: spec.frames, axis: 'row' };
  const existing = data!.animations.find((a) => a.name === spec.name);
  if (existing) existing.directions[dir] = strip;
  else data!.animations.push({ name: spec.name, loop: true, frameMs: DEFAULT_FRAME_MS, directions: { [dir]: strip } });
  relayout(strip);
  pushStruct(`New animation ${spec.name} · ${dirLabel(dir)}`, before);
  refreshAll();
}

/** Delete: removes the selected strip (its animation too when it was the last one) and clears its pixels. */
function deleteStrip(): void {
  if (!selected || wholeImage || !canRestructure()) return;
  const { anim, dir, strip } = selected;
  const own = layers.filter((l) => l.clip === selected);
  const unsaved = own.filter((l) => l.pix && (layerDirty(l) || !l.onDisk));
  const ok = window.confirm(`Delete ${anim.name} · ${dirLabel(dir)} (${strip.frames} frames)? Its pixels are cleared.` +
    (own.length ? `\n\nIts ${own.length} layer link(s) go with it (saved layer images stay on disk).` : '') +
    (unsaved.length ? `\nUnsaved layer pixels are lost: ${unsaved.map((l) => l.link.name).join(', ')}.` : '') +
    '\n\nYou can undo it (Ctrl+Z).');
  if (!ok) return;
  stop();
  placeFloating();
  const before = snapStruct();
  const at = clips.indexOf(selected);
  const r = stripRect(strip);
  writeRect(r, blank(r), null);
  delete anim.directions[dir];
  if (!Object.keys(anim.directions).length) data!.animations.splice(data!.animations.indexOf(anim), 1);
  relayout(null);
  // The strip that took its place in the list (or the new last one)
  selected = clips[Math.min(at, clips.length - 1)] ?? null;
  frame = 0;
  pushStruct(`Delete ${anim.name} · ${dirLabel(dir)}`, before);
  refreshAll();
}

/** Frames field: lengthens (in place when the cells after it are free, else the strip moves to a free gap or new rows
 *  below it) or shortens (asks first; the dropped frames are cleared) the selected strip. */
function setStripFrames(n: number): void {
  if (!selected || wholeImage || !canRestructure()) return renderInfo();
  const { anim, dir, strip } = selected;
  const cur = strip.frames;
  const along = strip.axis === 'col' ? strip.h : strip.w;
  const room = strip.axis === 'col' ? pix!.height : pix!.width;
  const max = Math.max(1, Math.floor(room / along));
  n = Math.round(n);
  if (!(n >= 1) || n === cur) return renderInfo();
  if (n > max) {
    window.alert(`A ${strip.axis === 'col' ? 'column' : 'row'} of the sheet holds at most ${max} frames of this size.`);
    return renderInfo();
  }
  if (strip.layers?.length) {
    window.alert('This strip has layers, whose images have its current length: changing its frame count isn\'t supported yet.');
    return renderInfo();
  }
  if (n < cur && !window.confirm(`Shorten ${anim.name} · ${dirLabel(dir)} from ${cur} to ${n} frames? ` +
    `Frames ${n + 1}..${cur} are cleared.\n\nYou can undo it (Ctrl+Z).`)) return renderInfo();
  stop();
  placeFloating();
  const before = snapStruct();
  if (n < cur) {
    for (let i = n; i < cur; i++) writeRect(frameRect(strip, i), blank(frameRect(strip, i)), null);
    strip.frames = n;
  } else {
    const r = stripRect(strip);
    const extra = strip.axis === 'col'
      ? { x: r.x, y: r.y + r.h, w: r.w, h: (n - cur) * strip.h }
      : { x: r.x + r.w, y: r.y, w: (n - cur) * strip.w, h: r.h };
    if (!isFree(extra)) {
      // Move the whole strip where the longer one fits
      const w = strip.axis === 'col' ? strip.w : n * strip.w, h = strip.axis === 'col' ? n * strip.h : strip.h;
      const pixels = readRect(r, null);
      let at = findFreeSpot(w, h, strip);
      if (!at) {
        const y = rowBelow(r);
        insertRows(y, h);
        at = { x: 0, y };
      }
      writeRect(r, blank(r), null);
      writeRect({ ...at, w: r.w, h: r.h }, pixels, null);
      strip.x = at.x;
      strip.y = at.y;
    }
    strip.frames = n;
  }
  relayout(strip);
  pushStruct(`${n < cur ? 'Shorten' : 'Lengthen'} ${anim.name} · ${dirLabel(dir)} to ${n} frames`, before);
  refreshAll();
}

/** Remove Empty Space: drops every band of empty rows (no strip, no pixel; whole cells, so strips stay on the grid)
 *  and the empty columns on the right; strips below a dropped band move up. One undo step. */
function removeEmptySpace(): void {
  if (!canRestructure() || wholeImage) return;
  const W = pix!.width, H = pix!.height;
  const gh = Math.max(1, data!.cell.h), gw = Math.max(1, data!.cell.w);
  const rects = clips.map((c) => stripRect(c.strip));
  const rowUsed = new Uint8Array(H);
  for (const r of rects) rowUsed.fill(1, Math.max(0, r.y), Math.min(H, r.y + r.h));
  let usedW = 0;
  for (const r of rects) usedW = Math.max(usedW, r.x + r.w);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (pix!.data[(y * W + x) * 4 + 3] !== 0) {
        rowUsed[y] = 1;
        if (x + 1 > usedW) usedW = x + 1;
      }
    }
  }
  // Empty bands, trimmed to whole cells so the strips below keep their place on the grid
  const drops: { y: number; n: number }[] = [];
  for (let y = 0; y < H;) {
    if (rowUsed[y]) { y++; continue; }
    let end = y;
    while (end < H && !rowUsed[end]) end++;
    const n = Math.floor((end - y) / gh) * gh;
    if (n > 0) drops.push({ y: end - n, n });
    y = end;
  }
  const newW = Math.max(gw, Math.ceil(usedW / gw) * gw);
  const dropped = drops.reduce((a, d) => a + d.n, 0);
  if (!dropped && newW >= W) {
    window.alert('There is no empty space to remove.');
    return;
  }
  stop();
  placeFloating();
  const before = snapStruct();
  const newH = Math.max(gh, H - dropped);
  const out = new ImageData(Math.min(W, newW), newH);
  // Copy the kept rows (cropped to the new width), top to bottom
  let dy = 0;
  for (let y = 0; y < H && dy < newH; y++) {
    if (drops.some((d) => y >= d.y && y < d.y + d.n)) continue;
    out.data.set(pix!.data.subarray(y * W * 4, (y * W + out.width) * 4), dy * out.width * 4);
    dy++;
  }
  for (const a of data!.animations) {
    for (const s of Object.values(a.directions)) {
      if (!s) continue;
      s.y -= drops.filter((d) => d.y + d.n <= s.y).reduce((sum, d) => sum + d.n, 0);
    }
  }
  src.width = out.width;
  src.height = out.height;
  pix = out;
  srcCtx.putImageData(pix, 0, 0);
  const keep = selected?.strip ?? null;
  relayout(keep);
  pushStruct(`Remove empty space (${W}×${H} → ${out.width}×${out.height})`, before);
  refreshAll();
}

compactBtn.addEventListener('mousedown', (e) => e.preventDefault());
compactBtn.addEventListener('click', removeEmptySpace);

for (const b of [dupBtn, newAnimBtn, delAnimBtn]) b.addEventListener('mousedown', (e) => e.preventDefault());
dupBtn.addEventListener('click', duplicateStrip);
newAnimBtn.addEventListener('click', () => void newAnimation());
delAnimBtn.addEventListener('click', deleteStrip);
animNameEl.addEventListener('change', () => moveStrip(animNameEl.value, animDirEl.value as SpriteDir));
animDirEl.addEventListener('change', () => moveStrip(animNameEl.value, animDirEl.value as SpriteDir));
animFramesEl.addEventListener('change', () => setStripFrames(Number(animFramesEl.value)));
for (const el of [animNameEl, animFramesEl]) {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el.blur();
    else if (e.key === 'Escape') {
      // Back to the strip's own value (refilled once the field has no focus), without applying it
      el.value = el === animNameEl ? selected?.anim.name ?? '' : String(selected?.strip.frames ?? '');
      el.blur();
    }
  });
}

/** Name, direction and structure controls for the selected strip. */
function renderStructControls(): void {
  const has = !!selected && !wholeImage;
  animHead.toggleAttribute('data-empty', !has);
  if (has && document.activeElement !== animNameEl) animNameEl.value = selected!.anim.name;
  if (has) animDirEl.value = selected!.dir;
  if (has && document.activeElement !== animFramesEl) animFramesEl.value = String(selected!.strip.frames);
  const ok = canRestructure();
  animNameEl.disabled = animDirEl.disabled = animFramesEl.disabled = !has || !ok;
  dupBtn.disabled = delAnimBtn.disabled = !has || !ok;
  newAnimBtn.disabled = !ok;
  compactBtn.disabled = !ok || wholeImage;
  newAnimBtn.title = data ? NEW_ANIM_TITLE : 'This image has no animation data (no sidecar JSON) to add animations to.';
}

// ---------- Mirror left <-> right ----------

/** For a left / right strip: the other side's strip of the same animation (null when there is none). */
function mirrorSource(): SpriteClip | null {
  if (!selected || (selected.dir !== 'left' && selected.dir !== 'right')) return null;
  const other = selected.dir === 'left' ? 'right' : 'left';
  return clips.find((c) => c.anim === selected!.anim && c.dir === other) ?? null;
}

function renderMirrorButton(): void {
  const isSide = !!selected && (selected.dir === 'left' || selected.dir === 'right');
  mirrorBtn.hidden = !isSide || !pix;
  if (!isSide || !selected) return;
  const from = selected.dir === 'left' ? 'right' : 'left';
  const srcClip = mirrorSource();
  mirrorBtn.textContent = `⇋ Mirror from ${from}`;
  mirrorBtn.disabled = !srcClip || !!editLayer;
  mirrorBtn.title = editLayer ? 'Mirrors the sheet\'s frames: select Base sheet in Layers first.' : srcClip
    ? `Replace every frame of ${selected.anim.name} · ${selected.dir} with ${from}'s frames flipped left-right` +
      (data?.pivot ? ' (around the pivot, so the feet stay put)' : ' (around the frame centre)') + '. Undoable.'
    : `${selected.anim.name} has no ${from} strip to mirror.`;
}

/** Replaces the selected left / right strip with the other side's frames flipped horizontally (one undo step). */
function mirrorFromOtherSide(): void {
  const srcClip = mirrorSource();
  if (!srcClip || !selected || !pix || editLayer) return;
  placeFloating();
  const to = selected;
  const a = srcClip.strip, b = to.strip;
  const n = Math.min(a.frames, b.frames);
  const w = Math.min(a.w, b.w), h = Math.min(a.h, b.h);
  const extra = a.frames !== b.frames || a.w !== b.w || a.h !== b.h
    ? `\n\nThe strips differ (${a.frames} × ${a.w}×${a.h} vs ${b.frames} × ${b.w}×${b.h}): only ${n} frames of ${w}×${h} are copied.` : '';
  const ok = window.confirm(
    `Replace the ${b.frames} frames of "${to.anim.name}" · ${to.dir} with a mirrored copy of ${srcClip.dir}?${extra}\n\nYou can undo it (Ctrl+Z).`);
  if (!ok) return;
  stop();
  // Mirror around the pivot line (the engine's centre line: feet stay on it) or the frame centre without one
  const befores: { r: Rect; before: Uint8ClampedArray }[] = [];
  for (let i = 0; i < n; i++) {
    const sr = frameRect(a, i);
    const dr = frameRect(b, i);
    const srcBuf = readRect(sr);
    befores.push({ r: dr, before: readRect(dr) });
    const out = new Uint8ClampedArray(dr.w * dr.h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tx = mirrorX(x, w);
        if (tx < 0 || tx >= dr.w) continue;
        const si = (y * sr.w + x) * 4;
        out.set(srcBuf.subarray(si, si + 4), (y * dr.w + tx) * 4);
      }
    }
    writeRect(dr, out);
  }
  pushPatch(`Mirror ${srcClip.dir} → ${to.dir}`, befores);
  redrawPixels();
}

mirrorBtn.addEventListener('mousedown', (e) => e.preventDefault());
mirrorBtn.addEventListener('click', mirrorFromOtherSide);

// ---------- Flip the selected strip in place ----------

function renderFlipButton(): void {
  if (!selected) return;
  const surface = editLayer ? `layer "${editLayer.link.name}"` : 'the sheet';
  const target = `every frame of ${selected.anim.name} · ${selected.dir}`;
  flipBtn.disabled = flipVBtn.disabled = !pix || (!!editLayer && !editLayer.pix);
  flipBtn.title = `Mirror ${target} left-right, in place, on ${surface}` +
    (data?.pivot ? ' (around the pivot, so the feet stay put)' : ' (around the frame centre)') + '. Undoable.';
  flipVBtn.title = `Mirror ${target} upside down, in place, on ${surface} (around the frame centre). Undoable.`;
}

/**
 * Mirrors every frame of the selected strip in place on the edited surface (one undo step): `h` left-right around the
 * line x = pivot.x (feet stay on it, see mirrorX()) or the frame centre without one, `v` upside down around the frame centre.
 */
function flipStrip(axis: 'h' | 'v'): void {
  if (!selected || !pix || drag || (editLayer && !editLayer.pix)) return;
  stop();
  placeFloating();
  const strip = selected.strip;
  const befores: { r: Rect; before: Uint8ClampedArray }[] = [];
  for (let i = 0; i < strip.frames; i++) {
    const r = editFrameRect(i);
    const before = readRect(r);
    befores.push({ r, before });
    const out = new Uint8ClampedArray(before.length);
    for (let y = 0; y < r.h; y++) {
      for (let x = 0; x < r.w; x++) {
        const tx = axis === 'v' ? x : mirrorX(x, r.w);
        const ty = axis === 'v' ? r.h - 1 - y : y;
        if (tx < 0 || tx >= r.w) continue;
        const si = (y * r.w + x) * 4;
        out.set(before.subarray(si, si + 4), (ty * r.w + tx) * 4);
      }
    }
    writeRect(r, out);
  }
  pushPatch(`Mirror ${axis === 'h' ? 'H' : 'V'} ${selected.anim.name} · ${selected.dir}`, befores);
  redrawPixels();
}

flipBtn.addEventListener('mousedown', (e) => e.preventDefault());
flipBtn.addEventListener('click', () => flipStrip('h'));
flipVBtn.addEventListener('mousedown', (e) => e.preventDefault());
flipVBtn.addEventListener('click', () => flipStrip('v'));

function renderOnionButton(): void {
  onionBtn.classList.toggle('active', prefs.onion);
  onionBtn.disabled = !selected || selected.strip.frames < 2;
  onionAlphaEl.disabled = onionBtn.disabled || !prefs.onion;
  if (document.activeElement !== onionAlphaEl) onionAlphaEl.value = String(prefs.onionAlpha);
}

onionAlphaEl.addEventListener('input', () => {
  prefs.onionAlpha = Math.min(1, Math.max(0.05, Number(onionAlphaEl.value) || 0.35));
  savePrefs();
  drawFrame();
});

onionBtn.addEventListener('mousedown', (e) => e.preventDefault());
onionBtn.addEventListener('click', () => {
  prefs.onion = !prefs.onion;
  savePrefs();
  renderOnionButton();
  drawFrame();
});

function renderInfo(): void {
  renderMirrorButton();
  renderFlipButton();
  renderOnionButton();
  renderStructControls();
  animControls.hidden = !pix;
  infoBtn.disabled = !pix;
  if (!pix) {
    animTitle.textContent = sheetUrl ? 'Loading…' : 'No spritesheet open.';
    infoEl.hidden = true;
    return;
  }
  animTitle.textContent = !selected ? 'Click a box in the Spritesheet to pick an animation.'
    : wholeImage ? 'Whole image (no animations)' : '';
  renderInfoPanel();
}

/** The i panel: every piece of data of the selected strip, its layers and the sheet (rarely needed, hidden). */
function renderInfoPanel(): void {
  if (infoEl.hidden || !pix) return;
  const sheetItems: [string, string][] = [
    ['Image', `${pix.width} × ${pix.height} px`],
    ['File', fileOf(sheetUrl)],
    ['Cell', data ? `${data.cell.w} × ${data.cell.h} px` : '—'],
    ['Animations', data ? `${data.animations.length} (${clips.length} strips)` : '—'],
    ['Pivot', data?.pivot ? `${data.pivot.x}, ${data.pivot.y}` : '—'],
    ['Data', data ? (data.source === 'native' ? 'native (jueguin-sprite)' : 'PixelLab export') : 'none'],
  ];
  const item = (k: string, v: string, small = false) =>
    `<div class="info-item"><span class="info-k">${esc(k)}</span><span class="info-v${small ? ' small' : ''}" title="${esc(v)}">${esc(v)}</span></div>`;
  const head = `<div class="info-pop-head"><span>Data</span><span class="grow"></span>
    <button class="dbg-btn mini" data-act="close-info" title="Close">&#10005;</button></div>`;
  if (!selected) {
    infoEl.innerHTML = `${head}<div class="info-grid">${sheetItems.map(([k, v]) => item(k, v)).join('')}</div>`;
    return;
  }
  const { anim, dir, strip } = selected;
  const durations = Array.from({ length: strip.frames }, (_, i) => frameDuration(anim, i));
  const total = durations.reduce((a, b) => a + b, 0);
  const timing = Array.isArray(anim.frameMs)
    ? durations.map((d) => `${d}`).join(' · ') + ' ms'
    : strip.frames > 1 ? `${durations[0]} ms each (${(1000 / durations[0]).toFixed(1)} fps)` : '—';
  const r = stripRect(strip);
  const animItems: [string, string, boolean?][] = [
    ['Animation', anim.name],
    ['Direction', dir],
    ['Frames', String(strip.frames)],
    ['Frame size', `${strip.w} × ${strip.h} px`],
    ['Position', `x ${strip.x}, y ${strip.y}`],
    ['Strip', `${r.w} × ${r.h} px · frames go ${strip.axis === 'col' ? 'down' : 'across'}`],
    ['Frame time', timing, Array.isArray(anim.frameMs)],
    ['Total', strip.frames > 1 ? `${total} ms` : '—'],
    ['Loop', anim.loop ? 'yes' : 'no (plays once)'],
    ['Directions', Object.keys(anim.directions).join(', ')],
  ];
  const note = data?.meta && typeof data.meta.animations === 'object' && data.meta.animations
    ? (data.meta.animations as Record<string, unknown>)[anim.name] : undefined;
  const layerItems = stripLayers(selected).reverse().map((l) => {
    const status = l.status === 'loading' ? 'loading…' : l.status === 'missing' ? 'image not found'
      : l.status === 'size' ? `not ${l.canvas.width} × ${l.canvas.height} px`
      : !l.onDisk ? 'new, not saved' : l.pix && layerDirty(l) ? 'unsaved' : 'saved';
    return item(`Layer · ${l.link.name}`, `${l.link.image} · ${status}`, true);
  });
  infoEl.innerHTML = `${head}<div class="info-grid">` +
    animItems.map(([k, v, small]) => item(k, v, small)).join('') +
    (typeof note === 'string'
      ? `<div class="info-item" style="grid-column: 1 / -1;"><span class="info-k">Notes</span><span class="info-v small">${esc(note)}</span></div>`
      : '') +
    (layerItems.length ? `<div class="info-sep"></div>${layerItems.join('')}` : '') +
    `<div class="info-sep"></div>` +
    sheetItems.map(([k, v]) => item(k, v)).join('') +
    `</div>`;
}

infoBtn.addEventListener('mousedown', (e) => e.preventDefault());
infoBtn.addEventListener('click', () => {
  infoEl.hidden = !infoEl.hidden;
  infoBtn.classList.toggle('active', !infoEl.hidden);
  renderInfoPanel();
});
infoEl.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('[data-act="close-info"]')) {
    infoEl.hidden = true;
    infoBtn.classList.remove('active');
  }
});

// ---------- Centre: the current frame (or all of them), large ----------

const layerCanvas = document.createElement('canvas');
const composeCanvas = document.createElement('canvas');
let antsOffset = 0;

/** Layers of the selected strip drawn over it (the visible ones, the one being painted included only when visible). */
function shownLayers(): Layer[] {
  return selected ? stripLayers(selected).filter((l) => l.pix && l.visible) : [];
}

/** Rect of frame `i` inside a layer's image. */
function layerFrameRect(l: Layer, i: number): Rect {
  const r = frameRect(l.clip.strip, i);
  return { ...r, x: r.x - l.clip.strip.x, y: r.y - l.clip.strip.y };
}

/** Frame `i` of the selected strip with its layers on top (for the All frames view). */
function composeFrame(i: number, shown: Layer[]): HTMLCanvasElement {
  const f = frameRect(selected!.strip, i);
  composeCanvas.width = f.w;
  composeCanvas.height = f.h;
  const c = composeCanvas.getContext('2d')!;
  c.clearRect(0, 0, f.w, f.h);
  if (baseVisible) c.drawImage(src, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  for (const l of shown) {
    const lf = layerFrameRect(l, i);
    c.drawImage(l.canvas, lf.x, lf.y, lf.w, lf.h, 0, 0, f.w, f.h);
  }
  return composeCanvas;
}

function drawFrame(): void {
  const rect = frameView.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (frameCanvas.width !== w || frameCanvas.height !== h) {
    frameCanvas.width = w;
    frameCanvas.height = h;
  }
  const ctx = frameCanvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!pix || !selected) {
    frameEmpty.textContent = !sheetUrl ? 'Open a spritesheet (Open… in the top bar, Ctrl+O).'
      : !pix ? 'Loading…'
      : !data ? 'This image has no animation data yet.'
      : 'Click an animation in the Spritesheet (right).';
    frameTop.classList.add('hidden');
    frameBar.classList.add('hidden');
    return;
  }
  frameEmpty.textContent = '';
  frameTop.classList.remove('hidden');
  frameBar.classList.remove('hidden');
  const f = frameRect(selected.strip, frame);
  // Whole-pixel scale that fits the free area (room for the options bar above and the frame bar below)
  const availW = w - 48 * dpr;
  const availH = h - 150 * dpr;
  const fit = Math.max(1, Math.floor(Math.min(availW / f.w, availH / f.h)));
  const scale = viewZoom || fit;
  if (!viewZoom) viewPan = { x: 0, y: 0 };
  const dw = f.w * scale, dh = f.h * scale;
  const ox = Math.round((w - dw) / 2 + viewPan.x);
  const oy = Math.round((h - dh) / 2 + 4 * dpr + viewPan.y);
  view = { ox, oy, scale, w: f.w, h: f.h };
  viewZoomEl.textContent = `×${scale}${viewZoom ? '' : ' fit'}`;
  viewFitBtn.disabled = !viewZoom;
  const cs = Math.max(4, Math.round(scale * 4));
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, dw, dh);
  ctx.clip();
  // Only the checker cells inside the canvas (a zoomed frame can be far larger than the view)
  for (let y = Math.max(0, Math.floor(-oy / cs) * cs); y < dh && oy + y < h; y += cs) {
    for (let x = Math.max(0, Math.floor(-ox / cs) * cs); x < dw && ox + x < w; x += cs) {
      ctx.fillStyle = ((x / cs + y / cs) & 1) ? '#1d1d22' : '#26262c';
      ctx.fillRect(ox + x, oy + y, cs, cs);
    }
  }
  ctx.restore();
  ctx.imageSmoothingEnabled = false;
  const shown = shownLayers();
  if (prefs.allFrames && selected.strip.frames > 1) {
    // Every frame of the strip on top of each other, added together, each at the layer intensity (each frame with
    // its layers on top first)
    layerCanvas.width = f.w;
    layerCanvas.height = f.h;
    const lc = layerCanvas.getContext('2d')!;
    lc.clearRect(0, 0, f.w, f.h);
    lc.globalCompositeOperation = 'lighter';
    lc.globalAlpha = prefs.layerIntensity;
    for (let i = 0; i < selected.strip.frames; i++) {
      lc.drawImage(composeFrame(i, shown), 0, 0);
    }
    ctx.drawImage(layerCanvas, 0, 0, f.w, f.h, ox, oy, dw, dh);
  } else {
    if (baseVisible) ctx.drawImage(src, f.x, f.y, f.w, f.h, ox, oy, dw, dh);
    for (const l of shown) {
      const lf = layerFrameRect(l, frame);
      ctx.drawImage(l.canvas, lf.x, lf.y, lf.w, lf.h, ox, oy, dw, dh);
    }
    if (prefs.onion && selected.strip.frames > 1) {
      // Onion skin: the previous frame (the last one from the first) with its layers, faded, over the current one
      const prev = (frame - 1 + selected.strip.frames) % selected.strip.frames;
      ctx.globalAlpha = prefs.onionAlpha;
      ctx.drawImage(composeFrame(prev, shown), 0, 0, f.w, f.h, ox, oy, dw, dh);
      ctx.globalAlpha = 1;
    }
  }
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox - 0.5, oy - 0.5, dw + 1, dh + 1);
  if (data?.pivot) {
    const px = ox + (data.pivot.x + 0.5) * scale;
    const py = oy + (data.pivot.y + 1) * scale;
    ctx.strokeStyle = 'rgba(255, 196, 92, 0.8)';
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(px - 6 * dpr, py); ctx.lineTo(px + 6 * dpr, py);
    ctx.moveTo(px, py - 6 * dpr); ctx.lineTo(px, py + 6 * dpr);
    ctx.stroke();
  }
  if (tool === 'anchor') drawAnchors(ctx, dpr);
  drawSymmetryAxes(ctx, dpr, ox, oy, scale, f.w, f.h);
  drawSelectionOverlay(ctx, dpr);
  drawPencilCursor(ctx, dpr);
  frameTitle.textContent = selected.anim.name;
  const dirText = wholeImage ? `${selected.strip.w} × ${selected.strip.h} px, no animation data` : selected.dir;
  frameDir.textContent = (prefs.allFrames ? `${dirText} · all ${selected.strip.frames} frames` : dirText) +
    (editLayer ? ` · painting on layer ${editLayer.link.name}${editLayer.visible ? '' : ' (hidden)'}` : (baseVisible ? '' : ' · base hidden')) +
    (floating ? ' · pasted (Enter places it, Esc drops it)' : '') +
    (prefs.onion && !prefs.allFrames && selected.strip.frames > 1
      ? ` · onion: frame ${((frame - 1 + selected.strip.frames) % selected.strip.frames) + 1}` : '');
}

function drawSelectionOverlay(ctx: CanvasRenderingContext2D, dpr: number): void {
  const { ox, oy, scale } = view;
  const X = (x: number) => ox + x * scale, Y = (y: number) => oy + y * scale;
  // Selected pixels tinted, boundary as marching ants
  if (sel && hasSelection() && selW === view.w && selH === view.h) {
    ctx.fillStyle = 'rgba(122, 180, 255, 0.13)';
    for (let y = 0; y < selH; y++) {
      for (let x = 0; x < selW; x++) if (sel[y * selW + x]) ctx.fillRect(X(x), Y(y), scale, scale);
    }
    const edges = selectionEdges();
    ctx.beginPath();
    for (const e of edges) {
      ctx.moveTo(X(e.x1) + 0.5, Y(e.y1) + 0.5);
      ctx.lineTo(X(e.x2) + 0.5, Y(e.y2) + 0.5);
    }
    ctx.lineWidth = Math.max(1, dpr);
    ctx.setLineDash([]);
    ctx.strokeStyle = '#000';
    ctx.stroke();
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.lineDashOffset = -antsOffset * dpr;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Tool previews
  const d = drag;
  ctx.lineWidth = Math.max(1, dpr);
  if (d?.kind === 'rect') {
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1) + 1, y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1) + 1;
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.strokeStyle = d.mode === 'subtract' ? '#ff9b9b' : '#ffffff';
    ctx.strokeRect(X(x0) + 0.5, Y(y0) + 0.5, (x1 - x0) * scale - 1, (y1 - y0) * scale - 1);
    ctx.setLineDash([]);
  } else if (d?.kind === 'lasso' && d.pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(X(d.pts[0].x), Y(d.pts[0].y));
    for (const p of d.pts) ctx.lineTo(X(p.x), Y(p.y));
    ctx.strokeStyle = d.mode === 'subtract' ? '#ff9b9b' : '#ffffff';
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (isPaintTool(tool) && cursor && drag?.kind !== 'pick' && drag?.kind !== 'line') {
    const size = prefs.pencilSize;
    const x0 = Math.floor(cursor.x) - Math.floor((size - 1) / 2), y0 = Math.floor(cursor.y) - Math.floor((size - 1) / 2);
    const c = prefs.palette[prefs.activeColor];
    // Exactly what a click paints: the pixels it would replace (inside the frame, and inside the selection when the
    // Pencil is limited to it) shown with the colour as it will be, over the empty background where it isn't opaque
    const { w: fw, h: fh } = frameSize();
    const useSel = hasSelection() && selW === fw && selH === fh;
    ctx.save();
    ctx.beginPath();
    for (let y = Math.max(0, y0); y < Math.min(fh, y0 + size); y++) {
      for (let x = Math.max(0, x0); x < Math.min(fw, x0 + size); x++) {
        if (!useSel || sel![y * fw + x]) ctx.rect(X(x), Y(y), scale, scale);
      }
    }
    ctx.clip();
    if (c[3] < 255) {
      // The paint replaces the pixel (alpha included): the frame's checker shows through, not the old pixel
      const cs = Math.max(4, Math.round(scale * 4));
      const bx0 = X(Math.max(0, x0)), by0 = Y(Math.max(0, y0));
      for (let y = Math.floor((by0 - view.oy) / cs) * cs; view.oy + y < by0 + size * scale; y += cs) {
        for (let x = Math.floor((bx0 - view.ox) / cs) * cs; view.ox + x < bx0 + size * scale; x += cs) {
          ctx.fillStyle = ((x / cs + y / cs) & 1) ? '#1d1d22' : '#26262c';
          ctx.fillRect(view.ox + x, view.oy + y, cs, cs);
        }
      }
    }
    if (c[3] > 0) {
      ctx.fillStyle = rgbaCss(c);
      ctx.fillRect(X(x0), Y(y0), size * scale, size * scale);
    }
    ctx.restore();
    if (size > 1) {  // a 1-px pencil only shows its colour under the cursor's dot
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.strokeRect(X(x0) + 0.5, Y(y0) + 0.5, size * scale - 1, size * scale - 1);
    }
  }
  if (tool === 'mask' && cursor) {
    const size = prefs.brushSize;
    const r = size / 2;
    const cx = Math.floor(cursor.x), cy = Math.floor(cursor.y);
    const x0 = Math.floor(cx - r + 0.5), y0 = Math.floor(cy - r + 0.5);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.beginPath();
    if (prefs.brushShape === 'round' && size > 2) ctx.arc(X(x0 + r), Y(y0 + r), r * scale, 0, Math.PI * 2);
    else ctx.rect(X(x0) + 0.5, Y(y0) + 0.5, size * scale - 1, size * scale - 1);
    ctx.stroke();
  }
}

// Marching ants
window.setInterval(() => {
  if (!sel || drag || !hasSelection()) return;
  antsOffset = (antsOffset + 1) % 8;
  drawFrame();
}, 110);

function renderReadout(): void {
  if (!selected) {
    frameReadout.textContent = '';
    return;
  }
  const n = selected.strip.frames;
  frameReadout.textContent = `frame ${frame + 1} / ${n}` + (n > 1 ? ` · ${frameDuration(selected.anim, frame)} ms` : '');
  for (const b of frameBar.querySelectorAll<HTMLButtonElement>('button')) b.disabled = n < 2;
}

/** After the pixels changed: the frame view and the sheet. */
function redrawPixels(): void {
  drawFrame();
  drawSheet();
}

function refreshAll(): void {
  if (tool === 'anchor') renderOptions();
  renderPalette();
  drawSheet();
  renderInfo();
  drawFrame();
  renderReadout();
  refreshDirty();
}

// Redraw on any size change of the free area or the sheet dock (dock resize, collapse, window resize). Deferred to the
// next frame, and the sheet only when the dock's width really changed: redrawing inside the observer callback resizes
// the canvas, which can show / hide the dock's scrollbar and re-trigger the observer ("ResizeObserver loop" error).
let frameRaf = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(frameRaf);
  frameRaf = requestAnimationFrame(() => {
    drawFrame();
    placePalette();
  });
}).observe(frameView);
let sheetRaf = 0;
let sheetDockW = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(sheetRaf);
  sheetRaf = requestAnimationFrame(() => {
    if (sheetScroll.clientWidth === sheetDockW) return;
    sheetDockW = sheetScroll.clientWidth;
    if (prefs.zoom === 0) drawSheet();
  });
}).observe(sheetScroll);

// ---------- Start ----------

installGlobalErrorHandlers();
setTool(tool);
refreshAll();
const startUrl = new URLSearchParams(location.search).get('sheet') ?? readDraft<SpritesDraft>('sprites')?.url ?? localStorage.getItem(LAST_SHEET_KEY);
if (startUrl) void openSheet(startUrl, { restoreDraft: true });
