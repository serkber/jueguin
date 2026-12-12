// Asset tool: converts a raw spritesheet (PNG or JPEG, e.g. AI-generated on a solid magenta background)
// into a clean engine-ready sprite atlas:
//   1. Chroma-keys out the magenta background (including JPEG compression spill) into transparency.
//   2. Slices the grid into cells and finds the tight bounding box of the character in each cell.
//   3. Downscales with a uniform scale to a fixed pixel-art frame size and bottom-center aligns
//      the character's feet so the walk cycle does not jitter.
//   4. Writes public/assets/<name>.png + <name>.json metadata.
//
// Usage: npm.cmd run sheet -- <input.png|jpg> [--cols 4] [--rows down,left,right,up] [--frame 64] [--name hero]

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

function readImage(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') {
    return jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
  }
  return PNG.sync.read(buf);
}

// ---------- CLI arguments ----------
const args = process.argv.slice(2);
const input = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
if (!input) {
  console.error('Usage: npm.cmd run sheet -- <input.png|jpg> [--cols 4] [--rows down,left,right,up] [--frame 64] [--name hero]');
  process.exit(1);
}
const COLS = Number(opt('cols', 4));
const ROW_NAMES = opt('rows', 'down,left,right,up').split(',');
const ROWS = ROW_NAMES.length;
const FRAME = Number(opt('frame', 64)); // output frame size in pixels
const NAME = opt('name', 'hero');
const OUT_DIR = path.resolve('public/assets');

const src = readImage(input);
const { width: W, height: H } = src;
console.log(`Input: ${input} (${W}x${H}), grid ${COLS}x${ROWS}, target frame ${FRAME}px`);

// ---------- 1. Chroma key ----------
// "magentaness" = how much higher red & blue are relative to green. Pure magenta (#FF00FF) => ~255.
const px = src.data;
for (let i = 0; i < px.length; i += 4) {
  const r = px[i], g = px[i + 1], b = px[i + 2];
  const m = Math.min(r, b) - g;
  if (m > 80) {
    px[i + 3] = 0; // background (covers JPEG ringing around #FF00FF)
  } else if (m > 25) {
    // Pink-contaminated edge: despill magenta tint and fade alpha proportionally
    const k = Math.min(r, b) - (m - 25);
    px[i] = Math.min(r, k);
    px[i + 2] = Math.min(b, k);
    px[i + 3] = Math.round(px[i + 3] * (1 - (m - 25) / 55));
  }
}
const alphaAt = (x, y) => px[(y * W + x) * 4 + 3];

// ---------- 2. Per-cell character bounding box ----------
const cellW = W / COLS, cellH = H / ROWS;
const cells = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const x0 = Math.round(c * cellW), x1 = Math.round((c + 1) * cellW);
    const y0 = Math.round(r * cellH), y1 = Math.round((r + 1) * cellH);
    // Count opaque pixels per row/column and ignore stray JPEG noise (< 3 px).
    const colCount = new Array(x1 - x0).fill(0), rowCount = new Array(y1 - y0).fill(0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (alphaAt(x, y) > 128) { colCount[x - x0]++; rowCount[y - y0]++; }
    }
    const first = (a) => a.findIndex((v) => v >= 3);
    const lastI = (a) => a.length - 1 - [...a].reverse().findIndex((v) => v >= 3);
    const bx0 = first(colCount), by0 = first(rowCount);
    if (bx0 < 0 || by0 < 0) { cells.push(null); console.warn(`Warning: empty cell at row ${r}, col ${c}`); continue; }
    cells.push({ r, c, x0: x0 + bx0, y0: y0 + by0, x1: x0 + lastI(colCount) + 1, y1: y0 + lastI(rowCount) + 1 });
  }
}

// Shared uniform scale across all frames so character proportions stay consistent.
const maxW = Math.max(...cells.filter(Boolean).map((b) => b.x1 - b.x0));
const maxH = Math.max(...cells.filter(Boolean).map((b) => b.y1 - b.y0));
const PAD = 1;
const scale = Math.min((FRAME - 2 * PAD) / maxW, (FRAME - 2 * PAD) / maxH);
console.log(`Max character bounds ${maxW}x${maxH}px -> uniform scale ${scale.toFixed(4)}`);

// ---------- 3. Box-average downscale + bottom-center foot alignment ----------
const out = new PNG({ width: FRAME * COLS, height: FRAME * ROWS });
out.data = Buffer.alloc(out.width * out.height * 4); // transparent

for (const b of cells) {
  if (!b) continue;
  const dw = Math.max(1, Math.round((b.x1 - b.x0) * scale));
  const dh = Math.max(1, Math.round((b.y1 - b.y0) * scale));
  // Horizontally centered, anchored to bottom baseline (feet stay on the same line across frames)
  const ox = b.c * FRAME + Math.floor((FRAME - dw) / 2);
  const oy = b.r * FRAME + (FRAME - PAD - dh);

  for (let dy = 0; dy < dh; dy++) {
    for (let dx = 0; dx < dw; dx++) {
      // Source region covered by this destination pixel
      const sx0 = b.x0 + dx / scale, sx1 = b.x0 + (dx + 1) / scale;
      const sy0 = b.y0 + dy / scale, sy1 = b.y0 + (dy + 1) / scale;
      let rs = 0, gs = 0, bs = 0, as = 0, n = 0;
      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy++) {
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx++) {
          const i = (sy * W + sx) * 4, a = px[i + 3] / 255;
          rs += px[i] * a; gs += px[i + 1] * a; bs += px[i + 2] * a; as += a; n++;
        }
      }
      const alpha = as / n;
      if (alpha < 0.5) continue; // hard alpha threshold: crisp pixel-art edges without semi-transparent fringe
      const o = ((oy + dy) * out.width + (ox + dx)) * 4;
      out.data[o] = Math.round(rs / as);
      out.data[o + 1] = Math.round(gs / as);
      out.data[o + 2] = Math.round(bs / as);
      out.data[o + 3] = 255;
    }
  }
}

// ---------- 4. Write output ----------
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, `${NAME}.png`), PNG.sync.write(out));
const meta = { image: `${NAME}.png`, frameWidth: FRAME, frameHeight: FRAME, columns: COLS, rows: ROW_NAMES };
fs.writeFileSync(path.join(OUT_DIR, `${NAME}.json`), JSON.stringify(meta, null, 2));
console.log(`OK -> public/assets/${NAME}.png (${out.width}x${out.height}) + ${NAME}.json`);
