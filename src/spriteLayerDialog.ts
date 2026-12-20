// Sprite editor (__DEBUG__) add-layer dialog (Layers' + button): asks whether to create a new layer image for the selected strip
// (name field, the file it will be shown live) or to use an existing image of the catalog. Same look and key handling
// as the Scene editor's dialogs (src/sceneDialogs.ts): Enter creates, Esc cancels, every other key stays away from the
// editor's shortcuts.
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
    <div class="sd-window" role="dialog" aria-label="Draw on top" style="width: 380px;">
      <div class="sd-head">Draw on top of ${esc(opts.target)}</div>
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
