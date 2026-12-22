// Walk cycle of the hoodie character (copied from ../../walk/v2; sprites/char_<view>.png, 48x48 frames), one view: one Nano Banana 3 image
// (Scenario 1K tier, 16:9 = 1344x756) from the x7 sprite and a 1344x756 sheet of 8 key poses from the Blender
// mannequin (../blender/walk_mannequin.blend). 7 px per sprite pixel fits 1K exactly: a 192x108 sprite-pixel canvas,
// 4x2 cells of 48x54 (the sprite's own 48 px frame width).
// Same method as ../../pickaxe/v3/generate.mjs (see .claude/skills/sprite-animation-from-video); clean the result with
// regrid.py, then process.py.
// --2k: exact 1536x768 at 8 px per sprite pixel instead: a 192x96 canvas, 4x2 cells of 48x48 (the sprite's frame), reads
//   char_<view>_8x.png and pose_ref_<view>_1536.png. Whole-pixel grid, so regrid.py only confirms it.
// --template (1K only): image 1 is template_<view>_1344.png, the x7 sprite standing in every cell of a sheet laid out like
//   the output (same 7 px grid, cells, feet row), instead of the lone sprite: shows the model the pixel size and the
//   character size to keep (alone it tends to draw 5.25 px pixels and a 1.45x bigger character).
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Hoodie copy: always --template (template_<view>_1344.png from ../make_inputs.py), pose references with the right arm and
// leg orange and the left ones green (../blender/limb_colors.py, ../make_pose_sheets.py), and the prompt names each pose's
// limbs by colour like ../../run/v2. West is mirrored from east (mirror_view.py). No --2k inputs here.
// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]
// PAID: 9 CU per run at 1K, 13 CU with --2k. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEW = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const HI = process.argv.includes('--2k');
const DRY = process.argv.includes('--dry');
const TEMPLATE = !HI;
const SCALE = HI ? 8 : 7;
const [W, H] = HI ? [1536, 768] : [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2];
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';

const VIEWS = {
  south: [
    'STRICT FRONT VIEW: the character faces the viewer (down on the screen) and walks toward the viewer, exactly like image 1:',
    'the whole face under the long black bangs, the front of the baggy olive green hoodie with its kangaroo pocket, never a side or back view.',
    'Seen from the front, the stepping foot comes toward the viewer and looks a little lower on the screen, the lifted foot shows its sole less;',
    'the arms swing forward and back, so the forward hand looks a bit bigger and lower.',
    'Seen from the front, the character\'s right side (ORANGE limbs in image 2) is on the LEFT of the screen and its left side (GREEN limbs) on the RIGHT of the screen.',
  ],
  north: [
    'STRICT BACK VIEW: the character faces away from the viewer (up on the screen) and walks away from the viewer, exactly like image 1:',
    'only the back of the head (messy black hair, no face) and the back of the olive green hoodie with the hood lying on the shoulders, never a front or side view.',
    'Seen from behind, the lifted foot shows the sole of the shoe, and the arms swing forward and back beside the body.',
    'Seen from behind, the character\'s right side (ORANGE limbs in image 2) is on the RIGHT of the screen and its left side (GREEN limbs) on the LEFT of the screen.',
  ],
  west: [
    'SIDE VIEW FACING WEST (left), walking to the left, exactly like image 1, the hoodie seen from the side, the hood behind the neck, never a front or back view.',
  ],
  east: [
    'SIDE VIEW FACING EAST (right), walking to the right, exactly like image 1, the hoodie seen from the side, the hood behind the neck, never a front or back view.',
    'The character\'s right side (ORANGE limbs in image 2) faces the viewer: the orange arm and leg are the NEAR ones, drawn in front of the body;',
    'the green arm and leg are the FAR ones, behind the body and partly hidden by it.',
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
  TEMPLATE
    ? `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, ` +
      `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output). ` +
      'Keep exactly this pixel grid, this character size and this position of the feet in every cell; only the pose changes.'
    : `Image 1 is a pixel art game character sprite (shown at ${SCALE}x: every sprite pixel is a ${SCALE}x${SCALE} block).`,
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin walking in place, seen from the same side as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',
  'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are GREEN, only so you can tell the two sides apart:',
  'follow exactly which limb is where in every pose, but draw the limbs with the character\'s own colours (olive green sleeves, skin, grey-blue ripped jeans, dark brown boots), never orange or green.',
  'Draw a pixel art sprite sheet of THE SAME CHARACTER as image 1 doing that walk cycle:',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this order:`,
  '1 contact: the left (green) foot steps in front, heel down, the right (orange) foot behind on its toes, the right (orange) arm forward and the left (green) arm back;',
  '2 down: the body is at its lowest, the left (green) leg in front takes the weight with the knee a little bent;',
  '3 passing: the left (green) leg is straight under the body, the right (orange) foot is lifted and passes it, the arms are close to the body;',
  '4 up: the body is at its highest, the right (orange) foot reaches forward;',
  '5 to 8: the same four poses with the sides swapped: in 5 the right (orange) foot steps in front and the left (green) arm is forward.',
  'The character walks in place: the body stays in the same spot in every cell, only the legs, the arms and a small up and down bob move.',
  'Same character as the reference: same palette, same messy spiky black hair with the same volume and the long bangs over the eyes, same face,',
  'same baggy olive green long-sleeved hoodie (hood down, the same dirt stains), same grey-blue ripped jeans with the same torn patches, same dark brown boots.',
  ...VIEWS[VIEW],
  'Compact top-down RPG look like the original sprite: big head, short body, short legs, same proportions and exactly the same size',
  'as image 1 (37 sprite pixels tall, the same size in sprite pixels in every cell),',
  'NOT the mannequin\'s proportions.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the planted foot at the same height in every cell.',
  'Transparent background, no ground, no shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', `sheet_raw_${VIEW}_${HI ? '2k' : '1k'}`);
const charId = TEMPLATE
  ? await upload(`template_${VIEW}_${W}.png`, `hoodie-walk2-template-${VIEW}-${W}`)
  : await upload(`char_${VIEW}_${SCALE}x.png`, `hoodie-walk2-char-${VIEW}-${SCALE}x`);
const poseId = await upload(`pose_ref_${VIEW}_${W}.png`, `hoodie-walk2-pose-ref-${VIEW}-${W}`);
const body = {
  prompt,
  referenceImages: [charId, poseId],
  ...(HI ? { width: W, height: H } : { resolution: '1K', aspectRatio: '16:9' }),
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
