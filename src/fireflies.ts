// ARCHIVED (not used by the game or the Scene editor): wind-drifting, Z-oscillating colored firefly lights.
// Lifted out of src/level.ts so it can come back later (e.g. as a scene entity or ambient effect). Each firefly is a
// shadowed point light plus an additive glow orb drawn with the `fx-additive` pipeline.
//
// To use again: create a `FireflySwarm`, call `spawn(...)` with the level size, `update(dt, w, h)` while the scene
// plays, and `render(batcher, glowTexture)` after the Y-sorted world (the glow texture was `Shadow.png`).

import type { TextureInfo } from './gpu';
import type { SpriteBatcher } from './spriteBatcher';

export interface FireflyLightSettings {
  castShadows: boolean;
  intensity: number;
  shadowColor: [number, number, number];
  shadowIntensity: number;
  radius: number;
  avgZ: number;
  zAmp: number;
  speedScale: number;
  windAngleDeg: number;
}

interface Firefly {
  x: number;
  y: number;
  driftSpeed: number;
  flutterAmp: number;
  flutterFreq: number;
  zOffset: number;
  zSpeed: number;
  zPhase: number;
  phase: number;
  rgb: [number, number, number];
  color: [number, number, number, number];
}

const FIREFLY_PALETTE: [number, number, number][] = [
  [1.00, 0.78, 0.24], // warm gold
  [0.22, 0.92, 1.00], // electric cyan
  [1.00, 0.34, 0.72], // neon magenta
  [0.32, 1.00, 0.56], // emerald green
  [1.00, 0.48, 0.22], // coral amber
  [0.64, 0.44, 1.00], // soft violet
  [0.42, 0.76, 1.00], // sky azure
  [0.86, 1.00, 0.28], // lime chartreuse
  [1.00, 0.32, 0.38], // ruby crimson
  [0.24, 1.00, 0.84], // seafoam mint
  [1.00, 0.66, 0.88], // blossom pink
  [1.00, 0.90, 0.48], // pale lemon
];

export class FireflySwarm {
  readonly settings: FireflyLightSettings = {
    castShadows: true,
    intensity: 1.25,
    shadowColor: [0.06, 0.08, 0.22],
    shadowIntensity: 0.0,
    radius: 46,
    avgZ: 28,
    zAmp: 14,
    speedScale: 1.0,
    windAngleDeg: 15,
  };

  private fireflies: Firefly[] = [];
  private time = 0;

  /** Scatters `count` fireflies over a `worldW x worldH` px area (deterministic for a given seed). */
  spawn(count: number, worldW: number, worldH: number, seed = 1337): void {
    let s = seed;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0x100000000;
    };
    const tile = 16;
    this.fireflies.length = 0;
    for (let i = 0; i < count; i++) {
      const rgb = FIREFLY_PALETTE[i % FIREFLY_PALETTE.length];
      this.fireflies.push({
        x: 2 * tile + rand() * (worldW - 4 * tile),
        y: 3 * tile + rand() * (worldH - 6 * tile),
        driftSpeed: 18 + rand() * 14,
        flutterAmp: 8 + rand() * 10,
        flutterFreq: 1.2 + rand() * 1.4,
        zOffset: (rand() - 0.5) * 10,
        zSpeed: 1.1 + rand() * 1.3,
        zPhase: rand() * Math.PI * 2,
        phase: rand() * Math.PI * 2,
        rgb,
        color: [rgb[0], rgb[1], rgb[2], 0.95],
      });
    }
  }

  /** Drifts the fireflies with the wind + a perpendicular flutter, wrapping at the world bounds. */
  update(dt: number, worldW: number, worldH: number): void {
    const step = dt * this.settings.speedScale;
    this.time += step;
    if (step <= 0) return;
    const windRad = (this.settings.windAngleDeg * Math.PI) / 180;
    const wx = Math.cos(windRad);
    const wy = Math.sin(windRad);
    const px = -wy;
    const py = wx;
    const pad = 24;
    const spanX = worldW + pad * 2;
    const spanY = worldH + pad * 2;
    for (const f of this.fireflies) {
      const flutter = Math.sin(this.time * f.flutterFreq + f.phase) * f.flutterAmp;
      f.x += (wx * f.driftSpeed + px * flutter) * step;
      f.y += (wy * f.driftSpeed + py * flutter) * step;
      if (f.x > worldW + pad) f.x -= spanX;
      else if (f.x < -pad) f.x += spanX;
      if (f.y > worldH + pad) f.y -= spanY;
      else if (f.y < -pad) f.y += spanY;
    }
  }

  /** Submits one shadowed point light + one additive glow orb per firefly (Layer 4). */
  render(batcher: SpriteBatcher, glowTexture: TextureInfo): void {
    const ff = this.settings;
    for (const f of this.fireflies) {
      const fz = Math.max(6, ff.avgZ + f.zOffset + Math.sin(this.time * f.zSpeed + f.zPhase) * ff.zAmp);
      batcher.submitLight({
        mode: 'point',
        x: f.x,
        y: f.y,
        height: fz,
        radius: ff.radius,
        directColor: f.rgb,
        directIntensity: ff.intensity,
        shadowColor: ff.shadowColor,
        shadowIntensity: ff.shadowIntensity,
        castShadow: ff.castShadows,
      });
      // The orb floats above its ground (x, y) footprint according to Z height
      const orbSize = 9 + Math.min(fz / 48, 1.5) * 5;
      batcher.submit({
        texture: glowTexture,
        pipelineId: 'fx-additive',
        layer: 4,
        layerName: '4 · Additive VFX',
        x: f.x,
        y: f.y - fz * 0.45,
        width: orbSize,
        height: orbSize,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: f.color,
        uv: [0, 0, 1, 1],
      });
    }
  }
}
