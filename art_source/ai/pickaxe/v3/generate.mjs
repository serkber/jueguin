// Pickaxe ground strike, one view: one Nano Banana 3 image (2048x1024, 4x2 cells of 512) from the x8 sprite of that
// view and a 4x2 sheet of key poses rendered from the Blender mannequin (../blender/pickaxe_mannequin.blend).
// Same method as ../v2/generate.mjs (see .claude/skills/sprite-animation-from-video).
// Usage: node generate.mjs <south|north|west|east> [--res 1K --aspect 16:9 --scale 6 --char <png> --pose <png> --out <name>]
//   default: exact 2048x1024 (billed as 2K, 13 CU) with char_<view>_8x.png and pose_ref_<view>.png
//   --res: Scenario resolution tier instead of an exact size (1K = 9 CU, size picked by the model from --aspect)
// PAID: 13 CU per run at the exact size, 9 CU with --res 1K. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const RES = arg('res'), ASPECT = arg('aspect', '16:9'), SCALE = Number(arg('scale', 8));
const CHAR = arg('char', `char_${VIEW}_8x.png`), POSE = arg('pose', `pose_ref_${VIEW}.png`);
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen), exactly like image 1:',
    'the whole face with both lenses of the glasses, the open plaid shirt over the white t-shirt, never a side or back view.',
    'The pickaxe is swung straight toward the viewer, in the middle of the body: at the wind-up it is raised above the head',
    '(the handle seen almost end-on, the iron head above and behind the head), at the impact it hits the ground just in front of the feet.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen), exactly like image 1:',
    'only the back of the head (hair and ears, no face, no glasses) and the back of the plaid shirt, never a front or side view.',
    'The pickaxe is swung away from the viewer, in the middle of the body: at the wind-up it is raised above the head',
    '(the iron head above and behind the head, toward the viewer), at the impact it is in front of the character,',
    'mostly hidden by the body: only a bit of the handle shows between the arms and legs.',
  ],
  west: [
    'STRICT SIDE PROFILE FACING WEST (left), exactly like image 1: only one side of the face and only one lens of the glasses are visible,',
    'the shirt is seen from the side, never a front or three-quarter view. The pickaxe hits the ground in front of the character, on the left.',
  ],
  east: [
    'STRICT SIDE PROFILE FACING EAST (right), exactly like image 1: only one side of the face and only one lens of the glasses are visible,',
    'the shirt is seen from the side, never a front or three-quarter view. The pickaxe hits the ground in front of the character, on the right.',
  ],
};
if (!VIEWS[VIEW]) throw new Error('Usage: node generate.mjs <south|north|west|east>');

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
  `Image 1 is a pixel art game character sprite (shown at ${SCALE}x: every sprite pixel is a ${SCALE}x${SCALE} block).`,
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin swinging a pickaxe into the ground, seen from the same side as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that pickaxe swing:',
  'a grid of 4 columns x 2 rows of equal cells, one pose per cell, left to right and top to bottom, in this order:',
  '1 ready (bent forward a little, pickaxe held low in front, its head near the ground), 2 dip (knees bend slightly),',
  '3 lift the pickaxe up in front of the chest, 4 wind-up: the pickaxe raised above the head,',
  '5 wind-up further: the pickaxe behind the head, 6 swing down, 7 impact: bent forward, the pickaxe head hits the ground in front with a small dust puff,',
  '8 recover back to ready.',
  'Same character as the reference: same palette, same messy brown hair with the same volume, same glasses,',
  'same red and black plaid shirt, same light blue jeans, same brown and white shoes.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, same proportions as image 1, NOT the mannequin\'s proportions.',
  'The feet stay exactly in place in every frame (the knees may bend a little); the arms, the pickaxe and the torso lean move.',
  'The pickaxe has a wooden handle and a grey iron head.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell, and the whole pickaxe fits inside its cell.',
  'Transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}`);
const charId = await upload(CHAR, `pickaxe-char-${VIEW}-${SCALE}x`);
const poseId = await upload(POSE, `pickaxe-pose-ref-${VIEW}`);
const body = {
  prompt,
  referenceImages: [charId, poseId],
  ...(RES ? { resolution: RES, aspectRatio: ASPECT } : { width: 2048, height: 1024 }),
  background: 'transparent',
  outputFormat: 'png',
  numOutputs: 1,
};
const job = await api('POST', `/generate/custom/${MODEL}`, body);
const jobId = job.job.jobId;
fs.writeFileSync(path.join(DIR, `${out}.json`), JSON.stringify({ model: MODEL, view: VIEW, body, jobId }, null, 2));
console.log(VIEW, 'job', jobId);
let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log(VIEW, 'status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
const [id] = last.job.metadata.assetIds;
const a = await api('GET', `/assets/${id}`);
fs.writeFileSync(path.join(DIR, `${out}.png`), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', `${out}.png`);
