import type { LightingSettings } from './spriteBatcher';

export interface LightingPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  settings: LightingSettings;
}

const STORAGE_KEY = 'jueguin.lightingPresets.v1';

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

function readCustomPresets(): LightingPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.settings)
      .map((p) => ({
        id: p.id,
        name: p.name,
        builtIn: false,
        settings: {
          ...cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS),
          ...p.settings,
          ambientColor: Array.isArray(p.settings.ambientColor) ? [...p.settings.ambientColor] as [number, number, number] : [...DEFAULT_LIGHTING_SETTINGS.ambientColor],
          lightColor: Array.isArray(p.settings.lightColor) ? [...p.settings.lightColor] as [number, number, number] : [...DEFAULT_LIGHTING_SETTINGS.lightColor],
          shadowColor: Array.isArray(p.settings.shadowColor) ? [...p.settings.shadowColor] as [number, number, number] : [...DEFAULT_LIGHTING_SETTINGS.shadowColor],
        },
      }));
  } catch {
    return [];
  }
}

function writeCustomPresets(custom: LightingPreset[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(custom));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function loadLightingPresets(): LightingPreset[] {
  return [...BUILTIN_LIGHTING_PRESETS, ...readCustomPresets()];
}

export function saveCustomLightingPreset(name: string, settings: LightingSettings): { presets: LightingPreset[]; savedId: string } {
  const trimmed = name.trim();
  const custom = readCustomPresets();
  const existing = custom.find((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  let savedId: string;

  if (existing) {
    existing.name = trimmed;
    existing.settings = cloneLightingSettings(settings);
    savedId = existing.id;
  } else {
    savedId = `custom-${Date.now().toString(36)}`;
    custom.push({
      id: savedId,
      name: trimmed,
      builtIn: false,
      settings: cloneLightingSettings(settings),
    });
  }

  writeCustomPresets(custom);
  return { presets: [...BUILTIN_LIGHTING_PRESETS, ...custom], savedId };
}

export function deleteCustomLightingPreset(id: string): LightingPreset[] {
  const custom = readCustomPresets().filter((p) => p.id !== id);
  writeCustomPresets(custom);
  return [...BUILTIN_LIGHTING_PRESETS, ...custom];
}
