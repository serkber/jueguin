// Text styles: named looks for screen-space text (font atlas, size, fill, outline, glow, shadow, and per-slot
// keyframe animations), authored in the Text editor (texts.html) and stored in public/data/textStyles.json.
// `toRendererStyle()` turns one into the uniforms of src/textRenderer.ts.
import { normalizeTextAnimations, type TextAnimationDef } from './textAnimations';
import type { GlyphInstance, ShapeOptions, TextStyle } from './textRenderer';

export type TextAlign = 'left' | 'center' | 'right';

/**
 * Effect sizes (spacing, weight, outline, glow, shadow) are in font atlas px, so the whole look scales with `size`.
 * Outline + glow have to stay under the atlas spread (18 for the baked CutePixel atlas) or they get clipped.
 */
export interface TextStyleDef {
  /** Stable id used by game code to look the style up. */
  id: string;
  name: string;
  /** Editor preview text. */
  sample: string;
  /** Baked atlas name in public/fonts/baked (without extension). */
  font: string;
  /** Font size in screen px (CSS px) at 1x. */
  size: number;
  letterSpacing: number;
  lineSpacing: number;
  align: TextAlign;
  fill: { color: string; alpha: number; weight: number; softness: number };
  outline: { enabled: boolean; color: string; alpha: number; width: number };
  glow: { enabled: boolean; color: string; alpha: number; radius: number };
  shadow: { enabled: boolean; color: string; alpha: number; x: number; y: number; softness: number };
  /** Keyed animation clips (built-in 'intro' | 'idle' | 'outro', plus any future/custom animation types). */
  animations: Record<string, TextAnimationDef>;
}

export interface TextStylesFile {
  version: 1;
  styles: TextStyleDef[];
}

export const TEXT_STYLES_URL = '/data/textStyles.json';
export const DEFAULT_TEXT_FONT = 'cutepixel';
export const TEXT_STYLE_ID_RE = /^[A-Za-z0-9_-]+$/;

export function defaultTextStyle(id: string, name: string): TextStyleDef {
  return {
    id,
    name,
    sample: 'The quick brown fox\njumps over the lazy dog',
    font: DEFAULT_TEXT_FONT,
    size: 32,
    letterSpacing: 0,
    lineSpacing: 0,
    align: 'center',
    fill: { color: '#f4ecd8', alpha: 1, weight: 0, softness: 0 },
    outline: { enabled: true, color: '#2a1a10', alpha: 1, width: 4 },
    glow: { enabled: false, color: '#ffb040', alpha: 0.6, radius: 6 },
    shadow: { enabled: true, color: '#000000', alpha: 0.6, x: 0, y: 3, softness: 1.5 },
    animations: {},
  };
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const color = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Fills missing / invalid fields with defaults (older or hand-edited files). */
export function normalizeTextStyle(raw: unknown, fallbackId: string): TextStyleDef {
  const r = obj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  const d = defaultTextStyle(id, str(r.name, id));
  const fill = obj(r.fill);
  const outline = obj(r.outline);
  const glow = obj(r.glow);
  const shadow = obj(r.shadow);
  return {
    id,
    name: d.name,
    sample: str(r.sample, d.sample),
    font: typeof r.font === 'string' && TEXT_STYLE_ID_RE.test(r.font) ? r.font : d.font,
    size: Math.max(1, num(r.size, d.size)),
    letterSpacing: num(r.letterSpacing, d.letterSpacing),
    lineSpacing: num(r.lineSpacing, d.lineSpacing),
    align: r.align === 'left' || r.align === 'right' || r.align === 'center' ? r.align : d.align,
    fill: {
      color: color(fill.color, d.fill.color),
      alpha: num(fill.alpha, d.fill.alpha),
      weight: num(fill.weight, d.fill.weight),
      softness: Math.max(0, num(fill.softness, d.fill.softness)),
    },
    outline: {
      enabled: bool(outline.enabled, d.outline.enabled),
      color: color(outline.color, d.outline.color),
      alpha: num(outline.alpha, d.outline.alpha),
      width: Math.max(0, num(outline.width, d.outline.width)),
    },
    glow: {
      enabled: bool(glow.enabled, d.glow.enabled),
      color: color(glow.color, d.glow.color),
      alpha: num(glow.alpha, d.glow.alpha),
      radius: Math.max(0, num(glow.radius, d.glow.radius)),
    },
    shadow: {
      enabled: bool(shadow.enabled, d.shadow.enabled),
      color: color(shadow.color, d.shadow.color),
      alpha: num(shadow.alpha, d.shadow.alpha),
      x: num(shadow.x, d.shadow.x),
      y: num(shadow.y, d.shadow.y),
      softness: Math.max(0, num(shadow.softness, d.shadow.softness)),
    },
    animations: normalizeTextAnimations(r.animations),
  };
}

export function parseTextStylesFile(raw: unknown): TextStyleDef[] {
  const list = Array.isArray(obj(raw).styles) ? obj(raw).styles as unknown[] : [];
  return list.map((s, i) => normalizeTextStyle(s, `style-${i + 1}`));
}

/** Loads the shipped text styles (an empty list when the file is missing). */
export async function loadTextStyles(url = TEXT_STYLES_URL): Promise<TextStyleDef[]> {
  const resp = await fetch(url, { cache: 'no-store' });
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`Failed to load text styles from ${url} (HTTP ${resp.status}).`);
  return parseTextStylesFile(await resp.json());
}

export function hexToRgba(hex: string, alpha: number): [number, number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, Math.min(1, Math.max(0, alpha))];
}

/** Uniform side of a style (disabled layers become fully transparent / zero-sized). */
export function toRendererStyle(def: TextStyleDef): TextStyle {
  const { fill, outline, glow, shadow } = def;
  return {
    fillColor: hexToRgba(fill.color, fill.alpha),
    outlineColor: hexToRgba(outline.color, outline.enabled ? outline.alpha : 0),
    glowColor: hexToRgba(glow.color, glow.enabled ? glow.alpha : 0),
    shadowColor: hexToRgba(shadow.color, shadow.enabled ? shadow.alpha : 0),
    outlineWidth: outline.enabled ? outline.width : 0,
    glowRadius: glow.enabled ? glow.radius : 0,
    shadowOffset: [shadow.x, shadow.y],
    shadowSoftness: shadow.softness,
    dissolveCell: 4,
  };
}

/** Per-glyph side of a style (base values the animations add to). */
export function toGlyphInstance(def: TextStyleDef): GlyphInstance {
  return { weight: def.fill.weight, blur: def.fill.softness };
}

export function toShapeOptions(def: TextStyleDef): ShapeOptions {
  return { letterSpacing: def.letterSpacing, lineSpacing: def.lineSpacing, align: def.align };
}
