// On-screen counter of collected pick-ups (entities with `pickUp: true`), one row per entity type.
// Hidden until the first pick-up; the row that just changed flashes briefly.

import type { VillageLevel } from './level';

const COUNTER_CSS = `
#pickup-counter {
  position: fixed; left: 12px; bottom: 12px; z-index: 15;
  display: none; flex-direction: column; gap: 2px; min-width: 140px;
  background: #18181c; border: 1px solid #2c2c33; padding: 6px 9px;
  font: 11px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; color: #c9c9d1;
  font-variant-numeric: tabular-nums; user-select: none; pointer-events: none;
}
#pickup-counter.open { display: flex; }
#pickup-counter .pc-head { color: #8a8a96; font-size: 10px; letter-spacing: 0.05em; margin-bottom: 1px; }
#pickup-counter .pc-row { display: flex; justify-content: space-between; gap: 14px; transition: color 0.4s; }
#pickup-counter .pc-row b { color: #e6e6ec; font-weight: 600; }
#pickup-counter .pc-row.flash { color: #7fd08a; transition: none; }
#pickup-counter .pc-row.flash b { color: #7fd08a; }
`;

export class PickupCounter {
  private readonly el: HTMLDivElement;
  private readonly rows = new Map<string, { row: HTMLDivElement; count: HTMLElement; timer: number }>();

  constructor(level: VillageLevel, signal: AbortSignal) {
    if (!document.getElementById('pickup-counter-style')) {
      const style = document.createElement('style');
      style.id = 'pickup-counter-style';
      style.textContent = COUNTER_CSS;
      document.head.appendChild(style);
    }
    document.getElementById('pickup-counter')?.remove();
    this.el = document.createElement('div');
    this.el.id = 'pickup-counter';
    this.el.innerHTML = '<div class="pc-head">PICKED UP</div>';
    document.body.appendChild(this.el);

    level.onPickUp = (def, count) => this.setCount(def.id, def.name, count);
    signal.addEventListener('abort', () => {
      level.onPickUp = null;
      for (const r of this.rows.values()) window.clearTimeout(r.timer);
      this.el.remove();
    });
  }

  private setCount(id: string, name: string, count: number): void {
    let r = this.rows.get(id);
    if (!r) {
      const row = document.createElement('div');
      row.className = 'pc-row';
      const label = document.createElement('span');
      label.textContent = name;
      const countEl = document.createElement('b');
      row.append(label, countEl);
      this.el.appendChild(row);
      r = { row, count: countEl, timer: 0 };
      this.rows.set(id, r);
    }
    r.count.textContent = `×${count}`;
    this.el.classList.add('open');
    const entry = r;
    entry.row.classList.add('flash');
    window.clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => entry.row.classList.remove('flash'), 120);
  }
}
