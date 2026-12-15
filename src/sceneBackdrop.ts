// __DEBUG__ Sequence editor backdrop: the sequence's scene drawn behind the node graph (like Blender's compositor
// backdrop), with the game's own renderer and the scene's lighting, and its own camera (independent of the graph's
// pan / zoom). Used to pick entities and tiles for action nodes and to show what a selected node does, and to
// simulate a sequence: `simulating` runs the scene like the game (VillageLevel.update) and `afterRender` lets the
// editor draw the game's own dialogue box on top; resetScene() puts the scene back as it was loaded.

import batchShader from './batch.wgsl?raw';
import debugRectShader from './debug_rect.wgsl?raw';
import godraysShader from './godrays.wgsl?raw';
import godraySilhouetteShader from './godray_silhouette.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';
import fxSparkleShader from './fx_sparkle.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import { initGpu, resizeCanvasToDisplay, type Gpu } from './gpu';
import { TILE, VillageLevel, type PlacedProp } from './level';
import { initLightingPresets, sceneLightingSettings } from './lightingPresets';
import { cloneSceneData, loadSceneData, type SceneData } from './scene';
import { SpriteBatcher } from './spriteBatcher';

export type Tint = [number, number, number, number];

/** Overlay drawing in world px (debug_rect.wgsl: translucent fill + 1px border). */
export interface BackdropDraw {
  rect(x: number, y: number, w: number, h: number, tint: Tint): void;
  /** Dotted line (small squares every few px). */
  dots(x0: number, y0: number, x1: number, y1: number, tint: Tint): void;
  /** Current zoom (CSS px per world px), to keep marks a constant size on screen. */
  zoom: number;
}

export interface BackdropEntity {
  uid: string;
  name: string;
  /** Bottom-center (feet) world position. */
  x: number;
  y: number;
  /** Drawn sprite rect (world px). */
  rect: { x: number; y: number; w: number; h: number };
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 12;

export class SceneBackdrop {
  private gpu: Gpu | null = null;
  private batcher: SpriteBatcher | null = null;
  private level: VillageLevel | null = null;
  private sceneId = '';
  private loadToken = 0;
  private rafId = 0;
  private elapsed = 0;
  private last = 0;
  /** Camera: world point at the canvas center, and CSS px per world px. */
  private camX = 0;
  private camY = 0;
  private zoomCss = 2;
  /** Re-fit the camera when the next scene finishes loading. */
  private fitPending = true;
  /** The scene as loaded (resetScene() goes back to it). */
  private sceneData: SceneData | null = null;

  /** Run the scene's simulation every frame (sequence simulation). */
  simulating = false;
  /** Called every frame before drawing, with the frame time (s). */
  onFrame: ((dt: number) => void) | null = null;
  /** Called every frame after the scene is drawn, to draw more (the dialogue box) into the same frame. */
  afterRender: ((encoder: GPUCommandEncoder, view: GPUTextureView, w: number, h: number, dpr: number) => void) | null = null;

  /** Called every frame to draw markers over the scene. */
  overlay: ((d: BackdropDraw) => void) | null = null;
  /** Called after a scene finished loading (or was cleared). */
  onSceneChanged: (() => void) | null = null;
  /** Rect (CSS px, relative to the canvas) left free by the docks, for fitting the scene. */
  /** Part of the canvas left uncovered by floating UI (client px); the whole canvas when null. The canvas itself
   *  already fills the area the docks leave free (class `dock-viewport`, src/dockViewport.ts). */
  getFreeRect: (() => { left: number; top: number; width: number; height: number }) | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {}

  get loaded(): boolean {
    return this.level !== null && this.sceneId !== '' && this.loadedSceneId === this.sceneId;
  }

  /** Scene the level holds (the level also exists with none, see runtime()). */
  private loadedSceneId = '';

  get currentSceneId(): string {
    return this.sceneId;
  }

  get zoom(): number {
    return this.zoomCss;
  }

  /** Shows scene `id` ('' hides the backdrop). */
  async setScene(id: string): Promise<void> {
    if (id === this.sceneId && (this.loadedSceneId === id || !id)) return;
    const token = ++this.loadToken;
    this.sceneId = id;
    if (!id) {
      this.stop();
      this.canvas.classList.add('hidden');
      this.onSceneChanged?.();
      return;
    }
    await this.runtime();
    const [scene] = await Promise.all([loadSceneData(id), initLightingPresets()]);
    if (token !== this.loadToken) return;
    this.sceneData = cloneSceneData(scene);
    this.level!.loadScene(scene);
    this.loadedSceneId = id;
    Object.assign(this.batcher!.lighting, sceneLightingSettings(scene.lighting));
    this.canvas.classList.remove('hidden');
    this.fitPending = true;
    this.start();
    this.onSceneChanged?.();
  }

  private runtimeLoad: Promise<{ level: VillageLevel; batcher: SpriteBatcher }> | null = null;

  /**
   * The GPU device, batcher and VillageLevel (with every base entity definition), created once whether a scene is
   * shown or not: the Sequence editor edits base entities in them (Participants).
   */
  runtime(): Promise<{ level: VillageLevel; batcher: SpriteBatcher }> {
    this.runtimeLoad ??= (async () => {
      this.gpu = await initGpu(this.canvas);
      const b = new SpriteBatcher(this.gpu.device, this.gpu.format);
      b.registerPipeline('sprite-alpha', 'batch.wgsl', batchShader, 'alpha', undefined, 'read-write');
      b.registerPipeline('shadow-cast', 'shadow_cast.wgsl', shadowCastShader, 'max', 'rgba8unorm', 'none');
      b.registerPipeline('shadow-blur', 'shadow_blur.wgsl', shadowBlurShader, 'replace', 'rgba8unorm', 'none');
      b.registerPipeline('debug-rect', 'debug_rect.wgsl', debugRectShader, 'alpha', undefined, 'always');
      b.registerPipeline('fx-additive', 'fx_glow.wgsl', fxGlowShader, 'additive', undefined, 'read-only');
      b.registerPipeline('fx-sparkle', 'fx_sparkle.wgsl', fxSparkleShader, 'additive', undefined, 'read-only');
      b.registerGodrays(godraysShader, godraySilhouetteShader);
      this.batcher = b;
      this.level = await VillageLevel.load(this.gpu.device);
      return { level: this.level, batcher: b };
    })();
    return this.runtimeLoad;
  }

  /** The shown scene's runtime (null until one loaded). */
  get world(): VillageLevel | null {
    return this.loaded ? this.level : null;
  }

  get gpuDevice(): GPUDevice | null {
    return this.gpu?.device ?? null;
  }

  get gpuFormat(): GPUTextureFormat | null {
    return this.gpu?.format ?? null;
  }

  /** Puts the scene back exactly as it was loaded (after a simulation). */
  resetScene(): void {
    if (this.level && this.sceneData) this.level.loadScene(cloneSceneData(this.sceneData));
  }

  // --- Camera ---

  /** Frames the whole scene in the free part of the stage. */
  fit(): void {
    const lv = this.level;
    const rect = this.canvas.getBoundingClientRect();
    if (!lv || rect.width < 2) return;
    const freeClient = this.getFreeRect?.() ?? rect;
    const free = {
      left: freeClient.left - rect.left,
      top: freeClient.top - rect.top,
      width: Math.max(80, freeClient.width),
      height: Math.max(80, freeClient.height),
    };
    const pad = 24;
    this.zoomCss = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM,
      Math.min((free.width - pad * 2) / lv.worldWidth, (free.height - pad * 2) / lv.worldHeight)));
    const fcx = free.left + free.width / 2;
    const fcy = free.top + free.height / 2;
    this.camX = lv.worldWidth / 2 - (fcx - rect.width / 2) / this.zoomCss;
    this.camY = lv.worldHeight / 2 - (fcy - rect.height / 2) / this.zoomCss;
    this.fitPending = false;
  }

  pan(dxCss: number, dyCss: number): void {
    this.camX -= dxCss / this.zoomCss;
    this.camY -= dyCss / this.zoomCss;
  }

  /** Zooms by `factor` keeping the world point under (clientX, clientY) in place. */
  zoomAt(clientX: number, clientY: number, factor: number): void {
    const before = this.clientToWorld(clientX, clientY);
    this.zoomCss = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoomCss * factor));
    const after = this.clientToWorld(clientX, clientY);
    this.camX += before.x - after.x;
    this.camY += before.y - after.y;
  }

  clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: this.camX + (clientX - r.left - r.width / 2) / this.zoomCss,
      y: this.camY + (clientY - r.top - r.height / 2) / this.zoomCss,
    };
  }

  // --- Scene queries ---

  get worldSize(): { w: number; h: number } | null {
    return this.level ? { w: this.level.worldWidth, h: this.level.worldHeight } : null;
  }

  private describe(p: PlacedProp): BackdropEntity {
    const s = p.stamp.sprite;
    const w = s ? s.frameW : p.stamp.w * TILE;
    const h = s ? s.frameH : p.stamp.h * TILE;
    return {
      uid: p.uid,
      name: p.stamp.name || p.baseId,
      x: p.x,
      y: p.y,
      rect: { x: p.x - w / 2, y: p.y + (s?.footOffset ?? 0) - h, w, h },
    };
  }

  /** The instance with uid `uid` in the shown scene. */
  entity(uid: string): BackdropEntity | null {
    const p = this.level?.findPropByUid(uid);
    return p ? this.describe(p) : null;
  }

  /** Every instance of the shown scene. */
  entities(): BackdropEntity[] {
    return this.level ? this.level.placedProps.map((p) => this.describe(p)) : [];
  }

  /** The front-most instance under a world point. */
  entityAt(x: number, y: number): BackdropEntity | null {
    const p = this.level?.pickPropAt(x, y);
    return p ? this.describe(p) : null;
  }

  // --- Frame loop ---

  private start(): void {
    if (this.rafId) return;
    this.last = performance.now();
    const frame = (now: number) => {
      this.rafId = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.elapsed += dt;
      this.onFrame?.(dt);
      if (this.simulating) this.level?.update(dt);
      this.render();
    };
    this.rafId = requestAnimationFrame(frame);
  }

  private stop(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  private render(): void {
    const gpu = this.gpu;
    const b = this.batcher;
    const lv = this.level;
    if (!gpu || !b || !lv || !this.sceneId) return;
    resizeCanvasToDisplay(this.canvas);
    if (this.fitPending) this.fit();
    const dpr = window.devicePixelRatio || 1;

    b.begin();
    lv.render(b, this.elapsed);
    if (this.overlay) {
      const submit = (x: number, y: number, w: number, h: number, tint: Tint) => b.submit({
        texture: lv.texShadow,
        pipelineId: 'debug-rect',
        layer: 5,
        layerName: '5 · Sequence backdrop overlay',
        x, y, width: w, height: h,
        pivotX: 0,
        pivotY: 0,
        tint,
        uv: [0, 0, 1, 1],
      });
      const zoom = this.zoomCss;
      this.overlay({
        zoom,
        rect: submit,
        dots: (x0, y0, x1, y1, tint) => {
          const len = Math.hypot(x1 - x0, y1 - y0);
          const step = 7 / zoom;
          const size = 3 / zoom;
          for (let d = 0; d <= len; d += step) {
            const k = len > 0 ? d / len : 0;
            submit(x0 + (x1 - x0) * k - size / 2, y0 + (y1 - y0) * k - size / 2, size, size, tint);
          }
        },
      });
    }
    const encoder = gpu.device.createCommandEncoder({ label: 'sequence-backdrop' });
    const view = gpu.context.getCurrentTexture().createView();
    b.renderFrame(encoder, view, {
      screenW: this.canvas.width,
      screenH: this.canvas.height,
      cameraX: this.camX,
      cameraY: this.camY,
      zoom: this.zoomCss * dpr,
      time: this.elapsed,
      pixelSnap: false,
      clearColor: { r: 0.055, g: 0.055, b: 0.063, a: 1 },
    });
    this.afterRender?.(encoder, view, this.canvas.width, this.canvas.height, dpr);
    gpu.device.queue.submit([encoder.finish()]);
  }
}
