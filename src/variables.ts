// Game variables: named numbers shared by every scene and sequence (booleans are 0 / 1, counters count).
// Declared with a default value in public/data/variables.json (edited in the Scene Inspector's Variables tab, written
// by the Scene editor's Save). At runtime a GameVariables store holds the current values: Set variable / If variable
// sequence nodes and the On Die behaviour (action "Set variable") write and read it. A name nothing declared reads 0.
// The Scene editor resets the values to their defaults on Play / Reset / Stop.

export const VARIABLES_URL = '/data/variables.json';
export const VARIABLES_API = '/__api/variables';

/** Letters, digits, _ - and . (no spaces). */
export const VARIABLE_NAME_RE = /^[A-Za-z0-9_.-]+$/;

export interface VariableDef {
  name: string;
  /** Value at the start of the game. */
  value: number;
}

export interface VariablesFile {
  version: 1;
  variables: VariableDef[];
}

/**
 * Two scopes, kept apart:
 *   - global: shared by the whole game (every scene and sequence), declared in public/data/variables.json;
 *   - scene:  belong to one scene, declared in its scene file (`SceneData.variables`); they start from their defaults
 *             whenever the scene loads, and only that scene's sequences and entities see them.
 * Nodes and behaviours point at a variable with a reference string: `name` (global) or `scene:name` (scene). The
 * prefix can't clash with a name (names have no ':').
 */
export type VariableScope = 'global' | 'scene';
export const SCENE_VARIABLE_PREFIX = 'scene:';

export interface VariableRef {
  scope: VariableScope;
  name: string;
}

export function parseVariableRef(ref: string): VariableRef {
  return ref.startsWith(SCENE_VARIABLE_PREFIX)
    ? { scope: 'scene', name: ref.slice(SCENE_VARIABLE_PREFIX.length) }
    : { scope: 'global', name: ref };
}

export function variableRef(scope: VariableScope, name: string): string {
  return scope === 'scene' ? `${SCENE_VARIABLE_PREFIX}${name}` : name;
}

/** Declared variables cleaned up (valid, unique names, numeric defaults), for scene files and variables.json. */
export function normalizeVariableDefs(raw: unknown): VariableDef[] {
  const out: VariableDef[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    const name = typeof v.name === 'string' ? v.name.trim() : '';
    if (!VARIABLE_NAME_RE.test(name) || out.some((d) => d.name === name)) continue;
    const value = Number(v.value);
    out.push({ name, value: Number.isFinite(value) ? value : 0 });
  }
  return out;
}

export type VariableSetOp = 'set' | 'add';
export type VariableCompareOp = '==' | '!=' | '>' | '>=' | '<' | '<=';
export const VARIABLE_COMPARE_OPS: readonly VariableCompareOp[] = ['==', '!=', '>', '>=', '<', '<='];

export function compareVariable(current: number, op: VariableCompareOp, value: number): boolean {
  switch (op) {
    case '==': return current === value;
    case '!=': return current !== value;
    case '>': return current > value;
    case '>=': return current >= value;
    case '<': return current < value;
    case '<=': return current <= value;
  }
}

export function parseVariablesFile(raw: unknown): VariablesFile {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { version: 1, variables: normalizeVariableDefs(r.variables) };
}

/** Loads the declared variables (none when the file doesn't exist yet). */
export async function loadVariablesFile(url = VARIABLES_URL): Promise<VariablesFile> {
  const resp = await fetch(url, { cache: 'no-store' });
  if (resp.status === 404) return { version: 1, variables: [] };
  if (!resp.ok) throw new Error(`Failed to load variables from ${url} (HTTP ${resp.status}).`);
  return parseVariablesFile(await resp.json());
}

/** Dev: loads through the save API (the picked folder or the dev server), falling back to the static file. */
export async function loadVariablesForEditor(): Promise<VariableDef[]> {
  const file = await loadVariablesFile(VARIABLES_API).catch(() => loadVariablesFile().catch(() => null));
  return file?.variables ?? [];
}

export async function saveVariablesFile(defs: readonly VariableDef[]): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(VARIABLES_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, variables: defs }),
    });
    const json = await resp.json().catch(() => ({ ok: resp.ok }));
    return resp.ok && json.ok ? { ok: true } : { ok: false, error: json.error ?? `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The two stores a reference resolves against. */
export interface VariableStores {
  global: GameVariables;
  scene: GameVariables;
}

function storeOf(stores: VariableStores, ref: string): [GameVariables, string] {
  const r = parseVariableRef(ref);
  return [r.scope === 'scene' ? stores.scene : stores.global, r.name];
}

/** Current value of the variable `ref` points at (0 when never declared nor set). */
export function getVariable(stores: VariableStores, ref: string): number {
  const [store, name] = storeOf(stores, ref);
  return store.get(name);
}

/** `ref` = `value` ('set') or `ref` += `value` ('add'). */
export function applyVariable(stores: VariableStores, ref: string, op: VariableSetOp, value: number): void {
  const [store, name] = storeOf(stores, ref);
  store.apply(name, op, value);
}

/** Declared variables (with defaults) and their current values (one scope: the game's, or one scene's). */
export class GameVariables {
  /** Declared variables, in file order (edited in place by the Variables tab). */
  defs: VariableDef[] = [];
  private readonly values = new Map<string, number>();

  /** `label` only tags the debug log ('scene' for scene variables). */
  constructor(private readonly label = '') {}

  /** Replaces the declarations; values go back to the defaults. */
  setDefs(defs: readonly VariableDef[]): void {
    this.defs = defs.map((d) => ({ ...d }));
    this.reset();
  }

  /** Every value back to its default (undeclared ones are dropped). */
  reset(): void {
    this.values.clear();
    for (const d of this.defs) this.values.set(d.name, d.value);
  }

  defaultOf(name: string): number {
    return this.defs.find((d) => d.name === name)?.value ?? 0;
  }

  isDeclared(name: string): boolean {
    return this.defs.some((d) => d.name === name);
  }

  get(name: string): number {
    return this.values.get(name) ?? this.defaultOf(name);
  }

  set(name: string, value: number): void {
    this.values.set(name, value);
    if (__DEBUG__) console.info(`[Variables] ${this.label ? `${this.label}:` : ''}${name} = ${value}`);
  }

  /** `name` = `value` ('set') or `name` += `value` ('add'). */
  apply(name: string, op: VariableSetOp, value: number): void {
    if (!name) return;
    this.set(name, op === 'add' ? this.get(name) + value : value);
  }

  /** Current values (declared ones first, in file order, then any other name set at runtime). */
  entries(): [string, number][] {
    const out: [string, number][] = this.defs.map((d) => [d.name, this.get(d.name)]);
    for (const [k, v] of this.values) if (!this.isDeclared(k)) out.push([k, v]);
    return out;
  }
}
