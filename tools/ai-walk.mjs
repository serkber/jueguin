// Asset tool: builds a SNES-style 3-frame walk cycle from ONE neutral standing frame per direction, at pixel level,
// so the head and the torso stay identical in every frame (no AI redraw, no jitter).
// Input: a sheet with the 4 neutral views in one row, in this order: down, left, right, up (e.g. tools/ai-sheet.mjs).
// Output: a 3x4 sheet, rows down, left, right, up; columns step A, neutral, step B. Play it as A, N, B, N.
//   - The waist is the first row (from the middle down) with at least --waist-min "jeans" pixels (blue-ish colors),
//     or --waist <row> for every frame.
//   - Front / back views: in each step the lower half of one leg (screen-left in A, screen-right in B) is lifted
//     --lift px, and the upper body drops --bob px.
//   - Side views: the neutral's legs are one merged blob, so the legs are redrawn as clean shapes (4px trousers and a
//     shoe in the sheet's jeans / shoe colors), also in the neutral frame. In a step the feet are --stride px apart from
//     the hips; the far leg is one shade darker and steps forward in A, back in B.
//   - Finally the outline is rebuilt around the new silhouette with the darkest color.
// Writes <out> and <out without .png>_preview.png (x6 on light grey).
//
// Usage: node tools/ai-walk.mjs <neutral-sheet.png> --out <walk-sheet.png> [--frame 32x48] [--lift 2] [--bob 1]
//          [--stride 3] [--waist <row>] [--waist-min 3] [--no-outline]

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const positional = [];
const opts = {};
const flags = new Set(['no-outline']);
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) {
    const key = args[i].slice(2);
    opts[key] = flags.has(key) ? true : args[++i];
  } else positional.push(args[i]);
}
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);
const INPUT = positional[0];
const OUT = opt('out', null);
if (!INPUT || !OUT) {
  console.error('Usage: node tools/ai-walk.mjs <neutral-sheet.png> --out <walk-sheet.png> [--lift 2] [--bob 1] [--stride 3]');
  process.exit(1);
}
const [FW, FH] = String(opt('frame', '32x48')).split('x').map(Number);
const LIFT = Number(opt('lift', 2));
const BOB = Number(opt('bob', 1));
const STRIDE = Number(opt('stride', 3));
const WAIST = opts.waist !== undefined ? Number(opts.waist) : null;
// Pixel scale of the drawn parts (leg width, shoe size) relative to a 48px-tall frame: 2 at 64x96.
const S = Math.max(1, Math.round(FH / 48));
const WAIST_MIN = Number(opt('waist-min', 3 * S));
// Lineless sprites: no outline is rebuilt and the side legs are told apart by shade only.
const NO_OUTLINE = !!opts['no-outline'];
const DIRS = ['down', 'left', 'right', 'up'];

const src = PNG.sync.read(fs.readFileSync(INPUT));

// ---------- Frames as RGBA arrays ----------
const blank = () => new Uint8Array(FW * FH * 4);
function readFrame(f) {
  const out = blank();
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const i = (y * src.width + f * FW + x) * 4, o = (y * FW + x) * 4;
    for (let k = 0; k < 4; k++) out[o + k] = src.data[i + k];
  }
  return out;
}
const get = (fr, x, y) => (x < 0 || y < 0 || x >= FW || y >= FH ? null : fr.subarray((y * FW + x) * 4, (y * FW + x) * 4 + 4));
const opaque = (fr, x, y) => { const p = get(fr, x, y); return !!p && p[3] > 0; };
const setPx = (fr, x, y, p) => { if (x < 0 || y < 0 || x >= FW || y >= FH) return; fr.set(p, (y * FW + x) * 4); };
const clearPx = (fr, x, y) => setPx(fr, x, y, [0, 0, 0, 0]);

// ---------- Palette helpers ----------
const palette = new Map();
for (let i = 0; i < src.data.length; i += 4) {
  if (!src.data[i + 3]) continue;
  palette.set((src.data[i] << 16) | (src.data[i + 1] << 8) | src.data[i + 2], [src.data[i], src.data[i + 1], src.data[i + 2]]);
}
const colors = [...palette.values()];
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const OUTLINE = colors.reduce((a, b) => (lum(b) < lum(a) ? b : a));
const isOutline = (p) => p[0] === OUTLINE[0] && p[1] === OUTLINE[1] && p[2] === OUTLINE[2];
const isJeans = (p) => p[2] > p[0] + 30 && !isOutline(p);
// One shade darker: the closest palette color to 70% of this one (never the outline unless nothing else fits).
const darkerCache = new Map();
function darker(p) {
  if (isOutline(p)) return p;
  const key = (p[0] << 16) | (p[1] << 8) | p[2];
  if (!darkerCache.has(key)) {
    const t = [p[0] * 0.7, p[1] * 0.7, p[2] * 0.7];
    let best = OUTLINE, bd = Infinity;
    for (const c of colors) {
      if (c === OUTLINE) continue;
      const d = (c[0] - t[0]) ** 2 + (c[1] - t[1]) ** 2 + (c[2] - t[2]) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    darkerCache.set(key, [best[0], best[1], best[2], 255]);
  }
  return darkerCache.get(key);
}

// ---------- Frame analysis ----------
function bounds(fr) {
  let top = FH, bottom = -1;
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) if (opaque(fr, x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  return { top, bottom };
}
function findWaist(fr, { top, bottom }) {
  if (WAIST !== null) return WAIST;
  for (let y = Math.round((top + bottom) / 2); y <= bottom; y++) {
    let n = 0;
    for (let x = 0; x < FW; x++) { const p = get(fr, x, y); if (p[3] && isJeans(p)) n++; }
    if (n >= WAIST_MIN) return y;
  }
  return Math.round(top + (bottom - top) * 0.7);
}
function legCenterX(fr, waist, bottom) {
  let sum = 0, n = 0;
  for (let y = waist; y <= bottom; y++) for (let x = 0; x < FW; x++) if (opaque(fr, x, y)) { sum += x; n++; }
  return n ? sum / n : FW / 2;
}

// ---------- Transforms ----------
function bobUpper(fr, waist, dy) {
  if (!dy) return fr;
  const out = fr.slice();
  for (let y = 0; y < waist; y++) for (let x = 0; x < FW; x++) clearPx(out, x, y);
  // Upper body moves down; it covers the top rows of the legs.
  for (let y = waist - 1; y >= 0; y--) for (let x = 0; x < FW; x++) {
    const p = get(fr, x, y);
    if (p[3]) setPx(out, x, y + dy, p);
  }
  return out;
}
// Front / back: lift the lower half of one leg (side = -1 screen-left, +1 screen-right).
function liftLeg(fr, waist, bottom, side) {
  const out = fr.slice();
  const cx = legCenterX(fr, waist, bottom);
  const knee = Math.round(waist + (bottom - waist) * 0.45);
  const inLeg = (x) => (side < 0 ? x < cx : x >= cx);
  for (let y = knee; y <= bottom; y++) for (let x = 0; x < FW; x++) if (inLeg(x)) clearPx(out, x, y);
  for (let y = knee; y <= bottom; y++) for (let x = 0; x < FW; x++) {
    if (!inLeg(x)) continue;
    const p = get(fr, x, y);
    if (p[3]) setPx(out, x, y - LIFT, p);
  }
  return out;
}
// Side, drawn legs: the neutral's leg blob merges both legs, so for side views the legs are redrawn as clean shapes
// (4px trousers + a shoe at 48px frames, scaled by S) in the sheet's own colors. stride 0 = standing. Skin pixels (a hand hanging down past
// the waist) are kept on top.
const nearestPal = (t) => colors.filter((c) => c !== OUTLINE).reduce((a, b) =>
  ((b[0] - t[0]) ** 2 + (b[1] - t[1]) ** 2 + (b[2] - t[2]) ** 2 < (a[0] - t[0]) ** 2 + (a[1] - t[1]) ** 2 + (a[2] - t[2]) ** 2 ? b : a));
const JEANS = [nearestPal([95, 125, 140]), nearestPal([48, 89, 124]), nearestPal([7, 43, 76])].map((c) => [...c, 255]);
const SHOE = [nearestPal([254, 254, 247]), nearestPal([184, 160, 132])].map((c) => [...c, 255]);
const isSkin = (p) => p[0] > 200 && p[1] > 100 && p[1] < 210 && p[2] < 170;
function drawSideLegs(fr, waist, bottom, facing, stride, farForward) {
  const out = fr.slice();
  for (let y = waist; y <= bottom; y++) for (let x = 0; x < FW; x++) clearPx(out, x, y);
  const cx = Math.round(legCenterX(fr, waist, bottom));
  // The shoe's rows end on the bottom row, or just above the outline row.
  const ankleY = bottom - 2 * S - (NO_OUTLINE ? 0 : 1);
  const O = [...OUTLINE, 255];
  const legW = 4 * S;
  const leg = (dir, dark) => {
    const hipX = cx + dir * S, ankleX = cx + dir * stride;
    for (let y = waist; y <= ankleY; y++) {
      const t = (y - waist) / Math.max(1, ankleY - waist);
      const mx = Math.round(hipX + (ankleX - hipX) * t);
      // Columns from the facing side to the back: lit edge (S), mid (2S), shade (S); the far leg is a shade darker.
      for (let k = 0; k < legW; k++) {
        const band = k < S ? 0 : k < 3 * S ? 1 : 2;
        const shade = dark ? JEANS[Math.min(2, band + 1)] : JEANS[band];
        setPx(out, mx + facing * (2 * S - 1 - k), y, shade);
      }
      if (!dark && !NO_OUTLINE) setPx(out, mx + facing * (2 * S - 1 - legW), y, O); // separates the front leg
    }
    // Shoe: 2S rows, toe pointing to the facing side, heel and sole in the shade color.
    for (let k = -2 * S; k <= 3 * S; k++) {
      const x = ankleX + facing * k;
      for (let r = 1; r <= 2 * S; r++) {
        const sole = r > S || k < -S || dark;
        setPx(out, x, ankleY + r, sole ? SHOE[1] : SHOE[0]);
      }
    }
  };
  // The far leg (darker) first, the near leg over it. farForward: the far leg is the one stepping forward.
  leg(farForward ? facing : -facing, true);
  leg(farForward ? -facing : facing, false);
  // Only just below the waist: lower down, orange-ish pixels are rips in the jeans, not a hand.
  for (let y = waist; y <= waist + 2 * S; y++) for (let x = 0; x < FW; x++) { const p = get(fr, x, y); if (p[3] && isSkin(p)) setPx(out, x, y, p); }
  return out;
}
// Rebuild the outline: every empty pixel touching a non-outline pixel becomes outline; drop outline pixels left
// floating with no body pixel around them.
function fixOutline(fr) {
  if (NO_OUTLINE) return fr;
  const out = fr.slice();
  const O = [...OUTLINE, 255];
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    if (opaque(fr, x, y)) continue;
    const n = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const p = get(fr, x + dx, y + dy); return p && p[3] && !isOutline(p); });
    if (n) setPx(out, x, y, O);
  }
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const p = get(out, x, y);
    if (!p[3] || !isOutline(p)) continue;
    let body = false;
    for (let dy = -1; dy <= 1 && !body; dy++) for (let dx = -1; dx <= 1; dx++) {
      const q = get(out, x + dx, y + dy);
      if (q && q[3] && !isOutline(q)) { body = true; break; }
    }
    if (!body) clearPx(out, x, y);
  }
  return out;
}

// ---------- Build ----------
const sheet = new PNG({ width: FW * 3, height: FH * 4 });
// Side views get their legs redrawn, so they share one waist (the mean of the front and back ones): otherwise the left
// and right walks end up with different leg lengths when the shirt hangs differently in each render.
const frontWaists = [0, 3].map((r) => { const fr = readFrame(r); return findWaist(fr, bounds(fr)); });
const SIDE_WAIST = Math.round((frontWaists[0] + frontWaists[1]) / 2);
DIRS.forEach((dir, r) => {
  const neutral = readFrame(r);
  const b = bounds(neutral);
  const waist = dir === 'left' || dir === 'right' ? SIDE_WAIST : findWaist(neutral, b);
  let a, c, n = neutral;
  if (dir === 'down' || dir === 'up') {
    a = liftLeg(neutral, waist, b.bottom, -1);
    c = liftLeg(neutral, waist, b.bottom, +1);
  } else {
    const facing = dir === 'left' ? -1 : 1;
    a = drawSideLegs(neutral, waist, b.bottom, facing, STRIDE, true);
    c = drawSideLegs(neutral, waist, b.bottom, facing, STRIDE, false);
    n = fixOutline(drawSideLegs(neutral, waist, b.bottom, facing, 0, false));
  }
  a = fixOutline(bobUpper(a, waist, BOB));
  c = fixOutline(bobUpper(c, waist, BOB));
  [a, n, c].forEach((fr, col) => {
    for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
      const o = ((r * FH + y) * sheet.width + col * FW + x) * 4;
      sheet.data.set(get(fr, x, y), o);
    }
  });
  console.log(`  ${dir}: waist row ${waist}, legs ${waist}-${b.bottom}`);
});
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(sheet));

const Z = 6, prev = new PNG({ width: sheet.width * Z, height: sheet.height * Z });
for (let y = 0; y < prev.height; y++) for (let x = 0; x < prev.width; x++) {
  const i = (((y / Z) | 0) * sheet.width + ((x / Z) | 0)) * 4, o = (y * prev.width + x) * 4;
  const a = sheet.data[i + 3] > 0;
  prev.data[o] = a ? sheet.data[i] : 205; prev.data[o + 1] = a ? sheet.data[i + 1] : 208;
  prev.data[o + 2] = a ? sheet.data[i + 2] : 212; prev.data[o + 3] = 255;
}
const prevPath = OUT.replace(/\.png$/i, '') + '_preview.png';
fs.writeFileSync(prevPath, PNG.sync.write(prev));
console.log(`${INPUT} -> ${OUT} (${sheet.width}x${sheet.height}) + ${prevPath}`);
