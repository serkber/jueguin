// Sequence data model and normalization (public/data/sequences.json), authored in the Sequence editor (sequences.html).
// Played in-game by src/sequencePlayer.ts. A sequence may be tied to a scene (`scene`): its action nodes (e.g. Move to tile)
// then act on that scene's entity instances, picked on the scene backdrop of the Sequence editor.

import { TEXT_STYLE_ID_RE } from './textStyles';
import {
  VARIABLE_COMPARE_OPS,
  VARIABLE_NAME_RE,
  parseVariableRef,
  type VariableCompareOp,
  type VariableSetOp,
} from './variables';

export const SEQUENCES_URL = '/data/sequences.json';
export const DEFAULT_DIALOGUE_TEXT_STYLE = 'dialogue';

export interface SequenceParticipantDef {
  id: string;
  name: string;
  /** Public URL to portrait image (e.g. '/library/ninja-actors/Character/Villager/Faceset.png'), or ''. */
  portrait: string;
}

/**
 * Extensible node type registry. Adding new node kinds in the future (e.g. 'event', 'camera')
 * only requires adding a spec to `SEQUENCE_NODE_SPECS`.
 */
/**
 * An output left unconnected ends its branch (the sequence closes once no branch is running): there is no separate
 * 'exit' node type. Older files' 'exit' nodes are dropped on load and links to them disappear.
 */
export type SequenceNodeType = 'line' | 'choice' | 'move' | 'moveTo' | 'moveDir' | 'jump' | 'sound' | 'wait' | 'setVariable' | 'ifVariable' | 'changeScene';

export interface SequenceNodeTypeSpec {
  type: SequenceNodeType;
  label: string;
  description: string;
  badge: string;
}

export const SEQUENCE_NODE_SPECS: readonly SequenceNodeTypeSpec[] = [
  { type: 'line', label: 'Dialogue', description: 'Spoken line with participant & text style', badge: 'LINE' },
  { type: 'choice', label: 'Decision', description: 'Branching player / dialogue decisions (N outputs)', badge: 'CHOICE' },
  { type: 'move', label: 'Move to tile', description: 'Walks an entity to a tile of the scene', badge: 'TO TILE' },
  { type: 'moveTo', label: 'Move to entity', description: 'Walks an entity up to another one (next tile to it)', badge: 'TO ENTITY' },
  { type: 'moveDir', label: 'Move in direction', description: 'Walks an entity a number of tiles in a direction', badge: 'DIRECTION' },
  { type: 'jump', label: 'Jump', description: 'An entity hops in place a number of times', badge: 'JUMP' },
  { type: 'sound', label: 'Sound', description: 'Says a text with a synthesized voice', badge: 'SOUND' },
  { type: 'wait', label: 'Wait', description: 'Pauses this branch for some seconds', badge: 'WAIT' },
  { type: 'setVariable', label: 'Set variable', description: 'Sets a game variable, or adds to it', badge: 'SET VAR' },
  { type: 'ifVariable', label: 'If variable', description: 'Goes on by True or False depending on a game variable', badge: 'IF' },
  { type: 'changeScene', label: 'Change scene', description: 'Takes the player to a spawn point of another scene (fade)', badge: 'SCENE' },
];

/** Parameters of a 'changeScene' node: the player travels to Spawn Point `spawnId` of scene `scene`. */
export interface SequenceChangeSceneParams {
  scene: string;
  spawnId: number;
}

function normalizeChangeSceneParams(raw: unknown): SequenceChangeSceneParams {
  const r = asObj(raw);
  return { scene: str(r.scene, ''), spawnId: Math.max(1, Math.round(num(r.spawnId, 1))) };
}

/** Action nodes run something in the scene instead of showing text (single `next` output). */
export function isActionNode(node: SequenceNodeDef): boolean {
  return node.type !== 'line' && node.type !== 'choice';
}

export const DEFAULT_WAIT_DURATION = 1;

/** Parameters of a 'setVariable' node: `variable` = `value` ('set') or `variable` += `value` ('add'). */
export interface SequenceSetVariableParams {
  /** Game variable name (src/variables.ts). */
  variable: string;
  op: VariableSetOp;
  value: number;
}

/** Parameters of an 'ifVariable' node: `variable` `op` `value` true → `next`, false → `elseNext`. */
export interface SequenceIfVariableParams {
  variable: string;
  op: VariableCompareOp;
  value: number;
}

export function defaultSetVariableParams(): SequenceSetVariableParams {
  return { variable: '', op: 'set', value: 1 };
}

export function defaultIfVariableParams(): SequenceIfVariableParams {
  return { variable: '', op: '>=', value: 1 };
}

/** The variable a Set / If variable node uses ('' for other nodes or none picked). */
export function nodeVariable(node: SequenceNodeDef): string {
  return node.setVariable?.variable || node.ifVariable?.variable || '';
}

/** Short text of a variable node's operation ("pigKilled = 1", "pigKilled ≥ 1"). */
export function describeVariableNode(node: SequenceNodeDef): string {
  if (node.type === 'setVariable' && node.setVariable) {
    const f = node.setVariable;
    if (f.op === 'set') return `${f.variable || '?'} = ${f.value}`;
    return `${f.variable || '?'} ${f.value < 0 ? '-=' : '+='} ${Math.abs(f.value)}`;
  }
  if (node.type === 'ifVariable' && node.ifVariable) {
    const f = node.ifVariable;
    const sym: Record<VariableCompareOp, string> = { '==': '=', '!=': '≠', '>': '>', '>=': '≥', '<': '<', '<=': '≤' };
    return `${f.variable || '?'} ${sym[f.op]} ${f.value}`;
  }
  return '';
}

/**
 * Move nodes (all walk at a speed in tiles per second, 0 = jump there at once; none of them stops at walls):
 *   - 'move'    (Move to tile):      to a tile picked on the map;
 *   - 'moveTo'  (Move to entity):    up to the free tile next to another entity;
 *   - 'moveDir' (Move in direction): a number of tiles up / down / left / right (or diagonally) from where it is.
 */
export const DEFAULT_MOVE_SPEED = 3;

/** Parameters of a 'move' (Move to tile) node. */
export interface SequenceMoveParams {
  /** Uid of the entity instance in the sequence's scene (SceneEntity.uid), or '' when not picked yet. */
  entity: string;
  /** Destination: bottom-center (feet) world position in px (a tile center when picked), or null. */
  target: { x: number; y: number } | null;
  /** Walking speed in tiles per second (0 = jump there). Older files stored a `duration` instead. */
  speed: number;
  /** The sequence waits for the move to finish before going on. */
  wait: boolean;
}

/** Directions of a Move in direction node (diagonals move `distance` tiles along both axes). */
export const MOVE_DIRECTIONS = ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right'] as const;
export type MoveDirection = (typeof MOVE_DIRECTIONS)[number];

/** Unit step (in tiles, -1 / 0 / 1 per axis) of a direction. */
export function moveDirectionStep(dir: MoveDirection): { dx: number; dy: number } {
  return {
    dx: dir.includes('left') ? -1 : dir.includes('right') ? 1 : 0,
    dy: dir.startsWith('up') ? -1 : dir.startsWith('down') ? 1 : 0,
  };
}

/** Parameters of a 'moveDir' (Move in direction) node: `entity` walks `distance` tiles toward `dir` from where it is. */
export interface SequenceMoveDirParams {
  entity: string;
  dir: MoveDirection;
  /** Tiles to walk (along each axis for diagonals). */
  distance: number;
  /** Walking speed in tiles per second (0 = jump there). */
  speed: number;
  /** The sequence waits for it to arrive before going on. */
  wait: boolean;
}

export function defaultMoveDirParams(): SequenceMoveDirParams {
  return { entity: '', dir: 'right', distance: 2, speed: DEFAULT_MOVE_SPEED, wait: true };
}

function normalizeMoveDirParams(raw: unknown): SequenceMoveDirParams {
  const r = asObj(raw);
  const d = defaultMoveDirParams();
  return {
    entity: str(r.entity, ''),
    dir: MOVE_DIRECTIONS.includes(r.dir as MoveDirection) ? (r.dir as MoveDirection) : d.dir,
    distance: Math.max(0, num(r.distance, d.distance)),
    speed: Math.max(0, num(r.speed, d.speed)),
    wait: typeof r.wait === 'boolean' ? r.wait : true,
  };
}

/** Parameters of a 'moveTo' node: `entity` walks to the free tile next to `target` nearest to it, then faces it. */
export interface SequenceMoveToParams {
  /** Uid of the entity instance that walks (SceneEntity.uid), or ''. */
  entity: string;
  /** Uid of the entity instance it walks up to, or ''. */
  target: string;
  /** Walking speed in tiles per second (0 = jump there). The distance is only known when the node runs. */
  speed: number;
  /** The sequence waits for it to arrive before going on. */
  wait: boolean;
}

export const DEFAULT_MOVE_TO_SPEED = DEFAULT_MOVE_SPEED;

/** Parameters of a 'jump' node: `entity` hops in place `hops` times (jump pose when its sheet has one). */
export interface SequenceJumpParams {
  entity: string;
  hops: number;
  /** Peak height of each hop in px. */
  height: number;
  /** Seconds each hop takes (lower = faster). */
  hopTime: number;
  /** The sequence waits for the last hop before going on. */
  wait: boolean;
}

export function defaultJumpParams(): SequenceJumpParams {
  return { entity: '', hops: 4, height: 5, hopTime: 0.3, wait: true };
}

/**
 * Parameters of a 'sound' node: says `text`.
 *   - voice 'synth': the game's formant voice (src/sfx.ts) babbles it, one voiced syllable per vowel group (A E I O U),
 *     `rate` syllables per second, each one `rise` % higher than the last ("O O O O" at 3.3/s and 6 % = the old
 *     Seek Player hop shouts);
 *   - voice 'speech': the browser's text-to-speech reads it out (pitch and rate are mapped onto it).
 */
export type SequenceVoice = 'synth' | 'speech';
export interface SequenceSoundParams {
  text: string;
  voice: SequenceVoice;
  /** Voice pitch in Hz (an old man ~110, a child ~260). */
  pitch: number;
  /** Syllables per second. */
  rate: number;
  /** Pitch change per syllable in % (negative falls). */
  rise: number;
  volume: number;
  /** The sequence waits for the voice to finish before going on. */
  wait: boolean;
}

export function defaultSoundParams(): SequenceSoundParams {
  return { text: 'O!', voice: 'synth', pitch: 110, rate: 3.3, rise: 6, volume: 0.35, wait: true };
}

export function defaultMoveToParams(): SequenceMoveToParams {
  return { entity: '', target: '', speed: DEFAULT_MOVE_TO_SPEED, wait: true };
}

export function defaultMoveParams(): SequenceMoveParams {
  return { entity: '', target: null, speed: DEFAULT_MOVE_SPEED, wait: true };
}

const NODE_TYPE_SET = new Set<string>(SEQUENCE_NODE_SPECS.map((s) => s.type));

export interface SequenceChoiceItem {
  id: string;
  text: string;
  /** Target node ids in the same sequence (all start together); empty: picking it ends this branch. */
  next: string[];
}

export interface SequenceNodeDef {
  id: string;
  type: SequenceNodeType;
  /** Node position in graph canvas coordinates (px). */
  x: number;
  y: number;
  /** Participant id ('line' and optionally 'choice'), or '' if unassigned. */
  speakerId: string;
  /** Spoken line ('line') or optional prompt ('choice'). */
  text: string;
  /** TextStyleDef id from public/data/textStyles.json (defaults to 'dialogue'). */
  textStyle: string;
  /** Subgraph (SequenceGroupDef id) the node sits in, for the editor only; absent at the top level. */
  group?: string;
  /** Targets of the single output (every node but 'choice'; the True output of 'ifVariable'): all start together; empty
   *  ends this branch. */
  next: string[];
  /** 'ifVariable' only: targets of its False output. */
  elseNext?: string[];
  /** Decision branches for 'choice' nodes (one output socket per item). */
  choices: SequenceChoiceItem[];
  /** 'move' nodes only. */
  move?: SequenceMoveParams;
  /** 'moveTo' nodes only. */
  moveTo?: SequenceMoveToParams;
  /** 'moveDir' nodes only. */
  moveDir?: SequenceMoveDirParams;
  /** 'jump' nodes only. */
  jump?: SequenceJumpParams;
  /** 'sound' nodes only. */
  sound?: SequenceSoundParams;
  /** 'wait' nodes only: seconds this branch pauses before its output fires. */
  wait?: { duration: number };
  /** 'setVariable' nodes only. */
  setVariable?: SequenceSetVariableParams;
  /** 'ifVariable' nodes only. */
  ifVariable?: SequenceIfVariableParams;
  /** 'changeScene' nodes only. */
  changeScene?: SequenceChangeSceneParams;
}

/**
 * A subgraph: a named box the editor collapses nodes into to declutter the graph (it can hold other subgraphs). It is
 * visual only: links still go from node to node, and the game runs the flat graph.
 */
export interface SequenceGroupDef {
  id: string;
  name: string;
  /** Position of its card in the graph it sits in (px). */
  x: number;
  y: number;
  /** Parent subgraph id; absent at the top level. */
  group?: string;
}

export interface SequenceDef {
  id: string;
  name: string;
  notes: string;
  /** Explicitly pinned participant ids on this sequence (union with speakers used in `nodes`). */
  participants: string[];
  /** Scene id (public/data/scenes/<id>.json) the sequence plays in, or '' (any scene; action nodes do nothing). */
  scene: string;
  /** The player can't move or act while it plays (a cutscene). Off: the player keeps control (e.g. a reaction). */
  lockPlayer: boolean;
  nodes: SequenceNodeDef[];
  /** Subgraphs of the editor (see SequenceGroupDef). */
  groups: SequenceGroupDef[];
}

export interface SequencesFile {
  version: 1;
  participants: SequenceParticipantDef[];
  sequences: SequenceDef[];
}

export function createSequenceNode(type: SequenceNodeType, id: string, x: number, y: number): SequenceNodeDef {
  return {
    id,
    type,
    x: Math.round(x),
    y: Math.round(y),
    speakerId: '',
    text: '',
    textStyle: DEFAULT_DIALOGUE_TEXT_STYLE,
    next: [],
    choices: type === 'choice'
      ? [
          { id: 'c1', text: 'Option 1', next: [] },
          { id: 'c2', text: 'Option 2', next: [] },
        ]
      : [],
    ...(type === 'move' ? { move: defaultMoveParams() } : {}),
    ...(type === 'moveTo' ? { moveTo: defaultMoveToParams() } : {}),
    ...(type === 'moveDir' ? { moveDir: defaultMoveDirParams() } : {}),
    ...(type === 'jump' ? { jump: defaultJumpParams() } : {}),
    ...(type === 'sound' ? { sound: defaultSoundParams() } : {}),
    ...(type === 'wait' ? { wait: { duration: DEFAULT_WAIT_DURATION } } : {}),
    ...(type === 'setVariable' ? { setVariable: defaultSetVariableParams() } : {}),
    ...(type === 'ifVariable' ? { ifVariable: defaultIfVariableParams(), elseNext: [] } : {}),
    ...(type === 'changeScene' ? { changeScene: { scene: '', spawnId: 1 } } : {}),
  };
}

export function createDefaultSequence(id: string, name: string): SequenceDef {
  const firstNode = createSequenceNode('line', 'n1', 80, 120);
  return {
    id,
    name,
    notes: '',
    participants: [],
    scene: '',
    lockPlayer: true,
    nodes: [firstNode],
    groups: [],
  };
}

export function createDefaultParticipant(id: string, name: string): SequenceParticipantDef {
  return { id, name, portrait: '' };
}

/** Returns unique participant IDs active in `sequence` (used by any node OR pinned in `sequence.participants`). */
export function getSequenceCastIds(sequence: SequenceDef, validIds?: Set<string>): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    if (validIds && !validIds.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of sequence.participants) push(id);
  for (const n of sequence.nodes) {
    if (n.speakerId) push(n.speakerId);
  }
  return ordered;
}

// ---------- Normalization ----------

const asObj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function normalizeParticipant(raw: unknown, fallbackId: string): SequenceParticipantDef {
  const r = asObj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  return {
    id,
    name: str(r.name, id),
    portrait: str(r.portrait, ''),
  };
}

/** Link list from a file: an id list (or an older single id / null). */
function links(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  return [...new Set(list.filter((x): x is string => typeof x === 'string' && x.length > 0))];
}

export function normalizeSequenceNode(raw: unknown, fallbackId: string): SequenceNodeDef {
  const r = asObj(raw);
  // Variables were called flags at first: 'setFlag' / 'ifFlag' nodes with `setFlag` / `ifFlag: { flag }`
  if (r.type === 'setFlag' || r.type === 'ifFlag') {
    const key = r.type === 'setFlag' ? 'setVariable' : 'ifVariable';
    const old = asObj(r[r.type]);
    r[key] = { ...old, variable: old.variable ?? old.flag };
    r.type = key;
  }
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  const type: SequenceNodeType = typeof r.type === 'string' && NODE_TYPE_SET.has(r.type)
    ? (r.type as SequenceNodeType)
    : 'line';
  const rawChoices = Array.isArray(r.choices) ? r.choices : [];
  const choices: SequenceChoiceItem[] = rawChoices.map((c, idx) => {
    const co = asObj(c);
    const cid = typeof co.id === 'string' && TEXT_STYLE_ID_RE.test(co.id) ? co.id : `c${idx + 1}`;
    return { id: cid, text: str(co.text, `Option ${idx + 1}`), next: links(co.next) };
  });
  if (type === 'choice' && choices.length === 0) {
    choices.push({ id: 'c1', text: 'Option 1', next: [] });
  }
  const group = str(r.group, '');
  return {
    id,
    type,
    x: Math.round(num(r.x, 80)),
    y: Math.round(num(r.y, 120)),
    ...(group ? { group } : {}),
    speakerId: str(r.speakerId, ''),
    text: str(r.text, ''),
    textStyle: str(r.textStyle, DEFAULT_DIALOGUE_TEXT_STYLE) || DEFAULT_DIALOGUE_TEXT_STYLE,
    next: links(r.next),
    ...(type === 'ifVariable' ? { elseNext: links(r.elseNext) } : {}),
    choices: type === 'choice' ? choices : [],
    ...(type === 'move' ? { move: normalizeMoveParams(r.move) } : {}),
    ...(type === 'moveTo' ? { moveTo: normalizeMoveToParams(r.moveTo) } : {}),
    ...(type === 'moveDir' ? { moveDir: normalizeMoveDirParams(r.moveDir) } : {}),
    ...(type === 'jump' ? { jump: normalizeJumpParams(r.jump) } : {}),
    ...(type === 'sound' ? { sound: normalizeSoundParams(r.sound) } : {}),
    ...(type === 'wait' ? { wait: { duration: Math.max(0, num(asObj(r.wait).duration, DEFAULT_WAIT_DURATION)) } } : {}),
    ...(type === 'setVariable' ? { setVariable: normalizeSetVariableParams(r.setVariable) } : {}),
    ...(type === 'ifVariable' ? { ifVariable: normalizeIfVariableParams(r.ifVariable) } : {}),
    ...(type === 'changeScene' ? { changeScene: normalizeChangeSceneParams(r.changeScene) } : {}),
  };
}

function normalizeSetVariableParams(raw: unknown): SequenceSetVariableParams {
  const r = asObj(raw);
  const d = defaultSetVariableParams();
  return { variable: str(r.variable, '').trim(), op: r.op === 'add' ? 'add' : 'set', value: num(r.value, d.value) };
}

function normalizeIfVariableParams(raw: unknown): SequenceIfVariableParams {
  const r = asObj(raw);
  const d = defaultIfVariableParams();
  const op = VARIABLE_COMPARE_OPS.includes(r.op as VariableCompareOp) ? (r.op as VariableCompareOp) : d.op;
  return { variable: str(r.variable, '').trim(), op, value: num(r.value, d.value) };
}

/** Removes every link into `ids` (all outputs of every node). */
export function removeLinksTo(seq: SequenceDef, ids: ReadonlySet<string>): void {
  for (const n of seq.nodes) {
    n.next = n.next.filter((id) => !ids.has(id));
    if (n.elseNext) n.elseNext = n.elseNext.filter((id) => !ids.has(id));
    for (const c of n.choices) c.next = c.next.filter((id) => !ids.has(id));
  }
}

/** Subgraph ids from `groupId` up to the top level (`groupId` first; [] at the top level). */
export function groupChain(seq: SequenceDef, groupId: string): string[] {
  const out: string[] = [];
  const byId = new Map(seq.groups.map((g) => [g.id, g]));
  for (let id = groupId; id && byId.has(id) && !out.includes(id); id = byId.get(id)!.group ?? '') out.push(id);
  return out;
}

/** True when node / subgraph sitting in `parentGroup` is inside subgraph `groupId` (at any depth). */
export function isInsideGroup(seq: SequenceDef, parentGroup: string | undefined, groupId: string): boolean {
  return groupChain(seq, parentGroup ?? '').includes(groupId);
}

function normalizeMoveParams(raw: unknown): SequenceMoveParams {
  const r = asObj(raw);
  const t = asObj(r.target);
  const hasTarget = typeof t.x === 'number' && typeof t.y === 'number' && Number.isFinite(t.x) && Number.isFinite(t.y);
  return {
    entity: str(r.entity, ''),
    target: hasTarget ? { x: Math.round(t.x as number), y: Math.round(t.y as number) } : null,
    // Older files: `duration` in seconds (the distance isn't known here: 0 stays "jump there", the rest walk at the default speed)
    speed: typeof r.speed === 'number' ? Math.max(0, num(r.speed, DEFAULT_MOVE_SPEED)) : num(r.duration, 1) <= 0 ? 0 : DEFAULT_MOVE_SPEED,
    wait: typeof r.wait === 'boolean' ? r.wait : true,
  };
}

function normalizeJumpParams(raw: unknown): SequenceJumpParams {
  const r = asObj(raw);
  const d = defaultJumpParams();
  return {
    entity: str(r.entity, ''),
    hops: Math.max(1, Math.round(num(r.hops, d.hops))),
    height: Math.max(0, num(r.height, d.height)),
    hopTime: Math.max(0.05, num(r.hopTime, d.hopTime)),
    wait: typeof r.wait === 'boolean' ? r.wait : true,
  };
}

function normalizeSoundParams(raw: unknown): SequenceSoundParams {
  const r = asObj(raw);
  const d = defaultSoundParams();
  return {
    text: typeof r.text === 'string' ? r.text : d.text,
    voice: r.voice === 'speech' ? 'speech' : 'synth',
    pitch: Math.max(40, Math.min(600, num(r.pitch, d.pitch))),
    rate: Math.max(0.5, Math.min(12, num(r.rate, d.rate))),
    rise: Math.max(-50, Math.min(50, num(r.rise, d.rise))),
    volume: Math.max(0, Math.min(1, num(r.volume, d.volume))),
    wait: typeof r.wait === 'boolean' ? r.wait : true,
  };
}

function normalizeMoveToParams(raw: unknown): SequenceMoveToParams {
  const r = asObj(raw);
  return {
    entity: str(r.entity, ''),
    target: str(r.target, ''),
    speed: Math.max(0, num(r.speed, DEFAULT_MOVE_TO_SPEED)),
    wait: typeof r.wait === 'boolean' ? r.wait : true,
  };
}

export function normalizeSequence(raw: unknown, fallbackId: string): SequenceDef {
  const r = asObj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  // Legacy 'exit' nodes are dropped: links to them are cleaned below and become empty (ending) outputs
  const rawNodes = (Array.isArray(r.nodes) ? r.nodes : []).filter((n) => asObj(n).type !== 'exit');
  const nodes = rawNodes.map((n, i) => normalizeSequenceNode(n, `n${i + 1}`));
  const nodeIds = new Set(nodes.map((n) => n.id));

  // Clean dangling node references
  for (const n of nodes) {
    n.next = n.next.filter((id) => nodeIds.has(id));
    if (n.elseNext) n.elseNext = n.elseNext.filter((id) => nodeIds.has(id));
    for (const c of n.choices) c.next = c.next.filter((id) => nodeIds.has(id));
  }

  // Subgraphs: unique ids (never a node's), parents that exist and no cycles; nodes in missing ones go to the top
  const groups: SequenceGroupDef[] = [];
  for (const [i, raw] of (Array.isArray(r.groups) ? r.groups : []).entries()) {
    const g = asObj(raw);
    let gid = typeof g.id === 'string' && TEXT_STYLE_ID_RE.test(g.id) ? g.id : `g${i + 1}`;
    for (let k = 2; nodeIds.has(gid) || groups.some((x) => x.id === gid); k++) gid = `g${i + 1}_${k}`;
    const parent = str(g.group, '');
    groups.push({
      id: gid,
      name: str(g.name, 'Subgraph'),
      x: Math.round(num(g.x, 80)),
      y: Math.round(num(g.y, 120)),
      ...(parent ? { group: parent } : {}),
    });
  }
  const groupIds = new Set(groups.map((g) => g.id));
  for (const g of groups) if (g.group && !groupIds.has(g.group)) delete g.group;
  const probe: SequenceDef = { id, name: '', notes: '', participants: [], scene: '', lockPlayer: true, nodes, groups };
  for (const g of groups) {
    // A cycle: walking up from g never reaches the top level
    const chain = groupChain(probe, g.id);
    const top = groups.find((x) => x.id === chain[chain.length - 1]);
    if (top?.group) delete g.group;
  }
  for (const n of nodes) if (n.group && !groupIds.has(n.group)) delete n.group;

  const rawParts = Array.isArray(r.participants) ? r.participants : [];
  const participants = [...new Set(rawParts.filter((p): p is string => typeof p === 'string' && p.length > 0))];

  return {
    id,
    name: str(r.name, id),
    notes: str(r.notes, ''),
    participants,
    scene: str(r.scene, ''),
    lockPlayer: typeof r.lockPlayer === 'boolean' ? r.lockPlayer : true,
    nodes,
    groups,
  };
}

export function parseSequencesFile(raw: unknown): SequencesFile {
  const r = asObj(raw);
  const rawParts = Array.isArray(r.participants) ? r.participants : [];
  // Files written before the rename keep their sequences under "dialogues"
  const rawDlgs = Array.isArray(r.sequences) ? r.sequences : Array.isArray(r.dialogues) ? r.dialogues : [];
  return {
    version: 1,
    participants: rawParts.map((p, i) => normalizeParticipant(p, `participant-${i + 1}`)),
    sequences: rawDlgs.map((d, i) => normalizeSequence(d, `sequence-${i + 1}`)),
  };
}

export async function loadSequencesFile(url = SEQUENCES_URL): Promise<SequencesFile> {
  const resp = await fetch(url, { cache: 'no-store' });
  if (resp.status === 404) return { version: 1, participants: [], sequences: [] };
  if (!resp.ok) throw new Error(`Failed to load sequences from ${url} (HTTP ${resp.status}).`);
  return parseSequencesFile(await resp.json());
}

// ---------- Flow: links, parallel branches and validation ----------
//
// Every output may link to several nodes: they all start together (parallel branches). A node whose input gets
// several links starts when one of them arrives and no node still running (or waiting) can reach it any more: after a
// fork it waits for every branch leading to it (a bottleneck), after a Decision only one branch ever runs, so the
// first arrival starts it. An output with no link ends its branch; the sequence closes when nothing is running.

/**
 * Output slots of a node: 'next' (single-output nodes), one per choice id, or 'next' (True) and 'else' (False) for
 * 'ifVariable', with their target node ids.
 */
export function nodeOutputs(node: SequenceNodeDef): { slot: string; targets: string[] }[] {
  if (node.type === 'choice') return node.choices.map((c) => ({ slot: c.id, targets: c.next }));
  if (node.type === 'ifVariable') return [{ slot: 'next', targets: node.next }, { slot: 'else', targets: (node.elseNext ??= []) }];
  return [{ slot: 'next', targets: node.next }];
}

/** Every node id `node` can lead to (all outputs). */
export function nodeSuccessors(node: SequenceNodeDef): string[] {
  return nodeOutputs(node).flatMap((o) => o.targets);
}

/** Successor lists of a sequence by node id. */
export function successorMap(dlg: SequenceDef): Map<string, string[]> {
  return new Map(dlg.nodes.map((n) => [n.id, nodeSuccessors(n)]));
}

/** True if a path leads from `from` to `to` (`from` itself excluded unless a path comes back to it). */
export function canReach(succ: ReadonlyMap<string, string[]>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [...(succ.get(from) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const s of succ.get(id) ?? []) stack.push(s);
  }
  return false;
}

/**
 * Exclusive resources ("channels") a node uses while it runs: two nodes that may run at the same time must not
 * share one (one dialogue box: 'text'; one entity can't walk two paths: 'entity:<uid>'; later 'lighting', 'music'...).
 */
export function nodeChannels(node: SequenceNodeDef): string[] {
  if (node.type === 'line' || node.type === 'choice') return ['text'];
  if (node.type === 'move' && node.move?.entity) return [`entity:${node.move.entity}`];
  if (node.type === 'moveTo' && node.moveTo?.entity) return [`entity:${node.moveTo.entity}`];
  if (node.type === 'moveDir' && node.moveDir?.entity) return [`entity:${node.moveDir.entity}`];
  if (node.type === 'jump' && node.jump?.entity) return [`entity:${node.jump.entity}`];
  if (node.type === 'changeScene') return ['scene'];
  return [];
}

/**
 * Entity instances (uids) a sequence's nodes act on or refer to: they are held (behaviours paused, standing still)
 * from the moment it starts until it ends, so nothing walks off while the sequence is still using them.
 */
export function sequenceEntities(seq: SequenceDef): string[] {
  const out = new Set<string>();
  for (const n of seq.nodes) {
    if (n.move?.entity) out.add(n.move.entity);
    if (n.moveTo?.entity) out.add(n.moveTo.entity);
    if (n.moveTo?.target) out.add(n.moveTo.target);
    if (n.moveDir?.entity) out.add(n.moveDir.entity);
    if (n.jump?.entity) out.add(n.jump.entity);
  }
  return [...out];
}

/**
 * The nodes a sequence starts with: every node nothing links into (the first ones of the graph), all at once like
 * the targets of one output. A graph made only of loops has none, then its leftmost (then topmost) node starts.
 */
export function startNodes(seq: SequenceDef): string[] {
  const linked = new Set<string>();
  for (const n of seq.nodes) for (const id of nodeSuccessors(n)) if (id !== n.id) linked.add(id);
  const roots = seq.nodes.filter((n) => !linked.has(n.id)).map((n) => n.id);
  if (roots.length > 0 || seq.nodes.length === 0) return roots;
  const first = [...seq.nodes].sort((a, b) => a.x - b.x || a.y - b.y)[0];
  return [first.id];
}

export interface SequenceIssue {
  /** Nodes the problem is about (highlighted red, or amber for a warning); empty for sequence-wide problems. */
  nodeIds: string[];
  message: string;
  /** Doesn't stop the sequence from playing (e.g. nodes that never run); everything else does. */
  warning?: boolean;
}

/** The issues that keep the game from starting a sequence (all but warnings). */
export function blockingIssues(issues: readonly SequenceIssue[]): SequenceIssue[] {
  return issues.filter((i) => !i.warning);
}

function reachableFrom(succ: ReadonlyMap<string, string[]>, start: string): Set<string> {
  const out = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const s of succ.get(id) ?? []) stack.push(s);
  }
  return out;
}

const CHANNEL_PROBLEM: Record<string, string> = {
  text: 'can show text at the same time (there is only one dialogue box). Chain them one after the other instead of starting them from the same output.',
};

/**
 * Problems that keep a sequence from playing (the game refuses to start it). The graph can still be saved.
 *   - no start node, Move nodes without entity / destination, action nodes without a scene,
 *   - nodes that may run at the same time and share a channel (see nodeChannels): for each output linked to several
 *     nodes, the nodes reachable only from one of its branches may run alongside those reachable only from another.
 */
/** Declared variable names, to warn about undeclared ones: global, and of the sequence's scene (when known). */
export interface DeclaredVariables {
  global: ReadonlySet<string>;
  scene?: ReadonlySet<string>;
}

export function validateSequence(dlg: SequenceDef, declaredVariables?: DeclaredVariables): SequenceIssue[] {
  const issues: SequenceIssue[] = [];

  for (const n of dlg.nodes) {
    if (n.type === 'moveDir') {
      if (!n.moveDir?.entity) issues.push({ nodeIds: [n.id], message: 'Move in direction: pick the entity that walks.' });
      if (!dlg.scene) issues.push({ nodeIds: [n.id], message: 'Move in direction needs the sequence to have a scene (select the sequence → Scene).' });
    } else if (n.type === 'jump') {
      if (!n.jump?.entity) issues.push({ nodeIds: [n.id], message: 'Jump: pick the entity that jumps.' });
      if (!dlg.scene) issues.push({ nodeIds: [n.id], message: 'Jump needs the sequence to have a scene (select the sequence → Scene).' });
    } else if (n.type === 'changeScene') {
      if (!n.changeScene?.scene) issues.push({ nodeIds: [n.id], message: 'Change scene: pick the scene the player goes to.' });
    } else if (n.type === 'sound') {
      if (!/[a-zA-Z0-9\u00C0-\u024F]/.test(n.sound?.text ?? '')) issues.push({ nodeIds: [n.id], message: 'Sound: write the text to say.' });
    } else if (n.type === 'setVariable' || n.type === 'ifVariable') {
      const { scope, name } = parseVariableRef(nodeVariable(n));
      const label = n.type === 'setVariable' ? 'Set variable' : 'If variable';
      const declared = scope === 'scene' ? declaredVariables?.scene : declaredVariables?.global;
      if (!name) issues.push({ nodeIds: [n.id], message: `${label}: pick the variable.` });
      else if (!VARIABLE_NAME_RE.test(name)) issues.push({ nodeIds: [n.id], message: `${label}: a variable name may only use letters, digits, _ - and . (no spaces).` });
      else if (scope === 'scene' && !dlg.scene) {
        issues.push({ nodeIds: [n.id], message: `${label}: scene variables need the sequence to have a scene (select the sequence → Scene).` });
      } else if (declared && !declared.has(name)) {
        const where = scope === 'scene' ? `scene '${dlg.scene}'` : 'the global variables';
        issues.push({ nodeIds: [n.id], warning: true, message: `${label}: '${name}' isn't declared in ${where} (Scene editor → Inspector → Variables), so it starts at 0.` });
      }
    }
  }
  for (const n of dlg.nodes) {
    if (n.type !== 'moveTo') continue;
    const m = n.moveTo;
    if (!m?.entity) issues.push({ nodeIds: [n.id], message: 'Move to entity: pick the entity that walks.' });
    if (!m?.target) issues.push({ nodeIds: [n.id], message: 'Move to entity: pick the entity to walk up to.' });
    if (m?.entity && m.entity === m.target) issues.push({ nodeIds: [n.id], message: 'Move to entity: an entity can\'t walk up to itself.' });
    if (!dlg.scene) issues.push({ nodeIds: [n.id], message: 'Move to entity needs the sequence to have a scene (select the sequence → Scene).' });
  }
  for (const n of dlg.nodes) {
    if (n.type !== 'move') continue;
    const m = n.move;
    if (!m?.entity) issues.push({ nodeIds: [n.id], message: 'Move to tile: pick the entity to move.' });
    if (!m?.target) issues.push({ nodeIds: [n.id], message: 'Move to tile: pick the destination tile.' });
    if (!dlg.scene) issues.push({ nodeIds: [n.id], message: 'Move to tile needs the sequence to have a scene (select the sequence → Scene).' });
  }

  const succ = successorMap(dlg);
  const byId = new Map(dlg.nodes.map((n) => [n.id, n]));
  const reported = new Set<string>();
  // The start nodes run in parallel, like the targets of one output (a virtual fork before them)
  const forks: { id: string; outputs: { targets: string[] }[] }[] = [
    { id: 'start', outputs: [{ targets: startNodes(dlg) }] },
    ...dlg.nodes.map((n) => ({ id: `#${n.id}`, outputs: nodeOutputs(n) })),
  ];
  for (const fork of forks) {
    for (const out of fork.outputs) {
      const targets = [...new Set(out.targets)].filter((t) => byId.has(t));
      if (targets.length < 2) continue;
      // Nodes each branch reaches; the ones reached from several branches are after they meet again
      const reach = targets.map((t) => reachableFrom(succ, t));
      const count = new Map<string, number>();
      for (const r of reach) for (const id of r) count.set(id, (count.get(id) ?? 0) + 1);
      const exclusive = reach.map((r) => [...r].filter((id) => count.get(id) === 1));
      for (let i = 0; i < exclusive.length; i++) {
        for (let j = i + 1; j < exclusive.length; j++) {
          for (const a of exclusive[i]) {
            const ca = nodeChannels(byId.get(a)!);
            if (ca.length === 0) continue;
            for (const b of exclusive[j]) {
              const shared = nodeChannels(byId.get(b)!).find((c) => ca.includes(c));
              if (!shared) continue;
              const key = [a, b].sort().join('|') + shared;
              if (reported.has(key)) continue;
              reported.add(key);
              const what = shared.startsWith('entity:')
                ? `move the same entity (${shared.slice(7)}) at the same time. Chain the moves one after the other.`
                : CHANNEL_PROBLEM[shared] ?? `use '${shared}' at the same time.`;
              const from = fork.id === 'start' ? 'both start the sequence: nothing leads into them' : `both start from ${fork.id}`;
              issues.push({ nodeIds: [a, b], message: `#${a} and #${b} run in parallel (${from}) and ${what}` });
            }
          }
        }
      }
    }
  }
  // Loops nothing leads into never run (every node in them has an input, so none of them is a start node)
  const reached = new Set<string>();
  for (const s of startNodes(dlg)) for (const id of reachableFrom(succ, s)) reached.add(id);
  const lost = dlg.nodes.filter((n) => !reached.has(n.id)).map((n) => n.id);
  if (lost.length > 0) {
    issues.push({
      nodeIds: lost,
      warning: true,
      message: `${lost.map((id) => `#${id}`).join(', ')} never ${lost.length > 1 ? 'run' : 'runs'}: ${lost.length > 1 ? 'they only link to each other in a loop' : 'it only links to itself'} and nothing starts ${lost.length > 1 ? 'them' : 'it'}. Link into the loop from a node that runs.`,
    });
  }
  return issues;
}
