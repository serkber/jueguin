// Pickaxe ground strike of the yellow-jacket hero (../../walk/v2/sprites/src_sheet.png), one view: one Nano Banana 3
// image (Scenario 1K tier, 16:9 = 1344x756) from the layout template (template_<view>.png: the x6 sprite standing in
// every cell on the output's 6 px grid) and the 8 Blender poses at the same scale (pose_ref_<view>.png), both built by
// make_sheets.py. 6 px per sprite pixel: a 224x126 sprite-pixel canvas, 4x2 cells of 56x63.
// Method: .claude/skills/sprite-animation-from-video. Clean the result with regrid.py, then process.py.
// --notool: the same motion with empty hands (pose_ref_<view>_notool.png: the Blender poses rendered with the Pickaxe
//   hidden, make_sheets.py --notool); the prompt describes the motion and never mentions a tool, so a tool can be
//   drawn over the frames later (and several tools share one animation). Output sheet_raw_<view>_notool.png.
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Usage: node generate.mjs <south|north|west|east> [--notool] [--dry] [--out <name>]
// PAID: 9 CU per run. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const NOTOOL = process.argv.includes('--notool');
const SCALE = 6;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2];
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen), exactly like image 1:',
    'the whole face, the open grey shirt with its yellow lining over the white t-shirt, never a side or back view.',
    'The pickaxe is swung straight toward the viewer, in the middle of the body: at the wind-up it is raised above the head',
    '(the handle seen almost end-on, the iron head above and behind the head), at the impact it hits the ground just in front of the feet.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen), exactly like image 1:',
    'only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, never a front or side view.',
    'The pickaxe is swung away from the viewer, in the middle of the body: at the wind-up it is raised above the head',
    '(the iron head above and behind the head, toward the viewer), at the impact it is in front of the character,',
    'mostly hidden by the body: only a bit of the handle shows between the arms and legs.',
  ],
  west: [
    'STRICT SIDE VIEW FACING WEST (left), exactly like image 1: only one side of the face, the shirt seen from the side,',
    'never a front or three-quarter view. The pickaxe hits the ground in front of the character, on the left.',
  ],
  east: [
    'STRICT SIDE VIEW FACING EAST (right), exactly like image 1: only one side of the face, the shirt seen from the side,',
    'never a front or three-quarter view. The pickaxe hits the ground in front of the character, on the right.',
  ],
};
// Bare-hands motion, per view: where the joined hands travel.
const NOTOOL_VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen), exactly like image 1:',
    'the whole face, the open grey shirt with its yellow lining over the white t-shirt, never a side or back view.',
    'The joined hands move up and down along the middle of the body: above the head at the wind-up,',
    'down in front of the knees at the strike, where the forearms hide part of the jeans.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen), exactly like image 1:',
    'only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, never a front or side view.',
    'The joined hands rise above the head at the wind-up and go down in front of the body, hidden by it, at the strike.',
  ],
  west: ['STRICT SIDE VIEW FACING WEST (left), exactly like image 1: only one side of the face, never a front or three-quarter view.',
    'The arms reach forward and down to the left at the strike.'],
  east: ['STRICT SIDE VIEW FACING EAST (right), exactly like image 1: only one side of the face, never a front or three-quarter view.',
    'The arms reach forward and down to the right at the strike.'],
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

const toolPrompt = [
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output).`,
  'Keep exactly this pixel grid, this character size and this position of the feet in every cell; only the pose changes and the pickaxe is added.',
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin swinging a pickaxe into the ground, seen from the same side as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style, the colours or the body proportions.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that pickaxe swing:',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  '1 ready (bent forward a little, pickaxe held low in front, its head near the ground), 2 dip (knees bend slightly),',
  '3 lift the pickaxe up in front of the chest, 4 wind-up: the pickaxe raised above the head,',
  '5 wind-up further: the pickaxe behind the head, 6 swing down, 7 impact: bent forward, the pickaxe head hits the ground in front with a small dust puff,',
  '8 recover back to ready.',
  'Same character as image 1: same palette, same messy brown hair with the same volume, same face,',
  'same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (about 38 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
  'The feet stay exactly in place in every frame (the knees may bend a little); the arms, the pickaxe and the torso lean move.',
  'The pickaxe has a wooden handle and a grey iron head, about as long as the character\'s legs and torso together.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell, and the whole pickaxe fits inside its cell.',
  'Transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const notoolPrompt = [
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output).`,
  'Keep exactly this pixel grid, this character size and this position of the feet in every cell; only the pose changes.',
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin, seen from the same side as image 1, in a grid of 4 columns x 2 rows.',
  'It shows the MOTION only, not the style, the colours or the body proportions. Copy the pose of each cell: the arms, the hands, the torso lean, the knees.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that motion: a strong two-handed overhead strike toward the ground',
  'with both hands closed into fists and held together, one right above the other, and nothing in the hands (empty fists).',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  '1 ready: leaning forward a little, the arms down and forward, the joined fists low in front of the hips;',
  '2 dip: the knees bend slightly, the body a little lower, the fists still low;',
  '3 lift: the joined fists rise in front of the chest, elbows bent;',
  '4 wind-up: the arms raised, the joined fists above the head;',
  '5 wind-up further: the fists high above and a little behind the head, the chest open, the body leaning back slightly;',
  '6 swing down: the arms come down fast, the fists in front of the face;',
  '7 strike: bent forward strongly, the arms straight down and forward, the fists low in front of the feet, the knees bent;',
  '8 recover: back toward the ready pose.',
  'Same character as image 1: same palette, same messy brown hair with the same volume, same face,',
  'same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.',
  ...NOTOOL_VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (about 38 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
  'The feet stay exactly in place in every frame (the knees may bend a little); the arms and the torso lean move.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell, and the whole body fits inside its cell.',
  'Nothing else is drawn: no object in the hands, no effects, no dust, transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');
const prompt = NOTOOL ? notoolPrompt : toolPrompt;

const out = arg('out', `sheet_raw_${VIEW}${NOTOOL ? '_notool' : ''}`);
const charId = await upload(`template_${VIEW}.png`, `pickaxe4-template-${VIEW}`);
const poseId = await upload(`pose_ref_${VIEW}${NOTOOL ? '_notool' : ''}.png`, `pickaxe4-pose-ref-${VIEW}${NOTOOL ? '-notool' : ''}`);
const body = {
  prompt,
  referenceImages: [charId, poseId],
  resolution: '1K',
  aspectRatio: '16:9',
  background: 'transparent',
  outputFormat: 'png',
  numOutputs: 1,
};
if (DRY) {
  console.log(JSON.stringify(await api('POST', `/generate/custom/${MODEL}?dryRun=true`, body)).slice(0, 600));
  process.exit(0);
}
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
