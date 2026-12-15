// Asset tool: lets the AI add detail to part of a pixel-art walk sheet without touching the rest.
//   prepare: upscales chosen frames of a sheet (nearest neighbour, x--scale) onto a flat light grey background, as pose
//            templates for tools/ai-concept.mjs (the model repaints them; the layout stays aligned to the template).
//   compose: reads the repaints back, downsamples them on the exact template grid (one output pixel per --scale block,
//            most common color of its inner area), removes the grey background, maps to --palette, and copies ONLY the
//            rows from the frame's first trousers row down (the legs) into the sheet. Head and torso stay untouched.
// Frames are named <dir>_<col>: dir = down | left | right | up (sheet rows), col = 0 | 1 | 2 (sheet columns).
//
// Usage: node tools/ai-refine.mjs prepare <sheet.png> --frames left_0,left_1 --out <dir> [--frame 64x96] [--scale 8]
//        node tools/ai-refine.mjs compose <sheet.png> --renders <dir> --out <sheet.png> --palette <file.json>
//          [--frame 64x96] [--scale 8] [--tolerance 150] [--hole-tolerance 50] [--legs-min 6] [--only left_0,...]
//          [--use left_0=a.png,right_0=a.png:flip] (pick the render per frame; :flip mirrors it) [--whole]
//   compose takes, for each frame, the newest <dir>/<dir>_<col>*.png render (renders/<frame>/*.png from ai-concept).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const [cmd, SHEET, ...rest] = process.argv.slice(2);
const opts = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith("--") && rest[i] !== "--whole") opts[rest[i].slice(2)] = rest[++i];
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);
if (!['prepare', 'compose'].includes(cmd) || !SHEET) {
  console.error('Usage: node tools/ai-refine.mjs prepare|compose <sheet.png> ... (see the header)');
  process.exit(1);
}
const [FW, FH] = String(opt('frame', '64x96')).split('x').map(Number);
const SCALE = Number(opt('scale', 8));
const DIRS = ['down', 'left', 'right', 'up'];
const BG = [205, 208, 212];
const sheet = PNG.sync.read(fs.readFileSync(SHEET));
const frameXY = (name) => {
  const [dir, col] = name.split('_');
  return [Number(col) * FW, DIRS.indexOf(dir) * FH];
};

if (cmd === 'prepare') {
  const out = opt('out', 'art_source/ai/refine/templates');
  fs.mkdirSync(out, { recursive: true });
  for (const name of String(opt('frames', '')).split(',').filter(Boolean)) {
    const [fx, fy] = frameXY(name);
    const img = new PNG({ width: FW * SCALE, height: FH * SCALE });
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const i = ((fy + ((y / SCALE) | 0)) * sheet.width + fx + ((x / SCALE) | 0)) * 4, o = (y * img.width + x) * 4;
      const a = sheet.data[i + 3] > 0;
      img.data[o] = a ? sheet.data[i] : BG[0]; img.data[o + 1] = a ? sheet.data[i + 1] : BG[1];
      img.data[o + 2] = a ? sheet.data[i + 2] : BG[2]; img.data[o + 3] = 255;
    }
    const p = path.join(out, `${name}.png`);
    fs.writeFileSync(p, PNG.sync.write(img));
    console.log(`template ${p} (${img.width}x${img.height})`);
  }
  process.exit(0);
}

// ---------- compose ----------
const RENDERS = opt('renders', null);
const OUT = opt('out', null);
const PALETTE = opt('palette', null);
if ((!RENDERS && !opts.use) || !OUT || !PALETTE) { console.error('compose needs --renders or --use, --out and --palette'); process.exit(1); }
const TOL = Number(opt('tolerance', 150)); // summed RGB distance to the render's border color
const LEGS_MIN = Number(opt('legs-min', 6));
// Enclosed background (between the legs) is matched anywhere, so keep it tighter than --tolerance: white sneakers
// sit ~70 away from a light grey background.
const HOLE_TOL = Number(opt('hole-tolerance', 50));
// --whole: copy the whole repainted frame instead of only the legs.
const WHOLE = process.argv.includes('--whole');
const ONLY = opts.only ? new Set(String(opts.only).split(',')) : null;
// --use frame=render.png[:flip],...: take that render for that frame instead of the newest one in --renders
// (":flip" mirrors it left-right, e.g. a left-facing repaint reused for the right-facing frame).
const USE = new Map(String(opt('use', '')).split(',').filter(Boolean).map((e) => {
  const [frame, file] = e.split('=');
  const flip = file.endsWith(':flip');
  return [frame, { file: flip ? file.slice(0, -5) : file, flip }];
}));
const pal = JSON.parse(fs.readFileSync(PALETTE, 'utf8')).map((e) => {
  const h = (typeof e === 'string' ? e : e.hex).replace('#', '');
  return [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16));
});
const dP = (a, b) => {
  const rm = (a[0] + b[0]) / 2, dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
};
const nearest = (c) => pal.reduce((a, b) => (dP(c, b) < dP(c, a) ? b : a));
const isJeans = (r, g, b) => b > r + 30 && b > 60;

function downsample(render) {
  const { width: W, height: H, data: D } = render;
  if (W !== FW * SCALE || H !== FH * SCALE) throw new Error(`render is ${W}x${H}, expected ${FW * SCALE}x${FH * SCALE}`);
  // Background: flood fill from the border over colors close to the template grey.
  // The model's grey is not the template's: use the median of the render's own border, and a tolerance wide enough
  // to also drop the soft ground shadow models like to add.
  const border = [];
  for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
  const med = (k) => border.map((p) => D[p * 4 + k]).sort((a, b) => a - b)[border.length >> 1];
  const RB = [med(0), med(1), med(2)];
  const near = (p) => Math.abs(D[p * 4] - RB[0]) + Math.abs(D[p * 4 + 1] - RB[1]) + Math.abs(D[p * 4 + 2] - RB[2]) <= TOL;
  const bg = new Uint8Array(W * H), stack = [];
  const seed = (x, y) => { const p = y * W + x; if (!bg[p] && near(p)) { bg[p] = 1; stack.push(p); } };
  for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
  for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
  while (stack.length) {
    const p = stack.pop(), x = p % W, y = (p / W) | 0;
    if (x > 0) seed(x - 1, y); if (x < W - 1) seed(x + 1, y); if (y > 0) seed(x, y - 1); if (y < H - 1) seed(x, y + 1);
  }
  // Background enclosed by the legs and the ground line: only colors very close to the border color. Plus the ground
  // shadow: mid greys with almost no saturation (the character's own colors are all clearly tinted, except the
  // near-white sneakers and the near-black glasses, which are outside this lightness range).
  for (let p = 0; p < W * H; p++) {
    if (bg[p]) continue;
    const r = D[p * 4], g = D[p * 4 + 1], b = D[p * 4 + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b, range = Math.max(r, g, b) - Math.min(r, g, b);
    if (Math.abs(r - RB[0]) + Math.abs(g - RB[1]) + Math.abs(b - RB[2]) <= HOLE_TOL || (range < 25 && lum > 100 && lum < 215)) bg[p] = 1;
  }
  const out = new Uint8Array(FW * FH * 4);
  const inner = Math.floor(SCALE * 0.25);
  for (let oy = 0; oy < FH; oy++) for (let ox = 0; ox < FW; ox++) {
    const votes = new Map();
    let fg = 0, tot = 0;
    for (let y = oy * SCALE + inner; y < (oy + 1) * SCALE - inner; y++) for (let x = ox * SCALE + inner; x < (ox + 1) * SCALE - inner; x++) {
      tot++;
      const p = y * W + x;
      if (bg[p]) continue;
      fg++;
      const c = nearest([D[p * 4], D[p * 4 + 1], D[p * 4 + 2]]);
      const k = c.join(',');
      votes.set(k, (votes.get(k) || 0) + 1);
    }
    if (fg * 2 < tot) continue;
    const best = [...votes].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
    out.set([...best, 255], (oy * FW + ox) * 4);
  }
  return out;
}

const result = new PNG({ width: sheet.width, height: sheet.height });
sheet.data.copy(result.data);
const jobs = new Map();
if (RENDERS) for (const name of fs.readdirSync(RENDERS)) {
  const dir = path.join(RENDERS, name);
  if (!fs.statSync(dir).isDirectory() || !/^(down|left|right|up)_[012]$/.test(name)) continue;
  const pngs = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).map((f) => path.join(dir, f));
  if (pngs.length) jobs.set(name, { file: pngs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0], flip: false });
}
for (const [name, job] of USE) jobs.set(name, job);
for (const [name, { file: newest, flip }] of jobs) {
  if (ONLY && !ONLY.has(name)) continue;
  const small = downsample(PNG.sync.read(fs.readFileSync(newest)));
  if (flip) for (let y = 0; y < FH; y++) for (let x = 0; x < FW / 2; x++) {
    const a = (y * FW + x) * 4, b = (y * FW + FW - 1 - x) * 4;
    for (let k = 0; k < 4; k++) { const t = small[a + k]; small[a + k] = small[b + k]; small[b + k] = t; }
  }
  const [fx, fy] = frameXY(name);
  // Legs start at the frame's first row with at least --legs-min trousers pixels (in the ORIGINAL frame).
  let legs = WHOLE ? 0 : FH;
  for (let y = Math.floor(FH / 2); y < FH && legs === FH; y++) {
    let n = 0;
    for (let x = 0; x < FW; x++) {
      const i = ((fy + y) * sheet.width + fx + x) * 4;
      if (sheet.data[i + 3] && isJeans(sheet.data[i], sheet.data[i + 1], sheet.data[i + 2])) n++;
    }
    if (n >= LEGS_MIN) legs = y;
  }
  // Keep the feet on the frame's baseline: shift the repainted legs so their lowest pixel lands on the original's.
  const lowest = (data, stride, ox, oy) => {
    for (let y = FH - 1; y >= 0; y--) for (let x = 0; x < FW; x++) if (data[((oy + y) * stride + ox + x) * 4 + 3]) return y;
    return FH - 1;
  };
  const shift = lowest(sheet.data, sheet.width, fx, fy) - lowest(small, FW, 0, 0);
  // Keep the hips under the torso: match the centre of the trousers on the first leg row.
  const jeansCentre = (data, stride, ox, oy, y) => {
    let sum = 0, n = 0;
    for (let x = 0; x < FW; x++) {
      const i = ((oy + y) * stride + ox + x) * 4;
      if (data[i + 3] && isJeans(data[i], data[i + 1], data[i + 2])) { sum += x; n++; }
    }
    return n ? sum / n : null;
  };
  const cO = jeansCentre(sheet.data, sheet.width, fx, fy, legs), cS = jeansCentre(small, FW, 0, 0, legs - shift);
  const dx = !WHOLE && cO !== null && cS !== null ? Math.round(cO - cS) : 0;
  for (let y = legs; y < FH; y++) for (let x = 0; x < FW; x++) {
    const o = ((fy + y) * result.width + fx + x) * 4, sy = y - shift, sx = x - dx;
    if (sy < 0 || sy >= FH || sx < 0 || sx >= FW) { result.data.set([0, 0, 0, 0], o); continue; }
    result.data.set(small.subarray((sy * FW + sx) * 4, (sy * FW + sx) * 4 + 4), o);
  }
  console.log(`  ${name}: legs from row ${legs}, shifted ${dx},${shift}px <- ${newest}${flip ? ' (mirrored)' : ''}`);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(result));
const Z = 3, prev = new PNG({ width: result.width * Z, height: result.height * Z });
for (let y = 0; y < prev.height; y++) for (let x = 0; x < prev.width; x++) {
  const i = (((y / Z) | 0) * result.width + ((x / Z) | 0)) * 4, o = (y * prev.width + x) * 4;
  const a = result.data[i + 3] > 0;
  prev.data[o] = a ? result.data[i] : BG[0]; prev.data[o + 1] = a ? result.data[i + 1] : BG[1];
  prev.data[o + 2] = a ? result.data[i + 2] : BG[2]; prev.data[o + 3] = 255;
}
const prevPath = OUT.replace(/\.png$/i, '') + '_preview.png';
fs.writeFileSync(prevPath, PNG.sync.write(prev));
console.log(`-> ${OUT} + ${prevPath}`);
