// Fireflies: one shared system per scene that every Firefly behaviour (src/actor.ts) joins. A firefly is an ordinary
// scene instance (its x / y is its home, edited and saved like any prop); the system owns everything else: a random
// color per instance, the flight path around home, the height bob and the twinkle, and it draws them all in one loop.
//
// Why a shared system: per firefly the CPU work is tiny either way. What it buys is one place for what concerns all
// of them together: one clock, one update loop over plain state objects (no per-firefly Actor work), and the light
// budget (every firefly light is one of the batcher's 64 lights, looped over per pixel, and a shadowed one also costs
// a shadow-atlas tile), so culling / capping lights or flocking later live here.
//
// Drawing: the entity's sprite (e.g. one frame of ninja-adventure/fx/5.png) tinted with the firefly color through the
// `fx-sparkle` additive pipeline (src/fx_sparkle.wgsl), raised by its height. The entity's lights follow the firefly:
// their color is replaced by the firefly color and they sit at its position and height (the authored x / y / height
// are ignored); intensity, radius, flicker, shadows and glow orb come from the light as authored.

import type { Firefly } from './actor';
import { getBehaviourParams } from './behaviours';
import { LIGHT_Z_TO_Y, resolveEntityLight, type EntityDef } from './entities';
import type { TextureInfo } from './gpu';
import type { SpriteBatcher } from './spriteBatcher';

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

/** Per-firefly state owned by the system. Offsets are from the instance's x / y (its home). */
interface FireflyState {
  member: Firefly;
  rgb: [number, number, number];
  /** Own flight clock (advanced by dt * speed, so changing Speed never makes it jump). */
  t: number;
  // Two sines per axis (Lissajous-like loop that never quite repeats)
  fx1: number; fx2: number; px1: number; px2: number;
  fy1: number; fy2: number; py1: number; py2: number;
  zFreq: number; zPhase: number;
  twFreq: number; twPhase: number;
  /** Current ground offset from home, height above the ground and 0..1 brightness. */
  ox: number;
  oy: number;
  z: number;
  bright: number;
}

/** How the system gets an entity's sprite (texture + UV rect), provided by the level. */
export type FireflySpriteSource = (def: EntityDef) => { tex: TextureInfo; uv: [number, number, number, number] };

const rand = (min: number, max: number) => min + Math.random() * (max - min);

export class FireflySystem {
  private readonly members: FireflyState[] = [];
  private time = 0;

  get count(): number {
    return this.members.length;
  }

  /**
   * Adds a firefly with a random color and path (called from Firefly.reset()). Joining again (Play / Reset) keeps
   * its color and puts it back home.
   */
  join(member: Firefly): void {
    const existing = this.members.find((s) => s.member === member);
    if (existing) {
      existing.t = 0;
      this.settle(existing);
      return;
    }
    const s: FireflyState = {
      member,
      rgb: FIREFLY_PALETTE[Math.floor(Math.random() * FIREFLY_PALETTE.length)],
      t: 0,
      fx1: rand(0.45, 0.85), fx2: rand(1.2, 2.1), px1: rand(0, Math.PI * 2), px2: rand(0, Math.PI * 2),
      fy1: rand(0.4, 0.8), fy2: rand(1.1, 2.0), py1: rand(0, Math.PI * 2), py2: rand(0, Math.PI * 2),
      zFreq: rand(1.1, 2.4), zPhase: rand(0, Math.PI * 2),
      twFreq: rand(2.5, 5), twPhase: rand(0, Math.PI * 2),
      ox: 0, oy: 0, z: 0, bright: 1,
    };
    this.settle(s);
    this.members.push(s);
  }

  /** Drops members that are gone: instance removed, entity no longer a firefly, or the scene was reloaded. */
  prune(isLive: (member: Firefly) => boolean): void {
    for (let i = this.members.length - 1; i >= 0; i--) {
      if (!isLive(this.members[i].member)) this.members.splice(i, 1);
    }
  }

  update(dt: number): void {
    this.time += dt;
    for (const s of this.members) {
      const p = getBehaviourParams(s.member.actor.def, 'firefly');
      if (!p) continue; // behaviour just removed: pruned next frame
      s.t += dt * p.speed;
      this.settle(s);
    }
  }

  /** Recomputes offset, height and brightness from the firefly's clock (parameters are read live). */
  private settle(s: FireflyState): void {
    const p = getBehaviourParams(s.member.actor.def, 'firefly');
    if (!p) return;
    const t = s.t;
    s.ox = p.radius * (0.7 * Math.sin(t * s.fx1 + s.px1) + 0.3 * Math.sin(t * s.fx2 + s.px2));
    // Ground plane is seen at an angle: a little less travel along Y
    s.oy = p.radius * 0.75 * (0.7 * Math.sin(t * s.fy1 + s.py1) + 0.3 * Math.sin(t * s.fy2 + s.py2));
    s.z = Math.max(0, p.height + p.heightAmp * Math.sin(t * s.zFreq + s.zPhase));
    const tw = 0.5 + 0.5 * (0.7 * Math.sin(this.time * s.twFreq + s.twPhase) + 0.3 * Math.sin(this.time * s.twFreq * 2.3 + s.twPhase));
    s.bright = 1 - p.twinkle * tw;
  }

  /** Sparkles (Layer 4, additive) plus each firefly's lights in its color when `lightsEnabled`. */
  render(batcher: SpriteBatcher, spriteOf: FireflySpriteSource, glowTex: TextureInfo, lightsEnabled: boolean): void {
    for (let i = 0; i < this.members.length; i++) {
      const s = this.members[i];
      const prop = s.member.actor.prop;
      const def = prop.stamp;
      const p = getBehaviourParams(def, 'firefly');
      if (!p) continue;
      const gx = prop.x + s.ox;
      const gy = prop.y + s.oy;
      const sy = gy - s.z * LIGHT_Z_TO_Y; // where the sparkle floats on screen
      const [r, g, b] = s.rgb;

      const spr = spriteOf(def);
      batcher.submit({
        texture: spr.tex,
        pipelineId: 'fx-sparkle',
        layer: 4,
        layerName: '4 · Additive VFX',
        x: gx,
        y: sy,
        width: p.size,
        height: p.size,
        pivotX: 0.5,
        pivotY: 0.5,
        tint: [r, g, b, s.bright],
        uv: spr.uv,
      });

      if (!lightsEnabled || !def.lights) continue;
      for (let li = 0; li < def.lights.length; li++) {
        const l = def.lights[li];
        // Only the flicker pulse is used from here (position comes from the firefly)
        const fl = resolveEntityLight(l, { x: 0, y: 0, w: 1, h: 1 }, 1, 1, this.time, prop.id * 1.7 + li * 2.3);
        const pulse = fl.pulse * s.bright;
        batcher.submitLight({
          mode: 'point',
          x: gx,
          y: gy,
          height: Math.max(1, s.z),
          radius: l.radius,
          directColor: s.rgb,
          directIntensity: l.intensity * pulse,
          shadowColor: l.shadowColor,
          shadowIntensity: l.shadowIntensity,
          castShadow: l.castShadow,
          fogShadow: l.fogShadow,
        });
        if (l.glow) {
          const size = l.glowSize * (0.8 + 0.2 * pulse);
          batcher.submit({
            texture: glowTex,
            pipelineId: 'fx-additive',
            layer: 4,
            layerName: '4 · Additive VFX',
            x: gx,
            y: sy,
            width: size,
            height: size,
            pivotX: 0.5,
            pivotY: 0.5,
            tint: [r, g, b, Math.min(1, 0.35 + 0.65 * pulse)],
            uv: [0, 0, 1, 1],
          });
        }
      }
    }
  }
}
