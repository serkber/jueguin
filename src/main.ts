import { initGpu, resizeCanvasToDisplay } from './gpu';
import { clearErrors, installGlobalErrorHandlers, reportError } from './errorOverlay';
import { Camera2D } from './camera';
import { SpriteBatcher } from './spriteBatcher';
import { VillageLevel } from './level';
import { DebugPanel } from './debugPanel';
import { BuildController } from './buildMode';
import { Builder } from './actor';
import { TextRenderer } from './textRenderer';
import { LocationTitle } from './locationTitle';
import { loadSceneData, loadSceneIndex } from './scene';
import { SceneSession } from './sceneSession';
import { normalizeLightingSettings } from './lightingPresets';
import { mountTopbar } from './topbar';
import batchShader from './batch.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';
import fxSparkleShader from './fx_sparkle.wgsl?raw';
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
  batcher.registerPipeline('fx-sparkle', 'fx_sparkle.wgsl', fxSparkleShader, 'additive', undefined, 'read-only');

  const [level, sceneIndex] = await Promise.all([VillageLevel.load(gpu.device), loadSceneIndex()]);
  if (disposed) return;
  const requestedScene = new URLSearchParams(location.search).get('scene');
  const startSceneId = sceneIndex.find((s) => s.id === requestedScene)?.id ?? sceneIndex[0].id;

  const camera = new Camera2D();
  camera.zoom = 3;

  // Screen-space text from the baked CutePixel atlas (Text Lab -> Bake). Missing atlas = no text, game still runs.
  let textRenderer: TextRenderer | null = null;
  try {
    textRenderer = await TextRenderer.create(gpu.device, gpu.format, '/fonts/baked/cutepixel');
  } catch (err) {
    console.warn('[Text] Location title disabled:', err);
  }
  if (disposed) return;
  let locationTitle: LocationTitle | null = null;
  // Give the game the keyboard when it starts playing, so the player moves without clicking the canvas first
  // (takes focus away from any Inspector input / scene picker, which make src/input.ts ignore keys).
  const focusGame = () => {
    window.focus();
    canvas.focus({ preventScroll: true });
  };
  const showLocationTitle = () => {
    locationTitle = textRenderer ? new LocationTitle(textRenderer, level.sceneTitle || level.sceneName) : null;
  };

  // Dev: the page is the Scene editor (starts stopped, Play / Pause / Reset / Stop in the top bar).
  // Production: load the first scene and play right away.
  let session: SceneSession | null = null;
  let debugPanel: DebugPanel | null = null;
  // Build mode needs a playing scene and a player entity with the Builder behaviour
  const build = new BuildController(level, abortController.signal, () => (!session || session.simulating) && !!level.player?.get(Builder));

  if (__DEBUG__) {
    const topbar = mountTopbar('scene');
    session = new SceneSession(level, batcher, camera, sceneIndex, topbar, {
      onPlayStarted: () => {
        focusGame();
        showLocationTitle();
      },
      onPlayStopped: () => {
        build.setActive(false);
        locationTitle = null;
      },
    }, abortController.signal);
    const s = session;
    debugPanel = new DebugPanel(batcher, camera, level, {
      onSceneEdited: () => s.markDirty(),
      isEditing: () => s.isEditing,
    }, abortController.signal);
    s.panel = debugPanel;
    await s.open(startSceneId);
  } else {
    const scene = await loadSceneData(startSceneId);
    level.loadScene(scene);
    Object.assign(batcher.lighting, normalizeLightingSettings(scene.lighting?.settings));
    const pl = level.player;
    camera.snapImmediate(pl ? pl.x : level.worldWidth * 0.5, pl ? pl.y - 6 : level.worldHeight * 0.5);
    focusGame();
    showLocationTitle();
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
    wireHmr('./fx_sparkle.wgsl?raw', 'fx-sparkle', 'fx_sparkle.wgsl');
  }

  let last = performance.now();
  let elapsed = 0;

  function frame(now: number) {
    if (disposed) return;

    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;

    if (!session || session.simulating) {
      elapsed += dt;
      level.update(dt);
    }
    const player = level.player;
    if (player) camera.update(player.x, player.y - 6, dt);

    resizeCanvasToDisplay(canvas);
    const dpr = window.devicePixelRatio || 1;
    const physicalZoom = camera.zoom * dpr;

    batcher.begin();
    level.render(batcher, elapsed);
    build.render(batcher);
    if (__DEBUG__) debugPanel?.entities.renderOverlay(batcher);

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
      if (!session || session.simulating) locationTitle.update(dt);
      locationTitle.render(encoder, frameView, canvas.width, canvas.height, dpr);
      if (locationTitle.done) locationTitle = null;
    }
    gpu.device.queue.submit([encoder.finish()]);

    if (__DEBUG__ && debugPanel && hud) {
      debugPanel.update(dt, stats);
      // The HUD only shows the collision debug readout (F2); it's hidden while empty
      const colHud = debugPanel.collisionHudText();
      if (hud.textContent !== colHud) hud.textContent = colHud;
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
