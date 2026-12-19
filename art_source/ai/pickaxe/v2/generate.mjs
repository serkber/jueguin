// Pickaxe swing, east profile: one Nano Banana 3 image (2048x1024, 4x2 cells of 512) from the x8 sprite and a 4x2
// sheet of key poses taken from the reference video. Follows proceso_frames_pico_sprite.md (step 2).
// Usage: node generate.mjs <outName>     (reads char_east_8x.png and pose_ref.png next to this script)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] ?? 'sheet_raw';
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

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
  (await api('POST', '/assets', { image: 'data:image/png;base64,' + fs.readFileSync(path.join(DIR, file)).toString('base64'), name })).asset.id;

const prompt = [
  'Image 1 is a pixel art game character sprite (shown at 8x: every sprite pixel is an 8x8 block).',
  'Image 2 is a reference sheet of 8 key poses of a person swinging a pickaxe into the ground, in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that pickaxe swing:',
  'a grid of 4 columns x 2 rows of 512x512 cells, one pose per cell, left to right and top to bottom, in this order:',
  '1 ready (pickaxe held low in front), 2 dip (knees bend slightly), 3 lift the pickaxe, 4 wind-up behind the head,',
  '5 wind-up behind the head, further back, 6 swing down, 7 impact: the pickaxe head hits the ground in front with a small dust puff,',
  '8 recover back to ready.',
  'Same character as the reference: same palette, same messy brown hair with the same volume, same glasses,',
  'same red and black plaid shirt, same light blue jeans, same brown and white shoes.',
  'STRICT SIDE PROFILE FACING EAST (right), exactly like image 1: only one side of the face and only one lens of the glasses are visible,',
  'the shirt is seen from the side, no white t-shirt or chest visible, never a front or three-quarter view.',
  'Compact top-down RPG look like the original sprite: big head, short body, same proportions as image 1.',
  'The legs stay still and together, the feet stay exactly in place in every frame; only the arms, the pickaxe and a small torso lean move.',
  'The pickaxe has a wooden handle and a grey iron head.',
  'Clean pixel art with big crisp pixels, each sprite pixel an 8x8 block, no anti-aliasing, no gradients, no blurry outlines,',
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell.',
  'Transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const charId = await upload('char_east_8x.png', 'pickaxe-char-east-8x');
const poseId = await upload('pose_ref.png', 'pickaxe-pose-ref');
const body = {
  prompt,
  referenceImages: [charId, poseId],
  width: 2048,
  height: 1024,
  background: 'transparent',
  outputFormat: 'png',
  numOutputs: 1,
};
const job = await api('POST', `/generate/custom/${MODEL}`, body);
const jobId = job.job.jobId;
fs.writeFileSync(path.join(DIR, `${OUT}.json`), JSON.stringify({ model: MODEL, body, jobId }, null, 2));
console.log('Job', jobId);
let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('Status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
const [id] = last.job.metadata.assetIds;
const a = await api('GET', `/assets/${id}`);
fs.writeFileSync(path.join(DIR, `${OUT}.png`), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', `${OUT}.png`);
