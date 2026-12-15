// __DEBUG__-only Scene editor session: which scene is open, Unity-style Play / Pause / Reset / Stop, and explicit
// Save (Ctrl+S) / Discard of the scene file (public/data/scenes/<id>.json) and of the base entities edited in the
// Inspector (public/data/entities.json), and of the global variables of the Variables tab, Global (public/data/variables.json).
//
//   Edit (stopped): the world is frozen; select / move / add entities (the player is one of them), tune the lighting.
//   Play:  snapshots the scene, then runs it with the camera following the player (if the scene has one).
//   Pause: freezes the simulation while playing (rendering, camera and inspector keep working).
//   Reset: restarts the play session from the snapshot.
//   Stop:  restores the snapshot, so whatever happened (or was edited) in the scene while playing is reverted.
//          Base entity edits made while playing are kept (they are assets, not game state).
//
// Undo / redo (edit mode only) keeps whole snapshots of the scene and the base entities (src/undoHistory.ts). Every
// edit already reports itself through markDirty(); the session turns a burst of those into one step once the edit
// is finished: when the mouse button is released (viewport drags, sliders, painting) or after a short quiet time
// (typing, colour pickers, buttons).
//
// Create New Scene (top bar) writes a new scene file (grass-filled, same size prompt, lighting and ground tileset as
// the open scene, the player in the middle) and index.json, then opens it. Rename Current Scene renames it on disk
// right away (index.json + the file's `name`), so the name is not part of undo / dirty tracking.
//
// Unsaved changes are never dropped by moving around: switching scenes (picker, Create New Scene) keeps the open
// scene's changes as its draft (` *` in the picker, back when it is opened again; base entity and variable edits
// carry on), and going to another editor page or reloading keeps them all (src/editorDrafts.ts). Save writes the open
// scene (+ entities / variables); Discard drops the open scene's, the base entities' and the variables' changes.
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
  entityBaseline,
  loadEntitiesAsync,
  mergeEntityDefs,
  PLAYER_ENTITY_ID,
  saveEntitiesToDisk,
  type EntityDef,
} from './entities';
import { loadTerrainSet, TerrainCorners } from './groundTerrain';
import type { VillageLevel } from './level';
import { normalizeLightingSettings, storableLightingSettings } from './lightingPresets';
import {
  cloneSceneData,
  loadSceneData,
  renameSceneOnDisk,
  saveSceneData,
  saveSceneIndex,
  SCENE_VERSION,
  sceneIdFromName,
  type SceneData,
  type SceneIndexEntry,
} from './scene';
import type { SpriteBatcher } from './spriteBatcher';
import { setTopbarDirty, type TopbarSlots } from './topbar';
import { UndoHistory, isTextEditing } from './undoHistory';
import { loadVariablesForEditor, saveVariablesFile, type VariableDef } from './variables';

export type SceneMode = 'edit' | 'play' | 'pause';

/** One undo step: the scene and the base entities, their comparison keys, and the selected instance (index). */
interface HistoryEntry {
  data: SceneData;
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
}

function sameState(a: HistoryEntry, b: HistoryEntry): boolean {
  return a.sceneKey === b.sceneKey && a.entitiesKey === b.entitiesKey && a.variablesKey === b.variablesKey;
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

export class SceneSession {
  mode: SceneMode = 'edit';
  dirty = false;
  /** Set right after construction (the panel needs the session's hooks first). */
  panel: DebugPanel | null = null;

  private sceneId = '';
  private snapshot: SceneData | null = null;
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
  /** Index of the selected instance, as of the last selection change (the selection an edit started from). */
  private liveSel = -1;
  private selectionWatched = false;

  private elPlay!: HTMLButtonElement;
  private elPause!: HTMLButtonElement;
  private elReset!: HTMLButtonElement;
  private elStop!: HTMLButtonElement;
  private elMode!: HTMLElement;
  private elScene!: HTMLSelectElement;
  private elStatus!: HTMLElement;
  private elSave!: HTMLButtonElement;
  private elDiscard!: HTMLButtonElement;
  private elNewScene!: HTMLButtonElement;
  private elRenameScene!: HTMLButtonElement;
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
    this.buildToolbar(slots);
    this.installShortcuts(signal);
    // Base entities saved by another page (the Sequence editor edits participants) are picked up on focus
    window.addEventListener('focus', () => { void this.refreshEntitiesFromDisk(); }, { signal });
    // Unsaved changes are kept for the other editor pages and reloads of this tab (src/editorDrafts.ts)
    installDraftGuard({ isDirty: () => this.dirty || this.sceneDrafts.size > 0, store: () => this.storeDraft(), signal });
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
    signal.addEventListener('abort', () => window.clearTimeout(this.commitTimer));
  }

  get isEditing(): boolean {
    return this.mode === 'edit';
  }

  /** Simulation runs only while playing. */
  get simulating(): boolean {
    return this.mode === 'play';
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
    await this.open(id);
  }

  /**
   * Opens a scene in edit mode: its file from disk, plus its unsaved draft when it has one (left by a scene switch or
   * another visit to this page; undo goes back to the file). Base entities and variables stay as they are.
   */
  async open(id: string): Promise<void> {
    const data = await loadSceneData(id);
    const draft = this.sceneDrafts.get(id);
    if (this.mode !== 'edit') this.hooks.onPlayStopped();
    this.sceneId = id;
    this.mode = 'edit';
    this.snapshot = null;
    this.level.variables.reset();
    this.apply(data);
    this.watchSelection();
    this.cancelCommit();
    const entry = this.captureEntry();
    this.history = new UndoHistory(entry);
    this.savedSceneKey = entry.sceneKey;
    if (draft) {
      this.sceneDrafts.delete(id);
      this.apply(cloneSceneData(draft));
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
    const dirty = this.isDirty(this.history.present);
    this.setDirty(dirty, dirty ? 'Unsaved changes restored *' : 'Loaded');
    const url = new URL(location.href);
    url.searchParams.set('scene', id);
    history.replaceState(null, '', url);
    writeViewState('scene', id);
    this.elScene.value = id;
    this.syncToolbar();
  }

  /** Base entities and variables as they are in the level now are the ones on disk. */
  private markSharedSaved(): void {
    this.savedEntitiesKey = this.entitiesKey();
    this.entitiesBaseline = entityBaseline(this.level.getEntityDefs());
    this.savedVariablesKey = this.variablesKey();
  }

  /** Switches to another scene, keeping the open one's unsaved changes as its draft. */
  private async switchScene(id: string): Promise<void> {
    const prev = this.sceneId;
    this.stashScene();
    try {
      await this.open(id);
    } catch (err) {
      // open() failed before replacing anything: the scene stays open with its changes
      this.sceneDrafts.delete(prev);
      throw err;
    }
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
    const current = this.mode === 'edit' ? cloneSceneData(this.serialize()) : this.snapshot;
    const scenes: Record<string, SceneData> = Object.fromEntries(this.sceneDrafts);
    if (current && this.sceneKey(current) !== this.savedSceneKey) scenes[this.sceneId] = current;
    const variablesDirty = this.variablesKey() !== this.savedVariablesKey;
    const scene: SceneDraft | null = Object.keys(scenes).length > 0 || variablesDirty
      ? { version: 1, scenes, ...(variablesDirty ? { variables: this.level.variables.defs } : {}) }
      : null;
    const okScene = writeDraft('scene', scene);
    const okEntities = writeEntitiesDraft(this.entitiesKey() !== this.savedEntitiesKey, this.level.getEntityDefs(), this.entitiesBaseline);
    return okScene && okEntities;
  }

  /**
   * Something saved in the scene file or entities.json was edited. Ignored while playing: Stop reverts scene edits
   * and turns kept base entity edits into an undo step.
   */
  markDirty(): void {
    if (this.mode !== 'edit') return;
    if (!this.dirty) this.setDirty(true);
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
    this.flushCommit();
    this.snapshot = cloneSceneData(this.serialize());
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
    // Base entity edits made while playing are kept: they become one undo step
    if (this.history) {
      const entry = this.captureEntry();
      if (!sameState(entry, this.history.present)) this.history.push(entry);
      this.setDirty(this.isDirty(entry));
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
    if (entry.entitiesKey !== this.savedEntitiesKey) {
      // Entities this page didn't change are written as they are on disk (the Sequence editor may have saved them)
      const merged = mergeEntityDefs(entry.entities, this.entitiesBaseline, await loadEntitiesAsync());
      const res = await saveEntitiesToDisk(merged);
      if (!res.ok) {
        this.elStatus.textContent = `Save failed (entities.json): ${res.error ?? 'unknown'}`;
        return;
      }
      this.level.replaceEntityDefs(merged.map(cloneEntity));
      this.entitiesBaseline = entityBaseline(merged);
      this.savedEntitiesKey = this.entitiesKey();
      // Defs keep their objects (updated in place): refresh what shows them
      this.panel?.entities.changed();
      this.panel?.entities.render();
      saved.push('entities.json');
    }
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
      this.elStatus.textContent = `Save failed (${this.sceneId}.json): ${res.error ?? 'unknown'}`;
      this.setDirty(true, this.elStatus.textContent);
      return;
    }
    this.savedSceneKey = entry.sceneKey;
    saved.unshift(`${this.sceneId}.json`);
    this.setDirty(false, `Saved ${saved.join(' + ')}`);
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

  async discard(): Promise<void> {
    if (this.mode !== 'edit' || !this.dirty) return;
    if (!window.confirm('Discard unsaved changes (this scene, base entities and variables) and reload them from disk?')) return;
    const entities = this.entitiesKey() !== this.savedEntitiesKey ? await loadEntitiesAsync() : null;
    const variables = this.variablesKey() !== this.savedVariablesKey ? await loadVariablesForEditor() : null;
    if (entities) this.level.replaceEntityDefs(entities);
    if (variables) this.level.variables.setDefs(variables);
    this.markSharedSaved();
    if (entities) {
      this.panel?.entities.changed();
      this.panel?.entities.render();
    }
    await this.open(this.sceneId);
  }

  /** Create New Scene: asks for a name and a size, writes the scene file + index.json, then opens it. */
  async createScene(): Promise<void> {
    if (this.mode !== 'edit') return;
    const name = window.prompt('New scene name:', 'New Scene')?.trim();
    if (!name) return;
    const sizeTxt = window.prompt('Size in tiles (columns x rows):', `${this.level.mapCols}x${this.level.mapRows}`);
    if (sizeTxt === null) return;
    const m = /(\d+)\s*[x×*, ]\s*(\d+)/i.exec(sizeTxt);
    const clamp = (n: number) => Math.max(4, Math.min(256, Math.round(n)));
    const cols = clamp(m ? Number(m[1]) : this.level.mapCols);
    const rows = clamp(m ? Number(m[2]) : this.level.mapRows);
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
    this.rebuildSceneOptions();
    // The old scene's unsaved edits stay as its draft; base entity and variable edits carry on
    await this.switchScene(id);
    this.elStatus.textContent = `Created ${id}.json`;
  }

  /** Rename Current Scene: renames it on disk right away (index.json and the scene file's name). */
  async renameScene(): Promise<void> {
    if (this.mode !== 'edit') return;
    const entry = this.scenes.find((s) => s.id === this.sceneId);
    const name = window.prompt('Rename scene:', entry?.name ?? this.level.sceneName)?.trim();
    if (!name || name === (entry?.name ?? this.level.sceneName)) return;
    const res = await renameSceneOnDisk(this.sceneId, name);
    if (!res.ok) {
      this.elStatus.textContent = `Rename failed: ${res.error ?? 'unknown'}`;
      return;
    }
    if (entry) entry.name = name;
    else this.scenes.push({ id: this.sceneId, name });
    this.level.sceneName = name;
    this.rebuildSceneOptions();
    this.elStatus.textContent = `Renamed to "${name}"`;
  }

  private rebuildSceneOptions(): void {
    this.elScene.replaceChildren(...this.scenes.map((s) => new Option(s.name, s.id)));
    this.elScene.value = this.sceneId;
    this.syncSceneOptions();
  }

  /** Scenes with unsaved changes (the open one, or kept as drafts) end with ` *` in the scene picker. */
  private syncSceneOptions(): void {
    for (const opt of this.elScene.options) {
      const s = this.scenes.find((e) => e.id === opt.value);
      const unsaved = opt.value === this.sceneId ? this.sceneUnsaved() : this.sceneDrafts.has(opt.value);
      const text = `${s?.name ?? opt.value}${unsaved ? ' *' : ''}`;
      if (opt.text !== text) opt.text = text;
    }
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

  /** Puts `data` into the level, the batcher lighting and the inspector. */
  private apply(data: SceneData): void {
    this.level.loadScene(data);
    const lt = this.batcher.lighting;
    const views = { showNormals: lt.showNormals, showRawMask: lt.showRawMask };
    Object.assign(lt, normalizeLightingSettings(data.lighting?.settings), views);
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

  /**
   * Comparison key of a scene state. The point light follows the mouse in point-light mode, so its position isn't
   * an edit: it is left out (and kept as it is when a step is applied).
   */
  private sceneKey(data: SceneData): string {
    const settings = data.lighting?.settings ? { ...data.lighting.settings, pointLightX: 0, pointLightY: 0 } : undefined;
    // The name is renamed on disk right away (Rename Current Scene): not an edit to save or undo
    return JSON.stringify({ ...data, name: '', lighting: { ...data.lighting, settings } });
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
    return {
      data,
      entities,
      variables,
      sceneKey: this.sceneKey(data),
      entitiesKey: this.entitiesKey(entities),
      variablesKey: this.variablesKey(variables),
      sel: this.selectedIndex(),
    };
  }

  private isDirty(entry: HistoryEntry): boolean {
    return entry.sceneKey !== this.savedSceneKey || entry.entitiesKey !== this.savedEntitiesKey
      || entry.variablesKey !== this.savedVariablesKey;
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
    this.setDirty(this.isDirty(entry));
  }

  private applyHistoryEntry(entry: HistoryEntry, verb: string): void {
    const lt = this.batcher.lighting;
    const point = { x: lt.pointLightX, y: lt.pointLightY };
    const name = this.level.sceneName;
    // Bases first: the scene's instances resolve their base entity by id
    this.level.replaceEntityDefs(entry.entities.map(cloneEntity));
    this.level.variables.setDefs(entry.variables);
    this.panel?.variables.refresh();
    this.apply(cloneSceneData(entry.data));
    lt.pointLightX = point.x;
    lt.pointLightY = point.y;
    this.level.sceneName = name;
    // A base entity being edited stays in the Inspector (it was updated in place)
    const inspector = this.panel?.entities;
    if (inspector && !inspector.selectedBase) {
      const prop = entry.sel >= 0 ? this.level.getProps()[entry.sel] : undefined;
      this.panel!.keepTabWhile(() => inspector.select(prop ? { kind: 'prop', prop } : null));
    }
    const dirty = this.isDirty(entry);
    this.setDirty(dirty, `${verb} · ${dirty ? 'Unsaved *' : 'Saved'}`);
  }

  private setDirty(dirty: boolean, msg?: string): void {
    this.dirty = dirty;
    this.elSave.classList.toggle('dirty', dirty);
    this.elStatus.textContent = msg ?? (dirty ? 'Unsaved *' : 'Saved');
    this.syncToolbar();
    this.syncSceneOptions();
    // Other scenes' drafts keep the page marked unsaved in the top bar
    setTopbarDirty(dirty || this.sceneDrafts.size > 0);
    this.storeDraft();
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
    this.elScene.disabled = m !== 'edit';
    this.elNewScene.disabled = m !== 'edit';
    this.elRenameScene.disabled = m !== 'edit';
    const h = this.history;
    // A pending edit is undoable too (undo() commits it first)
    this.elUndo.disabled = m !== 'edit' || !h || (!h.canUndo && !this.commitPending);
    this.elRedo.disabled = m !== 'edit' || !h || !h.canRedo || this.commitPending;
    this.elUndo.title = `Undo (Ctrl+Z)${h ? ` · ${h.undoCount + (this.commitPending ? 1 : 0)} steps` : ''}`;
    this.elRedo.title = `Redo (Ctrl+Y / Ctrl+Shift+Z)${h ? ` · ${h.redoCount} steps` : ''}`;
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
      <button id="sc-new-scene" class="tb-btn" title="Create a new scene file (public/data/scenes/<id>.json) and open it">Create New Scene</button>
      <button id="sc-rename-scene" class="tb-btn" title="Rename the open scene (index.json and its scene file, right away)">Rename Current Scene</button>
      <select id="sc-scene" title="Open scene"></select>
      <button id="sc-undo" class="tb-btn" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
      <button id="sc-redo" class="tb-btn" title="Redo (Ctrl+Y / Ctrl+Shift+Z)" disabled>&#8631;</button>
      <span id="sc-status" class="save-pill">Saved</span>
      <button id="sc-save" class="tb-btn" title="Save the scene (public/data/scenes/<scene>.json), edited base entities (public/data/entities.json) and variables (public/data/variables.json) (Ctrl+S)">Save</button>
      <button id="sc-discard" class="tb-btn" title="Discard unsaved changes and reload the scene and base entities from disk" disabled>Discard</button>`;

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
    this.elUndo = q('sc-undo');
    this.elRedo = q('sc-redo');
    this.elNewScene = q('sc-new-scene');
    this.elRenameScene = q('sc-rename-scene');
    this.rebuildSceneOptions();
    this.elNewScene.addEventListener('click', () => {
      this.createScene().catch((err) => {
        console.error(err);
        this.elStatus.textContent = `Create failed: ${err instanceof Error ? err.message : String(err)}`;
      });
    });
    this.elRenameScene.addEventListener('click', () => { void this.renameScene(); });

    // Unity-style: Play toggles between playing and stopped
    this.elPlay.addEventListener('click', () => (this.mode === 'edit' ? this.play() : this.stop()));
    this.elPause.addEventListener('click', () => this.togglePause());
    this.elReset.addEventListener('click', () => this.reset());
    this.elStop.addEventListener('click', () => this.stop());
    this.elSave.addEventListener('click', () => { void this.save(); });
    this.elDiscard.addEventListener('click', () => { void this.discard(); });
    this.elUndo.addEventListener('click', () => this.undo());
    this.elRedo.addEventListener('click', () => this.redo());
    this.elScene.addEventListener('change', () => {
      // The open scene's unsaved changes are kept as its draft (` *` in the list) and come back when it is opened again
      this.switchScene(this.elScene.value).catch((err) => {
        console.error(err);
        this.elStatus.textContent = `Load failed: ${err instanceof Error ? err.message : String(err)}`;
        this.elScene.value = this.sceneId;
      });
    });
    // Buttons shouldn't keep keyboard focus (Space would press them again while playing)
    for (const b of [this.elPlay, this.elPause, this.elReset, this.elStop, this.elSave, this.elDiscard, this.elUndo, this.elRedo, this.elNewScene, this.elRenameScene]) {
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
