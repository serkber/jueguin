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

type Formants = ReadonlyArray<[number, number, number]>;

/** Formants (Hz, relative gain, bandwidth Hz) of the five vowels, male voice. */
const VOWEL_FORMANTS: Record<'a' | 'e' | 'i' | 'o' | 'u', Formants> = {
  a: [[730, 1.0, 90], [1090, 0.5, 110], [2440, 0.08, 160]],
  e: [[530, 1.0, 80], [1840, 0.35, 120], [2480, 0.08, 160]],
  i: [[270, 1.0, 60], [2290, 0.25, 120], [3010, 0.06, 180]],
  o: [[500, 1.0, 80], [850, 0.5, 100], [2500, 0.08, 150]],
  u: [[300, 1.0, 60], [870, 0.35, 90], [2240, 0.05, 150]],
};

/** One voiced vowel: a sawtooth glottal source through band-pass filters at its formants, falling pitch. */
function playVowel(formants: Formants, pitch: number, duration: number, volume: number, delay = 0): void {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + delay;

  const src = ctx.createOscillator();
  src.type = 'sawtooth';
  src.frequency.setValueAtTime(pitch * 1.12, t0);
  src.frequency.exponentialRampToValueAtTime(pitch * 0.9, t0 + duration);

  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), t0 + 0.025);
  out.gain.setValueAtTime(Math.max(0.0002, volume), t0 + duration * 0.6);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  out.connect(ctx.destination);

  for (const [freq, gain, bw] of formants) {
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

/**
 * Says a short "O!" with a voice of fundamental `pitch` Hz (an old man ~110 Hz).
 */
export function playVowelO(pitch = 110, duration = 0.22, volume = 0.35): void {
  playVowel(VOWEL_FORMANTS.o, pitch, duration, volume);
}

/** Vowel groups of `text` (one syllable each; accents folded, y counts as i), punctuation as pauses. */
function syllables(text: string): Array<keyof typeof VOWEL_FORMANTS | 'pause'> {
  const plain = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/y/g, 'i');
  const out: Array<keyof typeof VOWEL_FORMANTS | 'pause'> = [];
  let inVowel = false;
  for (const ch of plain) {
    if ('aeiou'.includes(ch)) {
      if (!inVowel) out.push(ch as keyof typeof VOWEL_FORMANTS);
      inVowel = true;
    } else {
      inVowel = false;
      if (',.;:!?…'.includes(ch) && out.length > 0 && out[out.length - 1] !== 'pause') out.push('pause');
    }
  }
  while (out[out.length - 1] === 'pause') out.pop();
  return out;
}

export interface VoiceOptions {
  /** 'synth': formant babble, one syllable per vowel group; 'speech': the browser's text-to-speech. */
  voice: 'synth' | 'speech';
  pitch: number;
  /** Syllables per second. */
  rate: number;
  /** Pitch change per syllable in %. */
  rise: number;
  volume: number;
}

/**
 * Says `text` and returns about how long it takes (s). The synth voice schedules every syllable on the audio clock
 * right away; the speech voice's length is estimated (and it is cut off when the page closes the sequence).
 * Silent until the page had a user gesture (browser rule); the returned length is the same either way.
 */
export function sayText(text: string, o: VoiceOptions): number {
  const step = 1 / Math.max(0.1, o.rate);
  if (o.voice === 'speech') {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const estimate = Math.max(0.4, syllables(text).length * step * 0.8 + words * 0.05);
    if (typeof speechSynthesis !== 'undefined' && text.trim()) {
      const u = new SpeechSynthesisUtterance(text);
      u.pitch = Math.max(0, Math.min(2, o.pitch / 150));
      u.rate = Math.max(0.3, Math.min(3, o.rate / 4));
      u.volume = Math.max(0, Math.min(1, o.volume * 2.5));
      speechSynthesis.speak(u);
    }
    return estimate;
  }
  const parts = syllables(text);
  let t = 0;
  let voiced = 0;
  for (const part of parts) {
    if (part === 'pause') {
      t += step;
      continue;
    }
    playVowel(VOWEL_FORMANTS[part], o.pitch * (1 + (voiced * o.rise) / 100), Math.min(0.3, step * 0.75), o.volume, t);
    voiced++;
    t += step;
  }
  return parts.length > 0 ? t : 0;
}

/** Stops any text-to-speech still talking (synth syllables are short and just finish). */
export function stopSpeech(): void {
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}
