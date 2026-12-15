// Asset tool: turns an AI turnaround render (several views of one character in a row on a flat background) into a
// real low-res pixel art spritesheet: one frame per view, every view at the same scale, one shared palette.
//   1. Removes the background: flood fill from the image border over colors close to the border's median color.
//   2. Finds the views: runs of columns that hold foreground pixels, separated by empty gaps (the widest --frames runs).
//   3. Scales every view by the same factor so the tallest one is --char-h px tall: each output pixel takes the most
//      common color of the inner area of its source cell (ignores the soft edges between the render's "pixels").
//      With --grid adaptive (default) the cells follow the render's own color edges instead of a uniform block.
//   4. Reduces all frames to one shared palette of --colors colors (k-means).
//   5. Adds a 1px outline around the silhouette with the darkest palette color (--no-outline to skip).
//   6. Anchors each view bottom-center in a --frame WxH cell and writes the sheet plus an upscaled preview.
// Output: art_source/ai/<name>/<name>_sheet.png (transparent) and <name>_preview.png (x--zoom on light grey).
//
// Usage: node tools/ai-sheet.mjs <render.png> [--name id] [--frame 32x48] [--frames 4] [--char-h 46]
//          [--colors 16] [--tolerance 40] [--hole-tolerance 20] [--zoom 6] [--no-outline]
//          (raise --tolerance to also drop a soft ground shadow that touches the border-connected background)
//          [--strip-outline] (lineless: remove the render's dark contour, turn lines between clothes into shadow)
//          [--strip-passes 2] (outer contour layers removed by --strip-outline)
//          [--grid adaptive|uniform] (adaptive: output pixel borders snap to the render's own color edges)
//          [--block <n>] (fixed source px per output px instead of --char-h: same scale across several renders)
//          [--palette <file.json>] (fixed hand-picked palette: array of "#rrggbb" or { name, hex }; the darkest
//          one is the outline)
//          [--palette-from <sheet.png>] (reuse the opaque colors of an existing sheet instead of k-means)
//          [--mirror] (also append the frames mirrored horizontally, e.g. a right walk from a left walk)
//          [--out <file.png>] (sheet path; default art_source/ai/<name>/<name>_sheet.png)

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const flags = new Set(['no-outline', 'mirror', 'strip-outline']);
const positional = [];
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    if (flags.has(key)) opts[key] = true;
    else opts[key] = args[++i];
  } else positional.push(a);
}
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);

const INPUT = positional[0];
if (!INPUT) {
  console.error('Usage: node tools/ai-sheet.mjs <render.png> [--name id] [--frame 32x48] [--frames 4] [--char-h 46] [--colors 16]');
  process.exit(1);
}
const NAME = opt('name', path.basename(INPUT, '.png'));
const [FW, FH] = String(opt('frame', '32x48')).split('x').map(Number);
const FRAMES = Number(opt('frames', 4));
// --strip-outline removes the render's own dark contour (lineless sprites) and implies --no-outline.
const STRIP_OUTLINE = !!opts['strip-outline'];
const OUTLINE = !opts['no-outline'] && !STRIP_OUTLINE;
// Outer contour layers to remove (the render's line gets thicker in output pixels at higher resolutions).
const STRIP_PASSES = Number(opt('strip-passes', 2));
// Leave room for the outline (1px on each side) inside the frame.
const CHAR_H = Number(opt('char-h', FH - (OUTLINE ? 2 : 0)));
const COLORS = Number(opt('colors', 16));
const TOLERANCE = Number(opt('tolerance', 40));
// Holes are matched anywhere in the image, so keep this low: light clothes (a cream t-shirt) sit close to a grey bg.
const HOLE_TOLERANCE = Number(opt('hole-tolerance', 20));
const ZOOM = Number(opt('zoom', 6));
const BLOCK = opts.block !== undefined ? Number(opts.block) : null;
const PALETTE_FROM = opt('palette-from', null);
const PALETTE = opt('palette', null);
const MIRROR = !!opts.mirror;
const GRID = opt('grid', 'adaptive'); // adaptive | uniform

const src = PNG.sync.read(fs.readFileSync(INPUT));
const { width: W, height: H, data: D } = src;

// ---------- 1. Background removal ----------
function borderMedian() {
  const rs = [], gs = [], bs = [];
  const push = (x, y) => { const i = (y * W + x) * 4; rs.push(D[i]); gs.push(D[i + 1]); bs.push(D[i + 2]); };
  for (let x = 0; x < W; x++) { push(x, 0); push(x, H - 1); }
  for (let y = 0; y < H; y++) { push(0, y); push(W - 1, y); }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  return [med(rs), med(gs), med(bs)];
}
const bg = borderMedian();
const near = (i, tol) => {
  const dr = D[i] - bg[0], dg = D[i + 1] - bg[1], db = D[i + 2] - bg[2];
  return dr * dr + dg * dg + db * db <= tol * tol;
};
const fg = new Uint8Array(W * H).fill(1);
{
  const stack = [];
  const seed = (x, y) => { const p = y * W + x; if (fg[p] && near(p * 4, TOLERANCE)) { fg[p] = 0; stack.push(p); } };
  for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
  for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
  while (stack.length) {
    const p = stack.pop();
    const x = p % W, y = (p / W) | 0;
    if (x > 0) seed(x - 1, y);
    if (x < W - 1) seed(x + 1, y);
    if (y > 0) seed(x, y - 1);
    if (y < H - 1) seed(x, y + 1);
  }
  // Background seen through holes (between the arms and the body): only colors very close to it.
  for (let p = 0; p < W * H; p++) if (fg[p] && near(p * 4, HOLE_TOLERANCE)) fg[p] = 0;
}

// ---------- 2. Find the views ----------
const colCount = new Int32Array(W);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fg[y * W + x]) colCount[x]++;
const MIN_COL = 3; // columns with fewer foreground pixels count as empty (noise)
let runs = [];
for (let x = 0; x < W;) {
  if (colCount[x] < MIN_COL) { x++; continue; }
  const x0 = x;
  while (x < W && colCount[x] >= MIN_COL) x++;
  runs.push([x0, x]);
}
// Merge runs split by tiny gaps (a thin gap between an arm and the body), then keep the widest ones.
const MERGE_GAP = Math.round(W * 0.01);
runs = runs.reduce((acc, r) => {
  const last = acc[acc.length - 1];
  if (last && r[0] - last[1] <= MERGE_GAP) last[1] = r[1];
  else acc.push([...r]);
  return acc;
}, []);
runs = runs.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, FRAMES).sort((a, b) => a[0] - b[0]);
if (runs.length < FRAMES) {
  console.error(`Found only ${runs.length} views (expected ${FRAMES}). Try a different --tolerance.`);
  process.exit(1);
}
const views = runs.map(([x0, x1]) => {
  let y0 = H, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) if (fg[y * W + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, x1, y0, y1: y1 + 1 };
});

// ---------- 3. Downscale (same factor for every view) ----------
const tallest = Math.max(...views.map((v) => v.y1 - v.y0));
const block = BLOCK || tallest / CHAR_H; // source px per output px
const q = (v) => v >> 3; // 5-bit quantization for the color vote
const EDGE = 60; // summed RGB difference that counts as a color edge between two source pixels
const cdiff = (i, j) => Math.abs(D[i] - D[j]) + Math.abs(D[i + 1] - D[j + 1]) + Math.abs(D[i + 2] - D[j + 2]);
// Adaptive grid: AI "pixel art" renders have no regular pixel grid (their big pixels drift between ~8 and ~19 px), so
// a uniform block cuts through them and smears two colors into one output pixel. Instead, place exactly `count`
// cuts between lo and hi, each spacing within 60-140% of the mean, maximizing the color edges they land on
// (dynamic programming). Each output pixel then covers one drawn "pixel" of the render.
function fitCuts(edges, lo, hi, count) {
  lo = Math.round(lo); hi = Math.round(hi);
  const p = (hi - lo) / count, sMin = Math.max(1, Math.floor(p * 0.6)), sMax = Math.ceil(p * 1.4);
  const n = hi - lo + 1;
  const NEG = -Infinity;
  let prev = new Float64Array(n).fill(NEG);
  prev[0] = 0;
  const from = [];
  for (let k = 1; k <= count; k++) {
    const cur = new Float64Array(n).fill(NEG), arg = new Int32Array(n).fill(-1);
    for (let i = 1; i < n; i++) {
      for (let s = sMin; s <= sMax && s <= i; s++) {
        const v = prev[i - s];
        if (v > cur[i]) { cur[i] = v; arg[i] = i - s; }
      }
      if (cur[i] > NEG && k < count) cur[i] += edges[lo + i] || 0;
    }
    from.push(arg);
    prev = cur;
  }
  if (prev[n - 1] === NEG) return null; // spacing limits can't reach hi with this count
  const cuts = [n - 1];
  for (let k = count - 1; k >= 0; k--) cuts.push(from[k][cuts[cuts.length - 1]]);
  return cuts.reverse().map((c) => lo + c);
}
function viewEdges(v) {
  const ex = new Float64Array(W + 1), ey = new Float64Array(H + 1);
  for (let y = v.y0; y < v.y1; y++) for (let x = v.x0; x < v.x1; x++) {
    const p = y * W + x, i = p * 4;
    if (x > v.x0 && (fg[p] || fg[p - 1]) && (fg[p] !== fg[p - 1] || cdiff(i, i - 4) > EDGE)) ex[x]++;
    if (y > v.y0 && (fg[p] || fg[p - W]) && (fg[p] !== fg[p - W] || cdiff(i, i - W * 4) > EDGE)) ey[y]++;
  }
  return { ex, ey };
}
function downscaleView(v) {
  const ow = Math.max(1, Math.round((v.x1 - v.x0) / block));
  const oh = Math.max(1, Math.round((v.y1 - v.y0) / block));
  let xs = null, ys = null;
  if (GRID === 'adaptive') {
    const { ex, ey } = viewEdges(v);
    xs = fitCuts(ex, v.x0, v.x1, ow);
    ys = fitCuts(ey, v.y0, v.y1, oh);
  }
  if (!xs || !ys) {
    // Uniform grid, bottom-aligned: the feet keep the same baseline at every scale.
    const oy0 = v.y1 - oh * block, ox0 = (v.x0 + v.x1) / 2 - (ow * block) / 2;
    xs = Array.from({ length: ow + 1 }, (_, k) => ox0 + k * block);
    ys = Array.from({ length: oh + 1 }, (_, k) => oy0 + k * block);
  }
  const out = new Uint8Array(ow * oh * 4);
  const inner = 0.2; // ignore the outer 20% of each cell on every side
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      const cw = xs[ox + 1] - xs[ox], chh = ys[oy + 1] - ys[oy];
      const sx0 = xs[ox] + inner * cw, sx1 = xs[ox + 1] - inner * cw;
      const sy0 = ys[oy] + inner * chh, sy1 = ys[oy + 1] - inner * chh;
      const votes = new Map();
      let total = 0, opaque = 0;
      for (let y = Math.max(0, Math.floor(sy0)); y < Math.min(H, Math.ceil(sy1)); y++) {
        for (let x = Math.max(0, Math.floor(sx0)); x < Math.min(W, Math.ceil(sx1)); x++) {
          total++;
          const p = y * W + x;
          if (!fg[p]) continue;
          opaque++;
          const i = p * 4;
          const key = (q(D[i]) << 10) | (q(D[i + 1]) << 5) | q(D[i + 2]);
          const e = votes.get(key);
          if (e) { e.n++; e.r += D[i]; e.g += D[i + 1]; e.b += D[i + 2]; }
          else votes.set(key, { n: 1, r: D[i], g: D[i + 1], b: D[i + 2] });
        }
      }
      if (!total || opaque * 2 < total) continue;
      let best = null;
      for (const e of votes.values()) if (!best || e.n > best.n) best = e;
      const o = (oy * ow + ox) * 4;
      out[o] = Math.round(best.r / best.n);
      out[o + 1] = Math.round(best.g / best.n);
      out[o + 2] = Math.round(best.b / best.n);
      out[o + 3] = 255;
    }
  }
  return { w: ow, h: oh, data: out };
}
const small = views.map(downscaleView);

// ---------- 4. Shared palette (k-means over every frame) ----------
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pixels = [];
for (const s of small) for (let i = 0; i < s.data.length; i += 4) if (s.data[i + 3]) pixels.push([s.data[i], s.data[i + 1], s.data[i + 2]]);
const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
let centers = [];
if (PALETTE) {
  const list = JSON.parse(fs.readFileSync(PALETTE, 'utf8'));
  centers = list.map((e) => {
    const hex = (typeof e === 'string' ? e : e.hex).replace('#', '');
    return [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
  });
} else if (PALETTE_FROM) {
  const ref = PNG.sync.read(fs.readFileSync(PALETTE_FROM));
  const seen = new Map();
  for (let i = 0; i < ref.data.length; i += 4) {
    if (ref.data[i + 3] < 128) continue;
    seen.set((ref.data[i] << 16) | (ref.data[i + 1] << 8) | ref.data[i + 2], [ref.data[i], ref.data[i + 1], ref.data[i + 2]]);
  }
  centers = [...seen.values()];
} else {
  // k-means++ seeding, deterministic
  const rnd = mulberry32(1234);
  centers.push(pixels[Math.floor(rnd() * pixels.length)]);
  while (centers.length < Math.min(COLORS, pixels.length)) {
    const dist = pixels.map((p) => Math.min(...centers.map((c) => d2(p, c))));
    const sum = dist.reduce((a, b) => a + b, 0);
    let r = rnd() * sum, k = 0;
    while (k < dist.length - 1 && (r -= dist[k]) > 0) k++;
    centers.push(pixels[k]);
  }
  for (let iter = 0; iter < 20; iter++) {
    const acc = centers.map(() => [0, 0, 0, 0]);
    for (const p of pixels) {
      let bi = 0, bd = Infinity;
      centers.forEach((c, i) => { const d = d2(p, c); if (d < bd) { bd = d; bi = i; } });
      const a = acc[bi]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2]; a[3]++;
    }
    centers = centers.map((c, i) => (acc[i][3] ? [acc[i][0] / acc[i][3], acc[i][1] / acc[i][3], acc[i][2] / acc[i][3]] : c));
  }
  centers = centers.map((c) => c.map(Math.round));
}
// "Redmean" weighted RGB distance: closer to how different two colors look than plain RGB distance.
const dPerceptual = (a, b) => {
  const rm = (a[0] + b[0]) / 2, dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
};
const nearest = (r, g, b) => {
  let best = centers[0], bd = Infinity;
  for (const c of centers) { const d = dPerceptual([r, g, b], c); if (d < bd) { bd = d; best = c; } }
  return best;
};
for (const s of small) {
  for (let i = 0; i < s.data.length; i += 4) {
    if (!s.data[i + 3]) continue;
    const c = nearest(s.data[i], s.data[i + 1], s.data[i + 2]);
    s.data[i] = c[0]; s.data[i + 1] = c[1]; s.data[i + 2] = c[2];
  }
}
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const darkest = centers.reduce((a, b) => (lum(b) < lum(a) ? b : a));

// ---------- 4b. Strip the render's own outline (lineless sprites) ----------
// Outer contour: darkest-color pixels touching the transparent background are removed, layer by layer (the render's
// line can be 2px thick). Inner lines: a darkest pixel with no skin or cream next to it (a line between two pieces
// of clothing) becomes the shadow tone of its most common neighbor. Lines next to skin or cream (glasses, eyes,
// mouth, hair over the face) are kept: they are features, not contour.
const isDarkest = (d, i) => d[i] === darkest[0] && d[i + 1] === darkest[1] && d[i + 2] === darkest[2];
const shadowOf = (c) => {
  const t = c.map((v) => v * 0.7);
  let best = darkest, bd = Infinity;
  for (const p of centers) {
    if (p === darkest || lum(p) >= lum(c)) continue;
    const d = dPerceptual(t, p);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
};
const isLightFeature = (r, g, b) => (r > 200 && g > 150) || (r > 200 && g > 100 && b > 60 && r - b < 150 && r > g); // cream / skin
function stripOutline(s) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < s.w && y < s.h ? (y * s.w + x) * 4 : -1);
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let pass = 0; pass < STRIP_PASSES; pass++) {
    const kill = [];
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
      const i = at(x, y);
      if (!s.data[i + 3] || !isDarkest(s.data, i)) continue;
      if (N4.some(([dx, dy]) => { const j = at(x + dx, y + dy); return j < 0 || !s.data[j + 3]; })) kill.push(i);
    }
    for (const i of kill) s.data[i + 3] = 0;
  }
  const out = s.data.slice();
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    const i = at(x, y);
    if (!s.data[i + 3] || !isDarkest(s.data, i)) continue;
    const votes = new Map();
    let feature = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = at(x + dx, y + dy);
      if (j < 0 || !s.data[j + 3] || isDarkest(s.data, j)) continue;
      if (isLightFeature(s.data[j], s.data[j + 1], s.data[j + 2])) feature = true;
      const k = (s.data[j] << 16) | (s.data[j + 1] << 8) | s.data[j + 2];
      votes.set(k, (votes.get(k) || 0) + 1);
    }
    if (feature || !votes.size) continue;
    const top = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    const sh = shadowOf([top >> 16, (top >> 8) & 255, top & 255]);
    out[i] = sh[0]; out[i + 1] = sh[1]; out[i + 2] = sh[2];
  }
  s.data = out;
  // Trim to the remaining pixels so the frame still sits on the baseline.
  let x0 = s.w, y0 = s.h, x1 = -1, y1 = -1;
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) if (s.data[(y * s.w + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, t = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t.set(s.data.subarray(((y + y0) * s.w + x + x0) * 4, ((y + y0) * s.w + x + x0) * 4 + 4), (y * w + x) * 4);
  s.w = w; s.h = h; s.data = t;
}
if (STRIP_OUTLINE) small.forEach(stripOutline);

if (MIRROR) {
  for (const s of small.slice()) {
    const m = new Uint8Array(s.data.length);
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
      const a = (y * s.w + x) * 4, b = (y * s.w + (s.w - 1 - x)) * 4;
      m[b] = s.data[a]; m[b + 1] = s.data[a + 1]; m[b + 2] = s.data[a + 2]; m[b + 3] = s.data[a + 3];
    }
    small.push({ w: s.w, h: s.h, data: m });
  }
}
const N = small.length;

// ---------- 5 + 6. Outline, layout, output ----------
const sheet = new PNG({ width: FW * N, height: FH });
small.forEach((s, f) => {
  if (s.w + (OUTLINE ? 2 : 0) > FW || s.h + (OUTLINE ? 2 : 0) > FH) {
    console.warn(`  view ${f + 1} is ${s.w}x${s.h}: wider/taller than the ${FW}x${FH} frame, it will be clipped`);
  }
  const fx = f * FW + Math.floor((FW - s.w) / 2);
  const fy = FH - s.h - (OUTLINE ? 1 : 0);
  const put = (x, y, r, g, b) => {
    if (x < f * FW || x >= (f + 1) * FW || y < 0 || y >= FH) return;
    const o = (y * sheet.width + x) * 4;
    sheet.data[o] = r; sheet.data[o + 1] = g; sheet.data[o + 2] = b; sheet.data[o + 3] = 255;
  };
  const opaqueAt = (x, y) => x >= 0 && y >= 0 && x < s.w && y < s.h && s.data[(y * s.w + x) * 4 + 3];
  if (OUTLINE) {
    for (let y = -1; y <= s.h; y++) {
      for (let x = -1; x <= s.w; x++) {
        if (opaqueAt(x, y)) continue;
        if (opaqueAt(x - 1, y) || opaqueAt(x + 1, y) || opaqueAt(x, y - 1) || opaqueAt(x, y + 1)) put(fx + x, fy + y, ...darkest);
      }
    }
  }
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    const i = (y * s.w + x) * 4;
    if (s.data[i + 3]) put(fx + x, fy + y, s.data[i], s.data[i + 1], s.data[i + 2]);
  }
});

const outDir = path.join('art_source', 'ai', NAME);
fs.mkdirSync(outDir, { recursive: true });
const sheetPath = opt('out', path.join(outDir, `${NAME}_sheet.png`));
fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
fs.writeFileSync(sheetPath, PNG.sync.write(sheet));

// Upscaled preview on a light grey background with a 1px gap between frames.
const GAP = 1;
const pw = (FW * N + GAP * (N - 1)) * ZOOM, ph = FH * ZOOM;
const prev = new PNG({ width: pw, height: ph });
for (let i = 0; i < prev.data.length; i += 4) { prev.data[i] = 205; prev.data[i + 1] = 208; prev.data[i + 2] = 212; prev.data[i + 3] = 255; }
for (let y = 0; y < FH; y++) for (let x = 0; x < FW * N; x++) {
  const i = (y * sheet.width + x) * 4;
  if (!sheet.data[i + 3]) continue;
  const px = (x + Math.floor(x / FW) * GAP) * ZOOM;
  for (let dy = 0; dy < ZOOM; dy++) for (let dx = 0; dx < ZOOM; dx++) {
    const o = ((y * ZOOM + dy) * pw + px + dx) * 4;
    prev.data[o] = sheet.data[i]; prev.data[o + 1] = sheet.data[i + 1]; prev.data[o + 2] = sheet.data[i + 2];
  }
}
const prevPath = path.join(outDir, `${NAME}_preview.png`);
fs.writeFileSync(prevPath, PNG.sync.write(prev));
console.log(`${INPUT} -> ${sheetPath} (${N} frames of ${FW}x${FH}, block ${block.toFixed(2)}, views ${small.map((s) => `${s.w}x${s.h}`).join(', ')}, ${centers.length} colors) + ${prevPath} (x${ZOOM})`);
