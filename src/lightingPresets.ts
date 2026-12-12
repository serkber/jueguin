import type { LightingSettings } from './spriteBatcher';

export interface LightingPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  /** Built-in preset whose values were overwritten by the user (stored in localStorage; Revert restores the code values). */
  overridden?: boolean;
  settings: LightingSettings;
}

/** Custom presets (array of LightingPreset). */
const STORAGE_KEY = 'jueguin.lightingPresets.v1';
/** User overwrites of built-in presets: { [builtInId]: LightingSettings }. */
const OVERRIDES_KEY = 'jueguin.lightingPresetOverrides.v1';

function rgb255(r: number, g: number, b: number): [number, number, number] {
  return [r / 255, g / 255, b / 255];
}

export function cloneLightingSettings(s: LightingSettings): LightingSettings {
  return {
    ...s,
    ambientColor: [s.ambientColor[0], s.ambientColor[1], s.ambientColor[2]],
    lightColor: [s.lightColor[0], s.lightColor[1], s.lightColor[2]],
    shadowColor: [s.shadowColor[0], s.shadowColor[1], s.shadowColor[2]],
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
  return {
    ...base,
    ...raw,
    ambientColor: color(raw.ambientColor, base.ambientColor),
    lightColor: color(raw.lightColor, base.lightColor),
    shadowColor: color(raw.shadowColor, base.shadowColor),
    showNormals: false,
    showRawMask: false,
  };
}

/** Copy of `s` fit for storing in a preset or scene file (debug views off). */
export function storableLightingSettings(s: LightingSettings): LightingSettings {
  return { ...cloneLightingSettings(s), showNormals: false, showRawMask: false };
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function readCustomPresets(): LightingPreset[] {
  const parsed = readJson(STORAGE_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.settings)
    .map((p) => ({ id: p.id, name: p.name, builtIn: false, settings: normalizeLightingSettings(p.settings) }));
}

function readOverrides(): Record<string, LightingSettings> {
  const parsed = readJson(OVERRIDES_KEY);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, LightingSettings> : {};
}

/** Built-in presets (with the user's overwrites applied) followed by custom presets. */
export function loadLightingPresets(): LightingPreset[] {
  const overrides = readOverrides();
  const builtIns = BUILTIN_LIGHTING_PRESETS.map((p) => {
    const ov = overrides[p.id];
    return ov
      ? { ...p, overridden: true, settings: normalizeLightingSettings(ov) }
      : { ...p, settings: cloneLightingSettings(p.settings) };
  });
  return [...builtIns, ...readCustomPresets()];
}

/** Overwrites an existing preset (built-in or custom) with `settings`. */
export function overwriteLightingPreset(id: string, settings: LightingSettings): LightingPreset[] {
  if (BUILTIN_LIGHTING_PRESETS.some((p) => p.id === id)) {
    const overrides = readOverrides();
    overrides[id] = storableLightingSettings(settings);
    writeJson(OVERRIDES_KEY, overrides);
  } else {
    const custom = readCustomPresets();
    const existing = custom.find((p) => p.id === id);
    if (existing) {
      existing.settings = storableLightingSettings(settings);
      writeJson(STORAGE_KEY, custom);
    }
  }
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
  const custom = readCustomPresets();
  const savedId = `custom-${Date.now().toString(36)}`;
  custom.push({ id: savedId, name: trimmed, builtIn: false, settings: storableLightingSettings(settings) });
  writeJson(STORAGE_KEY, custom);
  return { presets: loadLightingPresets(), savedId };
}

/** Drops the user's overwrite of a built-in preset, restoring the values defined in this file. */
export function revertBuiltinLightingPreset(id: string): LightingPreset[] {
  const overrides = readOverrides();
  delete overrides[id];
  writeJson(OVERRIDES_KEY, overrides);
  return loadLightingPresets();
}

export function deleteCustomLightingPreset(id: string): LightingPreset[] {
  writeJson(STORAGE_KEY, readCustomPresets().filter((p) => p.id !== id));
  return loadLightingPresets();
}
