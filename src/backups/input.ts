// Keyboard input state: tracks currently held physical keys.
// Using e.code (physical key location) ensures WASD works identically across QWERTY, AZERTY, etc.

const held = new Set<string>();

window.addEventListener('keydown', (e) => held.add(e.code));
window.addEventListener('keyup', (e) => held.delete(e.code));
window.addEventListener('blur', () => held.clear()); // release all keys when the window loses focus

export const isDown = (code: string): boolean => held.has(code);
