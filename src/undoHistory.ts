// Generic snapshot-based undo / redo history: keeps whole states (not commands), so editors don't need an inverse
// for every kind of edit. The caller decides when an edit is finished and push()es the new state; undo() / redo()
// return the state to apply. Used by the Scene editor (src/sceneSession.ts) and the Text editor (src/textEditor.ts).

const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file']);

/**
 * Focus is in something with its own text undo (text / number input, textarea, contenteditable): editors leave
 * Ctrl+Z / Ctrl+Y to the browser there.
 */
export function isTextEditing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}

export class UndoHistory<T> {
  private readonly past: T[] = [];
  private readonly future: T[] = [];

  constructor(private current: T, private readonly limit = 100) {}

  /** The state the history considers current (the last one pushed, undone to or redone to). */
  get present(): T {
    return this.current;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get undoCount(): number {
    return this.past.length;
  }

  get redoCount(): number {
    return this.future.length;
  }

  /** Forgets every step and starts again from `state` (scene opened, reloaded, ...). */
  reset(state: T): void {
    this.past.length = 0;
    this.future.length = 0;
    this.current = state;
  }

  /** Rewrites every kept state (e.g. data another page saved meanwhile, taken into all of them). */
  map(fn: (state: T) => T): void {
    for (let i = 0; i < this.past.length; i++) this.past[i] = fn(this.past[i]!);
    for (let i = 0; i < this.future.length; i++) this.future[i] = fn(this.future[i]!);
    this.current = fn(this.current);
  }

  /** Records a finished edit: `state` becomes current, the previous one can be undone to, redo is cleared. */
  push(state: T): void {
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.future.length = 0;
    this.current = state;
  }

  /** Steps back; returns the state to apply, or null if there is nothing to undo. */
  undo(): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.current);
    this.current = prev;
    return prev;
  }

  /** Steps forward; returns the state to apply, or null if there is nothing to redo. */
  redo(): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.current);
    this.current = next;
    return next;
  }
}
