// [__DEBUG__] Collision debug mode (Inspector > Scene > "Collision debug", or F2).
// Only ever called from `__DEBUG__`-guarded code, so production builds tree-shake this whole module away.
//
// Compares the live TileCollisionGrid with what the placed props' CURRENT footprints say it should contain:
//   ok         = solid and owned by the prop whose current footprint covers it
//   ghost      = solid but no live prop's current footprint covers it (stale cell)
//   wrongOwner = solid, covered by a prop's footprint, but the grid names a different occupant
//   missing    = a prop's current footprint covers it but the grid isn't solid there

import type { SpriteBatcher } from './spriteBatcher';
import { Wander } from './actor';
import { COLLISION_BUILD, COLLISION_SOLID, COLLISION_WATER } from './collision';
import { COLLISION_CELL, footOffsetOf, TILE, type PlacedProp, type VillageLevel } from './level';

export type CollisionCellStatus = 'ok' | 'ghost' | 'wrongOwner' | 'missing' | 'ground' | 'empty';

export interface CollisionDebugReport {
  /** Occupant id each cell should have from the props' current positions (-1 = none). */
  expected: Int32Array;
  solid: number;
  ghost: number;
  wrongOwner: number;
  missing: number;
  /** True if the player's feet AABB overlaps a blocked cell (stuck inside a collider). */
  playerInside: boolean;
}

type Tint = [number, number, number, number];
const TINT = {
  ok: [0.95, 0.28, 0.25, 0.85] as Tint,
  ground: [1.0, 0.55, 0.15, 0.55] as Tint,
  ghost: [1.0, 0.2, 1.0, 1.0] as Tint,
  wrongOwner: [1.0, 0.6, 0.1, 1.0] as Tint,
  missing: [1.0, 0.92, 0.2, 1.0] as Tint,
  gridLine: [0.85, 0.9, 1.0, 0.16] as Tint,
  sprite: [1.0, 1.0, 1.0, 0.4] as Tint,
  maskBox: [0.3, 0.9, 1.0, 0.8] as Tint,
  anchor: [1.0, 1.0, 1.0, 1.0] as Tint,
  player: [0.22, 0.96, 0.62, 0.95] as Tint,
  playerStuck: [1.0, 0.1, 0.1, 1.0] as Tint,
  probe: [0.3, 0.9, 1.0, 1.0] as Tint,
  attack: [1.0, 0.92, 0.2, 0.7] as Tint,
  thrown: [0.3, 0.9, 1.0, 0.9] as Tint,
};

/** Last report, refreshed every rendered frame while the overlay is on (null while it's off). */
let lastReport: CollisionDebugReport | null = null;

export function clearCollisionReport(): void {
  lastReport = null;
}

export function buildCollisionReport(level: VillageLevel): CollisionDebugReport {
  const g = level.collisionGrid;
  const { props } = level.getDebugState();
  const expected = new Int32Array(g.cols * g.rows).fill(-1);
  for (const p of props) {
    for (const c of level.getPropCells(p)) {
      if (g.inBounds(c.col, c.row)) expected[g.index(c.col, c.row)] = p.id; // same overwrite order as rebuild
    }
  }
  const report: CollisionDebugReport = { expected, solid: 0, ghost: 0, wrongOwner: 0, missing: 0, playerInside: false };
  for (let i = 0; i < expected.length; i++) {
    const st = cellStatus(level, report, i);
    if (st === 'ok' || st === 'ghost' || st === 'wrongOwner' || st === 'ground') report.solid++;
    if (st === 'ghost') report.ghost++;
    else if (st === 'wrongOwner') report.wrongOwner++;
    else if (st === 'missing') report.missing++;
  }
  const pl = level.player;
  const C = COLLISION_CELL;
  if (pl) {
    for (let r = Math.floor((pl.y - pl.halfH * 2) / C); r <= Math.floor((pl.y - 0.001) / C); r++) {
      for (let c = Math.floor((pl.x - pl.halfW) / C); c <= Math.floor((pl.x + pl.halfW - 0.001) / C); c++) {
        if (g.isBlocked(c, r)) report.playerInside = true;
      }
    }
  }
  return report;
}

function cellStatus(level: VillageLevel, report: CollisionDebugReport, idx: number): CollisionCellStatus {
  const g = level.collisionGrid;
  const solid = (g.flags[idx] & COLLISION_SOLID) !== 0;
  const exp = report.expected[idx];
  if (solid) {
    // Background collision (Inspector > Background) with no prop on it
    if (exp < 0 && g.occupantId[idx] < 0 && g.groundFlags[idx] !== 0) return 'ground';
    if (exp < 0) return 'ghost';
    return g.occupantId[idx] === exp ? 'ok' : 'wrongOwner';
  }
  return exp >= 0 ? 'missing' : 'empty';
}

function propLabel(level: VillageLevel, id: number): string {
  if (id < 0) return 'none';
  const p = level.getDebugState().props.find((q) => q.id === id);
  return p ? `#${id} ${p.stamp.name}` : `#${id} (no longer exists)`;
}

/** One-line description of the collision cell under world point (x, y). */
export function describeCollisionCellAt(level: VillageLevel, x: number, y: number): string {
  const g = level.collisionGrid;
  const col = Math.floor(x / COLLISION_CELL);
  const row = Math.floor(y / COLLISION_CELL);
  const head = `mouse cell (${col}, ${row}) @ (${Math.round(x)}, ${Math.round(y)})px`;
  if (!g.inBounds(col, row)) return `${head} · outside the grid (always blocks)`;
  const idx = g.index(col, row);
  const f = g.flags[idx];
  const flags = [f & COLLISION_SOLID ? 'SOLID' : '', f & COLLISION_BUILD ? 'BUILD' : '', f & COLLISION_WATER ? 'WATER' : '']
    .filter(Boolean).join('|') || 'free';
  let line = `${head} · ${flags}`;
  if (!lastReport) return line;
  const st = cellStatus(level, lastReport, idx);
  if (st !== 'empty' && st !== 'missing') line += ` · occupant ${propLabel(level, g.occupantId[idx])}`;
  if (st === 'ground' || (st !== 'empty' && g.groundFlags[idx] !== 0)) line += ' · background collision';
  if (st === 'ghost') line += ' · GHOST (no prop footprint here)';
  else if (st === 'wrongOwner') line += ` · WRONG OWNER (should be ${propLabel(level, lastReport.expected[idx])})`;
  else if (st === 'missing') line += ` · MISSING (${propLabel(level, lastReport.expected[idx])} should block here)`;
  return line;
}

/** HUD text for the collision debug mode ('' while it's off). */
export function collisionHudText(level: VillageLevel, mouseWorld: { x: number; y: number } | null): string {
  const r = lastReport;
  if (!level.showColliders || !r) return '';
  let s = `collision debug (F2) · ${r.solid} solid · ghost ${r.ghost} · wrong owner ${r.wrongOwner} · missing ${r.missing}`;
  if (r.playerInside) s += ' · PLAYER INSIDE A COLLIDER';
  if (mouseWorld) s += `\n${describeCollisionCellAt(level, mouseWorld.x, mouseWorld.y)}`;
  return s;
}

/** Rect where a prop's sprite is actually drawn (animated frames are shifted down by footOffset). */
function propDrawnRect(p: PlacedProp): { x: number; y: number; w: number; h: number } {
  const s = p.stamp.sprite;
  if (s) return { x: p.x - s.frameW * 0.5, y: p.y + (s.footOffset ?? 0) - s.frameH, w: s.frameW, h: s.frameH };
  return { x: p.x - p.stamp.w * TILE * 0.5, y: p.y - p.stamp.h * TILE, w: p.stamp.w * TILE, h: p.stamp.h * TILE };
}

/** Collision debug overlay: grid, cell status, prop rects, moving bodies and hit boxes. */
export function renderCollisionDebug(level: VillageLevel, b: SpriteBatcher): void {
  const g = level.collisionGrid;
  const C = COLLISION_CELL;
  const { props, thrown, attackBox } = level.getDebugState();
  const report = buildCollisionReport(level);
  lastReport = report;

  const rect = (x: number, y: number, w: number, h: number, tint: Tint) => {
    b.submit({
      texture: level.texShadow,
      pipelineId: 'debug-rect',
      layer: 5,
      layerName: '5 · Debug Colliders',
      x, y, width: w, height: h,
      pivotX: 0,
      pivotY: 0,
      tint,
      uv: [0, 0, 1, 1],
    });
  };
  // Hollow rectangle from 4 thin rects (t = line thickness in world px)
  const outline = (x: number, y: number, w: number, h: number, tint: Tint, t = 0.35) => {
    rect(x, y, w, t, tint);
    rect(x, y + h - t, w, t, tint);
    rect(x, y, t, h, tint);
    rect(x + w - t, y, t, h, tint);
  };

  // 8px grid lines
  for (let c = 0; c <= g.cols; c++) rect(c * C - 0.1, 0, 0.2, g.rows * C, TINT.gridLine);
  for (let r = 0; r <= g.rows; r++) rect(0, r * C - 0.1, g.cols * C, 0.2, TINT.gridLine);

  // Cells by status
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const st = cellStatus(level, report, r * g.cols + c);
      if (st === 'empty') continue;
      if (st === 'missing') outline(c * C + 0.5, r * C + 0.5, C - 1, C - 1, TINT.missing, 0.6);
      else rect(c * C, r * C, C, C, TINT[st]);
    }
  }

  // Props: drawn sprite rect (white), collision-mask area when it differs from the drawn rect (cyan), anchor
  for (const p of props) {
    const d = propDrawnRect(p);
    outline(d.x, d.y, d.w, d.h, TINT.sprite);
    const mx = Math.round((p.x - p.stamp.w * TILE * 0.5) / C) * C;
    const my = Math.round((p.y + footOffsetOf(p.stamp) - p.stamp.h * TILE) / C) * C;
    const mw = p.stamp.w * TILE;
    const mh = p.stamp.h * TILE;
    if (Math.abs(mx - d.x) > 0.5 || Math.abs(my - d.y) > 0.5 || mw !== d.w || mh !== d.h) {
      outline(mx, my, mw, mh, TINT.maskBox);
    }
    rect(p.x - 1, p.y - 1, 2, 2, TINT.anchor);
    // Roamers: their current target, plus the single ground point they test when they have no footprint
    const wander = p.actor?.get(Wander);
    if (wander) {
      if (level.getPropCells(p).length === 0) rect(p.x - 1.5, p.y - 2.5, 3, 3, TINT.probe);
      if (wander.walking) outline(wander.targetX - 2, wander.targetY - 2, 4, 4, TINT.probe);
    }
  }

  // Thrown objects: ground position and the cells they'd land on
  for (const t of thrown) {
    rect(t.x - 1.5, t.y - 1.5, 3, 3, TINT.thrown);
    for (const c of level.getCellsFor(t.stamp, t.x, t.y)) outline(c.col * C, c.row * C, C, C, TINT.thrown);
  }

  // Player feet AABB (red when stuck inside a collider) and melee / lift hit box
  const pl = level.player;
  if (pl) rect(pl.x - pl.halfW, pl.y - pl.halfH * 2, pl.halfW * 2, pl.halfH * 2, report.playerInside ? TINT.playerStuck : TINT.player);
  if (attackBox) outline(attackBox.x0, attackBox.y0, attackBox.x1 - attackBox.x0, attackBox.y1 - attackBox.y0, TINT.attack);
}
