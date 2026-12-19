// Motion transfer on Scenario: a pose walk cycle drives an existing sprite through Wan 2.2 Animate (Move).
//   1. The 4 pose frames (one row of a 48 px sheet) and the character sprite are scaled x12 onto 720x720 magenta frames.
//   2. Sequence-to-Video loops the pose frames into a driving MP4 (--fps, --cycles).
//   3. Wan 2.2 Animate (Move) copies that motion onto the character image.
// Writes driving.mp4 and animated_<n>.mp4 in <outDir>. No pixelation (test run).
// Usage: node scenario-motion-transfer.mjs <sprite48.png> <poseSheet.png> <poseRow> <outDir> [fps=8] [cycles=12] [resolution=480p]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [spritePath, poseSheetPath, poseRowArg, outDir, fpsArg = '8', cyclesArg = '12', resolution = '480p'] = process.argv.slice(2);
const POSE_ROW = Number(poseRowArg), F = 48, S = 12, CANVAS = 720;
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
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 5000));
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

// 48x48 cell (sx, sy) of src, x12, centred on a 720x720 magenta canvas.
function frame(src, sx, sy) {
  const out = new PNG({ width: CANVAS, height: CANVAS });
  const off = (CANVAS - F * S) / 2;
  for (let y = 0; y < CANVAS; y++) for (let x = 0; x < CANVAS; x++) {
    const o = (y * CANVAS + x) * 4;
    out.data[o] = 255; out.data[o + 1] = 0; out.data[o + 2] = 255; out.data[o + 3] = 255;
    const px = Math.floor((x - off) / S), py = Math.floor((y - off) / S);
    if (x < off || y < off || px >= F || py >= F) continue;
    const i = ((sy + py) * src.width + sx + px) * 4;
    if (src.data[i + 3] > 127) { out.data[o] = src.data[i]; out.data[o + 1] = src.data[i + 1]; out.data[o + 2] = src.data[i + 2]; }
  }
  return out;
}

const sprite = PNG.sync.read(fs.readFileSync(spritePath));
const poses = PNG.sync.read(fs.readFileSync(poseSheetPath));
const character = frame(sprite, 0, 0);
fs.writeFileSync(path.join(outDir, 'character_720.png'), PNG.sync.write(character));
const poseIds = [];
for (let f = 0; f < 4; f++) {
  const p = frame(poses, f * F, POSE_ROW * F);
  fs.writeFileSync(path.join(outDir, `pose_${f + 1}_720.png`), PNG.sync.write(p));
  poseIds.push(await upload(p, `motion-pose-${f + 1}`));
}
const characterId = await upload(character, 'motion-character');

const images = [];
for (let c = 0; c < Number(cyclesArg); c++) images.push(...poseIds);
const [drivingId] = await runJob('model_scenario-image-seq-to-video', { images, outputFormat: 'mp4', fps: Number(fpsArg) });
fs.writeFileSync(path.join(outDir, 'driving.mp4'), await download(drivingId));

const ids = await runJob('model_wan-2-2-14b-animate-move', { videoUrl: drivingId, imageUrl: characterId, resolution, mergeAudio: false });
let n = 0;
for (const id of ids) {
  const file = path.join(outDir, `animated_${++n}.mp4`);
  fs.writeFileSync(file, await download(id));
  console.log('Saved', file);
}
fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({ fps: Number(fpsArg), cycles: Number(cyclesArg), resolution, drivingId, characterId, outputs: ids }, null, 2));
