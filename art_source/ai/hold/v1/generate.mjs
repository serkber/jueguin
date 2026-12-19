// Static "arms up, holding something big overhead" pose of the yellow-jacket hero (../../walk/v2/sprites/src_sheet.png),
// all 4 views in one Nano Banana 3 image (Scenario 1K tier, 16:9 = 1344x756): the only reference is the layout
// template (template.png, make_template.py: the x6 sprite standing in each 56x63 cell, row 1 south / north / east /
// west, row 2 the same again as a second variant). A static pose needs no motion reference: the prompt describes it.
// By default the hands are empty (the carried object is drawn on top later, like the bare-hands dig and strike);
// --with "<object>" draws that object held overhead instead.
// Clean with regrid.py --pitch 6, then process.py.
// --dry: ask Scenario for the price only (dryRun, free), nothing is generated.
// Usage: node generate.mjs [--with "<object>"] [--dry] [--out <name>]
// PAID: 9 CU per run. Only run after the user has confirmed it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes('--dry');
const OBJECT = arg('with');
const SCALE = 6;
const [W, H] = [1344, 756];
const [CW, CH] = [W / SCALE / 4, H / SCALE / 2];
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

const HELD = OBJECT
  ? [`The character holds ${OBJECT} high above the head with both hands, its weight on the raised hands.`]
  : ['Both hands are open, palms up, about a head width apart, as if carrying a big heavy box above the head,',
    'but NOTHING is in the hands: no box, no object, empty hands.'];

const prompt = [
  `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, `,
  `at its exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output).`,
  'Keep exactly this pixel grid, this character size, this view in each cell and this position of the feet in every cell; only the arms change.',
  `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
  `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels.`,
  'Draw THE SAME CHARACTER as image 1 in every cell, in the same view as that cell of image 1, standing still with BOTH ARMS RAISED:',
  'the upper arms up beside the head, the elbows a little bent and pointing outward, the hands above the top of the head.',
  ...HELD,
  'The legs stand straight and a little apart, the back straight, the head level.',
  'Each column is one view, the same in both rows (the second row is a second take of the same pose):',
  'column 1 STRICT FRONT VIEW: the character faces the viewer, the whole face, both raised hands seen from the front, the open grey shirt over the white t-shirt;',
  'column 2 STRICT BACK VIEW: the character faces away, only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, the raised hands seen from behind;',
  'column 3 STRICT SIDE VIEW FACING EAST (right): only one side of the face, the raised arms seen from the side, the hands above the head;',
  'column 4 STRICT SIDE VIEW FACING WEST (left): only one side of the face, the raised arms seen from the side, the hands above the head.',
  'Same character as image 1: same palette, same messy brown hair with the same volume, same face,',
  'same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.',
  'Compact top-down RPG look like the original sprite: big head, short body, short arms, short legs, same proportions and exactly the same size',
  'as image 1 (about 38 sprite pixels tall to the top of the hair).',
  `Clean pixel art with big crisp pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
  'same 1-pixel black outline as image 1. The whole character and the raised hands fit inside each cell.',
  'Transparent background, no ground, no shadow, no effects, no text, no numbers, no grid lines.',
].join(' ');

const out = arg('out', OBJECT ? 'sheet_raw_object' : 'sheet_raw');
const tplId = await upload('template.png', 'hold1-template');
const body = {
  prompt,
  referenceImages: [tplId],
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
fs.writeFileSync(path.join(DIR, `${out}.json`), JSON.stringify({ model: MODEL, body, jobId }, null, 2));
console.log('job', jobId);
let last;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
const [id] = last.job.metadata.assetIds;
const a = await api('GET', `/assets/${id}`);
fs.writeFileSync(path.join(DIR, `${out}.png`), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', `${out}.png`);
