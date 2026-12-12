// Location title card ("you are here") shown when a level starts.
// Enter: glyphs fall in one by one as soft, fat ink blobs that condense into crisp letters with a springy landing.
// Hold: a gentle per-glyph bob and one bright "weight" sweep across the word.
// Exit: glyphs burn away from the centre outwards in pixel blocks with ember edges, drifting up like ash.
import type { ShapedText, TextRenderer, TextStyle } from './textRenderer';

const START_DELAY = 0.6;
const ENTER_STAGGER = 0.075;
const ENTER_GLYPH = 0.9;
const HOLD = 2.8;
const EXIT_STAGGER = 0.07;
const EXIT_GLYPH = 1.1;

const STYLE: TextStyle = {
  fillColor: [0.96, 0.91, 0.78, 1],
  outlineColor: [0.16, 0.1, 0.07, 1],
  glowColor: [1.0, 0.62, 0.22, 0.35],
  shadowColor: [0, 0, 0, 0.5],
  outlineWidth: 5,
  glowRadius: 7,
  shadowOffset: [0, 6],
  shadowSoftness: 3,
  dissolveCell: 4,
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const easeInCubic = (t: number) => t * t * t;
const easeOutBack = (t: number) => {
  const c1 = 1.9;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
/** Stable pseudo-random value in [-1, 1] per glyph. */
const rnd = (i: number, salt: number) => {
  const s = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};

export class LocationTitle {
  private readonly shaped: ShapedText;
  private time = 0;
  private readonly enterEnd: number;
  private readonly exitStart: number;
  private readonly end: number;

  constructor(private readonly renderer: TextRenderer, text: string) {
    this.shaped = renderer.shape(text);
    const n = this.shaped.glyphs.length;
    const mid = (n - 1) / 2;
    this.enterEnd = START_DELAY + Math.max(0, n - 1) * ENTER_STAGGER + ENTER_GLYPH;
    this.exitStart = this.enterEnd + HOLD;
    this.end = this.exitStart + Math.ceil(mid) * EXIT_STAGGER + EXIT_GLYPH;
  }

  get done(): boolean {
    return this.time >= this.end;
  }

  update(dt: number): void {
    this.time += dt;
  }

  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number, dpr: number): void {
    if (this.done || this.time < START_DELAY) return;
    const t = this.time;
    const r = this.renderer;
    const n = this.shaped.glyphs.length;
    const mid = (n - 1) / 2;
    r.begin();

    for (const g of this.shaped.glyphs) {
      const i = g.index;
      // Enter: ink blob falls in, condenses and lands with an overshoot
      const pe = clamp01((t - START_DELAY - i * ENTER_STAGGER) / ENTER_GLYPH);
      if (pe <= 0) continue;
      const settle = easeOutCubic(pe);
      const spring = easeOutBack(pe);
      let offsetX = 0;
      let offsetY = -70 * (1 - spring);
      let scale = 1 + 1.2 * (1 - spring);
      let rotation = rnd(i, 1) * 0.9 * (1 - settle);
      let weight = 5 * (1 - settle);
      const blur = 12 * (1 - settle);
      let alpha = easeOutCubic(clamp01(pe * 2.5));
      let dissolve = 0;

      // Hold: gentle bob + one bright sweep (glyphs swell slightly as it passes)
      if (t >= this.enterEnd) {
        const h = t - this.enterEnd;
        offsetY += Math.sin(h * 2.2 - i * 0.55) * 1.5 * clamp01(h * 2);
        const sweep = (h - 0.3) * 9 - i;
        weight += 1.6 * Math.max(0, 1 - Math.abs(sweep) / 1.5);
      }

      // Exit: burn away from the centre outwards, drifting up and apart
      if (t >= this.exitStart) {
        const k = Math.abs(i - mid);
        const px = clamp01((t - this.exitStart - Math.floor(k) * EXIT_STAGGER) / EXIT_GLYPH);
        const rise = easeInCubic(px);
        const side = i < mid ? -1 : i > mid ? 1 : 0;
        dissolve = Math.min(1, px * px * 1.1);
        offsetY -= 40 * rise;
        offsetX += side * (12 + 8 * rnd(i, 2)) * rise;
        rotation += (side || rnd(i, 3)) * 0.35 * rise;
        weight -= 1.5 * px;
        scale *= 1 + 0.15 * rise;
        alpha *= 1 - clamp01((px - 0.85) / 0.15);
      }

      r.push(g, { offsetX, offsetY, scale, rotation, alpha, weight, blur, dissolve });
    }

    // Big and centred near the top; font size scales with the screen height
    const fontScreenPx = Math.min(110 * dpr, Math.max(36 * dpr, screenH * 0.085));
    const scale = fontScreenPx / r.layout.fontPx;
    const originX = (screenW - this.shaped.width * scale) / 2;
    const originY = screenH * 0.18;
    r.render(encoder, view, screenW, screenH, originX, originY, scale, STYLE);
  }
}
