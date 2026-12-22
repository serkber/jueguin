// Run cycle of the hoodie character (copied from ../../run) (sprites/char_<view>.png, 48x48 frames), one view: one Nano Banana 3 image
// (Scenario 1K tier, 16:9 = 1344x756), same layout as ../../walk/v2 (--template mode, always): image 1 is
// template_<view>_1344.png (the x7 sprite standing in every 48x54 cell, 7 px per sprite pixel), image 2 the sheet of 8 key
// poses of the Blender mannequin running in place (pose_ref_<view>_1344.png, make_pose_sheets.py, renders from
// ../blender/run_mannequin.blend). Clean with regrid.py, then process.py. West is mirrored from east (mirror_view.py).
// v2: in the pose renders the mannequin's right arm and leg are orange and the left ones green, and the prompt names
// each pose's limbs by colour, so the model doesn't swap sides (v1's south and east did).
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Hoodie copy: north uses the same coloured-limb references (../blender/limb_colors.py) and this prompt too.
// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]
// PAID: 9 CU per run. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const SCALE = 7;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2];
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen) and runs toward the viewer, exactly like image 1:',
    'the whole face under the long black bangs, the front of the baggy olive green hoodie with its kangaroo pocket, never a side or back view.',
    'Seen from the front, the character\'s right side (ORANGE limbs in image 2) is on the LEFT of the screen and its left side (GREEN limbs) on the RIGHT of the screen.',
    'Seen from the front, the knee driving forward comes up toward the viewer, the foot kicked up behind shows the sole and hides behind the other leg;',
    'the bent arms pump forward and back, so the forward fist looks a bit bigger and higher.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen) and runs away from the viewer, exactly like image 1:',
    'only the back of the head (messy black hair, no face) and the back of the olive green hoodie with the hood lying on the shoulders, never a front or side view.',
    'Seen from behind, the foot kicked up behind shows the whole sole of the shoe, and the bent arms pump forward and back beside the body.',
    'Seen from behind, the character\'s right side (ORANGE limbs in image 2) is on the RIGHT of the screen and its left side (GREEN limbs) on the LEFT of the screen.',
  ],
  east: [
    'SIDE VIEW FACING EAST (right), running to the right, exactly like image 1, the hoodie seen from the side, the hood behind the neck, never a front or back view.',
    'The character\'s right side (ORANGE limbs in image 2) faces the viewer: the orange arm and leg are the NEAR ones, drawn in front of the body;',
    'the green arm and leg are the FAR ones, behind the body and partly hidden by it.',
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
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output). `,
  'Keep exactly this pixel grid, this character size and this ground line in every cell; only the pose changes.',
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin RUNNING in place, seen from the same side as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',
  'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are GREEN, only so you can tell the two sides apart:',
  'follow exactly which limb is where in every pose, but draw the limbs with the character\'s own colours (olive green sleeves, skin, grey-blue ripped jeans, dark brown boots), never orange or green.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that run cycle, a real human run, not a walk:',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  '1 contact: the left (green) leg reaches out in front almost straight and lands on the heel with the toe up, the right (orange) leg is bent behind with the heel kicked up, the right (orange) arm forward and the left (green) arm back;',
  '2 down: the body is at its lowest, the left (green) leg is bent under the body taking the weight, the right (orange) knee swings forward high;',
  '3 push-off: the left (green) leg pushes the body forward and straightens behind, rolling onto the toes, the right (orange) knee is high in front;',
  '4 flight: BOTH FEET OFF THE GROUND, the body at its highest, the left (green) leg stretched behind with the toe pointing down, the right (orange) leg reaching forward with the toe up, the left (green) arm forward;',
  '5 to 8: the same four poses with the sides swapped: in 5 the right (orange) leg lands in front and the left (green) arm is forward, in 8 the right (orange) leg is stretched behind.',
  'Arms bent about 90 degrees at the elbow, fists pumping forward and back opposite to the legs, the torso leaning a little forward.',
  'The character runs in place: the body stays in the same spot in every cell, only the legs, the arms and the up and down bounce move;',
  'in the flight cells (4 and 8) the whole character is a little higher and the lowest foot is clearly above the ground line.',
  'Same character as the reference: same palette, same messy spiky black hair with the same volume and the long bangs over the eyes, same face,',
  'same baggy olive green long-sleeved hoodie (hood down, the same dirt stains), same grey-blue ripped jeans with the same torn patches, same dark brown boots.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (37 sprite pixels tall, the same size in sprite pixels in every cell),',
  'NOT the mannequin\'s proportions.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'Transparent background, no ground, no shadow, no motion lines, no dust, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}`);
const charId = await upload(`template_${VIEW}_${W}.png`, `hoodie-run2-template-${VIEW}`);
const poseId = await upload(`pose_ref_${VIEW}_${W}.png`, `hoodie-run2-pose-ref-${VIEW}`);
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
