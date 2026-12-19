// Pickaxe swing: 8 frames of the side-view hero, posed after key frames of a reference video, through a Scenario
// image-edit model. One image with the 8 frames in a row; downscaling / palette clean-up is done locally afterwards.
// Usage: node scenario-pickaxe.mjs <character.png> <framesDir> <outDir> [--model id] [--outputs n]
//   framesDir: pose_1.png .. pose_8.png (key frames of the reference video, in order).
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const [charPath, framesDir, outDir] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--model') && !args[i - 1]?.startsWith('--outputs'));
const MODEL = flag('--model', 'model_google-gemini-nano-banana-3');
const OUTPUTS = Number(flag('--outputs', '1'));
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
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 800)}`);
  return JSON.parse(text);
}
const upload = async (file, name) =>
  (await api('POST', '/assets', { image: 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'), name })).asset.id;

const poseFiles = fs.readdirSync(framesDir).filter((f) => /^pose_\d+\.png$/.test(f))
  .sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5)));
if (poseFiles.length !== 8) throw new Error(`Expected 8 pose_N.png in ${framesDir}, found ${poseFiles.length}`);

const GRID = MODEL.includes('gemini-3-1-flash'); // no 8:1 ratio there: 4 x 2 grid in 16:9
const layout = GRID
  ? 'Draw a sprite sheet: the character from image 1, 8 times, in a grid of 4 columns and 2 rows of equal cells (frames 1-4 in the top row, 5-8 in the bottom row, left to right),'
  : 'Draw a sprite sheet: the character from image 1, 8 times, side by side in one horizontal row of 8 equal cells,';
const prompt = [
  'Image 1 is a pixel art game character seen from the side, facing right (side view of a top-down RPG).',
  'Images 2 to 9 are 8 consecutive frames of a reference video of a person swinging a pickaxe down to strike the ground.',
  layout,
  'one cell per frame, in the body pose of images 2 to 9 in that order: frame 1 = image 2, ..., frame 8 = image 9.',
  'The character holds a pickaxe (wooden handle, grey iron head) with both hands: wind-up, pickaxe raised over the head,',
  'strike, the pickaxe head hitting the ground in front of the feet, recoil, back to the start pose.',
  'Keep the character exactly as in image 1: same side view facing right, same perspective, same proportions and size',
  '(tall slim body, big messy brown hair, glasses, red and black plaid shirt, light blue jeans, brown and white sneakers),',
  'same colors and palette, same 1-pixel black outline, same big square pixels as image 1 (the same pixel size in every frame).',
  'The feet stay on the same ground line in every cell. Only the arms, torso lean, head tilt and the pickaxe change between frames.',
  'Crisp hard-edged pixel art, no anti-aliasing, no blur, no gradients, no motion blur, no dust, no ground, no shadow,',
  'no text, no numbers, no grid lines,',
  GRID ? 'flat solid pure magenta #FF00FF background.' : 'transparent background.',
].join(' ');

const charId = await upload(charPath, 'pickaxe-character');
const poseIds = [];
for (const f of poseFiles) poseIds.push(await upload(path.join(framesDir, f), `pickaxe-${f}`));
console.log('Uploaded', charId, poseIds.join(' '));

const body = GRID
  ? { prompt, referenceImages: [charId, ...poseIds], aspectRatio: '16:9', resolution: '1K', numOutputs: OUTPUTS }
  : { prompt, referenceImages: [charId, ...poseIds], width: 4096, height: 512, background: 'transparent', outputFormat: 'png', numOutputs: OUTPUTS };
const route = `/generate/custom/${MODEL}`;
const job = await api('POST', route, body);

const jobId = job.job.jobId;
fs.writeFileSync(path.join(outDir, 'prompt.json'), JSON.stringify({ model: MODEL, body, jobId }, null, 2));
console.log('Job', jobId);
let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('Status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
let n = 0;
for (const id of last.job.metadata.assetIds) {
  const a = await api('GET', `/assets/${id}`);
  const buf = Buffer.from(await (await fetch(a.asset.url)).arrayBuffer());
  const file = path.join(outDir, `raw_${++n}.png`);
  fs.writeFileSync(file, buf);
  console.log('Saved', file);
}
