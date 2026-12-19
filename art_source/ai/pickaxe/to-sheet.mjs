// Turns a raw AI sprite sheet render into a native-resolution pixel sheet:
// background removed (alpha or magenta key), pixel size detected, one sample per pixel block (block mode),
// colors snapped to the character's palette, cells cut and laid out in one row, plus an x6 preview.
// Usage: node to-sheet.mjs <raw.png> <palette.png> <cols> <rows> <outPrefix> [pixelSize]
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [rawPath, palPath, colsArg, rowsArg, outPrefix, sizeArg] = process.argv.slice(2);
const COLS = Number(colsArg), ROWS = Number(rowsArg);
const src = PNG.sync.read(fs.readFileSync(rawPath));
const W = src.width, H = src.height, D = src.data;

// Palette of the original character (opaque pixels).
const palImg = PNG.sync.read(fs.readFileSync(palPath));
const palette = [];
{
  const seen = new Set();
  for (let i = 0; i < palImg.data.length; i += 4) {
    if (palImg.data[i + 3] < 128) continue;
    const k = palImg.data.slice(i, i + 3).join();
    if (!seen.has(k)) { seen.add(k); palette.push([palImg.data[i], palImg.data[i + 1], palImg.data[i + 2]]); }
  }
}
// Pickaxe colors the character palette lacks: iron greys and handle browns.
palette.push([70, 74, 82], [112, 118, 128], [160, 166, 176], [210, 214, 220], [92, 58, 34], [138, 92, 52], [178, 128, 76]);

// Background mask: transparent, or magenta-ish connected to the border.
const bg = new Uint8Array(W * H);
const hasAlpha = (() => { for (let i = 3; i < D.length; i += 4) if (D[i] < 128) return true; return false; })();
if (hasAlpha) {
  for (let p = 0; p < W * H; p++) bg[p] = D[p * 4 + 3] < 128 ? 1 : 0;
} else {
  const isMag = (p) => { const r = D[p * 4], g = D[p * 4 + 1], b = D[p * 4 + 2]; return r > 150 && b > 150 && g < 110 && Math.abs(r - b) < 90; };
  const stack = [];
  for (let x = 0; x < W; x++) { stack.push(x, (H - 1) * W + x); }
  for (let y = 0; y < H; y++) { stack.push(y * W, y * W + W - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (bg[p] || !isMag(p)) continue;
    bg[p] = 1;
    const x = p % W, y = (p / W) | 0;
    if (x > 0) stack.push(p - 1); if (x < W - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - W); if (y < H - 1) stack.push(p + W);
  }
  // Enclosed magenta holes (between arm and body) too.
  for (let p = 0; p < W * H; p++) if (isMag(p)) bg[p] = 1;
  // Grid lines the model drew anyway: rows / columns that are mostly dark become background.
  const dark = (p) => D[p * 4] + D[p * 4 + 1] + D[p * 4 + 2] < 90;
  for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (dark(y * W + x)) n++; if (n > W * 0.5) for (let x = 0; x < W; x++) bg[y * W + x] = 1; }
  for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < H; y++) if (dark(y * W + x)) n++; if (n > H * 0.5) for (let y = 0; y < H; y++) bg[y * W + x] = 1; }
  // Line pixels next to them (anti-aliased edges) too: dark pixels touching a removed line.
  for (let pass = 0; pass < 2; pass++) for (let p = 0; p < W * H; p++) if (!bg[p] && dark(p)) {
    const x = p % W; if ((x > 0 && bg[p - 1] && dark(p - 1)) || (x < W - 1 && bg[p + 1] && dark(p + 1)) || (p >= W && bg[p - W] && dark(p - W)) || (p + W < W * H && bg[p + W] && dark(p + W))) bg[p] = 1;
  }
}

// Pixel size: the block size (and phase) whose blocks are most uniform.
function blockError(S, ox, oy) {
  let err = 0, n = 0;
  for (let y = oy; y + S <= H; y += S * 3) for (let x = ox; x + S <= W; x += S * 3) {
    const c = (y + (S >> 1)) * W + x + (S >> 1);
    if (bg[c]) continue;
    for (const [dx, dy] of [[0, 0], [S - 1, 0], [0, S - 1], [S - 1, S - 1]]) {
      const q = (y + dy) * W + x + dx;
      err += Math.abs(D[c * 4] - D[q * 4]) + Math.abs(D[c * 4 + 1] - D[q * 4 + 1]) + Math.abs(D[c * 4 + 2] - D[q * 4 + 2]) + (bg[q] ? 200 : 0);
      n++;
    }
  }
  return n ? err / n : 1e9;
}
// Without a given size: the largest size whose edge grid fits almost as well as the best one (divisors fit too).
function edgeScore(S) {
  const diff = (a, b) => Math.abs(D[a * 4] - D[b * 4]) + Math.abs(D[a * 4 + 1] - D[b * 4 + 1]) + Math.abs(D[a * 4 + 2] - D[b * 4 + 2]) + Math.abs(D[a * 4 + 3] - D[b * 4 + 3]);
  const ex = new Float64Array(S); let T = 0;
  for (let y = 0; y < H; y += 2) for (let x = 1; x < W; x++) if (diff(y * W + x, y * W + x - 1) > 60) { ex[x % S]++; T++; }
  return Math.max(...ex) / T;
}
let sizes = [];
if (sizeArg) sizes = [Number(sizeArg)];
else {
  const scores = []; for (let s = 2; s <= 16; s++) scores.push([s, edgeScore(s)]);
  const top = Math.max(...scores.map((x) => x[1]));
  sizes = [Math.max(...scores.filter((x) => x[1] >= top * 0.9).map((x) => x[0]))];
}
let best = null;
for (const S of sizes) for (let ox = 0; ox < S; ox++) for (let oy = 0; oy < S; oy++) {
  const e = blockError(S, ox, oy);
  if (!best || e < best.e) best = { S, ox, oy, e };
}
const { S, ox, oy } = best;
console.log(`pixel size ${S}, phase ${ox},${oy}, err ${best.e.toFixed(1)}`);

// Downscale: mode of each block's colors (after palette snap), background if most of the block is background.
const nearest = (r, g, b) => {
  let bi = 0, bd = 1e9;
  for (let i = 0; i < palette.length; i++) {
    const [pr, pg, pb] = palette[i];
    const d = (r - pr) ** 2 * 0.3 + (g - pg) ** 2 * 0.59 + (b - pb) ** 2 * 0.11;
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
};
const nw = Math.floor((W - ox) / S), nh = Math.floor((H - oy) / S);
const small = new PNG({ width: nw, height: nh });
for (let by = 0; by < nh; by++) for (let bx = 0; bx < nw; bx++) {
  const counts = new Map(); let bgN = 0, tot = 0;
  const m = Math.max(1, S >> 2); // skip block borders (anti-aliasing)
  for (let y = oy + by * S + m; y < oy + (by + 1) * S - m; y++) for (let x = ox + bx * S + m; x < ox + (bx + 1) * S - m; x++) {
    const p = y * W + x; tot++;
    if (bg[p]) { bgN++; continue; }
    const k = nearest(D[p * 4], D[p * 4 + 1], D[p * 4 + 2]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const o = (by * nw + bx) * 4;
  if (bgN * 2 >= tot) continue;
  let bk = 0, bc = -1; for (const [k, c] of counts) if (c > bc) { bc = c; bk = k; }
  [small.data[o], small.data[o + 1], small.data[o + 2]] = palette[bk]; small.data[o + 3] = 255;
}

// Cells: equal split of the native image, each trimmed to the shared frame box.
const cw = nw / COLS, ch = nh / ROWS;
const cells = [];
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const x0 = Math.round(c * cw), y0 = Math.round(r * ch), x1 = Math.round((c + 1) * cw), y1 = Math.round((r + 1) * ch);
  cells.push({ x0, y0, w: x1 - x0, h: y1 - y0 });
}
// Bounding box of content per cell; frames are aligned on the bottom (feet) and the horizontal cell position.
let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
const boxes = cells.map((cell) => {
  let a = 1e9, b = 1e9, e = -1, f = -1;
  for (let y = 0; y < cell.h; y++) for (let x = 0; x < cell.w; x++)
    if (small.data[((cell.y0 + y) * nw + cell.x0 + x) * 4 + 3]) { a = Math.min(a, x); b = Math.min(b, y); e = Math.max(e, x); f = Math.max(f, y); }
  if (e >= 0) { minX = Math.min(minX, a); minY = Math.min(minY, b); maxX = Math.max(maxX, e); maxY = Math.max(maxY, f); }
  return { a, b, e, f };
});
const FW = maxX - minX + 1, FH = maxY - minY + 1;
const sheet = new PNG({ width: FW * cells.length, height: FH });
cells.forEach((cell, i) => {
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const sx = cell.x0 + minX + x, sy = cell.y0 + minY + y;
    if (sx >= cell.x0 + cell.w || sy >= cell.y0 + cell.h) continue;
    const s = (sy * nw + sx) * 4, d = (y * sheet.width + i * FW + x) * 4;
    for (let k = 0; k < 4; k++) sheet.data[d + k] = small.data[s + k];
  }
});
fs.writeFileSync(`${outPrefix}_sheet.png`, PNG.sync.write(sheet));

// x6 preview on a light grey background with cell separators.
const Z = 6, pv = new PNG({ width: sheet.width * Z, height: sheet.height * Z });
for (let y = 0; y < pv.height; y++) for (let x = 0; x < pv.width; x++) {
  const s = (((y / Z) | 0) * sheet.width + ((x / Z) | 0)) * 4, d = (y * pv.width + x) * 4;
  const sep = (x % (FW * Z)) === 0;
  if (sheet.data[s + 3]) { pv.data[d] = sheet.data[s]; pv.data[d + 1] = sheet.data[s + 1]; pv.data[d + 2] = sheet.data[s + 2]; }
  else { const v = sep ? 150 : 214; pv.data[d] = v; pv.data[d + 1] = v; pv.data[d + 2] = v; }
  pv.data[d + 3] = 255;
}
fs.writeFileSync(`${outPrefix}_preview.png`, PNG.sync.write(pv));
console.log(`native ${nw}x${nh}, frame ${FW}x${FH}, sheet ${sheet.width}x${sheet.height}`);
