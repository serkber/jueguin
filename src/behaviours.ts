// Entity behaviours (Unity-style components): data side, shared by the game and the Scene Inspector.
// An entity lists its behaviours in `EntityDef.behaviours` as `{ type, params }`. Each behaviour type declares its
// parameters here (label, range, default), so editors build their controls from this schema and the runtime
// (src/actor.ts) reads the values every frame: Inspector edits apply live, even while playing.
//
// Adding a behaviour type: add its schema to BEHAVIOUR_TYPES, then its runtime class to src/actor.ts.

import type { EntityDef } from './entities';
import { ITEM_SLOT_OPTIONS } from './items';

/** Shows a parameter only while choice parameter `key` of the same behaviour has value `value`. */
export interface ParamShowIf {
  key: string;
  value: string;
}

/** Numeric parameter (slider + number field). */
export interface NumberParamDef {
  kind?: 'number';
  key: string;
  label: string;
  showIf?: ParamShowIf;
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
  showIf?: ParamShowIf;
}

/** Reference to a sequence by id ('' = none), picked from public/data/sequences.json. */
export interface SequenceParamDef {
  kind: 'sequence';
  key: string;
  label: string;
  hint?: string;
  default: string;
  showIf?: ParamShowIf;
}

/** Game variable name ('' = none), picked from the declared ones (public/data/variables.json). */
export interface VariableParamDef {
  kind: 'variable';
  key: string;
  label: string;
  hint?: string;
  default: string;
  showIf?: ParamShowIf;
}

/** Reference to a scene by id ('' = none), picked from public/data/scenes/index.json. */
export interface SceneParamDef {
  kind: 'scene';
  key: string;
  label: string;
  hint?: string;
  default: string;
  showIf?: ParamShowIf;
}

/** One of a fixed list of values (a dropdown); other parameters can show only for some of them (showIf). */
export interface ChoiceParamDef {
  kind: 'choice';
  key: string;
  label: string;
  hint?: string;
  options: readonly { value: string; label: string }[];
  default: string;
  showIf?: ParamShowIf;
}

export type BehaviourParamDef = NumberParamDef | EntityParamDef | SequenceParamDef | VariableParamDef | SceneParamDef | ChoiceParamDef;

export function isEntityParam(p: BehaviourParamDef): p is EntityParamDef {
  return p.kind === 'entity';
}

export function isSequenceParam(p: BehaviourParamDef): p is SequenceParamDef {
  return p.kind === 'sequence';
}

export function isVariableParam(p: BehaviourParamDef): p is VariableParamDef {
  return p.kind === 'variable';
}

export function isChoiceParam(p: BehaviourParamDef): p is ChoiceParamDef {
  return p.kind === 'choice';
}

export function isSceneParam(p: BehaviourParamDef): p is SceneParamDef {
  return p.kind === 'scene';
}

/** Parameters holding a string (references and choices); the rest are numbers. */
export function isStringRefParam(
  p: BehaviourParamDef,
): p is EntityParamDef | SequenceParamDef | VariableParamDef | SceneParamDef | ChoiceParamDef {
  return p.kind === 'entity' || p.kind === 'sequence' || p.kind === 'variable' || p.kind === 'scene' || p.kind === 'choice';
}

/** Comparison operators of variable conditions (Gate); evaluated with compareVariable() (src/variables.ts). */
export const COMPARE_OPTIONS = [
  { value: '>=', label: '≥' },
  { value: '==', label: '=' },
  { value: '!=', label: '≠' },
  { value: '>', label: '>' },
  { value: '<', label: '<' },
  { value: '<=', label: '≤' },
] as const;

const YES_NO = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;

export interface BehaviourTypeDef {
  label: string;
  description: string;
  params: readonly BehaviourParamDef[];
}

export const BEHAVIOUR_TYPES = {
  playerInput: {
    label: 'Player Input',
    description: 'Drives the entity from the keyboard: WASD / arrows move it, Space attacks (or uses the selected tool), E lifts and throws, 1-9/0 select inventory slots.',
    params: [],
  },
  inventory: {
    label: 'Inventory',
    description: '10-slot item hotbar (keys 1-9, 0). Selecting a tool changes what Space uses; empty slots can be selected.',
    params: [
      { kind: 'choice', key: 'slot1', label: 'Slot 1', default: 'shovel', options: ITEM_SLOT_OPTIONS, hint: 'Key 1' },
      { kind: 'choice', key: 'slot2', label: 'Slot 2', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 2' },
      { kind: 'choice', key: 'slot3', label: 'Slot 3', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 3' },
      { kind: 'choice', key: 'slot4', label: 'Slot 4', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 4' },
      { kind: 'choice', key: 'slot5', label: 'Slot 5', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 5' },
      { kind: 'choice', key: 'slot6', label: 'Slot 6', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 6' },
      { kind: 'choice', key: 'slot7', label: 'Slot 7', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 7' },
      { kind: 'choice', key: 'slot8', label: 'Slot 8', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 8' },
      { kind: 'choice', key: 'slot9', label: 'Slot 9', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 9' },
      { kind: 'choice', key: 'slot10', label: 'Slot 10', default: '', options: ITEM_SLOT_OPTIONS, hint: 'Key 0' },
    ],
  },
  locomotion: {
    label: 'Locomotion',
    description: 'Moves the entity with acceleration and braking, sliding along solid cells with its feet AABB.',
    params: [
      { key: 'maxSpeed', label: 'Max speed', unit: 'px/s', min: 10, max: 240, step: 1, default: 78 },
      { key: 'runSpeed', label: 'Run speed', unit: 'px/s', min: 0, max: 400, step: 1, default: 140, hint: 'Max speed while running (the player: hold Shift); 0 = never runs' },
      { key: 'acceleration', label: 'Acceleration', unit: 'px/s²', min: 50, max: 4000, step: 10, default: 2000, hint: 'How fast it reaches max speed' },
      { key: 'deceleration', label: 'Braking', unit: 'px/s²', min: 50, max: 4000, step: 10, default: 2000, hint: 'How fast it stops once there is no input' },
      { key: 'feetHalfW', label: 'Feet half W', unit: 'px', min: 1, max: 16, step: 0.5, default: 5, hint: 'Half width of the feet collision box' },
      { key: 'feetHalfH', label: 'Feet half H', unit: 'px', min: 1, max: 16, step: 0.5, default: 4, hint: 'Half height of the feet collision box' },
    ],
  },
  attack: {
    label: 'Attack',
    description:
      'Melee swing in the facing direction: damages what has Health in the hit box (knocks out anything else, ' +
      'unless Targets is "Health / Breakable only").',
    params: [
      { key: 'reach', label: 'Reach', unit: 'px', min: 0, max: 48, step: 1, default: 10, hint: 'Hit box center distance in front of the feet' },
      { key: 'hitBoxHalf', label: 'Hit box half', unit: 'px', min: 1, max: 24, step: 0.5, default: 6 },
      { key: 'swingTime', label: 'Swing time', unit: 's', min: 0.05, max: 1, step: 0.01, default: 0.22, hint: 'How long the swing pose lasts' },
      { key: 'damage', label: 'Damage', unit: 'hp', min: 0, max: 10, step: 1, default: 1, hint: 'Hearts taken from a target with Health' },
      {
        kind: 'choice', key: 'targets', label: 'Targets', default: 'any', hint: 'What a swing can knock out',
        options: [{ value: 'any', label: 'Anything' }, { value: 'health', label: 'Health / Breakable only' }],
      },
    ],
  },
  health: {
    label: 'Health',
    description:
      'Hearts: hits take them away (with knockback, a blink and a moment of invulnerability); at zero it dies ' +
      '(the player respawns at the last entrance instead). Optionally drops an entity when it dies.',
    params: [
      { key: 'maxHp', label: 'Max HP', unit: 'hp', min: 1, max: 40, step: 1, default: 3 },
      { key: 'invulnTime', label: 'Invulnerable', unit: 's', min: 0, max: 3, step: 0.05, default: 0.8, hint: 'No damage for this long after a hit' },
      { key: 'knockback', label: 'Knockback', unit: 'px/s', min: 0, max: 400, step: 5, default: 150, hint: 'Push speed away from the attacker' },
      { kind: 'entity', key: 'drop', label: 'Drop', default: '', hint: 'Entity left where it dies (e.g. a heart)' },
      { key: 'dropChance', label: 'Drop chance', unit: '%', min: 0, max: 100, step: 1, default: 0 },
      { kind: 'choice', key: 'bossBar', label: 'Boss bar', default: 'no', hint: 'Show its hearts as a bar at the top of the screen', options: YES_NO },
    ],
  },
  enemyChase: {
    label: 'Enemy Chase',
    description:
      'Chases the player once they come close, telegraphs (wind-up) and strikes in front of itself; touching it can ' +
      'hurt too. Goes back home when the player gets away. Moves with Locomotion if it has it.',
    params: [
      { key: 'aggroRadius', label: 'Aggro radius', unit: 'px', min: 8, max: 320, step: 1, default: 80, hint: 'Starts chasing within this distance' },
      { key: 'loseRadius', label: 'Lose radius', unit: 'px', min: 8, max: 480, step: 1, default: 150, hint: 'Gives up beyond this distance' },
      { key: 'speed', label: 'Speed', unit: 'px/s', min: 5, max: 200, step: 1, default: 36 },
      { key: 'attackRange', label: 'Attack range', unit: 'px', min: 4, max: 64, step: 1, default: 14, hint: 'Starts the wind-up within this distance' },
      { key: 'windup', label: 'Wind-up', unit: 's', min: 0, max: 2, step: 0.05, default: 0.4, hint: 'Telegraph (red blink) before striking' },
      { key: 'cooldown', label: 'Cooldown', unit: 's', min: 0.1, max: 5, step: 0.05, default: 1, hint: 'Rest after a strike' },
      { key: 'damage', label: 'Damage', unit: 'hp', min: 0, max: 10, step: 1, default: 1 },
      { key: 'lunge', label: 'Lunge', unit: 'px/s', min: 0, max: 400, step: 5, default: 0, hint: 'Dash toward the player while striking' },
      { kind: 'choice', key: 'touchDamage', label: 'Touch hurts', default: 'yes', hint: 'Touching it hurts the player', options: YES_NO },
    ],
  },
  pickup: {
    label: 'Pickup',
    description: 'Collected when the player walks over it: heals, or sets a game variable; can start a sequence. Then it disappears.',
    params: [
      {
        kind: 'choice', key: 'action', label: 'Action', default: 'heal',
        options: [{ value: 'heal', label: 'Heal' }, { value: 'setVariable', label: 'Set variable' }],
      },
      { key: 'amount', label: 'Heal', unit: 'hp', min: 1, max: 20, step: 1, default: 1, showIf: { key: 'action', value: 'heal' } },
      { kind: 'variable', key: 'variable', label: 'Variable', default: '', showIf: { key: 'action', value: 'setVariable' } },
      {
        kind: 'choice', key: 'op', label: 'Do', default: 'set', showIf: { key: 'action', value: 'setVariable' },
        options: [{ value: 'set', label: 'Set to' }, { value: 'add', label: 'Add' }],
      },
      { key: 'value', label: 'Value', min: -100, max: 100, step: 1, default: 1, showIf: { key: 'action', value: 'setVariable' } },
      { kind: 'sequence', key: 'sequence', label: 'Sequence', default: '', hint: 'Started when collected (optional)' },
    ],
  },
  gate: {
    label: 'Gate',
    description: 'Blocks the way until a game variable meets the condition, then vanishes (also when the scene loads with it already met).',
    params: [
      { kind: 'variable', key: 'variable', label: 'Variable', default: '' },
      { kind: 'choice', key: 'op', label: 'Opens when', default: '>=', options: COMPARE_OPTIONS },
      { key: 'value', label: 'Value', min: -100, max: 100, step: 1, default: 1 },
    ],
  },
  breakable: {
    label: 'Breakable',
    description: 'Can be knocked out by an Attack whose Targets is "Health / Breakable only" (pots, bushes).',
    params: [],
  },
  sceneExit: {
    label: 'Scene Exit',
    description:
      'When the player walks into its box (w × h tiles above its bottom-center), the game fades out and moves the ' +
      'player to the Spawn Point with Spawn id in the chosen scene. Invisible in game.',
    params: [
      { kind: 'scene', key: 'scene', label: 'Scene', default: '', hint: 'Scene the player goes to' },
      { key: 'spawnId', label: 'Spawn id', min: 1, max: 50, step: 1, default: 1, hint: 'Spawn Point the player appears at' },
    ],
  },
  spawnPoint: {
    label: 'Spawn Point',
    description: 'Where the player appears when coming in through a Scene Exit (or Change scene node) with this Spawn id. Invisible in game.',
    params: [
      { key: 'spawnId', label: 'Spawn id', min: 1, max: 50, step: 1, default: 1 },
      {
        kind: 'choice', key: 'facing', label: 'Facing', default: 'keep', hint: 'Direction the player faces on appearing here (Keep = as it walked in)',
        options: [
          { value: 'keep', label: 'Keep' },
          { value: 'down', label: 'Down' },
          { value: 'up', label: 'Up' },
          { value: 'left', label: 'Left' },
          { value: 'right', label: 'Right' },
        ],
      },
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
    description: 'Walks up to the player when an instance of the chosen entity dies (punched or crushed by a thrown object), hops in front of them (and optionally starts a sequence), then wanders around that spot.',
    params: [
      { kind: 'entity', key: 'whenDies', label: 'When dies', default: '', hint: 'Entity whose death (any cause) triggers it' },
      { key: 'speed', label: 'Speed', unit: 'px/s', min: 1, max: 200, step: 1, default: 32 },
      { key: 'arriveDist', label: 'Arrive dist', unit: 'px', min: 4, max: 64, step: 1, default: 18, hint: 'Stops once its feet are this close to the player' },
      { key: 'giveUpTime', label: 'Give up after', unit: 's', min: 1, max: 60, step: 1, default: 12, hint: 'E.g. no way around an obstacle' },
      { key: 'hops', label: 'Hops', unit: '', min: 0, max: 10, step: 1, default: 4, hint: 'Celebration hops on arrival' },
      { key: 'hopTime', label: 'Hop time', unit: 's', min: 0.1, max: 1, step: 0.05, default: 0.3 },
      { key: 'hopHeight', label: 'Hop height', unit: 'px', min: 0, max: 16, step: 1, default: 5 },
      { kind: 'sequence', key: 'sequence', label: 'Sequence', default: '', hint: 'Sequence started on reaching the player the first time (hops still play)' },
      { kind: 'sequence', key: 'sequenceRepeat', label: 'Sequence 2+', default: '', hint: 'Sequence from the second trigger on (empty = repeat the first one)' },
    ],
  },
  followEntity: {
    label: 'Follow Entity',
    description:
      'When the nearest instance of the chosen entity gets farther than Start distance, walks toward it until it is ' +
      'within Stop distance (or as close as it can get), stops there, and waits until it moves away again. Moves with ' +
      'Locomotion if it has it.',
    params: [
      { kind: 'entity', key: 'target', label: 'Follow', default: 'player', hint: 'Entity to follow (its nearest instance)' },
      { key: 'startDist', label: 'Start distance', unit: 'tiles', min: 0.5, max: 20, step: 0.5, default: 3, hint: 'Starts following once the target is farther than this' },
      { key: 'stopDist', label: 'Stop distance', unit: 'tiles', min: 0, max: 20, step: 0.25, default: 0, hint: 'Stops once the target is this close (0 = as close as it can get; capped at Start distance)' },
      { key: 'speed', label: 'Speed', unit: 'px/s', min: 1, max: 200, step: 1, default: 50 },
    ],
  },
  proximitySequence: {
    label: 'Proximity Sequence',
    description: 'Starts a sequence when an instance of the chosen entity comes within Distance of this one (waits if another sequence is playing).',
    params: [
      { kind: 'entity', key: 'entity', label: 'Entity', default: 'player', hint: 'Entity whose approach triggers it' },
      { key: 'distance', label: 'Distance', unit: 'tiles', min: 0.5, max: 20, step: 0.5, default: 2, hint: 'Feet to feet distance' },
      { kind: 'sequence', key: 'sequence', label: 'Sequence', default: '' },
      {
        kind: 'choice', key: 'repeat', label: 'Repeat', default: 'no', hint: 'Yes: again every time it comes back after leaving the area',
        options: YES_NO,
      },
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
  onDie: {
    label: 'On Die',
    description: 'When this instance dies (punched or crushed by a thrown object): starts a sequence (deaths while another sequence plays queue up) or sets a game variable.',
    params: [
      {
        kind: 'choice', key: 'action', label: 'Action', default: 'sequence', hint: 'What happens when it dies',
        options: [{ value: 'sequence', label: 'Trigger sequence' }, { value: 'setVariable', label: 'Set variable' }],
      },
      { kind: 'sequence', key: 'sequence', label: 'Sequence', default: '', hint: 'Sequence to start when it dies', showIf: { key: 'action', value: 'sequence' } },
      { kind: 'variable', key: 'variable', label: 'Variable', default: '', hint: 'Game variable it sets (Variables tab)', showIf: { key: 'action', value: 'setVariable' } },
      {
        kind: 'choice', key: 'op', label: 'Do', default: 'set', hint: 'Set it to the value, or add the value to it',
        options: [{ value: 'set', label: 'Set to' }, { value: 'add', label: 'Add' }], showIf: { key: 'action', value: 'setVariable' },
      },
      { key: 'value', label: 'Value', min: -100, max: 100, step: 1, default: 1, showIf: { key: 'action', value: 'setVariable' } },
    ],
  },
  triggerSequence: {
    label: 'Trigger Sequence',
    description: 'Starts the chosen sequence when the player interacts (E) while facing this entity.',
    params: [
      { kind: 'sequence', key: 'sequence', label: 'Sequence', default: '', hint: 'Sequence to start when interacted with (E)' },
    ],
  },
} as const satisfies Record<string, BehaviourTypeDef>;

export type BehaviourType = keyof typeof BEHAVIOUR_TYPES;

type ParamDefsOf<T extends BehaviourType> = (typeof BEHAVIOUR_TYPES)[T]['params'][number];

/** Parameter values of a behaviour type, keyed by its schema keys (entity / sequence references are ids). */
export type BehaviourParams<T extends BehaviourType> = {
  [P in ParamDefsOf<T> as P['key']]: P extends { kind: 'entity' | 'sequence' | 'variable' | 'scene' | 'choice' } ? string : number;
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
    // Dialogues were renamed to sequences: 'triggerDialogue' and its 'dialogue' / 'dialogueRepeat' params
    if (item && typeof item === 'object' && item.type === 'triggerDialogue') item.type = 'triggerSequence';
    if (!item || typeof item !== 'object' || !isBehaviourType(item.type) || seen.has(item.type)) continue;
    seen.add(item.type);
    const src = (item.params && typeof item.params === 'object' ? item.params : {}) as Record<string, unknown>;
    // Seek Player used to fire on "whenCrushed by crushedBy": now any death of `whenDies` triggers it
    if (item.type === 'seekPlayer' && src.whenDies === undefined && typeof src.whenCrushed === 'string') {
      src.whenDies = src.whenCrushed;
    }
    if (src.sequence === undefined && typeof src.dialogue === 'string') src.sequence = src.dialogue;
    if (src.sequenceRepeat === undefined && typeof src.dialogueRepeat === 'string') src.sequenceRepeat = src.dialogueRepeat;
    const params: Record<string, BehaviourParamValue> = {};
    for (const p of behaviourSchema(item.type).params) {
      if (isChoiceParam(p)) {
        const v = src[p.key];
        params[p.key] = typeof v === 'string' && p.options.some((o) => o.value === v) ? v : p.default;
        continue;
      }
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
