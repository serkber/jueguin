// Asset tool: generates pixel art with a local ComfyUI server (SDXL + pixel-art-xl LoRA + LCM LoRA)
// and turns each image into clean, engine-ready pixel art:
//   1. Queues the prompt on ComfyUI (http://127.0.0.1:8188 by default, env COMFY_URL) and downloads the result.
//   2. Downscales the 1024px render to its real pixel grid (one output pixel per --pixel block, majority color).
//   3. Removes the background: flood fill from the image border over colors close to the border's main color,
//      then keeps only the largest group of pixels (--keep-islands keeps stray extra objects too).
//   4. Reduces the palette to --colors colors (k-means on the opaque pixels).
//   5. Trims empty borders (keeps --pad px).
// Raw renders go to art_source/ai/<name>/, processed PNGs to public/assets/ai/<name>_<n>.png.
//
// Usage: npm.cmd run art -- "wooden treasure chest" [--name chest] [--count 4] [--seed 123]
//          [--pixel 8] [--colors 16] [--size 1024x1024] [--steps 8] [--cfg 1.5] [--lora 1.2]
//          [--negative "..."] [--bg "plain flat magenta background"] [--tolerance 48] [--keep-bg] [--keep-islands] [--pad 1]
//          [--style "pixel art, ..."] [--fit 2x3 (tiles)] [--process-only <file.png> [--out <file.png>]]
//          [--style-ref <png|folder>[,<png|folder>...]] [--style-weight 0.8] [--style-mode style|full] [--hq]
// --hq: full-quality sampling without the LCM LoRA (dpmpp_2m karras, default 30 steps, cfg 6): ~5x slower, more detail.
// --style-ref: reference images whose look (palette, outline, proportions, detail) the result copies through
//   IP-Adapter (ComfyUI_IPAdapter_plus + models/ipadapter/ip-adapter-plus_sdxl_vit-h.safetensors + CLIP ViT-H);
//   the prompt still decides what is drawn. --style-mode style (default) only touches SDXL's style blocks,
//   full also copies composition / subject.
// ComfyUI must be running: E:\IA\start-comfyui.cmd (see AGENTS.md, "AI pixel art").

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

// ---------- CLI arguments ----------
const args = process.argv.slice(2);
const flags = new Set(['keep-bg', 'keep-islands', 'hq']);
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

const PROMPT = positional.join(' ').trim();
const PROCESS_ONLY = opt('process-only', null);
if (!PROMPT && !PROCESS_ONLY) {
  console.error('Usage: npm.cmd run art -- "<prompt>" [--name id] [--count 4] [--seed n] [--pixel 8] [--colors 16] [--keep-bg]');
  console.error('       npm.cmd run art -- --process-only <render.png> [--name id] [--pixel 8] [--colors 16]');
  process.exit(1);
}

const COMFY = opt('url', process.env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
const NAME = slug(opt('name', PROMPT || path.basename(PROCESS_ONLY || 'art', '.png')));
const COUNT = Math.max(1, Number(opt('count', 4)));
const SEED = Number(opt('seed', Math.floor(Math.random() * 2 ** 31)));
const PIXEL = Math.max(1, Number(opt('pixel', 8)));
const COLORS = Math.max(0, Number(opt('colors', 16)));
const [W, H] = String(opt('size', '1024x1024')).split('x').map(Number);
const HQ = !!opts.hq;
const STEPS = Number(opt('steps', HQ ? 30 : 8));
const CFG = Number(opt('cfg', HQ ? 6 : 1.5));
const LORA = Number(opt('lora', 1.2));
const STYLE = opt('style', 'pixel art, 16-bit top-down RPG game sprite, single object, centered, full view, crisp pixels');
const BG = opt('bg', 'isolated on a plain flat solid magenta background, no shadow');
const NEGATIVE = opt('negative',
  'blurry, smooth shading, gradient, photo, realistic, 3d render, text, watermark, signature, frame, border, ' +
  'multiple objects, cropped, shadow on background, noise, jpeg artifacts');
const TOLERANCE = Number(opt('tolerance', 48));
const KEEP_BG = !!opts['keep-bg'];
const KEEP_ISLANDS = !!opts['keep-islands'];
const PAD = Number(opt('pad', 1));
// --fit 2x3: final sprite exactly 2 x 3 tiles (32 x 48 px), scaled down to fit and anchored bottom-center
const FIT = opts.fit ? String(opts.fit).split('x').map(Number) : null;
const STYLE_REFS = opts['style-ref'] ? expandRefs(String(opts['style-ref'])) : [];
const STYLE_WEIGHT = Number(opt('style-weight', 0.8));
const STYLE_MODE = opt('style-mode', 'style');

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'art_source', 'ai', NAME);
const OUT_DIR = path.join(ROOT, 'public', 'assets', 'ai');

/** Comma-separated PNG / JPG files or folders (every image inside) -> absolute file paths. */
function expandRefs(list) {
  const out = [];
  for (const item of list.split(',').map((x) => x.trim()).filter(Boolean)) {
    const abs = path.resolve(item);
    if (!fs.existsSync(abs)) throw new Error(`Style reference not found: ${item}`);
    if (fs.statSync(abs).isDirectory()) {
      for (const f of fs.readdirSync(abs).sort()) if (/\.(png|jpe?g|webp)$/i.test(f)) out.push(path.join(abs, f));
    } else out.push(abs);
  }
  if (out.length === 0) throw new Error('--style-ref matched no images');
  return out;
}

/** Uploads the style references to ComfyUI's input folder; returns the names LoadImage takes. */
async function uploadRefs(files) {
  const names = [];
  for (const file of files) {
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(file)]), `${slug(path.basename(file, path.extname(file)))}${path.extname(file).toLowerCase()}`);
    form.append('subfolder', 'jueguin-refs');
    form.append('overwrite', 'true');
    const res = await (await comfyFetch('/upload/image', { method: 'POST', body: form })).json();
    names.push(res.subfolder ? `${res.subfolder}/${res.name}` : res.name);
  }
  return names;
}

/** Workflow nodes applying the uploaded style references to `modelRef` through IP-Adapter; returns the new model ref. */
function addStyleNodes(wf, modelRef, refNames) {
  wf.ipaLoader = { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: 'ip-adapter-plus_sdxl_vit-h.safetensors' } };
  wf.clipVision = { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors' } };
  let batch = null;
  refNames.forEach((name, i) => {
    wf[`ref${i}`] = { class_type: 'LoadImage', inputs: { image: name } };
    // Pad (not crop) to the square CLIP input, so tall full-body sprites keep their head and feet
    wf[`refPrep${i}`] = {
      class_type: 'PrepImageForClipVision',
      inputs: { image: [`ref${i}`, 0], interpolation: 'LANCZOS', crop_position: 'pad', sharpening: 0 },
    };
    if (!batch) batch = [`refPrep${i}`, 0];
    else {
      wf[`refBatch${i}`] = { class_type: 'ImageBatch', inputs: { image1: batch, image2: [`refPrep${i}`, 0] } };
      batch = [`refBatch${i}`, 0];
    }
  });
  wf.ipa = {
    class_type: 'IPAdapterAdvanced',
    inputs: {
      model: modelRef, ipadapter: ['ipaLoader', 0], clip_vision: ['clipVision', 0], image: batch,
      weight: STYLE_WEIGHT, weight_type: STYLE_MODE === 'full' ? 'linear' : 'style transfer',
      combine_embeds: 'average', start_at: 0, end_at: 1, embeds_scaling: 'V only',
    },
  };
  return ['ipa', 0];
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'art';
}

// ---------- ComfyUI ----------
function buildWorkflow(seed, refNames = []) {
  const wf = {
    ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' } },
    loraPixel: {
      class_type: 'LoraLoader',
      inputs: { model: ['ckpt', 0], clip: ['ckpt', 1], lora_name: 'pixel-art-xl.safetensors', strength_model: LORA, strength_clip: LORA },
    },
    loraLcm: {
      class_type: 'LoraLoader',
      inputs: { model: ['loraPixel', 0], clip: ['loraPixel', 1], lora_name: 'lcm-lora-sdxl.safetensors', strength_model: 1, strength_clip: 1 },
    },
    pos: { class_type: 'CLIPTextEncode', inputs: { clip: ['loraLcm', 1], text: `${STYLE}, ${PROMPT}, ${BG}` } },
    neg: { class_type: 'CLIPTextEncode', inputs: { clip: ['loraLcm', 1], text: NEGATIVE } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width: W, height: H, batch_size: 1 } },
    sampler: {
      class_type: 'KSampler',
      inputs: {
        model: ['loraLcm', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0],
        seed, steps: STEPS, cfg: CFG, sampler_name: 'lcm', scheduler: 'sgm_uniform', denoise: 1,
      },
    },
    vae: { class_type: 'VAELoader', inputs: { vae_name: 'sdxl-vae-fp16-fix.safetensors' } },
    decode: { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['vae', 0] } },
    save: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: `jueguin/${NAME}` } },
  };
  if (HQ) {
    // No LCM: the pixel LoRA feeds the prompts and the sampler directly
    delete wf.loraLcm;
    wf.pos.inputs.clip = wf.neg.inputs.clip = ['loraPixel', 1];
    wf.sampler.inputs.model = ['loraPixel', 0];
    wf.sampler.inputs.sampler_name = 'dpmpp_2m';
    wf.sampler.inputs.scheduler = 'karras';
  }
  const base = HQ ? ['loraPixel', 0] : ['loraLcm', 0];
  if (refNames.length > 0) wf.sampler.inputs.model = addStyleNodes(wf, base, refNames);
  return wf;
}

async function comfyFetch(route, init) {
  let res;
  try {
    res = await fetch(`${COMFY}${route}`, init);
  } catch {
    throw new Error(`ComfyUI is not reachable at ${COMFY}. Start it with E:\\IA\\start-comfyui.cmd and wait for "To see the GUI go to".`);
  }
  if (!res.ok) throw new Error(`ComfyUI ${route} -> HTTP ${res.status}: ${await res.text()}`);
  return res;
}

let uploadedRefs = null;

async function generate(seed) {
  if (uploadedRefs === null) uploadedRefs = STYLE_REFS.length > 0 ? await uploadRefs(STYLE_REFS) : [];
  const queued = await (await comfyFetch('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: buildWorkflow(seed, uploadedRefs), client_id: 'jueguin-ai-art' }),
  })).json();
  const id = queued.prompt_id;
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const hist = await (await comfyFetch(`/history/${id}`)).json();
    const entry = hist[id];
    if (entry?.status?.status_str === 'error') {
      const err = entry.status.messages?.find((m) => m[0] === 'execution_error')?.[1];
      throw new Error(err
        ? `ComfyUI failed in node "${err.node_id}" (${err.node_type}): ${err.exception_type}: ${String(err.exception_message).trim()} (see the ComfyUI console for the full log)`
        : `ComfyUI failed: ${JSON.stringify(entry.status)}`);
    }
    const images = entry?.outputs?.save?.images;
    if (images?.length) {
      const img = images[0];
      const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
      const buf = Buffer.from(await (await comfyFetch(`/view?${q}`)).arrayBuffer());
      return { buf, seconds: (Date.now() - started) / 1000 };
    }
    if (Date.now() - started > 15 * 60 * 1000) throw new Error('Timed out waiting for ComfyUI (15 min).');
  }
}

// ---------- Pixel art processing ----------
function downscaleToGrid(src, px) {
  // One output pixel per px*px block: the most common (quantized) color of the block's inner area,
  // which ignores the soft edges SDXL leaves between "pixels".
  const w = Math.floor(src.width / px), h = Math.floor(src.height / px);
  const out = new PNG({ width: w, height: h });
  const inset = px >= 4 ? Math.floor(px / 4) : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const counts = new Map();
      for (let yy = y * px + inset; yy < (y + 1) * px - inset; yy++) {
        for (let xx = x * px + inset; xx < (x + 1) * px - inset; xx++) {
          const i = (yy * src.width + xx) * 4;
          const key = ((src.data[i] >> 3) << 10) | ((src.data[i + 1] >> 3) << 5) | (src.data[i + 2] >> 3);
          const c = counts.get(key);
          if (c) { c.n++; c.r += src.data[i]; c.g += src.data[i + 1]; c.b += src.data[i + 2]; }
          else counts.set(key, { n: 1, r: src.data[i], g: src.data[i + 1], b: src.data[i + 2] });
        }
      }
      let best = null;
      for (const c of counts.values()) if (!best || c.n > best.n) best = c;
      const o = (y * w + x) * 4;
      out.data[o] = Math.round(best.r / best.n);
      out.data[o + 1] = Math.round(best.g / best.n);
      out.data[o + 2] = Math.round(best.b / best.n);
      out.data[o + 3] = 255;
    }
  }
  return out;
}

function dist2(d, i, r, g, b) {
  const dr = d[i] - r, dg = d[i + 1] - g, db = d[i + 2] - b;
  return dr * dr + dg * dg + db * db;
}

function removeBackground(img, tolerance) {
  const { width: w, height: h, data: d } = img;
  // Background color = most common color on the border.
  const counts = new Map();
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  for (const p of border) {
    const i = p * 4;
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const c = counts.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    c.n++; c.r += d[i]; c.g += d[i + 1]; c.b += d[i + 2];
    counts.set(key, c);
  }
  let bg = null;
  for (const c of counts.values()) if (!bg || c.n > bg.n) bg = c;
  const br = bg.r / bg.n, bgG = bg.g / bg.n, bb = bg.b / bg.n;
  const tol2 = tolerance * tolerance;
  // Cast shadows on the background: same hue as the background, only darker (chromaticity close, lower luminance)
  const bgSum = br + bgG + bb || 1;
  const isBgOrShadow = (i) => {
    if (dist2(d, i, br, bgG, bb) <= tol2) return true;
    const sum = d[i] + d[i + 1] + d[i + 2];
    if (sum >= bgSum || sum < bgSum * 0.35) return false;
    const cr = d[i] / sum - br / bgSum, cg = d[i + 1] / sum - bgG / bgSum, cb = d[i + 2] / sum - bb / bgSum;
    return cr * cr + cg * cg + cb * cb < 0.0012;
  };
  const seen = new Uint8Array(w * h);
  const stack = border.filter((p) => isBgOrShadow(p * 4));
  for (const p of stack) seen[p] = 1;
  let removed = 0;
  while (stack.length) {
    const p = stack.pop();
    d[p * 4 + 3] = 0;
    removed++;
    const x = p % w, y = (p - x) / w;
    const next = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
    for (const n of next) {
      if (n < 0 || seen[n]) continue;
      seen[n] = 1;
      if (isBgOrShadow(n * 4)) stack.push(n);
    }
  }
  // Background seen through holes (inside a gate, between legs): only colors very close to it, anywhere
  const hole2 = tol2 * 0.4;
  for (let p = 0; p < w * h; p++) {
    if (d[p * 4 + 3] !== 0 && dist2(d, p * 4, br, bgG, bb) <= hole2) { d[p * 4 + 3] = 0; removed++; }
  }
  return { removed, color: [br, bgG, bb].map(Math.round) };
}

// Keeps only the largest 8-connected group of opaque pixels (drops stray objects SDXL adds around the subject).
function keepLargestIsland(img) {
  const { width: w, height: h, data: d } = img;
  const label = new Int32Array(w * h).fill(-1);
  const sizes = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] >= 0 || d[start * 4 + 3] === 0) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    label[start] = id;
    while (stack.length) {
      const p = stack.pop();
      size++;
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (label[n] < 0 && d[n * 4 + 3] > 0) { label[n] = id; stack.push(n); }
      }
    }
    sizes.push(size);
  }
  if (sizes.length <= 1) return 0;
  const main = sizes.indexOf(Math.max(...sizes));
  let dropped = 0;
  for (let p = 0; p < w * h; p++) if (label[p] >= 0 && label[p] !== main) { d[p * 4 + 3] = 0; dropped++; }
  return dropped;
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function reducePalette(img, k) {
  const d = img.data;
  const pts = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) pts.push(i);
  if (!k || pts.length === 0) return 0;
  const unique = new Set(pts.map((i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]));
  if (unique.size <= k) return unique.size;
  // k-means++ init (seeded, deterministic), then Lloyd iterations.
  const rand = mulberry32(1234);
  const centers = [pts[Math.floor(rand() * pts.length)]].map((i) => [d[i], d[i + 1], d[i + 2]]);
  while (centers.length < k) {
    const dists = pts.map((i) => Math.min(...centers.map((c) => dist2(d, i, c[0], c[1], c[2]))));
    const total = dists.reduce((a, b) => a + b, 0);
    let r = rand() * total, pick = 0;
    while (pick < dists.length - 1 && (r -= dists[pick]) > 0) pick++;
    const i = pts[pick];
    centers.push([d[i], d[i + 1], d[i + 2]]);
  }
  const assign = new Int32Array(pts.length);
  for (let iter = 0; iter < 12; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    pts.forEach((i, n) => {
      let best = 0, bd = Infinity;
      centers.forEach((c, ci) => { const dd = dist2(d, i, c[0], c[1], c[2]); if (dd < bd) { bd = dd; best = ci; } });
      assign[n] = best;
      const s = sums[best]; s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; s[3]++;
    });
    centers.forEach((c, ci) => { const s = sums[ci]; if (s[3]) { c[0] = s[0] / s[3]; c[1] = s[1] / s[3]; c[2] = s[2] / s[3]; } });
  }
  pts.forEach((i, n) => {
    const c = centers[assign[n]];
    d[i] = Math.round(c[0]); d[i + 1] = Math.round(c[1]); d[i + 2] = Math.round(c[2]);
  });
  return k;
}

function trim(img, pad) {
  const { width: w, height: h, data: d } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  if (x1 < 0) return img;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const out = new PNG({ width: x1 - x0 + 1, height: y1 - y0 + 1 });
  PNG.bitblt(img, out, x0, y0, out.width, out.height, 0, 0);
  return out;
}

// Fits `img` inside a (tw x th) canvas: nearest-neighbour downscale (only if needed, keeping aspect),
// anchored bottom-center like an entity sprite (its feet on the bottom edge).
function fitTo(img, tw, th) {
  const k = Math.min(1, tw / img.width, th / img.height);
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const out = new PNG({ width: tw, height: th });
  const ox = Math.floor((tw - w) / 2);
  const oy = th - h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(img.width - 1, Math.floor((x + 0.5) / k));
    const sy = Math.min(img.height - 1, Math.floor((y + 0.5) / k));
    const si = (sy * img.width + sx) * 4;
    const di = ((oy + y) * tw + ox + x) * 4;
    for (let c = 0; c < 4; c++) out.data[di + c] = img.data[si + c];
  }
  return out;
}

function processRender(buf) {
  const src = PNG.sync.read(buf);
  let img = downscaleToGrid(src, PIXEL);
  let bgInfo = null;
  if (!KEEP_BG) {
    bgInfo = removeBackground(img, TOLERANCE);
    if (!KEEP_ISLANDS) keepLargestIsland(img);
  }
  if (!KEEP_BG) img = trim(img, FIT ? 0 : PAD);
  if (FIT) img = fitTo(img, FIT[0] * 16, FIT[1] * 16);
  const colors = reducePalette(img, COLORS);
  return { img, bgInfo, colors };
}

// ---------- Main ----------
fs.mkdirSync(OUT_DIR, { recursive: true });

if (PROCESS_ONLY) {
  const { img, colors } = processRender(fs.readFileSync(PROCESS_ONLY));
  const out = opts.out ? path.resolve(String(opts.out)) : path.join(OUT_DIR, `${NAME}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, PNG.sync.write(img));
  console.log(`Processed ${PROCESS_ONLY} -> ${path.relative(ROOT, out)} (${img.width}x${img.height}, ${colors} colors)`);
  process.exit(0);
}

fs.mkdirSync(RAW_DIR, { recursive: true });
console.log(`Prompt: "${PROMPT}" | name ${NAME} | ${COUNT} image(s) from seed ${SEED} | ${W}x${H}, ${STEPS} steps, cfg ${CFG}, pixel ${PIXEL}, ${COLORS || 'all'} colors`);
const results = [];
for (let n = 0; n < COUNT; n++) {
  const seed = SEED + n;
  const { buf, seconds } = await generate(seed);
  const rawPath = path.join(RAW_DIR, `${NAME}_${seed}.png`);
  fs.writeFileSync(rawPath, buf);
  const { img, bgInfo, colors } = processRender(buf);
  const outPath = path.join(OUT_DIR, `${NAME}_${seed}.png`);
  fs.writeFileSync(outPath, PNG.sync.write(img));
  results.push({ seed, raw: path.relative(ROOT, rawPath), out: path.relative(ROOT, outPath), size: `${img.width}x${img.height}` });
  const bg = bgInfo ? `, bg rgb(${bgInfo.color.join(',')}) removed` : '';
  console.log(`  [${n + 1}/${COUNT}] seed ${seed}: ${seconds.toFixed(1)}s -> ${path.relative(ROOT, outPath)} (${img.width}x${img.height}, ${colors} colors${bg})`);
}
fs.writeFileSync(path.join(RAW_DIR, 'prompt.json'), JSON.stringify({
  prompt: PROMPT, style: STYLE, background: BG, negative: NEGATIVE, size: [W, H], steps: STEPS, cfg: CFG,
  lora: LORA, pixel: PIXEL, colors: COLORS,
  ...(STYLE_REFS.length > 0 ? { styleRefs: STYLE_REFS.map((f) => path.relative(ROOT, f)), styleWeight: STYLE_WEIGHT, styleMode: STYLE_MODE } : {}),
  results,
}, null, 2));
