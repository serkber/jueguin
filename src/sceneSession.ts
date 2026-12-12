// __DEBUG__-only Scene editor session: which scene is open, Unity-style Play / Pause / Reset / Stop, and explicit
// Save (Ctrl+S) / Discard of the scene file (public/data/scenes/<id>.json).
//
//   Edit (stopped): the world is frozen; select / move / add entities (the player is one of them), tune the lighting.
//   Play:  snapshots the scene, then runs it with the camera following the player (if the scene has one).
//   Pause: freezes the simulation while playing (rendering, camera and inspector keep working).
//   Reset: restarts the play session from the snapshot.
//   Stop:  restores the snapshot, so whatever happened (or was edited) while playing is reverted.
//
// Shortcuts: Ctrl+P play / stop, Ctrl+Shift+P pause, Ctrl+S save.

import type { Camera2D } from './camera';
import type { DebugPanel } from './debugPanel';
import type { VillageLevel } from './level';
import { normalizeLightingSettings, storableLightingSettings } from './lightingPresets';
import { cloneSceneData, loadSceneData, saveSceneData, type SceneData, type SceneIndexEntry } from './scene';
import type { SpriteBatcher } from './spriteBatcher';
import type { TopbarSlots } from './topbar';

export type SceneMode = 'edit' | 'play' | 'pause';

const TOOLBAR_CSS = `
#app-topbar .play-group { display: flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; background: #141417; }
#app-topbar .play-btn {
  width: 30px; height: 24px; padding: 0; display: flex; align-items: center; justify-content: center;
  font: 12px/1 ui-monospace, Consolas, monospace; color: #b4b4bd; background: transparent;
  border: 1px solid transparent; border-radius: 3px; cursor: pointer;
}
#app-topbar .play-btn:hover:not(:disabled) { color: #fff; background: #2a2a30; }
#app-topbar .play-btn:disabled { opacity: 0.35; cursor: default; }
#app-topbar .play-btn.on { color: #fff; background: #2f4a6b; border-color: rgba(120, 170, 255, 0.55); }
#app-topbar .play-btn.on.pause { background: #5a4a22; border-color: rgba(255, 200, 90, 0.55); }
#app-topbar .mode-label { font: 10.5px/1 ui-monospace, Consolas, monospace; color: #82828b; min-width: 120px; margin-left: 8px; }
#app-topbar .tb-btn, #app-topbar select {
  font: inherit; font-size: 11px; color: #e4e4e7; background: #1f1f23;
  border: 1px solid rgba(255,255,255,0.10); border-radius: 3px; padding: 3px 8px; cursor: pointer;
}
#app-topbar .tb-btn:hover:not(:disabled), #app-topbar select:hover { background: #28282d; border-color: rgba(255,255,255,0.18); }
#app-topbar .tb-btn:disabled { opacity: 0.4; cursor: default; }
#app-topbar .tb-btn.dirty { background: rgba(74, 185, 118, 0.24); border-color: rgba(96, 214, 142, 0.65); color: #d7ffe7; }
#app-topbar .save-pill { font: 11px ui-monospace, Consolas, monospace; color: #82828b; margin-right: 4px; white-space: nowrap; }
body[data-scene-mode="play"] #app-topbar { box-shadow: inset 0 -2px 0 rgba(90, 150, 255, 0.75); }
body[data-scene-mode="pause"] #app-topbar { box-shadow: inset 0 -2px 0 rgba(255, 190, 80, 0.75); }
`;

export interface SceneSessionHooks {
  /** Play started or restarted (show the location title, ...). */
  onPlayStarted: () => void;
  /** Leaving play mode (close build mode, ...). */
  onPlayStopped: () => void;
}

export class SceneSession {
  mode: SceneMode = 'edit';
  dirty = false;
  /** Set right after construction (the panel needs the session's hooks first). */
  panel: DebugPanel | null = null;

  private sceneId = '';
  private snapshot: SceneData | null = null;
  private dirtyBeforePlay = false;
  private editCamera = { x: 0, y: 0, follow: false };

  private elPlay!: HTMLButtonElement;
  private elPause!: HTMLButtonElement;
  private elReset!: HTMLButtonElement;
  private elStop!: HTMLButtonElement;
  private elMode!: HTMLElement;
  private elScene!: HTMLSelectElement;
  private elStatus!: HTMLElement;
  private elSave!: HTMLButtonElement;
  private elDiscard!: HTMLButtonElement;

  constructor(
    private readonly level: VillageLevel,
    private readonly batcher: SpriteBatcher,
    private readonly camera: Camera2D,
    private readonly scenes: SceneIndexEntry[],
    slots: TopbarSlots,
    private readonly hooks: SceneSessionHooks,
    signal: AbortSignal,
  ) {
    this.buildToolbar(slots);
    this.installShortcuts(signal);
    window.addEventListener('beforeunload', (e) => {
      if (this.dirty) e.preventDefault();
    }, { signal });
  }

  get isEditing(): boolean {
    return this.mode === 'edit';
  }

  /** Simulation runs only while playing. */
  get simulating(): boolean {
    return this.mode === 'play';
  }

  /** Loads a scene file from disk and opens it in edit mode. */
  async open(id: string): Promise<void> {
    const data = await loadSceneData(id);
    if (this.mode !== 'edit') this.hooks.onPlayStopped();
    this.sceneId = id;
    this.mode = 'edit';
    this.snapshot = null;
    this.apply(data);
    this.camera.followPlayer = false;
    const pl = this.level.player;
    this.camera.snapImmediate(pl ? pl.x : this.level.worldWidth * 0.5, pl ? pl.y - 6 : this.level.worldHeight * 0.5);
    this.panel?.setFollowPlayer(false);
    this.setDirty(false, 'Loaded');
    const url = new URL(location.href);
    url.searchParams.set('scene', id);
    history.replaceState(null, '', url);
    this.elScene.value = id;
    this.syncToolbar();
  }

  /** Something saved in the scene file was edited (ignored while playing: Stop reverts it). */
  markDirty(): void {
    if (this.mode !== 'edit' || this.dirty) return;
    this.setDirty(true);
  }

  /** Current scene as a scene file (world from the level, lighting from the batcher). */
  serialize(): SceneData {
    return {
      ...this.level.toSceneData(),
      lighting: {
        preset: this.panel?.presetId ?? 'default',
        settings: storableLightingSettings(this.batcher.lighting),
      },
    };
  }

  play(): void {
    if (this.mode === 'pause') {
      this.mode = 'play';
      this.syncToolbar();
      return;
    }
    if (this.mode === 'play') return;
    this.snapshot = cloneSceneData(this.serialize());
    this.dirtyBeforePlay = this.dirty;
    this.editCamera = { x: this.camera.x, y: this.camera.y, follow: this.camera.followPlayer };
    this.startPlaying();
  }

  togglePause(): void {
    if (this.mode === 'edit') return;
    this.mode = this.mode === 'play' ? 'pause' : 'play';
    this.syncToolbar();
  }

  reset(): void {
    if (this.mode === 'edit' || !this.snapshot) return;
    this.apply(this.snapshot);
    this.startPlaying();
  }

  stop(): void {
    if (this.mode === 'edit' || !this.snapshot) return;
    this.hooks.onPlayStopped();
    this.mode = 'edit';
    this.apply(this.snapshot);
    this.snapshot = null;
    this.camera.x = this.editCamera.x;
    this.camera.y = this.editCamera.y;
    this.panel?.setFollowPlayer(this.editCamera.follow);
    this.setDirty(this.dirtyBeforePlay);
    this.syncToolbar();
  }

  async save(): Promise<void> {
    if (this.mode !== 'edit') return;
    this.elStatus.textContent = 'Saving...';
    const res = await saveSceneData(this.serialize());
    if (res.ok) this.setDirty(false, `Saved ${this.sceneId}.json`);
    else this.elStatus.textContent = `Save failed: ${res.error ?? 'unknown'}`;
  }

  async discard(): Promise<void> {
    if (this.mode !== 'edit' || !this.dirty) return;
    if (!window.confirm('Discard unsaved scene changes and reload the scene file?')) return;
    await this.open(this.sceneId);
  }

  private startPlaying(): void {
    this.mode = 'play';
    const pl = this.level.player;
    if (pl) this.camera.snapImmediate(pl.x, pl.y - 6);
    this.panel?.setFollowPlayer(!!pl);
    this.syncToolbar();
    this.hooks.onPlayStarted();
  }

  /** Puts `data` into the level, the batcher lighting and the inspector. */
  private apply(data: SceneData): void {
    this.level.loadScene(data);
    const lt = this.batcher.lighting;
    const views = { showNormals: lt.showNormals, showRawMask: lt.showRawMask };
    Object.assign(lt, normalizeLightingSettings(data.lighting?.settings), views);
    this.panel?.setSceneLighting(data.lighting?.preset ?? 'default');
    this.panel?.entities.onSceneReloaded();
  }

  private setDirty(dirty: boolean, msg?: string): void {
    this.dirty = dirty;
    this.elSave.classList.toggle('dirty', dirty);
    this.elStatus.textContent = msg ?? (dirty ? 'Unsaved *' : 'Saved');
    this.syncToolbar();
  }

  private syncToolbar(): void {
    const m = this.mode;
    document.body.dataset.sceneMode = m;
    this.elPlay.classList.toggle('on', m !== 'edit');
    this.elPlay.title = m === 'edit' ? 'Play (Ctrl+P)' : 'Stop (Ctrl+P)';
    this.elPause.classList.toggle('on', m === 'pause');
    this.elPause.disabled = m === 'edit';
    this.elReset.disabled = m === 'edit';
    this.elStop.disabled = m === 'edit';
    this.elMode.textContent = m === 'edit' ? 'Editing' : m === 'play' ? 'Playing · edits revert' : 'Paused · edits revert';
    this.elSave.disabled = m !== 'edit';
    this.elDiscard.disabled = m !== 'edit' || !this.dirty;
    this.elScene.disabled = m !== 'edit';
  }

  private buildToolbar(slots: TopbarSlots): void {
    if (!document.getElementById('scene-toolbar-style')) {
      const style = document.createElement('style');
      style.id = 'scene-toolbar-style';
      style.textContent = TOOLBAR_CSS;
      document.head.appendChild(style);
    }
    slots.center.innerHTML = `
      <div class="play-group">
        <button id="sc-play" class="play-btn" title="Play (Ctrl+P)">&#9654;</button>
        <button id="sc-pause" class="play-btn pause" title="Pause (Ctrl+Shift+P)">&#10074;&#10074;</button>
        <button id="sc-reset" class="play-btn" title="Reset: restart from the scene's initial state">&#8635;</button>
        <button id="sc-stop" class="play-btn" title="Stop: back to editing, reverting play-mode changes">&#9632;</button>
      </div>
      <span id="sc-mode" class="mode-label"></span>`;
    slots.right.innerHTML = `
      <select id="sc-scene" title="Open scene">
        ${this.scenes.map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}
      </select>
      <span id="sc-status" class="save-pill">Saved</span>
      <button id="sc-save" class="tb-btn" title="Save to public/data/scenes/<scene>.json (Ctrl+S)">Save</button>
      <button id="sc-discard" class="tb-btn" title="Discard unsaved changes and reload the scene file" disabled>Discard</button>`;

    const q = <T extends HTMLElement>(id: string) => slots.root.querySelector<T>(`#${id}`)!;
    this.elPlay = q('sc-play');
    this.elPause = q('sc-pause');
    this.elReset = q('sc-reset');
    this.elStop = q('sc-stop');
    this.elMode = q('sc-mode');
    this.elScene = q('sc-scene');
    this.elStatus = q('sc-status');
    this.elSave = q('sc-save');
    this.elDiscard = q('sc-discard');

    // Unity-style: Play toggles between playing and stopped
    this.elPlay.addEventListener('click', () => (this.mode === 'edit' ? this.play() : this.stop()));
    this.elPause.addEventListener('click', () => this.togglePause());
    this.elReset.addEventListener('click', () => this.reset());
    this.elStop.addEventListener('click', () => this.stop());
    this.elSave.addEventListener('click', () => { void this.save(); });
    this.elDiscard.addEventListener('click', () => { void this.discard(); });
    this.elScene.addEventListener('change', () => {
      const next = this.elScene.value;
      if (this.dirty && !window.confirm('The current scene has unsaved changes. Switch anyway and lose them?')) {
        this.elScene.value = this.sceneId;
        return;
      }
      this.open(next).catch((err) => {
        console.error(err);
        this.elStatus.textContent = `Load failed: ${err instanceof Error ? err.message : String(err)}`;
        this.elScene.value = this.sceneId;
      });
    });
    // Buttons shouldn't keep keyboard focus (Space would press them again while playing)
    for (const b of [this.elPlay, this.elPause, this.elReset, this.elStop, this.elSave, this.elDiscard]) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }
  }

  private installShortcuts(signal: AbortSignal): void {
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.code === 'KeyS') {
        e.preventDefault();
        void this.save();
      } else if (e.code === 'KeyP') {
        e.preventDefault();
        if (e.shiftKey) this.togglePause();
        else if (this.mode === 'edit') this.play();
        else this.stop();
      }
    }, { signal });
  }
}
