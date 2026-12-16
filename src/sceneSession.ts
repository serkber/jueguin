// __DEBUG__-only Scene editor session: which scene is open, Unity-style Play / Pause / Reset / Stop, and three
// separate explicit saves, each with its own button that turns green while it has unsaved edits:
//   - Scene (top bar Save / Ctrl+S, Discard): the scene file (public/data/scenes/<id>.json, which only names its
//     lighting preset) and the global variables of the Variables tab, Global (public/data/variables.json).
//   - Base entities (`[data-save-entities]` buttons: Entity browser, base entity Inspector): public/data/entities.json.
//     Unsaved base edits stay across scene switches and Discard (they are assets, not part of the scene).
//   - Lighting preset (Inspector → Lighting → Preset → Save): the scene's lighting lives in its preset
//     (public/data/lightingPresets.json); editing it marks the preset, not the scene, as unsaved.
//
//   Edit (stopped): the world is frozen; select / move / add entities (the player is one of them), tune the lighting.
//   Play:  snapshots the scene, then runs it with the camera following the player (if the scene has one).
//   Pause: freezes the simulation while playing (rendering, camera and inspector keep working).
//   Reset: restarts the play session from the snapshot.
//   Stop:  restores the snapshot, so whatever happened (or was edited) in the scene while playing is reverted.
//          Base entity edits made while playing are kept (they are assets, not game state).
//
// Undo / redo (edit mode only) keeps whole snapshots of the scene, its lighting and the base entities (src/undoHistory.ts). Every
// edit already reports itself through markDirty(); the session turns a burst of those into one step once the edit
// is finished: when the mouse button is released (viewport drags, sliders, painting) or after a short quiet time
// (typing, colour pickers, buttons).
//
// Scene dropdown (top bar, src/sceneDialogs.ts): Create New Scene asks for a name and a size, writes a new scene file
// (grass-filled, same lighting and ground tileset as the open scene, the player in the middle) and index.json, then
// opens it. A scene's pencil asks for its name and size: the name is renamed on disk right away (index.json + the
// file's `name`), so it is not part of undo / dirty tracking; a new size is an ordinary scene edit. Its trash can
// deletes the file and its index entry after a confirmation.
//
// Unsaved changes are never dropped by moving around: switching scenes (picker, Create New Scene) keeps the open
// scene's changes as its draft (` *` in the picker, back when it is opened again; base entity and variable edits
// carry on; unsaved preset edits too while the next scene uses the same preset), and going to another editor page or
// reloading keeps them all, preset edits included (src/editorDrafts.ts). Discard drops the open scene's and the
// global variables' changes; base entity and preset edits are kept.
//
// Shortcuts: Ctrl+P play / stop, Ctrl+Shift+P pause, Ctrl+S save, Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo.

import type { Camera2D } from './camera';
import type { DebugPanel } from './debugPanel';
import {
  applyEntitiesDraft,
  installDraftGuard,
  readDraft,
  writeDraft,
  writeEntitiesDraft,
  writeViewState,
} from './editorDrafts';
import {
  cloneEntity,
  ENTITY_TILE,
  entityBaseline,
  loadEntitiesAsync,
  mergeEntityDefs,
  PLAYER_ENTITY_ID,
  saveEntitiesToDisk,
  type EntityDef,
} from './entities';
import { loadTerrainSet, resizeSceneData, TerrainCorners } from './groundTerrain';
import type { VillageLevel } from './level';
import { cloneLightingSettings, lightingKey, sceneLightingSettings, storableLightingSettings } from './lightingPresets';
import {
  cloneSceneData,
  loadSceneData,
  renameSceneOnDisk,
  deleteSceneOnDisk,
  saveSceneData,
  saveSceneIndex,
  SCENE_VERSION,
  sceneIdFromName,
  type SceneData,
  type SceneIndexEntry,
} from './scene';
import type { LightingSettings, SpriteBatcher } from './spriteBatcher';
import { askSceneSize, ScenePicker } from './sceneDialogs';
import { setTopbarDirty, type TopbarSlots } from './topbar';
import { UndoHistory, isTextEditing } from './undoHistory';
import { loadVariablesForEditor, saveVariablesFile, type VariableDef } from './variables';

export type SceneMode = 'edit' | 'play' | 'pause';

/** One undo step: the scene, its lighting and the base entities, their comparison keys, and the selected instance (index). */
interface HistoryEntry {
  data: SceneData;
  /** The scene's lighting (its preset's values, unsaved preset edits included). */
  lighting: LightingSettings;
  lightingKey: string;
  entities: EntityDef[];
  /** Declared global variables (public/data/variables.json, Variables tab, Global). */
  variables: VariableDef[];
  sceneKey: string;
  entitiesKey: string;
  variablesKey: string;
  sel: number;
}

/** This page's draft (src/editorDrafts.ts); the base entities have their own, shared with the Sequence editor. */
interface SceneDraft {
  version: 1;
  /** Unsaved scenes by id. */
  scenes: Record<string, SceneData>;
  /** Declared global variables, when changed. */
  variables?: VariableDef[];
  /** Unsaved edits of a lighting preset (restored when the scene opened on load uses that preset). */
  preset?: { id: string; settings: Partial<LightingSettings> };
}

function sameState(a: HistoryEntry, b: HistoryEntry): boolean {
  return a.sceneKey === b.sceneKey && a.lightingKey === b.lightingKey && a.entitiesKey === b.entitiesKey
    && a.variablesKey === b.variablesKey;
}

/** Quiet time after the last edit before it becomes an undo step (when no mouse button is held). */
const COMMIT_DELAY_MS = 400;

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
body[data-scene-mode="play"] #app-topbar { box-shadow: inset 0 -2px 0 rgba(90, 150, 255, 0.75); }
body[data-scene-mode="pause"] #app-topbar { box-shadow: inset 0 -2px 0 rgba(255, 190, 80, 0.75); }
`;

export interface SceneSessionHooks {
  /** Play started or restarted (show the location title, ...). */
  onPlayStarted: () => void;
  /** Leaving play mode (close build mode, ...). */
  onPlayStopped: () => void;
}

/** Green look of the entity / preset Save buttons while they have unsaved edits (body classes set by the session). */
const DIRTY_BUTTONS_CSS = `
body.entities-dirty [data-save-entities], body.preset-dirty #lt-preset-save {
  background: rgba(74, 185, 118, 0.24); border-color: rgba(96, 214, 142, 0.65); color: #d7ffe7;
}
`;

export class SceneSession {
  mode: SceneMode = 'edit';
  /** The scene file (or the global variables) has unsaved edits: the top bar Save is green. */
  dirty = false;
  /** entities.json has unsaved edits. */
  entitiesDirty = false;
  /**
   * The preset's dirty state when the drafts were last brought up to date. Not `body.preset-dirty`: the panel turns
   * that off itself right after its preset Save, which would leave the stale preset edits in the draft.
   */
  private draftPresetDirty = false;
  /** Set right after construction (the panel needs the session's hooks first). */
  panel: DebugPanel | null = null;

  private sceneId = '';
  private snapshot: { data: SceneData; lighting: LightingSettings } | null = null;
  private editCamera = { x: 0, y: 0, follow: false };

  private history: UndoHistory<HistoryEntry> | null = null;
  /** Comparison keys of the scene file and entities.json as they are on disk (dirty = the current state differs). */
  private savedSceneKey = '';
  private savedEntitiesKey = '';
  /** Each base entity as loaded / last saved: Save keeps other pages' edits to the rest (mergeEntityDefs). */
  private entitiesBaseline = new Map<string, string>();
  private savedVariablesKey = '';
  /** Unsaved changes of scenes other than the open one, by id (kept when switching scenes). */
  private readonly sceneDrafts = new Map<string, SceneData>();
  private commitTimer = 0;
  /** An edit happened since the last undo step. */
  private commitPending = false;
  private pointerHeld = false;
  /** requestAnimationFrame id of a pending dirty-state refresh (0 = none). */
  private dirtyFrame = 0;
  /** Unsaved preset edits from this tab's draft, applied by the first open() if its scene uses that preset. */
  private presetDraft: SceneDraft['preset'] | null = null;
  /** Index of the selected instance, as of the last selection change (the selection an edit started from). */
  private liveSel = -1;
  private selectionWatched = false;

  private elPlay!: HTMLButtonElement;
  private elPause!: HTMLButtonElement;
  private elReset!: HTMLButtonElement;
  private elStop!: HTMLButtonElement;
  private elMode!: HTMLElement;
  private picker!: ScenePicker;
  private elStatus!: HTMLElement;
  private elSave!: HTMLButtonElement;
  private elDiscard!: HTMLButtonElement;
  private elUndo!: HTMLButtonElement;
  private elRedo!: HTMLButtonElement;

  constructor(
    private readonly level: VillageLevel,
    private readonly batcher: SpriteBatcher,
    private readonly camera: Camera2D,
    private readonly scenes: SceneIndexEntry[],
    slots: TopbarSlots,
    private readonly hooks: SceneSessionHooks,
    signal: AbortSignal,
  ) {
    this.buildToolbar(slots, signal);
    this.installShortcuts(signal);
    // Base entities saved by another page (the Sequence editor edits participants) are picked up on focus
    window.addEventListener('focus', () => { void this.refreshEntitiesFromDisk(); }, { signal });
    // Unsaved changes are kept for the other editor pages and reloads of this tab (src/editorDrafts.ts)
    installDraftGuard({ isDirty: () => this.anyUnsaved(), store: () => this.storeDraft(), signal });
    // Entity Save buttons live in several docks (and are rebuilt with them): one delegated listener
    document.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-save-entities]')) void this.saveEntities();
    }, { signal });
    document.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-save-entities]')) e.preventDefault();
    }, { signal });
    // HMR re-runs main.ts: the new session picks up the drafts
    signal.addEventListener('abort', () => { this.storeDraft(); });
    // Edits made while a mouse button is held (drags, sliders) become one undo step on release
    window.addEventListener('pointerdown', () => { this.pointerHeld = true; }, { capture: true, signal });
    const release = () => {
      this.pointerHeld = false;
      // Let the release's own 'change' events land first
      if (this.commitPending) this.scheduleCommit(0);
    };
    window.addEventListener('pointerup', release, { capture: true, signal });
    window.addEventListener('pointercancel', release, { capture: true, signal });
    window.addEventListener('blur', release, { signal });
    signal.addEventListener('abort', () => {
      window.clearTimeout(this.commitTimer);
      cancelAnimationFrame(this.dirtyFrame);
    });
  }

  get isEditing(): boolean {
    return this.mode === 'edit';
  }

  /** Simulation runs only while playing. */
  get simulating(): boolean {
    return this.mode === 'play';
  }

  /** Unsaved edits of the scene's lighting preset (Inspector → Lighting → Preset → Save turns green). */
  get presetDirty(): boolean {
    return this.panel?.presetDirty() ?? false;
  }

  /** Anything unsaved on this page: scene / variables, base entities, the preset, other scenes' drafts. */
  private anyUnsaved(): boolean {
    return this.dirty || this.entitiesDirty || this.presetDirty || this.sceneDrafts.size > 0;
  }

  /**
   * First open on page load: takes the base entities and variables the level loaded from disk as saved, then puts back
   * what this browser tab left unsaved (src/editorDrafts.ts: other scenes, base entities, variables) and opens `id`.
   */
  async start(id: string): Promise<void> {
    this.markSharedSaved();
    const draft = readDraft<SceneDraft>('scene');
    for (const [sid, data] of Object.entries(draft?.scenes ?? {})) this.sceneDrafts.set(sid, data);
    const entities = applyEntitiesDraft(this.level.getEntityDefs());
    if (entities) this.level.replaceEntityDefs(entities);
    if (Array.isArray(draft?.variables)) this.level.variables.setDefs(draft.variables);
    this.presetDraft = draft?.preset ?? null;
    await this.open(id);
    this.presetDraft = null;
  }

  /**
   * Opens a scene in edit mode: its file from disk, plus its unsaved draft when it has one (left by a scene switch or
   * another visit to this page; undo goes back to the file). Base entities and variables stay as they are. The
   * lighting comes from the scene's preset, except when that preset has unsaved edits (the one open, or this tab's
   * draft on load): those are kept.
   */
  async open(id: string): Promise<void> {
    const data = await loadSceneData(id);
    const draft = this.sceneDrafts.get(id);
    const presetId = (draft ?? data).lighting?.preset ?? 'default';
    // Before the first scene opens, the lighting is still the code defaults: not preset edits to keep
    const keepLighting = this.history && this.presetDirty && presetId === this.panel?.presetId
      ? cloneLightingSettings(this.batcher.lighting)
      : this.presetDraft?.id === presetId
        ? cloneLightingSettings({ ...sceneLightingSettings({ preset: presetId }), ...this.presetDraft.settings } as LightingSettings)
        : undefined;
    if (this.mode !== 'edit') this.hooks.onPlayStopped();
    this.sceneId = id;
    this.mode = 'edit';
    this.snapshot = null;
    this.level.variables.reset();
    this.apply(data, keepLighting);
    this.watchSelection();
    this.cancelCommit();
    const entry = this.captureEntry();
    this.history = new UndoHistory(entry);
    this.savedSceneKey = entry.sceneKey;
    if (draft) {
      this.sceneDrafts.delete(id);
      this.apply(cloneSceneData(draft), keepLighting);
      // Renamed on disk right away, never part of a draft
      this.level.sceneName = data.name;
      const restored = this.captureEntry();
      if (!sameState(restored, entry)) this.history.push(restored);
    }
    this.panel?.variables.refresh();
    this.camera.followPlayer = false;
    const pl = this.level.player;
    this.camera.snapImmediate(pl ? pl.x : this.level.worldWidth * 0.5, pl ? pl.y - 6 : this.level.worldHeight * 0.5);
    this.panel?.setFollowPlayer(false);
    this.refreshDirty(this.history.present);
    if (this.anyUnsaved()) this.elStatus.textContent = `Restored · ${this.elStatus.textContent}`;
    else this.elStatus.textContent = 'Loaded';
    const url = new URL(location.href);
    url.searchParams.set('scene', id);
    history.replaceState(null, '', url);
    writeViewState('scene', id);
    this.syncSceneOptions();
    this.syncToolbar();
  }

  /** Base entities and variables as they are in the level now are the ones on disk. */
  private markSharedSaved(): void {
    this.savedEntitiesKey = this.entitiesKey();
    this.entitiesBaseline = entityBaseline(this.level.getEntityDefs());
    this.savedVariablesKey = this.variablesKey();
  }

  /**
   * Switches to another scene, keeping the open one's unsaved changes as its draft. Unsaved preset edits stay when the
   * next scene uses the same preset; otherwise they would be lost, so that asks first (false = stayed).
   */
  private async switchScene(id: string): Promise<boolean> {
    const prev = this.sceneId;
    if (this.presetDirty) {
      const next = this.sceneDrafts.get(id) ?? await loadSceneData(id);
      if ((next.lighting?.preset ?? 'default') !== this.panel?.presetId
        && !window.confirm(`The lighting preset "${this.panel?.presetName()}" has unsaved edits. Switch scene and lose them?`)) {
        return false;
      }
    }
    this.stashScene();
    try {
      await this.open(id);
    } catch (err) {
      // open() failed before replacing anything: the scene stays open with its changes
      this.sceneDrafts.delete(prev);
      throw err;
    }
    return true;
  }

  /** The open scene's unsaved changes become its draft (it is about to be replaced by another scene). */
  private stashScene(): void {
    if (this.mode !== 'edit' || !this.history) return;
    this.flushCommit();
    const data = this.history.present.data;
    if (this.sceneKey(data) !== this.savedSceneKey) this.sceneDrafts.set(this.sceneId, cloneSceneData(data));
  }

  /**
   * Writes this page's drafts (src/editorDrafts.ts): unsaved scenes (the open one as it is in edit mode; while playing,
   * as it was when Play started) and variables, and the shared base entity draft. False if they couldn't be stored.
   */
  storeDraft(): boolean {
    // Not loaded yet: the drafts on storage are still to be restored
    if (!this.history) return true;
    const current = this.mode === 'edit' ? cloneSceneData(this.serialize()) : this.snapshot?.data ?? null;
    const scenes: Record<string, SceneData> = Object.fromEntries(this.sceneDrafts);
    if (current && this.sceneKey(current) !== this.savedSceneKey) scenes[this.sceneId] = current;
    const variablesDirty = this.variablesKey() !== this.savedVariablesKey;
    // Preset edits (as they are now, also while playing: Stop doesn't revert them)
    const preset = this.presetDirty && this.panel
      ? { id: this.panel.presetId, settings: storableLightingSettings(this.batcher.lighting) }
      : null;
    const scene: SceneDraft | null = Object.keys(scenes).length > 0 || variablesDirty || preset
      ? {
        version: 1,
        scenes,
        ...(variablesDirty ? { variables: this.level.variables.defs } : {}),
        ...(preset ? { preset } : {}),
      }
      : null;
    const okScene = writeDraft('scene', scene);
    const okEntities = writeEntitiesDraft(this.entitiesKey() !== this.savedEntitiesKey, this.level.getEntityDefs(), this.entitiesBaseline);
    return okScene && okEntities;
  }

  /**
   * Something saved in the scene file, entities.json, variables.json or the lighting preset was edited. Ignored while
   * playing: Stop reverts scene edits and turns kept base entity edits into an undo step.
   */
  markDirty(): void {
    if (this.mode !== 'edit') return;
    // Which Save turns green is worked out once per frame (sliders fire many edits)
    if (!this.dirtyFrame) {
      this.dirtyFrame = requestAnimationFrame(() => {
        this.dirtyFrame = 0;
        if (this.mode === 'edit') this.refreshDirty();
      });
    }
    if (!this.commitPending) {
      // First edit of a new step: the state being left had the selection the edit started from
      this.commitPending = true;
      if (this.history) this.history.present.sel = this.liveSel;
      this.syncToolbar();
    }
    this.scheduleCommit(COMMIT_DELAY_MS);
  }

  /** Steps back to the previous undo step (edit mode only). */
  undo(): void {
    if (this.mode !== 'edit' || !this.history) return;
    this.flushCommit();
    const entry = this.history.undo();
    if (entry) this.applyHistoryEntry(entry, 'Undo');
  }

  /** Re-applies the step undone last (edit mode only). */
  redo(): void {
    if (this.mode !== 'edit' || !this.history) return;
    this.flushCommit();
    const entry = this.history.redo();
    if (entry) this.applyHistoryEntry(entry, 'Redo');
  }

  /** Current scene as a scene file (world from the level; the lighting is only the name of its preset). */
  serialize(): SceneData {
    return {
      ...this.level.toSceneData(),
      lighting: { preset: this.panel?.presetId ?? 'default' },
    };
  }

  play(): void {
    if (this.mode === 'pause') {
      this.mode = 'play';
      this.syncToolbar();
      return;
    }
    if (this.mode === 'play') return;
    this.flushCommit();
    this.snapshot = { data: cloneSceneData(this.serialize()), lighting: cloneLightingSettings(this.batcher.lighting) };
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
    this.apply(this.snapshot.data, this.snapshot.lighting);
    this.startPlaying();
  }

  stop(): void {
    if (this.mode === 'edit' || !this.snapshot) return;
    this.hooks.onPlayStopped();
    this.mode = 'edit';
    this.apply(this.snapshot.data, this.snapshot.lighting);
    this.snapshot = null;
    this.camera.x = this.editCamera.x;
    this.camera.y = this.editCamera.y;
    this.panel?.setFollowPlayer(this.editCamera.follow);
    // Base entity edits made while playing are kept: they become one undo step
    if (this.history) {
      const entry = this.captureEntry();
      if (!sameState(entry, this.history.present)) this.history.push(entry);
      this.refreshDirty(entry);
    }
    this.syncToolbar();
  }

  async save(): Promise<void> {
    if (this.mode !== 'edit') return;
    this.flushCommit();
    // Bad variable names (Variables tab) would be dropped on load: nothing is written until they're fixed
    const bad = this.panel?.variables.problem();
    if (bad) {
      this.elStatus.textContent = `Not saved: ${bad}`;
      return;
    }
    this.elStatus.textContent = 'Saving...';
    const entry = this.captureEntry();
    const saved: string[] = [];
    if (entry.variablesKey !== this.savedVariablesKey) {
      const res = await saveVariablesFile(entry.variables);
      if (!res.ok) {
        this.elStatus.textContent = `Save failed (variables.json): ${res.error ?? 'unknown'}`;
        return;
      }
      this.savedVariablesKey = entry.variablesKey;
      saved.push('variables.json');
    }
    const res = await saveSceneData(entry.data);
    if (!res.ok) {
      this.refreshDirty(undefined, `Save failed (${this.sceneId}.json): ${res.error ?? 'unknown'}`);
      return;
    }
    this.savedSceneKey = entry.sceneKey;
    saved.unshift(`${this.sceneId}.json`);
    this.refreshDirty(undefined, `Saved ${saved.join(' + ')}`);
  }

  /** Writes the base entities to public/data/entities.json (the entity Save buttons). */
  async saveEntities(): Promise<void> {
    if (this.mode !== 'edit') {
      this.elStatus.textContent = 'Stop playing to save the entities';
      return;
    }
    this.flushCommit();
    if (this.entitiesKey() === this.savedEntitiesKey) {
      this.refreshDirty(undefined, 'Entities: nothing to save');
      return;
    }
    this.elStatus.textContent = 'Saving entities...';
    // Entities this page didn't change are written as they are on disk (the Sequence editor may have saved them)
    const merged = mergeEntityDefs(this.level.getEntityDefs(), this.entitiesBaseline, await loadEntitiesAsync());
    const res = await saveEntitiesToDisk(merged);
    if (!res.ok) {
      this.refreshDirty(undefined, `Save failed (entities.json): ${res.error ?? 'unknown'}`);
      return;
    }
    this.level.replaceEntityDefs(merged.map(cloneEntity));
    this.entitiesBaseline = entityBaseline(merged);
    this.savedEntitiesKey = this.entitiesKey();
    // Defs keep their objects (updated in place): refresh what shows them
    this.panel?.entities.changed();
    this.panel?.entities.render();
    this.refreshDirty(undefined, 'Saved entities.json');
  }

  /**
   * Takes entities.json as it is on disk when this page has no unsaved base entity edits (another page saved it). Every
   * undo step takes the new definitions too, so undo / redo keep acting on the scene only.
   */
  private async refreshEntitiesFromDisk(): Promise<void> {
    if (this.mode !== 'edit' || !this.history || this.entitiesKey() !== this.savedEntitiesKey) return;
    const fresh = await loadEntitiesAsync().catch(() => null);
    if (!fresh || this.mode !== 'edit' || this.entitiesKey() !== this.savedEntitiesKey) return;
    if (this.entitiesKey(fresh) === this.savedEntitiesKey) return;
    this.level.replaceEntityDefs(fresh);
    this.entitiesBaseline = entityBaseline(fresh);
    this.savedEntitiesKey = this.entitiesKey();
    const entities = this.level.getEntityDefs().map(cloneEntity);
    const entitiesKey = this.entitiesKey(entities);
    this.history.map((e) => ({ ...e, entities: entities.map(cloneEntity), entitiesKey }));
    this.panel?.entities.changed();
    this.panel?.entities.render();
  }

  /** Discard: reloads the scene file and the global variables (base entity and lighting preset edits are kept). */
  async discard(): Promise<void> {
    if (this.mode !== 'edit' || !this.dirty) return;
    if (!window.confirm('Discard unsaved scene changes (and global variable edits) and reload the scene from disk?\nUnsaved base entity and lighting preset edits are kept.')) return;
    const variables = this.variablesKey() !== this.savedVariablesKey ? await loadVariablesForEditor() : null;
    if (variables) this.level.variables.setDefs(variables);
    this.savedVariablesKey = this.variablesKey();
    await this.open(this.sceneId);
  }

  /** Create New Scene: asks for a name and a size (dialog), writes the scene file + index.json, then opens it. */
  async createScene(): Promise<void> {
    if (this.mode !== 'edit') return;
    const answer = await askSceneSize({
      title: 'Create New Scene',
      name: 'New Scene',
      cols: this.level.mapCols,
      rows: this.level.mapRows,
      okLabel: 'Create',
    });
    if (!answer || this.mode !== 'edit') return;
    const { name, cols, rows } = answer;
    const id = sceneIdFromName(name, this.scenes.map((s) => s.id));

    // Ground: the open scene's tileset, filled with grass (or its first terrain) through the terrain set
    const current = this.serialize();
    const tileset = current.ground.tileset;
    const set = await loadTerrainSet(tileset).catch(() => null);
    const terrainId = set ? (set.get('grass')?.id ?? set.terrains[0]?.id ?? '') : '';
    const fallbackTile = current.ground.tiles[0]?.[0] ?? 0;
    const tiles = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) =>
      set && terrainId ? set.fillTile(terrainId, c, r) : fallbackTile));
    let terrain: SceneData['ground']['terrain'];
    if (set && terrainId) {
      const corners = new TerrainCorners(cols, rows);
      corners.ids.fill(terrainId);
      terrain = corners.serialize();
    }
    const data: SceneData = {
      version: SCENE_VERSION,
      id,
      name,
      title: name,
      size: { cols, rows },
      lighting: cloneSceneData(current).lighting,
      ground: { tileset, tilesetColumns: current.ground.tilesetColumns, tiles, ...(terrain ? { terrain } : {}) },
      decos: [],
      entities: this.level.getEntityDef(PLAYER_ENTITY_ID)
        ? [{ entity: PLAYER_ENTITY_ID, x: Math.round(cols * 8), y: Math.round(rows * 8) }]
        : [],
    };

    this.elStatus.textContent = 'Creating scene...';
    const saved = await saveSceneData(data);
    if (!saved.ok) {
      this.elStatus.textContent = `Create failed (${id}.json): ${saved.error ?? 'unknown'}`;
      return;
    }
    const list = [...this.scenes, { id, name }];
    const indexed = await saveSceneIndex(list);
    if (!indexed.ok) {
      this.elStatus.textContent = `Create failed (index.json): ${indexed.error ?? 'unknown'}`;
      return;
    }
    this.scenes.push({ id, name });
    this.syncSceneOptions();
    // The old scene's unsaved edits stay as its draft; base entity and variable edits carry on
    // Same preset as the open scene: its unsaved edits carry on too
    await this.switchScene(id);
    this.elStatus.textContent = `Created ${id}.json`;
  }

  /**
   * The scene picker's pencil: asks for a new name and size (dialog), opening the scene first if it isn't the open
   * one. The name is renamed on disk right away (index.json and the scene file's name, not part of undo); a new size
   * is a scene edit (undo, Save), see resizeSceneData().
   */
  async editScene(id: string): Promise<void> {
    if (this.mode !== 'edit') return;
    if (id !== this.sceneId && !(await this.switchScene(id))) return;
    const entry = this.scenes.find((s) => s.id === id);
    const oldName = entry?.name ?? this.level.sceneName;
    const answer = await askSceneSize({
      title: 'Edit Scene',
      name: oldName,
      cols: this.level.mapCols,
      rows: this.level.mapRows,
      okLabel: 'Apply',
      note: 'The name is saved right away. A new size keeps the top-left corner and is a scene edit (Undo, Save).',
    });
    if (!answer || this.mode !== 'edit' || this.sceneId !== id) return;
    const done: string[] = [];
    if (answer.name !== oldName) {
      const res = await renameSceneOnDisk(id, answer.name);
      if (!res.ok) {
        this.elStatus.textContent = `Rename failed: ${res.error ?? 'unknown'}`;
        return;
      }
      if (entry) entry.name = answer.name;
      else this.scenes.push({ id, name: answer.name });
      this.level.sceneName = answer.name;
      done.push(`renamed to "${answer.name}"`);
    }
    if (answer.cols !== this.level.mapCols || answer.rows !== this.level.mapRows) {
      const data = this.serialize();
      const set = await loadTerrainSet(data.ground.tileset).catch(() => null);
      if (this.mode !== 'edit' || this.sceneId !== id) return;
      const resized = resizeSceneData(data, answer.cols, answer.rows, set, ENTITY_TILE);
      // Same scene, same lighting (unsaved preset edits stay)
      this.apply(resized, cloneLightingSettings(this.batcher.lighting));
      this.markDirty();
      this.flushCommit();
      done.push(`resized to ${answer.cols}×${answer.rows}`);
    }
    this.syncSceneOptions();
    if (done.length) this.elStatus.textContent = `Scene ${done.join(', ')}`;
  }

  /**
   * The scene picker's trash can: after a confirmation, deletes the scene's file and its index.json entry right away
   * (no undo) and drops its unsaved changes; deleting the open scene opens the first remaining one. The last scene
   * can't be deleted.
   */
  async deleteScene(id: string): Promise<void> {
    if (this.mode !== 'edit') return;
    const rest = this.scenes.filter((s) => s.id !== id);
    if (rest.length === 0) {
      this.elStatus.textContent = 'The last scene can\'t be deleted';
      return;
    }
    const name = this.scenes.find((s) => s.id === id)?.name ?? id;
    if (!window.confirm(`Delete the scene "${name}" (public/data/scenes/${id}.json)?\n\nThe file is deleted from disk right away and this can't be undone. Scene exits and sequences that point at it will stop working.`)) return;
    const res = await deleteSceneOnDisk(id);
    if (!res.ok) {
      this.elStatus.textContent = `Delete failed: ${res.error ?? 'unknown'}`;
      return;
    }
    this.scenes.splice(0, this.scenes.length, ...rest);
    this.sceneDrafts.delete(id);
    // Not stashed: the deleted scene's unsaved changes go with it
    if (id === this.sceneId) await this.open(rest[0].id);
    this.syncSceneOptions();
    this.storeDraft();
    this.elStatus.textContent = `Deleted ${id}.json`;
  }

  /** Scenes with unsaved changes (the open one, or kept as drafts) end with ` *` in the scene picker. */
  private syncSceneOptions(): void {
    this.picker.set(this.scenes.map((s) => ({
      id: s.id,
      name: s.name,
      unsaved: s.id === this.sceneId ? this.sceneUnsaved() : this.sceneDrafts.has(s.id),
    })), this.sceneId);
  }

  /** The open scene differs from its file (base entities and variables aside). */
  private sceneUnsaved(): boolean {
    return !!this.history && this.history.present.sceneKey !== this.savedSceneKey;
  }

  private startPlaying(): void {
    this.mode = 'play';
    const pl = this.level.player;
    if (pl) this.camera.snapImmediate(pl.x, pl.y - 6);
    this.panel?.setFollowPlayer(!!pl);
    this.syncToolbar();
    this.hooks.onPlayStarted();
  }

  /**
   * Puts `data` into the level, the lighting into the batcher and both into the inspector. `lighting` = these exact
   * values (undo, Stop, kept preset edits); otherwise the values of the scene's preset.
   */
  private apply(data: SceneData, lighting?: LightingSettings): void {
    this.level.loadScene(data);
    const lt = this.batcher.lighting;
    const views = { showNormals: lt.showNormals, showRawMask: lt.showRawMask };
    Object.assign(lt, cloneLightingSettings(lighting ?? sceneLightingSettings(data.lighting)), views);
    this.panel?.setSceneLighting(data.lighting?.preset ?? 'default');
    this.panel?.entities.onSceneReloaded();
    this.panel?.background.onSceneReloaded();
  }

  // --- Undo / redo ---

  /** Index (in the level's instance list) of the selected instance, or -1. */
  private selectedIndex(): number {
    const prop = this.panel?.entities.selectedProp;
    return prop ? this.level.getProps().indexOf(prop) : -1;
  }

  /** Tracks the selection so a step can remember what was selected when its edit started. */
  private watchSelection(): void {
    if (this.selectionWatched || !this.panel) return;
    this.selectionWatched = true;
    this.panel.entities.onChange(() => { this.liveSel = this.selectedIndex(); });
  }

  /** Comparison key of a scene file (the lighting in it is only the preset's name). */
  private sceneKey(data: SceneData): string {
    // The name is renamed on disk right away (the scene picker's pencil): not an edit to save or undo
    return JSON.stringify({ ...data, name: '' });
  }

  /** Comparison key of the base entities, as entities.json would get them. */
  private entitiesKey(defs: readonly EntityDef[] = this.level.getEntityDefs()): string {
    return JSON.stringify(defs);
  }

  /** Comparison key of the declared variables, as variables.json would get them. */
  private variablesKey(defs: readonly VariableDef[] = this.level.variables.defs): string {
    return JSON.stringify(defs);
  }

  private captureEntry(): HistoryEntry {
    const data = cloneSceneData(this.serialize());
    const entities = this.level.getEntityDefs().map(cloneEntity);
    const variables = this.level.variables.defs.map((v) => ({ ...v }));
    const lighting = cloneLightingSettings(this.batcher.lighting);
    return {
      data,
      lighting,
      lightingKey: lightingKey(lighting),
      entities,
      variables,
      sceneKey: this.sceneKey(data),
      entitiesKey: this.entitiesKey(entities),
      variablesKey: this.variablesKey(variables),
      sel: this.selectedIndex(),
    };
  }

  /** The scene file or the global variables differ from disk (the top bar Save). */
  private isSceneDirty(entry: HistoryEntry): boolean {
    return entry.sceneKey !== this.savedSceneKey || entry.variablesKey !== this.savedVariablesKey;
  }

  /**
   * Works out which Saves have unsaved edits and shows it: the top bar Save + status (scene / variables), the
   * entity Save buttons (`body.entities-dirty`), the preset Save (`body.preset-dirty`, through the panel), the scene
   * picker and top bar markers. Stores the drafts when something changed or a step was committed (`entry` given).
   */
  private refreshDirty(entry?: HistoryEntry, msg?: string): void {
    const sceneDirty = entry
      ? this.isSceneDirty(entry)
      : this.sceneKey(this.serialize()) !== this.savedSceneKey || this.variablesKey() !== this.savedVariablesKey;
    const entitiesDirty = (entry?.entitiesKey ?? this.entitiesKey()) !== this.savedEntitiesKey;
    const presetDirty = this.presetDirty;
    const changed = sceneDirty !== this.dirty || entitiesDirty !== this.entitiesDirty
      || presetDirty !== this.draftPresetDirty;
    this.dirty = sceneDirty;
    this.draftPresetDirty = presetDirty;
    this.entitiesDirty = entitiesDirty;
    this.elSave.classList.toggle('dirty', sceneDirty);
    document.body.classList.toggle('entities-dirty', entitiesDirty);
    this.panel?.syncPresetDirty();
    const pending = [
      ...(sceneDirty ? ['scene'] : []),
      ...(entitiesDirty ? ['entities'] : []),
      ...(presetDirty ? ['preset'] : []),
    ];
    this.elStatus.textContent = msg ?? (pending.length ? `Unsaved: ${pending.join(', ')}` : 'Saved');
    this.syncToolbar();
    this.syncSceneOptions();
    // Other scenes' drafts keep the page marked unsaved in the top bar
    setTopbarDirty(this.anyUnsaved());
    if (changed || entry || msg) this.storeDraft();
  }

  private scheduleCommit(delayMs: number): void {
    window.clearTimeout(this.commitTimer);
    this.commitTimer = window.setTimeout(() => {
      // Still dragging / sliding: the release schedules the commit
      if (this.pointerHeld) return;
      this.commitEdit();
    }, delayMs);
  }

  private cancelCommit(): void {
    window.clearTimeout(this.commitTimer);
    this.commitPending = false;
  }

  /** Turns a pending edit into an undo step right away (before undo / play / save). */
  private flushCommit(): void {
    if (this.commitPending) this.commitEdit();
  }

  private commitEdit(): void {
    window.clearTimeout(this.commitTimer);
    if (!this.commitPending) return;
    this.commitPending = false;
    if (this.mode !== 'edit' || !this.history) return;
    const entry = this.captureEntry();
    // Edited and set back by hand (or a no-op edit): no new step
    if (!sameState(entry, this.history.present)) this.history.push(entry);
    this.refreshDirty(entry);
  }

  private applyHistoryEntry(entry: HistoryEntry, verb: string): void {
    const lt = this.batcher.lighting;
    const point = { x: lt.pointLightX, y: lt.pointLightY };
    const name = this.level.sceneName;
    // Bases first: the scene's instances resolve their base entity by id
    this.level.replaceEntityDefs(entry.entities.map(cloneEntity));
    this.level.variables.setDefs(entry.variables);
    this.panel?.variables.refresh();
    this.apply(cloneSceneData(entry.data), entry.lighting);
    lt.pointLightX = point.x;
    lt.pointLightY = point.y;
    this.level.sceneName = name;
    // A base entity being edited stays in the Inspector (it was updated in place)
    const inspector = this.panel?.entities;
    if (inspector && !inspector.selectedBase) {
      const prop = entry.sel >= 0 ? this.level.getProps()[entry.sel] : undefined;
      this.panel!.keepTabWhile(() => inspector.select(prop ? { kind: 'prop', prop } : null));
    }
    this.refreshDirty(entry);
    this.elStatus.textContent = `${verb} · ${this.elStatus.textContent}`;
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
    this.elMode.textContent = m === 'edit' ? 'Editing' : m === 'play' ? 'Playing · scene edits revert' : 'Paused · scene edits revert';
    this.elSave.disabled = m !== 'edit';
    this.elDiscard.disabled = m !== 'edit' || !this.dirty;
    this.picker.setDisabled(m !== 'edit');
    const h = this.history;
    // A pending edit is undoable too (undo() commits it first)
    this.elUndo.disabled = m !== 'edit' || !h || (!h.canUndo && !this.commitPending);
    this.elRedo.disabled = m !== 'edit' || !h || !h.canRedo || this.commitPending;
    this.elUndo.title = `Undo (Ctrl+Z)${h ? ` · ${h.undoCount + (this.commitPending ? 1 : 0)} steps` : ''}`;
    this.elRedo.title = `Redo (Ctrl+Y / Ctrl+Shift+Z)${h ? ` · ${h.redoCount} steps` : ''}`;
  }

  private buildToolbar(slots: TopbarSlots, signal: AbortSignal): void {
    if (!document.getElementById('scene-toolbar-style')) {
      const style = document.createElement('style');
      style.id = 'scene-toolbar-style';
      style.textContent = TOOLBAR_CSS + DIRTY_BUTTONS_CSS;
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
      <span id="sc-scene"></span>
      <button id="sc-undo" class="tb-btn" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
      <button id="sc-redo" class="tb-btn" title="Redo (Ctrl+Y / Ctrl+Shift+Z)" disabled>&#8631;</button>
      <span id="sc-status" class="save-pill">Saved</span>
      <button id="sc-save" class="tb-btn" title="Save the scene (public/data/scenes/<scene>.json) and the global variables (public/data/variables.json) (Ctrl+S). Base entities and the lighting preset have their own Save buttons">Save</button>
      <button id="sc-discard" class="tb-btn" title="Discard unsaved scene changes and reload the scene from disk (base entity and lighting preset edits are kept)" disabled>Discard</button>`;

    const q = <T extends HTMLElement>(id: string) => slots.root.querySelector<T>(`#${id}`)!;
    this.elPlay = q('sc-play');
    this.elPause = q('sc-pause');
    this.elReset = q('sc-reset');
    this.elStop = q('sc-stop');
    this.elMode = q('sc-mode');
    this.elStatus = q('sc-status');
    this.elSave = q('sc-save');
    this.elDiscard = q('sc-discard');
    this.elUndo = q('sc-undo');
    this.elRedo = q('sc-redo');
    // Scene dropdown (src/sceneDialogs.ts): open, edit (name and size), delete, create
    const report = (what: string) => (err: unknown) => {
      console.error(err);
      this.elStatus.textContent = `${what} failed: ${err instanceof Error ? err.message : String(err)}`;
    };
    this.picker = new ScenePicker({
      // The open scene's unsaved changes are kept as its draft (` *` in the list) and come back when it is opened again
      open: (id) => { this.switchScene(id).catch(report('Load')); },
      edit: (id) => { this.editScene(id).catch(report('Edit')); },
      remove: (id) => { this.deleteScene(id).catch(report('Delete')); },
      create: () => { this.createScene().catch(report('Create')); },
    }, signal);
    q('sc-scene').replaceWith(this.picker.el);
    this.syncSceneOptions();

    // Unity-style: Play toggles between playing and stopped
    this.elPlay.addEventListener('click', () => (this.mode === 'edit' ? this.play() : this.stop()));
    this.elPause.addEventListener('click', () => this.togglePause());
    this.elReset.addEventListener('click', () => this.reset());
    this.elStop.addEventListener('click', () => this.stop());
    this.elSave.addEventListener('click', () => { void this.save(); });
    this.elDiscard.addEventListener('click', () => { void this.discard(); });
    this.elUndo.addEventListener('click', () => this.undo());
    this.elRedo.addEventListener('click', () => this.redo());
    // Buttons shouldn't keep keyboard focus (Space would press them again while playing)
    for (const b of [this.elPlay, this.elPause, this.elReset, this.elStop, this.elSave, this.elDiscard, this.elUndo, this.elRedo, ]) {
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
      } else if (e.code === 'KeyZ' || e.code === 'KeyY') {
        // Text fields and the WGSL editor keep their own text undo
        if (isTextEditing(e.target)) return;
        e.preventDefault();
        if (e.code === 'KeyY' || e.shiftKey) this.redo();
        else this.undo();
      }
    }, { signal });
  }
}
