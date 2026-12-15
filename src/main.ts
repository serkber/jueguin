import './projectBoot';
import { initGpu, resizeCanvasToDisplay } from './gpu';
import { installDockViewport } from './dockViewport';
import { clearErrors, installGlobalErrorHandlers, reportError } from './errorOverlay';
import { Camera2D } from './camera';
import { SpriteBatcher } from './spriteBatcher';
import { VillageLevel } from './level';
import { DebugPanel } from './debugPanel';
import { BuildController } from './buildMode';
import { Builder } from './actor';
import { TextRenderer } from './textRenderer';
import { LOCATION_TITLE_STYLE_ID, LocationTitle } from './locationTitle';
import { DEFAULT_TEXT_FONT, defaultTextStyle, loadTextStyles, type TextStyleDef } from './textStyles';
import { loadSequencesFile } from './sequences';
import { SequencePlayer } from './sequencePlayer';
import { loadVariablesFile, loadVariablesForEditor } from './variables';
import { loadSceneData, loadSceneIndex } from './scene';
import { SceneSession } from './sceneSession';
import { readViewState } from './editorDrafts';
import { initLightingPresets, sceneLightingSettings } from './lightingPresets';
import { mountTopbar } from './topbar';
import { GameFlow } from './gameFlow';
import { setBehaviourSceneOptions } from './behaviourInspector';
import batchShader from './batch.wgsl?raw';
import fxGlowShader from './fx_glow.wgsl?raw';
import fxSparkleShader from './fx_sparkle.wgsl?raw';
import shadowCastShader from './shadow_cast.wgsl?raw';
import shadowBlurShader from './shadow_blur.wgsl?raw';
import debugRectShader from './debug_rect.wgsl?raw';
import godraysShader from './godrays.wgsl?raw';
import godraySilhouetteShader from './godray_silhouette.wgsl?raw';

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

  installDockViewport();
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
  batcher.registerGodrays(godraysShader, godraySilhouetteShader);

  const [level, sceneIndex] = await Promise.all([VillageLevel.load(gpu.device), loadSceneIndex()]);
  if (disposed) return;
  const requestedScene = new URLSearchParams(location.search).get('scene');
  // Editor: with no ?scene=, the scene this browser tab had open last (coming back from another editor page)
  const lastScene = __DEBUG__ ? readViewState('scene') : null;
  const startSceneId = sceneIndex.find((s) => s.id === requestedScene)?.id
    ?? sceneIndex.find((s) => s.id === lastScene)?.id ?? sceneIndex[0].id;
  if (__DEBUG__) setBehaviourSceneOptions(sceneIndex.map((s) => ({ id: s.id, name: s.name })));

  const camera = new Camera2D();
  camera.zoom = 3;

  // Screen-space text styles (public/data/textStyles.json) + baked font atlas cache.
  // Missing atlas or styles = no title card, game still runs.
  const textRenderers = new Map<string, TextRenderer>();
  const textRendererPromises = new Map<string, Promise<TextRenderer | null>>();
  const ensureTextRenderer = (font: string): Promise<TextRenderer | null> => {
    let p = textRendererPromises.get(font);
    if (!p) {
      p = TextRenderer.create(gpu.device, gpu.format, `/fonts/baked/${font}`).then(
        (r) => {
          textRenderers.set(font, r);
          return r;
        },
        (err) => {
          console.warn(`[Text] Font atlas '${font}' unavailable:`, err);
          return null;
        },
      );
      textRendererPromises.set(font, p);
    }
    return p;
  };

  const fetchAllTextStyles = async (): Promise<TextStyleDef[]> => {
    try {
      return __DEBUG__
        ? await loadTextStyles('/__api/text-styles').catch(() => loadTextStyles())
        : await loadTextStyles();
    } catch (err) {
      console.warn('[Text] Failed to load textStyles.json:', err);
      return [];
    }
  };

  const fetchSequencesData = async () => {
    try {
      return __DEBUG__
        ? await loadSequencesFile('/__api/sequences').catch(() => loadSequencesFile())
        : await loadSequencesFile();
    } catch (err) {
      console.warn('[Sequences] Failed to load sequences.json:', err);
      return { version: 1 as const, sequences: [] };
    }
  };

  const fetchVariables = async () => {
    try {
      return __DEBUG__ ? await loadVariablesForEditor() : (await loadVariablesFile()).variables;
    } catch (err) {
      console.warn('[Variables] Failed to load variables.json:', err);
      return [];
    }
  };

  const [initialStyles, initialSequences, initialVariables] = await Promise.all([fetchAllTextStyles(), fetchSequencesData(), fetchVariables()]);
  level.variables.setDefs(initialVariables);
  let locationTitleStyle = initialStyles.find((s) => s.id === LOCATION_TITLE_STYLE_ID)
    ?? defaultTextStyle(LOCATION_TITLE_STYLE_ID, 'Location title');
  await ensureTextRenderer(locationTitleStyle.font || DEFAULT_TEXT_FONT);
  await ensureTextRenderer(DEFAULT_TEXT_FONT);
  if (disposed) return;

  const sequencePlayer = new SequencePlayer(
    gpu.device,
    gpu.format,
    canvas,
    (font) => textRenderers.get(font) ?? null,
    ensureTextRenderer,
    abortController.signal,
  );
  // Speakers are base entities with dialogue fields (EntityDef.dialogue), read live so Inspector edits show at once
  sequencePlayer.speakerOf = (id) => {
    const d = level.getEntityDef(id)?.dialogue;
    return d ? { id, name: d.name.trim(), portrait: d.portrait } : undefined;
  };
  sequencePlayer.setData(initialSequences, initialStyles);
  sequencePlayer.variables = level.variableStores;
  // Action nodes act on the current scene's instances, only when the sequence belongs to this scene (or to none)
  sequencePlayer.actions = {
    runAction: (dlg, node) => (dlg.scene && dlg.scene !== level.sceneId ? null : level.runSequenceAction(node)),
    isEntityDead: (dlg, uid) => (!dlg.scene || dlg.scene === level.sceneId) && level.isDead(uid),
  };

  const refreshSequenceAndTextData = async () => {
    const [freshStyles, freshSequences] = await Promise.all([fetchAllTextStyles(), fetchSequencesData()]);
    if (disposed) return freshStyles;
    sequencePlayer.setData(freshSequences, freshStyles);
    return freshStyles;
  };
  if (__DEBUG__) {
    window.addEventListener('focus', () => { void refreshSequenceAndTextData(); }, { signal: abortController.signal });
  }

  let locationTitle: LocationTitle | null = null;
  let titleGeneration = 0;
  // Give the game the keyboard when it starts playing, so the player moves without clicking the canvas first
  // (takes focus away from any Inspector input / scene picker, which make src/input.ts ignore keys).
  const focusGame = () => {
    window.focus();
    canvas.focus({ preventScroll: true });
  };
  const showLocationTitle = () => {
    const gen = ++titleGeneration;
    const text = level.sceneTitle || level.sceneName;
    const r = textRenderers.get(locationTitleStyle.font);
    locationTitle = r ? new LocationTitle(r, text, locationTitleStyle) : null;

    // In dev, re-read textStyles.json & sequences.json straight from disk on every Play / Reset so edits saved in
    // texts.html or sequences.html apply immediately without reloading the Scene editor tab.
    if (__DEBUG__) {
      void (async () => {
        const freshStyles = await refreshSequenceAndTextData();
        const freshStyle = freshStyles.find((s) => s.id === LOCATION_TITLE_STYLE_ID)
          ?? defaultTextStyle(LOCATION_TITLE_STYLE_ID, 'Location title');
        const freshRenderer = await ensureTextRenderer(freshStyle.font || DEFAULT_TEXT_FONT);
        if (disposed || gen !== titleGeneration || !freshRenderer) return;
        locationTitleStyle = freshStyle;
        if (locationTitle) locationTitle.setStyle(freshRenderer, freshStyle);
        else locationTitle = new LocationTitle(freshRenderer, text, freshStyle);
      })();
    }
  };

  // Dev: the page is the Scene editor (starts stopped, Play / Pause / Reset / Stop in the top bar).
  // Production: load the first scene and play right away.
  let session: SceneSession | null = null;
  // Scene travel, respawn, hearts HUD and music while the game plays (src/gameFlow.ts)
  const flow = new GameFlow(level, batcher, camera, {
    isPlaying: () => !session || session.simulating,
    onSceneEntered: () => {
      sequencePlayer.close();
      level.sequenceActive = false;
      level.sequenceSpeakerProp = null;
      focusGame();
      showLocationTitle();
    },
  }, abortController.signal);
  let debugPanel: DebugPanel | null = null;
  // Build mode needs a playing scene, no active sequence, and a player entity with the Builder behaviour
  const build = new BuildController(
    level,
    abortController.signal,
    () => (!session || session.simulating) && !level.sequenceActive && !!level.player?.get(Builder),
  );
  level.onStartSequence = (sequenceId) => {
    const started = sequencePlayer.start(sequenceId);
    level.sequenceLocksPlayer = started && sequencePlayer.locksPlayer;
    level.heldUids = new Set(sequencePlayer.heldEntities);
    if (started && level.sequenceLocksPlayer && build.active) build.setActive(false);
    return started;
  };

  // A scene's lighting is its preset's (the game reads lightingPresets.json too)
  await initLightingPresets();
  if (__DEBUG__) {
    const topbar = mountTopbar('scene');
    session = new SceneSession(level, batcher, camera, sceneIndex, topbar, {
      onPlayStarted: () => {
        sequencePlayer.close();
        level.variables.reset();
        level.sceneVariables.reset();
        level.sequenceActive = false;
        level.sequenceSpeakerProp = null;
        focusGame();
        showLocationTitle();
        flow.sceneStarted();
      },
      onPlayStopped: () => {
        flow.stop();
        titleGeneration++;
        build.setActive(false);
        sequencePlayer.close();
        level.variables.reset();
        level.sceneVariables.reset();
        level.sequenceActive = false;
        level.sequenceSpeakerProp = null;
        locationTitle = null;
      },
    }, abortController.signal);
    const s = session;
    debugPanel = new DebugPanel(batcher, camera, level, {
      onSceneEdited: () => s.markDirty(),
      isEditing: () => s.isEditing,
    }, abortController.signal);
    s.panel = debugPanel;
    await s.start(startSceneId);
  } else {
    const scene = await loadSceneData(startSceneId);
    level.loadScene(scene);
    Object.assign(batcher.lighting, sceneLightingSettings(scene.lighting));
    const pl = level.player;
    camera.snapImmediate(pl ? pl.x : level.worldWidth * 0.5, pl ? pl.y - 6 : level.worldHeight * 0.5);
    focusGame();
    showLocationTitle();
    flow.sceneStarted();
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
    import.meta.hot.accept('./godrays.wgsl?raw', (mod) => {
      if (!mod || disposed) return;
      batcher.registerGodrays(mod.default as string, godraySilhouetteShader);
      console.info('[HMR] Reloaded godrays.wgsl');
    });
  }

  let last = performance.now();
  let elapsed = 0;
  // Shader clock (god ray dust, glow pulse): keeps running while the editor is stopped, so effects animate at edit time
  let fxTime = 0;

  function frame(now: number) {
    if (disposed) return;

    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fxTime += dt;

    if (!session || session.simulating) {
      elapsed += dt;
      level.update(dt);
    }
    level.showTriggerMarkers = !!session && !session.simulating;
    flow.update();
    const player = level.player;
    if (player) camera.update(player.x, player.y - 6, dt);

    resizeCanvasToDisplay(canvas);
    const dpr = window.devicePixelRatio || 1;
    const physicalZoom = camera.zoom * dpr;

    batcher.begin();
    level.render(batcher, elapsed);
    build.render(batcher);
    if (__DEBUG__) {
      debugPanel?.entities.renderOverlay(batcher);
      debugPanel?.background.renderOverlay(batcher, camera.zoom);
    }

    const encoder = gpu.device.createCommandEncoder({ label: 'frame' });
    const frameView = gpu.context.getCurrentTexture().createView();
    const stats = batcher.renderFrame(encoder, frameView, {
      screenW: canvas.width,
      screenH: canvas.height,
      cameraX: camera.x,
      cameraY: camera.y,
      zoom: physicalZoom,
      time: fxTime,
      pixelSnap: camera.pixelSnap,
      clearColor: { r: 0.11, g: 0.18, b: 0.13, a: 1 },
    });
    if (locationTitle) {
      if (!session || session.simulating) locationTitle.update(dt);
      locationTitle.render(encoder, frameView, canvas.width, canvas.height, dpr);
      if (locationTitle.done) locationTitle = null;
    }
    if (sequencePlayer.active) {
      if (!session || session.simulating) sequencePlayer.update(dt);
      sequencePlayer.render(encoder, frameView, canvas.width, canvas.height, dpr);
    }
    if (level.sequenceActive && !sequencePlayer.active) {
      level.sequenceActive = false;
      level.sequenceSpeakerProp = null;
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
