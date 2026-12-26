// Walk cycle of the black-dress woman character (sprites/char_south.png, 48x48 frame), South view:
// one Scenario Nano Banana 3 image (1K tier, 16:9 = 1344x756, transparent PNG) from
// template_south_1344.png and pose_ref_south_1344.png (rendered from Walking.fbx in Blender, 20 deg pitch).
// Usage: node generate.mjs [--dry] [--out <name>]
// PAID: ~9 CU per run at 1K.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const SCALE = 7;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2]; // 48 x 54 sprite px
const MODEL = 'model_google-gemini-nano-banana-3';
const KEY = process.env.SCENARIO_API_KEY;
const SECRET = process.env.SCENARIO_API_SECRET;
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
  (await api('POST', '/assets', {
    image: 'data:image/png;base64,' + fs.readFileSync(path.join(DIR, file)).toString('base64'),
    name,
  })).asset.id;

const prompt = [
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, ` +
    `at her exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output). ` +
    'Keep exactly this pixel grid, this character size and this position of the feet in every cell; only the pose changes.',
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin walking in place, seen from the front (South view), same angle as image 1,',
  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style, outfit or body proportions.',
  'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are BLUE, only so you can tell the two sides apart:',
  'follow exactly which limb is where in every pose, but draw the limbs strictly with the character\'s OWN colours from image 1 (black long sleeves, warm skin hands and legs, fitted black dress, dark shoes), never orange or green or blue limbs.',
  'Draw a pixel art sprite sheet of THE SAME WOMAN as image 1 doing that walk cycle in place:',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this exact order:`,
  '1 contact: the left (blue) foot steps in front, heel down, the right (orange) foot behind on its toes, the right (orange) arm forward and the left (blue) arm back;',
  '2 down: the body is at its lowest, the left (blue) leg in front takes the weight with the knee a little bent, the right (orange) foot lifted behind;',
  '3 passing: the left (blue) leg is straight under the body, the right (orange) foot is lifted and passes it, the arms are close to the body;',
  '4 up: the body is at its highest, the right (orange) foot reaches forward toward the viewer;',
  '5 to 8: the same four poses with the sides swapped: in 5 the right (orange) foot steps in front and the left (blue) arm is forward, 6 down on right foot, 7 passing on right leg with left foot lifted, 8 up reaching with left foot.',
  'The character walks in place: the body stays in the same spot in every cell, only the legs, the arms, the dress slit hem and a small up and down bob move.',
  'Same woman as image 1 in every cell: same palette, same short wavy black hair with the subtle light-blue sheen highlight on the screen-left side, same face and stern eyes with red lips, same pale-blue/silver necklace,',
  'same fitted black long-sleeved evening dress with V-neckline and high thigh slit on her left leg (screen right), same dark pointed shoes/heels.',
  'STRICT FRONT VIEW: the character faces the viewer (down on the screen) and walks toward the viewer, exactly like image 1:',
  'the whole face, the front of the black evening dress and the thigh slit on the screen-right leg, never a side or back view.',
  'Seen from the front, the stepping foot comes toward the viewer and looks a little lower on the screen, the lifted foot shows its sole less;',
  'the arms swing forward and back, so the forward hand looks a bit bigger and lower.',
  'Seen from the front, the character\'s right side (ORANGE limbs in image 2) is on the LEFT of the screen and her left side (BLUE limbs) is on the RIGHT of the screen.',
  'Compact top-down RPG look like the original sprite: same proportions and exact same size as image 1 (44 sprite pixels tall, identical size in sprite pixels in every cell), NOT the mannequin\'s proportions.',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'The character has the same scale in every cell, with the planted foot at the same height in every cell.',
  'Transparent background, no ground, no oval floor shadow, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', 'sheet_raw_south_1k');
const charId = await upload(`template_south_${W}.png`, `lady-walk-template-south-${W}`);
const poseId = await upload(`pose_ref_south_${W}.png`, `lady-walk-pose-ref-south-${W}`);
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
fs.writeFileSync(path.join(DIR, `${out}.json`), JSON.stringify({ model: MODEL, view: 'south', body, jobId }, null, 2));
console.log('south job', jobId);

let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('south status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') {
  console.log(JSON.stringify(last.job).slice(0, 1500));
  process.exit(1);
}
const [id] = last.job.metadata.assetIds;
const a = await api('GET', `/assets/${id}`);
fs.writeFileSync(path.join(DIR, `${out}.png`), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', `${out}.png`);
