// Location title card ("you are here") shown when a scene starts playing.
// Driven directly by the `location-title` TextStyleDef from public/data/textStyles.json (authored in texts.html),
// sequencing its `intro` -> `idle` (or static hold) -> `outro` animations.

import {
  boundedLoopDuration,
  computeGlyphStaggerOffsets,
  hasActiveTracks,
  pushAnimatedText,
  pushBoundedLoopText,
  totalAnimationDuration,
} from './textAnimations';
import type { ShapedText, TextRenderer } from './textRenderer';
import { toGlyphInstance, toRendererStyle, toShapeOptions, type TextStyleDef } from './textStyles';

export const LOCATION_TITLE_STYLE_ID = 'location-title';

const START_DELAY = 0.45;
const TARGET_HOLD_SECONDS = 2.4;

export class LocationTitle {
  private renderer: TextRenderer;
  private style: TextStyleDef;
  private readonly text: string;
  private shaped!: ShapedText;
  private time = 0;

  private introDur = 0;
  private idleDur = 0;
  private idleCycles = 1;
  private outroDur = 0;
  private end = 0;

  constructor(renderer: TextRenderer, text: string, style: TextStyleDef) {
    this.renderer = renderer;
    this.text = text;
    this.style = style;
    this.rebuildTimeline();
  }

  /** Hot-updates the style / font renderer (used in dev when Play reloads newly saved textStyles.json). */
  setStyle(renderer: TextRenderer, style: TextStyleDef): void {
    this.renderer = renderer;
    this.style = style;
    this.rebuildTimeline();
  }

  private rebuildTimeline(): void {
    const r = this.renderer;
    const s = this.style;
    this.shaped = r.shape(this.text, toShapeOptions(s));
    const fontPx = r.layout.fontPx;

    const intro = s.animations.intro;
    if (hasActiveTracks(intro)) {
      const { maxOffset } = computeGlyphStaggerOffsets(this.shaped, fontPx, intro.stagger);
      this.introDur = totalAnimationDuration(intro, maxOffset);
    } else {
      this.introDur = 0;
    }

    const idle = s.animations.idle;
    if (hasActiveTracks(idle)) {
      const { maxOffset } = computeGlyphStaggerOffsets(this.shaped, fontPx, idle.stagger);
      if (idle.loop) {
        this.idleCycles = Math.max(1, Math.round(TARGET_HOLD_SECONDS / Math.max(0.05, idle.duration)));
        this.idleDur = boundedLoopDuration(idle, this.idleCycles, maxOffset);
      } else {
        this.idleCycles = 1;
        this.idleDur = totalAnimationDuration(idle, maxOffset);
      }
    } else {
      this.idleCycles = 1;
      this.idleDur = TARGET_HOLD_SECONDS;
    }

    const outro = s.animations.outro;
    if (hasActiveTracks(outro)) {
      const { maxOffset } = computeGlyphStaggerOffsets(this.shaped, fontPx, outro.stagger);
      this.outroDur = totalAnimationDuration(outro, maxOffset);
    } else {
      this.outroDur = 0;
    }

    this.end = START_DELAY + this.introDur + this.idleDur + this.outroDur;
  }

  get done(): boolean {
    return this.time >= this.end;
  }

  update(dt: number): void {
    this.time += dt;
  }

  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number, dpr: number): void {
    if (this.done || this.time < START_DELAY || this.shaped.glyphs.length === 0) return;

    const r = this.renderer;
    const s = this.style;
    const t = this.time - START_DELAY;

    if (t < this.introDur && hasActiveTracks(s.animations.intro)) {
      pushAnimatedText(r, s, this.shaped, s.animations.intro, t);
    } else if (t < this.introDur + this.idleDur) {
      const idleT = t - this.introDur;
      const idle = s.animations.idle;
      if (hasActiveTracks(idle)) {
        if (idle.loop) {
          pushBoundedLoopText(r, s, this.shaped, idle, idleT, this.idleCycles);
        } else {
          pushAnimatedText(r, s, this.shaped, idle, idleT);
        }
      } else {
        const base = toGlyphInstance(s);
        r.begin();
        for (const g of this.shaped.glyphs) r.push(g, base);
      }
    } else if (hasActiveTracks(s.animations.outro)) {
      const outroT = t - this.introDur - this.idleDur;
      pushAnimatedText(r, s, this.shaped, s.animations.outro, outroT);
    } else {
      return;
    }

    const desiredScale = (s.size * dpr) / r.layout.fontPx;
    const maxFitScale = this.shaped.width > 0 ? (screenW * 0.92) / this.shaped.width : desiredScale;
    const scale = Math.min(desiredScale, maxFitScale);
    const originX = Math.round((screenW - this.shaped.width * scale) / 2);
    const originY = Math.round(screenH * 0.18);
    r.render(encoder, view, screenW, screenH, originX, originY, scale, toRendererStyle(s));
  }
}
