// __DEBUG__-only: drag the inner edge of the Scene editor docks to resize them (Outliner: right edge, Inspector:
// left edge, Entity browser: top edge). Sizes live in CSS variables on <html> (see index.html) and are remembered
// in localStorage. Double-click a handle to restore the default size.

const STORAGE_KEY = 'jueguin.dockSizes.v1';

type DockVar = '--outliner-w' | '--inspector-w' | '--browser-h';

interface DockSpec {
  selector: string;
  cssVar: DockVar;
  edge: 'right' | 'left' | 'top';
  defaultPx: number;
  min: number;
  /** Largest size allowed for the current window (keeps room for the viewport and the other docks). */
  max: () => number;
}

const px = (v: DockVar, fallback: number) =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue(v)) || fallback;

const DOCKS: DockSpec[] = [
  {
    selector: '#outliner-root', cssVar: '--outliner-w', edge: 'right', defaultPx: 240, min: 160,
    max: () => window.innerWidth - px('--inspector-w', 400) - 220,
  },
  {
    selector: '#debug-root', cssVar: '--inspector-w', edge: 'left', defaultPx: 400, min: 280,
    max: () => window.innerWidth - px('--outliner-w', 240) - 220,
  },
  {
    selector: '#browser-root', cssVar: '--browser-h', edge: 'top', defaultPx: 200, min: 90,
    max: () => window.innerHeight - 160,
  },
];

const HANDLE_CSS = `
.dock-resize { position: absolute; z-index: 5; background: transparent; transition: background 0.12s; }
.dock-resize:hover, .dock-resize.dragging { background: rgba(255, 255, 255, 0.14); }
.dock-resize.right { top: 0; bottom: 0; right: 0; width: 5px; cursor: ew-resize; }
.dock-resize.left { top: 0; bottom: 0; left: 0; width: 5px; cursor: ew-resize; }
.dock-resize.top { left: 0; right: 0; top: 0; height: 5px; cursor: ns-resize; }
.collapsed > .dock-resize { display: none; }
body.dock-resizing, body.dock-resizing * { user-select: none !important; }
`;

function readSizes(storageKey: string): Partial<Record<DockVar, number>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSizes(storageKey: string, sizes: Partial<Record<DockVar, number>>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(sizes));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

/** Adds a resize handle to each dock (call after the docks' contents are built: they replace innerHTML). */
export function installDockResizers(signal?: AbortSignal, storageKey = STORAGE_KEY): void {
  if (!document.getElementById('dock-resize-style')) {
    const style = document.createElement('style');
    style.id = 'dock-resize-style';
    style.textContent = HANDLE_CSS;
    document.head.appendChild(style);
  }

  const root = document.documentElement;
  const sizes = readSizes(storageKey);
  const clamp = (d: DockSpec, v: number) => Math.round(Math.max(d.min, Math.min(Math.max(d.min, d.max()), v)));
  const apply = (d: DockSpec, v: number) => root.style.setProperty(d.cssVar, `${clamp(d, v)}px`);

  for (const d of DOCKS) {
    const dock = document.querySelector<HTMLElement>(d.selector);
    if (!dock) continue;
    const baseDefault = px(d.cssVar, d.defaultPx);
    const saved = sizes[d.cssVar];
    if (typeof saved === 'number') apply(d, saved);

    dock.querySelector(':scope > .dock-resize')?.remove();
    const handle = document.createElement('div');
    handle.className = `dock-resize ${d.edge}`;
    handle.title = 'Drag to resize · double-click: default size';
    dock.appendChild(handle);

    handle.addEventListener('dblclick', () => {
      root.style.removeProperty(d.cssVar);
      delete sizes[d.cssVar];
      writeSizes(storageKey, sizes);
    });

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      document.body.classList.add('dock-resizing');
      const startPos = d.edge === 'top' ? e.clientY : e.clientX;
      const startSize = px(d.cssVar, baseDefault);
      // Growing direction: right edge grows to the right, left edge to the left, top edge upwards
      const sign = d.edge === 'right' ? 1 : -1;

      const onMove = (ev: PointerEvent) => {
        const pos = d.edge === 'top' ? ev.clientY : ev.clientX;
        apply(d, startSize + (pos - startPos) * sign);
      };
      const onUp = () => {
        handle.classList.remove('dragging');
        document.body.classList.remove('dock-resizing');
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        sizes[d.cssVar] = px(d.cssVar, baseDefault);
        writeSizes(storageKey, sizes);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
  }

  // Keep the docks inside the window when it shrinks
  window.addEventListener('resize', () => {
    for (const d of DOCKS) {
      if (root.style.getPropertyValue(d.cssVar)) apply(d, px(d.cssVar, d.defaultPx));
    }
  }, { signal });
}
