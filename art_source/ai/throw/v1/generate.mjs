// Overhead throw of the yellow-jacket hero (4 frames), one view: one Nano Banana 3 image (Scenario 1K tier, 16:9 =
// 1344x756) from the layout template (template_<view>.png: the hero's hold pose x6 in each of 2x2 cells of 112x63
// sprite px) and the 4 key poses of the bare-hand mannequin (pose_ref_<view>.png, make_sheets.py from
// ../blender/throw_lib.py). Hold the (unseen) object overhead -> wind up behind the head -> release forward ->
// follow through. The prompt never names the object: the game draws the carried entity itself, so the hands are empty.
// Clean with regrid.py --pitch 6, then process.py; west = east mirrored (mirror_view.py).
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]
// PAID: ~9 CU per run. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const SCALE = 6;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 2, H / SCALE / 2];
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen), exactly like image 1:',
    'the whole face, the open grey shirt with its yellow lining over the white t-shirt, never a side or back view.',
    'The throw comes toward the viewer: when the arms go back they drop behind the head (only the forearms and hands peek out',
    'above it), and when they throw they come forward and down over the chest toward the viewer.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen), exactly like image 1:',
    'only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, never a front or side view.',
    'The throw goes away from the viewer: on the wind-up the hands come back over the head toward the viewer, on the throw',
    'the arms go forward and away, so only the upper arms and the elbows show beside the head and shoulders.',
  ],
  east: [
    'STRICT SIDE VIEW FACING EAST (right), exactly like image 1: only one side of the face, never a front or three-quarter view.',
    'The throw goes to the right: on the wind-up the arms bend back behind the head (to the left) and the body leans back;',
    'on the throw the arms reach out to the right in front of the face, then follow through forward and down to the right.',
  ],
};
if (!VIEWS[VIEW]) throw new Error('Usage: node generate.mjs <south|north|east>');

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
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands in the same pose in each of the 4 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output):`,
  'both arms raised above the head with open empty hands, as if holding something big overhead.',
  'Keep exactly this pixel grid, this character size and this height of the feet in every cell; only the pose changes.',
  'Image 2 is a reference sheet of 4 key poses of a 3D mannequin, seen from the same side as image 1, in a grid of 2 columns x 2 rows.',
  'It shows the MOTION only, not the style, the colours or the body proportions. Copy the pose of each cell: the arms, the hands, the torso lean, the knees.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that motion: a two-handed overhead throw,',
  'like throwing a big box held over the head forward with both hands. The hands are open and EMPTY in every frame: nothing is drawn in them.',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 2 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  '1 hold: exactly the pose of image 1, both arms up above the head, hands open, standing straight;',
  '2 wind-up: the knees give a little, the body leans back, the elbows bend and both hands go back behind the head;',
  '3 release: the body whips forward, both arms stretched forward and a little up in front of the face, hands open, as the object leaves them;',
  '4 follow-through: the torso leans forward, both arms keep going forward and down to chest height, hands open.',
  'Same character as image 1: same palette, same messy brown hair with the same volume, same face,',
  'same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (about 38 sprite pixels tall from the feet to the top of the head), NOT the proportions of image 2.',
  'The feet stay planted exactly in place in every frame; the arms, the torso lean and a little knee bend move.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell, and the whole body fits inside its cell.',
  'Nothing else is drawn: no box or object, no motion lines, no effects, no dust, transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}`);
const charId = await upload(`template_${VIEW}.png`, `throw1-template-${VIEW}`);
const poseId = await upload(`pose_ref_${VIEW}.png`, `throw1-pose-ref-${VIEW}`);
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
