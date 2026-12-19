// Walk cycle, one view: one Nano Banana 3 image (Scenario 1K tier, 16:9, 4x2 cells) from the x6 sprite of that view
// and a 4x2 sheet of 8 key poses rendered from the Blender mannequin (../blender/walk_mannequin.blend).
// Same method as ../../pickaxe/v3/generate.mjs (see .claude/skills/sprite-animation-from-video); clean the result with
// regrid.py, then process.py.
// Usage: node generate.mjs <south|north|west|east> [--2k] [--out <name>]
//   default: 1K tier (16:9, size picked by the model) with char_<view>_6x.png and pose_ref_<view>_169.png
//   --2k: exact 2048x1024 (4x2 cells of 512) with char_<view>_8x.png and pose_ref_<view>.png; no regrid.py needed
// PAID: 9 CU per run at 1K, 13 CU with --2k. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const HI = process.argv.includes('--2k');
const SCALE = HI ? 8 : 6;
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen) and walks toward the viewer, exactly like image 1:',
    'the whole face with both lenses of the glasses, the open plaid shirt over the white t-shirt, never a side or back view.',
    'Seen from the front, the stepping foot comes toward the viewer and looks a little lower on the screen, the lifted foot shows its sole less;',
    'the arms swing forward and back, so the forward hand looks a bit bigger and lower.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen) and walks away from the viewer, exactly like image 1:',
    'only the back of the head (hair and ears, no face, no glasses) and the back of the plaid shirt, never a front or side view.',
    'Seen from behind, the lifted foot shows the sole of the shoe, and the arms swing forward and back beside the body.',
  ],
  west: [
    'STRICT SIDE PROFILE FACING WEST (left), walking to the left, exactly like image 1: only one side of the face and only one lens',
    'of the glasses are visible, the shirt is seen from the side, never a front or three-quarter view.',
  ],
  east: [
    'STRICT SIDE PROFILE FACING EAST (right), walking to the right, exactly like image 1: only one side of the face and only one lens',
    'of the glasses are visible, the shirt is seen from the side, never a front or three-quarter view.',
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
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin walking in place, seen from the same side as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that walk cycle:',
  'a grid of 4 columns x 2 rows of equal cells, one pose per cell, left to right and top to bottom, in this order:',
  '1 contact: one foot steps in front, heel down, the other foot behind on its toes, the opposite arm forward;',
  '2 down: the body is at its lowest, the front leg takes the weight with the knee a little bent;',
  '3 passing: the supporting leg is straight under the body, the other foot is lifted and passes it, the arms are close to the body;',
  '4 up: the body is at its highest, the lifted foot reaches forward;',
  '5 to 8: the same four poses with the legs and the arms swapped (the other foot steps in front).',
  'The character walks in place: the body stays in the same spot in every cell, only the legs, the arms and a small up and down bob move.',
  'Same character as the reference: same palette, same messy brown hair with the same volume, same glasses,',
  'same red and black plaid shirt, same light blue jeans, same brown and white shoes.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and the same size as image 1,',
  'NOT the mannequin\'s proportions.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the planted foot at the same height in every cell.',
  'Transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}_${HI ? '2k' : '1k'}`);
const charId = await upload(`char_${VIEW}_${SCALE}x.png`, `walk-char-${VIEW}-${SCALE}x`);
const poseId = await upload(HI ? `pose_ref_${VIEW}.png` : `pose_ref_${VIEW}_169.png`, `walk-pose-ref-${VIEW}`);
const body = {
  prompt,
  referenceImages: [charId, poseId],
  ...(HI ? { width: 2048, height: 1024 } : { resolution: '1K', aspectRatio: '16:9' }),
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
