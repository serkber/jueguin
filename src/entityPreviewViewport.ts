// __DEBUG__-only live preview of a base entity inside the Scene Inspector: its own WebGPU canvas and SpriteBatcher
// (same device, same shaders) drawing the entity on a flat grey ground with the scene's lighting, so its shadow,
// contact AO, sprite AO, normal map and attached lights look exactly like in the game.
//
// Mouse: wheel zooms toward the cursor, middle-drag (or left-drag when not editing) pans, double-click re-frames.
// Edit modes (toggled from the Inspector):
//   collision / shadow: 8x8px sub-tile grid over the sprite; left-drag paints, right-drag erases,
//   light:              light markers; left-click / drag moves the edited light.
// Esc leaves the edit mode. The panel's height is resizable (bottom-right grip) and the "Bg" button (bottom-left)
// cycles the ground (grass, dirt, solid colours); both are remembered.

import debugRectShader from './debug_rect.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';
import batchShader from './batch.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import {
  deriveShadowDepthFromMask,
  ENTITY_SUBDIV,
  ENTITY_TILE,
  entityAnimFrameRect,
  getDirShadow,
  isCollisionFlipped,
  hasOwnDirShadow,
  LIGHT_Z_TO_Y,
  ownDirShadowCells,
  resolveEntityLight,
  setDirShadowDepth,
  shadowBaseFromMask,
  shadowEditDir,
  shadowSpanXFromMask,
  type EntityAnimId,
  type EntityDef,
  type FacingDir,
} from './entities';
import { resizeCanvasToDisplay, type TextureInfo } from './gpu';
import type { VillageLevel } from './level';
import { cloneLightingSettings } from './lightingPresets';
import { SpriteBatcher } from './spriteBatcher';

export type PreviewEditMode = 'collision' | 'shadow' | 'light';

/** What the preview shows, read every frame from the Inspector. */
export interface PreviewState {
  def: EntityDef;
  anim: EntityAnimId;
  dir: FacingDir;
  frame: number;
  mode: PreviewEditMode | null;
  lightIndex: number;
}

export interface PreviewHandlers {
  /** The entity was edited in the preview (`structural`: a direction got its own shadow footprint). */
  onEdit: (mode: PreviewEditMode, structural: boolean) => void;
  /** Esc: leave the edit mode. */
  onDone: () => void;
}

const STYLE_ID = 'entity-preview-style';
const HEIGHT_KEY = 'jueguin.entityPreviewHeight.v1';
const BG_KEY = 'jueguin.entityPreviewBackground.v2';

/** Ground the preview can show: a tile of tileset_floor.png repeated, or a solid colour. */
interface PreviewBackground {
  name: string;
  /** Tile (col, row) in the floor tileset (16px tiles). */
  tile?: [number, number];
  color?: [number, number, number];
  /** Grid line colour that reads on it. */
  line: [number, number, number, number];
}

const LINE_DARK: [number, number, number, number] = [0.04, 0.04, 0.06, 0.85];
const LINE_LIGHT: [number, number, number, number] = [1.0, 1.0, 1.0, 0.8];

const BACKGROUNDS: PreviewBackground[] = [
  { name: 'Grass', tile: [11, 12], line: LINE_LIGHT },
  { name: 'Dirt', tile: [12, 8], line: LINE_LIGHT },
  { name: 'Grey', color: [0.56, 0.56, 0.58], line: LINE_DARK },
  { name: 'Light', color: [0.86, 0.86, 0.88], line: LINE_DARK },
  { name: 'Dark', color: [0.16, 0.16, 0.18], line: LINE_LIGHT },
];
const DEFAULT_HEIGHT = 280;

const CSS = `
.ep-view {
  position: relative; height: ${DEFAULT_HEIGHT}px; min-height: 140px; max-height: 85vh;
  resize: vertical; overflow: hidden; border: 1px solid var(--line); border-radius: 3px; background: #6b6b72;
}
.ep-view canvas { display: block; width: 100%; height: 100%; outline: none; }
.ep-hud {
  position: absolute; left: 6px; top: 6px; right: 6px; display: flex; justify-content: space-between; gap: 8px;
  pointer-events: none; font: 10.5px/1.3 ui-monospace, Consolas, monospace; color: #e4e4e7;
}
.ep-hud span { background: rgba(18, 18, 20, 0.72); padding: 2px 5px; border-radius: 2px; }
.ep-hud .ep-mode { color: #ffe2b0; }
.ep-bg {
  position: absolute; left: 6px; bottom: 6px; background: rgba(18, 18, 20, 0.78) !important;
  font: 10.5px/1.3 ui-monospace, Consolas, monospace !important;
}
`;

const GROUND_HALF = 4096;
// Painted cells (debug_rect.wgsl draws the fill at 34% of this alpha and a solid 1px border)
const CELL_COLLISION: [number, number, number, number] = [1.0, 0.25, 0.2, 1.0];
const CELL_SHADOW: [number, number, number, number] = [0.35, 0.5, 1.0, 1.0];
const LIGHT_ON: [number, number, number, number] = [1.0, 0.7, 0.28, 1.0];
const LIGHT_OFF: [number, number, number, number] = [0.85, 0.88, 0.95, 0.75];

const MODE_HINT: Record<PreviewEditMode, string> = {
  collision: 'Collision · LMB paint · RMB erase · Esc done',
  shadow: 'Shadow footprint · LMB paint · RMB erase · Esc done',
  light: 'Light · LMB place · Esc done',
};

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

/** Rect (world px, feet at the origin) where the entity's current frame is drawn, as the game draws it. */
function drawnRect(def: EntityDef): { x: number; y: number; w: number; h: number } {
  const s = def.sprite;
  const w = s ? s.frameW : def.w * ENTITY_TILE;
  const h = s ? s.frameH : def.h * ENTITY_TILE;
  return { x: -w * 0.5, y: (s?.footOffset ?? 0) - h, w, h };
}

export class EntityPreviewViewport {
  /** Panel to put in the Inspector (moved between renders, so the canvas and its GPU context survive). */
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly batcher: SpriteBatcher;
  private readonly white: TextureInfo;
  private readonly elInfo: HTMLElement;
  private readonly elMode: HTMLElement;

  private camX = 0;
  private camY = 0;
  private zoom = 4;
  /** Entity the camera was last framed on (re-frames when another one is shown). */
  private framedDef: EntityDef | null = null;
  private rafId = 0;
  private panning: { x: number; y: number } | null = null;
  private painting = false;
  private paintValue = 1;
  private placingLight = false;
  /** Index into BACKGROUNDS. */
  private bg = 0;

  constructor(
    private readonly sceneBatcher: SpriteBatcher,
    private readonly level: VillageLevel,
    private readonly getState: () => PreviewState | null,
    private readonly handlers: PreviewHandlers,
    signal?: AbortSignal,
  ) {
    ensureStyles();
    const device = sceneBatcher.gpuDevice;
    this.el = document.createElement('div');
    this.el.className = 'ep-view';
    const saved = Number(localStorage.getItem(HEIGHT_KEY));
    if (saved >= 140) this.el.style.height = `${saved}px`;
    this.el.innerHTML = `<canvas tabindex="-1"></canvas>
      <div class="ep-hud"><span class="ep-mode hidden"></span><span class="ep-info" style="margin-left:auto"></span></div>
      <button class="dbg-btn mini ep-bg" title="Cycle the preview ground"></button>`;
    const savedBg = BACKGROUNDS.findIndex((b) => b.name === localStorage.getItem(BG_KEY));
    if (savedBg >= 0) this.bg = savedBg;
    const elBg = this.el.querySelector<HTMLButtonElement>('.ep-bg')!;
    elBg.textContent = `Bg: ${BACKGROUNDS[this.bg].name}`;
    elBg.addEventListener('click', () => {
      this.bg = (this.bg + 1) % BACKGROUNDS.length;
      elBg.textContent = `Bg: ${BACKGROUNDS[this.bg].name}`;
      localStorage.setItem(BG_KEY, BACKGROUNDS[this.bg].name);
    });
    elBg.addEventListener('mousedown', (e) => e.preventDefault());
    this.canvas = this.el.querySelector('canvas')!;
    this.elInfo = this.el.querySelector('.ep-info')!;
    this.elMode = this.el.querySelector('.ep-mode')!;

    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) throw new Error('Failed to create the entity preview WebGPU context.');
    this.context = ctx;
    this.context.configure({ device, format: sceneBatcher.format, alphaMode: 'opaque' });

    this.batcher = new SpriteBatcher(device, sceneBatcher.format);
    this.batcher.registerPipeline('sprite-alpha', 'batch.wgsl', batchShader, 'alpha', undefined, 'read-write');
    this.batcher.registerPipeline('shadow-cast', 'shadow_cast.wgsl', shadowCastShader, 'max', 'rgba8unorm', 'none');
    this.batcher.registerPipeline('shadow-blur', 'shadow_blur.wgsl', shadowBlurShader, 'replace', 'rgba8unorm', 'none');
    this.batcher.registerPipeline('shadow-raw-preview', 'shadow_blur.wgsl', shadowBlurShader, 'replace', undefined, 'always');
    this.batcher.registerPipeline('debug-rect', 'debug_rect.wgsl', debugRectShader, 'alpha', undefined, 'always');
    this.batcher.registerPipeline('fx-additive', 'fx_glow.wgsl', fxGlowShader, 'additive', undefined, 'read-only');

    // 1x1 white texel for the flat ground (tinted grey) and the debug overlays
    const tex = device.createTexture({
      label: 'entity-preview-white',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: tex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.white = { id: 'entity-preview-white', name: 'white-1x1', url: '', width: 1, height: 1, texture: tex, view: tex.createView() };

    new ResizeObserver(() => {
      const h = Math.round(this.el.getBoundingClientRect().height);
      if (h >= 140) localStorage.setItem(HEIGHT_KEY, String(h));
    }).observe(this.el);

    this.wireMouse(signal);
    signal?.addEventListener('abort', () => {
      this.stop();
      tex.destroy();
    });
  }

  /** Starts drawing (call after the panel is in the document). */
  start(): void {
    if (this.rafId) return;
    const tick = (now: number) => {
      this.rafId = 0;
      if (!this.el.isConnected) return;
      this.renderFrame(now / 1000);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.panning = null;
    this.painting = false;
    this.placingLight = false;
  }

  /** Centers the camera on the entity at a zoom that fits it. */
  frameEntity(def: EntityDef): void {
    const r = drawnRect(def);
    const cw = Math.max(1, this.canvas.clientWidth);
    const ch = Math.max(1, this.canvas.clientHeight);
    const margin = ENTITY_TILE * 2;
    this.zoom = Math.max(1, Math.min(12, Math.floor(Math.min(cw / (r.w + margin), ch / (r.h + margin)) * 2) / 2));
    this.camX = 0;
    this.camY = r.y + r.h * 0.5;
    this.framedDef = def;
  }

  // --- Rendering ---

  private renderFrame(time: number): void {
    const st = this.getState();
    // Nothing to draw, or hidden (another Inspector tab, Inspector collapsed)
    if (!st || this.canvas.clientWidth === 0 || this.canvas.clientHeight === 0) return;
    const def = st.def;
    resizeCanvasToDisplay(this.canvas);
    if (this.framedDef !== def && this.canvas.clientWidth > 0) this.frameEntity(def);

    // Scene lighting (a point light is put above-right of the entity instead of at the scene's mouse position)
    const lt = this.batcher.lighting;
    Object.assign(lt, cloneLightingSettings(this.sceneBatcher.lighting));
    const rect = drawnRect(def);
    if (lt.mode === 'point') {
      lt.pointLightX = rect.w * 0.9;
      lt.pointLightY = ENTITY_TILE;
    }

    const b = this.batcher;
    b.begin();
    const bg = BACKGROUNDS[this.bg];
    this.submitGround(bg);
    this.submitEntity(st, rect, time);
    if (st.mode === 'light') this.submitLightMarkers(st, rect);
    else if (st.mode) this.submitGrid(st, rect);

    const dpr = window.devicePixelRatio || 1;
    const encoder = this.sceneBatcher.gpuDevice.createCommandEncoder({ label: 'entity-preview-frame' });
    b.renderFrame(encoder, this.context.getCurrentTexture().createView(), {
      screenW: this.canvas.width,
      screenH: this.canvas.height,
      cameraX: this.camX,
      cameraY: this.camY,
      zoom: this.zoom * dpr,
      time,
      pixelSnap: true,
      clearColor: { r: 0.1, g: 0.1, b: 0.11, a: 1 },
    });
    this.sceneBatcher.gpuDevice.queue.submit([encoder.finish()]);

    this.elInfo.textContent = `${this.zoom}×`;
    this.elMode.classList.toggle('hidden', !st.mode);
    if (st.mode) this.elMode.textContent = MODE_HINT[st.mode];
  }

  /** Ground under the whole view: one solid quad, or the background tile repeated over the visible area. */
  private submitGround(bg: PreviewBackground): void {
    if (!bg.tile) {
      const c = bg.color ?? [0.5, 0.5, 0.5];
      this.batcher.submit({
        texture: this.white, layer: 0, layerName: '0 · Preview ground',
        x: -GROUND_HALF, y: -GROUND_HALF, width: GROUND_HALF * 2, height: GROUND_HALF * 2,
        pivotX: 0, pivotY: 0, tint: [c[0], c[1], c[2], 1], uv: [0, 0, 1, 1],
      });
      return;
    }
    const tex = this.level.texFloor;
    const T = ENTITY_TILE;
    const ex = 0.02;
    const [tc, tr] = bg.tile;
    const uv: [number, number, number, number] = [
      (tc * T + ex) / tex.width, (tr * T + ex) / tex.height, ((tc + 1) * T - ex) / tex.width, ((tr + 1) * T - ex) / tex.height,
    ];
    const halfW = this.canvas.clientWidth / (2 * this.zoom) + T;
    const halfH = this.canvas.clientHeight / (2 * this.zoom) + T;
    const c0 = Math.floor((this.camX - halfW) / T);
    const c1 = Math.ceil((this.camX + halfW) / T);
    const r0 = Math.floor((this.camY - halfH) / T);
    const r1 = Math.ceil((this.camY + halfH) / T);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        this.batcher.submit({
          texture: tex, layer: 0, layerName: '0 · Preview ground',
          x: c * T, y: r * T, width: T, height: T, pivotX: 0, pivotY: 0, uv,
        });
      }
    }
  }

  private submitEntity(st: PreviewState, rect: { x: number; y: number; w: number; h: number }, time: number): void {
    const def = st.def;
    const tex = this.level.getEntityTexture(def);
    const fr = entityAnimFrameRect(def, st.anim, st.dir, st.frame);
    const ex = 0.02;
    let uv: [number, number, number, number] = [
      (fr.x + ex) / tex.width, (fr.y + ex) / tex.height,
      (fr.x + fr.w - ex) / tex.width, (fr.y + fr.h - ex) / tex.height,
    ];
    if (fr.mirror) uv = [uv[2], uv[1], uv[0], uv[3]];
    const shadow = getDirShadow(def, shadowEditDir(def, st.dir));
    // The shadow mask is authored at w x h tiles; scale its base to the drawn frame (as src/level.ts does)
    const baseScale = rect.h / (def.h * ENTITY_TILE);
    const span = shadowSpanXFromMask(shadow.cells, def.w, def.h);
    this.batcher.submit({
      texture: tex,
      layer: 3,
      layerName: '3 · Preview entity',
      castShadow: def.castShadow,
      receiveSpriteAo: def.receiveSpriteAo,
      unlit: def.unlit,
      upright: def.category !== 'decal',
      volumeShape: def.shadowShape,
      volumeDepth: shadow.depth,
      shadowBase: shadowBaseFromMask(shadow.cells, def.w, def.h) * baseScale,
      shadowSpanX: fr.mirror ? [1 - span[1], 1 - span[0]] : span,
      ySort: true,
      sortY: 0,
      x: 0,
      y: rect.y + rect.h,
      width: rect.w,
      height: rect.h,
      pivotX: 0.5,
      pivotY: 1,
      uv,
    });

    const nativeW = def.w * ENTITY_TILE;
    const nativeH = def.h * ENTITY_TILE;
    (def.lights ?? []).forEach((l, li) => {
      const placed = fr.mirror ? { ...l, x: nativeW - l.x } : l;
      const r = resolveEntityLight(placed, rect, nativeW, nativeH, time, li * 2.3);
      this.batcher.submitLight({
        mode: 'point', x: r.x, y: r.y, height: r.height, radius: l.radius,
        directColor: l.color, directIntensity: r.intensity,
        shadowColor: l.shadowColor, shadowIntensity: l.shadowIntensity, castShadow: l.castShadow, fogShadow: l.fogShadow,
      });
      if (l.glow) {
        const size = l.glowSize * (0.8 + 0.2 * r.pulse);
        this.batcher.submit({
          texture: this.level.texShadow, pipelineId: 'fx-additive', layer: 4, layerName: '4 · Light glow',
          x: r.sourceX, y: r.sourceY, width: size, height: size, pivotX: 0.5, pivotY: 0.5,
          tint: [l.color[0], l.color[1], l.color[2], Math.min(1, 0.35 + 0.65 * r.pulse)], uv: [0, 0, 1, 1],
        });
      }
    });
  }

  /** Overlay quad in world px (debug-rect pipeline, drawn on top). */
  private rect(x: number, y: number, w: number, h: number, tint: [number, number, number, number]): void {
    this.batcher.submit({
      texture: this.white, pipelineId: 'debug-rect', layer: 5, layerName: '5 · Preview overlay',
      x, y, width: w, height: h, pivotX: 0, pivotY: 0, tint, uv: [0, 0, 1, 1],
    });
  }

  private submitGrid(st: PreviewState, rect: { x: number; y: number; w: number; h: number }): void {
    const def = st.def;
    const gw = def.w * ENTITY_SUBDIV;
    const gh = def.h * ENTITY_SUBDIV;
    const cw = rect.w / gw;
    const ch = rect.h / gh;
    const mask = this.mask(st);
    const on = st.mode === 'collision' ? CELL_COLLISION : CELL_SHADOW;
    const flip = this.gridMirrored(st);
    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        if (mask[r * gw + (flip ? gw - 1 - c : c)]) this.rect(rect.x + c * cw, rect.y + r * ch, cw, ch, on);
      }
    }
    // Thin grid lines (a quad that thin is all border, so it is drawn opaque)
    const px = this.lineWidth();
    const line = BACKGROUNDS[this.bg].line;
    for (let c = 0; c <= gw; c++) this.rect(rect.x + c * cw - px * 0.5, rect.y, px, rect.h, line);
    for (let r = 0; r <= gh; r++) this.rect(rect.x, rect.y + r * ch - px * 0.5, rect.w, px, line);
  }

  private submitLightMarkers(st: PreviewState, rect: { x: number; y: number; w: number; h: number }): void {
    const def = st.def;
    const sx = rect.w / (def.w * ENTITY_TILE);
    const sy = rect.h / (def.h * ENTITY_TILE);
    const px = this.lineWidth();
    const mirror = entityAnimFrameRect(def, st.anim, st.dir, st.frame).mirror;
    const nativeW = def.w * ENTITY_TILE;
    (def.lights ?? []).forEach((l, li) => {
      const x = rect.x + (mirror ? nativeW - l.x : l.x) * sx;
      const y = rect.y + l.y * sy;
      const on = li === st.lightIndex;
      const s = (on ? 7 : 5) * px;
      this.rect(x - s / 2, y - s / 2, s, s, on ? LIGHT_ON : LIGHT_OFF);
      if (on && l.height > 0) {
        // Stem down to where the light sits on the ground
        const gy = y + l.height * LIGHT_Z_TO_Y;
        this.rect(x - px / 2, y, px, gy - y, [1.0, 0.7, 0.28, 0.6]);
        this.rect(x - 2 * px, gy - px / 2, 4 * px, px, [1.0, 0.7, 0.28, 0.8]);
      }
    });
  }

  /**
   * World width of a thin overlay line: 1.5 device px. With pixel snapping both edges of a quad are rounded
   * (round-half-to-even in WGSL), so a 1px quad can collapse to nothing; 1.5px always keeps 1-2px.
   */
  private lineWidth(): number {
    return 1.5 / (this.zoom * (window.devicePixelRatio || 1));
  }

  private mask(st: PreviewState): number[] {
    return st.mode === 'collision' ? st.def.collisionCells : getDirShadow(st.def, shadowEditDir(st.def, st.dir)).cells;
  }

  // --- Mouse ---

  private toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: this.camX + (clientX - r.left - r.width * 0.5) / this.zoom,
      y: this.camY + (clientY - r.top - r.height * 0.5) / this.zoom,
    };
  }

  /** Sub-tile cell index under the mouse, or -1. */
  private cellAt(st: PreviewState, clientX: number, clientY: number): number {
    const rect = drawnRect(st.def);
    const w = this.toWorld(clientX, clientY);
    const gw = st.def.w * ENTITY_SUBDIV;
    const gh = st.def.h * ENTITY_SUBDIV;
    const c = Math.floor(((w.x - rect.x) / rect.w) * gw);
    const r = Math.floor(((w.y - rect.y) / rect.h) * gh);
    if (c < 0 || c >= gw || r < 0 || r >= gh) return -1;
    return r * gw + (this.gridMirrored(st) ? gw - 1 - c : c);
  }

  /**
   * The mask being edited is mirrored on screen like the game draws it: the shadow footprint with the shown frame,
   * the collision only for static entities (directional ones share one unmirrored collision mask).
   */
  private gridMirrored(st: PreviewState): boolean {
    if (st.mode === 'collision') return isCollisionFlipped(st.def);
    return entityAnimFrameRect(st.def, st.anim, st.dir, st.frame).mirror;
  }

  private wireMouse(signal?: AbortSignal): void {
    const cv = this.canvas;
    cv.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const before = this.toWorld(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      this.zoom = Math.max(0.5, Math.min(24, Math.round(this.zoom * factor * 4) / 4));
      const after = this.toWorld(e.clientX, e.clientY);
      // Keep the point under the cursor fixed
      this.camX += before.x - after.x;
      this.camY += before.y - after.y;
    }, { passive: false, signal });
    cv.addEventListener('dblclick', () => {
      const st = this.getState();
      if (st && !st.mode) this.frameEntity(st.def);
    }, { signal });
    cv.addEventListener('mousedown', (e) => {
      const st = this.getState();
      if (!st) return;
      cv.focus({ preventScroll: true });
      if (e.button === 1 || (e.button === 0 && !st.mode)) {
        e.preventDefault();
        this.panning = { x: e.clientX, y: e.clientY };
        cv.style.cursor = 'grabbing';
        return;
      }
      if (st.mode === 'light') {
        if (e.button !== 0) return;
        e.preventDefault();
        this.placingLight = true;
        this.placeLight(st, e.clientX, e.clientY);
        return;
      }
      if (!st.mode) return;
      const idx = this.cellAt(st, e.clientX, e.clientY);
      if (idx < 0) return;
      e.preventDefault();
      this.painting = true;
      this.paintValue = e.button === 2 ? 0 : (this.mask(st)[idx] ? 0 : 1);
      this.paint(st, e.clientX, e.clientY);
    }, { signal });
    window.addEventListener('mousemove', (e) => {
      if (this.panning) {
        this.camX -= (e.clientX - this.panning.x) / this.zoom;
        this.camY -= (e.clientY - this.panning.y) / this.zoom;
        this.panning = { x: e.clientX, y: e.clientY };
        return;
      }
      const st = this.getState();
      if (!st) return;
      if (this.painting) this.paint(st, e.clientX, e.clientY);
      if (this.placingLight) this.placeLight(st, e.clientX, e.clientY);
      if (e.target === cv) cv.style.cursor = st.mode ? 'crosshair' : 'grab';
    }, { signal });
    window.addEventListener('mouseup', () => {
      if (this.panning) cv.style.cursor = '';
      this.panning = null;
      this.painting = false;
      this.placingLight = false;
    }, { signal });
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || !this.el.isConnected || !this.getState()?.mode) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      this.handlers.onDone();
    }, { signal });
  }

  private paint(st: PreviewState, clientX: number, clientY: number): void {
    if (st.mode !== 'collision' && st.mode !== 'shadow') return;
    const idx = this.cellAt(st, clientX, clientY);
    if (idx < 0 || this.mask(st)[idx] === this.paintValue) return;
    const def = st.def;
    let structural = false;
    if (st.mode === 'collision') {
      def.collisionCells[idx] = this.paintValue;
    } else {
      structural = !hasOwnDirShadow(def, st.dir);
      const cells = ownDirShadowCells(def, st.dir);
      cells[idx] = this.paintValue;
      setDirShadowDepth(def, st.dir, deriveShadowDepthFromMask(cells, def.w, def.h));
    }
    this.handlers.onEdit(st.mode, structural);
  }

  private placeLight(st: PreviewState, clientX: number, clientY: number): void {
    const def = st.def;
    const l = def.lights?.[st.lightIndex];
    if (!l) return;
    const rect = drawnRect(def);
    const w = this.toWorld(clientX, clientY);
    const nativeW = def.w * ENTITY_TILE;
    const nativeH = def.h * ENTITY_TILE;
    // Light positions are authored in w x h tile px from the sprite's top-left
    const mirror = entityAnimFrameRect(def, st.anim, st.dir, st.frame).mirror;
    const fx = ((w.x - rect.x) / rect.w) * nativeW;
    const x = Math.round(Math.max(-ENTITY_TILE * 2, Math.min(nativeW + ENTITY_TILE * 2, mirror ? nativeW - fx : fx)));
    const y = Math.round(Math.max(-ENTITY_TILE * 2, Math.min(nativeH + ENTITY_TILE * 2, ((w.y - rect.y) / rect.h) * nativeH)));
    if (x === l.x && y === l.y) return;
    l.x = x;
    l.y = y;
    this.handlers.onEdit('light', false);
  }
}
