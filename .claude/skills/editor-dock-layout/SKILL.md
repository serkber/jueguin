---
name: editor-dock-layout
description: >-
  Standard floating-dock window architecture and shared UI conventions for Jueguin
  in-browser developer tools and editors. Use whenever creating a new tool/editor
  page or refactoring an existing tool UI so every tool reuses the Scene and Text
  editor window layout, top bar, resizers, hotkeys, and undo/save workflow.
---

# Jueguin Editor & Tool Window Layout

All in-browser developer tools and editors in **Jueguin** share the floating-dock architecture used by the **Scene editor** (`index.html` + `src/debugPanel.ts`) and the **Text editor** (`texts.html` + `src/textEditor.ts`). Always reuse this structure and its shared modules whenever building or refactoring a tool page, adapting only the docks that the tool actually needs.

## Reference Implementations

- **Minimal standalone editor reference:** `texts.html` + `src/textEditor.ts`
- **Multi-tab Inspector + drag-and-drop browser reference:** `index.html` + `src/debugPanel.ts` + `src/sceneOutliner.ts` + `src/entityBrowser.ts`
- **Grid-in-the-centre (no canvas) reference:** `catalog.html` + `src/catalog.ts` (left Filters dock, `#stage` grid between the docks, right Inspector; asset grid shared with the Scene's popup picker via `src/assetBrowser.ts`)
- **Shared modules (always reuse, never fork):**
  - `src/topbar.ts` — `mountTopbar(page)` shared navigation and action bar
  - `src/dockResize.ts` — `installDockResizers(signal, storageKey)` inner-edge drag resizers
  - `src/dockViewport.ts` — `installDockViewport()` + class `dock-viewport`: places a view over the area the open docks leave free
  - `src/undoHistory.ts` — `UndoHistory<T>` + `isTextEditing()` snapshot undo/redo
  - `src/errorOverlay.ts` — `installGlobalErrorHandlers()` + `reportError()` selectable error console

---

## 1. Page Shell & Visual Tokens

Use the minimalist flat dark-graphite aesthetic (`tabular-nums`, `1px` hairlines, zero gradients or nested card clutter) over a `#0e0e10` full-viewport stage:

```css
:root {
  --dock-gap: 8px;
  --outliner-w: 240px;
  --inspector-w: 360px; /* 360px–400px depending on Inspector density */
  --browser-h: 200px;
  --bg-panel: rgba(20, 20, 22, 0.94);
  --bg-input: #1f1f23;
  --bg-hover: #28282d;
  --line: rgba(255, 255, 255, 0.06);
  --line-outer: rgba(255, 255, 255, 0.09);
  --line-input: rgba(255, 255, 255, 0.10);
  --text: #e4e4e7;
  --muted: #82828b;
  --dim: #5c5c66;
  --warn: #e0a458;
  --err: #e57373;
}
```

- **Scene / world views (WebGPU canvas drawing a scene, or screen-space game UI):** never size them to the whole window. Call `installDockViewport()` and give the canvas the `dock-viewport` class (`src/dockViewport.ts`): it fills exactly the area between the open docks and the top bar, follows collapse (`F1` / `F3` / `F4`) and dock resizing live, so camera centring, `fit()` and any UI drawn on it (dialogue box, titles) stay visible. Floating bars inside that area (e.g. the Sequence editor's cast bar) are handled by the view's own fit rect, not by the class. Used by the Scene editor (`canvas#game`) and the Sequence editor's scene backdrop.
- **Pannable workspaces (node graph, asset grid):** these may span the full window behind the translucent docks: `position: fixed; left: 0; top: var(--topbar-h, 0px); width: 100vw; height: calc(100vh - var(--topbar-h, 0px));`.
- **Dynamic centering:** For single-item previews (like Text editor), compute the unobstructed rectangle between non-collapsed docks via `getBoundingClientRect()` each frame/resize so collapsing or resizing any dock keeps the subject centered in the visible workspace.
- **Floating stage HUDs:** Place stage-only toolbars (e.g. Zoom / Background) at `top: calc(var(--topbar-h, 0px) + var(--dock-gap)); left: calc(var(--outliner-w) + 2 * var(--dock-gap));` (clearing `#outliner-root` even when collapsed), and bottom-left readouts above `#browser-root`, shifting with `body.outliner-collapsed` and `body.browser-collapsed`.

---

## 2. Shared Top Bar (`src/topbar.ts`)

1. Put `<header id="app-topbar"></header>` at the top of `<body>`, register the new page in `TopbarPage` and `NAV` inside `src/topbar.ts`, and call `const topbar = mountTopbar('<page>')`.
2. **`topbar.center`:** Transport or mode controls when applicable (e.g. `Play / Pause / Reset / Stop`).
3. **`topbar.right`:** Standard persistence and history controls using `.tb-btn` and `.save-pill`:
   - Undo (`&#8630;`, `Ctrl+Z`) and Redo (`&#8631;`, `Ctrl+Y` / `Ctrl+Shift+Z`)
   - Status pill (`Saved` / `Unsaved *`)
   - Explicit **Save** (`Ctrl+S`, toggle `.dirty` class so it turns green while unsaved — never auto-save on every edit)
   - **Discard** (confirms with `window.confirm(...)` and reloads from disk)
4. Prevent toolbar buttons from stealing keyboard focus: `btn.addEventListener('mousedown', (e) => e.preventDefault())`.

---

## 3. Floating Docks, Hotkeys & Resizers

Use the exact selector IDs below so `installDockResizers()` attaches drag handles automatically. If a tool genuinely does not need one of the three docks, omit that element (`installDockResizers` skips missing selectors safely).

| Dock | Element & Class | Collapse Key | Body Class When Collapsed | Typical Role |
|---|---|---|---|---|
| **Left** | `<aside id="outliner-root" class="dock">` | `F3` | `body.outliner-collapsed` | Collection / item list with count badge, `Filter...` input, and `+ Add` / `Dup` / `×` `.dbg-btn.mini` buttons in `.dock-tools`; `.ol-list` > `.ol-row` items. |
| **Bottom-center** | `<section id="browser-root" class="dock">` | `F4` | `body.browser-collapsed` | Asset browser, timeline, animation workspace, or palette. Sits between left & right docks (`left: calc(var(--outliner-w) + 2 * var(--dock-gap))`, `right: calc(var(--inspector-w) + 2 * var(--dock-gap))`), expanding to `var(--dock-gap)` on either side when `body.outliner-collapsed` / `body.inspector-collapsed`. |
| **Right** | `<aside id="debug-root" class="dock">` | `F1` | `body.inspector-collapsed` | `Inspector` for the selected item (optional `.dbg-tabs` if multi-domain). Flush `.sec` sections divided by `1px solid var(--line)`, uppercase `.sec-title`, optional `On` toggle dimming `.sec-body`, slider + `.num` number inputs. |

### Dock Header & Resizer Rules
- Every dock header uses `.dock-header` > `.dock-title` (title + optional count `.dock-hint` + hotkey `.dock-hint`) + `<button class="dbg-btn mini dock-collapse" title="Collapse (F…)">&ndash;</button>`.
- Call `installDockResizers(signal, 'jueguin.<toolName>.dockSizes.v1')` **after** dock DOM is built, always passing a **tool-specific `localStorage` key** so resizing docks in one tool never alters another tool's layout.

---

## 4. Undo / Redo, Error Overlay & Build Wiring

1. **Undo / Redo (`src/undoHistory.ts`):** Coalesce continuous pointer drags (sliders, color pickers) into a single undo step on `pointerup` or after `400 ms` quiet time. Guard `Ctrl+Z` / `Ctrl+Y` with `if (isTextEditing(e.target)) return;` so text inputs keep native text undo. Add a `beforeunload` guard when dirty.
2. **Error Console (`src/errorOverlay.ts`):** Include `<section id="error-panel" class="hidden">` (`#err-copy`, `#err-clear`, `#error-list`) with `user-select: text`, call `installGlobalErrorHandlers()` at startup, and report GPU/IO failures via `reportError(...)`.
3. **Dev-only Vite Routing (`vite.config.ts`):**
   - Put disk persistence behind `/__api/<resource>` Vite dev middleware (`formatJson` for clean diffs).
   - Make `import './projectBoot';` the first import of the new page's entry script, and add any new save route to `src/projectApi.ts` (not as a separate Vite middleware), so the page also works on a picked project folder without the dev server.
   - Add new dev tool HTML entry points ONLY to the `isDebug` branch of `build.rollupOptions.input` in `vite.config.ts` so production builds (`npx.cmd vite build`) ship only `index.html`.
4. **Verification:** Run `npx.cmd tsc --noEmit` and `npx.cmd vite build` (PowerShell 5.1: `.cmd` shims, `;` + `$LASTEXITCODE`, never `&&` / `||`).
