// Dialogue data model and normalization (public/data/dialogues.json), authored in the Dialogue editor (dialogues.html).
// Runtime rendering in-game will consume these definitions later.

import { TEXT_STYLE_ID_RE } from './textStyles';

export const DIALOGUES_URL = '/data/dialogues.json';
export const DEFAULT_DIALOGUE_TEXT_STYLE = 'dialogue';

export interface DialogueParticipantDef {
  id: string;
  name: string;
  /** Public URL to portrait image (e.g. '/library/ninja-actors/Character/Villager/Faceset.png'), or ''. */
  portrait: string;
}

/**
 * Extensible node type registry. Adding new node kinds in the future (e.g. 'condition', 'event', 'setFlag')
 * only requires adding a spec to `DIALOGUE_NODE_SPECS`.
 */
/**
 * A node output left unconnected ends the dialogue: there is no separate 'exit' node type.
 * Older files' 'exit' nodes are dropped on load and links to them become empty outputs.
 */
export type DialogueNodeType = 'line' | 'choice';

export interface DialogueNodeTypeSpec {
  type: DialogueNodeType;
  label: string;
  description: string;
  badge: string;
}

export const DIALOGUE_NODE_SPECS: readonly DialogueNodeTypeSpec[] = [
  { type: 'line', label: 'Dialogue', description: 'Spoken line with participant & text style', badge: 'LINE' },
  { type: 'choice', label: 'Decision', description: 'Branching player / dialogue decisions (N outputs)', badge: 'CHOICE' },
];

const NODE_TYPE_SET = new Set<string>(DIALOGUE_NODE_SPECS.map((s) => s.type));

export interface DialogueChoiceItem {
  id: string;
  text: string;
  /** Target node id in the same dialogue, or null if unconnected (picking it ends the dialogue). */
  next: string | null;
}

export interface DialogueNodeDef {
  id: string;
  type: DialogueNodeType;
  /** Node position in graph canvas coordinates (px). */
  x: number;
  y: number;
  /** Participant id ('line' and optionally 'choice'), or '' if unassigned. */
  speakerId: string;
  /** Spoken line ('line') or optional prompt ('choice'). */
  text: string;
  /** TextStyleDef id from public/data/textStyles.json (defaults to 'dialogue'). */
  textStyle: string;
  /** Target node id for single-output nodes ('line'), or null (ends the dialogue). */
  next: string | null;
  /** Decision branches for 'choice' nodes (one output socket per item). */
  choices: DialogueChoiceItem[];
}

export interface DialogueDef {
  id: string;
  name: string;
  notes: string;
  /** Explicitly pinned participant ids on this dialogue (union with speakers used in `nodes`). */
  participants: string[];
  /** Entry node id where execution starts, or null when empty. */
  entryNodeId: string | null;
  nodes: DialogueNodeDef[];
}

export interface DialoguesFile {
  version: 1;
  participants: DialogueParticipantDef[];
  dialogues: DialogueDef[];
}

export function createDialogueNode(type: DialogueNodeType, id: string, x: number, y: number): DialogueNodeDef {
  return {
    id,
    type,
    x: Math.round(x),
    y: Math.round(y),
    speakerId: '',
    text: '',
    textStyle: DEFAULT_DIALOGUE_TEXT_STYLE,
    next: null,
    choices: type === 'choice'
      ? [
          { id: 'c1', text: 'Option 1', next: null },
          { id: 'c2', text: 'Option 2', next: null },
        ]
      : [],
  };
}

export function createDefaultDialogue(id: string, name: string): DialogueDef {
  const firstNode = createDialogueNode('line', 'n1', 80, 120);
  return {
    id,
    name,
    notes: '',
    participants: [],
    entryNodeId: firstNode.id,
    nodes: [firstNode],
  };
}

export function createDefaultParticipant(id: string, name: string): DialogueParticipantDef {
  return { id, name, portrait: '' };
}

/** Returns unique participant IDs active in `dialogue` (used by any node OR pinned in `dialogue.participants`). */
export function getDialogueCastIds(dialogue: DialogueDef, validIds?: Set<string>): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    if (validIds && !validIds.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of dialogue.participants) push(id);
  for (const n of dialogue.nodes) {
    if (n.speakerId) push(n.speakerId);
  }
  return ordered;
}

// ---------- Normalization ----------

const asObj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function normalizeParticipant(raw: unknown, fallbackId: string): DialogueParticipantDef {
  const r = asObj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  return {
    id,
    name: str(r.name, id),
    portrait: str(r.portrait, ''),
  };
}

export function normalizeDialogueNode(raw: unknown, fallbackId: string): DialogueNodeDef {
  const r = asObj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  const type: DialogueNodeType = typeof r.type === 'string' && NODE_TYPE_SET.has(r.type)
    ? (r.type as DialogueNodeType)
    : 'line';
  const rawChoices = Array.isArray(r.choices) ? r.choices : [];
  const choices: DialogueChoiceItem[] = rawChoices.map((c, idx) => {
    const co = asObj(c);
    const cid = typeof co.id === 'string' && TEXT_STYLE_ID_RE.test(co.id) ? co.id : `c${idx + 1}`;
    const next = typeof co.next === 'string' && co.next ? co.next : null;
    return { id: cid, text: str(co.text, `Option ${idx + 1}`), next };
  });
  if (type === 'choice' && choices.length === 0) {
    choices.push({ id: 'c1', text: 'Option 1', next: null });
  }
  return {
    id,
    type,
    x: Math.round(num(r.x, 80)),
    y: Math.round(num(r.y, 120)),
    speakerId: str(r.speakerId, ''),
    text: str(r.text, ''),
    textStyle: str(r.textStyle, DEFAULT_DIALOGUE_TEXT_STYLE) || DEFAULT_DIALOGUE_TEXT_STYLE,
    next: typeof r.next === 'string' && r.next ? r.next : null,
    choices: type === 'choice' ? choices : [],
  };
}

export function normalizeDialogue(raw: unknown, fallbackId: string): DialogueDef {
  const r = asObj(raw);
  const id = typeof r.id === 'string' && TEXT_STYLE_ID_RE.test(r.id) ? r.id : fallbackId;
  // Legacy 'exit' nodes are dropped: links to them are cleaned below and become empty (ending) outputs
  const rawNodes = (Array.isArray(r.nodes) ? r.nodes : []).filter((n) => asObj(n).type !== 'exit');
  const nodes = rawNodes.map((n, i) => normalizeDialogueNode(n, `n${i + 1}`));
  const nodeIds = new Set(nodes.map((n) => n.id));

  // Clean dangling node references
  for (const n of nodes) {
    if (n.next && !nodeIds.has(n.next)) n.next = null;
    for (const c of n.choices) {
      if (c.next && !nodeIds.has(c.next)) c.next = null;
    }
  }

  const rawEntry = typeof r.entryNodeId === 'string' && nodeIds.has(r.entryNodeId) ? r.entryNodeId : null;
  const entryNodeId = rawEntry ?? nodes[0]?.id ?? null;

  const rawParts = Array.isArray(r.participants) ? r.participants : [];
  const participants = [...new Set(rawParts.filter((p): p is string => typeof p === 'string' && p.length > 0))];

  return {
    id,
    name: str(r.name, id),
    notes: str(r.notes, ''),
    participants,
    entryNodeId,
    nodes,
  };
}

export function parseDialoguesFile(raw: unknown): DialoguesFile {
  const r = asObj(raw);
  const rawParts = Array.isArray(r.participants) ? r.participants : [];
  const rawDlgs = Array.isArray(r.dialogues) ? r.dialogues : [];
  return {
    version: 1,
    participants: rawParts.map((p, i) => normalizeParticipant(p, `participant-${i + 1}`)),
    dialogues: rawDlgs.map((d, i) => normalizeDialogue(d, `dialogue-${i + 1}`)),
  };
}

export async function loadDialoguesFile(url = DIALOGUES_URL): Promise<DialoguesFile> {
  const resp = await fetch(url, { cache: 'no-store' });
  if (resp.status === 404) return { version: 1, participants: [], dialogues: [] };
  if (!resp.ok) throw new Error(`Failed to load dialogues from ${url} (HTTP ${resp.status}).`);
  return parseDialoguesFile(await resp.json());
}
