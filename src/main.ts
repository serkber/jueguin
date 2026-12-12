import { initGpu, resizeCanvasToDisplay } from './gpu';
import { clearErrors, installGlobalErrorHandlers, reportError } from './errorOverlay';
import { Camera2D } from './camera';
import { SpriteBatcher } from './spriteBatcher';
import { VillageLevel, TILE } from './level';
import { DebugPanel } from './debugPanel';
import { BuildController } from './buildMode';
import { TextRenderer } from './textRenderer';
import { LocationTitle } from './locationTitle';
import batchShader from './batch.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import debugRectShader from './debug_rect.wgsl?raw';

declare global {
  interface Window {
    __jueguinCleanup?: () => void;
  }
}

async function main() {
  window.__jueguinCleanup?.();

  let disposed = false;
  let rafId = 0;
  const abortController = new AbortController();

  const cleanup = () => {
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    abortController.abort();
  };
  window.__jueguinCleanup = cleanup;
  if (import.meta.hot) {
    import.meta.hot.dispose(cleanup);
  }

  if (__DEBUG__) {
    clearErrors();
    installGlobalErrorHandlers(abortController.signal);
  }

  const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
  const hud = __DEBUG__ ? document.querySelector<HTMLDivElement>('#hud') : null;

  const gpu = await initGpu(canvas);
  if (disposed) return;

  const batcher = new SpriteBatcher(gpu.device, gpu.format);
  batcher.registerPipeline('sprite-alpha', 'batch.wgsl', batchShader, 'alpha', undefined, 'read-write');
  batcher.registerPipeline('shadow-cast', 'shadow_cast.wgsl', shadowCastShader, 'max', 'rgba8unorm', 'none');
  batcher.registerPipeline('shadow-blur', 'shadow_blur.wgsl', shadowBlurShader, 'replace', 'rgba8unorm', 'none');
  if (__DEBUG__) {
    batcher.registerPipeline('shadow-raw-preview', 'shadow_blur.wgsl', shadowBlurShader, 'replace', undefined, 'always');
    batcher.registerPipeline('debug-rect', 'debug_rect.wgsl', debugRectShader, 'alpha', undefined, 'always');
  }
  batcher.registerPipeline('fx-additive', 'fx_glow.wgsl', fxGlowShader, 'additive', undefined, 'read-only');

  const level = await VillageLevel.load(gpu.device);
  if (disposed) return;

  const camera = new Camera2D();
  camera.zoom = 3;
  camera.snapImmediate(level.player.x, level.player.y - 6);

  const debugPanel = __DEBUG__
    ? new DebugPanel(batcher, camera, level, abortController.signal)
    : null;

  const build = new BuildController(level, abortController.signal);

  // Screen-space text from the baked CutePixel atlas (Text Lab -> Bake). Missing atlas = no text, game still runs.
  let locationTitle: LocationTitle | null = null;
  try {
    const textRenderer = await TextRenderer.create(gpu.device, gpu.format, '/fonts/baked/cutepixel');
    locationTitle = new LocationTitle(textRenderer, 'Villa abandonada');
  } catch (err) {
    console.warn('[Text] Location title disabled:', err);
  }
  if (disposed) return;

  if (__DEBUG__ && import.meta.hot) {
    const wireHmr = (path: string, id: string, label: string) => {
      import.meta.hot!.accept(path, async (mod) => {
        if (!mod || disposed) return;
        await batcher.updatePipelineShaderAsync(id, mod.default as string);
        debugPanel?.loadPipelineIntoEditor(id);
        console.info(`[HMR] Reloaded ${label}`);
      });
    };
    wireHmr('./batch.wgsl?raw', 'sprite-alpha', 'batch.wgsl');
    wireHmr('./shadow_cast.wgsl?raw', 'shadow-cast', 'shadow_cast.wgsl');
    wireHmr('./shadow_blur.wgsl?raw', 'shadow-blur', 'shadow_blur.wgsl');
    wireHmr('./fx_glow.wgsl?raw', 'fx-additive', 'fx_glow.wgsl');
  }

  let last = performance.now();
  let elapsed = 0;

  function frame(now: number) {
    if (disposed) return;

    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;

    if (!debugPanel?.paused) {
      elapsed += dt;
      level.update(dt);
    }
    camera.update(level.player.x, level.player.y - 6, dt);

    resizeCanvasToDisplay(canvas);
    const dpr = window.devicePixelRatio || 1;
    const physicalZoom = camera.zoom * dpr;

    batcher.begin();
    level.render(batcher, elapsed);
    build.render(batcher);

    const encoder = gpu.device.createCommandEncoder({ label: 'frame' });
    const frameView = gpu.context.getCurrentTexture().createView();
    const stats = batcher.renderFrame(encoder, frameView, {
      screenW: canvas.width,
      screenH: canvas.height,
      cameraX: camera.x,
      cameraY: camera.y,
      zoom: physicalZoom,
      time: elapsed,
      pixelSnap: camera.pixelSnap,
      clearColor: { r: 0.11, g: 0.18, b: 0.13, a: 1 },
    });
    if (locationTitle) {
      locationTitle.update(dt);
      locationTitle.render(encoder, frameView, canvas.width, canvas.height, dpr);
      if (locationTitle.done) locationTitle = null;
    }
    gpu.device.queue.submit([encoder.finish()]);

    if (__DEBUG__ && debugPanel && hud) {
      debugPanel.update(dt, stats);
      const tileX = (level.player.x / TILE).toFixed(1);
      const tileY = (level.player.y / TILE).toFixed(1);
      const camMode = camera.followPlayer ? 'follow' : 'free (C: lock)';
      const passCount = stats.pass1Batches > 0 ? 3 : 1;
      hud.textContent =
        `WASD: move · Space: attack/destroy (place in build) · E: lift/throw · B: build · MMB: pan · Wheel: zoom · F1: inspector · F2: collisions\n` +
        `pos (${tileX}, ${tileY}) · cam ${camMode} · ${passCount}p / ${stats.executedDrawCalls} draws`;
      const colHud = debugPanel.collisionHudText();
      if (colHud) hud.textContent += `\n${colHud}`;
    }

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
  if (__DEBUG__) {
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    const hud = document.querySelector('#hud');
    if (hud) hud.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    reportError('Startup Error', msg);
  }
});
