// Entity behaviours (Unity-style components): data side, shared by the game and the Scene Inspector.
// An entity lists its behaviours in `EntityDef.behaviours` as `{ type, params }`. Each behaviour type declares its
// parameters here (label, range, default), so editors build their controls from this schema and the runtime
// (src/actor.ts) reads the values every frame: Inspector edits apply live, even while playing.
//
// Adding a behaviour type: add its schema to BEHAVIOUR_TYPES, then its runtime class to src/actor.ts.

import type { EntityDef } from './entities';

/** Numeric parameter (slider + number field). */
export interface NumberParamDef {
  kind?: 'number';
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

/** Reference to another entity by id ('' = none), picked from a list. */
export interface EntityParamDef {
  kind: 'entity';
  key: string;
  label: string;
  hint?: string;
  default: string;
}

/** Reference to a dialogue by id ('' = none), picked from public/data/dialogues.json. */
export interface DialogueParamDef {
  kind: 'dialogue';
  key: string;
  label: string;
  hint?: string;
  default: string;
}

export type BehaviourParamDef = NumberParamDef | EntityParamDef | DialogueParamDef;

export function isEntityParam(p: BehaviourParamDef): p is EntityParamDef {
  return p.kind === 'entity';
}

export function isDialogueParam(p: BehaviourParamDef): p is DialogueParamDef {
  return p.kind === 'dialogue';
}

export function isStringRefParam(p: BehaviourParamDef): p is EntityParamDef | DialogueParamDef {
  return p.kind === 'entity' || p.kind === 'dialogue';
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
  wander: {
    label: 'Wander',
    description: 'Idles, then walks to a random spot around its home (where it was placed), and so on.',
    params: [
      { key: 'radius', label: 'Radius', unit: 'px', min: 0, max: 200, step: 1, default: 40, hint: 'How far from home it wanders' },
      { key: 'speed', label: 'Speed', unit: 'px/s', min: 1, max: 120, step: 1, default: 14 },
      { key: 'pauseMin', label: 'Pause min', unit: 's', min: 0, max: 10, step: 0.1, default: 1.5, hint: 'Shortest idle pause between walks' },
      { key: 'pauseMax', label: 'Pause max', unit: 's', min: 0, max: 20, step: 0.1, default: 4.5, hint: 'Longest idle pause between walks' },
    ],
  },
  seekPlayer: {
    label: 'Seek Player',
    description: 'Walks up to the player when an instance of the chosen entity dies (punched or crushed by a thrown object), hops in front of them (and optionally starts a dialogue), then wanders around that spot.',
    params: [
      { kind: 'entity', key: 'whenDies', label: 'When dies', default: '', hint: 'Entity whose death (any cause) triggers it' },
      { key: 'speed', label: 'Speed', unit: 'px/s', min: 1, max: 200, step: 1, default: 32 },
      { key: 'arriveDist', label: 'Arrive dist', unit: 'px', min: 4, max: 64, step: 1, default: 18, hint: 'Stops once its feet are this close to the player' },
      { key: 'giveUpTime', label: 'Give up after', unit: 's', min: 1, max: 60, step: 1, default: 12, hint: 'E.g. no way around an obstacle' },
      { key: 'hops', label: 'Hops', unit: '', min: 0, max: 10, step: 1, default: 4, hint: 'Celebration hops on arrival' },
      { key: 'hopTime', label: 'Hop time', unit: 's', min: 0.1, max: 1, step: 0.05, default: 0.3 },
      { key: 'hopHeight', label: 'Hop height', unit: 'px', min: 0, max: 16, step: 1, default: 5 },
      { kind: 'dialogue', key: 'dialogue', label: 'Dialogue', default: '', hint: 'Dialogue started on reaching the player the first time (hops still play)' },
      { kind: 'dialogue', key: 'dialogueRepeat', label: 'Dialogue 2+', default: '', hint: 'Dialogue from the second trigger on (empty = repeat the first one)' },
    ],
  },
  firefly: {
    label: 'Firefly',
    description:
      'Joins the scene\'s shared firefly system: hovers around where it was placed with a random color, drawn as an ' +
      'additive tinted sparkle (its sprite). Its lights follow it and take its color.',
    params: [
      { key: 'radius', label: 'Roam radius', unit: 'px', min: 0, max: 160, step: 1, default: 28, hint: 'How far from home it drifts' },
      { key: 'speed', label: 'Speed', unit: '×', min: 0, max: 4, step: 0.05, default: 1, hint: 'Flight speed multiplier' },
      { key: 'height', label: 'Height', unit: 'px', min: 0, max: 96, step: 1, default: 24, hint: 'Average height above the ground' },
      { key: 'heightAmp', label: 'Height bob', unit: 'px', min: 0, max: 48, step: 1, default: 10, hint: 'Up / down bobbing amplitude' },
      { key: 'size', label: 'Sparkle size', unit: 'px', min: 2, max: 48, step: 1, default: 12, hint: 'Drawn size of the sparkle sprite' },
      { key: 'twinkle', label: 'Twinkle', unit: '', min: 0, max: 1, step: 0.05, default: 0.35, hint: 'Brightness pulsing (sparkle + lights)' },
    ],
  },
  throwable: {
    label: 'Throwable',
    description: 'Can be lifted (E) by an entity with Lift & Throw and thrown; it knocks out any creature it lands on.',
    params: [],
  },
  triggerDialogue: {
    label: 'Trigger Dialogue',
    description: 'Starts the chosen dialogue when the player interacts (E) while facing this entity.',
    params: [
      { kind: 'dialogue', key: 'dialogue', label: 'Dialogue', default: '', hint: 'Dialogue to start when interacted with (E)' },
    ],
  },
} as const satisfies Record<string, BehaviourTypeDef>;

export type BehaviourType = keyof typeof BEHAVIOUR_TYPES;

type ParamDefsOf<T extends BehaviourType> = (typeof BEHAVIOUR_TYPES)[T]['params'][number];

/** Parameter values of a behaviour type, keyed by its schema keys (entity / dialogue references are ids). */
export type BehaviourParams<T extends BehaviourType> = {
  [P in ParamDefsOf<T> as P['key']]: P extends { kind: 'entity' | 'dialogue' } ? string : number;
};

export type BehaviourParamValue = number | string;

/** One behaviour attached to an entity (as stored in entities.json / scene files). */
export interface EntityBehaviour {
  type: BehaviourType;
  params: Record<string, BehaviourParamValue>;
}

export function isBehaviourType(t: unknown): t is BehaviourType {
  return typeof t === 'string' && Object.prototype.hasOwnProperty.call(BEHAVIOUR_TYPES, t);
}

export function behaviourSchema(type: BehaviourType): BehaviourTypeDef {
  return BEHAVIOUR_TYPES[type];
}

/** A behaviour with every parameter at its default value. */
export function makeDefaultBehaviour(type: BehaviourType): EntityBehaviour {
  const params: Record<string, BehaviourParamValue> = {};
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
    // Seek Player used to fire on "whenCrushed by crushedBy": now any death of `whenDies` triggers it
    if (item.type === 'seekPlayer' && src.whenDies === undefined && typeof src.whenCrushed === 'string') {
      src.whenDies = src.whenCrushed;
    }
    const params: Record<string, BehaviourParamValue> = {};
    for (const p of behaviourSchema(item.type).params) {
      if (isStringRefParam(p)) {
        params[p.key] = typeof src[p.key] === 'string' ? (src[p.key] as string) : p.default;
        continue;
      }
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

/** Adds `type` with default parameters (no-op if the entity already has it). */
export function addBehaviour(def: EntityDef, type: BehaviourType): void {
  if (def.behaviours?.some((b) => b.type === type)) return;
  (def.behaviours ??= []).push(makeDefaultBehaviour(type));
}

/** Removes `type` from the entity (drops the list when it ends up empty). */
export function removeBehaviour(def: EntityDef, type: BehaviourType): void {
  const list = (def.behaviours ?? []).filter((b) => b.type !== type);
  if (list.length > 0) def.behaviours = list;
  else delete def.behaviours;
}

export function hasBehaviour(def: EntityDef, type: BehaviourType): boolean {
  return def.behaviours?.some((b) => b.type === type) ?? false;
}

/** A player entity: anything driven by the keyboard. Left out of the build hotbar. */
export function isPlayerEntity(def: EntityDef): boolean {
  return hasBehaviour(def, 'playerInput');
}
