// __DEBUG__ Scene Inspector "Variables" tab, with one sub-tab per scope (src/variables.ts), each a VariablesInspector:
//   - "Scene": declared in the open scene's file; only this scene's sequences and entities use them, and
//     they start from their defaults whenever the scene loads. Part of the scene (undo, Save, Discard).
//   - "Global": shared by the whole game, declared in public/data/variables.json (undo, Save and Discard
//     like base entities, see src/sceneSession.ts).
// Edit mode: add / rename / remove variables and edit the defaults. While playing: each variable's current value next
// to its default, live, plus any undeclared name a sequence or On Die set at runtime.

import type { VillageLevel } from './level';
import { VARIABLE_NAME_RE, type GameVariables } from './variables';

export interface VariablesInspectorHooks {
  onEdited: () => void;
  isEditing: () => boolean;
}

export type VariablesTabScope = 'scene' | 'global';
type Scope = VariablesTabScope;

const STYLE_ID = 'variables-inspector-style';
const CSS = `
.var-subtabs { display: flex; margin: 0 0 8px; border: 1px solid var(--line-input, rgba(255,255,255,0.12)); border-radius: 3px; overflow: hidden; }
.var-subtabs .dbg-btn { flex: 1; border: 0; border-radius: 0; }
.var-subtabs .dbg-btn + .dbg-btn { border-left: 1px solid var(--line-input, rgba(255,255,255,0.12)); }
.var-table { display: flex; flex-direction: column; gap: 3px; }
.var-row { display: grid; grid-template-columns: 1fr 64px 52px 20px; align-items: center; gap: 6px; font-size: 11px; }
.var-row.var-head { color: #71717a; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
.var-row input {
  width: 100%; min-width: 0; box-sizing: border-box; background: #111114; color: #e4e4e7;
  border: 1px solid rgba(255,255,255,0.1); border-radius: 3px; padding: 2px 5px;
  font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; font-variant-numeric: tabular-nums;
}
.var-row input.bad { border-color: #ef6b6b; }
.var-row input:disabled { opacity: 0.75; }
.var-row .var-now { font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; text-align: right; color: #71717a; }
.var-row .var-now.changed { color: #b8f5c4; }
.var-row .var-name-ro { font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; color: #a1a1aa; font-style: italic; overflow: hidden; text-overflow: ellipsis; }
.var-del { background: none; border: none; color: #71717a; cursor: pointer; font-size: 13px; line-height: 1; padding: 0; }
.var-del:hover { color: #f87171; }
.var-del:disabled { visibility: hidden; }
.var-err { font-size: 10.5px; color: #ef6b6b; }
.var-note { font-size: 10.5px; color: #8a8a93; line-height: 1.4; }
.var-empty { font-size: 10.5px; color: #71717a; font-style: italic; }
`;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Why `defs` can't be saved ('' when they can): an empty, invalid or repeated name. */
function defsProblem(defs: readonly { name: string }[]): string {
  const seen = new Set<string>();
  for (const d of defs) {
    if (!d.name) return 'a variable has no name';
    if (!VARIABLE_NAME_RE.test(d.name)) return `'${d.name}': letters, digits, _ - and . only`;
    if (seen.has(d.name)) return `'${d.name}' is declared twice`;
    seen.add(d.name);
  }
  return '';
}

function badNames(defs: readonly { name: string }[]): Set<number> {
  const out = new Set<number>();
  defs.forEach((d, i) => {
    if (!d.name || !VARIABLE_NAME_RE.test(d.name) || defs.findIndex((x) => x.name === d.name) !== i) out.add(i);
  });
  return out;
}

export class VariablesInspector {
  private wasEditing: boolean | null = null;
  private timer = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly level: VillageLevel,
    private readonly scope: Scope,
    private readonly hooks: VariablesInspectorHooks,
    signal?: AbortSignal,
  ) {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS;
      document.head.appendChild(el);
    }
    // Live values while playing; a full rebuild when the mode changes (Play / Stop)
    this.timer = window.setInterval(() => this.tick(), 200);
    signal?.addEventListener('abort', () => window.clearInterval(this.timer));
    this.refresh();
  }

  private store(scope: Scope): GameVariables {
    return scope === 'scene' ? this.level.sceneVariables : this.level.variables;
  }

  /** Why this tab's variables can't be saved ('' when they can). */
  problem(): string {
    const p = defsProblem(this.store(this.scope).defs);
    if (!p) return '';
    return this.scope === 'scene' ? `scene variable ${p} (Variables → Scene).` : `global variable ${p} (Variables → Global).`;
  }

  /** Rebuilds the tab (after undo / redo, a scene load or Discard). */
  refresh(): void {
    const editing = this.hooks.isEditing();
    this.wasEditing = editing;
    const sceneName = this.level.sceneName || this.level.sceneId;
    this.root.innerHTML = `
      ${this.scope === 'scene'
        ? this.sectionHtml('scene', `Scene Variables · ${esc(sceneName)}`, editing,
          `Only this scene's sequences and entities see them (<span class="mono">scene:name</span>). They start from their
           defaults whenever the scene loads; saved in the scene file.`)
        : this.sectionHtml('global', 'Global Variables', editing,
          `Shared by the whole game: every scene and sequence. Saved in <span class="mono">variables.json</span>.`)}
      <div class="dbg-sec">
        <div class="var-note">
          Named numbers: 1 / 0 for yes / no, or a counter. Sequences read them with <b>If variable</b> and change
          them with <b>Set variable</b>; the <b>On Die</b> behaviour can set one too.
          ${editing ? 'Play shows their live values here.' : 'Values go back to the defaults on Reset / Stop.'}
        </div>
      </div>`;
    this.wire(this.scope);
  }

  private sectionHtml(scope: Scope, title: string, editing: boolean, note: string): string {
    const vars = this.store(scope);
    const bad = badNames(vars.defs);
    const rows = vars.defs.map((d, i) => `
        <div class="var-row" data-scope="${scope}" data-i="${i}">
          <input type="text" data-var-name value="${esc(d.name)}" placeholder="name" spellcheck="false" class="${bad.has(i) ? 'bad' : ''}" ${editing ? '' : 'disabled'} />
          <input type="number" data-var-value step="1" value="${d.value}" ${editing ? '' : 'disabled'} title="Default value" />
          <span class="var-now" data-now-scope="${scope}" data-var-now="${esc(d.name)}">${editing ? '' : String(vars.get(d.name))}</span>
          <button class="var-del" data-var-del title="Remove ${esc(d.name)}" ${editing ? '' : 'disabled'}>&times;</button>
        </div>`).join('');
    const extra = editing ? [] : vars.entries().filter(([k]) => !vars.isDeclared(k));
    const extraRows = extra.map(([k, v]) => `
        <div class="var-row" title="Set at runtime but not declared here (its default is 0)">
          <span class="var-name-ro">${esc(k)}</span><span class="var-now">0</span>
          <span class="var-now changed" data-now-scope="${scope}" data-var-now="${esc(k)}">${v}</span><span></span>
        </div>`).join('');
    const err = defsProblem(vars.defs);
    return `
      <div class="dbg-sec">
        <div class="sec-title"><span>${title}</span>${editing ? `<button class="dbg-btn mini" data-var-add="${scope}">+ Add</button>` : ''}</div>
        <div class="var-table">
          ${rows || extraRows ? `<div class="var-row var-head"><span>Name</span><span>Default</span><span style="text-align:right">${editing ? '' : 'Now'}</span><span></span></div>` : ''}
          ${rows || (extraRows ? '' : '<div class="var-empty">None yet.</div>')}
          ${extraRows}
        </div>
        ${err ? `<div class="var-err">${esc(err)}</div>` : ''}
        <div class="var-note">${note}</div>
      </div>`;
  }

  private wire(scope: Scope): void {
    const vars = this.store(scope);
    this.root.querySelector(`[data-var-add="${scope}"]`)?.addEventListener('click', () => {
      let n = vars.defs.length + 1;
      while (vars.defs.some((d) => d.name === `variable${n}`)) n++;
      vars.defs.push({ name: `variable${n}`, value: 0 });
      vars.reset();
      this.hooks.onEdited();
      this.refresh();
      const inputs = this.root.querySelectorAll<HTMLInputElement>(`.var-row[data-scope="${scope}"] input[data-var-name]`);
      const last = inputs[inputs.length - 1];
      last?.focus();
      last?.select();
    });
    this.root.querySelectorAll<HTMLElement>(`.var-row[data-scope="${scope}"]`).forEach((row) => {
      const d = vars.defs[Number(row.dataset.i)];
      if (!d) return;
      const name = row.querySelector<HTMLInputElement>('input[data-var-name]')!;
      name.addEventListener('input', () => {
        d.name = name.value.trim();
        vars.reset();
        this.hooks.onEdited();
        this.syncErrors(scope);
      });
      // Re-render once the name is settled (error text, live value cells keyed by name)
      name.addEventListener('change', () => this.refresh());
      const value = row.querySelector<HTMLInputElement>('input[data-var-value]')!;
      value.addEventListener('input', () => {
        const v = Number(value.value);
        if (value.value === '' || !Number.isFinite(v)) return;
        d.value = v;
        vars.reset();
        this.hooks.onEdited();
      });
      row.querySelector('[data-var-del]')?.addEventListener('click', () => {
        vars.defs.splice(vars.defs.indexOf(d), 1);
        vars.reset();
        this.hooks.onEdited();
        this.refresh();
      });
    });
  }

  /** Marks bad names without rebuilding (keeps the focus in the field being typed in). */
  private syncErrors(scope: Scope): void {
    const bad = badNames(this.store(scope).defs);
    this.root.querySelectorAll<HTMLElement>(`.var-row[data-scope="${scope}"]`).forEach((row) => {
      row.querySelector('input[data-var-name]')?.classList.toggle('bad', bad.has(Number(row.dataset.i)));
    });
  }

  private tick(): void {
    if (!this.root.isConnected) return;
    const editing = this.hooks.isEditing();
    if (editing !== this.wasEditing) {
      this.refresh();
      return;
    }
    if (editing) return;
    for (const scope of [this.scope]) {
      const vars = this.store(scope);
      const cells = [...this.root.querySelectorAll<HTMLElement>(`[data-now-scope="${scope}"]`)];
      // A name set at runtime that isn't listed yet: rebuild to add its row
      const shown = new Set(cells.map((e) => e.dataset.varNow ?? ''));
      if (vars.entries().some(([k]) => !shown.has(k))) {
        this.refresh();
        return;
      }
      for (const cell of cells) {
        const k = cell.dataset.varNow ?? '';
        const v = vars.get(k);
        const txt = String(v);
        if (cell.textContent !== txt) cell.textContent = txt;
        cell.classList.toggle('changed', v !== vars.defaultOf(k) || !vars.isDeclared(k));
      }
    }
  }
}
