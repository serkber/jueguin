// Shovel Dig of the black-dress woman character (sprites/char_south.png, 48x48 standing sprite), South view:
// one Scenario Nano Banana 3 image (1K tier, 16:9 = 1344x756, transparent PNG) from
// template_south_1344.png (6 px grid, 56x63 cells) and pose_ref_south_1344.png (Shovel_Dig, 20 deg pitch).
// Usage: node generate.mjs [--dry] [--out <name>]
// PAID: ~9 CU per run at 1K.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const SCALE = 6;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2]; // 56 x 63 sprite px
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
    'Keep exactly this pixel grid, this character size and this exact height of the planted feet in every cell (with empty space below her feet for the shovel blade pointing forward-down); only the pose and shovel change.',
  'Image 2 is a reference sheet of 8 key poses of a 3D mannequin digging with a long wooden-shafted shovel in front of her (South / front view, 20-degree slightly top-down RPG camera),',
  'in a grid of 4 columns x 2 rows. It shows the MOTION and SHOVEL POSITION only, not the style, outfit or body proportions.',
  'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE (on the LEFT of the screen) and its LEFT arm and leg are BLUE (on the RIGHT of the screen),',
  'ONLY so you can tell the two sides apart: follow EXACTLY which arm, hand, shoulder, leg and shovel section is where in every pose,',
  'but draw the limbs strictly with the character\'s OWN colours from image 1 (black long sleeves, warm skin hands and exposed leg, fitted black evening dress, dark heels), NEVER orange or blue limbs.',
  'Draw a pixel art sprite sheet of THE SAME WOMAN as image 1 performing that exact shovel-digging action:',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this exact order:`,
  '1 ready/rest: upright digging stance, shovel held low and horizontal across her right hip (screen-left) with the rear D-grip handle sticking out slightly behind her right hip, right hand gripping the wooden shaft near her right hip, left hand gripping further down the wooden shaft, pointed steel blade poised forward-low in front of her feet;',
  '2 coil: slight pull-back anticipation, right elbow tucked slightly further back, shovel blade drawn slightly back;',
  '3 lunge drive: leaning forward-down, pushing the shovel downward toward the ground straight in front of her;',
  '4 plunge (ground contact): crouched forward lunge, both hands low gripping the wooden shaft, shovel blade fully extended forward-down digging into the ground straight in front of her feet;',
  '5 scoop: low forward push skimming the steel blade along the ground straight in front of her;',
  '6 lift: torso rising back up, shovel held more horizontally lifting the steel blade forward and upward (concave scoop facing up);',
  '7 pull back: drawing the raised shovel smoothly back toward her body;',
  '8 recover: lowering the shovel blade smoothly back toward the ready stance of pose 1.',
  'Same woman as image 1 in every single cell: same palette, same short wavy black hair with the subtle light-blue sheen highlight ALWAYS on the screen-left side,',
  'bareheaded (NO HAT in any cell), same face and stern eyes with red lips, same pale-blue/silver necklace, same fitted black long-sleeved evening dress with V-neckline,',
  'same dark pointed high heels.',
  'CRITICAL CONSISTENCY: the high thigh slit of her black dress MUST STAY STRICTLY ON HER LEFT LEG (THE RIGHT SIDE OF THE SCREEN) IN ALL 8 FRAMES — never move the slit to the screen-left leg!',
  'Same rustic shovel in every single cell: long warm brown wooden shaft with top D-grip handle and cool grey/silver pointed curved steel blade with crisp 1-pixel black outline matching image 1.',
  'STRICT FRONT / SOUTH VIEW matching image 1 (20-degree slightly top-down RPG camera), left foot (screen-right) planted steadily in place on the ground across all 8 cells.',
  'Compact top-down RPG proportions matching image 1 (about 44 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
  `Clean pixel art with big crisp square pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1.',
  'No dirt, no dust particles, no motion lines, no ground, no floor shadow, transparent background, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', 'sheet_raw_south_1k');
const charId = await upload(`template_south_${W}.png`, `lady-shovel-template-south-${W}`);
const poseId = await upload(`pose_ref_south_${W}.png`, `lady-shovel-pose-ref-south-${W}`);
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
console.log('shovel south job', jobId);

let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('shovel south status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') {
  console.log(JSON.stringify(last.job).slice(0, 1500));
  process.exit(1);
}
const [id] = last.job.metadata.assetIds;
const a = await api('GET', `/assets/${id}`);
fs.writeFileSync(path.join(DIR, `${out}.png`), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', `${out}.png`);
