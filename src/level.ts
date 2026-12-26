// Scene runtime: the world loaded from a scene file (public/data/scenes/<id>.json, see src/scene.ts) plus the
// gameplay simulation: every instance with behaviours runs an Actor (src/actor.ts) — the player, wandering animals —
// plus thrown objects and smoke. Uses:
//   - public/library/ninja-world/map/tileset_village_abandoned.png (buildings, ruins, trees, statues, props)
//   - public/library/ninja-world/map/tileset_floor.png (ground tiles; the scene file names its ground tileset)
//   - public/library/ninja-adventure/characters/7.png (player & optional stress-test clones)
//   - public/library/ninja-world/character/Shadow.png (character drop shadow)
//   - public/library/ninja-adventure/fx/18.png (smoke puff strip used when a prop is destroyed)

import { loadTextureInfo, type TextureInfo } from './gpu';
import { loadDecoSet, type DecoSet } from './decoSets';
import type { SpriteBatcher, SpriteCommand } from './spriteBatcher';
import type { HeadPlacement } from './animator';
import { Actor, EnemyChase, Health, Attack, Builder, CarryThrow, Firefly, Locomotion, needsActor, PlayerInput, SeekPlayer, Wander, type ActorWorld, type WorldBox } from './actor';
import { getBehaviourParams, hasBehaviour, isPlayerEntity } from './behaviours';
import { COLLISION_BUILD, COLLISION_SOLID, TileCollisionGrid, type TileCell } from './collision';
import { clearCollisionReport, renderCollisionDebug } from './collisionDebug';
import { FireflySystem } from './fireflies';
import { GROUND_FLIP_H, GROUND_FLIP_V, GROUND_ROT_SHIFT, GROUND_TILE_MASK, type SceneData, type SceneDeco } from './scene';
import { moveDirectionStep, type SequenceNodeDef } from './sequences';
import { applyVariable, GameVariables, type VariableStores } from './variables';
import {
  cloneEntity,
  ENTITY_CELL_PX,
  ENTITY_SUBDIV,
  ENTITY_TILE,
  entitySheetFrame,
  entitySheetUrls,
  getDirShadow,
  isCollisionFlipped,
  isSpriteFlipped,
  resolveEntityLight,
  loadEntityMapAsync,
  shadowBaseFromMask,
  shadowSpanXFromMask,
  upgradeEntityDef,
  type EntityDef,
  type SheetFrame,
} from './entities';

const VILLAGE_ALBEDO_URL = '/library/ninja-world/map/tileset_village_abandoned.png';
const VILLAGE_NORMAL_URL = '/library/ninja-world/map/tileset_village_abandoned_n.png';
const FLOOR_URL = '/library/ninja-world/map/tileset_floor.png';

export const TILE = ENTITY_TILE;
export const COLLISION_SUBDIV = ENTITY_SUBDIV; // 8x8px sub-tile collision cells (2x2 per 16px visual tile)
export const COLLISION_CELL = ENTITY_CELL_PX;

/**
 * Px the entity's frame is drawn below its bottom-center anchor (`sprite.footOffset`: transparent rows under
 * the feet). Collision cells are authored on the frame, so the footprint shifts down by the same amount.
 */
export function footOffsetOf(stamp: EntityDef): number {
  return stamp.sprite?.footOffset ?? 0;
}

export interface PlacedProp {
  id: number;
  /** Stable instance id saved in the scene file (SceneEntity.uid); sequences point at instances by it. */
  uid: string;
  /** Id of the base entity in entities.json. */
  baseId: string;
  /** Definition used to draw / collide: the shared base entity, or this instance's own copy when `local`. */
  stamp: EntityDef;
  /** True when `stamp` is an instance-local copy (edited in Scene → Entities); saved inline in the scene file. */
  local?: boolean;
  x: number; // bottom-center world X in pixels
  y: number; // bottom-center world Y in pixels (also Y-sort baseline!)
  /** Runtime behaviours (src/actor.ts) for entities that have any: the player, wandering animals... */
  actor?: Actor;
}

/** One animated smoke puff spawned when a prop is destroyed (ninja-adventure/fx/18.png, 6 frames of 32x32). */
interface SmokePuff {
  x: number;       // center world X
  y: number;       // center world Y
  vx: number;      // drift velocity (world px/sec)
  vy: number;
  delay: number;   // seconds before the puff appears (staggers the cloud)
  age: number;     // seconds since the puff appeared
  size: number;    // rendered size in world px
}

const SMOKE_FRAMES = 6;
const SMOKE_FRAME_PX = 32;
const SMOKE_FPS = 12;
const SMOKE_LIFETIME = SMOKE_FRAMES / SMOKE_FPS;

/** An object in flight after being thrown: (x, y) is its ground position, z its height above it. */
interface ThrownObject {
  stamp: EntityDef;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number; // px/sec^2
}

/**
 * Player sheet rows (Ninja Adventure character layout, 4 direction columns x 7 rows of 16x16): rows 0-3 walk cycle,
 * row 4 swing / throw pose, row 5 jump pose (or `sprite.jumpRow`), row 6 col 1 arms raised (build celebration).
 */
const PLAYER_SWING_ROW = 4;
const PLAYER_CHEER_ROW = 6;
const PLAYER_CHEER_COL = 1;

interface GroundTile {
  col: number; // tile column / row in the ground tileset
  row: number;
  /** Ground only: drawn mirrored left-right / top-bottom (GROUND_FLIP_H / GROUND_FLIP_V), then turned `rot` quarter turns clockwise. */
  flipH?: boolean;
  flipV?: boolean;
  rot?: number;
  x: number; // top-left world X
  y: number; // top-left world Y
}

interface StressWalker {
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
}

// Direction columns in ninja-adventure/characters/7.png (64x112 = 4 cols x 7 rows of 16x16):
// Col 0 = Down, Col 1 = Up, Col 2 = Left, Col 3 = Right
export type FacingDir = 'down' | 'up' | 'left' | 'right';
const DIR_COL: Record<FacingDir, number> = { down: 0, up: 1, left: 2, right: 3 };

/** UVs of frame (col, row) in a spritesheet with `fw x fh` px frames (epsilon-inset like uvFromTiles). */
/** Mirrors a `[minU, maxU]` shadow footprint span horizontally when the sprite is drawn flipped. */
function mirrorSpanIf(span: [number, number], mirror: boolean): [number, number] {
  return mirror ? [1 - span[1], 1 - span[0]] : span;
}

/** UVs of a source rect in px (generic sheets' frames), mirrored left-right when `r.mirror`. */
function sheetFrameUv(tex: TextureInfo, r: SheetFrame): [number, number, number, number] {
  const epsX = 0.02 / tex.width;
  const epsY = 0.02 / tex.height;
  const u0 = r.x / tex.width + epsX;
  const u1 = (r.x + r.w) / tex.width - epsX;
  return [r.mirror ? u1 : u0, r.y / tex.height + epsY, r.mirror ? u0 : u1, (r.y + r.h) / tex.height - epsY];
}

function frameUv(tex: TextureInfo, col: number, row: number, fw: number, fh: number): [number, number, number, number] {
  const epsX = 0.02 / tex.width;
  const epsY = 0.02 / tex.height;
  return [
    (col * fw) / tex.width + epsX,
    (row * fh) / tex.height + epsY,
    ((col + 1) * fw) / tex.width - epsX,
    ((row + 1) * fh) / tex.height - epsY,
  ];
}

function uvFromTiles(tex: TextureInfo, col: number, row: number, wTiles = 1, hTiles = 1): [number, number, number, number] {
  // Inset by a tiny epsilon (0.02 px) to prevent adjacent tile bleeding at sub-pixel boundaries
  const epsX = 0.02 / tex.width;
  const epsY = 0.02 / tex.height;
  return [
    (col * TILE) / tex.width + epsX,
    (row * TILE) / tex.height + epsY,
    ((col + wTiles) * TILE) / tex.width - epsX,
    ((row + hTiles) * TILE) / tex.height - epsY,
  ];
}

/** UV rect drawn mirrored: swapping its edges flips the texture inside the same quad. */
function mirroredUv(uv: [number, number, number, number], flipH?: boolean, flipV?: boolean): [number, number, number, number] {
  if (!flipH && !flipV) return uv;
  const [u0, v0, u1, v1] = uv;
  return [flipH ? u1 : u0, flipV ? v1 : v0, flipH ? u0 : u1, flipV ? v0 : v1];
}

export class VillageLevel implements ActorWorld {
  mapCols = 34;
  mapRows = 24;
  worldWidth = this.mapCols * TILE;
  worldHeight = this.mapRows * TILE;
  /** Loaded scene (id / name / location title / ground) — see loadScene(). */
  sceneId = '';
  sceneName = '';
  sceneTitle = '';
  /** Music of the scene (SceneData.music), played by the game flow (src/gameFlow.ts). */
  sceneMusic = '';
  private groundTileset = FLOOR_URL;
  private groundTilesetColumns = 22;
  private groundTileIds: number[][] = [];
  /** Terrain painted per tile corner in the Background tab (saved as-is; see SceneData.ground.terrain). */
  private groundTerrain: { ids: string[]; corners: string[] } | null = null;
  /** Floating ground preview (Background tab, Auto mode): cell index -> tile drawn instead; never saved. */
  private groundPreview = new Map<number, number>();
  /**
   * Editor only (Background tab, `Entities` toggle off): skip every entity sprite, its shadow and its lights so the
   * ground can be painted under them. Asked every frame (edit mode can change). Never saved.
   */
  hideEntities: (() => boolean) | null = null;

  /** The player: the first instance driven by PlayerInput, or null when the scene has none. */
  get player(): Actor | null {
    for (const p of this.props) if (p.actor?.get(PlayerInput)) return p.actor;
    return null;
  }

  /** The scene's shared firefly system (ActorWorld); created on first use. */
  get fireflies(): FireflySystem {
    return (this.fireflySystem ??= new FireflySystem());
  }

  /** Number of live fireflies (0 when the system was never created). */
  get fireflyCount(): number {
    return this.fireflySystem?.count ?? 0;
  }

  /** Drops fireflies whose instance is gone (deleted, destroyed, scene reloaded) or no longer has Firefly. */
  private pruneFireflies(sys: FireflySystem): void {
    const live = this.livePropsScratch;
    live.clear();
    for (const p of this.props) live.add(p);
    sys.prune((m) => live.has(m.actor.prop) && m.actor.prop.actor === m.actor && m.actor.get(Firefly) === m);
    live.clear();
  }

  /** When false (e.g. in build mode), Space neither swings nor destroys props. */
  attackEnabled = true;
  /** True while a sequence plays (locks player movement / actions). */
  sequenceActive = false;
  /** Prop currently speaking with the player, if any. */
  sequenceSpeakerProp: PlacedProp | null = null;
  /** The playing sequence locks the player (its lockPlayer; set by whoever starts it). */
  sequenceLocksPlayer = true;
  /**
   * Instances the playing sequence involves (its nodes' entities and the one that started it): while it plays their
   * behaviours pause and they stand still, except while a node moves or hops them. The player only follows
   * lockPlayer. Set by whoever starts the sequence; ignored once it ends.
   */
  heldUids = new Set<string>();
  /** Hook installed by main.ts to start a sequence by id. */
  onStartSequence: ((sequenceId: string, sourceProp: PlacedProp | null) => boolean) | null = null;
  /** Sequences waiting for the one playing to end (On Die: several deaths in a row play one after the other). */
  private readonly queuedSequences: string[] = [];
  /** Global game variables (src/variables.ts, public/data/variables.json), shared with the sequence player. */
  variables = new GameVariables();
  /** This scene's variables (declared in the scene file); back to their defaults whenever a scene loads. */
  readonly sceneVariables = new GameVariables('scene');

  /** Both variable stores, to resolve a variable reference (`name` / `scene:name`). */
  get variableStores(): VariableStores {
    return { global: this.variables, scene: this.sceneVariables };
  }
  /** Instances that died (punched / crushed) since the scene was loaded: sequences involving them don't start. */
  private readonly deadUids = new Set<string>();

  /** True when instance `uid` died since the scene was loaded. */
  isDead(uid: string): boolean {
    return this.deadUids.has(uid);
  }

  get playerLocked(): boolean {
    return (this.sequenceActive && this.sequenceLocksPlayer) || this.flowFrozen;
  }

  /** Set by the game flow while fading between scenes / respawning: freezes the player and enemies' attacks. */
  flowFrozen = false;
  /** Editor (stopped): draw Scene Exit / Spawn Point markers, which are invisible while playing. */
  showTriggerMarkers = false;
  /** __DEBUG__: arrows sheet (down, up, left, right) drawn over Spawn Points to show their Facing. */
  private texFacingArrows: TextureInfo | null = null;
  /** Hook installed by the game flow (src/gameFlow.ts): a Scene Exit or Change scene node fired. */
  onTravelRequest: ((sceneId: string, spawnId: number) => void) | null = null;
  /** Hook installed by the game flow: the player ran out of hearts. */
  onPlayerDefeatedHook: (() => void) | null = null;

  requestTravel(sceneId: string, spawnId: number): void {
    this.onTravelRequest?.(sceneId, spawnId);
  }

  onPlayerDefeated(): void {
    this.onPlayerDefeatedHook?.();
  }

  /** Spawn Point instance with `spawnId` (the first one when several share it), or null. */
  findSpawnPoint(spawnId: number): PlacedProp | null {
    for (const p of this.props) {
      const sp = getBehaviourParams(p.stamp, 'spawnPoint');
      if (sp && sp.spawnId === spawnId) return p;
    }
    return null;
  }

  /** Puts the player (an instance of `def`, added when the scene has none) at (x, y), idle, facing `dir`. */
  placePlayer(def: EntityDef, x: number, y: number, dir: FacingDir = 'down'): Actor | null {
    let pl = this.player;
    if (!pl) {
      if (!this.entityDefs.has(def.id)) this.entityDefs.set(def.id, def);
      const prop = this.makeProp(def, x, y, def.id);
      this.props.push(prop);
      pl = prop.actor ?? null;
    }
    if (!pl) return null;
    pl.x = x;
    pl.y = y;
    pl.dir = dir;
    return pl;
  }

  spawnEntity(entityId: string, x: number, y: number): PlacedProp | null {
    const def = this.entityDefs.get(entityId);
    if (!def) return null;
    const prop = this.makeProp(def, x, y, entityId);
    this.props.push(prop);
    const cells = this.getPropCells(prop);
    if (cells.length > 0) this.collisionGrid.stampProp(prop.id, cells);
    return prop;
  }

  consumeProp(prop: PlacedProp, puff: boolean): void {
    const idx = this.props.indexOf(prop);
    if (idx < 0) return;
    this.props.splice(idx, 1);
    this.collisionGrid.clearProp(prop.id, this.getPropCells(prop));
    if (puff) this.spawnSmokeCloud(prop);
  }

  /** Starts `sequenceId` now, or right after the sequence playing now ends. */
  queueSequence(sequenceId: string): void {
    if (!this.sequenceActive && this.startSequence(sequenceId, null)) return;
    this.queuedSequences.push(sequenceId);
  }

  startSequence(sequenceId: string, sourceProp: PlacedProp | null): boolean {
    if (!this.onStartSequence) return false;
    const opened = this.onStartSequence(sequenceId, sourceProp);
    if (opened && sourceProp) this.heldUids.add(sourceProp.uid);
    if (opened) {
      this.sequenceActive = true;
      this.sequenceSpeakerProp = sourceProp;
    }
    return opened;
  }

  enableYSort = true;
  collisionsEnabled = true;
  showColliders = false;
  collisionGrid = new TileCollisionGrid(34 * COLLISION_SUBDIV, 24 * COLLISION_SUBDIV, COLLISION_CELL);
  private nextPropId = 1;
  /** Instance uids handed out since the scene was loaded (never reused, so a deleted instance's uid stays dead). */
  private usedUids = new Set<string>();
  /** Entities moved by a sequence (Move to tile / Move in direction nodes): their behaviours pause until they arrive. */
  private readonly scriptedMoves = new Map<PlacedProp, {
    fromX: number; fromY: number; toX: number; toY: number; duration: number; t: number;
    /** Point the entity turns to on arrival (Move to entity: the entity it walked up to). */
    face?: { x: number; y: number };
    /** Move to entity: walks at `speed` px/s to the tile beside `target` (uid), re-aimed every frame while it moves. */
    follow?: { target: string; speed: number };
  }>();
  /** Entities hopping for a sequence (Jump node): behaviours paused like scripted moves, drawn raised off the ground. */
  private readonly scriptedJumps = new Map<PlacedProp, { hops: number; height: number; hopTime: number; t: number }>();

  /** True while the playing sequence holds `p` (see heldUids); never the player, who follows lockPlayer. */
  private isHeld(p: PlacedProp): boolean {
    return this.sequenceActive && this.heldUids.has(p.uid) && p.actor !== this.player;
  }

  /** True while a sequence moves or hops `p` (its behaviours wait). */
  private isScripted(p: PlacedProp): boolean {
    return this.scriptedMoves.has(p) || this.scriptedJumps.has(p);
  }

  /** Makes `uid` hop in place `hops` times; returns the "done" check, or null when it isn't in the scene. */
  jumpEntity(uid: string, hops: number, height: number, hopTime: number): (() => boolean) | null {
    const p = this.findPropByUid(uid);
    if (!p) return null;
    this.scriptedMoves.delete(p);
    if (p.actor) p.actor.moving = false;
    this.scriptedJumps.set(p, { hops: Math.max(1, hops), height, hopTime: Math.max(0.05, hopTime), t: 0 });
    return () => !this.scriptedJumps.has(p);
  }

  private updateScriptedJumps(dt: number): void {
    for (const [p, j] of this.scriptedJumps) {
      j.t += dt;
      if (!this.props.includes(p) || j.t >= j.hops * j.hopTime) this.scriptedJumps.delete(p);
    }
  }

  /** Px the sprite of `p` is raised by a Jump node right now (0 when it isn't hopping). */
  private scriptedLift(p: PlacedProp): number {
    const j = this.scriptedJumps.get(p);
    if (!j) return 0;
    return Math.round(Math.sin(((j.t % j.hopTime) / j.hopTime) * Math.PI) * j.height);
  }
  private entityDefs: Map<string, EntityDef>;
  private stressWalkers: StressWalker[] = [];

  private groundTiles: GroundTile[] = [];
  /** Deco layer: flat decorations over the ground (scene file `decos`), drawn in order. */
  private decos: SceneDeco[] = [];
  /** Loaded deco sets by id (loaded on demand when a scene or the editor uses one). */
  private readonly decoSets = new Map<string, DecoSet>();
  private readonly decoSetsPending = new Set<string>();
  /** __DEBUG__ Background tab: deco drawn translucent under the cursor (not part of the scene). */
  decoGhost: SceneDeco | null = null;
  private props: PlacedProp[] = [];
  private smokePuffs: SmokePuff[] = [];
  private thrown: ThrownObject[] = [];
  /** Shared firefly system, created when the first Firefly instance joins (see src/fireflies.ts). */
  private fireflySystem: FireflySystem | null = null;
  /** Scratch set of the current props, reused every frame to prune the firefly system. */
  private readonly livePropsScratch = new Set<PlacedProp>();
  /** Called after a prop is destroyed by a player hit (e.g. for HUD feedback). */
  onPropDestroyed: ((p: PlacedProp) => void) | null = null;
  private readonly heroUvs: [number, number, number, number][][] = [];
  private static readonly WALKER_TINT: [number, number, number, number] = [0.85, 0.95, 1.0, 1.0];

  private constructor(
    private readonly device: GPUDevice,
    readonly texVillage: TextureInfo,
    readonly texFloor: TextureInfo,
    readonly texHero: TextureInfo,
    readonly texShadow: TextureInfo,
    readonly texSmoke: TextureInfo,
    entityDefs: Map<string, EntityDef>,
    private readonly entityTextures: Map<string, TextureInfo>,
  ) {
    this.entityDefs = entityDefs;
    for (let col = 0; col < 4; col++) {
      const colUvs: [number, number, number, number][] = [];
      for (let row = 0; row < 5; row++) {
        colUvs.push(uvFromTiles(texHero, col, row, 1, 1));
      }
      this.heroUvs.push(colUvs);
    }
    this.entityTextures.set(FLOOR_URL, texFloor);
  }

  /** Replaces the world with `scene` (ground, decos, entities) and resets the runtime state. */
  loadScene(scene: SceneData): void {
    this.sequenceActive = false;
    this.sequenceSpeakerProp = null;
    this.sceneId = scene.id;
    this.sceneName = scene.name;
    this.sceneTitle = scene.title ?? scene.name;
    this.sceneMusic = scene.music ?? '';
    this.sceneVariables.setDefs(scene.variables ?? []);
    this.mapCols = Math.max(1, Math.floor(scene.size.cols));
    this.mapRows = Math.max(1, Math.floor(scene.size.rows));
    this.worldWidth = this.mapCols * TILE;
    this.worldHeight = this.mapRows * TILE;
    this.collisionGrid = new TileCollisionGrid(this.mapCols * COLLISION_SUBDIV, this.mapRows * COLLISION_SUBDIV, COLLISION_CELL);

    // Ground
    this.groundTileset = scene.ground.tileset || FLOOR_URL;
    this.groundTilesetColumns = Math.max(1, scene.ground.tilesetColumns || 22);
    this.groundTileIds = scene.ground.tiles.map((row) => [...row]);
    this.groundTiles.length = 0;
    this.groundPreview.clear();
    for (let r = 0; r < this.mapRows; r++) {
      const row = this.groundTileIds[r] ?? [];
      for (let c = 0; c < this.mapCols; c++) {
        const t: GroundTile = { col: 0, row: 0, x: c * TILE, y: r * TILE };
        this.groundTiles.push(t);
        this.drawGroundTile(this.groundTiles.length - 1, row[c] ?? 0);
      }
    }
    void this.ensureTexture(this.groundTileset);
    this.groundTerrain = scene.ground.terrain
      ? { ids: [...scene.ground.terrain.ids], corners: [...scene.ground.terrain.corners] }
      : null;
    // Background collision ('1' = blocked 8px cell), under every prop's own collision
    const rows = scene.ground.collision ?? [];
    for (let r = 0; r < Math.min(rows.length, this.collisionGrid.rows); r++) {
      const line = rows[r];
      for (let c = 0; c < Math.min(line.length, this.collisionGrid.cols); c++) {
        if (line[c] === '1') this.collisionGrid.setGroundFlags(c, r, COLLISION_SOLID | COLLISION_BUILD);
      }
    }

    // Deco layer
    this.decos = (scene.decos ?? []).map((d) => ({ ...d }));
    this.decoGhost = null;
    for (const d of this.decos) this.requestDecoSet(d.set);

    // Entities
    this.props.length = 0;
    this.smokePuffs.length = 0;
    this.scriptedMoves.clear();
    this.scriptedJumps.clear();
    this.queuedSequences.length = 0;
    this.deadUids.clear();
    this.nextPropId = 1;
    // Uids saved in the file first, so the ones made for instances without any never collide with them
    this.usedUids = new Set(scene.entities.map((e) => e.uid).filter((u): u is string => typeof u === 'string' && u !== ''));
    const taken = new Set<string>();
    for (const e of scene.entities) {
      const base = this.entityDefs.get(e.entity);
      if (!base && !e.def) {
        console.warn(`Scene '${scene.id}': unknown entity '${e.entity}' skipped`);
        continue;
      }
      const stamp = e.def ? upgradeEntityDef(cloneEntity(e.def)) : base!;
      // A duplicated uid (hand-edited file) gets a new one
      const uid = e.uid && !taken.has(e.uid) ? e.uid : undefined;
      const prop = this.makeProp(stamp, e.x, e.y, e.entity, uid);
      taken.add(prop.uid);
      if (e.def) {
        prop.local = true;
        void this.ensureEntityTexture(stamp);
      }
      this.props.push(prop);
    }
    this.rebuildCollisionGrid();
    this.thrown.length = 0;

    // Keep any active stress-test walkers inside the new level bounds
    for (const w of this.stressWalkers) {
      w.x = Math.max(TILE * 2, Math.min(this.worldWidth - TILE * 2, w.x));
      w.y = Math.max(TILE * 2, Math.min(this.worldHeight - TILE * 2, w.y));
    }
  }

  /** The world part of a scene file (everything but lighting, which lives in the SpriteBatcher). */
  toSceneData(): Omit<SceneData, 'lighting'> {
    return {
      version: 1,
      id: this.sceneId,
      name: this.sceneName,
      title: this.sceneTitle,
      ...(this.sceneMusic ? { music: this.sceneMusic } : {}),
      size: { cols: this.mapCols, rows: this.mapRows },
      ground: {
        tileset: this.groundTileset,
        tilesetColumns: this.groundTilesetColumns,
        tiles: this.groundTileIds.map((row) => [...row]),
        ...(this.groundTerrain ? { terrain: { ids: [...this.groundTerrain.ids], corners: [...this.groundTerrain.corners] } } : {}),
        ...this.groundCollisionRows(),
      },
      decos: this.decos.map((d) => ({ ...d })),
      ...(this.sceneVariables.defs.length > 0 ? { variables: this.sceneVariables.defs.map((v) => ({ ...v })) } : {}),
      entities: this.props.map((p) => ({
        entity: p.baseId,
        uid: p.uid,
        x: round2(p.x),
        y: round2(p.y),
        ...(p.local ? { def: cloneEntity(p.stamp) } : {}),
      })),
    };
  }

  /** `{ collision }` rows for the scene file, or nothing when no background cell is blocked. */
  private groundCollisionRows(): { collision?: string[] } {
    const g = this.collisionGrid;
    if (!g.groundFlags.some((f) => f !== 0)) return {};
    const rows: string[] = [];
    for (let r = 0; r < g.rows; r++) {
      let line = '';
      for (let c = 0; c < g.cols; c++) line += g.groundFlags[r * g.cols + c] !== 0 ? '1' : '0';
      rows.push(line);
    }
    return { collision: rows };
  }

  // --- Background editing (Inspector > Background) ---

  get groundTilesetUrl(): string {
    return this.groundTileset;
  }

  get groundColumns(): number {
    return this.groundTilesetColumns;
  }

  getGroundTileId(col: number, row: number): number {
    return this.groundTileIds[row]?.[col] ?? -1;
  }

  /** Sets one ground cell to tile `id` of the ground tileset. Returns false if it already had it. */
  setGroundTileId(col: number, row: number, id: number): boolean {
    if (col < 0 || row < 0 || col >= this.mapCols || row >= this.mapRows) return false;
    const line = (this.groundTileIds[row] ??= []);
    if (line[col] === id) return false;
    line[col] = id;
    const idx = row * this.mapCols + col;
    if (!this.groundPreview.has(idx)) this.drawGroundTile(idx, id);
    return true;
  }

  /** Points ground cell `idx` at tile value `value` (tile index + mirror flags). */
  private drawGroundTile(idx: number, value: number): void {
    const t = this.groundTiles[idx];
    if (!t) return;
    const id = value & GROUND_TILE_MASK;
    t.col = id % this.groundTilesetColumns;
    t.row = Math.floor(id / this.groundTilesetColumns);
    t.flipH = (value & GROUND_FLIP_H) !== 0;
    t.flipV = (value & GROUND_FLIP_V) !== 0;
    t.rot = (value >>> GROUND_ROT_SHIFT) & 3;
  }

  /**
   * Draws `cells` (cell index row * mapCols + col -> tile) instead of the scene's own ground tiles, without
   * changing the scene (a floating preview). null / empty clears it.
   */
  setGroundPreview(cells: ReadonlyMap<number, number> | null): void {
    for (const idx of this.groundPreview.keys()) {
      if (!cells?.has(idx)) {
        const col = idx % this.mapCols;
        const row = Math.floor(idx / this.mapCols);
        this.drawGroundTile(idx, this.groundTileIds[row]?.[col] ?? 0);
      }
    }
    this.groundPreview.clear();
    if (!cells) return;
    for (const [idx, id] of cells) {
      if (idx < 0 || idx >= this.mapCols * this.mapRows) continue;
      this.groundPreview.set(idx, id);
      this.drawGroundTile(idx, id);
    }
  }

  getGroundTerrain(): { ids: string[]; corners: string[] } | null {
    return this.groundTerrain;
  }

  setGroundTerrain(t: { ids: string[]; corners: string[] } | null): void {
    this.groundTerrain = t;
  }

  /** Blocks / frees an 8px background collision cell. Returns false if it was already like that. */
  setGroundBlocked(col: number, row: number, blocked: boolean): boolean {
    const g = this.collisionGrid;
    if (!g.inBounds(col, row) || g.isGroundBlocked(col, row) === blocked) return false;
    g.setGroundFlags(col, row, blocked ? COLLISION_SOLID | COLLISION_BUILD : 0);
    return true;
  }

  // --- Deco layer ---

  /** Loads deco set `id` (and its texture) once; decos of a set still loading aren't drawn yet. */
  requestDecoSet(id: string): Promise<DecoSet | null> {
    const have = this.decoSets.get(id);
    if (have) return Promise.resolve(have);
    this.decoSetsPending.add(id);
    return loadDecoSet(id).then(async (set) => {
      this.decoSetsPending.delete(id);
      if (!set) {
        console.warn(`Deco set '${id}' not found (public/data/decosets/${id}.json)`);
        return null;
      }
      this.decoSets.set(id, set);
      await this.ensureTexture(set.image, set.normal);
      return set;
    });
  }

  getDecoSet(id: string): DecoSet | undefined {
    return this.decoSets.get(id);
  }

  getDecos(): readonly SceneDeco[] {
    return this.decos;
  }

  /** Size (px) of a placed deco, or null while its set is loading / if the deco is unknown. */
  decoSize(d: { set: string; id: string }): { w: number; h: number } | null {
    const def = this.decoSets.get(d.set)?.byId.get(d.id);
    return def ? { w: def.w, h: def.h } : null;
  }

  addDeco(d: SceneDeco): void {
    this.decos.push({ ...d });
    this.requestDecoSet(d.set);
  }

  /** Index of the topmost deco whose rect contains (x, y), or -1. */
  decoAt(x: number, y: number): number {
    for (let i = this.decos.length - 1; i >= 0; i--) {
      const d = this.decos[i];
      const s = this.decoSize(d) ?? { w: TILE, h: TILE };
      if (x >= d.x && y >= d.y && x < d.x + s.w && y < d.y + s.h) return i;
    }
    return -1;
  }

  removeDeco(index: number): boolean {
    if (index < 0 || index >= this.decos.length) return false;
    this.decos.splice(index, 1);
    return true;
  }

  clearDecos(): boolean {
    if (this.decos.length === 0) return false;
    this.decos.length = 0;
    return true;
  }

  private submitDeco(batcher: SpriteBatcher, d: SceneDeco, tint?: [number, number, number, number]): void {
    const set = this.decoSets.get(d.set);
    const def = set?.byId.get(d.id);
    const tex = set ? this.entityTextures.get(set.image) : undefined;
    if (!def || !tex) return;
    const epsX = 0.02 / tex.width;
    const epsY = 0.02 / tex.height;
    batcher.submit({
      texture: tex,
      layer: 1,
      layerName: '1 · Deco layer',
      x: d.x,
      y: d.y,
      width: def.w,
      height: def.h,
      pivotX: 0,
      pivotY: 0,
      ...(tint ? { tint } : {}),
      uv: [def.x / tex.width + epsX, def.y / tex.height + epsY, (def.x + def.w) / tex.width - epsX, (def.y + def.h) / tex.height - epsY],
    });
  }

  /** Loads the shared textures and entity definitions; call loadScene() before rendering. */
  static async load(device: GPUDevice): Promise<VillageLevel> {
    const [texVillage, texVillageNormal, texFloor, texHero, texShadow, texSmoke, entityDefs] = await Promise.all([
      loadTextureInfo(device, '/library/ninja-world/map/tileset_village_abandoned.png', 'tileset_village_abandoned.png'),
      loadTextureInfo(device, '/library/ninja-world/map/tileset_village_abandoned_n.png', 'tileset_village_abandoned_n.png'),
      loadTextureInfo(device, FLOOR_URL, 'tileset_floor.png'),
      loadTextureInfo(device, '/library/ninja-adventure/characters/7.png', 'characters/7.png'),
      loadTextureInfo(device, '/library/ninja-world/character/Shadow.png', 'Shadow.png'),
      loadTextureInfo(device, '/library/ninja-adventure/fx/18.png', 'fx/18.png (smoke)'),
      loadEntityMapAsync(),
    ]);
    texVillage.normalMap = texVillageNormal;

    // Entities with their own spritesheet (e.g. animals) get their own texture (+ optional normal map)
    const entityTextures = new Map<string, TextureInfo>([[VILLAGE_ALBEDO_URL, texVillage]]);
    for (const def of entityDefs.values()) {
      if (!def.albedoUrl || entityTextures.has(def.albedoUrl)) continue;
      try {
        const tex = await loadTextureInfo(device, def.albedoUrl, def.albedoUrl.split('/').pop());
        if (def.normalUrl && def.normalUrl !== VILLAGE_NORMAL_URL) {
          tex.normalMap = await loadTextureInfo(device, def.normalUrl, def.normalUrl.split('/').pop()).catch(() => undefined);
        }
        entityTextures.set(def.albedoUrl, tex);
      } catch (err) {
        console.warn(`Entity '${def.id}': failed to load ${def.albedoUrl}, using the village tileset`, err);
      }
    }
    const level = new VillageLevel(device, texVillage, texFloor, texHero, texShadow, texSmoke, entityDefs, entityTextures);
    // Sheets of entities drawn in parts (legs, actions)
    await Promise.all([...entityDefs.values()].map((d) => level.ensureEntityTexture(d)));
    if (__DEBUG__) {
      level.texFacingArrows = await loadTextureInfo(device, FACING_ARROWS_URL, 'facing_arrows.png').catch(() => null);
    }
    return level;
  }

  /** Loads (once) a texture by URL into the shared cache; failures are logged and fall back to the village tileset. */
  private async ensureTexture(url: string, normalUrl?: string): Promise<void> {
    if (!url || this.entityTextures.has(url)) return;
    try {
      const tex = await loadTextureInfo(this.device, url, url.split('/').pop());
      if (normalUrl && normalUrl !== VILLAGE_NORMAL_URL) {
        tex.normalMap = await loadTextureInfo(this.device, normalUrl, normalUrl.split('/').pop()).catch(() => undefined);
      }
      this.entityTextures.set(url, tex);
    } catch (err) {
      console.warn(`Failed to load texture ${url}`, err);
    }
  }

  /** Makes sure an entity's spritesheet (and its parts' sheets) is loaded (e.g. after an instance's albedo URL was edited). */
  ensureEntityTexture(def: EntityDef): Promise<void> {
    const parts = entitySheetUrls(def).filter((u) => u !== def.albedoUrl);
    return Promise.all([this.ensureTexture(def.albedoUrl, def.normalUrl), ...parts.map((u) => this.ensureTexture(u))])
      .then(() => undefined);
  }

  // ---------------------------------------------------------------------------
  // Scene editor API (src/sceneEntityInspector.ts, src/debugPanel.ts)
  // ---------------------------------------------------------------------------

  getProps(): readonly PlacedProp[] {
    return this.props;
  }

  getEntityDef(id: string): EntityDef | undefined {
    return this.entityDefs.get(id);
  }

  /** Every base entity definition (entities.json), in file order. */
  getEntityDefs(): EntityDef[] {
    return [...this.entityDefs.values()];
  }

  /** Adds a new base entity (Create Entity / Duplicate); its id must be unused. Saved with the Scene's Save. */
  addEntityDef(def: EntityDef): void {
    if (this.entityDefs.has(def.id)) throw new Error(`Entity id '${def.id}' already exists`);
    this.entityDefs.set(def.id, def);
    void this.ensureEntityTexture(def);
  }

  /** Removes a base entity (Inspector Delete; its instances must be removed first). The player can't be removed. */
  removeEntityDef(id: string): void {
    this.entityDefs.delete(id);
  }

  /** Adds an instance of a base entity at a bottom-center world position (no validity check, no effects). */
  addEntityInstance(baseId: string, x: number, y: number, ownDef?: EntityDef): PlacedProp | null {
    const base = this.entityDefs.get(baseId);
    if (!base && !ownDef) return null;
    const prop = this.makeProp(ownDef ? cloneEntity(ownDef) : base!, x, y, baseId);
    if (ownDef) prop.local = true;
    this.props.push(prop);
    this.rebuildCollisionGrid();
    return prop;
  }

  /** Removes an instance without effects (editor delete). */
  removeEntityInstance(prop: PlacedProp): void {
    const idx = this.props.indexOf(prop);
    if (idx < 0) return;
    this.props.splice(idx, 1);
    this.rebuildCollisionGrid();
  }

  /** Gives an instance its own copy of its entity definition (first edit in the instance inspector). */
  makeInstanceLocal(prop: PlacedProp): void {
    if (prop.local) return;
    prop.stamp = cloneEntity(prop.stamp);
    prop.local = true;
    this.syncActor(prop);
  }

  /** Drops an instance's own copy so it uses the shared base entity again. Returns false if the base is gone. */
  revertInstanceToBase(prop: PlacedProp): boolean {
    const base = this.entityDefs.get(prop.baseId);
    if (!base) return false;
    prop.stamp = base;
    prop.local = false;
    this.syncActor(prop);
    this.rebuildCollisionGrid();
    return true;
  }

  /**
   * Call after an instance's def or its behaviour list changed: creates / drops its Actor as needed and lets it pick
   * up added or removed behaviours.
   */
  syncActor(prop: PlacedProp): void {
    if (!needsActor(prop.stamp)) {
      delete prop.actor;
    } else if (!prop.actor) {
      prop.actor = new Actor(this, prop);
      prop.actor.reset();
    } else {
      prop.actor.defChanged();
    }
  }

  /**
   * Overwrites the base entity with this instance's own copy (in memory; the Scene editor's Save writes
   * entities.json). The instance uses the base again, and every other instance of the base without its own copy
   * gets the changes. Returns false if the base is gone.
   */
  overwriteBaseWith(prop: PlacedProp): boolean {
    const base = this.entityDefs.get(prop.baseId);
    if (!base) return false;
    const next = cloneEntity(prop.stamp);
    next.id = base.id;
    replaceInPlace(base, next);
    this.revertInstanceToBase(prop);
    this.baseDefChanged(base);
    return true;
  }

  /**
   * Call after a base entity definition was edited in place (Scene Inspector): instances using it pick up new
   * behaviours, the collision grid follows its collision mask, and a new spritesheet gets loaded.
   */
  baseDefChanged(def: EntityDef): void {
    for (const p of this.props) if (p.stamp === def) this.syncActor(p);
    void this.ensureEntityTexture(def);
    this.rebuildCollisionGrid();
  }

  /**
   * Replaces every base entity definition (undo / redo, Discard). Definitions that keep their id are updated in
   * place, so instances, browser tiles and the Inspector keep pointing at the same objects.
   */
  replaceEntityDefs(defs: readonly EntityDef[]): void {
    const next = new Map<string, EntityDef>();
    for (const d of defs) {
      const cur = this.entityDefs.get(d.id);
      if (cur) replaceInPlace(cur, d);
      next.set(d.id, cur ?? d);
      void this.ensureEntityTexture(d);
    }
    this.entityDefs = next;
    for (const p of this.props) if (!p.local) this.syncActor(p);
    this.rebuildCollisionGrid();
  }

  /** Albedo texture used to draw an entity (falls back to the village tileset). */
  getEntityTexture(def: EntityDef): TextureInfo {
    return this.entityTextures.get(def.albedoUrl) ?? this.texVillage;
  }

  /** Ground tileset texture (falls back to tileset_floor.png while loading / if missing). */
  private get texGround(): TextureInfo {
    return this.entityTextures.get(this.groundTileset) ?? this.texFloor;
  }

  /**
   * Static (non-animated) sprite rect for an entity: texture, UVs, size in px and the downward
   * baseline offset. Animated entities use their idle-down frame. Used by the build-mode ghost.
   */
  getEntityStaticSprite(def: EntityDef): { tex: TextureInfo; uv: [number, number, number, number]; width: number; height: number; offsetY: number } {
    const tex = this.getEntityTexture(def);
    const s = def.sprite;
    const flipped = isSpriteFlipped(def, 'down');
    if (s) {
      return {
        tex,
        uv: this.mirrorUvIf(frameUv(tex, s.idle.cols.down, s.idle.row, s.frameW, s.frameH), flipped),
        width: s.frameW,
        height: s.frameH,
        offsetY: s.footOffset ?? 0,
      };
    }
    const uv = this.mirrorUvIf(uvFromTiles(tex, def.col, def.row, def.w, def.h), flipped);
    return { tex, uv, width: def.w * TILE, height: def.h * TILE, offsetY: 0 };
  }

  /** A new instance uid `<baseId>-<n>` (smallest unused n). */
  private newUid(baseId: string): string {
    let uid = '';
    for (let n = 1; this.usedUids.has((uid = `${baseId}-${n}`)); n++);
    this.usedUids.add(uid);
    return uid;
  }

  /** The instance with uid `uid`, if it's in the scene. */
  findPropByUid(uid: string): PlacedProp | null {
    return this.props.find((p) => p.uid === uid) ?? null;
  }

  /** Every instance (read only), e.g. to list or pick them in editors. */
  get placedProps(): readonly PlacedProp[] {
    return this.props;
  }

  /**
   * Sequence Move to tile / Move in direction: walks instance `uid` to (x, y) (bottom-center px) at `speed` px/s
   * (0 = jump there), ignoring
   * collisions (its collision cells follow it). Its behaviours pause meanwhile; an Actor faces the way it goes and
   * plays its walk animation. Returns a check for "arrived", or null when the instance isn't in the scene.
   */
  moveEntityTo(uid: string, x: number, y: number, speed: number, face?: { x: number; y: number }): (() => boolean) | null {
    const p = this.findPropByUid(uid);
    if (!p) return null;
    const duration = speed > 0 ? Math.hypot(x - p.x, y - p.y) / speed : 0;
    if (duration <= 0 || (x === p.x && y === p.y)) {
      this.scriptedMoves.delete(p);
      this.setPropPosition(p, x, y);
      if (p.actor) {
        p.actor.moving = false;
        if (face) p.actor.face(face.x - x, face.y - y);
      }
      return () => true;
    }
    this.scriptedJumps.delete(p);
    this.scriptedMoves.set(p, { fromX: p.x, fromY: p.y, toX: x, toY: y, duration, t: 0, face });
    if (p.actor) p.actor.face(x - p.x, y - p.y);
    return () => !this.scriptedMoves.has(p);
  }

  /**
   * Where `uid` stands to be next to `targetUid` (Move to entity): feet point (tile bottom centre) of a tile touching
   * the target's footprint (the tiles its collision covers, or its feet tile without collision), the one nearest to
   * the entity, preferring tiles that share a side over diagonal ones and tiles its collision fits on (ground and
   * other props; the walker itself doesn't count). Its own position when it already stands on a side tile; null when
   * either entity is missing.
   */
  approachPoint(uid: string, targetUid: string): { x: number; y: number } | null {
    const p = this.findPropByUid(uid);
    const t = this.findPropByUid(targetUid);
    if (!p || !t || p === t) return null;
    const tileOf = (x: number, y: number) => ({ c: Math.floor(x / TILE), r: Math.ceil(y / TILE) - 1 });
    // Target footprint in tiles
    const tCells = this.getPropCells(t);
    let c0: number, c1: number, r0: number, r1: number;
    if (tCells.length > 0) {
      c0 = r0 = Infinity;
      c1 = r1 = -Infinity;
      for (const cell of tCells) {
        const c = Math.floor((cell.col * COLLISION_CELL) / TILE);
        const r = Math.floor((cell.row * COLLISION_CELL) / TILE);
        c0 = Math.min(c0, c); c1 = Math.max(c1, c);
        r0 = Math.min(r0, r); r1 = Math.max(r1, r);
      }
    } else {
      const ft = tileOf(t.x, t.y);
      c0 = c1 = ft.c;
      r0 = r1 = ft.r;
    }
    const isSide = (c: number, r: number) =>
      ((c === c0 - 1 || c === c1 + 1) && r >= r0 && r <= r1) || ((r === r0 - 1 || r === r1 + 1) && c >= c0 && c <= c1);
    const pt = tileOf(p.x, p.y);
    if (isSide(pt.c, pt.r)) return { x: p.x, y: p.y };

    const grid = this.collisionGrid;
    const fits = (x: number, y: number): boolean => {
      let cells = this.getPropCells({ ...p, x, y });
      if (cells.length === 0) {
        // No collision mask: the tile's own 8 px cells must be walkable
        const cc = Math.floor((x - TILE / 2) / COLLISION_CELL);
        const rr = Math.floor((y - TILE) / COLLISION_CELL);
        cells = [];
        for (let r = 0; r < TILE / COLLISION_CELL; r++) {
          for (let c = 0; c < TILE / COLLISION_CELL; c++) cells.push({ col: cc + c, row: rr + r });
        }
      }
      for (const cell of cells) {
        if (!grid.inBounds(cell.col, cell.row) || grid.isGroundBlocked(cell.col, cell.row)) return false;
        if (grid.getOccupantAt(cell.col, cell.row) !== p.id && grid.isBlocked(cell.col, cell.row)) return false;
      }
      return true;
    };
    let best: { x: number; y: number; score: number } | null = null;
    for (let r = r0 - 1; r <= r1 + 1; r++) {
      for (let c = c0 - 1; c <= c1 + 1; c++) {
        if (c >= c0 && c <= c1 && r >= r0 && r <= r1) continue; // inside the footprint
        const x = c * TILE + TILE / 2;
        const y = (r + 1) * TILE;
        // Blocked tiles only as a last resort, then diagonals after sides, then the nearest
        const score = (fits(x, y) ? 0 : 1e9) + (isSide(c, r) ? 0 : 1e6) + Math.hypot(x - p.x, y - p.y);
        if (!best || score < best.score) best = { x, y, score };
      }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  /**
   * Runs a sequence's Move to tile / Move to entity / Move in direction / Jump node on this scene (game and Sequence editor simulation
   * share it).
   * Returns the arrival check (null: nothing to wait for, or `wait` off).
   */
  runSequenceAction(node: SequenceNodeDef): (() => boolean) | null {
    if (node.type === 'changeScene') {
      const c = node.changeScene;
      if (c?.scene) this.requestTravel(c.scene, c.spawnId);
      return null;
    }
    if (node.type === 'jump') {
      const j = node.jump;
      if (!j?.entity) return null;
      const done = this.jumpEntity(j.entity, j.hops, j.height, j.hopTime);
      if (!done) console.warn(`[Sequence] #${node.id}: entity '${j.entity}' is not in scene '${this.sceneId}'`);
      return j.wait ? done : null;
    }
    if (node.type === 'move') {
      const m = node.move;
      if (!m?.entity || !m.target) return null;
      const arrived = this.moveEntityTo(m.entity, m.target.x, m.target.y, m.speed * TILE);
      if (!arrived) console.warn(`[Sequence] #${node.id}: entity '${m.entity}' is not in scene '${this.sceneId}'`);
      return m.wait ? arrived : null;
    }
    if (node.type === 'moveDir') {
      const m = node.moveDir;
      if (!m?.entity) return null;
      const p = this.findPropByUid(m.entity);
      if (!p) {
        console.warn(`[Sequence] #${node.id}: entity '${m.entity}' is not in scene '${this.sceneId}'`);
        return null;
      }
      const { dx, dy } = moveDirectionStep(m.dir);
      // Stays inside the world (a walk off the edge stops at it)
      const x = Math.max(TILE / 2, Math.min(this.worldWidth - TILE / 2, p.x + dx * m.distance * TILE));
      const y = Math.max(TILE, Math.min(this.worldHeight, p.y + dy * m.distance * TILE));
      const arrived = this.moveEntityTo(m.entity, x, y, m.speed * TILE);
      if (p.actor && (dx !== 0 || dy !== 0)) p.actor.face(dx, dy);
      return m.wait ? arrived : null;
    }
    if (node.type === 'moveTo') {
      const m = node.moveTo;
      if (!m?.entity || !m.target) return null;
      const dest = this.approachPoint(m.entity, m.target);
      const p = this.findPropByUid(m.entity);
      const t = this.findPropByUid(m.target);
      if (!dest || !p || !t) {
        console.warn(`[Sequence] #${node.id}: entity '${m.entity}' or '${m.target}' is not in scene '${this.sceneId}'`);
        return null;
      }
      if (m.speed <= 0 || (dest.x === p.x && dest.y === p.y)) {
        // Jump there (or already beside it)
        const arrived = this.moveEntityTo(m.entity, dest.x, dest.y, 0, { x: t.x, y: t.y });
        return m.wait ? arrived : null;
      }
      // Walk there, following the target if it moves meanwhile
      this.scriptedJumps.delete(p);
      this.scriptedMoves.set(p, { fromX: p.x, fromY: p.y, toX: dest.x, toY: dest.y, duration: 1, t: 0, follow: { target: m.target, speed: m.speed * TILE } });
      if (p.actor) p.actor.animTime = 0;
      const arrived = () => !this.scriptedMoves.has(p);
      return m.wait ? arrived : null;
    }
    return null;
  }

  /** Puts a prop at (x, y) carrying its collision cells along, without any check. */
  private setPropPosition(p: PlacedProp, x: number, y: number): void {
    const oldCells = this.getPropCells(p);
    p.x = x;
    p.y = y;
    const newCells = this.getPropCells(p);
    if (oldCells.length > 0 && (oldCells[0].col !== newCells[0]?.col || oldCells[0].row !== newCells[0]?.row)) {
      this.collisionGrid.clearProp(p.id, oldCells);
      this.collisionGrid.stampProp(p.id, newCells);
    }
  }

  private updateScriptedMoves(dt: number): void {
    for (const [p, m] of this.scriptedMoves) {
      if (!this.props.includes(p)) {
        this.scriptedMoves.delete(p);
        continue;
      }
      if (m.follow) {
        this.updateFollowMove(p, m.follow, dt);
        continue;
      }
      m.t += dt;
      const k = Math.min(1, m.t / m.duration);
      this.setPropPosition(p, m.fromX + (m.toX - m.fromX) * k, m.fromY + (m.toY - m.fromY) * k);
      const a = p.actor;
      if (a) {
        a.moving = k < 1;
        a.animTime += dt;
      }
      if (k >= 1) {
        this.scriptedMoves.delete(p);
        if (a && m.face) a.face(m.face.x - p.x, m.face.y - p.y);
        // A wandering entity stays around where the sequence left it
        a?.get(Wander)?.setHome(p.x, p.y);
      }
    }
  }

  /** One frame of a Move to entity walk: step toward the tile beside the target (it may have moved), arrive there. */
  private updateFollowMove(p: PlacedProp, f: { target: string; speed: number }, dt: number): void {
    const t = this.findPropByUid(f.target);
    const dest = t ? this.approachPoint(p.uid, f.target) : null;
    const a = p.actor;
    if (!t || !dest) {
      this.scriptedMoves.delete(p); // the target is gone: stop where it is
      if (a) a.moving = false;
      return;
    }
    const dx = dest.x - p.x;
    const dy = dest.y - p.y;
    const dist = Math.hypot(dx, dy);
    const step = f.speed * dt;
    if (dist <= step || dist < 0.01) {
      this.setPropPosition(p, dest.x, dest.y);
      this.scriptedMoves.delete(p);
      if (a) {
        a.moving = false;
        a.face(t.x - p.x, t.y - p.y);
        a.get(Wander)?.setHome(p.x, p.y);
      }
      return;
    }
    this.setPropPosition(p, p.x + (dx / dist) * step, p.y + (dy / dist) * step);
    if (a) {
      a.moving = true;
      a.animTime += dt;
      a.face(dx, dy);
    }
  }

  /** Creates a placed prop, with an Actor when its entity has runtime behaviours. */
  private makeProp(stamp: EntityDef, x: number, y: number, baseId = stamp.id, uid?: string): PlacedProp {
    const prop: PlacedProp = { id: this.nextPropId++, uid: uid ?? this.newUid(baseId), baseId, stamp, x, y };
    if (needsActor(stamp)) {
      prop.actor = new Actor(this, prop);
      prop.actor.reset();
    }
    return prop;
  }

  setStressCount(count: number): void {
    const clamped = Math.max(0, Math.min(6000, Math.floor(count)));
    while (this.stressWalkers.length < clamped) {
      const angle = Math.random() * Math.PI * 2;
      const spd = 20 + Math.random() * 45;
      this.stressWalkers.push({
        x: TILE * 2 + Math.random() * (this.worldWidth - TILE * 4),
        y: TILE * 2 + Math.random() * (this.worldHeight - TILE * 4),
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        phase: Math.random() * 10,
      });
    }
    this.stressWalkers.length = clamped;
  }

  getStressCount(): number {
    return this.stressWalkers.length;
  }

  /** Computes the 8x8px sub-tile collision cells occupied by a prop's EntityDef collision mask. */
  getPropCells(p: PlacedProp): TileCell[] {
    const s = p.stamp;
    // Entities that walk with Locomotion (the player, enemies) collide with their feet box, never stamp the grid (a
    // stamp would stay behind where they spawned, and they would start inside their own cells)
    if (getBehaviourParams(s, 'locomotion')) return [];
    const gw = s.w * COLLISION_SUBDIV;
    const gh = s.h * COLLISION_SUBDIV;
    const leftCell = Math.round((p.x - (s.w * TILE) * 0.5) / COLLISION_CELL);
    const topCell = Math.round((p.y + footOffsetOf(s) - s.h * TILE) / COLLISION_CELL);
    const cells: TileCell[] = [];
    const flipped = isCollisionFlipped(s);

    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        if (s.collisionCells[r * gw + (flipped ? gw - 1 - c : c)]) {
          cells.push({ col: leftCell + c, row: topCell + r });
        }
      }
    }
    return cells;
  }

  /** Rebuilds the derived tile collision grid from all placed props (called on load / drag / build). */
  rebuildCollisionGrid(): void {
    this.collisionGrid.clear();
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      const cells = this.getPropCells(p);
      if (cells.length > 0) {
        this.collisionGrid.stampProp(p.id, cells);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Base Builder API (used by BuildController in src/buildMode.ts)
  // ---------------------------------------------------------------------------

  /** Entity definitions the player can build (everything except flat ground decals and the player itself). */
  getBuildableDefs(): EntityDef[] {
    const out: EntityDef[] = [];
    for (const def of this.entityDefs.values()) {
      if (def.category !== 'decal' && !isPlayerEntity(def)) out.push(def);
    }
    return out;
  }

  /** Collision cells a prop of `stamp` would occupy if its bottom-center were placed at (x, y). */
  getCellsFor(stamp: EntityDef, x: number, y: number): TileCell[] {
    return this.getPropCells({ id: -1, uid: '', baseId: stamp.id, stamp, x, y });
  }

  /**
   * Returns true if `stamp` can be placed with its bottom-center at (x, y):
   * the sprite stays inside the world, its collision cells are free, and it doesn't trap the player.
   */
  canPlaceProp(stamp: EntityDef, x: number, y: number): boolean {
    const halfW = (stamp.w * TILE) * 0.5;
    const h = stamp.h * TILE;
    if (x - halfW < 0 || x + halfW > this.worldWidth || y - h < 0 || y > this.worldHeight) return false;

    const cells = this.getCellsFor(stamp, x, y);
    if (!this.collisionGrid.canPlace(cells)) return false;

    // Reject footprints overlapping the player's feet AABB
    return !this.cellsTouchPlayer(cells);
  }

  /** True if any of `cells` overlaps the cells under the player's feet AABB. */
  private cellsTouchPlayer(cells: readonly TileCell[]): boolean {
    const pl = this.player;
    if (!pl) return false;
    const minC = Math.floor((pl.x - pl.halfW) / COLLISION_CELL);
    const maxC = Math.floor((pl.x + pl.halfW - 0.001) / COLLISION_CELL);
    const minR = Math.floor((pl.y - pl.halfH * 2) / COLLISION_CELL);
    const maxR = Math.floor((pl.y - 0.001) / COLLISION_CELL);
    for (const c of cells) {
      if (c.col >= minC && c.col <= maxC && c.row >= minR && c.row <= maxR) return true;
    }
    return false;
  }


  /** Places a new prop and stamps its collision cells. Returns null if the spot is invalid. */
  placeProp(stamp: EntityDef, x: number, y: number): PlacedProp | null {
    if (!this.canPlaceProp(stamp, x, y)) return null;
    const prop = this.makeProp(stamp, x, y);
    this.props.push(prop);
    const cells = this.getPropCells(prop);
    if (cells.length > 0) this.collisionGrid.stampProp(prop.id, cells);
    this.player?.get(Builder)?.celebrate();
    this.spawnSmokeCloud(prop, true);
    return prop;
  }

  /** Removes a prop, clears its collision cells and spawns a smoke cloud over it. */
  destroyProp(prop: PlacedProp): void {
    const idx = this.props.indexOf(prop);
    if (idx < 0) return;
    this.props.splice(idx, 1);
    this.collisionGrid.clearProp(prop.id, this.getPropCells(prop));
    this.spawnSmokeCloud(prop);
    this.onPropDestroyed?.(prop);
    this.onDied(prop);
  }

  /**
   * Prop inside `box` closest to (fromX, fromY), e.g. the one hit by a melee swing or picked up
   * (optionally only props passing `accept`, e.g. throwable ones for lifting).
   */
  findPropInBox(box: WorldBox, fromX: number, fromY: number, accept?: (p: PlacedProp) => boolean): PlacedProp | null {
    const feetX = fromX;
    const feetY = fromY;
    const { x0, y0, x1, y1 } = box;

    // 1. Collision footprint hits (exact, via the sub-tile occupant grid)
    const g = this.collisionGrid;
    let best: PlacedProp | null = null;
    let bestDist = Infinity;
    for (let r = Math.floor(y0 / COLLISION_CELL); r <= Math.floor((y1 - 0.001) / COLLISION_CELL); r++) {
      for (let c = Math.floor(x0 / COLLISION_CELL); c <= Math.floor((x1 - 0.001) / COLLISION_CELL); c++) {
        const id = g.getOccupantAt(c, r);
        if (id < 0) continue;
        const d = Math.hypot((c + 0.5) * COLLISION_CELL - feetX, (r + 0.5) * COLLISION_CELL - feetY);
        if (d >= bestDist) continue;
        const p = this.props.find((q) => q.id === id);
        if (!p || (accept && !accept(p))) continue;
        bestDist = d;
        best = p;
      }
    }
    if (best) return best;

    // 2. Fallback for props without collision cells: overlap with the bottom tile of the sprite
    bestDist = Infinity;
    for (const p of this.props) {
      if (accept && !accept(p)) continue;
      const halfW = (p.stamp.w * TILE) * 0.5;
      if (x1 < p.x - halfW || x0 > p.x + halfW || y1 < p.y - TILE || y0 > p.y) continue;
      const d = Math.hypot(p.x - feetX, p.y - feetY);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  /** Read-only runtime state for debug tooling (src/collisionDebug.ts). */
  getDebugState() {
    return {
      props: this.props as readonly PlacedProp[],
      thrown: this.thrown as readonly ThrownObject[],
      attackBox: this.player?.get(Attack)?.hitBox ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // Lift & throw (entities with `throwable: true`), used by the CarryThrow behaviour
  // ---------------------------------------------------------------------------

  /** Picks a prop up: removes it from the world, frees its collision cells and returns its definition. */
  pickUpProp(prop: PlacedProp): EntityDef | null {
    const idx = this.props.indexOf(prop);
    if (idx < 0) return null;
    this.props.splice(idx, 1);
    this.collisionGrid.clearProp(prop.id, this.getPropCells(prop));
    return prop.stamp;
  }

  /** Starts a thrown object's arc (it shatters creatures where it lands, then becomes a prop again). */
  launchThrown(stamp: EntityDef, x: number, y: number, z: number, vx: number, vy: number, vz: number, gravity: number): void {
    this.thrown.push({ stamp, x, y, z, vx, vy, vz, gravity });
  }

  /**
   * Moves thrown objects along their arc. They land when they touch the ground, or drop right before a
   * solid cell / the world edge.
   */
  private updateThrown(dt: number): void {
    for (let i = this.thrown.length - 1; i >= 0; i--) {
      const t = this.thrown[i];
      const prevX = t.x;
      const prevY = t.y;
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.vz -= t.gravity * dt;
      t.z += t.vz * dt;

      const hitWall = this.collisionGrid.isBlocked(Math.floor(t.x / COLLISION_CELL), Math.floor((t.y - 1) / COLLISION_CELL));
      const outside = t.x < 0 || t.x > this.worldWidth || t.y < 0 || t.y > this.worldHeight;
      if (hitWall || outside) {
        t.x = prevX;
        t.y = prevY;
      }
      if (t.z <= 0 || hitWall || outside) {
        this.thrown.splice(i, 1);
        this.landThrown(t);
      }
    }
  }

  /** Living things a thrown object crushes: animals, characters and anything with a walk cycle (e.g. monsters). */
  private isCreature(def: EntityDef): boolean {
    return def.category === 'animal' || def.category === 'character' || def.sprite?.walk !== undefined;
  }

  /**
   * `prop` was knocked out (punch or thrown object): its On Die action runs (start a sequence, queued behind one
   * already playing, or set a variable) and every Seek Player actor waiting on its entity goes to the player.
   */
  private onDied(prop: PlacedProp): void {
    const victim = prop.stamp;
    this.deadUids.add(prop.uid);
    const onDie = getBehaviourParams(victim, 'onDie');
    if (onDie?.action === 'setVariable') {
      if (onDie.variable) applyVariable(this.variableStores, String(onDie.variable), onDie.op === 'add' ? 'add' : 'set', Number(onDie.value));
    } else if (onDie?.sequence) {
      this.queueSequence(onDie.sequence);
    }
    for (const p of this.props) {
      const seek = p.actor?.get(SeekPlayer);
      if (seek?.matches(victim.id)) seek.trigger();
    }
  }

  /**
   * A thrown object lands: creatures under its footprint are knocked out exactly like a punch (destroyProp),
   * then it becomes a regular prop again at the nearest free spot (snapped to the 8px collision grid).
   */
  private landThrown(t: ThrownObject): void {
    // Landing area: the object's collision footprint, or its bottom tile row if it has none
    const cells = this.getCellsFor(t.stamp, t.x, t.y);
    const halfW = (t.stamp.w * TILE) * 0.5;
    const hitsArea = (x0: number, y0: number, x1: number, y1: number): boolean => {
      if (cells.length === 0) return x1 > t.x - halfW && x0 < t.x + halfW && y1 > t.y - TILE && y0 < t.y;
      for (const c of cells) {
        const cx = c.col * COLLISION_CELL;
        const cy = c.row * COLLISION_CELL;
        if (x1 > cx && x0 < cx + COLLISION_CELL && y1 > cy && y0 < cy + COLLISION_CELL) return true;
      }
      return false;
    };
    for (const p of [...this.props]) {
      // The player isn't crushed by what they throw
      if (!this.isCreature(p.stamp) || p.actor?.get(PlayerInput)) continue;
      // Creature "body" box around its feet (bottom-center anchor)
      if (hitsArea(p.x - 7, p.y - 10, p.x + 7, p.y)) {
        const health = p.actor?.get(Health);
        if (health) health.damage(2, t.x, t.y - 1);
        else this.destroyProp(p);
      }
    }

    const spot = this.findLandingSpot(t);
    if (!spot) {
      // Nowhere to put it at all (fully boxed in): fall back to breaking it
      this.spawnSmokeCloud({ id: -1, uid: '', baseId: t.stamp.id, stamp: t.stamp, x: t.x, y: t.y });
      return;
    }
    const prop = this.makeProp(t.stamp, spot.x, spot.y);
    this.props.push(prop);
    const propCells = this.getPropCells(prop);
    if (propCells.length > 0) this.collisionGrid.stampProp(prop.id, propCells);
    this.spawnSmokeCloud(prop, true);
  }

  /**
   * Nearest valid bottom-center for a landed object: the landing point snapped to the 8px grid, then stepping
   * back toward the thrower, then a small ring search around the landing point.
   */
  private findLandingSpot(t: ThrownObject): { x: number; y: number } | null {
    const C = COLLISION_CELL;
    const halfW = (t.stamp.w * TILE) * 0.5;
    const snap = (x: number, y: number) => ({
      x: Math.round((x - halfW) / C) * C + halfW,
      y: Math.round(y / C) * C,
    });
    const len = Math.hypot(t.vx, t.vy) || 1;
    const bx = -t.vx / len;
    const by = -t.vy / len;
    for (let k = 0; k <= 8; k++) {
      const s = snap(t.x + bx * k * C, t.y + by * k * C);
      if (this.canPlaceProp(t.stamp, s.x, s.y)) return s;
    }
    for (let r = 1; r <= 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const s = snap(t.x + dx * C, t.y + dy * C);
          if (this.canPlaceProp(t.stamp, s.x, s.y)) return s;
        }
      }
    }
    return null;
  }

  /** Smoke cloud over a prop; `dust` = small puffs along the base only (used when a prop is placed). */
  private spawnSmokeCloud(prop: PlacedProp, dust = false): void {
    const w = prop.stamp.w * TILE;
    const h = prop.stamp.h * TILE;
    // Bigger props get more puffs, scattered over the lower 2/3 of the sprite
    const count = dust
      ? 2 + prop.stamp.w
      : Math.min(14, 3 + Math.round((prop.stamp.w * prop.stamp.h) / 2));
    for (let i = 0; i < count; i++) {
      const fx = (Math.random() - 0.5) * w * (dust ? 1.0 : 0.85);
      const fy = dust ? -Math.random() * 4 : -Math.random() * h * 0.7;
      this.smokePuffs.push({
        x: prop.x + fx,
        y: prop.y - 4 + fy,
        vx: fx * 0.6 + (Math.random() - 0.5) * 10,
        vy: -8 - Math.random() * 14,
        delay: i === 0 ? 0 : Math.random() * 0.18,
        age: 0,
        size: dust ? 10 + Math.random() * 6 : 18 + Math.random() * 14 + Math.min(w, h) * 0.12,
      });
    }
  }

  private updateSmoke(dt: number): void {
    let n = 0;
    for (let i = 0; i < this.smokePuffs.length; i++) {
      const s = this.smokePuffs[i];
      if (s.delay > 0) {
        s.delay -= dt;
      } else {
        s.age += dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vx *= Math.exp(-3 * dt);
        s.vy *= Math.exp(-2 * dt);
      }
      if (s.age < SMOKE_LIFETIME) this.smokePuffs[n++] = s;
    }
    this.smokePuffs.length = n;
  }

  /** Picks the frontmost prop (largest Y baseline) whose bounding box contains (worldX, worldY). */
  pickPropAt(worldX: number, worldY: number): PlacedProp | null {
    let best: PlacedProp | null = null;
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      const halfW = (p.stamp.w * TILE) * 0.5;
      const h = p.stamp.h * TILE;
      if (
        worldX >= p.x - halfW &&
        worldX <= p.x + halfW &&
        worldY >= p.y - h &&
        worldY <= p.y
      ) {
        if (!best || p.y >= best.y) best = p;
      }
    }
    return best;
  }

  update(dt: number): void {
    // Behaviours of every instance that has any (a behaviour may remove props, e.g. lifting one)
    for (const p of this.props.slice()) {
      if (!p.actor || !this.props.includes(p) || this.isScripted(p)) continue;
      if (this.isHeld(p)) p.actor.moving = false;
      else p.actor.update(dt);
    }
    this.updateScriptedMoves(dt);
    this.updateScriptedJumps(dt);
    while (!this.sequenceActive && this.queuedSequences.length > 0) {
      if (this.startSequence(this.queuedSequences.shift()!, null)) break;
    }
    if (this.fireflySystem) {
      this.pruneFireflies(this.fireflySystem);
      this.fireflySystem.update(dt);
    }
    this.updateThrown(dt);
    this.updateSmoke(dt);

    // Update optional stress-test walkers
    for (const w of this.stressWalkers) {
      w.x += w.vx * dt;
      w.y += w.vy * dt;
      if (w.x < TILE || w.x > this.worldWidth - TILE) w.vx = -w.vx;
      if (w.y < TILE * 1.5 || w.y > this.worldHeight - TILE) w.vy = -w.vy;
    }
  }

  /**
   * Moves a prop (e.g. a wandering animal) to (nx, ny), carrying its collision cells along with it. Its own cells
   * never block it; the move is refused if its feet or its new footprint would enter another solid or the player's
   * feet box.
   */
  tryMoveProp(p: PlacedProp, nx: number, ny: number): boolean {
    const g = this.collisionGrid;
    const isSolidForMe = (c: number, r: number) => g.isBlocked(c, r) && g.getOccupantAt(c, r) !== p.id;
    if (isSolidForMe(Math.floor(nx / COLLISION_CELL), Math.floor((ny - 1) / COLLISION_CELL))) return false;

    const oldCells = this.getPropCells(p);
    const newCells = this.getPropCells({ ...p, x: nx, y: ny });
    const cellsMoved = oldCells.length > 0
      && (oldCells[0].col !== newCells[0].col || oldCells[0].row !== newCells[0].row);
    if (cellsMoved) {
      for (const c of newCells) {
        if (isSolidForMe(c.col, c.row)) return false;
      }
      if (this.cellsTouchPlayer(newCells)) return false;
      g.clearProp(p.id, oldCells);
      g.stampProp(p.id, newCells);
    }
    p.x = nx;
    p.y = ny;
    return true;
  }

  /** Swaps the horizontal UVs (mirrors the sprite left <-> right) when `mirror` is true. */
  private mirrorUvIf(uv: [number, number, number, number], mirror: boolean): [number, number, number, number] {
    return mirror ? [uv[2], uv[1], uv[0], uv[3]] : uv;
  }

  /**
   * Submits a prop's authored lights: positions are mapped onto where its sprite is drawn (animated frames are
   * shifted by footOffset and mirrored with the frame), with per-prop flicker phase.
   */
  private submitEntityLights(batcher: SpriteBatcher, p: PlacedProp, time: number): void {
    const stamp = p.stamp;
    const s = stamp.sprite;
    const nativeW = stamp.w * TILE;
    const nativeH = stamp.h * TILE;
    const rect = s
      ? { x: p.x - s.frameW * 0.5, y: p.y + (s.footOffset ?? 0) - s.frameH, w: s.frameW, h: s.frameH }
      : { x: p.x - nativeW * 0.5, y: p.y - nativeH, w: nativeW, h: nativeH };
    const mirrored = (s?.mirrorRight === true && p.actor?.faceRight === true) !== isSpriteFlipped(stamp, p.actor?.dir ?? 'down');
    const lights = stamp.lights!;
    for (let li = 0; li < lights.length; li++) {
      const l = lights[li];
      const placed = mirrored ? { ...l, x: nativeW - l.x } : l;
      const r = resolveEntityLight(placed, rect, nativeW, nativeH, time, p.id * 1.7 + li * 2.3);
      batcher.submitLight({
        mode: 'point',
        x: r.x,
        y: r.y,
        height: r.height,
        radius: l.radius,
        directColor: l.color,
        directIntensity: r.intensity,
        shadowColor: l.shadowColor,
        shadowIntensity: l.shadowIntensity,
        castShadow: l.castShadow,
        fogShadow: l.fogShadow,
      });
      if (l.glow) {
        const size = l.glowSize * (0.8 + 0.2 * r.pulse);
        batcher.submit({
          texture: this.texShadow,
          pipelineId: 'fx-additive',
          layer: 4,
          layerName: '4 · Additive VFX',
          x: r.sourceX,
          y: r.sourceY,
          width: size,
          height: size,
          pivotX: 0.5,
          pivotY: 0.5,
          tint: [l.color[0], l.color[1], l.color[2], Math.min(1, 0.35 + 0.65 * r.pulse)],
          uv: [0, 0, 1, 1],
        });
      }
    }
  }

  /** __DEBUG__ editor marker: an arrow over a Spawn Point showing the direction the player faces there (none for Keep). */
  private submitFacingArrow(batcher: SpriteBatcher, p: PlacedProp): void {
    const tex = this.texFacingArrows;
    if (!tex) return;
    const facing = getBehaviourParams(p.stamp, 'spawnPoint')?.facing;
    const frame = FACING_ARROW_FRAMES.indexOf(facing as FacingDir);
    if (frame < 0) return;
    const frameU = 1 / FACING_ARROW_FRAMES.length;
    batcher.submit({
      texture: tex,
      layer: 4,
      layerName: '4 · Editor markers',
      unlit: true,
      x: p.x,
      y: p.y - (p.stamp.h * TILE) / 2,
      width: tex.width / FACING_ARROW_FRAMES.length,
      height: tex.height,
      pivotX: 0.5,
      pivotY: 0.5,
      uv: [frame * frameU, 0, (frame + 1) * frameU, 1],
    });
  }

  /**
   * Draws an instance that moves with Locomotion (the player) from its entity's sheet and behaviour state: walk cycle,
   * swing / throw pose, build celebration, and the object it carries. Does NOT receive vertical Sprite AO.
   */
  private submitCharacter(batcher: SpriteBatcher, pl: Actor, useYSort: boolean, time: number): void {
    const pdef = pl.def;
    const ps = pdef.sprite;
    const ptex = this.getEntityTexture(pdef);
    const fw = ps?.frameW ?? TILE;
    const fh = ps?.frameH ?? TILE;
    const walkCols = ps?.walk?.cols ?? ps?.idle.cols ?? DIR_COL;
    const carry = pl.get(CarryThrow);
    const builder = pl.get(Builder);
    let heroCol = walkCols[pl.dir];
    // Sheets without an attack row (4-row monster sheets) keep walking while they swing
    const hasSwingRow = ptex.height >= (PLAYER_SWING_ROW + 1) * fh;
    let heroRow = hasSwingRow && ((pl.get(Attack)?.swingTimer ?? 0) > 0 || (carry?.throwPoseTimer ?? 0) > 0)
      ? PLAYER_SWING_ROW
      : pl.moving
        ? Math.floor(pl.animTime * (ps?.walk?.fps ?? 9)) % (ps?.walk?.frames ?? 4)
        : (ps?.idle.row ?? 0);
    let heroLift = 0;
    if (builder?.busy) {
      const t = builder.celebrateElapsed;
      const { jumpTime, jumpHeight } = builder.params;
      if (t < jumpTime) {
        heroRow = ps?.jumpRow ?? 5; // jump pose in the facing direction, with a small hop
        heroLift = Math.round(Math.sin((t / jumpTime) * Math.PI) * jumpHeight);
      } else {
        heroRow = PLAYER_CHEER_ROW; // arms raised, facing the camera
        heroCol = PLAYER_CHEER_COL;
      }
    }
    const uv = this.mirrorUvIf(frameUv(ptex, heroCol, heroRow, fw, fh), isSpriteFlipped(pdef, pl.dir));
    // Generic sheets: the frames the actor's Animator picks (src/animator.ts), bottom first (legs, then upper body)
    const frames = ps?.sheet ? pl.animator.frames(time) : [];
    const charShadow = getDirShadow(pdef, pl.dir);
    const shadowSpan = shadowSpanXFromMask(charShadow.cells, pdef.w, pdef.h);
    const heroCmd = (tex: TextureInfo, frUv: [number, number, number, number], w: number, h: number, sortY: number): SpriteCommand => ({
      texture: tex,
      layer: 3,
      layerName: '3 · Y-Sorted World',
      castShadow: pdef.castShadow,
      receiveSpriteAo: false,
      unlit: pdef.unlit,
      volumeShape: pdef.shadowShape,
      volumeDepth: charShadow.depth,
      // Mask authored at w x h tiles, scaled to the drawn frame (as for animated props and the Inspector preview)
      shadowBase: shadowBaseFromMask(charShadow.cells, pdef.w, pdef.h) * (h / (pdef.h * TILE)),
      shadowSpanX: mirrorSpanIf(shadowSpan, frUv[0] > frUv[2]),
      ySort: useYSort,
      sortY,
      x: pl.x,
      y: pl.y - heroLift + (ps?.footOffset ?? 0),
      width: w,
      height: h,
      pivotX: 0.5,
      pivotY: 1.0,
      tint: combatTint(pl),
      uv: frUv,
    });
    const drawn = frames.filter((fr) => this.sheetTexture(fr.image));
    if (drawn.length === 0) {
      batcher.submit(heroCmd(ptex, uv, fw, fh, pl.y));
    } else {
      // Each part just in front of the one under it
      const cmds = new Map<SheetFrame, SpriteCommand>();
      for (const [i, fr] of drawn.entries()) {
        const tex = this.sheetTexture(fr.image)!;
        const cmd = heroCmd(tex, sheetFrameUv(tex, fr), fr.w, fr.h, pl.y + i * 0.1);
        cmds.set(fr, cmd);
        batcher.submit(cmd);
        this.submitSheetLayers(batcher, fr, cmd);
      }
      // The head part over them, its neck on the topmost frame's head anchor (src/animator.ts)
      const head = pl.animator.head(drawn, time);
      const htex = head ? this.sheetTexture(head.frame.image) : null;
      const onCmd = head ? cmds.get(head.on) : undefined;
      if (head && htex && onCmd) {
        batcher.submit(this.headCmd(onCmd, head, htex, pl.y + drawn.length * 0.1));
      }
    }

    // Lifted object held over the player's head (interpolates up while playing a lift animation)
    const carried = carry?.carried;
    if (carry && carried) {
      const spr = this.getEntityStaticSprite(carried);
      const carryH = 4 + (carry.params.carryHeight - 4) * carry.liftProgress;
      batcher.submit({
        texture: spr.tex,
        layer: 3,
        layerName: '3 · Y-Sorted World',
        upright: true,
        receiveSpriteAo: false,
        unlit: carried.unlit,
        ySort: useYSort,
        sortY: pl.y + 0.5,
        x: pl.x,
        y: pl.y - heroLift - carryH + spr.offsetY,
        width: spr.width,
        height: spr.height,
        pivotX: 0.5,
        pivotY: 1.0,
        uv: spr.uv,
      });
    }
  }

  /** Draws an entity that uses a character-style spritesheet (idle pose / walk cycle per direction). */
  private submitAnimatedProp(
    batcher: SpriteBatcher,
    p: PlacedProp,
    s: NonNullable<EntityDef['sprite']>,
    useYSort: boolean,
    time: number,
  ): void {
    const tex = this.getEntityTexture(p.stamp);
    const a = p.actor;
    const dir = a?.dir ?? 'down';
    const shadow = getDirShadow(p.stamp, dir); // per-facing footprint (falls back to the base one)
    const mirrored = (s.mirrorRight === true && a?.faceRight === true) !== isSpriteFlipped(p.stamp, dir);
    let col = s.idle.cols[dir];
    let row = s.idle.row;
    let lift = 0; // px the sprite is raised off the ground (hops)
    const seek = a?.get(SeekPlayer);
    if (a?.moving && s.walk) {
      const frame = Math.floor(a.animTime * s.walk.fps) % s.walk.frames;
      if (s.walk.cols) {
        // One column per direction, frames going down
        col = s.walk.cols[dir];
        row = frame;
      } else {
        row = s.walk.rows?.[dir] ?? row;
        col = frame;
      }
    } else if (this.scriptedJumps.has(p)) {
      // Jump node: same hop as Seek Player's (jump pose if the sheet has one, sine arc per hop)
      lift = this.scriptedLift(p);
      if (s.jumpRow !== undefined) {
        row = s.jumpRow;
        col = s.walk?.cols?.[dir] ?? col;
      }
    } else if (seek && seek.hopTimer > 0) {
      // Hop: jump pose (if the sheet has one) and a sine arc per hop
      const { hopTime, hopHeight } = seek.params;
      const t = seek.hopElapsed;
      lift = Math.round(Math.sin(((t % hopTime) / hopTime) * Math.PI) * hopHeight);
      if (s.jumpRow !== undefined) {
        row = s.jumpRow;
        col = s.walk?.cols?.[dir] ?? col;
      }
    } else if (s.loop && s.loop.frames > 1 && s.loop.fps > 0) {
      // Per-prop phase offset so identical looping props (e.g. several fires) don't flicker in sync
      const step = Math.floor((time + p.id * 0.37) * s.loop.fps) % s.loop.frames;
      if (s.loop.axis === 'col') row += step;
      else col += step;
    }
    let uv = this.mirrorUvIf(frameUv(tex, col, row, s.frameW, s.frameH), mirrored);
    let drawW = s.frameW;
    let drawH = s.frameH;
    let sheetMirror = mirrored;
    let sheetFrame: SheetFrame | null = null;
    if (s.sheet) {
      // Generic sheet: walk while moving, jump while hopping, else idle (per-prop phase so twins don't sync)
      const hopping = this.scriptedJumps.has(p) || (!!seek && seek.hopTimer > 0);
      let fr: SheetFrame | null = null;
      if (a?.moving) fr = entitySheetFrame(p.stamp, 'walk', dir, a.animTime * 1000);
      else if (hopping) fr = entitySheetFrame(p.stamp, 'jump', dir, (seek?.hopElapsed ?? 0) * 1000);
      if (!fr) fr = entitySheetFrame(p.stamp, 'idle', dir, (time + p.id * 0.37) * 1000);
      if (fr) {
        uv = sheetFrameUv(tex, fr);
        drawW = fr.w;
        drawH = fr.h;
        sheetMirror = fr.mirror;
      }
      sheetFrame = fr;
    }
    const cmd: SpriteCommand = {
      texture: tex,
      layer: 3,
      layerName: '3 · Y-Sorted World',
      castShadow: p.stamp.castShadow,
      receiveSpriteAo: p.stamp.receiveSpriteAo,
      unlit: p.stamp.unlit,
      upright: p.stamp.category !== 'decal',
      volumeShape: p.stamp.shadowShape,
      volumeDepth: shadow.depth,
      // Mask is authored at the entity's w x h tiles; scale it to the rendered frame height
      shadowBase: shadowBaseFromMask(shadow.cells, p.stamp.w, p.stamp.h) * (s.frameH / (p.stamp.h * TILE)),
      shadowSpanX: mirrorSpanIf(shadowSpanXFromMask(shadow.cells, p.stamp.w, p.stamp.h), sheetMirror),
      ySort: useYSort,
      sortY: p.y,
      x: p.x,
      y: p.y + (s.footOffset ?? 0) - lift,
      width: drawW,
      height: drawH,
      pivotX: 0.5,
      pivotY: 1.0,
      tint: a ? combatTint(a) : undefined,
      uv,
    };
    batcher.submit(cmd);
    this.submitSheetLayers(batcher, sheetFrame, cmd);
  }

  /** Texture of a sheet image (an entity's albedo or a part's sheet), or null while it loads (it starts loading). */
  private sheetTexture(url: string): TextureInfo | null {
    const tex = this.entityTextures.get(url);
    if (tex) return tex;
    if (!this.requestedLayerTextures.has(url)) {
      this.requestedLayerTextures.add(url);
      void this.ensureTexture(url);
    }
    return null;
  }

  /** Layer images already asked for (each is loaded once; one that fails isn't retried every frame). */
  private readonly requestedLayerTextures = new Set<string>();

  /**
   * The head sprite of a character drawn in parts, placed on the frame drawn with `on` (`head.dx` / `dy` from that
   * frame's top-left), sorted at `sortY`. It casts its part of the character's shadow from the same footprint: the
   * shadow base and span are moved into the head quad's own frame.
   */
  private headCmd(on: SpriteCommand, head: HeadPlacement, tex: TextureInfo, sortY: number): SpriteCommand {
    const { frame: fr, on: onFrame } = head;
    const left = on.x - onFrame.w * 0.5;
    const top = on.y - onFrame.h;
    const hx = left + head.dx;
    const hy = top + head.dy;
    const span = on.shadowSpanX ?? [0, 1];
    const toHead = (f: number) => Math.max(0, Math.min(1, (left + f * onFrame.w - hx) / fr.w));
    return {
      ...on,
      texture: tex,
      uv: sheetFrameUv(tex, fr),
      x: hx + fr.w * 0.5,
      y: hy + fr.h,
      width: fr.w,
      height: fr.h,
      sortY,
      // Same footprint as the body: its base measured from the head quad's bottom, its depth in the same world px
      shadowBase: Math.max(0, (on.shadowBase ?? 0) - (on.y - (hy + fr.h))),
      shadowSpanX: [toHead(span[0]), toHead(span[1])],
      volumeDepth: Math.min(0.78, ((on.volumeDepth ?? 0.32) * onFrame.h) / fr.h),
    };
  }

  /**
   * Draws the layers of a generic-sheet frame (the Sprite editor's Layers, e.g. a pickaxe over the
   * strike) over the sprite drawn with `cmd`: same place, size and mirroring, sorted just in front of it, no shadow of
   * their own. A layer image is loaded the first time it's needed and shows from then on.
   */
  private submitSheetLayers(batcher: SpriteBatcher, fr: SheetFrame | null, cmd: SpriteCommand): void {
    if (!fr?.layers) return;
    for (const [i, l] of fr.layers.entries()) {
      const tex = this.entityTextures.get(l.image);
      if (!tex) {
        if (!this.requestedLayerTextures.has(l.image)) {
          this.requestedLayerTextures.add(l.image);
          void this.ensureTexture(l.image);
        }
        continue;
      }
      batcher.submit({
        ...cmd,
        texture: tex,
        castShadow: false,
        // In the strip's order (the Sprite editor's layer list, bottom first), each just in front of the one before
        sortY: (cmd.sortY ?? 0) + 0.25 + i * 0.01,
        uv: sheetFrameUv(tex, { ...l, mirror: fr.mirror }),
      });
    }
  }

  render(batcher: SpriteBatcher, time: number): void {
    // --- Layer 0: Base Ground Grid (tileset_floor.png -> batches into 1 draw call!) ---
    for (const t of this.groundTiles) {
      // Turned tiles rotate around their center (quarter turns keep the quad on the pixel grid)
      const turned = (t.rot ?? 0) !== 0;
      batcher.submit({
        texture: this.texGround,
        layer: 0,
        layerName: '0 · Ground Floor',
        x: turned ? t.x + TILE * 0.5 : t.x,
        y: turned ? t.y + TILE * 0.5 : t.y,
        width: TILE,
        height: TILE,
        pivotX: turned ? 0.5 : 0,
        pivotY: turned ? 0.5 : 0,
        rotation: turned ? (t.rot! * Math.PI) / 2 : 0,
        uv: mirroredUv(uvFromTiles(this.texGround, t.col, t.row, 1, 1), t.flipH, t.flipV),
      });
    }

    // --- Layer 1: Deco layer (flat decorations from the deco sets, public/data/decosets/) ---
    for (const d of this.decos) this.submitDeco(batcher, d);
    if (__DEBUG__ && this.decoGhost) this.submitDeco(batcher, this.decoGhost, [1, 1, 1, 0.6]);

    // --- Layer 2: Fallback Blob Shadow (only used when master Lighting is turned OFF) ---
    const blobPl = this.player;
    if (!batcher.lighting.enabled && blobPl && !(__DEBUG__ && this.hideEntities?.())) {
      batcher.submit({
        texture: this.texShadow,
        layer: 2,
        layerName: '2 · Blob Shadows',
        x: blobPl.x,
        y: blobPl.y + 1,
        width: this.texShadow.width,
        height: this.texShadow.height,
        pivotX: 0.5,
        pivotY: 0.65,
        tint: [1, 1, 1, 0.65],
        uv: [0, 0, 1, 1],
      });
    }

    // --- Layer 3: Y-Sorted World (Village buildings/trees/statues + Player + Stress clones) ---
    // Every upright sprite in Layer 3 sets `castShadow: true` so Pass 1 projects its animated silhouette!
    const useYSort = this.enableYSort;
    const hideEntities = __DEBUG__ && !!this.hideEntities?.();

    for (const p of hideEntities ? [] : this.props) {
      if (p.actor?.get(Firefly)) continue; // drawn by the firefly system (Layer 4)
      // Scene exits / spawn points: invisible markers, shown only while editing
      if (isTriggerEntity(p.stamp) && !(__DEBUG__ && this.showTriggerMarkers)) continue;
      if (p.actor?.get(Health)?.blinkHidden) continue;
      if (__DEBUG__ && this.showTriggerMarkers) this.submitFacingArrow(batcher, p);
      if (p.actor?.get(Locomotion)) {
        this.submitCharacter(batcher, p.actor, useYSort, time);
        continue;
      }
      const s = p.stamp.sprite;
      if (s) {
        this.submitAnimatedProp(batcher, p, s, useYSort, time);
        continue;
      }
      const flipped = isSpriteFlipped(p.stamp);
      batcher.submit({
        texture: this.getEntityTexture(p.stamp),
        layer: 3,
        layerName: '3 · Y-Sorted World',
        castShadow: p.stamp.castShadow,
        receiveSpriteAo: p.stamp.receiveSpriteAo,
        unlit: p.stamp.unlit,
        upright: p.stamp.category !== 'decal',
        volumeShape: p.stamp.shadowShape,
        volumeDepth: p.stamp.shadowDepth,
        shadowBase: shadowBaseFromMask(p.stamp.shadowCells, p.stamp.w, p.stamp.h),
        shadowSpanX: mirrorSpanIf(shadowSpanXFromMask(p.stamp.shadowCells, p.stamp.w, p.stamp.h), flipped),
        ySort: useYSort,
        sortY: p.y,
        x: p.x,
        y: p.y,
        width: p.stamp.w * TILE,
        height: p.stamp.h * TILE,
        pivotX: 0.5,
        pivotY: 1.0,
        tint: isTriggerEntity(p.stamp) ? TRIGGER_TINT : p.actor ? combatTint(p.actor) : undefined,
        uv: this.mirrorUvIf(uvFromTiles(this.getEntityTexture(p.stamp), p.stamp.col, p.stamp.row, p.stamp.w, p.stamp.h), flipped),
      });
    }

    // Stress-test walkers (cast shadows, but do NOT receive vertical Sprite AO)
    for (let i = 0; i < (hideEntities ? 0 : this.stressWalkers.length); i++) {
      const w = this.stressWalkers[i];
      const dirCol = Math.abs(w.vx) > Math.abs(w.vy) ? (w.vx < 0 ? 2 : 3) : (w.vy < 0 ? 1 : 0);
      const frameRow = Math.floor((time + w.phase) * 8) % 4;
      batcher.submit({
        texture: this.texHero,
        layer: 3,
        layerName: '3 · Y-Sorted World',
        castShadow: true,
        receiveSpriteAo: false,
        volumeShape: 'cylinder',
        volumeDepth: 0.25,
        ySort: useYSort,
        sortY: w.y,
        x: w.x,
        y: w.y,
        width: TILE,
        height: TILE,
        pivotX: 0.5,
        pivotY: 1.0,
        tint: VillageLevel.WALKER_TINT,
        uv: this.heroUvs[dirCol][frameRow],
      });
    }

    // Thrown objects: soft blob shadow on the ground (shrinks with height) + the object raised by z
    for (const t of hideEntities ? [] : this.thrown) {
      const spr = this.getEntityStaticSprite(t.stamp);
      const k = Math.max(0.4, 1 - t.z / 60);
      batcher.submit({
        texture: this.texShadow,
        layer: 2,
        layerName: '2 · Blob Shadows',
        x: t.x,
        y: t.y,
        width: spr.width * 0.8 * k,
        height: spr.width * 0.35 * k,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: [1, 1, 1, 0.55 * k],
        uv: [0, 0, 1, 1],
      });
      batcher.submit({
        texture: spr.tex,
        layer: 3,
        layerName: '3 · Y-Sorted World',
        upright: true,
        receiveSpriteAo: false,
        unlit: t.stamp.unlit,
        ySort: useYSort,
        sortY: t.y,
        x: t.x,
        y: t.y - t.z + spr.offsetY,
        width: spr.width,
        height: spr.height,
        pivotX: 0.5,
        pivotY: 1.0,
        uv: spr.uv,
      });
    }

    // --- Layer 4: Additive VFX Point-Light Torch Orb ---
    if (batcher.lighting.enabled && batcher.lighting.mode === 'point') {
      const [lr, lg, lb] = batcher.lighting.lightColor;
      batcher.submit({
        texture: this.texShadow,
        pipelineId: 'fx-additive',
        layer: 4,
        layerName: '4 · Additive VFX',
        x: batcher.lighting.pointLightX,
        y: batcher.lighting.pointLightY,
        width: 34,
        height: 34,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: [lr, lg, lb, 1.0],
        uv: [0, 0, 1, 1],
      });
    }
    // --- Layer 4: Entity lights (torches, lamps...) + their additive glow orbs ---
    if (batcher.lighting.enabled && !hideEntities) {
      for (const p of this.props) {
        if (p.stamp.lights && !p.actor?.get(Firefly)) this.submitEntityLights(batcher, p, time);
      }
    }
    // --- Layer 4: Fireflies (additive sparkles + their lights, in each firefly's color) ---
    if (this.fireflySystem && !hideEntities) {
      // Pruned here too: the simulation doesn't run while the editor is stopped, rendering does
      this.pruneFireflies(this.fireflySystem);
      this.fireflySystem.render(batcher, (def) => this.getEntityStaticSprite(def), this.texShadow, batcher.lighting.enabled);
    }
    // --- Layer 4: Smoke clouds from destroyed props (alpha-blended, drawn above the Y-sorted world) ---
    const smokeFrameU = SMOKE_FRAME_PX / this.texSmoke.width;
    for (const s of this.smokePuffs) {
      if (s.delay > 0) continue;
      const frame = Math.min(SMOKE_FRAMES - 1, Math.floor(s.age * SMOKE_FPS));
      const fade = 1 - Math.max(0, (s.age / SMOKE_LIFETIME - 0.6) / 0.4);
      batcher.submit({
        texture: this.texSmoke,
        layer: 4,
        layerName: '4 · Smoke FX',
        x: s.x,
        y: s.y,
        width: s.size,
        height: s.size,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: [1, 1, 1, fade],
        uv: [frame * smokeFrameU, 0, (frame + 1) * smokeFrameU, 1],
      });
    }

    // --- Layer 5 (__DEBUG__): Collision debug overlay (Inspector > Scene, or F2) ---
    if (__DEBUG__ && this.showColliders) {
      renderCollisionDebug(this, batcher);
    } else if (__DEBUG__) {
      clearCollisionReport();
    }
  }
}

/** Scene Exit / Spawn Point entities and the 'trigger' category (cutscene zones): drawn only as editor markers. */
function isTriggerEntity(def: EntityDef): boolean {
  return def.category === 'trigger' || hasBehaviour(def, 'sceneExit') || hasBehaviour(def, 'spawnPoint');
}

const TRIGGER_TINT: [number, number, number, number] = [0.6, 0.9, 1, 0.55];
/** __DEBUG__ Spawn Point facing arrows: one 16×16 frame per direction, in this order. */
const FACING_ARROWS_URL = '/assets/editor/facing_arrows.png';
const FACING_ARROW_FRAMES: readonly FacingDir[] = ['down', 'up', 'left', 'right'];
const HURT_TINT: [number, number, number, number] = [1, 0.35, 0.35, 1];
const WINDUP_TINT: [number, number, number, number] = [1, 0.55, 0.45, 1];

/** Red flash right after a hit, blinking red during an enemy's wind-up; undefined = no tint. */
function combatTint(a: Actor): [number, number, number, number] | undefined {
  if ((a.get(Health)?.flash ?? 0) > 0) return HURT_TINT;
  if (a.get(EnemyChase)?.telegraphing && Math.floor(performance.now() / 70) % 2 === 0) return WINDUP_TINT;
  return undefined;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Turns `target` into a copy of `source` while keeping the object (everything holding it sees the new values). */
function replaceInPlace(target: EntityDef, source: EntityDef): void {
  const next = cloneEntity(source);
  for (const k of Object.keys(target) as (keyof EntityDef)[]) delete target[k];
  Object.assign(target, next);
}
