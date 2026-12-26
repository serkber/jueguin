// Generate Lift_Throw and Carry_Walk sprite sheets for all 4 asymmetric views (NO mirroring!)
// Each view uploads its own template_<view>_1344.png and pose_ref_<view>_1344.png (SCALE=6, 56x63 cells).
// Usage: node generate_scenario.mjs <lift_throw|carry_walk> [south west east north]
// PAID: 9 CU per view at 1K.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = path.dirname(fileURLToPath(import.meta.url));
const [ACTION, ...reqViews] = process.argv.slice(2);
if (!ACTION || !['lift_throw', 'carry_walk'].includes(ACTION)) {
  throw new Error('Usage: node generate_scenario.mjs <lift_throw|carry_walk> [south west east north]');
}
const VIEWS_TO_RUN = reqViews.length ? reqViews : ['south', 'west', 'east', 'north'];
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

const upload = async (filePath, name) =>
  (await api('POST', '/assets', {
    image: 'data:image/png;base64,' + fs.readFileSync(filePath).toString('base64'),
    name,
  })).asset.id;

const VIEW_DESC = {
  south: [
    'STRICT FRONT VIEW FACING THE VIEWER (SOUTH), matching image 1 in all 8 frames.',
    'CRITICAL ASYMMETRY: the high thigh slit of her black evening dress is on her LEFT leg (which is on SCREEN-RIGHT from the viewer\'s perspective), showing warm peach leg skin and dark heel; her right leg (screen-left) is covered by the solid black dress.',
    'Same pale pearl necklace, V-neckline, red lips, short wavy black hair with the subtle light-blue sheen highlight on top of her head, black long sleeves, warm skin hands, dark heels. NO hat.',
  ],
  west: [
    'STRICT SIDE VIEW FACING LEFT (WEST), matching image 1 in all 8 frames.',
    'Her LEFT side (BLUE limbs in image 2) is the NEAR side facing the viewer:',
    'CRITICAL: the high thigh slit of her black evening dress IS VISIBLE on her near LEFT leg (showing warm peach skin along the leg and dark heel, matching image 1) in all 8 frames!',
    'CRITICAL: bareheaded (NO HAT in any cell)! Same short wavy black hair with the subtle light-blue sheen highlight on top, same profile face and red lips looking left, same fitted black long-sleeved evening dress.',
  ],
  east: [
    'STRICT SIDE VIEW FACING RIGHT (EAST), matching image 1 in all 8 frames.',
    'Her RIGHT side (ORANGE limbs in image 2) is the NEAR side facing the viewer:',
    'CRITICAL ASYMMETRY: on this right side her fitted black evening dress is COMPLETELY CLOSED with NO thigh slit visible on the near right leg (solid black gown all the way down to her dark heels, matching image 1) in all 8 frames! Never add a thigh slit to this east view!',
    'CRITICAL: bareheaded (NO HAT in any cell)! Same short wavy black hair with the subtle light-blue sheen highlight on top, same profile face and red lips looking right, same fitted solid black long-sleeved evening dress.',
  ],
  north: [
    'STRICT BACK VIEW FACING AWAY (NORTH), matching image 1 in all 8 frames.',
    'CRITICAL: NO HAT! She is BAREHEADED with short wavy black hair only (matching her hairstyle in image 1). The curved light-blue arc near the top of her head in image 1 is a shiny pixel-art HAIR HIGHLIGHT on her black hair, NOT a hat, NOT a helmet, NOT a brim, and NOT a hood!',
    'ONLY the back of her bare head and the solid black back of her fitted long-sleeved evening dress down to her dark heels.',
    'CRITICAL: NO face, NO eyes, NO lips, NO chest/V-neck, NO thigh slit visible from behind (solid black evening gown covering back and legs, matching image 1) in all 8 frames!',
    'Seen from behind: her RIGHT arm and leg (ORANGE in image 2) are on SCREEN-RIGHT and her LEFT arm and leg (BLUE in image 2) are on SCREEN-LEFT.',
  ],
};

const ACTION_CONFIG = {
  lift_throw: {
    summary: 'performing a two-handed heavy lift, overhead hold, and forward throw with COMPLETELY EMPTY HANDS',
    poses: [
      '1 squat grab: deep squat leaning forward with knees bent and BOTH empty hands reaching forward-down apart, ready to grab an unseen object on the ground;',
      '2 hoist: rising from the squat while pulling BOTH empty hands upward past her chest/waist with elbows bent;',
      '3 press up: standing nearly upright, pressing BOTH empty hands upward past her face with elbows flared cleanly out to the sides;',
      '4 hold overhead: standing tall and balanced holding BOTH empty hands high overhead, palms angled slightly upward/inward framing an empty space above her head;',
      '5 throw wind-up: slight backward lean bracing to throw, BOTH empty hands pulled back slightly behind the top of her head;',
      '6 throw release: explosive forward heave, leaning forward with BOTH empty hands thrust forward pushing outward;',
      '7 follow-through: arms swept forward-down absorbing momentum, slight knee bend leaning forward;',
      '8 recover: standing upright in neutral stance with arms relaxed at her sides.',
    ],
  },
  carry_walk: {
    summary: 'walking steadily in a looping walk cycle while holding BOTH EMPTY HANDS high overhead as if carrying an unseen heavy object above her head',
    poses: [
      '1 step contact A: left/right feet apart in walk stride matching image 2, BOTH empty hands held high overhead;',
      '2 down/passing A: knees slightly bent mid-stride matching image 2, BOTH empty hands held high overhead;',
      '3 passing A: body rising slightly as legs pass each other matching image 2, BOTH empty hands held high overhead;',
      '4 push-off A: feet separating into opposite stride matching image 2, BOTH empty hands held high overhead;',
      '5 step contact B: opposite feet apart in walk stride matching image 2, BOTH empty hands held high overhead;',
      '6 down/passing B: knees slightly bent mid-stride matching image 2, BOTH empty hands held high overhead;',
      '7 passing B: body rising slightly as legs pass each other matching image 2, BOTH empty hands held high overhead;',
      '8 push-off B: transitioning smoothly back toward pose 1 matching image 2, BOTH empty hands held high overhead.',
    ],
  },
};

async function runView(view) {
  const desc = VIEW_DESC[view];
  const cfg = ACTION_CONFIG[ACTION];
  if (!desc) throw new Error(`Unknown view: ${view}`);
  const dir = path.join(BASE, ACTION, view);
  const prompt = [
    `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, ` +
      `at her exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output). ` +
      'Keep exactly this pixel grid, this character size and this exact height of the planted/standing feet in every cell; only the pose changes.',
    `Image 2 is a reference sheet of 8 key poses of a 3D mannequin ${cfg.summary}, seen from the SAME direction as image 1,`,
    'in a grid of 4 columns x 2 rows. It shows the MOTION and ARM POSITIONS only, not the style, outfit or body proportions.',
    'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are BLUE, ONLY so you can tell the two sides apart:',
    'follow EXACTLY which arm, hand, elbow, shoulder and leg is where in every pose, but draw the limbs strictly with the character\'s OWN colours from image 1 (black long sleeves, warm skin hands, fitted black evening dress, dark heels), NEVER orange or blue limbs.',
    'CRITICAL EMPTY HANDS: Her hands are COMPLETELY EMPTY in ALL 8 cells! Draw NO boulder, NO box, NO crate, NO rock, NO pot, NO ball, NO tool, NO prop, and NO object held in her hands or floating above her head! The game draws the carried object separately.',
    `Draw a pixel art sprite sheet of THE SAME WOMAN as image 1 ${cfg.summary}:`,
    `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
    `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this exact order:`,
    ...cfg.poses,
    ...desc,
    '20-degree slightly top-down RPG camera matching image 1 and image 2, feet cleanly inside the cell with ample headroom above her raised hands.',
    'Compact top-down RPG proportions matching image 1 (about 44 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
    `Clean pixel art with big crisp square pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
    'same 1-pixel black outline as image 1.',
    'No motion lines, no sweat drops, no dust, no ground, no oval floor shadow, transparent background, no text, no numbers, no grid lines.',
  ].join(' ');

  const charId = await upload(path.join(dir, `template_${view}_${W}.png`), `lady-${ACTION}-template-${view}-${W}`);
  const poseId = await upload(path.join(dir, `pose_ref_${view}_${W}.png`), `lady-${ACTION}-pose-ref-${view}-${W}`);
  const body = {
    prompt,
    referenceImages: [charId, poseId],
    resolution: '1K',
    aspectRatio: '16:9',
    background: 'transparent',
    outputFormat: 'png',
    numOutputs: 1,
  };
  const job = await api('POST', `/generate/custom/${MODEL}`, body);
  const jobId = job.job.jobId;
  const outName = `sheet_raw_${view}_1k`;
  fs.writeFileSync(path.join(dir, `${outName}.json`), JSON.stringify({ model: MODEL, action: ACTION, view, body, jobId }, null, 2));
  console.log(`[${ACTION}/${view}] job ${jobId}`);

  let last;
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    last = await api('GET', `/jobs/${jobId}`);
    if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
  }
  console.log(`[${ACTION}/${view}] status=${last.job.status} billing=${JSON.stringify(last.job.billing)}`);
  if (last.job.status !== 'success') {
    throw new Error(`[${ACTION}/${view}] failed: ${JSON.stringify(last.job).slice(0, 800)}`);
  }
  const [id] = last.job.metadata.assetIds;
  const a = await api('GET', `/assets/${id}`);
  const outFile = path.join(dir, `${outName}.png`);
  fs.writeFileSync(outFile, Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
  console.log(`[${ACTION}/${view}] saved ${outFile}`);
}

await Promise.all(VIEWS_TO_RUN.map((v) => runView(v)));
console.log('ALL_DONE', ACTION, VIEWS_TO_RUN.join(','));
