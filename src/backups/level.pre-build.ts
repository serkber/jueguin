// Abandoned Village test level using:
//   - public/library/ninja-world/map/tileset_village_abandoned.png (buildings, ruins, trees, statues, props)
//   - public/library/ninja-world/map/tileset_floor.png (companion forest grass & dirt paths)
//   - public/library/ninja-adventure/characters/7.png (player & optional stress-test clones)
//   - public/library/ninja-world/character/Shadow.png (character drop shadow)
// No collisions enabled yet so the player can walk freely in front of and behind every prop to test Y-sorting.

import { loadTextureInfo, type TextureInfo } from './gpu';
import type { SpriteBatcher } from './spriteBatcher';
import { isDown } from './input';
import { COLLISION_SOLID, TileCollisionGrid, type TileCell } from './collision';
import {
  ENTITY_CELL_PX,
  ENTITY_SUBDIV,
  ENTITY_TILE,
  loadEntityMapAsync,
  type EntityDef,
} from './entities';

export const TILE = ENTITY_TILE;
export const COLLISION_SUBDIV = ENTITY_SUBDIV; // 8x8px sub-tile collision cells (2x2 per 16px visual tile)
export const COLLISION_CELL = ENTITY_CELL_PX;

export type LevelId = 'village' | 'preview';

export const LEVEL_LIST: { id: LevelId; name: string }[] = [
  { id: 'village', name: 'Abandoned Village' },
  { id: 'preview', name: 'Preview (3 Props)' },
];

export interface PlacedProp {
  id: number;
  stamp: EntityDef;
  x: number; // bottom-center world X in pixels
  y: number; // bottom-center world Y in pixels (also Y-sort baseline!)
}

interface GroundTile {
  col: number;
  row: number;
  x: number; // top-left world X
  y: number; // top-left world Y
}

export interface FireflyLightSettings {
  castShadows: boolean;
  intensity: number;
  shadowColor: [number, number, number];
  shadowIntensity: number;
  radius: number;
  avgZ: number;
  zAmp: number;
  speedScale: number;
  windAngleDeg: number;
}

interface Firefly {
  x: number;
  y: number;
  driftSpeed: number;
  flutterAmp: number;
  flutterFreq: number;
  zOffset: number;
  zSpeed: number;
  zPhase: number;
  phase: number;
  rgb: [number, number, number];
  color: [number, number, number, number];
}

const FIREFLY_PALETTE: [number, number, number][] = [
  [1.00, 0.78, 0.24], // warm gold
  [0.22, 0.92, 1.00], // electric cyan
  [1.00, 0.34, 0.72], // neon magenta
  [0.32, 1.00, 0.56], // emerald green
  [1.00, 0.48, 0.22], // coral amber
  [0.64, 0.44, 1.00], // soft violet
  [0.42, 0.76, 1.00], // sky azure
  [0.86, 1.00, 0.28], // lime chartreuse
  [1.00, 0.32, 0.38], // ruby crimson
  [0.24, 1.00, 0.84], // seafoam mint
  [1.00, 0.66, 0.88], // blossom pink
  [1.00, 0.90, 0.48], // pale lemon
];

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

export class VillageLevel {
  mapCols = 34;
  mapRows = 24;
  worldWidth = this.mapCols * TILE;
  worldHeight = this.mapRows * TILE;
  currentLevelId: LevelId = 'village';

  readonly player = {
    x: 17 * TILE,
    y: 13 * TILE,
    halfW: 5, // AABB half-width at feet (10x8 px box)
    halfH: 4, // AABB half-height at feet
    speed: 78, // world pixels/sec (~4.9 tiles/sec, classic 16-bit RPG pace)
    dir: 'down' as FacingDir,
    animTime: 0,
    moving: false,
    attackTimer: 0,
  };

  showFireflies = false;
  enableYSort = true;
  collisionsEnabled = true;
  showColliders = false;
  collisionGrid = new TileCollisionGrid(34 * COLLISION_SUBDIV, 24 * COLLISION_SUBDIV, COLLISION_CELL);
  private nextPropId = 1;
  private entityDefs: Map<string, EntityDef>;
  private fireflyTime = 0;
  readonly fireflyLights: FireflyLightSettings = {
    castShadows: true,
    intensity: 1.25,
    shadowColor: [0.06, 0.08, 0.22],
    shadowIntensity: 0.0,
    radius: 46,
    avgZ: 28,
    zAmp: 14,
    speedScale: 1.0,
    windAngleDeg: 15,
  };
  private stressWalkers: StressWalker[] = [];

  private groundTiles: GroundTile[] = [];
  private groundDecals: GroundTile[] = [];
  private props: PlacedProp[] = [];
  private fireflies: Firefly[] = [];
  private readonly heroUvs: [number, number, number, number][][] = [];
  private static readonly WALKER_TINT: [number, number, number, number] = [0.85, 0.95, 1.0, 1.0];

  private constructor(
    readonly texVillage: TextureInfo,
    readonly texFloor: TextureInfo,
    readonly texHero: TextureInfo,
    readonly texShadow: TextureInfo,
    entityDefs: Map<string, EntityDef>,
  ) {
    this.entityDefs = entityDefs;
    for (let col = 0; col < 4; col++) {
      const colUvs: [number, number, number, number][] = [];
      for (let row = 0; row < 5; row++) {
        colUvs.push(uvFromTiles(texHero, col, row, 1, 1));
      }
      this.heroUvs.push(colUvs);
    }
    this.setLevel('village');
  }

  setLevel(id: LevelId): void {
    this.currentLevelId = id;
    this.groundTiles.length = 0;
    this.groundDecals.length = 0;
    this.props.length = 0;
    this.fireflies.length = 0;
    this.nextPropId = 1;

    if (id === 'preview') {
      this.mapCols = 16;
      this.mapRows = 12;
      this.worldWidth = this.mapCols * TILE;
      this.worldHeight = this.mapRows * TILE;
      this.collisionGrid = new TileCollisionGrid(this.mapCols * COLLISION_SUBDIV, this.mapRows * COLLISION_SUBDIV, COLLISION_CELL);
      this.buildPreviewLayout();
      this.player.x = 8 * TILE;
      this.player.y = 9.5 * TILE;
    } else {
      this.mapCols = 34;
      this.mapRows = 24;
      this.worldWidth = this.mapCols * TILE;
      this.worldHeight = this.mapRows * TILE;
      this.collisionGrid = new TileCollisionGrid(this.mapCols * COLLISION_SUBDIV, this.mapRows * COLLISION_SUBDIV, COLLISION_CELL);
      this.buildVillageLayout();
      this.player.x = 17 * TILE;
      this.player.y = 13 * TILE;
    }
    this.rebuildCollisionGrid();

    this.player.dir = 'down';
    this.player.moving = false;
    this.player.animTime = 0;

    // Keep any active stress-test walkers inside the new level bounds
    for (const w of this.stressWalkers) {
      w.x = Math.max(TILE * 2, Math.min(this.worldWidth - TILE * 2, w.x));
      w.y = Math.max(TILE * 2, Math.min(this.worldHeight - TILE * 2, w.y));
    }
  }

  static async load(device: GPUDevice): Promise<VillageLevel> {
    const [texVillage, texVillageNormal, texFloor, texHero, texShadow, entityDefs] = await Promise.all([
      loadTextureInfo(device, '/library/ninja-world/map/tileset_village_abandoned.png', 'tileset_village_abandoned.png'),
      loadTextureInfo(device, '/library/ninja-world/map/tileset_village_abandoned_n.png', 'tileset_village_abandoned_n.png'),
      loadTextureInfo(device, '/library/ninja-world/map/tileset_floor.png', 'tileset_floor.png'),
      loadTextureInfo(device, '/library/ninja-adventure/characters/7.png', 'characters/7.png'),
      loadTextureInfo(device, '/library/ninja-world/character/Shadow.png', 'Shadow.png'),
      loadEntityMapAsync(),
    ]);
    texVillage.normalMap = texVillageNormal;
    return new VillageLevel(texVillage, texFloor, texHero, texShadow, entityDefs);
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
    const gw = s.w * COLLISION_SUBDIV;
    const gh = s.h * COLLISION_SUBDIV;
    const leftCell = Math.round((p.x - (s.w * TILE) * 0.5) / COLLISION_CELL);
    const topCell = Math.round((p.y - s.h * TILE) / COLLISION_CELL);
    const cells: TileCell[] = [];

    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        if (s.collisionCells[r * gw + c]) {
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

  private buildVillageLayout(): void {
    // Deterministic PRNG so the village looks identical every reload
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    // Dirt road mask: central plaza + crossroad paths leading north/south/east/west
    const isDirt = (c: number, r: number): boolean => {
      const inPlaza = c >= 13 && c <= 20 && r >= 10 && r <= 15;
      const inHorizRoad = r >= 12 && r <= 13 && c >= 3 && c <= 30;
      const inVertRoad = c >= 16 && c <= 17 && r >= 4 && r <= 21;
      return inPlaza || inHorizRoad || inVertRoad;
    };

    const grassVariants: [number, number][] = [
      [11, 12], [11, 12], [11, 12], [15, 12],
      [12, 12], [13, 12], [14, 12],
    ];

    const ent = (id: string): EntityDef => this.entityDefs.get(id)!;

    // Build ground tile grid using 3x3 grass-to-dirt autotile box (cols 11..13, rows 7..9)
    for (let r = 0; r < this.mapRows; r++) {
      for (let c = 0; c < this.mapCols; c++) {
        let col = 11, row = 12;
        if (isDirt(c, r)) {
          const n = isDirt(c, r - 1);
          const s = isDirt(c, r + 1);
          const w = isDirt(c - 1, r);
          const e = isDirt(c + 1, r);

          const dx = !w ? 0 : !e ? 2 : 1;
          const dy = !n ? 0 : !s ? 2 : 1;
          col = 11 + dx;
          row = 7 + dy;

          // Occasional pebble detail inside pure interior dirt tiles
          if (dx === 1 && dy === 1 && rand() < 0.14) {
            col = rand() < 0.5 ? 11 : 12;
            row = 11;
          }
        } else {
          const pick = grassVariants[Math.floor(rand() * grassVariants.length)];
          col = pick[0];
          row = pick[1];

          // Scatter flat tufts and stepping stones from tileset_village_abandoned
          if (rand() < 0.1) {
            const decalIds = ['grassTuftA', 'grassTuftB', 'pebblesA', 'pebblesB', 'pebblesC'];
            const d = ent(decalIds[Math.floor(rand() * decalIds.length)]);
            this.groundDecals.push({ col: d.col, row: d.row, x: c * TILE, y: r * TILE });
          }
        }
        this.groundTiles.push({ col, row, x: c * TILE, y: r * TILE });
      }
    }

    // Place abandoned village buildings, shrines, statues, wells, ruins & surrounding forest trees
    const addProp = (id: string, tileX: number, tileY: number) => {
      const stamp = ent(id);
      if (!stamp) return;
      this.props.push({
        id: this.nextPropId++,
        stamp,
        x: tileX * TILE,
        y: tileY * TILE,
      });
    };

    // Main village buildings around the central plaza
    addProp('cabinWood', 10, 10.5);
    addProp('cottageMoss', 23.5, 10.5);
    addProp('stoneArch', 17, 4.5);
    addProp('ruinShackA', 9.5, 17.5);
    addProp('ruinShackB', 24, 18);

    // Ancient statues, shrine & well inside/around the plaza
    addProp('frogStatue', 17, 12.2);
    addProp('golemStatue', 14.2, 9.5);
    addProp('wellCovered', 20.5, 15);
    addProp('wellOpen', 13.5, 15.5);
    addProp('pillarTall', 15, 6);
    addProp('pillarShort', 19, 6);
    addProp('ruinedFence', 11.5, 11.5);
    addProp('ruinedFence', 22.5, 11.5);

    // Forest perimeter & overgrown trees/trunks/boulders (great for walking behind/in front of!)
    addProp('treeTriple', 4, 5);
    addProp('treeTripleMoss', 8.5, 4.5);
    addProp('treeTriple', 25.5, 4.8);
    addProp('treeTripleMoss', 30, 5.5);

    addProp('treeTripleMoss', 3.5, 11);
    addProp('treeTriple', 30.5, 11.2);
    addProp('treeTriple', 4.2, 21);
    addProp('treeTripleMoss', 11.5, 22);
    addProp('treeTriple', 22.5, 22.2);
    addProp('treeTripleMoss', 29.8, 21.5);

    addProp('giantTrunk', 6.5, 16);
    addProp('giantTrunk', 27.5, 16.5);
    addProp('treeSingle', 6.5, 8.5);
    addProp('treeSingleMoss', 27.5, 8.5);
    addProp('treeSingle', 14, 19.5);
    addProp('treeSingleMoss', 20, 19.8);

    addProp('boulder', 7, 19.5);
    addProp('boulder', 26.5, 20);
    addProp('stumpA', 12, 14.5);
    addProp('stumpB', 21.5, 13.8);

    // 12 colored fireflies drifting across the village with the wind, wrapping at map bounds & oscillating in Z
    for (let i = 0; i < 12; i++) {
      const rgb = FIREFLY_PALETTE[i % FIREFLY_PALETTE.length];
      this.fireflies.push({
        x: (2 + rand() * (this.mapCols - 4)) * TILE,
        y: (3 + rand() * (this.mapRows - 6)) * TILE,
        driftSpeed: 18 + rand() * 14,
        flutterAmp: 8 + rand() * 10,
        flutterFreq: 1.2 + rand() * 1.4,
        zOffset: (rand() - 0.5) * 10,
        zSpeed: 1.1 + rand() * 1.3,
        zPhase: rand() * Math.PI * 2,
        phase: rand() * Math.PI * 2,
        rgb,
        color: [rgb[0], rgb[1], rgb[2], 0.95],
      });
    }
  }

  private buildPreviewLayout(): void {
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const isDirt = (c: number, r: number): boolean =>
      c >= 4 && c <= 11 && r >= 4 && r <= 8;

    const grassVariants: [number, number][] = [
      [11, 12], [11, 12], [11, 12], [15, 12],
      [12, 12], [13, 12], [14, 12],
    ];

    for (let r = 0; r < this.mapRows; r++) {
      for (let c = 0; c < this.mapCols; c++) {
        let col = 11, row = 12;
        if (isDirt(c, r)) {
          const n = isDirt(c, r - 1);
          const s = isDirt(c, r + 1);
          const w = isDirt(c - 1, r);
          const e = isDirt(c + 1, r);
          const dx = !w ? 0 : !e ? 2 : 1;
          const dy = !n ? 0 : !s ? 2 : 1;
          col = 11 + dx;
          row = 7 + dy;
          if (dx === 1 && dy === 1 && rand() < 0.12) {
            col = rand() < 0.5 ? 11 : 12;
            row = 11;
          }
        } else {
          const pick = grassVariants[Math.floor(rand() * grassVariants.length)];
          col = pick[0];
          row = pick[1];
          if (rand() < 0.08) {
            const decalIds = ['grassTuftA', 'grassTuftB', 'pebblesA', 'pebblesB'];
            const d = this.entityDefs.get(decalIds[Math.floor(rand() * decalIds.length)])!;
            this.groundDecals.push({ col: d.col, row: d.row, x: c * TILE, y: r * TILE });
          }
        }
        this.groundTiles.push({ col, row, x: c * TILE, y: r * TILE });
      }
    }

    const addProp = (id: string, tileX: number, tileY: number) => {
      const stamp = this.entityDefs.get(id);
      if (!stamp) return;
      this.props.push({ id: this.nextPropId++, stamp, x: tileX * TILE, y: tileY * TILE });
    };

    // Only the 3 requested preview props, placed close together in the center:
    // 1) Top-left house (cabinWood), 2) Bottom-right house (ruinShackB), 3) Giant trunk/pillar next to it (giantTrunk)
    addProp('cabinWood', 5.2, 7.4);
    addProp('ruinShackB', 9.6, 8.2);
    addProp('giantTrunk', 12.2, 7.6);

    // 4 colored Z-oscillating fireflies drifting across the 3 preview props with the wind
    for (let i = 0; i < 4; i++) {
      const rgb = FIREFLY_PALETTE[i];
      this.fireflies.push({
        x: (2 + i * 3.5) * TILE,
        y: (5.2 + (i % 2) * 2.8) * TILE,
        driftSpeed: 16 + i * 3,
        flutterAmp: 8 + (i % 2) * 4,
        flutterFreq: 1.4 + i * 0.25,
        zOffset: (i - 1.5) * 3,
        zSpeed: 1.3 + i * 0.25,
        zPhase: i * 1.5,
        phase: i * 1.6,
        rgb,
        color: [rgb[0], rgb[1], rgb[2], 0.95],
      });
    }
  }

  update(dt: number): void {
    let mx = 0, my = 0;
    if (isDown('KeyA') || isDown('ArrowLeft')) mx -= 1;
    if (isDown('KeyD') || isDown('ArrowRight')) mx += 1;
    if (isDown('KeyW') || isDown('ArrowUp')) my -= 1;
    if (isDown('KeyS') || isDown('ArrowDown')) my += 1;

    if (isDown('Space')) {
      this.player.attackTimer = 0.22;
    }
    if (this.player.attackTimer > 0) {
      this.player.attackTimer = Math.max(0, this.player.attackTimer - dt);
    }

    this.player.moving = mx !== 0 || my !== 0;
    if (this.player.moving) {
      const len = Math.hypot(mx, my);
      const dx = (mx / len) * this.player.speed * dt;
      const dy = (my / len) * this.player.speed * dt;
      if (this.collisionsEnabled) {
        const res = this.collisionGrid.moveAabb(
          {
            x: this.player.x,
            y: this.player.y - this.player.halfH,
            halfW: this.player.halfW,
            halfH: this.player.halfH,
          },
          dx,
          dy,
        );
        this.player.x = res.x;
        this.player.y = res.y + this.player.halfH;
      } else {
        this.player.x += dx;
        this.player.y += dy;
      }
      this.player.dir = mx < 0 ? 'left' : mx > 0 ? 'right' : my < 0 ? 'up' : 'down';
      this.player.animTime += dt;
    } else {
      this.player.animTime = 0;
    }

    // Clamp to world bounds
    this.player.x = Math.max(this.player.halfW, Math.min(this.worldWidth - this.player.halfW, this.player.x));
    this.player.y = Math.max(this.player.halfH * 2, Math.min(this.worldHeight, this.player.y));

    const step = dt * this.fireflyLights.speedScale;
    this.fireflyTime += step;

    // Drift fireflies across the map with the wind + gentle perpendicular flutter, wrapping at bounds
    if (this.showFireflies && step > 0) {
      const windRad = (this.fireflyLights.windAngleDeg * Math.PI) / 180;
      const wx = Math.cos(windRad);
      const wy = Math.sin(windRad);
      const px = -wy;
      const py = wx;
      const pad = 24;
      const spanX = this.worldWidth + pad * 2;
      const spanY = this.worldHeight + pad * 2;

      for (let i = 0; i < this.fireflies.length; i++) {
        const f = this.fireflies[i];
        const flutter = Math.sin(this.fireflyTime * f.flutterFreq + f.phase) * f.flutterAmp;
        f.x += (wx * f.driftSpeed + px * flutter) * step;
        f.y += (wy * f.driftSpeed + py * flutter) * step;

        if (f.x > this.worldWidth + pad) f.x -= spanX;
        else if (f.x < -pad) f.x += spanX;
        if (f.y > this.worldHeight + pad) f.y -= spanY;
        else if (f.y < -pad) f.y += spanY;
      }
    }

    // Update optional stress-test walkers
    for (const w of this.stressWalkers) {
      w.x += w.vx * dt;
      w.y += w.vy * dt;
      if (w.x < TILE || w.x > this.worldWidth - TILE) w.vx = -w.vx;
      if (w.y < TILE * 1.5 || w.y > this.worldHeight - TILE) w.vy = -w.vy;
    }
  }

  render(batcher: SpriteBatcher, time: number): void {
    // --- Layer 0: Base Ground Grid (tileset_floor.png -> batches into 1 draw call!) ---
    for (const t of this.groundTiles) {
      batcher.submit({
        texture: this.texFloor,
        layer: 0,
        layerName: '0 · Ground Floor',
        x: t.x,
        y: t.y,
        width: TILE,
        height: TILE,
        pivotX: 0,
        pivotY: 0,
        uv: uvFromTiles(this.texFloor, t.col, t.row, 1, 1),
      });
    }

    // --- Layer 1: Flat Ground Decals (tufts & pebbles from tileset_village_abandoned.png) ---
    for (const d of this.groundDecals) {
      batcher.submit({
        texture: this.texVillage,
        layer: 1,
        layerName: '1 · Ground Decals',
        x: d.x,
        y: d.y,
        width: TILE,
        height: TILE,
        pivotX: 0,
        pivotY: 0,
        uv: uvFromTiles(this.texVillage, d.col, d.row, 1, 1),
      });
    }

    // --- Layer 2: Fallback Blob Shadow (only used when master Lighting is turned OFF) ---
    if (!batcher.lighting.enabled) {
      batcher.submit({
        texture: this.texShadow,
        layer: 2,
        layerName: '2 · Blob Shadows',
        x: this.player.x,
        y: this.player.y + 1,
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

    for (const p of this.props) {
      batcher.submit({
        texture: this.texVillage,
        layer: 3,
        layerName: '3 · Y-Sorted World',
        castShadow: p.stamp.castShadow,
        receiveSpriteAo: p.stamp.receiveSpriteAo,
        volumeShape: p.stamp.shadowShape,
        volumeDepth: p.stamp.shadowDepth,
        ySort: useYSort,
        sortY: p.y,
        x: p.x,
        y: p.y,
        width: p.stamp.w * TILE,
        height: p.stamp.h * TILE,
        pivotX: 0.5,
        pivotY: 1.0,
        uv: uvFromTiles(this.texVillage, p.stamp.col, p.stamp.row, p.stamp.w, p.stamp.h),
      });
    }

    // Stress-test walkers (cast shadows, but do NOT receive vertical Sprite AO)
    for (let i = 0; i < this.stressWalkers.length; i++) {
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

    // Player character (casts shadow, does NOT receive vertical Sprite AO)
    const heroCol = DIR_COL[this.player.dir];
    const heroRow = this.player.attackTimer > 0
      ? 4
      : this.player.moving
        ? Math.floor(this.player.animTime * 9) % 4
        : 0;

    batcher.submit({
      texture: this.texHero,
      layer: 3,
      layerName: '3 · Y-Sorted World',
      castShadow: true,
      receiveSpriteAo: false,
      volumeShape: 'cylinder',
      volumeDepth: 0.25,
      ySort: useYSort,
      sortY: this.player.y,
      x: this.player.x,
      y: this.player.y,
      width: TILE,
      height: TILE,
      pivotX: 0.5,
      pivotY: 1.0,
      uv: uvFromTiles(this.texHero, heroCol, heroRow, 1, 1),
    });

    // --- Layer 4: Additive VFX Fireflies + Point-Light Torch Orb ---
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
    if (this.showFireflies) {
      const ff = this.fireflyLights;
      const ft = this.fireflyTime;
      for (const f of this.fireflies) {
        const fx = f.x;
        const fy = f.y;
        const fz = Math.max(6, ff.avgZ + f.zOffset + Math.sin(ft * f.zSpeed + f.zPhase) * ff.zAmp);

        // Submit this firefly as a shadowed point light oscillating in Z
        batcher.submitLight({
          mode: 'point',
          x: fx,
          y: fy,
          height: fz,
          radius: ff.radius,
          directColor: f.rgb,
          directIntensity: ff.intensity,
          shadowColor: ff.shadowColor,
          shadowIntensity: ff.shadowIntensity,
          castShadow: ff.castShadows,
        });

        // Visual glowing orb floats above its ground (fx, fy) footprint according to Z height
        const orbSize = 9 + Math.min(fz / 48, 1.5) * 5;
        batcher.submit({
          texture: this.texShadow,
          pipelineId: 'fx-additive',
          layer: 4,
          layerName: '4 · Additive VFX',
          x: fx,
          y: fy - fz * 0.45,
          width: orbSize,
          height: orbSize,
          pivotX: 0.5,
          pivotY: 0.5,
          tint: f.color,
          uv: [0, 0, 1, 1],
        });
      }
    }

    // --- Layer 5 (__DEBUG__): Tile Collision Grid & Player AABB Overlay (1 instanced draw call) ---
    if (__DEBUG__ && this.showColliders) {
      const g = this.collisionGrid;
      const solidTint: [number, number, number, number] = [0.95, 0.28, 0.25, 0.85];
      const playerTint: [number, number, number, number] = [0.22, 0.96, 0.62, 0.95];
      for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) {
          if ((g.flags[r * g.cols + c] & COLLISION_SOLID) === 0) continue;
          batcher.submit({
            texture: this.texShadow,
            pipelineId: 'debug-rect',
            layer: 5,
            layerName: '5 · Debug Colliders',
            x: c * COLLISION_CELL,
            y: r * COLLISION_CELL,
            width: COLLISION_CELL,
            height: COLLISION_CELL,
            pivotX: 0,
            pivotY: 0,
            tint: solidTint,
            uv: [0, 0, 1, 1],
          });
        }
      }
      // Player feet AABB
      batcher.submit({
        texture: this.texShadow,
        pipelineId: 'debug-rect',
        layer: 5,
        layerName: '5 · Debug Colliders',
        x: this.player.x,
        y: this.player.y - this.player.halfH,
        width: this.player.halfW * 2,
        height: this.player.halfH * 2,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: playerTint,
        uv: [0, 0, 1, 1],
      });
    }
  }
}
