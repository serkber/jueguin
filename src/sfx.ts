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

// ---------------------------------------------------------------------------
// Game feedback blips (combat, pickups, doors): short synth envelopes, no asset files
// ---------------------------------------------------------------------------

/** One oscillator sweeping from `f0` to `f1` Hz over `duration` s. */
function blip(type: OscillatorType, f0: number, f1: number, duration: number, volume: number, delay = 0): void {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + duration);
  const g = ctx.createGain();
  g.gain.setValueAtTime(Math.max(0.0002, volume), t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(g).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

/** Short noise burst through a band-pass (whooshes and impacts). */
function noiseBurst(freq: number, duration: number, volume: number, delay = 0): void {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + delay;
  const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = freq;
  bp.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.value = volume;
  src.connect(bp).connect(g).connect(ctx.destination);
  src.start(t0);
}

export type GameSfx = 'swing' | 'hit' | 'hurt' | 'die' | 'pickup' | 'heal' | 'door' | 'windup';

/** Plays one of the game's feedback sounds. */
export function playSfx(kind: GameSfx): void {
  switch (kind) {
    case 'swing': noiseBurst(2200, 0.09, 0.25); break;
    case 'hit': blip('square', 320, 90, 0.09, 0.18); noiseBurst(900, 0.06, 0.3); break;
    case 'hurt': blip('sawtooth', 260, 70, 0.22, 0.2); break;
    case 'die': blip('square', 220, 40, 0.35, 0.18); noiseBurst(500, 0.25, 0.3, 0.05); break;
    case 'pickup': blip('triangle', 660, 990, 0.08, 0.22); blip('triangle', 990, 1320, 0.1, 0.22, 0.08); break;
    case 'heal': blip('sine', 520, 780, 0.12, 0.25); blip('sine', 780, 1040, 0.16, 0.25, 0.1); break;
    case 'door': blip('triangle', 140, 70, 0.4, 0.3); noiseBurst(300, 0.35, 0.25); break;
    case 'windup': blip('sine', 180, 360, 0.18, 0.12); break;
  }
}
