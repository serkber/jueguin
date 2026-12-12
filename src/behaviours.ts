// Entity behaviours (Unity-style components): data side, shared by the game, the Scene Inspector and the Entity Editor.
// An entity lists its behaviours in `EntityDef.behaviours` as `{ type, params }`. Each behaviour type declares its
// parameters here (label, range, default), so editors build their controls from this schema and the runtime
// (src/actor.ts) reads the values every frame: Inspector edits apply live, even while playing.
//
// Adding a behaviour type: add its schema to BEHAVIOUR_TYPES, then its runtime class to src/actor.ts.

import type { EntityDef } from './entities';

export interface BehaviourParamDef {
  key: string;
  label: string;
  /** Shown after the value, e.g. 'px/s'. */
  unit?: string;
  /** Tooltip. */
  hint?: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface BehaviourTypeDef {
  label: string;
  description: string;
  params: readonly BehaviourParamDef[];
}

export const BEHAVIOUR_TYPES = {
  playerInput: {
    label: 'Player Input',
    description: 'Drives the entity from the keyboard: WASD / arrows move it, Space attacks, E lifts and throws.',
    params: [],
  },
  locomotion: {
    label: 'Locomotion',
    description: 'Moves the entity with acceleration and braking, sliding along solid cells with its feet AABB.',
    params: [
      { key: 'maxSpeed', label: 'Max speed', unit: 'px/s', min: 10, max: 240, step: 1, default: 78 },
      { key: 'acceleration', label: 'Acceleration', unit: 'px/s²', min: 50, max: 4000, step: 10, default: 2000, hint: 'How fast it reaches max speed' },
      { key: 'deceleration', label: 'Braking', unit: 'px/s²', min: 50, max: 4000, step: 10, default: 2000, hint: 'How fast it stops once there is no input' },
      { key: 'feetHalfW', label: 'Feet half W', unit: 'px', min: 1, max: 16, step: 0.5, default: 5, hint: 'Half width of the feet collision box' },
      { key: 'feetHalfH', label: 'Feet half H', unit: 'px', min: 1, max: 16, step: 0.5, default: 4, hint: 'Half height of the feet collision box' },
    ],
  },
  attack: {
    label: 'Attack',
    description: 'Melee swing in the facing direction: knocks out the prop or creature in the hit box.',
    params: [
      { key: 'reach', label: 'Reach', unit: 'px', min: 0, max: 48, step: 1, default: 10, hint: 'Hit box center distance in front of the feet' },
      { key: 'hitBoxHalf', label: 'Hit box half', unit: 'px', min: 1, max: 24, step: 0.5, default: 6 },
      { key: 'swingTime', label: 'Swing time', unit: 's', min: 0.05, max: 1, step: 0.01, default: 0.22, hint: 'How long the swing pose lasts' },
    ],
  },
  carryThrow: {
    label: 'Lift & Throw',
    description: 'Lifts a throwable entity in front of it, carries it overhead and throws it in an arc.',
    params: [
      { key: 'liftReach', label: 'Lift reach', unit: 'px', min: 0, max: 48, step: 1, default: 10, hint: 'Lift box center distance in front of the feet' },
      { key: 'liftBoxHalf', label: 'Lift box half', unit: 'px', min: 1, max: 24, step: 0.5, default: 6 },
      { key: 'carryHeight', label: 'Carry height', unit: 'px', min: 0, max: 40, step: 1, default: 12, hint: 'Between the feet and the bottom of the carried object' },
      { key: 'carrySpeedScale', label: 'Carry speed', unit: '×', min: 0.1, max: 1, step: 0.05, default: 0.75, hint: 'Walking speed multiplier while carrying' },
      { key: 'throwSpeed', label: 'Throw speed', unit: 'px/s', min: 20, max: 400, step: 5, default: 150, hint: 'Horizontal speed of the thrown object' },
      { key: 'throwUpSpeed', label: 'Throw up speed', unit: 'px/s', min: 0, max: 300, step: 5, default: 70, hint: 'Initial upward speed' },
      { key: 'gravity', label: 'Gravity', unit: 'px/s²', min: 50, max: 1500, step: 10, default: 420 },
    ],
  },
  builder: {
    label: 'Builder',
    description: 'Can use build mode (B) to place entities in front of it, celebrating each placed build.',
    params: [
      { key: 'celebrateTime', label: 'Celebrate time', unit: 's', min: 0.1, max: 2, step: 0.01, default: 0.55, hint: 'Feet stay planted for this long after placing' },
      { key: 'jumpTime', label: 'Jump time', unit: 's', min: 0.05, max: 1, step: 0.01, default: 0.18 },
      { key: 'jumpHeight', label: 'Jump height', unit: 'px', min: 0, max: 16, step: 1, default: 4 },
    ],
  },
} as const satisfies Record<string, BehaviourTypeDef>;

export type BehaviourType = keyof typeof BEHAVIOUR_TYPES;

/** Parameter values of a behaviour type, keyed by its schema keys. */
export type BehaviourParams<T extends BehaviourType> = {
  [K in (typeof BEHAVIOUR_TYPES)[T]['params'][number]['key']]: number;
};

/** One behaviour attached to an entity (as stored in entities.json / scene files). */
export interface EntityBehaviour {
  type: BehaviourType;
  params: Record<string, number>;
}

export function isBehaviourType(t: unknown): t is BehaviourType {
  return typeof t === 'string' && Object.prototype.hasOwnProperty.call(BEHAVIOUR_TYPES, t);
}

export function behaviourSchema(type: BehaviourType): BehaviourTypeDef {
  return BEHAVIOUR_TYPES[type];
}

/** A behaviour with every parameter at its default value. */
export function makeDefaultBehaviour(type: BehaviourType): EntityBehaviour {
  const params: Record<string, number> = {};
  for (const p of behaviourSchema(type).params) params[p.key] = p.default;
  return { type, params };
}

/** Validates behaviours loaded from JSON: drops unknown types and duplicates, fills / clamps parameters. */
export function normalizeBehaviours(raw: unknown): EntityBehaviour[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: EntityBehaviour[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !isBehaviourType(item.type) || seen.has(item.type)) continue;
    seen.add(item.type);
    const src = (item.params && typeof item.params === 'object' ? item.params : {}) as Record<string, unknown>;
    const params: Record<string, number> = {};
    for (const p of behaviourSchema(item.type).params) {
      const n = Number(src[p.key]);
      params[p.key] = Number.isFinite(n) ? Math.max(p.min, Math.min(p.max, n)) : p.default;
    }
    out.push({ type: item.type, params });
  }
  return out.length > 0 ? out : undefined;
}

export function cloneBehaviours(list: readonly EntityBehaviour[]): EntityBehaviour[] {
  return list.map((b) => ({ type: b.type, params: { ...b.params } }));
}

/** Parameters of `type` on `def`, or undefined if the entity doesn't have that behaviour. */
export function getBehaviourParams<T extends BehaviourType>(def: EntityDef, type: T): BehaviourParams<T> | undefined {
  const b = def.behaviours?.find((x) => x.type === type);
  return b ? (b.params as BehaviourParams<T>) : undefined;
}

export function hasBehaviour(def: EntityDef, type: BehaviourType): boolean {
  return def.behaviours?.some((b) => b.type === type) ?? false;
}

/** The player entity: anything driven by the keyboard. Not placeable from the Entity browser / build hotbar. */
export function isPlayerEntity(def: EntityDef): boolean {
  return hasBehaviour(def, 'playerInput');
}
