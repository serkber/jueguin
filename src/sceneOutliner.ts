// __DEBUG__-only Scene → Outliner (left dock, F3): every entity instance in the scene plus the player spawn.
// Click selects (shown in Inspector → Entities), double-click centers the camera on it.

import type { VillageLevel } from './level';
import type { SceneEntityInspector } from './sceneEntityInspector';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class SceneOutliner {
  private filter = '';
  private readonly elList: HTMLElement;
  private readonly elCount: HTMLElement;
  private lastSelKey = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly level: VillageLevel,
    private readonly inspector: SceneEntityInspector,
    private readonly onCollapsedChange: (collapsed: boolean) => void,
    signal?: AbortSignal,
  ) {
    root.innerHTML = `
      <div class="dock-header">
        <div class="dock-title"><span>Outliner</span><span id="ol-count" class="dock-hint"></span><span class="dock-hint">F3</span></div>
        <button class="dbg-btn mini dock-collapse" title="Collapse (F3)">&ndash;</button>
      </div>
      <div class="dock-body">
        <div class="dock-tools"><input id="ol-filter" class="dbg-input" type="text" placeholder="Filter..." /></div>
        <div id="ol-list" class="ol-list"></div>
      </div>`;
    this.elList = root.querySelector('#ol-list')!;
    this.elCount = root.querySelector('#ol-count')!;

    const elFilter = root.querySelector<HTMLInputElement>('#ol-filter')!;
    elFilter.addEventListener('input', () => {
      this.filter = elFilter.value.trim().toLowerCase();
      this.render();
    });
    root.querySelector('.dock-collapse')!.addEventListener('click', () => this.toggleCollapse());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F3') {
        e.preventDefault();
        this.toggleCollapse();
      }
    }, { signal });

    this.elList.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-sel]');
      if (row) this.selectRow(row.dataset.sel!);
    });
    this.elList.addEventListener('dblclick', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-sel]');
      if (!row) return;
      this.selectRow(row.dataset.sel!);
      inspector.focusSelection();
    });

    inspector.onChange(() => this.render());
    this.render();
  }

  private toggleCollapse(): void {
    const collapsed = this.root.classList.toggle('collapsed');
    this.onCollapsedChange(collapsed);
  }

  private selectRow(key: string): void {
    if (key === 'spawn') {
      this.inspector.select({ kind: 'spawn' });
      return;
    }
    const prop = this.level.getProps().find((p) => p.id === Number(key));
    if (prop) this.inspector.select({ kind: 'prop', prop });
  }

  render(): void {
    const props = this.level.getProps();
    this.elCount.textContent = String(props.length);
    const sel = this.inspector.selection;
    const selKey = sel ? (sel.kind === 'spawn' ? 'spawn' : String(sel.prop.id)) : '';
    const rows: string[] = [];
    if (!this.filter || 'player spawn'.includes(this.filter)) {
      rows.push(`<div class="ol-row ol-spawn${selKey === 'spawn' ? ' active' : ''}" data-sel="spawn">
        <span>Player spawn</span><span class="ol-meta">${Math.round(this.level.spawn.x)}, ${Math.round(this.level.spawn.y)}</span></div>`);
    }
    for (const p of props) {
      const name = p.stamp.name;
      if (this.filter && !name.toLowerCase().includes(this.filter) && !p.baseId.toLowerCase().includes(this.filter)) continue;
      const key = String(p.id);
      rows.push(`<div class="ol-row${key === selKey ? ' active' : ''}" data-sel="${key}" title="${esc(p.baseId)} · #${p.id}">
        <span class="ol-name">${esc(name)}${p.local ? ' <span class="ol-local" title="Has its own copy of the entity">&bull;</span>' : ''}</span>
        <span class="ol-meta">${Math.round(p.x)}, ${Math.round(p.y)}</span></div>`);
    }
    this.elList.innerHTML = rows.join('');
    // Bring the selection into view only when it changes (not on every drag refresh)
    if (selKey !== this.lastSelKey) {
      this.lastSelKey = selKey;
      this.elList.querySelector('.ol-row.active')?.scrollIntoView({ block: 'nearest' });
    }
  }
}
