// Builds the content of "El Pergamino en Blanco", the ninja mini-game: its base entities (added to / replaced in
// public/data/entities.json), its scenes (public/data/scenes/<id>.json + index.json, the dojo first so production
// starts there), its sequences (public/data/sequences.json, ids starting with "ng_") and its global variables
// (public/data/variables.json). Re-runnable: it replaces what it wrote before and leaves everything else alone.
// The village scene is copied to `aldea`, never modified.
//
// Usage: node tools/build-ninja-game.mjs

import fs from 'node:fs';
import path from 'node:path';
import { formatJson } from '../src/projectApi.ts';

const ROOT = process.cwd();
const DATA = path.join(ROOT, 'public', 'data');
const T = 16;
const GROUND_FLIP_H = 1 << 16;
const GROUND_FLIP_V = 1 << 17;
const GROUND_ROT_SHIFT = 18;

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

// Seeded RNG (mulberry32) so re-running gives the same maps
let seed = 1234567;
function rand() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

const ACTORS = '/library/ninja-actors';
const WALLS = '/library/ninja-world/map/tileset_wall_simple.png';
const DIRS4 = { down: 0, up: 1, left: 2, right: 3 };

function mask(w, h, fn) {
  const gw = w * 2, gh = h * 2;
  const out = [];
  for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) out.push(fn(c, r, gw, gh) ? 1 : 0);
  return out;
}
const bottomRows = (n) => (c, r, gw, gh) => r >= gh - n;
const full = () => 1;
const none = () => 0;

function baseDef(o) {
  return {
    id: o.id, name: o.name, category: o.category ?? 'prop',
    albedoUrl: o.url, normalUrl: '', col: o.col ?? 0, row: o.row ?? 0, w: o.w ?? 1, h: o.h ?? 1,
    castShadow: o.castShadow ?? true, receiveSpriteAo: o.receiveSpriteAo ?? true,
    shadowShape: o.shadowShape ?? 'box', shadowDepth: o.shadowDepth ?? 0.5,
    shadowCells: o.shadowCells ?? mask(o.w ?? 1, o.h ?? 1, bottomRows(1)),
    collisionCells: o.collisionCells ?? mask(o.w ?? 1, o.h ?? 1, bottomRows(1)),
    ...(o.sprite ? { sprite: o.sprite } : {}),
    ...(o.lights ? { lights: o.lights } : {}),
    ...(o.behaviours ? { behaviours: o.behaviours } : {}),
  };
}

const charSprite = (fps = 8, jump = true) => ({
  frameW: 16, frameH: 16, idle: { row: 0, cols: { ...DIRS4 } },
  walk: { cols: { ...DIRS4 }, frames: 4, fps }, ...(jump ? { jumpRow: 5 } : {}),
});

function character(id, name, sheet, behaviours, extra = {}) {
  return baseDef({
    id, name, category: 'character', url: `${ACTORS}/${sheet}`, receiveSpriteAo: false,
    shadowShape: 'cylinder', shadowDepth: 0.25, shadowCells: [0, 0, 1, 1], collisionCells: [0, 0, 1, 1],
    sprite: charSprite(8, sheet.startsWith('Character/')), behaviours, ...extra,
  });
}

const B = (type, params = {}) => ({ type, params });
const loco = (maxSpeed, feet = 4) => B('locomotion', { maxSpeed, acceleration: 1600, deceleration: 1600, feetHalfW: feet, feetHalfH: 3 });
const health = (maxHp, o = {}) => B('health', {
  maxHp, invulnTime: o.invuln ?? 0.35, knockback: o.knockback ?? 150, drop: o.drop ?? '', dropChance: o.dropChance ?? 0,
  bossBar: o.boss ? 'yes' : 'no',
});
const chase = (o) => B('enemyChase', {
  aggroRadius: o.aggro ?? 80, loseRadius: o.lose ?? 160, speed: o.speed ?? 36, attackRange: o.range ?? 14,
  windup: o.windup ?? 0.4, cooldown: o.cooldown ?? 1, damage: o.damage ?? 1, lunge: o.lunge ?? 0, touchDamage: o.touch ?? 'yes',
});
const onDieVar = (variable, op = 'add', value = 1) => B('onDie', { action: 'setVariable', sequence: '', variable, op, value });
const onDieSeq = (sequence) => B('onDie', { action: 'sequence', sequence, variable: '', op: 'set', value: 1 });
const talk = (sequence) => B('triggerSequence', { sequence });

function enemy(id, name, sheet, o) {
  return character(id, name, sheet, [
    chase(o), B('attack', { reach: 10, hitBoxHalf: 6, swingTime: 0.22, damage: o.damage ?? 1, targets: 'health' }),
    health(o.hp, { drop: o.drop ?? 'ngHeart', dropChance: o.dropChance ?? 25, boss: o.boss, knockback: o.knockback ?? 170, invuln: o.invuln }),
    o.onDie, loco(o.maxSpeed ?? 80),
    o.goneWhen ? gateOnce(o.goneWhen) : null,
  ].filter(Boolean), { category: o.category ?? 'animal', collisionCells: [0, 0, 0, 0] });
}

const LANTERN_LIGHT = {
  x: 8, y: 9, height: 14, color: [1, 0.72, 0.42], intensity: 1.1, radius: 78, castShadow: false,
  shadowColor: [0.06, 0.08, 0.22], shadowIntensity: 1, flicker: 0.25, flickerSpeed: 1.4, glow: true, glowSize: 10,
};

const gateOnce = (variable) => B('gate', { variable, op: '>=', value: 1 });

const ENTITIES = [
  // The player: Kai
  baseDef({
    id: 'kai', name: 'Kai', category: 'character', url: `${ACTORS}/Character/NinjaBlue/SpriteSheet.png`,
    receiveSpriteAo: false, shadowShape: 'cylinder', shadowDepth: 0.25, shadowCells: [0, 0, 1, 1], collisionCells: [0, 0, 0, 0],
    sprite: charSprite(9),
    behaviours: [
      B('playerInput'), loco(82, 5),
      B('attack', { reach: 11, hitBoxHalf: 7, swingTime: 0.22, damage: 1, targets: 'health' }),
      B('carryThrow', { liftReach: 10, liftBoxHalf: 6, carryHeight: 12, carrySpeedScale: 0.75, throwSpeed: 150, throwUpSpeed: 70, gravity: 420 }),
      health(5, { invuln: 1.0, knockback: 170 }),
    ],
  }),
  // NPCs
  character('ngMaestro', 'Maestro Ren', 'Character/Master/SpriteSheet.png', [talk('ng_maestro')]),
  character('ngGoro', 'Goro', 'Character/Villager/SpriteSheet.png', [talk('ng_goro'), B('wander', { radius: 24, speed: 14, pauseMin: 2, pauseMax: 5 })]),
  character('ngOraculo', 'La Oráculo', 'Character/Shaman/SpriteSheet.png', [talk('ng_oraculo')]),
  // Enemies
  enemy('ngSlime', 'Limo', 'Monster/Slime/Slime.png', { hp: 2, speed: 26, maxSpeed: 40, aggro: 70, range: 12, windup: 0.55, lunge: 130, onDie: onDieVar('slimes') }),
  enemy('ngSnake', 'Serpiente', 'Monster/Snake/Snake.png', { hp: 2, speed: 40, aggro: 90, windup: 0.35, lunge: 170, onDie: onDieVar('kills') }),
  enemy('ngBat', 'Murciélago', 'Monster/BlueBat/SpriteSheet.png', { hp: 1, speed: 55, aggro: 110, windup: 0.25, lunge: 190, onDie: onDieVar('kills') }),
  enemy('ngSkeleton', 'Esqueleto', 'Character/Skeleton/SpriteSheet.png', {
    hp: 3, speed: 32, aggro: 100, range: 16, windup: 0.5, cooldown: 1.2, lunge: 90, onDie: onDieVar('kills'), category: 'character',
  }),
  enemy('ngEspiritu', 'Espíritu del Miedo', 'Character/Spirit/SpriteSheet.png', {
    hp: 8, boss: true, speed: 40, aggro: 100, lose: 400, range: 16, windup: 0.45, cooldown: 0.9, lunge: 210, goneWhen: 'spiritFreed',
    knockback: 110, invuln: 0.45, drop: '', dropChance: 0, onDie: onDieSeq('ng_espiritu_fin'), category: 'character',
  }),
  enemy('ngSombra', 'La Sombra', 'Character/NinjaDark/SpriteSheet.png', {
    hp: 14, boss: true, speed: 54, maxSpeed: 90, aggro: 100, lose: 500, range: 18, windup: 0.32, cooldown: 0.7, lunge: 260, goneWhen: 'shadowDefeated',
    knockback: 120, invuln: 0.4, drop: '', dropChance: 0, onDie: onDieSeq('ng_sombra_fin'), category: 'character',
  }),
  // Training and breakables
  baseDef({
    id: 'ngDummy', name: 'Muñeco de paja', url: '/assets/game/training-dummy.png', w: 1, h: 2, shadowShape: 'cylinder', shadowDepth: 0.3,
    behaviours: [health(2, { invuln: 0.25, knockback: 0 }), onDieVar('dummies')],
  }),
  baseDef({
    id: 'ngPot', name: 'Vasija', url: '/assets/game/clay-pot.png', shadowShape: 'cylinder', shadowDepth: 0.5,
    behaviours: [health(1, { invuln: 0, knockback: 0, drop: 'ngHeart', dropChance: 40 }), onDieVar('pots')],
  }),
  // Pickups
  baseDef({
    id: 'ngHeart', name: 'Corazón', url: '/library/ninja-adventure/hud/heart.png', castShadow: false,
    collisionCells: [0, 0, 0, 0], shadowCells: [0, 0, 0, 0],
    behaviours: [B('pickup', { action: 'heal', amount: 1, variable: '', op: 'set', value: 1, sequence: '' })],
  }),
  baseDef({
    id: 'ngKey', name: 'Llave de Jade', url: '/assets/game/jade-key.png', castShadow: false, collisionCells: [0, 0, 0, 0],
    behaviours: [B('pickup', { action: 'setVariable', amount: 1, variable: 'hasKey', op: 'set', value: 1, sequence: 'ng_llave' }), gateOnce('hasKey')],
  }),
  baseDef({
    id: 'ngScroll', name: 'Pergamino del Destino', url: '/assets/game/destiny-scroll.png', shadowShape: 'cylinder',
    collisionCells: [0, 0, 1, 1], lights: [{ ...LANTERN_LIGHT, x: 8, y: 6, height: 10, color: [1, 0.85, 0.5], radius: 50, intensity: 0.9 }],
    behaviours: [talk('ng_pergamino')],
  }),
  // Gates (rune seals)
  ...[
    ['ngSealDojo', 'Sello del Dojo', 'dojoDone', 'ng_sello_dojo'],
    ['ngSealCave', 'Sello de la Cueva', 'hasKey', 'ng_sello_cueva'],
    ['ngSealSummit', 'Sello de la Cima', 'spiritFreed', 'ng_sello_cima'],
  ].map(([id, name, variable, seq]) => baseDef({
    id, name, url: '/assets/game/rune-seal.png', w: 2, h: 2, collisionCells: mask(2, 2, full), shadowCells: mask(2, 2, bottomRows(2)),
    lights: [{ ...LANTERN_LIGHT, x: 16, y: 16, height: 8, color: [0.35, 0.75, 1], radius: 56, intensity: 0.9, flicker: 0.1 }],
    behaviours: [B('gate', { variable, op: '>=', value: 1 }), talk(seq)],
  })),
  // Scenery
  baseDef({ id: 'ngTorii', name: 'Torii', url: '/assets/game/torii-gate.png', w: 3, h: 3, collisionCells: mask(3, 3, (c, r, gw, gh) => r === gh - 1 && (c <= 1 || c >= gw - 2)), shadowCells: mask(3, 3, (c, r, gw, gh) => r >= gh - 1 && (c <= 1 || c >= gw - 2)) }),
  baseDef({ id: 'ngAltar', name: 'Altar', url: '/assets/game/shrine-altar.png', w: 2, h: 2, collisionCells: mask(2, 2, bottomRows(2)), shadowCells: mask(2, 2, bottomRows(2)) }),
  baseDef({ id: 'ngLantern', name: 'Farol de piedra', url: '/assets/game/stone-lantern.png', w: 1, h: 2, shadowShape: 'cylinder', lights: [LANTERN_LIGHT] }),
  // Invisible markers: scene exits, spawn points, cutscene zones
  ...[1, 2].map((w) => baseDef({
    id: `ngExit${w}`, name: `Salida ${w}x1`, category: 'trigger', url: '/library/ninja-adventure/hud/arrow.png', w, h: 1,
    castShadow: false, collisionCells: mask(w, 1, none), shadowCells: mask(w, 1, none),
    behaviours: [B('sceneExit', { scene: '', spawnId: 1 })],
  })),
  baseDef({
    id: 'ngSpawn', name: 'Punto de aparición', category: 'trigger', url: '/library/ninja-adventure/hud/arrow.png',
    castShadow: false, collisionCells: [0, 0, 0, 0], shadowCells: [0, 0, 0, 0], behaviours: [B('spawnPoint', { spawnId: 1 })],
  }),
  baseDef({
    id: 'ngCutscene', name: 'Zona de escena', category: 'trigger', url: '/library/ninja-adventure/hud/arrow.png',
    castShadow: false, collisionCells: [0, 0, 0, 0], shadowCells: [0, 0, 0, 0],
    behaviours: [B('pickup', { action: 'setVariable', amount: 1, variable: '', op: 'set', value: 1, sequence: '' }), B('gate', { variable: '', op: '>=', value: 1 })],
  }),
];

// Interior wall pieces (flat, solid): two colour blocks of tileset_wall_simple.png
const WALL_PIECES = { TL: [0, 0], T: [3, 0], TR: [4, 0], L: [0, 1], R: [4, 1], BL: [0, 4], B: [3, 4], BR: [4, 4], BEndR: [1, 4], BEndL: [2, 4] };
for (const [prefix, colOff, label] of [['ngWallP', 0, 'claro'], ['ngWallO', 5, 'naranja']]) {
  for (const [k, [c, r]] of Object.entries(WALL_PIECES)) {
    ENTITIES.push(baseDef({
      id: `${prefix}${k}`, name: `Muro ${label} ${k}`, category: 'decal', url: WALLS, col: c + colOff, row: r,
      castShadow: false, receiveSpriteAo: false, collisionCells: [1, 1, 1, 1], shadowCells: [0, 0, 0, 0],
    }));
  }
}

// ---------------------------------------------------------------------------
// Scene helpers
// ---------------------------------------------------------------------------

const village = readJson(path.join(DATA, 'scenes', 'village.json'));
const BASE_LIGHTING = village.lighting.settings;

function lighting(o) {
  return { preset: 'default', settings: { ...BASE_LIGHTING, pointLightX: 0, pointLightY: 0, ...o } };
}
const INTERIOR_LIGHT = (o = {}) => lighting({ directEnabled: false, ambientColor: [1, 0.82, 0.62], ambientIntensity: 0.62, ...o });

class SceneBuilder {
  constructor(id, name, title, cols, rows) {
    this.data = {
      version: 1, id, name, title, size: { cols, rows },
      lighting: lighting({}), ground: { tileset: '', tilesetColumns: 22, tiles: [] },
      decos: [], entities: [],
    };
    this.cols = cols;
    this.rows = rows;
    this.counts = new Map();
    this.blocked = Array.from({ length: rows * 2 }, () => new Array(cols * 2).fill('0'));
  }

  add(entity, x, y, override) {
    const n = (this.counts.get(entity) ?? 0) + 1;
    this.counts.set(entity, n);
    const uid = `${entity}-${n}`;
    const e = { entity, uid, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    if (override) {
      const base = ENTITIES.find((d) => d.id === entity);
      e.def = JSON.parse(JSON.stringify(base));
      override(e.def);
    }
    this.data.entities.push(e);
    return uid;
  }

  /** Instance at tile (c, r): bottom-center of a w-tile wide entity whose bottom row is r. */
  addTile(entity, c, r, w = 1, override) {
    return this.add(entity, c * T + (w * T) / 2, (r + 1) * T, override);
  }

  exit(c, r, w, scene, spawnId) {
    return this.addTile(`ngExit${w}`, c, r, w, (d) => { d.behaviours[0].params = { scene, spawnId }; });
  }

  spawn(c, r, spawnId) {
    return this.add('ngSpawn', c * T + T / 2, (r + 1) * T - 2, (d) => { d.behaviours[0].params = { spawnId }; });
  }

  cutscene(c, r, variable, sequence) {
    return this.addTile('ngCutscene', c, r, 1, (d) => {
      d.behaviours[0].params = { action: 'setVariable', amount: 1, variable, op: 'set', value: 1, sequence };
      d.behaviours[1].params = { variable, op: '>=', value: 1 };
    });
  }

  blockTile(c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return;
    for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) this.blocked[r * 2 + dr][c * 2 + dc] = '1';
  }

  finish() {
    // Every scene has Kai at its first spawn point, so it can be played on its own from the editor
    // (GameFlow moves this instance to the arrival spawn point when travelling here)
    if (!this.data.entities.some((e) => e.entity === 'kai')) {
      const sp = this.data.entities.find((e) => e.entity === 'ngSpawn' && e.def?.behaviours[0].params.spawnId === 1);
      if (sp) this.add('kai', sp.x, sp.y);
    }
    if (this.blocked.some((row) => row.includes('1'))) this.data.ground.collision = this.blocked.map((row) => row.join(''));
    return this.data;
  }
}

/** Interior ground: random pick of `tiles` (tile ids of tileset_interior_floor.png) per cell. */
function interiorGround(sb, tiles) {
  sb.data.ground.tileset = '/library/ninja-world/map/tileset_interior_floor.png';
  sb.data.ground.tilesetColumns = 22;
  sb.data.ground.tiles = Array.from({ length: sb.rows }, () => Array.from({ length: sb.cols }, () => pick(tiles)));
}

/** Walls around the room (prefix ngWallP / ngWallO), with a 2-tile door in the bottom wall at columns door, door+1. */
function roomWalls(sb, prefix, door) {
  const { cols, rows } = sb;
  sb.addTile(`${prefix}TL`, 0, 0);
  sb.addTile(`${prefix}TR`, cols - 1, 0);
  for (let c = 1; c < cols - 1; c++) sb.addTile(`${prefix}T`, c, 0);
  for (let r = 1; r < rows - 1; r++) {
    sb.addTile(`${prefix}L`, 0, r);
    sb.addTile(`${prefix}R`, cols - 1, r);
  }
  sb.addTile(`${prefix}BL`, 0, rows - 1);
  sb.addTile(`${prefix}BR`, cols - 1, rows - 1);
  for (let c = 1; c < cols - 1; c++) {
    if (c === door || c === door + 1) continue;
    const piece = c === door - 1 ? 'BEndR' : c === door + 2 ? 'BEndL' : 'B';
    sb.addTile(`${prefix}${piece}`, c, rows - 1);
  }
}

/** Horizontal inner wall from column c0 to c1 (inclusive) on row r, using top-edge pieces. */
function innerWall(sb, prefix, c0, c1, r) {
  for (let c = c0; c <= c1; c++) sb.addTile(`${prefix}T`, c, r);
}

// Corner-based terrain autotiling on tileset_floor.png (same data the Background tab uses)
const TERRAIN = readJson(path.join(DATA, 'tilesets', 'tileset_floor.json'));
function tileValue(t) {
  let v = t.tile;
  if (t.flip === 'h' || t.flip === 'hv') v |= GROUND_FLIP_H;
  if (t.flip === 'v' || t.flip === 'hv') v |= GROUND_FLIP_V;
  if (t.rot) v |= (t.rot & 3) << GROUND_ROT_SHIFT;
  return v;
}
function chooseWeighted(list) {
  const total = list.reduce((s, t) => s + (t.weight ?? 1), 0);
  let r = rand() * total;
  for (const t of list) if ((r -= t.weight ?? 1) <= 0) return t;
  return list[list.length - 1];
}

/** Outdoor ground: `terrainAt(c, r)` gives the terrain id of each tile; corners take the majority of their 4 tiles. */
function outdoorGround(sb, terrainAt) {
  const { cols, rows } = sb;
  sb.data.ground.tileset = '/library/ninja-world/map/tileset_floor.png';
  sb.data.ground.tilesetColumns = TERRAIN.columns;
  const cell = (c, r) => terrainAt(Math.max(0, Math.min(cols - 1, c)), Math.max(0, Math.min(rows - 1, r)));
  const corner = (c, r) => {
    const votes = new Map();
    for (const [dc, dr] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const t = cell(c + dc, r + dr);
      votes.set(t, (votes.get(t) ?? 0) + 1);
    }
    // Ties go to the path terrain (the second terrain), so paths keep their width
    let best = null, bestN = -1;
    for (const [t, n] of votes) if (n > bestN || (n === bestN && t !== cell(c, r))) { best = t; bestN = n; }
    return best;
  };
  const corners = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: cols + 1 }, (_, c) => corner(c, r)));
  sb.data.ground.tiles = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const want = [corners[r][c], corners[r][c + 1], corners[r + 1][c], corners[r + 1][c + 1]];
    const cands = TERRAIN.tiles.filter((t) => t.corners.every((x, i) => x === want[i]));
    if (cands.length) return tileValue(chooseWeighted(cands));
    const fill = TERRAIN.tiles.filter((t) => t.corners.every((x) => x === cell(c, r)) && !t.flip && !t.rot);
    return tileValue(chooseWeighted(fill.length ? fill : TERRAIN.tiles.slice(0, 1)));
  }));
}

/** Tiles of a polyline path of width `w` (tile coords). */
function pathMask(cols, rows, points, w) {
  const m = new Set();
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2;
    for (let s = 0; s <= steps; s++) {
      const x = x0 + ((x1 - x0) * s) / steps, y = y0 + ((y1 - y0) * s) / steps;
      for (let dy = -Math.floor(w / 2); dy < Math.ceil(w / 2); dy++) {
        for (let dx = -Math.floor(w / 2); dx < Math.ceil(w / 2); dx++) {
          const c = Math.round(x + dx), r = Math.round(y + dy);
          if (c >= 0 && r >= 0 && c < cols && r < rows) m.add(r * cols + c);
        }
      }
    }
  }
  return m;
}

/** Scatters nature props on free tiles (not in `keepClear`), at least `spacing` tiles apart. */
function scatter(sb, defs, count, keepClear, area, spacing = 3) {
  const placed = [];
  let tries = 0;
  while (placed.length < count && tries++ < count * 60) {
    const [id, w, h] = pick(defs);
    const c = area.c0 + Math.floor(rand() * (area.c1 - area.c0 - w + 1));
    const r = area.r0 + Math.floor(rand() * (area.r1 - area.r0 - h + 1)) + h - 1;
    let ok = true;
    for (let dr = -1; dr <= 0 && ok; dr++) for (let dc = -1; dc <= w && ok; dc++) if (keepClear.has((r + dr) * sb.cols + c + dc)) ok = false;
    if (!ok || placed.some(([pc, pr]) => Math.hypot(pc - c, pr - r) < spacing)) continue;
    placed.push([c, r]);
    sb.addTile(id, c, r, w);
  }
}

const TREES = [['treeSingle', 2, 2], ['treeSingleMoss', 2, 2], ['treeTriple', 4, 3], ['treeSingle', 2, 2]];
const ROCKS = [['boulder', 2, 2], ['stumpA', 1, 1], ['stumpB', 1, 1]];

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

const scenes = [];

// 1. Dojo (start) ------------------------------------------------------------
{
  const sb = new SceneBuilder('dojo', 'Dojo', 'Dojo del Maestro', 16, 12);
  sb.data.music = '/library/ninja-world/music/theme_dream.ogg';
  sb.data.lighting = INTERIOR_LIGHT({ ambientIntensity: 0.72 });
  interiorGround(sb, [292, 293, 314, 315, 292, 293]);
  roomWalls(sb, 'ngWallP', 7);
  sb.addTile('ngMaestro', 7, 2);
  sb.add('kai', 8 * T, 7 * T);
  sb.addTile('ngDummy', 3, 5);
  sb.addTile('ngDummy', 12, 5);
  sb.addTile('ngDummy', 4, 8);
  sb.addTile('ngLantern', 2, 2);
  sb.addTile('ngLantern', 13, 2);
  sb.addTile('ngAltar', 9, 2, 2);
  sb.addTile('ngSealDojo', 7, 10, 2);
  sb.exit(7, 11, 2, 'aldea', 1);
  sb.spawn(8, 8, 2);
  scenes.push(sb.finish());
}

// 2. Aldea: a copy of the village scene, with exits added ----------------------
{
  const a = JSON.parse(JSON.stringify(village));
  a.id = 'aldea';
  a.name = 'Aldea';
  a.title = 'Aldea de Kaze';
  a.music = '/library/ninja-world/music/theme_lost_village.ogg';
  // The traveller arrives from elsewhere: the village's own player instance goes
  a.entities = a.entities.filter((e) => e.entity !== 'player');
  const sb = new SceneBuilder('aldea', a.name, a.title, a.size.cols, a.size.rows);
  sb.data = a;
  sb.blocked = (a.ground.collision ?? []).map((row) => row.split(''));
  if (sb.blocked.length === 0) sb.blocked = Array.from({ length: a.size.rows * 2 }, () => new Array(a.size.cols * 2).fill('0'));
  // Free rows near the west / east edges (no background collision on the 2 outer tiles)
  const freeRow = (c0) => {
    const mid = Math.floor(a.size.rows / 2);
    for (let d = 0; d < a.size.rows / 2; d++) {
      for (const r of [mid + d, mid - d]) {
        if (r < 2 || r >= a.size.rows - 2) continue;
        let ok = true;
        for (let rr = r * 2 - 2; rr < r * 2 + 4 && ok; rr++) for (let cc = c0 * 2; cc < c0 * 2 + 4 && ok; cc++) if (sb.blocked[rr]?.[cc] === '1') ok = false;
        if (ok) return r;
      }
    }
    return mid;
  };
  const rw = freeRow(0);
  const re = freeRow(a.size.cols - 2);
  sb.counts = new Map();
  for (const e of a.entities) {
    const m = /-(\d+)$/.exec(e.uid ?? '');
    if (m) sb.counts.set(e.entity, Math.max(sb.counts.get(e.entity) ?? 0, Number(m[1])));
  }
  sb.exit(0, rw, 1, 'dojo', 2);
  sb.spawn(2, rw, 1);
  sb.exit(a.size.cols - 1, re, 1, 'bosque', 1);
  sb.spawn(a.size.cols - 3, re, 2);
  sb.addTile('ngGoro', 6, rw - 2);
  sb.addTile('ngLantern', 1, rw - 2);
  sb.addTile('ngLantern', 1, rw + 2);
  scenes.push(sb.finish());
}

// 3. Bosque -----------------------------------------------------------------
{
  const cols = 44, rows = 32;
  const sb = new SceneBuilder('bosque', 'Bosque', 'Bosque de los Susurros', cols, rows);
  sb.data.music = '/library/ninja-world/music/theme_plain.ogg';
  sb.data.lighting = lighting({});
  const west = [0, 16], hub = [20, 16], hutDoor = [10, 7], caveGap = [43, 20], summitGap = [22, 0];
  const paths = pathMask(cols, rows, [west, [8, 16], hub], 3);
  for (const t of pathMask(cols, rows, [hub, [12, 11], [hutDoor[0], hutDoor[1] + 2]], 2)) paths.add(t);
  for (const t of pathMask(cols, rows, [hub, [32, 18], [caveGap[0], caveGap[1]]], 2)) paths.add(t);
  for (const t of pathMask(cols, rows, [hub, [24, 8], [summitGap[0], 1], [summitGap[0], 0]], 2)) paths.add(t);
  outdoorGround(sb, (c, r) => (paths.has(r * cols + c) ? 'dirt' : 'grass'));

  // Edge band: solid 2 tiles deep, with trees on it, except the 3 gaps
  // The cave and summit gaps are 2 tiles wide, with their seal inside the gap so it can't be walked around
  const gap = (c, r) => (c <= 1 && Math.abs(r - west[1]) <= 1) || (c >= cols - 2 && (r === caveGap[1] || r === caveGap[1] - 1))
    || (r <= 1 && (c === summitGap[0] || c === summitGap[0] - 1));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if ((c < 2 || r < 2 || c >= cols - 2 || r >= rows - 2) && !gap(c, r)) sb.blockTile(c, r);
  }
  const keep = new Set(paths);
  const clearAround = (c0, r0, rad) => { for (let r = r0 - rad; r <= r0 + rad; r++) for (let c = c0 - rad; c <= c0 + rad; c++) keep.add(r * cols + c); };
  clearAround(hutDoor[0], hutDoor[1] - 1, 3);
  clearAround(hub[0], hub[1], 3);
  for (let c = 0; c < cols; c += 2) {
    if (Math.abs(c - summitGap[0]) > 2) sb.addTile(pick(['treeSingle', 'treeSingleMoss']), c, 1, 2);
    sb.addTile(pick(['treeSingle', 'treeSingleMoss']), c, rows - 1, 2);
  }
  for (let r = 3; r < rows; r += 2) {
    if (Math.abs(r - west[1]) > 2) sb.addTile(pick(['treeSingle', 'treeSingleMoss']), 0, r, 2);
    if (Math.abs(r - caveGap[1]) > 2) sb.addTile(pick(['treeSingle', 'treeSingleMoss']), cols - 2, r, 2);
  }
  scatter(sb, TREES, 26, keep, { c0: 3, c1: cols - 3, r0: 3, r1: rows - 3 }, 4);
  scatter(sb, ROCKS, 10, keep, { c0: 3, c1: cols - 3, r0: 3, r1: rows - 3 }, 3);

  // Oracle's hut
  sb.addTile('cottageMoss', hutDoor[0] - 2, hutDoor[1], 4);
  sb.exit(hutDoor[0] - 1, hutDoor[1] + 1, 2, 'cabana', 1);
  sb.spawn(hutDoor[0], hutDoor[1] + 3, 2);
  // Ways out
  sb.exit(0, west[1], 1, 'aldea', 2);
  sb.spawn(2, west[1], 1);
  sb.addTile('ngSealCave', caveGap[0] - 2, caveGap[1], 2);
  sb.exit(caveGap[0], caveGap[1], 1, 'cueva', 1);
  sb.spawn(caveGap[0] - 5, caveGap[1], 3);
  sb.addTile('ngSealSummit', summitGap[0] - 1, 2, 2);
  sb.exit(summitGap[0] - 1, 0, 2, 'cima', 1);
  sb.spawn(summitGap[0], 5, 4);
  sb.addTile('ngLantern', caveGap[0] - 4, caveGap[1] - 2);
  sb.addTile('ngLantern', summitGap[0] - 3, 3);
  // Enemies, pots
  for (const [c, r] of [[14, 13], [17, 20], [24, 13], [28, 21], [33, 15], [12, 22]]) sb.addTile('ngSlime', c, r);
  for (const [c, r] of [[30, 9], [36, 24], [8, 26]]) sb.addTile('ngSnake', c, r);
  for (const [c, r] of [[21, 19], [22, 19], [6, 12], [38, 17], [26, 6]]) sb.addTile('ngPot', c, r);
  sb.addTile('ngHeart', 19, 13);
  scenes.push(sb.finish());
}

// 4. Cabaña de la Oráculo ---------------------------------------------------------
{
  const sb = new SceneBuilder('cabana', 'Cabaña', 'Cabaña de la Oráculo', 12, 10);
  sb.data.music = '/library/ninja-world/music/theme_dream.ogg';
  sb.data.lighting = INTERIOR_LIGHT({ ambientIntensity: 0.45, ambientColor: [0.85, 0.7, 1] });
  interiorGround(sb, [50, 51, 28, 29]);
  roomWalls(sb, 'ngWallO', 5);
  sb.addTile('ngOraculo', 5, 3);
  sb.addTile('ngAltar', 8, 3, 2);
  sb.addTile('ngKey', 8, 4);
  sb.addTile('ngLantern', 2, 2);
  sb.addTile('ngLantern', 9, 6);
  sb.addTile('ngPot', 2, 7);
  sb.addTile('ngPot', 3, 7);
  sb.exit(5, 9, 2, 'bosque', 2);
  sb.spawn(6, 7, 1);
  scenes.push(sb.finish());
}

// 5. Cueva del Eco ------------------------------------------------------------
{
  const sb = new SceneBuilder('cueva', 'Cueva', 'Cueva del Eco', 30, 22);
  sb.data.music = '/library/ninja-world/music/theme_swamp.ogg';
  sb.data.lighting = INTERIOR_LIGHT({ ambientIntensity: 0.22, ambientColor: [0.45, 0.5, 0.9] });
  interiorGround(sb, [302, 303, 324, 325, 326]);
  roomWalls(sb, 'ngWallO', 3);
  // Two inner walls make a zig-zag: up the left, across, up the right to the spirit's hall
  innerWall(sb, 'ngWallO', 1, 22, 14);
  innerWall(sb, 'ngWallO', 7, 28, 7);
  for (const [c, r] of [[2, 18], [27, 18], [26, 12], [3, 9], [14, 4], [24, 2]]) sb.addTile('ngLantern', c, r);
  for (const [c, r] of [[10, 18], [18, 17], [24, 11], [12, 10], [6, 11]]) sb.addTile('ngBat', c, r);
  for (const [c, r] of [[20, 19], [15, 11], [8, 9]]) sb.addTile('ngSkeleton', c, r);
  for (const [c, r] of [[27, 15], [27, 16], [1, 13], [2, 8]]) sb.addTile('ngPot', c, r);
  sb.addTile('ngHeart', 26, 9);
  for (let r = 1; r <= 6; r++) sb.cutscene(10, r, 'spiritIntro', 'ng_espiritu');
  sb.addTile('ngEspiritu', 18, 3);
  sb.exit(3, 21, 2, 'bosque', 3);
  sb.spawn(4, 19, 1);
  scenes.push(sb.finish());
}

// 6. Cima del Monte Kaze ----------------------------------------------------------
{
  const cols = 26, rows = 20;
  const sb = new SceneBuilder('cima', 'Cima', 'Cima del Monte Kaze', cols, rows);
  sb.data.music = '/library/ninja-adventure/musics/theme-1.ogg';
  sb.data.lighting = lighting({ ambientColor: [0.75, 0.8, 1], ambientIntensity: 0.75, lightColor: [1, 0.86, 0.7], sunAngleDeg: 200 });
  const path1 = pathMask(cols, rows, [[13, 19], [13, 4]], 3);
  outdoorGround(sb, (c, r) => (path1.has(r * cols + c) ? 'snow' : 'snow-shade'));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if ((c < 2 || r < 2 || c >= cols - 2 || r >= rows - 1) && !(r >= rows - 1 && Math.abs(c - 13) <= 1)) sb.blockTile(c, r);
  }
  for (let c = 0; c < cols; c += 2) sb.addTile(pick(['boulder', 'treeSingleMoss']), c, 1, 2);
  for (let r = 3; r < rows; r += 2) {
    sb.addTile(pick(['boulder', 'treeSingleMoss']), 0, r, 2);
    sb.addTile(pick(['boulder', 'treeSingleMoss']), cols - 2, r, 2);
  }
  sb.addTile('ngTorii', 12, 8, 3);
  sb.addTile('ngAltar', 12, 3, 2);
  sb.add('ngScroll', 13 * T, 4 * T + 6);
  sb.addTile('ngLantern', 10, 8);
  sb.addTile('ngLantern', 16, 8);
  sb.addTile('ngSombra', 13, 10);
  for (let c = 2; c <= cols - 3; c++) sb.cutscene(c, 15, 'bossIntro', 'ng_sombra');
  sb.addTile('ngPot', 4, 15);
  sb.addTile('ngPot', 21, 15);
  sb.exit(12, rows - 1, 2, 'bosque', 4);
  sb.spawn(13, rows - 3, 1);
  scenes.push(sb.finish());
}

// ---------------------------------------------------------------------------
// Sequences
// ---------------------------------------------------------------------------

const PARTICIPANTS = [
  { id: 'ng-kai', name: 'Kai', portrait: `${ACTORS}/Character/NinjaBlue/Faceset.png` },
  { id: 'ng-maestro', name: 'Maestro Ren', portrait: `${ACTORS}/Character/Master/Faceset.png` },
  { id: 'ng-goro', name: 'Goro', portrait: `${ACTORS}/Character/Villager/Faceset.png` },
  { id: 'ng-oraculo', name: 'La Oráculo', portrait: `${ACTORS}/Character/Shaman/Faceset.png` },
  { id: 'ng-espiritu', name: 'Espíritu del Miedo', portrait: `${ACTORS}/Character/Spirit/Faceset.png` },
  { id: 'ng-sombra', name: 'La Sombra', portrait: `${ACTORS}/Character/NinjaDark/Faceset.png` },
  { id: 'ng-narrador', name: '', portrait: '' },
];
const SPK = { kai: 'ng-kai', mae: 'ng-maestro', goro: 'ng-goro', ora: 'ng-oraculo', esp: 'ng-espiritu', som: 'ng-sombra', nar: 'ng-narrador' };

/**
 * Tiny graph DSL: steps run in order; a step is
 *   ['line', speaker, text] | ['set', variable, value, op?] | ['scene', sceneId, spawnId] | ['wait', s]
 *   ['if', variable, op, value, thenSteps, elseSteps]  (the branches end the sequence unless they rejoin: no join here)
 *   ['choice', speaker, prompt, [[text, steps], ...]]
 */
function buildSequence(id, name, scene, steps, participants) {
  const nodes = [];
  let n = 0;
  let col = 0;
  const mk = (type, extra, depth) => {
    const node = {
      id: `n${++n}`, type, x: 40 + (col++) * 300, y: 80 + depth * 180, speakerId: '', text: '', textStyle: 'dialogue',
      next: [], choices: [], ...extra,
    };
    nodes.push(node);
    return node;
  };
  // Returns [firstNode, lastNodes] of a step list; `tail` = nodes whose `next` the following step links into
  const build = (list, depth) => {
    let first = null;
    let tails = [];
    const link = (node) => {
      if (!first) first = node;
      for (const t of tails) t.ref[t.key].push(node.id);
    };
    for (const s of list) {
      const [kind] = s;
      if (kind === 'line') {
        const node = mk('line', { speakerId: SPK[s[1]], text: s[2] }, depth);
        link(node);
        tails = [{ ref: node, key: 'next' }];
      } else if (kind === 'set') {
        const node = mk('setVariable', { setVariable: { variable: s[1], op: s[3] ?? 'set', value: s[2] } }, depth);
        link(node);
        tails = [{ ref: node, key: 'next' }];
      } else if (kind === 'scene') {
        const node = mk('changeScene', { changeScene: { scene: s[1], spawnId: s[2] } }, depth);
        link(node);
        tails = [{ ref: node, key: 'next' }];
      } else if (kind === 'wait') {
        const node = mk('wait', { wait: { duration: s[1] } }, depth);
        link(node);
        tails = [{ ref: node, key: 'next' }];
      } else if (kind === 'if') {
        const node = mk('ifVariable', { ifVariable: { variable: s[1], op: s[2], value: s[3] }, elseNext: [] }, depth);
        link(node);
        const [tFirst, tTails] = build(s[4], depth + 1);
        const [eFirst, eTails] = build(s[5], depth + 2);
        if (tFirst) node.next.push(tFirst.id);
        if (eFirst) node.elseNext.push(eFirst.id);
        tails = [...(tFirst ? tTails : [{ ref: node, key: 'next' }]), ...(eFirst ? eTails : [{ ref: node, key: 'elseNext' }])];
      } else if (kind === 'choice') {
        const node = mk('choice', { speakerId: SPK[s[1]], text: s[2], choices: [] }, depth);
        link(node);
        tails = [];
        s[3].forEach(([text, sub], i) => {
          const item = { id: `c${i + 1}`, text, next: [] };
          node.choices.push(item);
          const [f, t] = build(sub, depth + 1 + i);
          if (f) item.next.push(f.id);
          tails.push(...(f ? t : [{ ref: item, key: 'next' }]));
        });
      }
    }
    return [first, tails];
  };
  build(steps, 0);
  return { id, name, notes: 'Generated by tools/build-ninja-game.mjs', participants, scene, lockPlayer: true, groups: [], nodes };
}

const all = Object.values(SPK);
const SEQUENCES = [
  buildSequence('ng_maestro', 'Maestro Ren', 'dojo', [
    ['if', 'gameFinished', '>=', 1, [
      ['line', 'mae', 'Has vuelto, Kai. ¿Qué decía el pergamino?'],
      ['line', 'kai', 'Lo que yo quiera que diga, Maestro.'],
      ['line', 'mae', 'Entonces ya no necesitas maestro. Solo camino.'],
    ], [
      ['if', 'dojoDone', '>=', 1, [
        ['line', 'mae', 'El sello está abierto. La aldea queda al oeste del dojo; el bosque, al este de la aldea.'],
        ['line', 'mae', 'Y recuerda: quien busca su destino con prisa, suele pasarlo de largo.'],
      ], [
        ['if', 'dummies', '>=', 3, [
          ['line', 'mae', 'Bien. Tus golpes ya no dudan.'],
          ['line', 'kai', 'Entonces, Maestro... ¿cuál es mi destino?'],
          ['line', 'mae', 'Dicen que está escrito en el Pergamino del Destino, en la cima del Monte Kaze.'],
          ['line', 'mae', 'Yo nunca lo he leído. Nunca quise saber lo que decía del mío.'],
          ['line', 'mae', 'Cruza la aldea y el bosque. Por el camino te dirán qué es el destino. No te creas a nadie.'],
          ['line', 'mae', 'Ni siquiera a mí.'],
          ['set', 'dojoDone', 1],
          ['line', 'nar', 'El sello del dojo se ha disuelto.'],
        ], [
          ['if', 'talkedMaster', '>=', 1, [
            ['line', 'mae', 'Tres muñecos, Kai. Espacio para golpear. Cuando caigan, hablaremos.'],
          ], [
            ['line', 'mae', 'Kai. Hoy cumples dieciséis inviernos.'],
            ['line', 'kai', 'Maestro, ¿cuál es mi destino?'],
            ['line', 'mae', 'Todos preguntan eso. Pocos preguntan por qué lo preguntan.'],
            ['line', 'mae', 'Antes de buscarlo, demuéstrame que sabes defenderte: derriba esos tres muñecos de paja.'],
            ['line', 'nar', 'WASD o flechas: moverte.  Espacio: atacar.  E: hablar o levantar objetos.'],
            ['set', 'talkedMaster', 1],
          ]],
        ]],
      ]],
    ]],
  ], [SPK.mae, SPK.kai, SPK.nar]),
  buildSequence('ng_sello_dojo', 'Sello del dojo', 'dojo', [
    ['line', 'nar', 'Un sello de runas cierra la puerta. Habla con el Maestro.'],
  ], [SPK.nar]),
  buildSequence('ng_goro', 'Goro', 'aldea', [
    ['if', 'helpedGoro', '>=', 1, [
      ['line', 'goro', '¡Kai! Gracias a ti los niños vuelven a jugar junto al bosque.'],
      ['line', 'goro', 'Que el deber te lleve lejos, muchacho.'],
    ], [
      ['if', 'slimes', '>=', 4, [
        ['line', 'goro', '¿Has acabado con los limos? ¡Por fin!'],
        ['line', 'goro', 'Nadie te lo pidió dos veces. Eso es el destino, ¿sabes? Hacer lo que toca, cada día.'],
        ['line', 'kai', '¿Y si lo que toca no es lo que quiero?'],
        ['line', 'goro', 'Entonces... no sé. Nunca me lo había preguntado.'],
        ['set', 'helpedGoro', 1],
      ], [
        ['line', 'goro', '¿Vas al bosque, Kai? Los limos no dejan pasar a nadie desde hace semanas.'],
        ['line', 'goro', 'Si acabas con cuatro de ellos, te lo agradeceré toda la vida.'],
        ['line', 'goro', '¿El destino? Para mí es el deber. Uno nace para algo y lo cumple. Sin más.'],
      ]],
    ]],
  ], [SPK.goro, SPK.kai]),
  buildSequence('ng_oraculo', 'La Oráculo', 'cabana', [
    ['if', 'hasKey', '>=', 1, [
      ['line', 'ora', 'La llave ya es tuya. El sello de la cueva está al este del bosque.'],
      ['line', 'ora', 'Lo que encuentres dentro... eso no lo vi. O no quise verlo.'],
    ], [
      ['line', 'ora', 'Te esperaba, Kai. O quizá no. Quizá el azar te ha traído hasta aquí.'],
      ['line', 'ora', 'El destino es una moneda en el aire, pequeño ninja. Dime:'],
      ['choice', 'ora', '¿Cara o cruz?', [
        ['Cara', [['line', 'ora', 'Cara. ¿Ves? Podría haber sido cruz.']]],
        ['Cruz', [['line', 'ora', 'Cruz. ¿Ves? Podría haber sido cara.']]],
        ['No quiero elegir', [['line', 'ora', 'No elegir también es elegir. La moneda cae igual.']]],
      ]],
      ['line', 'ora', 'Sobre el altar hay una llave de jade. Abre el sello de la Cueva del Eco.'],
      ['line', 'ora', 'Cógela... si el azar lo quiere.'],
    ]],
  ], [SPK.ora, SPK.kai]),
  buildSequence('ng_llave', 'Llave de Jade', 'cabana', [
    ['line', 'nar', 'Has conseguido la Llave de Jade. Abre el sello de la Cueva del Eco.'],
  ], [SPK.nar]),
  buildSequence('ng_sello_cueva', 'Sello de la cueva', 'bosque', [
    ['line', 'nar', 'Runas azules sellan la entrada de la cueva. Tiene la forma de una llave.'],
  ], [SPK.nar]),
  buildSequence('ng_sello_cima', 'Sello de la cima', 'bosque', [
    ['line', 'nar', 'Un sello antiguo cierra el sendero de la montaña. Se oye un eco que viene del este.'],
  ], [SPK.nar]),
  buildSequence('ng_espiritu', 'Espíritu (encuentro)', 'cueva', [
    ['line', 'esp', 'Otro que busca su destino...'],
    ['line', 'esp', 'Yo soy lo que temes encontrar. Para muchos, el destino es eso: lo que temen.'],
    ['line', 'esp', 'Por eso no lo buscan. Por eso se quedan en casa.'],
    ['line', 'kai', 'Yo ya he salido de casa.'],
    ['line', 'esp', 'Entonces demuéstramelo.'],
  ], [SPK.esp, SPK.kai]),
  buildSequence('ng_espiritu_fin', 'Espíritu (derrota)', 'cueva', [
    ['line', 'esp', 'Ya no me temes...'],
    ['line', 'esp', 'El miedo no era tu destino. Solo estaba en el camino.'],
    ['line', 'esp', 'El sendero de la cima está abierto. Ve.'],
    ['set', 'spiritFreed', 1],
  ], [SPK.esp]),
  buildSequence('ng_sombra', 'La Sombra (encuentro)', 'cima', [
    ['line', 'som', 'Llegas tarde, Kai. O pronto. Nunca lo sabrás.'],
    ['line', 'kai', '¿Quién eres?'],
    ['line', 'som', 'Soy el que no salió del dojo. El que eligió no elegir.'],
    ['line', 'som', 'Si quieres el pergamino, tendrás que pasar a través de ti mismo.'],
  ], [SPK.som, SPK.kai]),
  buildSequence('ng_sombra_fin', 'La Sombra (derrota)', 'cima', [
    ['line', 'som', 'Entonces... era verdad. Sí podías.'],
    ['line', 'som', 'Ve. Lee lo que hay escrito.'],
    ['set', 'shadowDefeated', 1],
  ], [SPK.som]),
  buildSequence('ng_pergamino', 'Pergamino del Destino', 'cima', [
    ['if', 'shadowDefeated', '>=', 1, [
      ['line', 'nar', 'Kai desenrolla el Pergamino del Destino.'],
      ['line', 'nar', '...'],
      ['line', 'nar', 'Está en blanco.'],
      ['line', 'kai', '¿En blanco? ¿Todo este camino... para nada?'],
      ['wait', 1],
      ['line', 'nar', 'Pero, poco a poco, la tinta aparece. Son tus pasos:'],
      ['line', 'nar', 'Aprendiste a defenderte.'],
      ['if', 'helpedGoro', '>=', 1, [['line', 'nar', 'Ayudaste a Goro cuando nadie lo hacía.']],
        [['line', 'nar', 'Pasaste de largo ante quien necesitaba ayuda. También eso fue un paso.']]],
      ['if', 'kills', '>=', 8, [['line', 'nar', 'Luchaste contra todo lo que se cruzó en tu camino.']],
        [['line', 'nar', 'Elegiste tus batallas.']]],
      ['if', 'deaths', '>=', 1, [['line', 'nar', 'Caíste. Y te levantaste.']],
        [['line', 'nar', 'No caíste ni una sola vez. Quizá no arriesgaste lo suficiente.']]],
      ['line', 'nar', 'Escuchaste al deber, al azar y al miedo. Ninguno de ellos era tu destino.'],
      ['line', 'mae', 'El destino no se encuentra, Kai. Se camina.'],
      ['line', 'kai', 'Entonces... lo que está escrito soy yo.'],
      ['line', 'nar', '— FIN —   Gracias por jugar «El Pergamino en Blanco».'],
      ['set', 'gameFinished', 1],
      ['scene', 'dojo', 2],
    ], [
      ['line', 'nar', 'Una presencia oscura te impide acercarte al pergamino.'],
    ]],
  ], all),
];

const VARIABLES = [
  'talkedMaster', 'dummies', 'dojoDone', 'slimes', 'helpedGoro', 'hasKey', 'kills', 'pots', 'spiritIntro', 'spiritFreed',
  'bossIntro', 'shadowDefeated', 'deaths', 'gameFinished',
].map((name) => ({ name, value: 0 }));

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

const entitiesPath = path.join(DATA, 'entities.json');
const ours = new Set(ENTITIES.map((e) => e.id));
const entities = readJson(entitiesPath).filter((e) => !ours.has(e.id));
writeJson(entitiesPath, [...entities, ...ENTITIES]);

for (const s of scenes) fs.writeFileSync(path.join(DATA, 'scenes', `${s.id}.json`), formatJson(s) + '\n');
const indexPath = path.join(DATA, 'scenes', 'index.json');
const gameIds = new Set(scenes.map((s) => s.id));
const index = readJson(indexPath).filter((e) => !gameIds.has(e.id));
writeJson(indexPath, [...scenes.map((s) => ({ id: s.id, name: s.name })), ...index]);

const seqPath = path.join(DATA, 'sequences.json');
const seqFile = readJson(seqPath);
const partIds = new Set(PARTICIPANTS.map((p) => p.id));
seqFile.participants = [...seqFile.participants.filter((p) => !partIds.has(p.id)), ...PARTICIPANTS];
seqFile.sequences = [...seqFile.sequences.filter((s) => !s.id.startsWith('ng_')), ...SEQUENCES];
writeJson(seqPath, seqFile);

const varPath = path.join(DATA, 'variables.json');
const varFile = readJson(varPath);
const varNames = new Set(VARIABLES.map((v) => v.name));
varFile.variables = [...varFile.variables.filter((v) => !varNames.has(v.name)), ...VARIABLES];
writeJson(varPath, varFile);

console.log(`Wrote ${ENTITIES.length} entities, ${scenes.length} scenes (${scenes.map((s) => s.id).join(', ')}), ${SEQUENCES.length} sequences, ${VARIABLES.length} variables.`);
