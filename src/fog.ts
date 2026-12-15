/**
 * Fog (godrays.wgsl): a scene-wide layer of drifting noise painted over the image, lit by the lights and erased by
 * fog shadows.
 *
 * - Fog (`LightingSettings.fog`, Inspector → Lighting → Fog): on / off, color, opacity, blur and the noise (flat 3D
 *   value noise in world space, z = time: `noise` = how patchy, `noiseSpeed` shape change in cells/s, `noiseSize`
 *   cell width in world px, `noiseAspect` vertical squish into horizontal streaks, `noiseScroll` drift in px/s).
 *   Blended over the frame with `blend` (`alpha` / `additive` / `screen` / `multiply`; older files' god ray
 *   `godrayBlend` is read when `blend` is missing).
 * - Light: every light tints and brightens the fog in its range (the sun everywhere, point lights with the same
 *   falloff as their lighting), on top of the scene ambient. Always on, nothing to set.
 * - Fog shadows (`FogShadow`, per light, in its shadow settings: `LightingSettings.fogShadow` for the scene light,
 *   `EntityLight.fogShadow` for entity lights, `LightCommand.fogShadow`): with `enabled` ("Affects fog") the shadow
 *   casters' screen silhouettes are smeared along that light over `length` (direction `align` + `angle`) and remove
 *   `erase` of the fog under them, so shafts of fog show between the objects.
 */

export type FogShadowAlign = 'shadow' | 'ray';

/** How the fog is blended over the frame (one composite pipeline each in spriteBatcher.ts). */
export type FogBlend = 'alpha' | 'additive' | 'screen' | 'multiply';
export const FOG_BLENDS: readonly FogBlend[] = ['alpha', 'additive', 'screen', 'multiply'];

const isFogBlend = (v: unknown): v is FogBlend => FOG_BLENDS.includes(v as FogBlend);

export interface FogSettings {
  enabled: boolean;
  color: [number, number, number];  // RGB [0..1], lit by the lights
  opacity: number;                  // 0..1 where the fog is densest
  blend: FogBlend;                  // how it is blended over the frame
  blur: number;                     // final softening, world px
  noise: number;                    // 0 = even fog .. 1 = patchy
  noiseSpeed: number;               // noise shape change, cells per second (0 = frozen)
  noiseSize: number;                // noise cell width, world px
  noiseAspect: number;              // vertical squish: the cell is noiseSize / noiseAspect tall (1 = round clumps)
  noiseScroll: [number, number];    // drift, px/s (world x / y)
}

export interface FogShadow {
  enabled: boolean;                 // "Affects fog": this light's silhouette smear removes fog
  erase: number;                    // 0..1 of the fog removed under the smeared silhouettes
  length: number;                   // smear length, world px
  align: FogShadowAlign;            // `shadow` = along the ground shadows, `ray` = along the 3D light ray on screen
  angle: number;                    // direction offset, degrees (clockwise on screen)
}

export const DEFAULT_FOG: FogSettings = {
  enabled: false,
  color: [0.86, 0.9, 1],
  opacity: 0.35,
  blend: 'alpha',
  blur: 2,
  noise: 0.6,
  noiseSpeed: 0.3,
  noiseSize: 96,
  noiseAspect: 4,
  noiseScroll: [8, 0],
};

/** Entity lights start without fog shadows (each one costs a smear per pixel); the scene light starts with them. */
export const DEFAULT_FOG_SHADOW: FogShadow = {
  enabled: false,
  erase: 1,
  length: 96,
  align: 'shadow',
  angle: 0,
};

export const DEFAULT_SCENE_FOG_SHADOW: FogShadow = { ...DEFAULT_FOG_SHADOW, enabled: true };

export function cloneFog(f: FogSettings): FogSettings {
  return { ...f, color: [f.color[0], f.color[1], f.color[2]], noiseScroll: [f.noiseScroll[0], f.noiseScroll[1]] };
}

export function cloneFogShadow(s: FogShadow): FogShadow {
  return { ...s };
}

// --- Fields: ranges and Inspector controls ---

type Obj = Record<string, unknown>;

interface Field {
  key: string;                      // property, or `prop.0` / `prop.1` for a vector component
  kind: 'range' | 'color' | 'check' | 'select';
  label: string;
  title: string;
  min?: number;
  max?: number;
  step?: number;
  fmt?: (n: number) => string;
  options?: [string, string][];     // select: [value, label]
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

const FOG_FIELDS: readonly Field[] = [
  { key: 'color', kind: 'color', label: 'Color', title: 'Fog color, tinted and brightened by the lights' },
  { key: 'blend', kind: 'select', label: 'Blend', title: 'How the fog is blended over the frame. Alpha = covers it, Additive = adds light, Screen = brightens without blowing out, Multiply = darkens / tints toward the fog color', options: [['alpha', 'Alpha'], ['additive', 'Additive'], ['screen', 'Screen'], ['multiply', 'Multiply']] },
  { key: 'opacity', kind: 'range', label: 'Opacity', min: 0, max: 1, step: 0.01, fmt: pct, title: 'Opacity where the fog is densest' },
  { key: 'blur', kind: 'range', label: 'Blur', min: 0, max: 16, step: 0.5, fmt: (n) => `${n}px`, title: 'Final softening (also softens the fog shadows\' edges)' },
  { key: 'noise', kind: 'range', label: 'Noise', min: 0, max: 1, step: 0.05, fmt: (n) => n.toFixed(2), title: 'How patchy the fog is (0 = even)' },
  { key: 'noiseSpeed', kind: 'range', label: 'Noise speed', min: 0, max: 3, step: 0.05, fmt: (n) => n.toFixed(2), title: 'How fast the fog changes shape (0 = frozen)' },
  { key: 'noiseSize', kind: 'range', label: 'Noise size', min: 4, max: 256, step: 1, fmt: (n) => `${n}px`, title: 'Width of the fog clumps in world px' },
  { key: 'noiseAspect', kind: 'range', label: 'Noise aspect', min: 0.25, max: 16, step: 0.25, fmt: (n) => n.toFixed(2), title: 'Squishes the noise vertically: higher = thinner horizontal streaks (clump height = size / aspect). 1 = round clumps' },
  { key: 'noiseScroll.0', kind: 'range', label: 'Scroll X', min: -200, max: 200, step: 1, fmt: (n) => `${n}`, title: 'Horizontal drift, px/s' },
  { key: 'noiseScroll.1', kind: 'range', label: 'Scroll Y', min: -200, max: 200, step: 1, fmt: (n) => `${n}`, title: 'Vertical drift, px/s' },
];

const FOG_SHADOW_FIELDS: readonly Field[] = [
  { key: 'erase', kind: 'range', label: 'Fog erase', min: 0, max: 1, step: 0.05, fmt: pct, title: 'How much fog this light\'s fog shadows remove' },
  { key: 'length', kind: 'range', label: 'Fog length', min: 8, max: 240, step: 4, fmt: (n) => `${n}px`, title: 'How far each silhouette is smeared along the light' },
  { key: 'align', kind: 'select', label: 'Direction', title: 'Shadow = same angle as the ground shadows. Light ray = the 3D light ray as seen on screen (steeper: it also climbs with height).', options: [['shadow', 'Match shadow'], ['ray', '3D light ray']] },
  { key: 'angle', kind: 'range', label: 'Angle offset', min: -90, max: 90, step: 1, fmt: (n) => `${n}°`, title: 'Extra rotation of the direction, clockwise' },
];

function getField(o: Obj, key: string): unknown {
  const [prop, idx] = key.split('.');
  return idx === undefined ? o[prop] : (o[prop] as unknown[])[Number(idx)];
}

function setField(o: Obj, key: string, v: unknown): void {
  const [prop, idx] = key.split('.');
  if (idx === undefined) o[prop] = v;
  else (o[prop] as unknown[])[Number(idx)] = v;
}

function clampTo(f: Field, v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(f.max!, Math.max(f.min!, n)) : fallback;
}

const toHex = (c: [number, number, number]) =>
  '#' + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');

const fromHex = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function fieldHtml(f: Field, o: Obj): string {
  const v = getField(o, f.key);
  if (f.kind === 'color') {
    return `
      <div class="row-between"><span class="muted" title="${f.title}">${f.label}</span>
        <input type="color" data-fc="${f.key}" value="${toHex(v as [number, number, number])}" /></div>`;
  }
  if (f.kind === 'check') {
    return `<label class="chk-row" title="${f.title}"><input type="checkbox" data-fc="${f.key}"${v ? ' checked' : ''} /><span>${f.label}</span></label>`;
  }
  if (f.kind === 'select') {
    return `
      <div class="row-between"><span class="muted">${f.label}</span>
        <select data-fc="${f.key}" title="${f.title}">${f.options!.map(([val, lbl]) => `<option value="${val}"${val === v ? ' selected' : ''}>${lbl}</option>`).join('')}</select></div>`;
  }
  const n = v as number;
  return `
      <div class="slider-row">
        <span class="s-lbl" title="${f.title}">${f.label}</span>
        <input type="range" data-fc="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${n}" />
        <span data-fc-val="${f.key}" class="mono" style="min-width:38px;text-align:right;">${f.fmt!(n)}</span>
      </div>`;
}

function controlsHtml(fields: readonly Field[], o: Obj): string {
  return fields.map((f) => fieldHtml(f, o)).join('');
}

/** Live edits: every `[data-fc]` control inside `root` writes into `get()` (read at edit time), then `changed()`. */
function wireControls(root: HTMLElement, fields: readonly Field[], get: () => Obj | undefined, changed: () => void): void {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const el of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-fc]')) {
    const f = byKey.get(el.dataset.fc!);
    if (!f) continue;
    const evt = f.kind === 'check' || f.kind === 'select' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      const o = get();
      if (!o) return;
      if (f.kind === 'color') setField(o, f.key, fromHex(el.value));
      else if (f.kind === 'check') setField(o, f.key, (el as HTMLInputElement).checked);
      else if (f.kind === 'select') setField(o, f.key, el.value);
      else {
        const v = Number(el.value);
        if (!Number.isFinite(v)) return;
        setField(o, f.key, v);
        const label = root.querySelector<HTMLElement>(`[data-fc-val="${f.key}"]`);
        if (label) label.textContent = f.fmt!(v);
      }
      changed();
    });
  }
}

function syncControls(root: HTMLElement, fields: readonly Field[], o: Obj): void {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const el of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-fc]')) {
    const f = byKey.get(el.dataset.fc!);
    if (!f) continue;
    const v = getField(o, f.key);
    if (f.kind === 'color') el.value = toHex(v as [number, number, number]);
    else if (f.kind === 'check') (el as HTMLInputElement).checked = !!v;
    else if (f.kind === 'select') el.value = String(v);
    else {
      el.value = String(v);
      const label = root.querySelector<HTMLElement>(`[data-fc-val="${f.key}"]`);
      if (label) label.textContent = f.fmt!(v as number);
    }
  }
}

/** Fog controls (Lighting tab; on / off lives in the section header). */
export const fogHtml = (f: FogSettings) => controlsHtml(FOG_FIELDS, f as unknown as Obj);
export const wireFog = (root: HTMLElement, get: () => FogSettings | undefined, changed: () => void) =>
  wireControls(root, FOG_FIELDS, get as () => Obj | undefined, changed);
export const syncFog = (root: HTMLElement, f: FogSettings) => syncControls(root, FOG_FIELDS, f as unknown as Obj);

/** Fog shadow controls without the "Affects fog" box (each Inspector places that itself). */
export const fogShadowHtml = (s: FogShadow) => controlsHtml(FOG_SHADOW_FIELDS, s as unknown as Obj);
export const wireFogShadow = (root: HTMLElement, get: () => FogShadow | undefined, changed: () => void) =>
  wireControls(root, FOG_SHADOW_FIELDS, get as () => Obj | undefined, changed);
export const syncFogShadow = (root: HTMLElement, s: FogShadow) => syncControls(root, FOG_SHADOW_FIELDS, s as unknown as Obj);

// --- Loading ---

function rgbOr(v: unknown, fallback: [number, number, number]): [number, number, number] {
  return Array.isArray(v) && v.length >= 3 && v.every((c) => Number.isFinite(Number(c)))
    ? [Number(v[0]), Number(v[1]), Number(v[2])]
    : [fallback[0], fallback[1], fallback[2]];
}

function readFields(fields: readonly Field[], raw: Obj, base: Obj): void {
  for (const f of fields) {
    if (f.kind !== 'range') continue;
    const [prop, idx] = f.key.split('.');
    const pv = raw[prop];
    const v = idx === undefined ? pv : Array.isArray(pv) ? pv[Number(idx)] : undefined;
    setField(base, f.key, clampTo(f, v, getField(base, f.key) as number));
  }
}

/**
 * Full fog settings from stored data. Without a `fog` object (older files), `legacy` (the old lighting object) gives
 * the on / off and blur of the god rays it replaces.
 */
export function normalizeFog(raw: unknown, legacy?: Obj): FogSettings {
  const out = cloneFog(DEFAULT_FOG);
  if (!raw || typeof raw !== 'object') {
    const old = legacy ?? {};
    out.enabled = old.godraysEnabled === true;
    if (Number.isFinite(Number(old.godrayBlur))) out.blur = Math.min(16, Math.max(0, Number(old.godrayBlur)));
    if (isFogBlend(old.godrayBlend)) out.blend = old.godrayBlend;
    return out;
  }
  const r = raw as Obj;
  out.enabled = r.enabled === true;
  if (isFogBlend(r.blend)) out.blend = r.blend;
  else if (legacy && isFogBlend(legacy.godrayBlend)) out.blend = legacy.godrayBlend;
  out.color = rgbOr(r.color, out.color);
  readFields(FOG_FIELDS, r, out as unknown as Obj);
  return out;
}

export function normalizeFogShadow(raw: unknown, fallback: FogShadow = DEFAULT_FOG_SHADOW): FogShadow {
  const out = cloneFogShadow(fallback);
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Obj;
  if (typeof r.enabled === 'boolean') out.enabled = r.enabled;
  out.align = r.align === 'ray' ? 'ray' : 'shadow';
  readFields(FOG_SHADOW_FIELDS, r, out as unknown as Obj);
  return out;
}

// --- GPU (godrays.wgsl) ---

/** Floats of `FogParams` (binding 5): color.rgb, opacity, noise, speed, size, aspect, scroll.xy, blur, blend. */
export const FOG_PARAM_FLOATS = 12;

export function writeFogParams(out: Float32Array, f: FogSettings): void {
  out[0] = f.color[0];
  out[1] = f.color[1];
  out[2] = f.color[2];
  out[3] = f.opacity;
  out[4] = f.noise;
  out[5] = f.noiseSpeed;
  out[6] = Math.max(1, f.noiseSize);
  out[7] = Math.max(0.05, f.noiseAspect);
  out[8] = f.noiseScroll[0];
  out[9] = f.noiseScroll[1];
  out[10] = Math.max(0, f.blur);
  out[11] = FOG_BLENDS.indexOf(f.blend); // fs_composite: 3 = multiply
}

/** Floats per light of `FogShadowGpu` (binding 7): on, erase, length, align, angle (rad), 3 pad. */
export const FOG_SHADOW_FLOATS = 8;

export function writeFogShadow(out: Float32Array, index: number, s: FogShadow | undefined): void {
  const o = index * FOG_SHADOW_FLOATS;
  const on = !!s?.enabled && s.erase > 0;
  out[o] = on ? 1 : 0;
  out[o + 1] = s?.erase ?? 0;
  out[o + 2] = Math.max(1, Math.min(250, s?.length ?? 0));
  out[o + 3] = s?.align === 'ray' ? 1 : 0;
  out[o + 4] = ((s?.angle ?? 0) * Math.PI) / 180;
  out[o + 5] = 0;
  out[o + 6] = 0;
  out[o + 7] = 0;
}
