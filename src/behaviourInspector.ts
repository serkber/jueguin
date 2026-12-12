// Behaviour parameter controls built from the schemas in src/behaviours.ts, shared by the Scene Inspector
// (Entities tab) and the Entity Editor. One card per behaviour, one slider + number field per parameter.

import { behaviourSchema, type BehaviourType } from './behaviours';
import type { EntityDef } from './entities';

const STYLE_ID = 'behaviour-inspector-style';

const CSS = `
.bh-list { display: flex; flex-direction: column; gap: 6px; }
.bh-card { border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.bh-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; color: #e4e4e7; }
.bh-head .bh-type { font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; color: #71717a; }
.bh-desc { font-size: 10.5px; color: #8a8a93; line-height: 1.35; }
.bh-row { display: grid; grid-template-columns: 84px 1fr 52px 34px; align-items: center; gap: 6px; font-size: 11px; }
.bh-row .bh-lbl { color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bh-row input[type="range"] { width: 100%; min-width: 0; margin: 0; }
.bh-row input[type="number"] {
  width: 100%; box-sizing: border-box; background: #111114; color: #e4e4e7; border: 1px solid rgba(255,255,255,0.1);
  border-radius: 3px; padding: 1px 4px; font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; font-variant-numeric: tabular-nums;
}
.bh-row .bh-unit { color: #71717a; font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; }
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

/** Cards for every behaviour of `def` (empty string when it has none). */
export function behavioursHtml(def: EntityDef): string {
  const list = def.behaviours ?? [];
  if (list.length === 0) return '';
  ensureStyles();
  const cards = list.map((b) => {
    const schema = behaviourSchema(b.type);
    const rows = schema.params.map((p) => {
      const v = b.params[p.key] ?? p.default;
      const digits = stepDigits(p.step);
      const attrs = `data-bh="${b.type}" data-bk="${p.key}" min="${p.min}" max="${p.max}" step="${p.step}"`;
      return `
        <div class="bh-row" title="${esc(p.hint ?? p.label)} (default ${p.default}${p.unit ? ` ${p.unit}` : ''})">
          <span class="bh-lbl">${esc(p.label)}</span>
          <input type="range" ${attrs} value="${v}" />
          <input type="number" ${attrs} value="${v.toFixed(digits)}" />
          <span class="bh-unit">${esc(p.unit ?? '')}</span>
        </div>`;
    }).join('');
    return `
      <div class="bh-card">
        <div class="bh-head"><span>${esc(schema.label)}</span><span class="bh-type">${b.type}</span></div>
        ${schema.params.length === 0 ? `<div class="bh-desc">${esc(schema.description)}</div>` : rows}
      </div>`;
  }).join('');
  return `<div class="bh-list">${cards}</div>`;
}

/**
 * Wires the controls rendered by behavioursHtml() inside `root`. `onChange` receives clamped values; the slider and
 * the number field of a parameter stay in sync.
 */
export function wireBehaviours(root: HTMLElement, onChange: (type: BehaviourType, key: string, value: number) => void): void {
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input[data-bh]')];
  for (const el of inputs) {
    const type = el.dataset.bh as BehaviourType;
    const key = el.dataset.bk!;
    const p = behaviourSchema(type).params.find((x) => x.key === key);
    if (!p) continue;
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
