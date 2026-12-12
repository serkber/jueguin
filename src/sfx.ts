// Tiny procedural sound effects (Web Audio, no asset files).
//
// Browsers only let an AudioContext start after a user gesture, so the context is created/resumed on the first
// key press or click and sounds requested before that are silently skipped.

let ctx: AudioContext | null = null;

function unlock(): void {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

for (const type of ['keydown', 'pointerdown'] as const) {
  window.addEventListener(type, unlock, { capture: true, passive: true });
}

/** Formants (Hz, relative gain, bandwidth Hz) of a male "O" vowel. */
const O_FORMANTS: ReadonlyArray<[number, number, number]> = [
  [500, 1.0, 80],
  [850, 0.5, 100],
  [2500, 0.08, 150],
];

/**
 * Says a short "O!" with a voice of fundamental `pitch` Hz (an old man ~110 Hz). Formant synthesis: a sawtooth
 * glottal source through band-pass filters at the O vowel formants, with a quick attack and a falling pitch.
 */
export function playVowelO(pitch = 110, duration = 0.22, volume = 0.35): void {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime;

  const src = ctx.createOscillator();
  src.type = 'sawtooth';
  src.frequency.setValueAtTime(pitch * 1.12, t0);
  src.frequency.exponentialRampToValueAtTime(pitch * 0.9, t0 + duration);

  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(volume, t0 + 0.025);
  out.gain.setValueAtTime(volume, t0 + duration * 0.6);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  out.connect(ctx.destination);

  for (const [freq, gain, bw] of O_FORMANTS) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = freq / bw;
    const g = ctx.createGain();
    g.gain.value = gain * 4; // band-pass filters lose a lot of level
    src.connect(bp).connect(g).connect(out);
  }

  src.start(t0);
  src.stop(t0 + duration + 0.02);
}
