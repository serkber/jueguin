// Extensible per-glyph keyframe animation model and runtime evaluator for TextStyleDef.
//
// Architecture:
//   - Animation slots live in an open dictionary `style.animations[slotId]` (`BUILTIN_TEXT_ANIM_SLOTS` defines
//     'intro', 'idle', 'outro' today; adding new built-in or custom slots requires zero schema changes).
//   - Each animation holds `duration`, `loop`, per-letter `stagger` ('index' order or 'x' coordinate, from start /
//     center / end, with `delay` in seconds), and an ordered list of property `tracks`.
//   - `TEXT_TRACK_DEFS` declares every animatable property supported by TextStyleDef + TextRenderer + text_ui.wgsl.

import type { GlyphInstance, ShapedGlyph, ShapedText, TextRenderer } from './textRenderer';
import { hexToRgba, TEXT_STYLE_ID_RE, type TextStyleDef } from './textStyles';

// ---------- Animation Slots (open to future animation types) ----------

export interface TextAnimSlotSpec {
  id: string;
  label: string;
  defaultLoop: boolean;
  defaultDuration: number;
}

export const BUILTIN_TEXT_ANIM_SLOTS: readonly TextAnimSlotSpec[] = [
  { id: 'intro', label: 'Intro', defaultLoop: false, defaultDuration: 0.6 },
  { id: 'idle', label: 'Idle', defaultLoop: true, defaultDuration: 1.2 },
  { id: 'outro', label: 'Outro', defaultLoop: false, defaultDuration: 0.6 },
];

export type BuiltinTextAnimSlotId = 'intro' | 'idle' | 'outro';
export type TextAnimSlotId = BuiltinTextAnimSlotId | (string & {});

export function getSlotSpec(slotId: string): TextAnimSlotSpec {
  const found = BUILTIN_TEXT_ANIM_SLOTS.find((s) => s.id === slotId);
  if (found) return found;
  const label = slotId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return { id: slotId, label, defaultLoop: false, defaultDuration: 0.6 };
}

/** Built-in slots first, followed by any extra custom slots stored on `animations`. */
export function listTextAnimSlots(animations?: Record<string, TextAnimationDef>): TextAnimSlotSpec[] {
  const out = [...BUILTIN_TEXT_ANIM_SLOTS];
  if (animations) {
    for (const key of Object.keys(animations)) {
      if (!out.some((s) => s.id === key)) out.push(getSlotSpec(key));
    }
  }
  return out;
}

// ---------- Interpolation / Easing ----------

export type TextInterpMode =
  | 'linear'
  | 'smooth'
  | 'step'
  | 'easeIn'
  | 'easeOut'
  | 'easeInOut'
  | 'backOut'
  | 'backIn'
  | 'elasticOut'
  | 'bounceOut';

export const TEXT_INTERP_MODES: readonly { value: TextInterpMode; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'smooth', label: 'Smooth' },
  { value: 'step', label: 'Step (Hold)' },
  { value: 'easeOut', label: 'Ease Out' },
  { value: 'easeIn', label: 'Ease In' },
  { value: 'easeInOut', label: 'Ease In-Out' },
  { value: 'backOut', label: 'Overshoot (Back Out)' },
  { value: 'backIn', label: 'Anticipate (Back In)' },
  { value: 'elasticOut', label: 'Elastic Out' },
  { value: 'bounceOut', label: 'Bounce Out' },
];

const TEXT_INTERP_SET = new Set<string>(TEXT_INTERP_MODES.map((m) => m.value));

function bounceOut(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) {
    const u = t - 1.5 / d1;
    return n1 * u * u + 0.75;
  }
  if (t < 2.5 / d1) {
    const u = t - 2.25 / d1;
    return n1 * u * u + 0.9375;
  }
  const u = t - 2.625 / d1;
  return n1 * u * u + 0.984375;
}

export function evalTextInterp(mode: TextInterpMode, rawT: number): number {
  const t = Math.min(1, Math.max(0, rawT));
  switch (mode) {
    case 'linear':
      return t;
    case 'step':
      return t >= 1 ? 1 : 0;
    case 'smooth':
      return t * t * (3 - 2 * t);
    case 'easeIn':
      return t * t * t;
    case 'easeOut':
      return 1 - (1 - t) ** 3;
    case 'easeInOut':
      return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
    case 'backOut': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
    }
    case 'backIn': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return c3 * t * t * t - c1 * t * t;
    }
    case 'elasticOut': {
      if (t === 0 || t === 1) return t;
      return 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
    }
    case 'bounceOut':
      return bounceOut(t);
  }
}

// ---------- Track Property Registry ----------

export type TextTrackProperty =
  | 'size'
  | 'xPos'
  | 'yPos'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'opacity'
  | 'letterSpacing'
  | 'lineSpacing'
  | 'fillColor'
  | 'fillAlpha'
  | 'weight'
  | 'softness'
  | 'outlineColor'
  | 'outlineAlpha'
  | 'outlineWidth'
  | 'glowColor'
  | 'glowAlpha'
  | 'glowRadius'
  | 'shadowColor'
  | 'shadowAlpha'
  | 'shadowX'
  | 'shadowY'
  | 'shadowSoftness'
  | 'dissolve'
  | 'dissolveCell';

export type TextTrackGroup = 'Transform' | 'Layout' | 'Fill' | 'Outline' | 'Glow' | 'Shadow' | 'Effects';

export interface TextTrackSpec {
  property: TextTrackProperty;
  group: TextTrackGroup;
  label: string;
  kind: 'number' | 'color';
  unit: string;
  min: number;
  max: number;
  step: number;
  hardMin: number;
  /** Natural rest value for `style` (what the glyph uses when the track is absent). */
  restValue: (style: TextStyleDef) => number | string;
  /** Suggested entry / peak offset when seeding a brand-new track in the editor. */
  introDelta?: number;
  idleDelta?: number;
  outroDelta?: number;
}

export const TEXT_TRACK_DEFS: readonly TextTrackSpec[] = [
  // Transform
  {
    property: 'size', group: 'Transform', label: 'Size', kind: 'number', unit: '×',
    min: 0, max: 3, step: 0.05, hardMin: 0, restValue: () => 1,
    introDelta: -1, idleDelta: 0.08, outroDelta: -1,
  },
  {
    property: 'xPos', group: 'Transform', label: 'XPos', kind: 'number', unit: 'px',
    min: -120, max: 120, step: 1, hardMin: -Infinity, restValue: () => 0,
    introDelta: -24, idleDelta: 2, outroDelta: 24,
  },
  {
    property: 'yPos', group: 'Transform', label: 'YPos', kind: 'number', unit: 'px',
    min: -120, max: 120, step: 1, hardMin: -Infinity, restValue: () => 0,
    introDelta: -36, idleDelta: -4, outroDelta: -36,
  },
  {
    property: 'scaleX', group: 'Transform', label: 'Scale X', kind: 'number', unit: '×',
    min: 0, max: 3, step: 0.05, hardMin: 0, restValue: () => 1,
    introDelta: -0.5, idleDelta: 0.06, outroDelta: -0.5,
  },
  {
    property: 'scaleY', group: 'Transform', label: 'Scale Y', kind: 'number', unit: '×',
    min: 0, max: 3, step: 0.05, hardMin: 0, restValue: () => 1,
    introDelta: 0.5, idleDelta: -0.06, outroDelta: -0.5,
  },
  {
    property: 'rotation', group: 'Transform', label: 'Rotation', kind: 'number', unit: '°',
    min: -180, max: 180, step: 1, hardMin: -Infinity, restValue: () => 0,
    introDelta: -25, idleDelta: 4, outroDelta: 20,
  },
  {
    property: 'opacity', group: 'Transform', label: 'Opacity', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: () => 1,
    introDelta: -1, idleDelta: -0.15, outroDelta: -1,
  },

  // Layout
  {
    property: 'letterSpacing', group: 'Layout', label: 'Letter Spacing', kind: 'number', unit: 'px',
    min: -20, max: 50, step: 0.5, hardMin: -Infinity, restValue: (s) => s.letterSpacing,
    introDelta: 12, idleDelta: 1.5, outroDelta: 10,
  },
  {
    property: 'lineSpacing', group: 'Layout', label: 'Line Spacing', kind: 'number', unit: 'px',
    min: -40, max: 80, step: 1, hardMin: -Infinity, restValue: (s) => s.lineSpacing,
    introDelta: 16, idleDelta: 2, outroDelta: 12,
  },

  // Fill
  {
    property: 'fillColor', group: 'Fill', label: 'Fill Color', kind: 'color', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => s.fill.color,
  },
  {
    property: 'fillAlpha', group: 'Fill', label: 'Fill Alpha', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => s.fill.alpha,
    introDelta: -1, idleDelta: -0.2, outroDelta: -1,
  },
  {
    property: 'weight', group: 'Fill', label: 'Fill Weight', kind: 'number', unit: 'px',
    min: -6, max: 12, step: 0.25, hardMin: -18, restValue: (s) => s.fill.weight,
    introDelta: 4, idleDelta: 1.25, outroDelta: -2,
  },
  {
    property: 'softness', group: 'Fill', label: 'Fill Softness', kind: 'number', unit: 'px',
    min: 0, max: 16, step: 0.25, hardMin: 0, restValue: (s) => s.fill.softness,
    introDelta: 8, idleDelta: 1, outroDelta: 6,
  },

  // Outline
  {
    property: 'outlineColor', group: 'Outline', label: 'Outline Color', kind: 'color', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => s.outline.color,
  },
  {
    property: 'outlineAlpha', group: 'Outline', label: 'Outline Alpha', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => (s.outline.enabled ? s.outline.alpha : 0),
    introDelta: -1, idleDelta: -0.2, outroDelta: -1,
  },
  {
    property: 'outlineWidth', group: 'Outline', label: 'Outline Width', kind: 'number', unit: 'px',
    min: 0, max: 18, step: 0.25, hardMin: 0, restValue: (s) => (s.outline.enabled ? s.outline.width : 0),
    introDelta: 3, idleDelta: 1, outroDelta: -4,
  },

  // Glow
  {
    property: 'glowColor', group: 'Glow', label: 'Glow Color', kind: 'color', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => s.glow.color,
  },
  {
    property: 'glowAlpha', group: 'Glow', label: 'Glow Alpha', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => (s.glow.enabled ? s.glow.alpha : 0),
    introDelta: 0.5, idleDelta: 0.35, outroDelta: 0.6,
  },
  {
    property: 'glowRadius', group: 'Glow', label: 'Glow Radius', kind: 'number', unit: 'px',
    min: 0, max: 18, step: 0.25, hardMin: 0, restValue: (s) => (s.glow.enabled ? s.glow.radius : 0),
    introDelta: 6, idleDelta: 4, outroDelta: 8,
  },

  // Shadow
  {
    property: 'shadowColor', group: 'Shadow', label: 'Shadow Color', kind: 'color', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => s.shadow.color,
  },
  {
    property: 'shadowAlpha', group: 'Shadow', label: 'Shadow Alpha', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: (s) => (s.shadow.enabled ? s.shadow.alpha : 0),
    introDelta: -0.5, idleDelta: -0.15, outroDelta: -0.5,
  },
  {
    property: 'shadowX', group: 'Shadow', label: 'Shadow Offset X', kind: 'number', unit: 'px',
    min: -24, max: 24, step: 0.5, hardMin: -Infinity, restValue: (s) => s.shadow.x,
    introDelta: 6, idleDelta: 2, outroDelta: 6,
  },
  {
    property: 'shadowY', group: 'Shadow', label: 'Shadow Offset Y', kind: 'number', unit: 'px',
    min: -24, max: 24, step: 0.5, hardMin: -Infinity, restValue: (s) => s.shadow.y,
    introDelta: 10, idleDelta: 2, outroDelta: 10,
  },
  {
    property: 'shadowSoftness', group: 'Shadow', label: 'Shadow Softness', kind: 'number', unit: 'px',
    min: 0, max: 16, step: 0.25, hardMin: 0, restValue: (s) => s.shadow.softness,
    introDelta: 6, idleDelta: 1.5, outroDelta: 6,
  },

  // Effects
  {
    property: 'dissolve', group: 'Effects', label: 'Dissolve', kind: 'number', unit: '',
    min: 0, max: 1, step: 0.01, hardMin: 0, restValue: () => 0,
    introDelta: 1, idleDelta: 0, outroDelta: 1,
  },
  {
    property: 'dissolveCell', group: 'Effects', label: 'Dissolve Block', kind: 'number', unit: 'px',
    min: 1, max: 16, step: 0.5, hardMin: 0.5, restValue: () => 4,
    introDelta: 4, idleDelta: 0, outroDelta: 4,
  },
];

export const TEXT_TRACK_MAP = new Map<TextTrackProperty, TextTrackSpec>(
  TEXT_TRACK_DEFS.map((d) => [d.property, d]),
);

// ---------- Data Model ----------

export type TextStaggerMode = 'index' | 'x';
export type TextStaggerFrom = 'start' | 'center' | 'end';

export interface TextStaggerDef {
  mode: TextStaggerMode;
  from: TextStaggerFrom;
  /** Delay in seconds per letter ('index') or per character-width unit ('x'). */
  delay: number;
}

export interface TextKeyframe {
  /** Keyframe time in seconds within `[0, duration]`. */
  time: number;
  /** Number for numeric tracks, `#rrggbb` lowercase hex string for colour tracks. */
  value: number | string;
  /** Interpolation curve used from this keyframe to the next keyframe. */
  interp: TextInterpMode;
}

export interface TextTrackDef {
  property: TextTrackProperty;
  enabled: boolean;
  keys: TextKeyframe[];
}

export interface TextAnimationDef {
  /** Per-letter track duration in seconds. */
  duration: number;
  /** When true, each letter wraps continuously with modulo phase offset (typical for Idle). */
  loop: boolean;
  stagger: TextStaggerDef;
  tracks: TextTrackDef[];
}

export function defaultTextAnimation(slotId: string): TextAnimationDef {
  const spec = getSlotSpec(slotId);
  return {
    duration: spec.defaultDuration,
    loop: spec.defaultLoop,
    stagger: { mode: 'index', from: 'start', delay: 0.05 },
    tracks: [],
  };
}

export function hasActiveTracks(anim?: TextAnimationDef): boolean {
  return !!anim && anim.tracks.some((tr) => tr.enabled && tr.keys.length > 0);
}

/** Creates a newly added track seeded with natural keyframes for the target animation slot. */
export function createSeededTrack(property: TextTrackProperty, style: TextStyleDef, slotId: string, duration: number): TextTrackDef {
  const spec = TEXT_TRACK_MAP.get(property)!;
  const dur = Math.max(0.05, roundTime(duration));
  const rest = spec.restValue(style);

  if (spec.kind === 'color') {
    const c = String(rest);
    if (slotId === 'idle') {
      return {
        property,
        enabled: true,
        keys: [
          { time: 0, value: c, interp: 'smooth' },
          { time: roundTime(dur * 0.5), value: '#ffffff', interp: 'smooth' },
          { time: dur, value: c, interp: 'linear' },
        ],
      };
    }
    return {
      property,
      enabled: true,
      keys: [
        { time: 0, value: slotId === 'intro' ? '#ffffff' : c, interp: 'easeOut' },
        { time: dur, value: slotId === 'outro' ? '#ffffff' : c, interp: 'linear' },
      ],
    };
  }

  const restNum = Number(rest);
  const clampSpec = (v: number) => {
    const hi = spec.unit === '' && spec.max === 1 ? 1 : Infinity;
    return Math.round(Math.min(hi, Math.max(spec.hardMin, v)) * 1000) / 1000;
  };

  if (slotId === 'idle') {
    const peak = clampSpec(restNum + (spec.idleDelta ?? 0));
    return {
      property,
      enabled: true,
      keys: [
        { time: 0, value: restNum, interp: 'smooth' },
        { time: roundTime(dur * 0.5), value: peak, interp: 'smooth' },
        { time: dur, value: restNum, interp: 'linear' },
      ],
    };
  }

  if (slotId === 'outro') {
    const endVal = clampSpec(restNum + (spec.outroDelta ?? 0));
    return {
      property,
      enabled: true,
      keys: [
        { time: 0, value: restNum, interp: 'easeIn' },
        { time: dur, value: endVal, interp: 'linear' },
      ],
    };
  }

  // 'intro' and any future non-looping custom slots default to settling onto `restNum`
  const startVal = clampSpec(restNum + (spec.introDelta ?? 0));
  return {
    property,
    enabled: true,
    keys: [
      { time: 0, value: startVal, interp: property === 'yPos' || property === 'size' ? 'backOut' : 'easeOut' },
      { time: dur, value: restNum, interp: 'linear' },
    ],
  };
}

export function roundTime(t: number): number {
  return Math.round(Math.max(0, t) * 1000) / 1000;
}

export function sortTrackKeys(track: TextTrackDef): void {
  track.keys.sort((a, b) => a.time - b.time);
}

// ---------- Normalization (JSON load / save resilience) ----------

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const hexColor = (v: unknown, fallback: string) =>
  typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
const asObj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function normalizeTextAnimation(raw: unknown, slotId: string): TextAnimationDef {
  const r = asObj(raw);
  const d = defaultTextAnimation(slotId);
  const duration = Math.max(0.05, num(r.duration, d.duration));
  const loop = bool(r.loop, d.loop);
  const st = asObj(r.stagger);
  const stagger: TextStaggerDef = {
    mode: st.mode === 'x' ? 'x' : 'index',
    from: st.from === 'center' || st.from === 'end' ? st.from : 'start',
    delay: Math.max(0, num(st.delay, d.stagger.delay)),
  };

  const rawTracks = Array.isArray(r.tracks) ? r.tracks : [];
  const seen = new Set<TextTrackProperty>();
  const tracks: TextTrackDef[] = [];
  for (const item of rawTracks) {
    const tr = asObj(item);
    const prop = tr.property as TextTrackProperty;
    const spec = TEXT_TRACK_MAP.get(prop);
    if (!spec || seen.has(prop)) continue;
    seen.add(prop);
    const rawKeys = Array.isArray(tr.keys) ? tr.keys : [];
    const keys: TextKeyframe[] = rawKeys.map((k) => {
      const ko = asObj(k);
      const time = Math.min(duration, Math.max(0, roundTime(num(ko.time, 0))));
      const interp = typeof ko.interp === 'string' && TEXT_INTERP_SET.has(ko.interp)
        ? (ko.interp as TextInterpMode)
        : 'linear';
      const value = spec.kind === 'color'
        ? hexColor(ko.value, '#ffffff')
        : Math.max(spec.hardMin, num(ko.value, 0));
      return { time, value, interp };
    });
    keys.sort((a, b) => a.time - b.time);
    tracks.push({ property: prop, enabled: bool(tr.enabled, true), keys });
  }

  return { duration, loop, stagger, tracks };
}

export function normalizeTextAnimations(raw: unknown): Record<string, TextAnimationDef> {
  const r = asObj(raw);
  const out: Record<string, TextAnimationDef> = {};
  for (const [slotId, val] of Object.entries(r)) {
    if (!TEXT_STYLE_ID_RE.test(slotId) || !val || typeof val !== 'object') continue;
    out[slotId] = normalizeTextAnimation(val, slotId);
  }
  return out;
}

// ---------- Per-Glyph Evaluation ----------

function parseHexRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function evaluateTrackNumber(track: TextTrackDef, localT: number, fallback: number): number {
  const keys = track.keys;
  if (keys.length === 0) return fallback;
  if (keys.length === 1 || localT <= keys[0].time) return Number(keys[0].value);
  const last = keys[keys.length - 1];
  if (localT >= last.time) return Number(last.value);

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (localT <= b.time) {
      const span = b.time - a.time;
      const u = span > 1e-6 ? (localT - a.time) / span : 1;
      const e = evalTextInterp(a.interp, u);
      const va = Number(a.value);
      const vb = Number(b.value);
      return va + (vb - va) * e;
    }
  }
  return Number(last.value);
}

export function evaluateTrackColorRgb(track: TextTrackDef, localT: number, fallbackHex: string): [number, number, number] {
  const keys = track.keys;
  if (keys.length === 0) return parseHexRgb(fallbackHex);
  if (keys.length === 1 || localT <= keys[0].time) return parseHexRgb(String(keys[0].value));
  const last = keys[keys.length - 1];
  if (localT >= last.time) return parseHexRgb(String(last.value));

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (localT <= b.time) {
      const span = b.time - a.time;
      const u = span > 1e-6 ? (localT - a.time) / span : 1;
      const e = evalTextInterp(a.interp, u);
      const ca = parseHexRgb(String(a.value));
      const cb = parseHexRgb(String(b.value));
      return [
        Math.min(1, Math.max(0, ca[0] + (cb[0] - ca[0]) * e)),
        Math.min(1, Math.max(0, ca[1] + (cb[1] - ca[1]) * e)),
        Math.min(1, Math.max(0, ca[2] + (cb[2] - ca[2]) * e)),
      ];
    }
  }
  return parseHexRgb(String(last.value));
}

export function evaluateTrackColorHex(track: TextTrackDef, localT: number, fallbackHex: string): string {
  const [r, g, b] = evaluateTrackColorRgb(track, localT, fallbackHex);
  return rgbToHex(r, g, b);
}

/**
 * Computes per-glyph start delays (in seconds) across `shaped.glyphs` for `stagger`.
 * The leading glyph(s) always start at `0s`; returns both the offset array and `maxOffset`.
 */
export function computeGlyphStaggerOffsets(
  shaped: ShapedText,
  fontPx: number,
  stagger: TextStaggerDef,
): { offsets: Float32Array; maxOffset: number } {
  const n = shaped.glyphs.length;
  const offsets = new Float32Array(n);
  if (n <= 1 || stagger.delay <= 0) return { offsets, maxOffset: 0 };

  let maxOffset = 0;
  if (stagger.mode === 'x') {
    // Normalize X distance by roughly one average character advance (~0.5 * fontPx) so delay values stay intuitive
    const charUnit = Math.max(1, fontPx * 0.5);
    let minCx = Infinity;
    let maxCx = -Infinity;
    for (const g of shaped.glyphs) {
      const cx = g.x + g.glyph.w * 0.5;
      if (cx < minCx) minCx = cx;
      if (cx > maxCx) maxCx = cx;
    }
    const midCx = (minCx + maxCx) * 0.5;
    for (let i = 0; i < n; i++) {
      const g = shaped.glyphs[i];
      const cx = g.x + g.glyph.w * 0.5;
      const dist = stagger.from === 'end'
        ? maxCx - cx
        : stagger.from === 'center'
          ? Math.abs(cx - midCx)
          : cx - minCx;
      const off = Math.max(0, (dist / charUnit) * stagger.delay);
      offsets[i] = off;
      if (off > maxOffset) maxOffset = off;
    }
  } else {
    const mid = (n - 1) * 0.5;
    for (let i = 0; i < n; i++) {
      const unit = stagger.from === 'end'
        ? n - 1 - i
        : stagger.from === 'center'
          ? Math.abs(i - mid)
          : i;
      const off = unit * stagger.delay;
      offsets[i] = off;
      if (off > maxOffset) maxOffset = off;
    }
  }
  return { offsets, maxOffset };
}

/** Total clip playback duration in seconds (for non-looping animations, includes the stagger tail). */
export function totalAnimationDuration(anim: TextAnimationDef, maxOffset: number): number {
  const dur = Math.max(0.05, anim.duration);
  return anim.loop ? dur : dur + maxOffset;
}

export function glyphLocalTime(anim: TextAnimationDef, globalTime: number, glyphOffset: number): number {
  const dur = Math.max(0.01, anim.duration);
  const raw = globalTime - glyphOffset;
  if (anim.loop) {
    return ((raw % dur) + dur) % dur;
  }
  return Math.min(dur, Math.max(0, raw));
}

/** Evaluates all active tracks of `anim` for a single glyph `g` at `localT` and returns its `GlyphInstance`. */
export function evaluateGlyphAnimation(
  style: TextStyleDef,
  g: ShapedGlyph,
  anim: TextAnimationDef,
  localT: number,
): GlyphInstance {
  let offsetX = 0;
  let offsetY = 0;
  let sizeMul = 1;
  let scaleX = 1;
  let scaleY = 1;
  let rotationDeg = 0;
  let opacity = 1;
  let weight = style.fill.weight;
  let blur = style.fill.softness;
  let dissolve = 0;

  let fillRgb: [number, number, number] | null = null;
  let fillAlpha: number | null = null;
  let outlineRgb: [number, number, number] | null = null;
  let outlineAlpha: number | null = null;
  let outlineWidth: number | undefined;
  let glowRgb: [number, number, number] | null = null;
  let glowAlpha: number | null = null;
  let glowRadius: number | undefined;
  let shadowRgb: [number, number, number] | null = null;
  let shadowAlpha: number | null = null;
  let shadowX: number | null = null;
  let shadowY: number | null = null;
  let shadowSoftness: number | undefined;
  let dissolveCell: number | undefined;

  for (const tr of anim.tracks) {
    if (!tr.enabled || tr.keys.length === 0) continue;
    switch (tr.property) {
      case 'size':
        sizeMul = Math.max(0, evaluateTrackNumber(tr, localT, 1));
        break;
      case 'xPos':
        offsetX += evaluateTrackNumber(tr, localT, 0);
        break;
      case 'yPos':
        offsetY += evaluateTrackNumber(tr, localT, 0);
        break;
      case 'scaleX':
        scaleX = Math.max(0, evaluateTrackNumber(tr, localT, 1));
        break;
      case 'scaleY':
        scaleY = Math.max(0, evaluateTrackNumber(tr, localT, 1));
        break;
      case 'rotation':
        rotationDeg = evaluateTrackNumber(tr, localT, 0);
        break;
      case 'opacity':
        opacity = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, 1)));
        break;
      case 'letterSpacing': {
        const delta = evaluateTrackNumber(tr, localT, style.letterSpacing) - style.letterSpacing;
        const anchor = style.align === 'left'
          ? 0
          : style.align === 'right'
            ? Math.max(0, g.lineCols - 1)
            : Math.max(0, g.lineCols - 1) * 0.5;
        offsetX += (g.col - anchor) * delta;
        break;
      }
      case 'lineSpacing': {
        const delta = evaluateTrackNumber(tr, localT, style.lineSpacing) - style.lineSpacing;
        offsetY += g.line * delta;
        break;
      }
      case 'fillColor':
        fillRgb = evaluateTrackColorRgb(tr, localT, style.fill.color);
        break;
      case 'fillAlpha':
        fillAlpha = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, style.fill.alpha)));
        break;
      case 'weight':
        weight = evaluateTrackNumber(tr, localT, style.fill.weight);
        break;
      case 'softness':
        blur = Math.max(0, evaluateTrackNumber(tr, localT, style.fill.softness));
        break;
      case 'outlineColor':
        outlineRgb = evaluateTrackColorRgb(tr, localT, style.outline.color);
        break;
      case 'outlineAlpha':
        outlineAlpha = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, style.outline.enabled ? style.outline.alpha : 0)));
        break;
      case 'outlineWidth':
        outlineWidth = Math.max(0, evaluateTrackNumber(tr, localT, style.outline.enabled ? style.outline.width : 0));
        break;
      case 'glowColor':
        glowRgb = evaluateTrackColorRgb(tr, localT, style.glow.color);
        break;
      case 'glowAlpha':
        glowAlpha = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, style.glow.enabled ? style.glow.alpha : 0)));
        break;
      case 'glowRadius':
        glowRadius = Math.max(0, evaluateTrackNumber(tr, localT, style.glow.enabled ? style.glow.radius : 0));
        break;
      case 'shadowColor':
        shadowRgb = evaluateTrackColorRgb(tr, localT, style.shadow.color);
        break;
      case 'shadowAlpha':
        shadowAlpha = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, style.shadow.enabled ? style.shadow.alpha : 0)));
        break;
      case 'shadowX':
        shadowX = evaluateTrackNumber(tr, localT, style.shadow.x);
        break;
      case 'shadowY':
        shadowY = evaluateTrackNumber(tr, localT, style.shadow.y);
        break;
      case 'shadowSoftness':
        shadowSoftness = Math.max(0, evaluateTrackNumber(tr, localT, style.shadow.softness));
        break;
      case 'dissolve':
        dissolve = Math.min(1, Math.max(0, evaluateTrackNumber(tr, localT, 0)));
        break;
      case 'dissolveCell':
        dissolveCell = Math.max(0.5, evaluateTrackNumber(tr, localT, 4));
        break;
    }
  }

  const inst: GlyphInstance = {
    offsetX,
    offsetY,
    scale: sizeMul,
    scaleX,
    scaleY,
    rotation: (rotationDeg * Math.PI) / 180,
    alpha: opacity,
    weight,
    blur,
    dissolve,
    outlineWidth,
    glowRadius,
    shadowSoftness,
    dissolveCell,
  };

  if (fillRgb || fillAlpha !== null) {
    const base = hexToRgba(style.fill.color, style.fill.alpha);
    inst.fillColor = [fillRgb ? fillRgb[0] : base[0], fillRgb ? fillRgb[1] : base[1], fillRgb ? fillRgb[2] : base[2], fillAlpha ?? base[3]];
  }
  if (outlineRgb || outlineAlpha !== null || (outlineWidth !== undefined && !style.outline.enabled)) {
    const defaultAlpha = style.outline.enabled ? style.outline.alpha : (outlineWidth && outlineWidth > 0 ? 1 : 0);
    const base = hexToRgba(style.outline.color, defaultAlpha);
    inst.outlineColor = [outlineRgb ? outlineRgb[0] : base[0], outlineRgb ? outlineRgb[1] : base[1], outlineRgb ? outlineRgb[2] : base[2], outlineAlpha ?? base[3]];
  }
  if (glowRgb || glowAlpha !== null || (glowRadius !== undefined && !style.glow.enabled)) {
    const defaultAlpha = style.glow.enabled ? style.glow.alpha : (glowRadius && glowRadius > 0 ? style.glow.alpha : 0);
    const base = hexToRgba(style.glow.color, defaultAlpha);
    inst.glowColor = [glowRgb ? glowRgb[0] : base[0], glowRgb ? glowRgb[1] : base[1], glowRgb ? glowRgb[2] : base[2], glowAlpha ?? base[3]];
  }
  if (shadowRgb || shadowAlpha !== null) {
    const base = hexToRgba(style.shadow.color, style.shadow.enabled ? style.shadow.alpha : 0);
    inst.shadowColor = [shadowRgb ? shadowRgb[0] : base[0], shadowRgb ? shadowRgb[1] : base[1], shadowRgb ? shadowRgb[2] : base[2], shadowAlpha ?? base[3]];
  }
  if (shadowX !== null || shadowY !== null) {
    inst.shadowOffset = [shadowX ?? style.shadow.x, shadowY ?? style.shadow.y];
  }

  return inst;
}

/** Queues every glyph of `shaped` into `renderer` evaluated against `anim` at `globalTime`. */
export function pushAnimatedText(
  renderer: TextRenderer,
  style: TextStyleDef,
  shaped: ShapedText,
  anim: TextAnimationDef,
  globalTime: number,
): void {
  const { offsets } = computeGlyphStaggerOffsets(shaped, renderer.layout.fontPx, anim.stagger);
  renderer.begin();
  for (let i = 0; i < shaped.glyphs.length; i++) {
    const g = shaped.glyphs[i];
    const localT = glyphLocalTime(anim, globalTime, offsets[i]);
    renderer.push(g, evaluateGlyphAnimation(style, g, anim, localT));
  }
}

/**
 * Plays a looping animation (`Idle`) for a finite number of `cycles` inside a sequence (`Intro → Idle → Outro`)
 * without discontinuities at the seams: each letter waits at `t = 0` until its stagger offset, runs `cycles` full
 * periods `[0, duration)`, and settles at `t = duration` while trailing letters finish their last cycle.
 */
export function boundedLoopDuration(anim: TextAnimationDef, cycles: number, maxOffset: number): number {
  const dur = Math.max(0.05, anim.duration);
  return Math.max(1, cycles) * dur + maxOffset;
}

export function pushBoundedLoopText(
  renderer: TextRenderer,
  style: TextStyleDef,
  shaped: ShapedText,
  anim: TextAnimationDef,
  globalTime: number,
  cycles: number,
): void {
  const dur = Math.max(0.01, anim.duration);
  const span = Math.max(1, cycles) * dur;
  const { offsets } = computeGlyphStaggerOffsets(shaped, renderer.layout.fontPx, anim.stagger);
  renderer.begin();
  for (let i = 0; i < shaped.glyphs.length; i++) {
    const g = shaped.glyphs[i];
    const raw = globalTime - offsets[i];
    const localT = raw <= 0 ? 0 : raw >= span ? dur : raw % dur;
    renderer.push(g, evaluateGlyphAnimation(style, g, anim, localT));
  }
}
