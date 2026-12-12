// Keyboard input state: tracks currently held physical keys.
// Ignores keystrokes when an input/textarea/select has focus (e.g. while editing live WGSL shaders).

const held = new Set<string>();

function isEditableElement(target: EventTarget | null): boolean {
  const tag = (target as HTMLElement | null)?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

window.addEventListener('keydown', (e) => {
  if (isEditableElement(e.target)) {
    held.clear();
    return;
  }
  held.add(e.code);
});

window.addEventListener('keyup', (e) => held.delete(e.code));
window.addEventListener('blur', () => held.clear());

export const isDown = (code: string): boolean => held.has(code);
