// Pose transfer on Scenario: redraw an existing sprite in the poses of another walk cycle, then pixelate.
//   1. Reference A: the character sprite (x8, magenta bg). Reference B: 2x2 grid of the pose frames (x8, magenta bg).
//   2. Gemini 3.1 edits: the character from A in each pose of B, same 2x2 layout.
//   3. Pixelate Studio: 2x2 sheet -> 48 px frames, character's own palette, magenta removed, hard alpha, shared palette.
//   4. Writes walk_pose_<n>.png (4x1 strip, 48 px frames) + the raw outputs.
// Usage: node scenario-pose-transfer.mjs <sprite48.png> <poseSheet.png> <poseRow> <outDir> [numOutputs]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [spritePath, poseSheetPath, poseRowArg, outDir, numArg = '1'] = process.argv.slice(2);
const POSE_ROW = Number(poseRowArg);
const F = 48, S = 8;
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';
fs.mkdirSync(outDir, { recursive: true });

async function api(method, route, body) {
  const res = await fetch(API + route, {
    method,
    headers: { Authorization: AUTH, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}
async function runJob(modelId, body) {
  const job = await api('POST', `/generate/custom/${modelId}`, body);
  const jobId = job.job.jobId;
  let last;
  for (let i = 0; i < 150; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    last = await api('GET', `/jobs/${jobId}`);
    if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
  }
  console.log(modelId, jobId, last.job.status, JSON.stringify(last.job.billing));
  if (last.job.status !== 'success') throw new Error(JSON.stringify(last.job).slice(0, 1500));
  return last.job.metadata.assetIds;
}
async function download(assetId) {
  const a = await api('GET', `/assets/${assetId}`);
  return Buffer.from(await (await fetch(a.asset.url)).arrayBuffer());
}
const upload = async (png, name) =>
  (await api('POST', '/assets', { image: 'data:image/png;base64,' + PNG.sync.write(png).toString('base64'), name })).asset.id;

// Draw a 48x48 region of src (sx, sy) scaled xS into dst at (dx, dy), on magenta.
function blit(src, sx, sy, dst, dx, dy) {
  for (let y = 0; y < F * S; y++) for (let x = 0; x < F * S; x++) {
    const si = ((sy + Math.floor(y / S)) * src.width + sx + Math.floor(x / S)) * 4;
    const di = ((dy + y) * dst.width + dx + x) * 4;
    const a = src.data[si + 3] > 127;
    dst.data[di] = a ? src.data[si] : 255;
    dst.data[di + 1] = a ? src.data[si + 1] : 0;
    dst.data[di + 2] = a ? src.data[si + 2] : 255;
    dst.data[di + 3] = 255;
  }
}

const sprite = PNG.sync.read(fs.readFileSync(spritePath));
const poses = PNG.sync.read(fs.readFileSync(poseSheetPath));
const refA = new PNG({ width: F * S, height: F * S });
blit(sprite, 0, 0, refA, 0, 0);
const refB = new PNG({ width: F * S * 2, height: F * S * 2 });
for (let f = 0; f < 4; f++) blit(poses, f * F, POSE_ROW * F, refB, (f % 2) * F * S, Math.floor(f / 2) * F * S);
fs.writeFileSync(path.join(outDir, 'ref_character.png'), PNG.sync.write(refA));
fs.writeFileSync(path.join(outDir, 'ref_poses_2x2.png'), PNG.sync.write(refB));

// Palette of the character (hex) for Pixelate Studio.
const pal = new Set();
for (let i = 0; i < sprite.data.length; i += 4) if (sprite.data[i + 3] > 127)
  pal.add('#' + [0, 1, 2].map((k) => sprite.data[i + k].toString(16).padStart(2, '0')).join(''));
const palette = [...pal];

const [idA, idB] = [await upload(refA, 'pose-ref-character'), await upload(refB, 'pose-ref-poses')];
const prompt = [
  'Image 1 is a pixel art game character. Image 2 is a 2x2 grid of four walk-cycle poses of a different character.',
  'Redraw the character from image 1 four times, in the exact body pose of each cell of image 2 (legs, feet, arms, slight body bob),',
  'keeping the same 2x2 grid layout, cell positions, character size and position inside each cell as image 2.',
  'The character must keep image 1\'s exact design in every cell: same face, hair shape, hoodie, ripped jeans, boots, colors, proportions and dark outline.',
  'Front view facing the viewer, same top-down RPG perspective as image 1. Crisp pixel art with big square pixels, no anti-aliasing,',
  'no text, no grid lines, no ground shadow, flat solid pure magenta #FF00FF background.',
].join(' ');
fs.writeFileSync(path.join(outDir, 'prompt.json'), JSON.stringify({ prompt, palette }, null, 2));

const editIds = await runJob('model_google-gemini-3-1-flash', {
  prompt, referenceImages: [idA, idB], aspectRatio: '1:1', resolution: '1K', numOutputs: Number(numArg),
});
let n = 0;
for (const editId of editIds) {
  n++;
  fs.writeFileSync(path.join(outDir, `edit_${n}.png`), await download(editId));
  const [pixId] = await runJob('model_sc-pixelate-studio', {
    image: editId, outputSize: F, method: 'adaptive', palette: 'custom', customPalette: palette,
    removeBackground: true, backgroundColor: '#FF00FF', backgroundTolerance: 25, hardAlpha: true,
    sheetColumns: 2, sheetRows: 2, stabilizeFrames: true,
  });
  const pixBuf = await download(pixId);
  fs.writeFileSync(path.join(outDir, `pixel_2x2_${n}.png`), pixBuf);
  const pix = PNG.sync.read(pixBuf);
  const cw = pix.width / 2, ch = pix.height / 2;
  // 2x2 -> 4x1 strip of 48x48 frames, each cell centred horizontally, bottom-aligned.
  const strip = new PNG({ width: F * 4, height: F });
  for (let f = 0; f < 4; f++) {
    const ox = (f % 2) * cw, oy = Math.floor(f / 2) * ch;
    const dx = f * F + Math.floor((F - cw) / 2), dy = F - ch;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const tx = dx + x, ty = dy + y;
      if (tx < f * F || tx >= (f + 1) * F || ty < 0 || ty >= F) continue;
      const si = ((oy + y) * pix.width + ox + x) * 4, di = (ty * strip.width + tx) * 4;
      for (let k = 0; k < 4; k++) strip.data[di + k] = pix.data[si + k];
    }
  }
  fs.writeFileSync(path.join(outDir, `walk_pose_${n}.png`), PNG.sync.write(strip));
  console.log(`walk_pose_${n}.png from ${pix.width}x${pix.height} pixelated sheet`);
}
