// __DEBUG__-only Scene → Entity browser (bottom dock between the Outliner and the Inspector, F4): thumbnails of every
// base entity, filtered by text and category, like Unity's Project window. Click one to edit the base entity in the
// Inspector; drag one onto the viewport to place an instance there (Shift snaps to the 8px grid), which gets
// selected.

import type { Camera2D } from './camera';
import type { EntityCategory, EntityDef } from './entities';
import { createEntityThumb } from './entityThumbs';
import type { VillageLevel } from './level';
import type { SceneEntityInspector } from './sceneEntityInspector';

const CATEGORIES: { id: EntityCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'building', label: 'Buildings' },
  { id: 'prop', label: 'Props' },
  { id: 'nature', label: 'Nature' },
  { id: 'animal', label: 'Animals' },
  { id: 'character', label: 'Characters' },
  { id: 'decal', label: 'Decals' },
];

/** DataTransfer type carrying the dragged base entity id. */
const DRAG_TYPE = 'application/x-jueguin-entity';

export class EntityBrowser {
  private filter = '';
  private category: EntityCategory | 'all' = 'all';
  private readonly elGrid: HTMLElement;
  private readonly tiles: { def: EntityDef; el: HTMLElement; thumb: HTMLElement; name: HTMLElement; url: string }[] = [];

  constructor(
    private readonly root: HTMLElement,
    level: VillageLevel,
    private readonly inspector: SceneEntityInspector,
    private readonly camera: Camera2D,
    private readonly canvas: HTMLCanvasElement,
    private readonly onCollapsedChange: (collapsed: boolean) => void,
    signal?: AbortSignal,
  ) {
    const defs = level.getEntityDefs();
    const counts = new Map<string, number>();
    for (const d of defs) counts.set(d.category, (counts.get(d.category) ?? 0) + 1);

    root.innerHTML = `
      <div class="dock-header">
        <div class="dock-title"><span>Entities</span><span class="dock-hint">F4</span></div>
        <div class="eb-filters">
          <input id="eb-filter" class="dbg-input" type="text" placeholder="Filter..." />
          <div class="eb-cats">
            ${CATEGORIES.filter((c) => c.id === 'all' || counts.has(c.id)).map((c) => `
              <button class="dbg-btn mini${c.id === 'all' ? ' active' : ''}" data-cat="${c.id}">${c.label}
                <span class="eb-cat-n">${c.id === 'all' ? defs.length : counts.get(c.id)}</span></button>`).join('')}
          </div>
        </div>
        <button class="dbg-btn mini dock-collapse" title="Collapse (F4)">&ndash;</button>
      </div>
      <div class="dock-body">
        <div id="eb-grid" class="eb-grid"></div>
      </div>`;
    this.elGrid = root.querySelector('#eb-grid')!;

    for (const def of defs) {
      const el = document.createElement('div');
      el.className = 'eb-tile';
      el.draggable = true;
      el.title = `${def.name} (${def.id}) · ${def.category}\nClick: edit the base entity · Drag into the scene to place it`;
      const thumb = document.createElement('div');
      thumb.className = 'eb-thumb';
      thumb.appendChild(createEntityThumb(def, level.getEntityTexture(def).url));
      const name = document.createElement('div');
      name.className = 'eb-name';
      name.textContent = def.name;
      el.append(thumb, name);
      el.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData(DRAG_TYPE, def.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
      });
      el.addEventListener('click', () => this.inspector.select({ kind: 'base', def }));
      this.elGrid.appendChild(el);
      this.tiles.push({ def, el, thumb, name, url: def.albedoUrl });
    }
    // Follow the selection and base edits (name, category, spritesheet)
    inspector.onChange(() => this.refresh());

    const elFilter = root.querySelector<HTMLInputElement>('#eb-filter')!;
    elFilter.addEventListener('input', () => {
      this.filter = elFilter.value.trim().toLowerCase();
      this.applyFilter();
    });
    for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-cat]')) {
      btn.addEventListener('click', () => {
        this.category = btn.dataset.cat as EntityCategory | 'all';
        root.querySelectorAll('[data-cat]').forEach((b) => b.classList.toggle('active', b === btn));
        this.applyFilter();
      });
    }
    root.querySelector('.dock-collapse')!.addEventListener('click', () => this.toggleCollapse());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F4') {
        e.preventDefault();
        this.toggleCollapse();
      }
    }, { signal });

    // Drop target: the viewport
    canvas.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }, { signal });
    canvas.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData(DRAG_TYPE);
      if (!id) return;
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      let x = this.camera.x + (e.clientX - rect.left - rect.width * 0.5) / this.camera.zoom;
      let y = this.camera.y + (e.clientY - rect.top - rect.height * 0.5) / this.camera.zoom;
      if (e.shiftKey) {
        x = Math.round(x / 8) * 8;
        y = Math.round(y / 8) * 8;
      }
      // The cursor marks the entity's feet (bottom-center anchor)
      this.inspector.addInstance(id, Math.round(x * 100) / 100, Math.round(y * 100) / 100);
    }, { signal });
  }

  private toggleCollapse(): void {
    const collapsed = this.root.classList.toggle('collapsed');
    this.onCollapsedChange(collapsed);
  }

  /** Highlights the selected base entity and picks up edits to the bases. */
  private refresh(): void {
    const selected = this.inspector.selectedBase;
    let categoryChanged = false;
    for (const t of this.tiles) {
      t.el.classList.toggle('active', t.def === selected);
      if (t.name.textContent !== t.def.name) {
        t.name.textContent = t.def.name;
        t.el.title = `${t.def.name} (${t.def.id}) · ${t.def.category}\nClick: edit the base entity · Drag into the scene to place it`;
      }
      if (t.url !== t.def.albedoUrl) {
        t.url = t.def.albedoUrl;
        t.thumb.replaceChildren(createEntityThumb(t.def));
      }
      if (t.el.dataset.cat !== t.def.category) {
        t.el.dataset.cat = t.def.category;
        categoryChanged = true;
      }
    }
    if (categoryChanged) this.applyFilter();
  }

  private applyFilter(): void {
    for (const { def, el } of this.tiles) {
      const catOk = this.category === 'all' || def.category === this.category;
      const textOk = !this.filter || def.name.toLowerCase().includes(this.filter) || def.id.toLowerCase().includes(this.filter);
      el.classList.toggle('hidden', !(catOk && textOk));
    }
  }
}
