// Behaviour parameter controls built from the schemas in src/behaviours.ts, shared by the Scene Inspector's
// instance and base entity views. One card per behaviour (× removes it), one slider + number field per
// parameter, and an "+ Add behaviour" picker with the types the entity doesn't have yet.

import { variableRef, type GameVariables } from './variables';
import {
  BEHAVIOUR_TYPES,
  behaviourSchema,
  isSequenceParam,
  isEntityParam,
  isChoiceParam,
  isStringRefParam,
  isVariableParam,
  isSceneParam,
  type BehaviourParamDef,
  type BehaviourParamValue,
  type BehaviourType,
} from './behaviours';
import type { EntityDef } from './entities';

const STYLE_ID = 'behaviour-inspector-style';

const CSS = `
.bh-list { display: flex; flex-direction: column; gap: 6px; }
.bh-card { border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.bh-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; color: #e4e4e7; }
.bh-head .bh-type { font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; color: #71717a; margin-left: auto; }
.bh-del { background: none; border: none; color: #71717a; cursor: pointer; font-size: 13px; line-height: 1; padding: 0 2px; }
.bh-del:hover { color: #f87171; }
.bh-add { width: 100%; background: #111114; color: #a1a1aa; border: 1px dashed rgba(255,255,255,0.14); border-radius: 4px; padding: 3px 4px; font-size: 11px; cursor: pointer; }
.bh-empty { font-size: 11px; color: #71717a; }
.bh-desc { font-size: 10.5px; color: #8a8a93; line-height: 1.35; }
.bh-row { display: grid; grid-template-columns: 84px 1fr 52px 34px; align-items: center; gap: 6px; font-size: 11px; }
.bh-row .bh-lbl { color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bh-row input[type="range"] { width: 100%; min-width: 0; margin: 0; }
.bh-row input[type="number"] {
  width: 100%; box-sizing: border-box; background: #111114; color: #e4e4e7; border: 1px solid rgba(255,255,255,0.1);
  border-radius: 3px; padding: 1px 4px; font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; font-variant-numeric: tabular-nums;
}
.bh-row.bh-row-sel { grid-template-columns: 84px 1fr; }
.bh-row select { width: 100%; min-width: 0; background: #111114; color: #e4e4e7; border: 1px solid rgba(255,255,255,0.1); border-radius: 3px; font-size: 11px; }
.bh-row .bh-unit { color: #71717a; font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; }
.bh-row.bh-hidden { display: none; }
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Decimal places that show a value at `step` resolution. */
function stepDigits(step: number): number {
  if (step >= 1) return 0;
  return Math.min(4, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}

/** Entity offered in entity-reference parameters (e.g. Seek Player's "When crushed"). */
export interface EntityOption {
  id: string;
  name: string;
}

/**
 * Variables a behaviour can point at: the open scene's (`scene:name`, listed first) and the global ones (`name`).
 * The option's name is shown alone, so the scene ones get a "(scene)" tag.
 */
export function variableOptions(level: { sceneVariables: GameVariables; variables: GameVariables }): EntityOption[] {
  return [
    ...level.sceneVariables.defs.map((v) => ({ id: variableRef('scene', v.name), name: `${v.name} (scene)` })),
    ...level.variables.defs.map((v) => ({ id: v.name, name: `${v.name} (global)` })),
  ];
}

/** Scenes offered in scene-reference parameters (Scene Exit); set once from the scene index by the page. */
let sceneOptions: EntityOption[] = [];

export function setBehaviourSceneOptions(list: readonly EntityOption[]): void {
  sceneOptions = [...list];
}

/** Row attributes of a parameter shown only for one value of a choice (hidden now when it doesn't match). */
function showIfAttrs(type: string, p: BehaviourParamDef, params: Record<string, BehaviourParamValue>): string {
  if (!p.showIf) return '';
  const on = String(params[p.showIf.key] ?? '') === p.showIf.value;
  return ` data-show-bh="${type}" data-show-key="${esc(p.showIf.key)}" data-show-val="${esc(p.showIf.value)}"${on ? '' : ' data-hidden'}`;
}

/** Cards for every behaviour of `def`, plus the "+ Add behaviour" picker. */
export function behavioursHtml(
  def: EntityDef,
  entities: readonly EntityOption[] = [],
  sequences: readonly EntityOption[] = [],
  variables: readonly EntityOption[] = [],
): string {
  const list = def.behaviours ?? [];
  ensureStyles();
  const cards = list.map((b) => {
    const schema = behaviourSchema(b.type);
    const rows = schema.params.map((p) => {
      const show = showIfAttrs(b.type, p, b.params);
      const hidden = show.includes('data-hidden') ? ' bh-hidden' : '';
      if (isChoiceParam(p)) {
        const cur = String(b.params[p.key] ?? p.default);
        const opts = p.options.map((o) => `<option value="${esc(o.value)}"${o.value === cur ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
        return `
        <div class="bh-row bh-row-sel${hidden}" title="${esc(p.hint ?? p.label)}"${show}>
          <span class="bh-lbl">${esc(p.label)}</span>
          <select data-bh="${b.type}" data-bk="${p.key}" data-choice>${opts}</select>
        </div>`;
      }
      if (isEntityParam(p) || isSequenceParam(p) || isVariableParam(p) || isSceneParam(p)) {
        const pool = isSequenceParam(p) ? sequences : isVariableParam(p) ? variables : isSceneParam(p) ? sceneOptions : entities;
        const cur = String(b.params[p.key] ?? p.default);
        const known = cur === '' || pool.some((e) => e.id === cur);
        const label = (e: EntityOption) => (isVariableParam(p) || e.name === e.id ? esc(e.name) : `${esc(e.name)} (${esc(e.id)})`);
        const opts = [
          `<option value=""${cur === '' ? ' selected' : ''}>(none)</option>`,
          ...pool.map((e) => `<option value="${esc(e.id)}"${e.id === cur ? ' selected' : ''}>${label(e)}</option>`),
          ...(known ? [] : [`<option value="${esc(cur)}" selected>${esc(cur)} (missing)</option>`]),
        ].join('');
        return `
        <div class="bh-row bh-row-sel${hidden}" title="${esc(p.hint ?? p.label)}"${show}>
          <span class="bh-lbl">${esc(p.label)}</span>
          <select data-bh="${b.type}" data-bk="${p.key}">${opts}</select>
        </div>`;
      }
      const raw = Number(b.params[p.key]);
      const v = Number.isFinite(raw) ? raw : p.default;
      const digits = stepDigits(p.step);
      const attrs = `data-bh="${b.type}" data-bk="${p.key}" min="${p.min}" max="${p.max}" step="${p.step}"`;
      return `
        <div class="bh-row${hidden}" title="${esc(p.hint ?? p.label)} (default ${p.default}${p.unit ? ` ${p.unit}` : ''})"${show}>
          <span class="bh-lbl">${esc(p.label)}</span>
          <input type="range" ${attrs} value="${v}" />
          <input type="number" ${attrs} value="${v.toFixed(digits)}" />
          <span class="bh-unit">${esc(p.unit ?? '')}</span>
        </div>`;
    }).join('');
    return `
      <div class="bh-card">
        <div class="bh-head" title="${esc(schema.description)}">
          <span>${esc(schema.label)}</span><span class="bh-type">${b.type}</span>
          <button class="bh-del" data-bh-del="${b.type}" title="Remove ${esc(schema.label)}">&times;</button>
        </div>
        ${schema.params.length === 0 ? `<div class="bh-desc">${esc(schema.description)}</div>` : rows}
      </div>`;
  }).join('');
  const missing = (Object.keys(BEHAVIOUR_TYPES) as BehaviourType[]).filter((t) => !list.some((b) => b.type === t));
  const add = missing.length === 0 ? '' : `
      <select class="bh-add" data-bh-add title="Add a behaviour to this entity">
        <option value="" selected>+ Add behaviour&hellip;</option>
        ${missing.map((t) => `<option value="${t}" title="${esc(behaviourSchema(t).description)}">${esc(behaviourSchema(t).label)}</option>`).join('')}
      </select>`;
  const empty = list.length === 0 ? '<div class="bh-empty">No behaviours.</div>' : '';
  return `<div class="bh-list">${empty}${cards}${add}</div>`;
}

export interface BehaviourEditHandlers {
  /** A parameter changed: clamped number, or an entity id for entity references. */
  onChange: (type: BehaviourType, key: string, value: BehaviourParamValue) => void;
  /** "+ Add behaviour" picked `type` (the caller adds it with default parameters and re-renders). */
  onAdd: (type: BehaviourType) => void;
  /** × on a card (the caller removes it and re-renders). */
  onRemove: (type: BehaviourType) => void;
}

/** Wires the controls rendered by behavioursHtml() inside `root` (slider and number field stay in sync). */
export function wireBehaviours(root: HTMLElement, handlers: BehaviourEditHandlers): void {
  const { onChange } = handlers;
  for (const el of root.querySelectorAll<HTMLButtonElement>('button[data-bh-del]')) {
    el.addEventListener('click', () => handlers.onRemove(el.dataset.bhDel as BehaviourType));
  }
  const add = root.querySelector<HTMLSelectElement>('select[data-bh-add]');
  add?.addEventListener('change', () => {
    if (add.value) handlers.onAdd(add.value as BehaviourType);
  });
  for (const el of root.querySelectorAll<HTMLSelectElement>('select[data-bh]')) {
    el.addEventListener('change', () => {
      // A choice shows / hides the rows that depend on it right away (the caller may not re-render)
      if (el.dataset.choice !== undefined) {
        root.querySelectorAll<HTMLElement>(`[data-show-bh="${el.dataset.bh}"][data-show-key="${el.dataset.bk}"]`).forEach((row) => {
          row.classList.toggle('bh-hidden', row.dataset.showVal !== el.value);
        });
      }
      onChange(el.dataset.bh as BehaviourType, el.dataset.bk!, el.value);
    });
  }
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input[data-bh]')];
  for (const el of inputs) {
    const type = el.dataset.bh as BehaviourType;
    const key = el.dataset.bk!;
    const p = behaviourSchema(type).params.find((x) => x.key === key);
    if (!p || isStringRefParam(p)) continue;
    const digits = stepDigits(p.step);
    const apply = (commit: boolean) => {
      const n = Number(el.value);
      if (!Number.isFinite(n)) return;
      const v = Math.max(p.min, Math.min(p.max, n));
      for (const other of inputs) {
        if (other === el || other.dataset.bh !== type || other.dataset.bk !== key) continue;
        other.value = other.type === 'number' ? v.toFixed(digits) : String(v);
      }
      if (commit && el.type === 'number') el.value = v.toFixed(digits);
      onChange(type, key, v);
    };
    if (el.type === 'range') el.addEventListener('input', () => apply(false));
    else el.addEventListener('change', () => apply(true));
  }
}
