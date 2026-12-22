// Scene editor (__DEBUG__) scene picker and its dialog, used by src/sceneSession.ts:
//   - ScenePicker: the top bar's custom scene dropdown. The button shows the open scene; the menu lists every scene
//     (click opens it) with a pencil (edit name and size) and a trash can (delete) per row, and Create New Scene at the
//     bottom, apart.
//   - askSceneSize(): modal dialog asking for a scene name and a size in tiles (Create New Scene and the pencil).
//     While it is open every key stays away from the Scene editor's shortcuts; Enter accepts, Esc cancels.

const STYLE_ID = 'scene-dialogs-style';
const CSS = `
.sp-wrap { position: relative; }
#app-topbar .sp-btn { display: flex; align-items: center; gap: 6px; max-width: 240px; }
#app-topbar .sp-btn .sp-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#app-topbar .sp-btn .sp-caret { color: #82828b; font-size: 9px; }
.sp-menu {
  position: absolute; top: calc(100% + 4px); right: 0; z-index: 50; min-width: 240px; max-height: 60vh; overflow-y: auto;
  background: #1c1c20; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 4px; padding: 4px;
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.55); font-size: 11.5px;
}
.sp-menu.hidden { display: none; }
.sp-row { display: flex; align-items: center; gap: 2px; border-radius: 3px; }
.sp-row:hover { background: #26262b; }
.sp-row.current { background: #2c2c33; }
.sp-open {
  flex: 1; min-width: 0; text-align: left; font: inherit; color: #e4e4e7; background: none; border: 0;
  padding: 5px 8px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sp-row.current .sp-open { color: #fff; font-weight: 600; }
.sp-open .sp-id { color: #6c6c75; font: 10px ui-monospace, Consolas, monospace; margin-left: 6px; font-weight: 400; }
.sp-icon {
  width: 24px; height: 22px; padding: 0; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  color: #82828b; background: none; border: 1px solid transparent; border-radius: 3px; cursor: pointer;
}
.sp-icon svg { width: 13px; height: 13px; }
.sp-icon:hover:not(:disabled) { color: #fff; background: #34343b; }
.sp-icon.danger:hover:not(:disabled) { color: #ffb4b4; background: rgba(220, 70, 70, 0.22); }
.sp-icon:disabled { opacity: 0.3; cursor: default; }
.sp-sep { height: 1px; margin: 4px 2px; background: rgba(255, 255, 255, 0.09); }
.sp-create {
  width: 100%; text-align: left; font: inherit; color: #9cc7ff; background: none; border: 0; border-radius: 3px;
  padding: 6px 8px; cursor: pointer;
}
.sp-create:hover { background: #26262b; color: #c4ddff; }

.sd-overlay {
  position: fixed; inset: 0; z-index: 70; background: rgba(6, 6, 8, 0.62);
  display: flex; align-items: center; justify-content: center;
}
.sd-window {
  width: 320px; background: #17171a; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 4px;
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.6); color: #e4e4e7;
  font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; font-variant-numeric: tabular-nums;
}
.sd-head { padding: 12px 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.09); background: #1c1c20; font-size: 13.5px; font-weight: 600; color: #fff; }
.sd-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.sd-field { display: flex; flex-direction: column; gap: 4px; }
.sd-field > span { color: #9898a2; font-size: 11px; }
.sd-field input {
  font: inherit; color: #e4e4e7; background: #111114; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 3px;
  padding: 5px 7px; outline: none; min-width: 0;
}
.sd-field input:focus { border-color: rgba(122, 180, 255, 0.6); }
.sd-size { display: flex; align-items: center; gap: 6px; }
.sd-size input { width: 0; flex: 1; font-family: ui-monospace, Consolas, monospace; }
.sd-size .sd-x { color: #6c6c75; }
.sd-note { color: #82828b; font-size: 10.5px; }
.sd-error { color: #ff9b9b; font-size: 11px; min-height: 15px; }
.sd-foot { display: flex; justify-content: flex-end; gap: 6px; padding: 10px 16px; border-top: 1px solid rgba(255, 255, 255, 0.09); }
.sd-btn {
  font: inherit; font-size: 11.5px; color: #e4e4e7; background: #1f1f23; border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 3px; padding: 4px 12px; cursor: pointer;
}
.sd-btn:hover { background: #28282d; border-color: rgba(255, 255, 255, 0.2); }
.sd-btn.primary { background: rgba(74, 185, 118, 0.24); border-color: rgba(96, 214, 142, 0.65); color: #d7ffe7; }
.sd-btn.primary:hover { background: rgba(74, 185, 118, 0.34); }
`;

/** Installs the dialog styles (`sd-overlay`, `sd-window`, `sd-field`, `sd-btn`...), also used by other editors' dialogs. */
export function installDialogStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

const ICON_PENCIL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M11.2 2.3l2.5 2.5-8 8-3.2.7.7-3.2z"/><path d="M9.6 3.9l2.5 2.5"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 4.5h11"/><path d="M6 4.5V3h4v1.5"/><path d="M4 4.5l.7 9h6.6l.7-9"/><path d="M6.7 7v4.5M9.3 7v4.5"/></svg>';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export interface SceneSizeResult {
  name: string;
  cols: number;
  rows: number;
}

/** Smallest / largest scene side in tiles. */
export const SCENE_MIN_TILES = 4;
export const SCENE_MAX_TILES = 256;

/**
 * Asks for a scene name and a size in tiles. Resolves with the values (name trimmed, size whole tiles in range), or
 * null when cancelled.
 */
export function askSceneSize(opts: {
  title: string;
  name: string;
  cols: number;
  rows: number;
  okLabel: string;
  note?: string;
}): Promise<SceneSizeResult | null> {
  installDialogStyle();
  const overlay = document.createElement('div');
  overlay.className = 'sd-overlay';
  overlay.innerHTML = `
    <div class="sd-window" role="dialog" aria-label="${esc(opts.title)}">
      <div class="sd-head">${esc(opts.title)}</div>
      <div class="sd-body">
        <label class="sd-field"><span>Name</span><input class="sd-name" type="text" value="${esc(opts.name)}" spellcheck="false" /></label>
        <div class="sd-field">
          <span>Size in tiles (columns × rows)</span>
          <div class="sd-size">
            <input class="sd-cols" type="number" min="${SCENE_MIN_TILES}" max="${SCENE_MAX_TILES}" step="1" value="${opts.cols}" aria-label="Columns" />
            <span class="sd-x">×</span>
            <input class="sd-rows" type="number" min="${SCENE_MIN_TILES}" max="${SCENE_MAX_TILES}" step="1" value="${opts.rows}" aria-label="Rows" />
          </div>
        </div>
        ${opts.note ? `<div class="sd-note">${esc(opts.note)}</div>` : ''}
        <div class="sd-error"></div>
      </div>
      <div class="sd-foot">
        <button class="sd-btn sd-cancel">Cancel</button>
        <button class="sd-btn primary sd-ok">${esc(opts.okLabel)}</button>
      </div>
    </div>`;
  const q = <T extends HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const elName = q<HTMLInputElement>('.sd-name');
  const elCols = q<HTMLInputElement>('.sd-cols');
  const elRows = q<HTMLInputElement>('.sd-rows');
  const elError = q<HTMLElement>('.sd-error');

  return new Promise((resolve) => {
    const finish = (result: SceneSizeResult | null) => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      overlay.remove();
      resolve(result);
    };
    const accept = () => {
      const name = elName.value.trim();
      const cols = Number(elCols.value);
      const rows = Number(elRows.value);
      const okSide = (n: number) => Number.isInteger(n) && n >= SCENE_MIN_TILES && n <= SCENE_MAX_TILES;
      if (!name) {
        elError.textContent = 'Enter a name.';
        elName.focus();
      } else if (!okSide(cols) || !okSide(rows)) {
        elError.textContent = `Size: whole tiles from ${SCENE_MIN_TILES} to ${SCENE_MAX_TILES}.`;
        (okSide(cols) ? elRows : elCols).focus();
      } else {
        finish({ name, cols, rows });
      }
    };
    // Keep every key away from the Scene editor while the dialog is open (Del, Ctrl+Z, F1...); typing still works
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        accept();
      } else if ((e.ctrlKey || e.metaKey) && ['s', 'p'].includes(e.key.toLowerCase())) {
        e.preventDefault();
      } else if (/^F\d+$/.test(e.code) && e.code !== 'F5' && e.code !== 'F12') {
        e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    q('.sd-cancel').addEventListener('click', () => finish(null));
    q('.sd-ok').addEventListener('click', accept);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) finish(null);
    });
    document.body.appendChild(overlay);
    elName.focus();
    elName.select();
  });
}

export interface ScenePickerEntry {
  id: string;
  name: string;
  /** Has unsaved changes (shown with ` *`). */
  unsaved: boolean;
}

export interface ScenePickerHooks {
  open(id: string): void;
  edit(id: string): void;
  remove(id: string): void;
  create(): void;
}

/** The top bar's scene dropdown (see the file comment). */
export class ScenePicker {
  readonly el: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private entries: ScenePickerEntry[] = [];
  private current = '';
  private disabled = false;

  constructor(private readonly hooks: ScenePickerHooks, signal: AbortSignal) {
    installDialogStyle();
    this.el = document.createElement('div');
    this.el.className = 'sp-wrap';
    this.el.innerHTML = `
      <button class="tb-btn sp-btn" title="Open, edit, delete or create scenes"><span class="sp-name"></span><span class="sp-caret">&#9660;</span></button>
      <div class="sp-menu hidden" role="menu"></div>`;
    this.button = this.el.querySelector('.sp-btn')!;
    this.menu = this.el.querySelector('.sp-menu')!;
    // Buttons shouldn't keep keyboard focus (Space would press them again while playing)
    this.el.addEventListener('mousedown', (e) => e.preventDefault());
    this.button.addEventListener('click', () => this.toggle());
    this.menu.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!target) return;
      const id = target.closest<HTMLElement>('[data-id]')?.dataset.id ?? '';
      this.close();
      const act = target.dataset.act;
      if (act === 'open') {
        if (id !== this.current) this.hooks.open(id);
      } else if (act === 'edit') this.hooks.edit(id);
      else if (act === 'delete') this.hooks.remove(id);
      else if (act === 'create') this.hooks.create();
    });
    window.addEventListener('mousedown', (e) => {
      if (!this.el.contains(e.target as Node)) this.close();
    }, { signal });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        e.stopPropagation();
        this.close();
      }
    }, { capture: true, signal });
  }

  get isOpen(): boolean {
    return !this.menu.classList.contains('hidden');
  }

  /** Scenes to list and the open one (also refreshes the menu if it is open). */
  set(entries: ScenePickerEntry[], current: string): void {
    this.entries = entries;
    this.current = current;
    const cur = entries.find((e) => e.id === current);
    const label = `${cur?.name ?? current}${cur?.unsaved ? ' *' : ''}`;
    const nameEl = this.button.querySelector<HTMLElement>('.sp-name')!;
    if (nameEl.textContent !== label) nameEl.textContent = label;
    if (this.isOpen) this.render();
  }

  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    this.button.disabled = disabled;
    if (disabled) this.close();
  }

  close(): void {
    this.menu.classList.add('hidden');
  }

  private toggle(): void {
    if (this.isOpen || this.disabled) {
      this.close();
      return;
    }
    this.render();
    this.menu.classList.remove('hidden');
  }

  private render(): void {
    const single = this.entries.length < 2;
    this.menu.innerHTML = this.entries.map((e) => `
      <div class="sp-row${e.id === this.current ? ' current' : ''}" data-id="${esc(e.id)}">
        <button class="sp-open" data-act="open" title="Open ${esc(e.name)}">${esc(e.name)}${e.unsaved ? ' *' : ''}<span class="sp-id">${esc(e.id)}</span></button>
        <button class="sp-icon" data-act="edit" title="Edit name and size">${ICON_PENCIL}</button>
        <button class="sp-icon danger" data-act="delete" title="${single ? "The last scene can't be deleted" : 'Delete scene (asks first)'}"${single ? ' disabled' : ''}>${ICON_TRASH}</button>
      </div>`).join('') + `
      <div class="sp-sep"></div>
      <button class="sp-create" data-act="create">+ Create New Scene</button>`;
  }
}
