// Generate Shovel Dig sprite sheets for asymmetric views (west, east, north) — NO mirroring!
// Each view uploads its own template_<view>_1344.png and pose_ref_<view>_1344.png (SCALE=6, 56x63 cells).
// Usage: node generate_views.mjs west east north
// PAID: 9 CU per view at 1K (27 CU total for all 3).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = path.dirname(fileURLToPath(import.meta.url));
const requested = process.argv.slice(2);
const VIEWS_TO_RUN = requested.length ? requested : ['west', 'east', 'north'];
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

const VIEW_PROMPTS = {
  west: {
    desc: [
      'STRICT SIDE VIEW FACING LEFT (WEST), matching image 1: she faces to the LEFT of the screen and digs with the shovel extending forward to the LEFT.',
      'Her LEFT side (BLUE limbs in image 2) is the NEAR side facing the viewer:',
      'CRITICAL: the high thigh slit of her black evening dress IS VISIBLE on her near LEFT leg (showing warm peach skin along the front/side of the leg and dark heel, exactly matching image 1) in all 8 frames!',
      'CRITICAL: bareheaded (NO HAT in any cell)! Same short wavy black hair with the subtle light-blue sheen highlight on top of her head, same red lips and profile face looking left, same fitted black long-sleeved evening dress with V-neckline and thigh slit.',
      'BOTH hands stay firmly gripping the long brown wooden shaft in ALL 8 frames (never let either arm hang empty at her side!): her near left hand (BLUE in image 2) grips lower down the shaft in front, her far right hand (ORANGE in image 2) grips higher up the shaft near her right hip with the rear D-grip sticking out behind toward screen-right.',
      'Shovel is held LOW and HORIZONTAL (about 18 to 29 degrees slope), pointing forward-LEFT toward the ground.',
    ],
    poses: [
      '1 ready/rest: facing left, knees slightly bent, shovel held low and horizontal across her waist with BOTH hands on the wooden shaft, pointed blade poised forward-left above the ground, rear D-grip protruding behind toward screen-right;',
      '2 coil: slight draw-back anticipation, torso uprighting slightly, shovel pulled slightly back toward screen-right;',
      '3 lunge drive: leaning forward-left downward, driving the long shovel down toward the ground to the left;',
      '4 plunge (ground contact): crouched forward-left lunge, BOTH hands low gripping the wooden shaft, steel blade extended forward-left biting into the ground;',
      '5 scoop: low forward-left push skimming the steel blade along the ground to the left;',
      '6 lift: torso rising, shovel held very horizontally (about 18 degrees) lifting the steel blade forward-left and up with concave scoop facing up;',
      '7 pull back: drawing the raised horizontal shovel smoothly back toward her body;',
      '8 recover: lowering the blade smoothly back toward the ready stance of pose 1 with both hands still on the shaft.',
    ],
  },
  east: {
    desc: [
      'STRICT SIDE VIEW FACING RIGHT (EAST), matching image 1: she faces to the RIGHT of the screen and digs with the shovel extending forward to the RIGHT.',
      'Her RIGHT side (ORANGE limbs in image 2) is the NEAR side facing the viewer:',
      'CRITICAL ASYMMETRY: on this right side her fitted black evening dress is COMPLETELY CLOSED with NO thigh slit visible on the near right leg (solid black gown all the way down to her dark heels, exactly matching image 1) in all 8 frames! Never add a thigh slit to this east view!',
      'CRITICAL: bareheaded (NO HAT in any cell)! Same short wavy black hair with the subtle light-blue sheen highlight on top of her head, same red lips and profile face looking right, same fitted solid black long-sleeved evening dress.',
      'BOTH hands stay firmly gripping the long brown wooden shaft in ALL 8 frames (never let either arm hang empty at her side!): her near right hand (ORANGE in image 2) grips the wooden shaft LOW at her right hip with elbow bent back and rear D-grip sticking out behind toward screen-left, her far left hand (BLUE in image 2) grips further down the wooden shaft in front.',
      'Shovel is held LOW and HORIZONTAL (about 18 to 29 degrees slope), pointing forward-RIGHT toward the ground.',
    ],
    poses: [
      '1 ready/rest: facing right, knees slightly bent, shovel held low and horizontal with BOTH hands on the wooden shaft, near right elbow bent back, rear D-grip protruding behind toward screen-left, pointed blade poised forward-right above the ground;',
      '2 coil: slight draw-back anticipation, right elbow pulled slightly further back toward screen-left, blade drawn back slightly;',
      '3 lunge drive: leaning forward-right downward, driving the long shovel down toward the ground to the right;',
      '4 plunge (ground contact): crouched forward-right lunge, BOTH hands low gripping the wooden shaft, steel blade extended forward-right biting into the ground;',
      '5 scoop: low forward-right push skimming the steel blade along the ground to the right;',
      '6 lift: torso rising, shovel held very horizontally (about 18 degrees) lifting the steel blade forward-right and up with concave scoop facing up;',
      '7 pull back: drawing the raised horizontal shovel smoothly back toward her body;',
      '8 recover: lowering the blade smoothly back toward the ready stance of pose 1 with both hands still on the shaft.',
    ],
  },
  north: {
    desc: [
      'STRICT BACK VIEW FACING AWAY (NORTH), matching image 1: she faces AWAY from the viewer (up on the screen) and digs with the shovel extending forward away from the camera.',
      'CRITICAL: NO HAT! She is BAREHEADED with short wavy black hair only (matching her hairstyle in the other views). The curved light-blue arc near the top of her head in image 1 is a shiny pixel-art HAIR HIGHLIGHT on her black hair, NOT a hat, NOT a helmet, NOT a brim, and NOT a hood! Keep the exact silhouette of her wavy black hair flared at the sides of the neck.',
      'ONLY the back of her bare head (short wavy black hair with the subtle light-blue sheen highlight) and the back of the fitted long-sleeved black evening dress down to her dark heels.',
      'CRITICAL: NO face, NO eyes, NO lips, NO chest/V-neck, NO thigh slit visible from behind (solid black evening gown covering the back and legs down to her heels, matching image 1) in all 8 frames!',
      'Seen from behind: her RIGHT arm and leg (ORANGE in image 2) are on the RIGHT side of the screen and her LEFT arm and leg (BLUE in image 2) are on the LEFT side of the screen.',
      'BOTH hands stay firmly gripping the long brown wooden shaft in ALL 8 frames (never let either arm hang empty at her side!), with the rear D-grip sticking out slightly on screen-right behind her right hip and the steel blade extending forward/away ahead of her.',
    ],
    poses: [
      '1 ready/rest: seen from behind, upright digging stance, both hands gripping the wooden shaft low near her right hip (rear D-grip sticking out slightly to screen-right), shovel blade extending forward away from camera;',
      '2 coil: slight pull-back anticipation, right elbow pulled slightly further out on screen-right;',
      '3 lunge drive: leaning forward away from camera, driving the shovel down ahead of her;',
      '4 plunge (ground contact): crouched forward away from camera, both hands low gripping the wooden shaft, shovel blade digging forward into the ground ahead of her;',
      '5 scoop: low forward push ahead of her;',
      '6 lift: torso rising back up, lifting the shovel forward horizontally ahead of her;',
      '7 pull back: drawing the shovel smoothly back toward her body;',
      '8 recover: returning cleanly to the ready stance of pose 1 with both hands still gripping the shaft.',
    ],
  },
};

async function runView(view) {
  const cfg = VIEW_PROMPTS[view];
  if (!cfg) throw new Error(`Unknown view: ${view}`);
  const dir = path.join(BASE, view);
  const prompt = [
    `Image 1 is the layout of the output: a ${W}x${H} sheet where the pixel art game character stands still in each of the 8 cells, ` +
      `at her exact final size and pixel size (every sprite pixel a ${SCALE}x${SCALE} block on the same grid as the output). ` +
      'Keep exactly this pixel grid, this character size and this exact height of the planted feet in every cell; only the pose and shovel change.',
    'Image 2 is a reference sheet of 8 key poses of a 3D mannequin digging with a long wooden-shafted shovel, seen from the SAME direction as image 1,',
    'in a grid of 4 columns x 2 rows. It shows the MOTION and SHOVEL POSITION only, not the style, outfit or body proportions.',
    'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are BLUE, ONLY so you can tell the two sides apart:',
    'follow EXACTLY which arm, hand, shoulder, leg and shovel section is where in every pose, but draw the limbs strictly with the character\'s OWN colours from image 1 (black long sleeves, warm skin hands and bare skin only where image 1 shows it, fitted black evening dress, dark heels), NEVER orange or blue limbs.',
    'Draw a pixel art sprite sheet of THE SAME WOMAN as image 1 performing that exact shovel-digging action:',
    `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
    `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this exact order:`,
    ...cfg.poses,
    ...cfg.desc,
    'Same rustic shovel in every single cell: long warm brown wooden shaft with top D-grip handle and cool grey/silver pointed curved steel blade with crisp 1-pixel black outline matching image 1.',
    '20-degree slightly top-down RPG camera matching image 1 and image 2, feet planted steadily in place on the ground.',
    'Compact top-down RPG proportions matching image 1 (about 44 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
    `Clean pixel art with big crisp square pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
    'same 1-pixel black outline as image 1.',
    'No dirt, no dust particles, no motion lines, no ground, no oval floor shadow, transparent background, no text, no numbers, no grid lines.',
  ].join(' ');

  const charId = await upload(path.join(dir, `template_${view}_${W}.png`), `lady-shovel-template-${view}-${W}`);
  const poseId = await upload(path.join(dir, `pose_ref_${view}_${W}.png`), `lady-shovel-pose-ref-${view}-${W}`);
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
  fs.writeFileSync(path.join(dir, `${outName}.json`), JSON.stringify({ model: MODEL, view, body, jobId }, null, 2));
  console.log(`[${view}] job ${jobId}`);

  let last;
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    last = await api('GET', `/jobs/${jobId}`);
    if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
  }
  console.log(`[${view}] status=${last.job.status} billing=${JSON.stringify(last.job.billing)}`);
  if (last.job.status !== 'success') {
    throw new Error(`[${view}] failed: ${JSON.stringify(last.job).slice(0, 800)}`);
  }
  const [id] = last.job.metadata.assetIds;
  const a = await api('GET', `/assets/${id}`);
  const outFile = path.join(dir, `${outName}.png`);
  fs.writeFileSync(outFile, Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
  console.log(`[${view}] saved ${outFile}`);
}

await Promise.all(VIEWS_TO_RUN.map((v) => runView(v)));
console.log('ALL_VIEWS_DONE', VIEWS_TO_RUN.join(','));
