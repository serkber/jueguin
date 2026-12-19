// Shovel dig of the yellow-jacket hero (../../walk/v2/sprites/src_sheet.png), bare hands, one view: one Nano Banana 3
// image (Scenario 1K tier, 16:9 = 1344x756) from the layout template (template_<view>.png, the x6 sprite standing in
// every cell, same as ../../pickaxe/v4) and 8 key poses of one dig rendered without the shovel (pose_ref_<view>.png,
// make_sheets.py from ../blender/shovel_mannequin.blend). The prompt describes the motion and never names a tool, so
// any digging tool can be drawn over the frames later. One dig only: push the blade in, lever, lift a little soil,
// back to the start (no throw). Stance from the user's photos: left foot half a step forward, torso leaning forward,
// head up, fists in front of the belly. Clean with regrid.py --pitch 6, then process.py; west = east mirrored (mirror_view.py).
// --video: image 2 is pose_ref_<view>_video.png, 8 frames of the user's own video of the dig (make_video_sheet.py)
//   instead of the mannequin, with a pose list that follows that video. Output sheet_raw_<view>_video.png.
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Usage: node generate.mjs <south|north|east> [--video] [--dry] [--out <name>]
// PAID: 9 CU per run. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const VIDEO = process.argv.includes('--video');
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
    'Both fists work in front of the belly, the right fist (left of the image) higher and the left fist a little lower,',
    'pointing down toward the ground in front of the feet; the left foot (right of the image) is half a step closer to the viewer.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen), exactly like image 1:',
    'only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, never a front or side view.',
    'The fists work in front of the body, hidden by it; the bent elbows show at the sides and the head tilts forward with the lean.',
  ],
  east: [
    'STRICT SIDE VIEW FACING EAST (right), exactly like image 1: only one side of the face, never a front or three-quarter view.',
    'The left foot is half a step in front of the right one; the arms reach forward and down to the right, toward the ground in front of the feet.',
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

// Image 2 and the pose list: the mannequin renders, or the user's video (the room around them is not part of the motion).
const IMAGE2 = VIDEO
  ? ['Image 2 is a reference sheet of 8 frames of a video of a real person doing the motion in a room, seen from the same side as image 1,',
    'in a grid of 4 columns x 2 rows. It shows the MOTION only: not the person\'s look, clothes, hair or body proportions, and not the room.',
    'Copy the pose of each cell: the arms, the hands, the torso lean, the knees.']
  : ['Image 2 is a reference sheet of 8 key poses of a 3D mannequin, seen from the same side as image 1, in a grid of 4 columns x 2 rows.',
    'It shows the MOTION only, not the style, the colours or the body proportions. Copy the pose of each cell: the arms, the hands, the torso lean, the knees.'];
const POSE_LIST = VIDEO
  ? ['1 ready: the stance of image 2, both hands in front of the belly as if gripping;',
    '2 start: the hands start to go down and forward;',
    '3 thrust: the hands drive down hard toward the ground in front, the torso leaning forward;',
    '4 lowest: bent forward the most, the knees bent, both hands down near the front knee;',
    '5 pry: the hands pull back a little, still low;',
    '6 lift: the hands come up, the torso straightens;',
    '7 the hands back in front of the belly;',
    '8 back to the ready pose.']
  : null;
const prompt = [
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output).`,
  'Keep exactly this pixel grid, this character size and this height of the feet in every cell; only the pose changes.',
  ...IMAGE2,
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that motion: one digging stroke,',
  'with both hands closed into fists as if gripping, one above the other in front of the belly, the left fist lower and further forward,',
  'and nothing in the hands (empty fists). The character pushes down into the ground in front of the feet, pries back, lifts a small weight a little',
  'and returns to the first pose; nothing is thrown.',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  ...(POSE_LIST || [
    '1 ready: a wide stance with the left foot half a step forward, the knees a little bent, the torso leaning well forward with the head up looking ahead,',
    'both fists low in front of the belly;',
    '2 raise: both fists rise a little, the body straighter;',
    '3 push: leaning forward with the knees slightly bent, both fists push down toward the ground in front;',
    '4 pry: the most bent forward, the right fist pulled back and down to the right hip, the left fist stays low in front;',
    '5 lift: both arms swing forward and up a little, as if lifting a weight from the ground;',
    '6 hold: the torso straighter, both arms reaching forward at hip height, holding the weight up;',
    '7 lower: the fists go back down toward the ground in front;',
    '8 back to the ready pose.',
  ]),
  'Same character as image 1: same palette, same messy brown hair with the same volume, same face,',
  'same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (about 38 sprite pixels tall when standing), NOT the proportions of image 2.',
  'The feet keep that stance and stay exactly in place in every frame (the knees bend a little more when pushing); the arms and the torso lean move.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the feet at the same height in every cell, and the whole body fits inside its cell.',
  'Nothing else is drawn: no object in the hands, no soil, no effects, no dust, transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}${VIDEO ? '_video' : ''}`);
const charId = await upload(`template_${VIEW}.png`, `dig1-template-${VIEW}`);
const poseId = await upload(`pose_ref_${VIEW}${VIDEO ? '_video' : ''}.png`, `dig1-pose-ref-${VIEW}${VIDEO ? '-video' : ''}`);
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
