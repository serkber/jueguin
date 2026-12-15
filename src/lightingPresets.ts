import type { LightingSettings } from './spriteBatcher';
import { cloneFog, cloneFogShadow, DEFAULT_FOG, DEFAULT_SCENE_FOG_SHADOW, normalizeFog, normalizeFogShadow } from './fog';

export interface LightingPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  /** Built-in preset whose values were overwritten by the user (stored in lightingPresets.json; Revert restores the code values). */
  overridden?: boolean;
  settings: LightingSettings;
}

/**
 * public/data/lightingPresets.json: `presets` holds the user's overwrites of built-in presets (an entry with a
 * built-in's id) and custom presets (any other id). Built-in values themselves stay in this file (Revert target).
 */
interface LightingPresetsFile {
  version: 1;
  presets: { id: string; name: string; settings: LightingSettings }[];  // fog and the scene light's fogShadow included
}

const FILE_URL = '/data/lightingPresets.json';
/** Dev save API (vite.config.ts). */
const SAVE_URL = '/__api/lighting-presets';
/** localStorage keys used before lightingPresets.json; read once to move their presets into the file. */
const LEGACY_CUSTOM_KEY = 'jueguin.lightingPresets.v1';
const LEGACY_OVERRIDES_KEY = 'jueguin.lightingPresetOverrides.v1';

function rgb255(r: number, g: number, b: number): [number, number, number] {
  return [r / 255, g / 255, b / 255];
}

export function cloneLightingSettings(s: LightingSettings): LightingSettings {
  return {
    ...s,
    ambientColor: [s.ambientColor[0], s.ambientColor[1], s.ambientColor[2]],
    lightColor: [s.lightColor[0], s.lightColor[1], s.lightColor[2]],
    shadowColor: [s.shadowColor[0], s.shadowColor[1], s.shadowColor[2]],
    fog: normalizeFog(s.fog),
    fogShadow: normalizeFogShadow(s.fogShadow, DEFAULT_SCENE_FOG_SHADOW),
  };
}

export const DEFAULT_LIGHTING_SETTINGS: LightingSettings = {
  enabled: true,
  ambientEnabled: true,
  directEnabled: true,
  // Scene-wide lighting (affects everything)
  ambientColor: rgb255(87, 134, 255),
  ambientIntensity: 0.4,
  contactBoost: 0.7,
  spriteAoStrength: 0.75,
  spriteAoHeight: 19,
  normalStrength: 1.0,
  flipNormalY: false,
  showNormals: false,
  // Per-light #1 (Direct = lit only, Shadow = shadow only)
  mode: 'directional',
  lightColor: rgb255(255, 240, 204),
  lightIntensity: 1.0,
  shadowColor: rgb255(70, 103, 195),
  shadowIntensity: 1.5,
  sunAngleDeg: 144,
  sunLength: 0.65,
  pointLightX: 272,
  pointLightY: 195,
  pointLightHeight: 95,
  blurRadius: 2.25,
  contactHardening: 0.85,
  volumeDepthScale: 1.0,
  pixelQuantize: false,
  showRawMask: false,
  // God rays: new feature, off unless a scene / preset turns them on
  fog: cloneFog(DEFAULT_FOG),
  fogShadow: cloneFogShadow(DEFAULT_SCENE_FOG_SHADOW), // the scene light's fog shadows (entity lights carry their own)
};

export const BUILTIN_LIGHTING_PRESETS: LightingPreset[] = [
  {
    id: 'default',
    name: 'Default',
    builtIn: true,
    settings: cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
  },
  {
    id: 'golden-hour',
    name: 'Golden Hour',
    builtIn: true,
    settings: {
      ...cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
      ambientColor: rgb255(115, 86, 168),
      ambientIntensity: 0.34,
      lightColor: rgb255(255, 178, 102),
      lightIntensity: 1.15,
      shadowColor: rgb255(58, 46, 128),
      shadowIntensity: 1.1,
      sunAngleDeg: 162,
      sunLength: 1.15,
      blurRadius: 2.75,
    },
  },
  {
    id: 'moonlight',
    name: 'Moonlight',
    builtIn: true,
    settings: {
      ...cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
      ambientColor: rgb255(36, 56, 112),
      ambientIntensity: 0.28,
      lightColor: rgb255(155, 196, 255),
      lightIntensity: 0.68,
      shadowColor: rgb255(18, 28, 66),
      shadowIntensity: 0.85,
      sunAngleDeg: 42,
      sunLength: 0.85,
      blurRadius: 2.5,
    },
  },
  {
    id: 'overcast',
    name: 'Overcast',
    builtIn: true,
    settings: {
      ...cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
      ambientColor: rgb255(168, 184, 210),
      ambientIntensity: 0.56,
      lightColor: rgb255(232, 238, 245),
      lightIntensity: 0.48,
      shadowColor: rgb255(112, 128, 158),
      shadowIntensity: 0.45,
      sunAngleDeg: 120,
      sunLength: 0.45,
      blurRadius: 5.0,
      contactHardening: 0.9,
    },
  },
  {
    id: 'torchlight',
    name: 'Torchlight (Point)',
    builtIn: true,
    settings: {
      ...cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
      mode: 'point',
      ambientColor: rgb255(34, 48, 92),
      ambientIntensity: 0.24,
      lightColor: rgb255(255, 176, 92),
      lightIntensity: 1.35,
      shadowColor: rgb255(20, 26, 54),
      shadowIntensity: 0.35,
      pointLightHeight: 90,
      blurRadius: 2.5,
      contactHardening: 0.85,
    },
  },
];

/**
 * Full settings from a stored / loaded partial object: missing fields fall back to the defaults and colors are
 * copied. Debug-only views (normal / raw shadow buffers) always start off.
 */
export function normalizeLightingSettings(raw: Partial<LightingSettings> | null | undefined): LightingSettings {
  const base = cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS);
  if (!raw || typeof raw !== 'object') return base;
  const color = (v: unknown, fallback: [number, number, number]): [number, number, number] =>
    Array.isArray(v) && v.length >= 3 ? [Number(v[0]), Number(v[1]), Number(v[2])] : [...fallback];
  // Older god ray fields (replaced by the fog) are read below, not carried over
  const rest = { ...raw } as Record<string, unknown>;
  for (const key of LEGACY_GODRAY_KEYS) delete rest[key];
  return {
    ...base,
    ...(rest as Partial<LightingSettings>),
    ambientColor: color(raw.ambientColor, base.ambientColor),
    lightColor: color(raw.lightColor, base.lightColor),
    shadowColor: color(raw.shadowColor, base.shadowColor),
    // Older files had god rays instead (godraysEnabled / godrayBlur / godrayBlend carry over to the fog)
    fog: normalizeFog(raw.fog, raw as unknown as Record<string, unknown>),
    fogShadow: normalizeFogShadow(raw.fogShadow, DEFAULT_SCENE_FOG_SHADOW),
    showNormals: false,
    showRawMask: false,
  };
}

const LEGACY_GODRAY_KEYS = [
  'godraysEnabled', 'godrayBlend', 'godrayBlur', 'godray',
  'godrayMode', 'godrayColor', 'godrayAlpha', 'godrayHeight', 'godrayDust', 'godrayInvert', 'godrayAlign', 'godrayAngle',
];

/** Copy of `s` fit for storing in a preset or scene file (debug views off). */
export function storableLightingSettings(s: LightingSettings): LightingSettings {
  return { ...cloneLightingSettings(s), showNormals: false, showRawMask: false };
}

/** Stored presets: overwrites of built-ins (same id as the built-in) and custom presets. */
let storedPresets: LightingPreset[] = [];

function toStoredPreset(raw: unknown): LightingPreset | null {
  const p = raw as Partial<LightingPreset> | null;
  if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.settings) return null;
  return { id: p.id, name: p.name, settings: normalizeLightingSettings(p.settings) };
}

function readLegacyLocalStorage(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Presets that used to live in localStorage (before lightingPresets.json). */
function readLegacyPresets(): LightingPreset[] {
  const out: LightingPreset[] = [];
  const overrides = readLegacyLocalStorage(LEGACY_OVERRIDES_KEY);
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [id, settings] of Object.entries(overrides as Record<string, LightingSettings>)) {
      const builtIn = BUILTIN_LIGHTING_PRESETS.find((b) => b.id === id);
      if (builtIn && settings) out.push({ id, name: builtIn.name, settings: normalizeLightingSettings(settings) });
    }
  }
  const custom = readLegacyLocalStorage(LEGACY_CUSTOM_KEY);
  if (Array.isArray(custom)) {
    for (const raw of custom) {
      const p = toStoredPreset(raw);
      if (p && !out.some((o) => o.id === p.id)) out.push(p);
    }
  }
  return out;
}

/** Result of the last write of lightingPresets.json (the preset buttons report it). */
export let lastPresetWrite: Promise<{ ok: boolean; error?: string }> = Promise.resolve({ ok: true });

function writeStoredPresets(): void {
  const body: LightingPresetsFile = {
    version: 1,
    presets: storedPresets.map((p) => ({ id: p.id, name: p.name, settings: storableLightingSettings(p.settings) })),
  };
  lastPresetWrite = fetch(SAVE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    return { ok: true };
  }).catch((err) => {
    console.error('[LightingPresets] Could not save public/data/lightingPresets.json:', err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  });
}

/**
 * Loads public/data/lightingPresets.json. Call once before using the other functions. Presets still stored in
 * this browser's localStorage by older versions are moved into the file (and removed from localStorage).
 */
let initDone: Promise<void> | null = null;

export function initLightingPresets(): Promise<void> {
  initDone ??= readPresetsFile();
  return initDone;
}

async function readPresetsFile(): Promise<void> {
  let fromFile: LightingPreset[] = [];
  try {
    const res = await fetch(FILE_URL, { cache: 'no-store' });
    if (res.ok) {
      const parsed = await res.json() as Partial<LightingPresetsFile>;
      if (Array.isArray(parsed.presets)) {
        fromFile = parsed.presets.map(toStoredPreset).filter((p): p is LightingPreset => !!p);
      }
    }
  } catch (err) {
    console.warn('[LightingPresets] Could not load lightingPresets.json:', err);
  }
  storedPresets = fromFile;

  // Presets left in localStorage by older versions: editor only (the game never writes the file)
  const legacy = __DEBUG__ ? readLegacyPresets() : [];
  const toMove = legacy.filter((p) => !storedPresets.some((s) => s.id === p.id));
  if (toMove.length > 0) {
    storedPresets.push(...toMove);
    writeStoredPresets();
    console.info(`[LightingPresets] Moved ${toMove.length} preset(s) from localStorage into lightingPresets.json.`);
  }
  if (legacy.length > 0) {
    try {
      localStorage.removeItem(LEGACY_CUSTOM_KEY);
      localStorage.removeItem(LEGACY_OVERRIDES_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

function isBuiltinId(id: string): boolean {
  return BUILTIN_LIGHTING_PRESETS.some((p) => p.id === id);
}

/** Built-in presets (with the user's overwrites applied) followed by custom presets. */
export function loadLightingPresets(): LightingPreset[] {
  const builtIns = BUILTIN_LIGHTING_PRESETS.map((p) => {
    const ov = storedPresets.find((s) => s.id === p.id);
    return ov
      ? { ...p, overridden: true, settings: cloneLightingSettings(ov.settings) }
      : { ...p, settings: cloneLightingSettings(p.settings) };
  });
  const custom = storedPresets
    .filter((p) => !isBuiltinId(p.id))
    .map((p) => ({ id: p.id, name: p.name, builtIn: false, settings: cloneLightingSettings(p.settings) }));
  return [...builtIns, ...custom];
}

/** Overwrites an existing preset (built-in or custom) with `settings`. */
export function overwriteLightingPreset(id: string, settings: LightingSettings): LightingPreset[] {
  const stored = storedPresets.find((p) => p.id === id);
  if (stored) {
    stored.settings = storableLightingSettings(settings);
  } else {
    const builtIn = BUILTIN_LIGHTING_PRESETS.find((p) => p.id === id);
    if (!builtIn) return loadLightingPresets();
    storedPresets.push({ id, name: builtIn.name, settings: storableLightingSettings(settings) });
  }
  writeStoredPresets();
  return loadLightingPresets();
}

/**
 * Saves `settings` under `name`: overwrites the preset with that name if there is one (built-ins included),
 * otherwise creates a new custom preset.
 */
export function saveLightingPresetAs(name: string, settings: LightingSettings): { presets: LightingPreset[]; savedId: string } {
  const trimmed = name.trim();
  const sameName = loadLightingPresets().find((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  if (sameName) {
    return { presets: overwriteLightingPreset(sameName.id, settings), savedId: sameName.id };
  }
  const savedId = `custom-${Date.now().toString(36)}`;
  storedPresets.push({ id: savedId, name: trimmed, settings: storableLightingSettings(settings) });
  writeStoredPresets();
  return { presets: loadLightingPresets(), savedId };
}

/** Settings of the preset `id` (with the user's overwrites), or null when there is no such preset. */
export function lightingPresetSettings(id: string): LightingSettings | null {
  const p = loadLightingPresets().find((x) => x.id === id);
  return p ? cloneLightingSettings(p.settings) : null;
}

/**
 * A scene's lighting: the settings of the preset it points at. Older files whose preset is gone fall back to their
 * own stored copy, then to the Default preset. Needs `initLightingPresets()` first.
 */
export function sceneLightingSettings(lighting: { preset?: string; settings?: Partial<LightingSettings> } | undefined): LightingSettings {
  const fromPreset = lighting?.preset ? lightingPresetSettings(lighting.preset) : null;
  if (fromPreset) return fromPreset;
  if (lighting?.settings) return normalizeLightingSettings(lighting.settings);
  return lightingPresetSettings('default') ?? cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS);
}

/**
 * Comparison key of lighting values (a preset has unsaved edits when the scene's lighting key differs from the
 * preset's). Leaves out the mouse-driven point light position and the debug views; object keys sorted.
 */
export function lightingKey(s: LightingSettings): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(sorted({ ...storableLightingSettings(s), pointLightX: 0, pointLightY: 0 }));
}

/** Drops the user's overwrite of a built-in preset, restoring the values defined in this file. */
export function revertBuiltinLightingPreset(id: string): LightingPreset[] {
  if (!isBuiltinId(id)) return loadLightingPresets();
  storedPresets = storedPresets.filter((p) => p.id !== id);
  writeStoredPresets();
  return loadLightingPresets();
}

export function deleteCustomLightingPreset(id: string): LightingPreset[] {
  if (isBuiltinId(id)) return loadLightingPresets();
  storedPresets = storedPresets.filter((p) => p.id !== id);
  writeStoredPresets();
  return loadLightingPresets();
}
