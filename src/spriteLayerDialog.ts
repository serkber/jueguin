// Sprite editor (__DEBUG__) dialogs, with the look and key handling of the Scene editor's (src/sceneDialogs.ts): Enter
// accepts, Esc cancels, every other key stays away from the editor's shortcuts.
//   - askLayerSource (Layers' + button): create a new layer image for the selected strip (name field, the file it will
//     be shown live) or use an existing image of the catalog.
//   - askNewAnimation (New animation…): name, direction and frame count of a new strip.
import { installDialogStyle } from './sceneDialogs';

export type LayerSourceChoice = { kind: 'new'; name: string } | { kind: 'existing' };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function askLayerSource(opts: {
  /** e.g. "dig · down". */
  target: string;
  /** Strip size, px. */
  w: number;
  h: number;
  name: string;
  /** File the new layer gets for a name (shown under the field). */
  fileFor: (name: string) => string;
  /** Error message for a name, or null when it can be created (may check the disk). */
  validate: (name: string) => Promise<string | null>;
}): Promise<LayerSourceChoice | null> {
  installDialogStyle();
  const overlay = document.createElement('div');
  overlay.className = 'sd-overlay';
  overlay.innerHTML = `
    <div class="sd-window" role="dialog" aria-label="Add a layer" style="width: 380px;">
      <div class="sd-head">Add a layer to ${esc(opts.target)}</div>
      <div class="sd-body">
        <div class="sd-note">A layer is another image of this strip's size (${opts.w} × ${opts.h} px) drawn over its frames.
          While it is open, the tools paint on it only.</div>
        <label class="sd-field"><span>New layer name</span><input class="sd-name" type="text" value="${esc(opts.name)}" spellcheck="false" /></label>
        <div class="sd-note sd-file"></div>
        <div class="sd-error"></div>
      </div>
      <div class="sd-foot">
        <button class="sd-btn sd-existing" title="Pick an image of the catalog (only ${opts.w} × ${opts.h} px ones are listed)">Use existing&hellip;</button>
        <span style="flex: 1;"></span>
        <button class="sd-btn sd-cancel">Cancel</button>
        <button class="sd-btn primary sd-ok">Create new</button>
      </div>
    </div>`;
  const q = <T extends HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const elName = q<HTMLInputElement>('.sd-name');
  const elFile = q<HTMLElement>('.sd-file');
  const elError = q<HTMLElement>('.sd-error');
  const showFile = () => {
    const name = elName.value.trim();
    elFile.textContent = name ? `File: ${opts.fileFor(name)}` : '';
    elError.textContent = '';
  };
  showFile();
  elName.addEventListener('input', showFile);

  return new Promise((resolve) => {
    let busy = false;
    const finish = (result: LayerSourceChoice | null) => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      overlay.remove();
      resolve(result);
    };
    const accept = async () => {
      if (busy) return;
      const name = elName.value.trim();
      busy = true;
      const error = await opts.validate(name);
      busy = false;
      if (error) {
        elError.textContent = error;
        elName.focus();
        return;
      }
      finish({ kind: 'new', name });
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void accept();
      } else if ((e.ctrlKey || e.metaKey) && ['s', 'p', 'o'].includes(e.key.toLowerCase())) {
        e.preventDefault();
      } else if (/^F\d+$/.test(e.code) && e.code !== 'F5' && e.code !== 'F12') {
        e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    q('.sd-cancel').addEventListener('click', () => finish(null));
    q('.sd-ok').addEventListener('click', () => void accept());
    q('.sd-existing').addEventListener('click', () => finish({ kind: 'existing' }));
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) finish(null);
    });
    document.body.appendChild(overlay);
    elName.focus();
    elName.select();
  });
}

export interface NewAnimationSpec {
  name: string;
  dir: string;
  frames: number;
}

/** New animation…: asks the name, direction and frame count of a new strip (`validate` returns an error or null). */
export function askNewAnimation(opts: {
  name: string;
  dir: string;
  frames: number;
  maxFrames: number;
  /** Direction values with their labels. */
  dirs: readonly [string, string][];
  validate: (spec: NewAnimationSpec) => string | null;
}): Promise<NewAnimationSpec | null> {
  installDialogStyle();
  const overlay = document.createElement('div');
  overlay.className = 'sd-overlay';
  overlay.innerHTML = `
    <div class="sd-window" role="dialog" aria-label="New animation" style="width: 340px;">
      <div class="sd-head">New animation</div>
      <div class="sd-body">
        <div class="sd-note">Its frames go in the first free gap of the sheet that fits them (the sheet grows when none does).
          A name that already exists adds this direction to that animation.</div>
        <label class="sd-field"><span>Name</span><input class="sd-name" type="text" value="${esc(opts.name)}" spellcheck="false" /></label>
        <div style="display: flex; gap: 10px;">
          <label class="sd-field" style="flex: 1;"><span>Direction</span>
            <select class="sd-dir" style="font: inherit; color: #e4e4e7; background: #111114; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 3px; padding: 4px 5px;">
              ${opts.dirs.map(([v, label]) => `<option value="${esc(v)}"${v === opts.dir ? ' selected' : ''}>${esc(label)}</option>`).join('')}
            </select></label>
          <label class="sd-field" style="width: 90px;"><span>Frames (1..${opts.maxFrames})</span>
            <input class="sd-frames" type="number" min="1" max="${opts.maxFrames}" value="${opts.frames}" /></label>
        </div>
        <div class="sd-error"></div>
      </div>
      <div class="sd-foot">
        <span style="flex: 1;"></span>
        <button class="sd-btn sd-cancel">Cancel</button>
        <button class="sd-btn primary sd-ok">Create</button>
      </div>
    </div>`;
  const q = <T extends HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const elName = q<HTMLInputElement>('.sd-name');
  const elDir = q<HTMLSelectElement>('.sd-dir');
  const elFrames = q<HTMLInputElement>('.sd-frames');
  const elError = q<HTMLElement>('.sd-error');
  return new Promise((resolve) => {
    const finish = (result: NewAnimationSpec | null) => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      overlay.remove();
      resolve(result);
    };
    const accept = () => {
      const spec = { name: elName.value.trim(), dir: elDir.value, frames: Math.round(Number(elFrames.value)) };
      const error = !spec.name ? 'Enter a name.'
        : !(spec.frames >= 1 && spec.frames <= opts.maxFrames) ? `Frames: 1 to ${opts.maxFrames}.`
        : opts.validate(spec);
      if (error) {
        elError.textContent = error;
        return;
      }
      finish(spec);
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        accept();
      } else if ((e.ctrlKey || e.metaKey) && ['s', 'p', 'o'].includes(e.key.toLowerCase())) {
        e.preventDefault();
      } else if (/^F\d+$/.test(e.code) && e.code !== 'F5' && e.code !== 'F12') {
        e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    for (const el of [elName, elDir, elFrames]) el.addEventListener('input', () => { elError.textContent = ''; });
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
