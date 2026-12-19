// AI walk-cycle row (magenta bg, big fake pixels) -> native-resolution pixel sheet in the reference's palette.
// Usage: node walk-to-sheet.mjs <raw.png> <reference.png> <out.png> [frames=4]
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [rawPath, refPath, outPath, nFrames = '4'] = process.argv.slice(2);
const N = Number(nFrames);
const raw = PNG.sync.read(fs.readFileSync(rawPath));
const ref = PNG.sync.read(fs.readFileSync(refPath));
const W = raw.width, H = raw.height;

// Reference palette + bounds.
const pal = new Map();
let rx0 = 1e9, ry0 = 1e9, rx1 = -1, ry1 = -1;
for (let y = 0; y < ref.height; y++) for (let x = 0; x < ref.width; x++) {
  const i = (y * ref.width + x) * 4;
  if (ref.data[i + 3] < 128) continue;
  pal.set(`${ref.data[i]},${ref.data[i + 1]},${ref.data[i + 2]}`, [ref.data[i], ref.data[i + 1], ref.data[i + 2]]);
  rx0 = Math.min(rx0, x); rx1 = Math.max(rx1, x); ry0 = Math.min(ry0, y); ry1 = Math.max(ry1, y);
}
const palette = [...pal.values()];
const refH = ry1 - ry0 + 1;
const refBottom = ry1;
const refCx = (rx0 + rx1) / 2;

// Foreground mask (not magenta-ish).
const fg = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) {
  const r = raw.data[i * 4], g = raw.data[i * 4 + 1], b = raw.data[i * 4 + 2];
  fg[i] = Math.min(r, b) - g > 60 ? 0 : 1;
}
// Frame column ranges: split by empty columns, keep the N widest runs.
const colHas = [];
for (let x = 0; x < W; x++) { let c = 0; for (let y = 0; y < H; y++) c += fg[y * W + x]; colHas.push(c > 2); }
let runs = [];
for (let x = 0; x < W; x++) {
  if (!colHas[x]) continue;
  let e = x; while (e + 1 < W && colHas[e + 1]) e++;
  runs.push([x, e]); x = e;
}
runs = runs.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, N).sort((a, b) => a[0] - b[0]);
if (runs.length !== N) throw new Error(`Found ${runs.length} frames`);
const boxes = runs.map(([x0, x1]) => {
  let y0 = 1e9, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = x0; x <= x1; x++) if (fg[y * W + x]) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, x1, y0, y1 };
});
// One scale for all frames: the tallest frame maps to the reference height.
// One scale for all frames from the body width (arms out in every front frame); legs may reach lower than the reference.
const widths = boxes.map((b) => b.x1 - b.x0 + 1).sort((a, c) => a - c);
const cell = (widths[widths.length >> 1]) / (rx1 - rx0 + 1);
const headTop = Math.min(...boxes.map((b) => b.y0));
console.log('frames', boxes.map((b) => `${b.x0}-${b.x1}x${b.y0}-${b.y1}`).join(' '), 'cell', cell.toFixed(2));

const nearest = (r, g, b) => {
  let best = palette[0], bd = 1e18;
  for (const p of palette) { const d = (p[0] - r) ** 2 * 3 + (p[1] - g) ** 2 * 4 + (p[2] - b) ** 2 * 2; if (d < bd) { bd = d; best = p; } }
  return best;
};

const FRAME = ref.width;
const out = new PNG({ width: FRAME * N, height: ref.height });
boxes.forEach((b, f) => {
  const w = Math.round((b.x1 - b.x0 + 1) / cell), h = Math.round((b.y1 - b.y0 + 1) / cell);
  // Head centre: centre of the top 30% rows, keeps the torso steady across frames.
  let hx0 = 1e9, hx1 = -1;
  for (let y = b.y0; y < b.y0 + (b.y1 - b.y0) * 0.3; y++) for (let x = b.x0; x <= b.x1; x++) if (fg[y * W + x]) { hx0 = Math.min(hx0, x); hx1 = Math.max(hx1, x); }
  const headCx = ((hx0 + hx1) / 2 - b.x0) / cell;
  const ox = f * FRAME + Math.round(refCx - headCx);
  const oy = ry0 + Math.round((b.y0 - headTop) / cell); // head top locked to the reference's, small AI bob kept
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
    // Sample the central part of the source cell; majority foreground decides the alpha, median-ish colour the rest.
    const sx0 = b.x0 + (dx + 0.25) * cell, sx1 = b.x0 + (dx + 0.75) * cell;
    const sy0 = b.y0 + (dy + 0.25) * cell, sy1 = b.y0 + (dy + 0.75) * cell;
    let n = 0, on = 0; const cols = [];
    for (let y = Math.floor(sy0); y < Math.ceil(sy1); y++) for (let x = Math.floor(sx0); x < Math.ceil(sx1); x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      n++; const i = y * W + x;
      if (fg[i]) { on++; cols.push([raw.data[i * 4], raw.data[i * 4 + 1], raw.data[i * 4 + 2]]); }
    }
    if (!n || on * 2 < n) continue;
    cols.sort((a, c) => (a[0] + a[1] + a[2]) - (c[0] + c[1] + c[2]));
    const m = cols[cols.length >> 1];
    const [r, g, bl] = nearest(m[0], m[1], m[2]);
    const tx = ox + dx, ty = oy + dy;
    if (tx < f * FRAME || tx >= (f + 1) * FRAME || ty < 0 || ty >= out.height) continue;
    const o = (ty * out.width + tx) * 4;
    out.data[o] = r; out.data[o + 1] = g; out.data[o + 2] = bl; out.data[o + 3] = 255;
  }
});
fs.writeFileSync(outPath, PNG.sync.write(out));

// Preview x6 on light grey, with the reference first.
const S = 6, PW = (FRAME * (N + 1)) * S, PH = out.height * S;
const prev = new PNG({ width: PW, height: PH });
for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
  const sx = Math.floor(x / S), sy = Math.floor(y / S);
  const o = (y * PW + x) * 4;
  let src = null;
  if (sx < FRAME) { const i = (sy * ref.width + sx) * 4; if (ref.data[i + 3] > 127) src = ref.data.subarray(i, i + 3); }
  else { const i = (sy * out.width + sx - FRAME) * 4; if (out.data[i + 3]) src = out.data.subarray(i, i + 3); }
  const bg = (sx % FRAME === 0) ? 150 : 205;
  prev.data[o] = src ? src[0] : bg; prev.data[o + 1] = src ? src[1] : bg; prev.data[o + 2] = src ? src[2] : bg; prev.data[o + 3] = 255;
}
fs.writeFileSync(outPath.replace(/\.png$/, '_preview.png'), PNG.sync.write(prev));
console.log('Wrote', outPath);
