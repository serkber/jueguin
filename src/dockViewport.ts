// Dock viewport: the part of the window the editor docks leave free (shared by every tool page).
//
// An element with the `dock-viewport` class (the Scene editor's game canvas, the Sequence editor's scene backdrop, any
// future view that draws a scene or screen-space UI) is placed over exactly that area: below the top bar, right of
// the Outliner (`#outliner-root`, left, F3), left of the Inspector (`#debug-root`, right, F1) and above the bottom
// dock (`#browser-root`, F4). A collapsed dock (header only), an empty one or a missing one (production) frees its
// side, and the insets follow the dock resize vars (`--outliner-w`, `--inspector-w`, `--browser-h`, src/dockResize.ts)
// live, so the view's centre, its fit and any UI drawn on it (dialogue box, location title) never sit behind a dock.
//
// Pages call installDockViewport() once (it is idempotent and not debug-only: the game canvas uses it in production
// too, where it simply fills the window) and add the class to their view element. Pure CSS: no resize listeners.

const VIEWPORT_CSS = `
.dock-viewport {
  display: block; position: fixed;
  --view-left: 0px; --view-right: 0px; --view-bottom: 0px;
  left: var(--view-left); right: var(--view-right);
  top: var(--topbar-h, 0px); bottom: var(--view-bottom);
  width: calc(100vw - var(--view-left) - var(--view-right));
  height: calc(100vh - var(--topbar-h, 0px) - var(--view-bottom));
}
body:has(#outliner-root:not(:empty):not(.collapsed)) .dock-viewport {
  --view-left: calc(var(--outliner-w, 240px) + 2 * var(--dock-gap, 8px));
}
body:has(#debug-root:not(:empty):not(.collapsed)) .dock-viewport {
  --view-right: calc(var(--inspector-w, 400px) + 2 * var(--dock-gap, 8px));
}
body:has(#browser-root:not(:empty):not(.collapsed)) .dock-viewport {
  --view-bottom: calc(var(--browser-h, 200px) + 2 * var(--dock-gap, 8px));
}
`;

/** Adds the `dock-viewport` rules to the page (once). */
export function installDockViewport(): void {
  if (document.getElementById('dock-viewport-style')) return;
  const style = document.createElement('style');
  style.id = 'dock-viewport-style';
  style.textContent = VIEWPORT_CSS;
  document.head.appendChild(style);
}

/** The free area in client px (an element with the class, or the whole window when there is none). */
export function dockViewportRect(view?: Element | null): DOMRect {
  const el = view ?? document.querySelector('.dock-viewport');
  return el ? el.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
}
