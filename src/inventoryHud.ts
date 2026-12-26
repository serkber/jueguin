// Decoupled 10-slot inventory hotbar HUD (keys 1-9, 0).
// Reads state from the active player's Inventory behaviour without coupling DOM code to Actor or EntityDef.

import { INVENTORY_SLOTS, type Inventory } from './actor';
import { getItemDef } from './items';

const STYLE_ID = 'inventory-hud-style';

const HUD_CSS = `
.inv-hud {
  position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
  display: none; flex-direction: column; align-items: center; gap: 4px;
  pointer-events: auto; user-select: none;
  font: 11px/1.2 ui-monospace, SFMono-Regular, Consolas, monospace;
}
.inv-hud.open { display: flex; }
.inv-label {
  padding: 2px 8px; background: rgba(24, 24, 28, 0.88); border: 1px solid #2c2c33;
  color: #e6e6ec; font-size: 10.5px; letter-spacing: 0.02em; white-space: nowrap;
}
.inv-label.empty { color: #71717a; }
.inv-bar {
  display: flex; gap: 4px; padding: 5px;
  background: rgba(24, 24, 28, 0.92); border: 1px solid #2c2c33;
}
.inv-slot {
  position: relative; width: 44px; height: 44px; padding: 0; margin: 0;
  display: flex; align-items: center; justify-content: center;
  background: #1f1f24; border: 1px solid #2c2c33; cursor: pointer;
}
.inv-slot:hover { border-color: #4a4a55; }
.inv-slot.sel { border-color: #7fd08a; background: #222a24; }
.inv-slot .inv-key {
  position: absolute; left: 3px; top: 2px; font-size: 9px; color: #6c6c78;
  font-variant-numeric: tabular-nums; pointer-events: none;
}
.inv-slot.sel .inv-key { color: #9be0a4; }
.inv-slot img {
  width: 32px; height: 32px; image-rendering: pixelated; pointer-events: none;
}
`;

export class InventoryHud {
  private readonly root: HTMLDivElement;
  private readonly labelEl: HTMLDivElement;
  private readonly slotEls: HTMLButtonElement[] = [];
  private readonly iconEls: HTMLImageElement[] = [];
  private invRef: Inventory | undefined;
  private lastKey = '';
  private open = false;

  constructor(parent: HTMLElement) {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = HUD_CSS;
      document.head.appendChild(style);
    }
    this.root = document.createElement('div');
    this.root.className = 'inv-hud';
    this.labelEl = document.createElement('div');
    this.labelEl.className = 'inv-label empty';
    const bar = document.createElement('div');
    bar.className = 'inv-bar';

    for (let i = 0; i < INVENTORY_SLOTS; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inv-slot';
      btn.tabIndex = -1;
      const key = document.createElement('span');
      key.className = 'inv-key';
      key.textContent = i === 9 ? '0' : String(i + 1);
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.style.display = 'none';
      btn.append(key, img);
      // Prevent slots from stealing keyboard focus (so Space won't re-click the button)
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => this.invRef?.select(i));
      bar.append(btn);
      this.slotEls.push(btn);
      this.iconEls.push(img);
    }

    this.root.append(this.labelEl, bar);
    parent.append(this.root);
  }

  update(inv: Inventory | undefined, visible: boolean): void {
    this.invRef = inv;
    const show = visible && !!inv;
    if (show !== this.open) {
      this.open = show;
      this.root.classList.toggle('open', show);
    }
    if (!show || !inv) return;

    const key = `${inv.selected}|${inv.slots.map((s) => s ?? '').join(',')}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    for (let i = 0; i < INVENTORY_SLOTS; i++) {
      const item = getItemDef(inv.slots[i]);
      const btn = this.slotEls[i];
      const img = this.iconEls[i];
      btn.classList.toggle('sel', i === inv.selected);
      btn.title = item ? item.name : `Empty slot (${i === 9 ? '0' : i + 1})`;
      if (item) {
        if (img.getAttribute('src') !== item.iconUrl) img.src = item.iconUrl;
        img.alt = item.name;
        img.style.display = '';
      } else {
        img.removeAttribute('src');
        img.alt = '';
        img.style.display = 'none';
      }
    }

    const active = inv.selectedItem;
    this.labelEl.textContent = active ? `${active.name} · Space` : 'Empty · Space: Punch';
    this.labelEl.classList.toggle('empty', !active);
  }

  hide(): void {
    this.invRef = undefined;
    this.open = false;
    this.root.classList.remove('open');
  }

  dispose(): void {
    this.hide();
    this.root.remove();
  }
}
