// Base Builder placement mode.
//   - `B` toggles build mode; a hotbar lists every buildable EntityDef (all categories except decals).
//   - `1`..`9`, `Q` / `E` or clicking a hotbar slot picks the entity to build.
//   - A translucent ghost appears right in front of the player (in the facing direction), snapped to the 8px
//     collision grid, tinted green (valid) or red (invalid).
//   - `Space` places the entity (the player plays a jump + arms-raised animation); `B` or `Esc` leaves build mode.
//   - Outside build mode, `Space` keeps attacking / destroying props (handled in VillageLevel.update).

import type { SpriteBatcher } from './spriteBatcher';
import type { EntityDef } from './entities';
import { COLLISION_CELL, footOffsetOf, TILE, type VillageLevel } from './level';

/** Gap in world px between the player's feet box and the ghost's collision footprint. */
const FRONT_GAP = 1;
const GHOST_VALID: [number, number, number, number] = [0.55, 1.0, 0.6, 0.6];
const GHOST_INVALID: [number, number, number, number] = [1.0, 0.35, 0.3, 0.55];

const HOTBAR_CSS = `
#build-bar {
  position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%);
  display: none; flex-direction: column; gap: 6px; align-items: center;
  background: #18181c; border: 1px solid #2c2c33; padding: 8px 10px;
  font: 11px/1.3 ui-monospace, SFMono-Regular, Consolas, monospace; color: #c9c9d1;
  user-select: none; z-index: 20; max-width: calc(100vw - 24px);
}
#build-bar.open { display: flex; }
#build-bar .bb-head { display: flex; gap: 12px; width: 100%; justify-content: space-between; color: #8a8a96; }
#build-bar .bb-head b { color: #e6e6ec; font-weight: 600; }
#build-bar .bb-slots { display: flex; gap: 4px; flex-wrap: wrap; justify-content: center; }
#build-bar .bb-slot {
  position: relative; width: 44px; height: 44px; padding: 0; cursor: pointer;
  background: #1f1f24; border: 1px solid #2c2c33; display: flex; align-items: center; justify-content: center;
}
#build-bar .bb-slot:hover { border-color: #4a4a55; }
#build-bar .bb-slot.sel { border-color: #7fd08a; background: #222a24; }
#build-bar .bb-slot canvas { image-rendering: pixelated; max-width: 36px; max-height: 36px; }
#build-bar .bb-slot .bb-key { position: absolute; left: 2px; top: 1px; font-size: 9px; color: #6c6c78; }
`;

export class BuildController {
  active = false;
  private defs: EntityDef[] = [];
  private selected = 0;
  private readonly bar: HTMLDivElement;
  private readonly elName: HTMLElement;
  private readonly slots: HTMLButtonElement[] = [];

  constructor(
    private readonly level: VillageLevel,
    signal: AbortSignal,
  ) {
    this.defs = level.getBuildableDefs();

    if (!document.getElementById('build-bar-style')) {
      const style = document.createElement('style');
      style.id = 'build-bar-style';
      style.textContent = HOTBAR_CSS;
      document.head.appendChild(style);
    }
    document.getElementById('build-bar')?.remove();
    this.bar = document.createElement('div');
    this.bar.id = 'build-bar';
    this.bar.innerHTML =
      `<div class="bb-head"><span>BUILD · <b id="bb-name"></b></span>` +
      `<span>1-9 / Q E: pick · Space: place · B / Esc: exit</span></div>` +
      `<div class="bb-slots"></div>`;
    document.body.appendChild(this.bar);
    signal.addEventListener('abort', () => this.bar.remove());
    this.elName = this.bar.querySelector('#bb-name')!;
    this.buildSlots(this.bar.querySelector('.bb-slots')!);
    this.select(0);

    this.installInput(signal);
  }

  private buildSlots(container: HTMLElement): void {
    // One <img> per spritesheet URL (village tileset, animal sheets, ...)
    const images = new Map<string, HTMLImageElement>();
    const imageFor = (url: string): HTMLImageElement => {
      let img = images.get(url);
      if (!img) {
        img = new Image();
        img.src = url;
        images.set(url, img);
      }
      return img;
    };
    this.defs.forEach((def, i) => {
      const img = imageFor(this.level.getEntityTexture(def).url);
      const btn = document.createElement('button');
      btn.className = 'bb-slot';
      btn.title = def.name;
      const cv = document.createElement('canvas');
      cv.width = def.w * TILE;
      cv.height = def.h * TILE;
      btn.appendChild(cv);
      if (i < 9) {
        const key = document.createElement('span');
        key.className = 'bb-key';
        key.textContent = String(i + 1);
        btn.appendChild(key);
      }
      btn.tabIndex = -1;
      // Don't let slots take focus, or Space (place) would also "click" the focused button
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => this.select(i));
      container.appendChild(btn);
      this.slots.push(btn);

      const draw = () => {
        const ctx = cv.getContext('2d')!;
        ctx.imageSmoothingEnabled = false;
        if (def.sprite) {
          // Animated entity: show its idle-down frame scaled into the slot
          const s = def.sprite;
          ctx.drawImage(img, s.idle.cols.down * s.frameW, s.idle.row * s.frameH, s.frameW, s.frameH, 0, 0, cv.width, cv.height);
        } else {
          ctx.drawImage(img, def.col * TILE, def.row * TILE, cv.width, cv.height, 0, 0, cv.width, cv.height);
        }
      };
      if (img.complete && img.naturalWidth > 0) draw();
      else img.addEventListener('load', draw, { once: true });
    });
  }

  private select(i: number): void {
    if (this.defs.length === 0) return;
    this.selected = ((i % this.defs.length) + this.defs.length) % this.defs.length;
    this.slots.forEach((s, j) => s.classList.toggle('sel', j === this.selected));
    this.elName.textContent = this.defs[this.selected].name;
  }

  setActive(on: boolean): void {
    this.active = on && this.defs.length > 0;
    this.bar.classList.toggle('open', this.active);
    // Space places while building; give it back to attack/destroy when leaving build mode
    this.level.attackEnabled = !this.active;
  }

  /**
   * Bottom-center position for `def` so its collision footprint sits right in front of the player's feet box
   * in the facing direction. Edges snap to the 8px collision grid, always rounding away from the player.
   */
  private frontPosition(def: EntityDef): { x: number; y: number } {
    const C = COLLISION_CELL;
    const gw = def.w * 2;
    const gh = def.h * 2;

    // Footprint bounds in sub-cells (falls back to the bottom tile row for props without collision)
    let c0 = gw, c1 = -1, r0 = gh, r1 = -1;
    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        if (!def.collisionCells[r * gw + c]) continue;
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
        if (r < r0) r0 = r;
        if (r > r1) r1 = r;
      }
    }
    if (c1 < 0) {
      c0 = 0; c1 = gw - 1; r0 = gh - 2; r1 = gh - 1;
    }

    const p = this.level.player;
    const px0 = p.x - p.halfW;
    const px1 = p.x + p.halfW;
    const py0 = p.y - p.halfH * 2;
    const py1 = p.y;
    const feetCy = p.y - p.halfH;
    const footCx = (c0 + c1 + 1) * C * 0.5; // footprint center relative to sprite left
    const footCy = (r0 + r1 + 1) * C * 0.5; // footprint center relative to sprite top

    let left: number;
    let top: number;
    switch (p.dir) {
      case 'down':
        top = Math.ceil((py1 + FRONT_GAP) / C) * C - r0 * C;
        left = Math.round((p.x - footCx) / C) * C;
        break;
      case 'up':
        top = Math.floor((py0 - FRONT_GAP) / C) * C - (r1 + 1) * C;
        left = Math.round((p.x - footCx) / C) * C;
        break;
      case 'left':
        left = Math.floor((px0 - FRONT_GAP) / C) * C - (c1 + 1) * C;
        top = Math.round((feetCy - footCy) / C) * C;
        break;
      default: // 'right'
        left = Math.ceil((px1 + FRONT_GAP) / C) * C - c0 * C;
        top = Math.round((feetCy - footCy) / C) * C;
        break;
    }
    // The footprint is authored on the sprite frame, which animated entities draw footOffset px below the anchor
    return { x: left + def.w * TILE * 0.5, y: top + def.h * TILE - footOffsetOf(def) };
  }

  private tryPlace(): void {
    const def = this.defs[this.selected];
    const pos = this.frontPosition(def);
    this.level.placeProp(def, pos.x, pos.y);
  }

  private installInput(signal: AbortSignal): void {
    const isEditable = (t: EventTarget | null) => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    window.addEventListener('keydown', (e) => {
      if (isEditable(e.target) || e.repeat) return;
      if (e.code === 'KeyB') {
        this.setActive(!this.active);
        return;
      }
      if (!this.active) return;
      if (e.code === 'Escape') {
        this.setActive(false);
      } else if (e.code === 'Space') {
        e.preventDefault();
        this.tryPlace();
      } else if (e.code === 'KeyQ') {
        this.select(this.selected - 1);
      } else if (e.code === 'KeyE') {
        this.select(this.selected + 1);
      } else if (/^Digit[1-9]$/.test(e.code)) {
        const i = Number(e.code.slice(5)) - 1;
        if (i < this.defs.length) this.select(i);
      }
    }, { signal });
  }

  /** Submits the translucent placement ghost (Layer 4, above the Y-sorted world, no shadows). */
  render(batcher: SpriteBatcher): void {
    if (!this.active) return;
    const def = this.defs[this.selected];
    const pos = this.frontPosition(def);
    const valid = this.level.canPlaceProp(def, pos.x, pos.y);
    const spr = this.level.getEntityStaticSprite(def);
    batcher.submit({
      texture: spr.tex,
      layer: 4,
      layerName: '4 · Build Ghost',
      x: pos.x,
      y: pos.y + spr.offsetY,
      width: spr.width,
      height: spr.height,
      pivotX: 0.5,
      pivotY: 1.0,
      tint: valid ? GHOST_VALID : GHOST_INVALID,
      uv: spr.uv,
    });
  }
}
