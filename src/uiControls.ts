// Shared look of the editors' form controls (sliders and fields), so every tool page and Inspector matches.
// Imported by src/projectBoot.ts (first import of every page); __DEBUG__ only, production game builds have no editors.
//
// Sliders are drawn by hand (appearance: none): a thin track whose left part, up to the thumb, is filled blue
// through the `--fill` custom property. `--fill` follows the value: user input, `.value = ...` from code
// (the setter is wrapped), and sliders added to the page later or whose min / max / value attributes change.
// Every slider can also be typed into: one without a number field of its own gets one (`attachNumberBox`).

const STYLE_ID = 'ui-controls-style';

const CSS = `
input[type="range"] {
  -webkit-appearance: none; appearance: none; background: transparent;
  height: 12px; margin: 0; padding: 0; min-width: 0; cursor: pointer; --fill: 0%;
}
input[type="range"]:focus { outline: none; }
input[type="range"]::-webkit-slider-runnable-track {
  height: 3px; border-radius: 2px;
  background: linear-gradient(to right, #3b82f6 0 var(--fill), #52525b var(--fill) 100%);
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none; width: 10px; height: 10px; margin-top: -3.5px;
  border-radius: 50%; background: #3b82f6; border: none; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
}
input[type="range"]:hover::-webkit-slider-thumb { background: #60a5fa; }
input[type="range"]:active::-webkit-slider-thumb { background: #93c5fd; }
input[type="range"]::-moz-range-track { height: 3px; border-radius: 2px; background: #52525b; }
input[type="range"]::-moz-range-progress { height: 3px; border-radius: 2px; background: #3b82f6; }
input[type="range"]::-moz-range-thumb {
  width: 10px; height: 10px; border-radius: 50%; background: #3b82f6; border: none;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
}
input[type="range"]:hover::-moz-range-thumb { background: #60a5fa; }
input[type="range"]:disabled { opacity: 0.4; cursor: default; }

input[type="number"], input[type="text"], input[type="search"], .dbg-input, textarea, select {
  background: #111114; color: #e4e4e7; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 3px;
  font-size: 11px; padding: 1px 4px; box-sizing: border-box;
}
input[type="number"] { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-variant-numeric: tabular-nums; }
input[type="number"]:focus, input[type="text"]:focus, input[type="search"]:focus, .dbg-input:focus, textarea:focus,
select:focus { outline: none; border-color: rgba(255, 255, 255, 0.25); }
select:hover { border-color: rgba(255, 255, 255, 0.18); }
textarea { padding: 3px 5px; }

.slider-readout { display: none !important; }
input[type="number"].slider-num { width: 52px; flex: none; min-width: 0; text-align: right; }
.slider-unit { flex: none; color: #71717a; font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; }
`;

/** Number box shown next to a slider that has none of its own (see `attachNumberBox`). */
interface SliderBox {
  box: HTMLInputElement;
  /** Box value = slider value × scale (100 for sliders shown as a percentage of 0..1). */
  scale: number;
}

const boxes = new WeakMap<HTMLInputElement, SliderBox>();

function stepDigits(step: string): number {
  const s = step === '' || step === 'any' ? '1' : step;
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

function boxText(range: HTMLInputElement, sb: SliderBox): string {
  const d = Math.max(0, stepDigits(range.step) - Math.round(Math.log10(sb.scale)));
  return String(Number((Number(range.value) * sb.scale).toFixed(d)));
}

function syncRange(el: HTMLInputElement): void {
  if (el.type !== 'range') return;
  const min = el.min === '' ? 0 : Number(el.min);
  const max = el.max === '' ? 100 : Number(el.max);
  const v = Number(el.value);
  const t = max > min ? (v - min) / (max - min) : 0;
  el.style.setProperty('--fill', `${Math.max(0, Math.min(1, t)) * 100}%`);
  const sb = boxes.get(el);
  if (!sb) return;
  sb.box.disabled = el.disabled;
  // Never rewrite the box while the user is typing in it
  if (document.activeElement !== sb.box) sb.box.value = boxText(el, sb);
}

/**
 * Every slider can also be typed into: a slider with no number field in its row (and no `data-no-num`) gets one
 * right after it. A value readout that followed the slider (a span starting with a number, e.g. `0.50`, `45°`,
 * `12px`, `50%`) is hidden and its unit kept beside the box; a `%` readout of a 0..1 slider makes the box 0..100.
 * Typing sets the slider and fires its own `input` / `change` events, so the page's handlers do the rest.
 */
function attachNumberBox(range: HTMLInputElement): void {
  if (boxes.has(range) || range.dataset.noNum !== undefined) return;
  const parent = range.parentElement;
  if (!parent || parent.querySelector(':scope > input[type="number"]')) return;

  let unit = '';
  let scale = 1;
  const next = range.nextElementSibling;
  if (next instanceof HTMLSpanElement && !next.children.length) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*(\S*)\s*$/.exec(next.textContent ?? '');
    if (m) {
      unit = m[2];
      if (unit === '%' && Number(range.max) <= 1 && Math.abs(Number(m[1]) - Number(range.value) * 100) < 1.5) scale = 100;
      next.classList.add('slider-readout');
    }
  }

  const box = document.createElement('input');
  box.type = 'number';
  box.className = 'slider-num';
  const step = range.step === '' || range.step === 'any' ? 1 : Number(range.step);
  box.step = String(step * scale);
  if (range.title) box.title = range.title;
  const sb: SliderBox = { box, scale };
  boxes.set(range, sb);

  const push = (type: 'input' | 'change') => {
    const n = Number(box.value);
    if (box.value === '' || !Number.isFinite(n)) return;
    range.value = String(n / scale);
    range.dispatchEvent(new Event(type, { bubbles: true }));
  };
  box.addEventListener('input', () => push('input'));
  box.addEventListener('change', () => {
    push('change');
    box.value = boxText(range, sb);  // shows the value the slider kept (clamped to its range / step)
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') box.blur();
    e.stopPropagation();  // typing digits / Delete must not reach page shortcuts
  });

  const after = range.nextElementSibling?.classList.contains('slider-readout') ? range.nextElementSibling : range;
  after.after(box);
  if (unit) {
    const u = document.createElement('span');
    u.className = 'slider-unit';
    u.textContent = unit;
    box.after(u);
  }
  syncRange(range);
}

function syncTree(root: ParentNode): void {
  const ranges = root instanceof HTMLInputElement ? [root] : [...(root.querySelectorAll?.('input[type="range"]') ?? [])];
  for (const el of ranges as HTMLInputElement[]) {
    if (el.type !== 'range') continue;
    if (el.isConnected) attachNumberBox(el);
    syncRange(el);
  }
}

export function installUiControls(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  // After the page's own <style>, so these win over its generic control rules (equal specificity); pages keep
  // layout (widths, flex) and their more specific rules
  document.head.append(style);

  const proto = HTMLInputElement.prototype;
  for (const prop of ['value', 'valueAsNumber'] as const) {
    const desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (!desc?.set || !desc.get) continue;
    Object.defineProperty(proto, prop, {
      ...desc,
      set(this: HTMLInputElement, v: unknown) {
        desc.set!.call(this, v);
        if (this.type === 'range') syncRange(this);
      },
    });
  }
  const disabledDesc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  if (disabledDesc?.set) {
    Object.defineProperty(proto, 'disabled', {
      ...disabledDesc,
      set(this: HTMLInputElement, v: boolean) {
        disabledDesc.set!.call(this, v);
        if (this.type === 'range') syncRange(this);
      },
    });
  }

  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLInputElement) syncRange(e.target);
  }, true);

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.target instanceof HTMLInputElement) syncTree(r.target);
      } else {
        r.addedNodes.forEach((n) => { if (n instanceof Element) syncTree(n); });
      }
    }
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['value', 'min', 'max', 'type', 'disabled'],
  });
  syncTree(document);
}
