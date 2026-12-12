// Grid-based Tile Collision System & Axis-Separated AABB Movement Resolver.
// Designed for a 2D top-down RPG + grid-snapped Base Builder:
//   - Definitions (tile footprints) live on each Prop / Building blueprint.
//   - TileCollisionGrid stores the fast O(1) derived lookup tables (Uint8Array flags + Int32Array occupantId)
//     updated incrementally whenever props are placed, moved, or demolished.
//   - Flat TypedArrays make it trivial to share the grid with a Web Worker later for A* pathfinding.

export const COLLISION_NONE  = 0;
export const COLLISION_SOLID = 1 << 0; // Buildings, walls, rocks, trunks (blocks walking & projectiles)
export const COLLISION_WATER = 1 << 1; // Water / pits (blocks walking, allows projectiles/flying)
export const COLLISION_BUILD = 1 << 2; // Occupied by a placed prop/building (blocks new construction)

export const WALK_BLOCK_MASK = COLLISION_SOLID | COLLISION_WATER;
export const BUILD_BLOCK_MASK = COLLISION_SOLID | COLLISION_WATER | COLLISION_BUILD;

export interface Aabb {
  x: number;     // center X in world pixels
  y: number;     // center Y in world pixels
  halfW: number; // half-width in world pixels
  halfH: number; // half-height in world pixels
}

export interface TileCell {
  col: number;
  row: number;
}

export class TileCollisionGrid {
  /** Effective flags: props stamped over the ground's own flags. */
  readonly flags: Uint8Array;
  readonly occupantId: Int32Array;
  /** Background (ground) collision painted in the scene, kept apart so props never erase it. */
  readonly groundFlags: Uint8Array;

  constructor(
    readonly cols: number,
    readonly rows: number,
    readonly tileSize: number,
  ) {
    this.flags = new Uint8Array(cols * rows);
    this.occupantId = new Int32Array(cols * rows);
    this.occupantId.fill(-1);
    this.groundFlags = new Uint8Array(cols * rows);
  }

  /** Removes every prop: only the ground collision is left. */
  clear(): void {
    this.flags.set(this.groundFlags);
    this.occupantId.fill(-1);
  }

  /** Sets a cell's ground collision (`flag` 0 frees it); props stamped on the cell keep their own flags. */
  setGroundFlags(col: number, row: number, flag: number): void {
    if (!this.inBounds(col, row)) return;
    const idx = row * this.cols + col;
    const prev = this.groundFlags[idx];
    this.groundFlags[idx] = flag;
    const propFlags = this.occupantId[idx] >= 0 ? COLLISION_SOLID | COLLISION_BUILD : 0;
    this.flags[idx] = (this.flags[idx] & ~prev) | flag | propFlags;
  }

  isGroundBlocked(col: number, row: number): boolean {
    return this.inBounds(col, row) && this.groundFlags[row * this.cols + col] !== 0;
  }

  inBounds(col: number, row: number): boolean {
    return col >= 0 && col < this.cols && row >= 0 && row < this.rows;
  }

  index(col: number, row: number): number {
    return row * this.cols + col;
  }

  getFlags(col: number, row: number): number {
    if (!this.inBounds(col, row)) return COLLISION_SOLID;
    return this.flags[row * this.cols + col];
  }

  isBlocked(col: number, row: number, mask = WALK_BLOCK_MASK): boolean {
    return (this.getFlags(col, row) & mask) !== 0;
  }

  getOccupantAt(col: number, row: number): number {
    if (!this.inBounds(col, row)) return -1;
    return this.occupantId[row * this.cols + col];
  }

  /** Base-builder placement check: returns true only if every cell is in bounds and unobstructed. */
  canPlace(cells: readonly TileCell[], mask = BUILD_BLOCK_MASK): boolean {
    for (let i = 0; i < cells.length; i++) {
      const { col, row } = cells[i];
      if (!this.inBounds(col, row)) return false;
      if ((this.flags[row * this.cols + col] & mask) !== 0) return false;
    }
    return true;
  }

  /** Marks a prop's occupied tile cells in the grid (called on place / load / move). */
  stampProp(propId: number, cells: readonly TileCell[], flag = COLLISION_SOLID | COLLISION_BUILD): void {
    for (let i = 0; i < cells.length; i++) {
      const { col, row } = cells[i];
      if (!this.inBounds(col, row)) continue;
      const idx = row * this.cols + col;
      this.flags[idx] |= flag;
      this.occupantId[idx] = propId;
    }
  }

  /** Clears a prop's occupied tile cells from the grid (called on demolish / move). */
  clearProp(propId: number, cells: readonly TileCell[], flag = COLLISION_SOLID | COLLISION_BUILD): void {
    for (let i = 0; i < cells.length; i++) {
      const { col, row } = cells[i];
      if (!this.inBounds(col, row)) continue;
      const idx = row * this.cols + col;
      if (this.occupantId[idx] === propId) {
        this.flags[idx] = (this.flags[idx] & ~flag) | this.groundFlags[idx];
        this.occupantId[idx] = -1;
      }
    }
  }

  /**
   * Moves an AABB by (dx, dy) with axis-separated tile collision resolution.
   * Slides cleanly along walls & corners with zero jitter in O(1) tile checks.
   */
  moveAabb(box: Aabb, dx: number, dy: number, mask = WALK_BLOCK_MASK): { x: number; y: number; hitX: boolean; hitY: boolean } {
    const ts = this.tileSize;
    const eps = 0.001;
    let x = box.x;
    let y = box.y;
    let hitX = false;
    let hitY = false;

    // 1. Resolve X axis
    if (dx !== 0) {
      x += dx;
      const minCol = Math.floor((x - box.halfW) / ts);
      const maxCol = Math.floor((x + box.halfW - eps) / ts);
      const minRow = Math.floor((y - box.halfH) / ts);
      const maxRow = Math.floor((y + box.halfH - eps) / ts);

      for (let r = minRow; r <= maxRow; r++) {
        for (let c = minCol; c <= maxCol; c++) {
          if (this.isBlocked(c, r, mask)) {
            if (dx > 0) {
              x = c * ts - box.halfW;
            } else {
              x = (c + 1) * ts + box.halfW;
            }
            hitX = true;
          }
        }
      }
    }

    // 2. Resolve Y axis
    if (dy !== 0) {
      y += dy;
      const minCol = Math.floor((x - box.halfW) / ts);
      const maxCol = Math.floor((x + box.halfW - eps) / ts);
      const minRow = Math.floor((y - box.halfH) / ts);
      const maxRow = Math.floor((y + box.halfH - eps) / ts);

      for (let r = minRow; r <= maxRow; r++) {
        for (let c = minCol; c <= maxCol; c++) {
          if (this.isBlocked(c, r, mask)) {
            if (dy > 0) {
              y = r * ts - box.halfH;
            } else {
              y = (r + 1) * ts + box.halfH;
            }
            hitY = true;
          }
        }
      }
    }

    return { x, y, hitX, hitY };
  }
}
