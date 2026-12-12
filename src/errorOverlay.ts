// Selectable, copyable on-screen error console for JS exceptions, WebGPU validation errors, and WGSL errors.
// Deduplicates repeated per-frame errors without replacing existing DOM text nodes so mouse selection never resets.

interface ErrorEntry {
  count: number;
  countBadge: HTMLSpanElement;
  fullText: string;
}

const entries = new Map<string, ErrorEntry>();

function getPanelElements() {
  const panel = document.querySelector<HTMLElement>('#error-panel');
  const list = document.querySelector<HTMLElement>('#error-list');
  return { panel, list };
}

export function reportError(source: string, message: string): void {
  const clean = message.trim();
  const key = `${source}::${clean}`;
  const { panel, list } = getPanelElements();
  if (!panel || !list) return;

  panel.classList.remove('hidden');

  const existing = entries.get(key);
  if (existing) {
    existing.count++;
    existing.countBadge.textContent = `×${existing.count}`;
    existing.countBadge.style.display = 'inline-block';
    return;
  }

  const item = document.createElement('div');
  item.className = 'err-item';

  const head = document.createElement('div');
  head.className = 'err-item-head';

  const srcSpan = document.createElement('span');
  srcSpan.className = 'err-src';
  srcSpan.textContent = source;

  const countBadge = document.createElement('span');
  countBadge.className = 'err-count';
  countBadge.style.display = 'none';

  head.append(srcSpan, countBadge);

  const pre = document.createElement('pre');
  pre.className = 'err-pre';
  pre.textContent = clean;

  item.append(head, pre);
  list.appendChild(item);

  entries.set(key, {
    count: 1,
    countBadge,
    fullText: `[${source}] ${clean}`,
  });
}

export function clearErrors(): void {
  entries.clear();
  const { panel, list } = getPanelElements();
  if (list) list.innerHTML = '';
  if (panel) panel.classList.add('hidden');
}

export function installGlobalErrorHandlers(signal?: AbortSignal): void {
  const btnCopy = document.querySelector<HTMLButtonElement>('#err-copy');
  const btnClear = document.querySelector<HTMLButtonElement>('#err-clear');

  btnCopy?.addEventListener('click', () => {
    const all = [...entries.values()]
      .map((e) => (e.count > 1 ? `${e.fullText} (x${e.count})` : e.fullText))
      .join('\n\n');
    navigator.clipboard.writeText(all);
    if (btnCopy) {
      const prev = btnCopy.textContent;
      btnCopy.textContent = 'Copied!';
      window.setTimeout(() => { btnCopy.textContent = prev; }, 1400);
    }
  }, { signal });

  btnClear?.addEventListener('click', clearErrors, { signal });

  window.addEventListener('error', (e) => {
    const detail = e.error instanceof Error
      ? `${e.error.message}\n${e.error.stack ?? ''}`
      : `${e.message} (${e.filename}:${e.lineno}:${e.colno})`;
    reportError('JS Error', detail);
  }, { signal });

  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    const detail = r instanceof Error ? `${r.message}\n${r.stack ?? ''}` : String(r);
    reportError('Unhandled Promise', detail);
  }, { signal });
}
