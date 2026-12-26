// Generate Cross Punch sprite sheets for asymmetric views (west, east, north) — NO mirroring!
// Each view uploads its own template_<view>_1344.png and pose_ref_<view>_1344.png (SCALE=6, 56x63 cells).
// Usage: node generate_views.mjs west east north
// PAID: 9 CU per view at 1K.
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
      'STRICT SIDE VIEW FACING LEFT (WEST), matching image 1: she faces to the LEFT of the screen and throws a cross punch to the LEFT.',
      'Her LEFT side (BLUE limbs in image 2) is the NEAR side facing the viewer:',
      'CRITICAL: the high thigh slit of her black evening dress IS VISIBLE on her near LEFT leg (showing warm peach skin along the front/side of the leg and dark heel, exactly matching image 1) in all 8 frames!',
      'Her near left arm (BLUE in image 2) stays bent guarding close to her chest; her far right arm (ORANGE in image 2) coils back behind her torso (toward screen-right) and punches straight out to the LEFT in front of her face/chest.',
      'Same short wavy black hair with the subtle light-blue sheen highlight on top of her head, same red lips and profile face looking left, same fitted black long-sleeved dress with V-neckline and thigh slit.',
    ],
    poses: [
      '1 guard ready: facing left, knees bent, near left (blue) foot forward, far right (orange) foot back, near left (blue) fist guarding forward, far right (orange) fist raised near chin;',
      '2 coil start: torso turns away slightly, far right (orange) shoulder pulls back toward screen-right;',
      '3 deep wind-up: torso twisted away showing back, far right (orange) arm pulled back toward screen-right;',
      '4 launch swing: torso pivots forward, far right (orange) arm swinging upward and forward behind her head;',
      '5 peak impact: full cross punch straight out to the LEFT — far right (orange) arm extended horizontally to the LEFT past her face, near left (blue) fist tucked against chest, dress slit showing her near left leg stepping forward;',
      '6 follow-through: right (orange) fist sweeping downward/left after impact, torso leaning forward left;',
      '7 retract: right (orange) arm pulling back toward shoulder, torso uprighting;',
      '8 recover: returning cleanly to the guard stance of pose 1.',
    ],
  },
  east: {
    desc: [
      'STRICT SIDE VIEW FACING RIGHT (EAST), matching image 1: she faces to the RIGHT of the screen and throws a cross punch to the RIGHT.',
      'Her RIGHT side (ORANGE limbs in image 2) is the NEAR side facing the viewer:',
      'CRITICAL ASYMMETRY: on this right side her fitted black evening dress is COMPLETELY CLOSED with NO thigh slit visible on the near right leg (solid black gown all the way down to her dark heels, exactly matching image 1) in all 8 frames! Never add a thigh slit to this east view!',
      'Her near right arm (ORANGE in image 2) coils back toward screen-left and whips forward in the foreground to throw a heavy cross punch straight out to the RIGHT; her far left arm (BLUE in image 2) stays on the far side guarding forward.',
      'Same short wavy black hair with the subtle light-blue sheen highlight on top of her head, same red lips and profile face looking right, same fitted solid black long-sleeved evening dress.',
    ],
    poses: [
      '1 guard ready: facing right, knees bent, far left (blue) foot forward, near right (orange) foot back, near right (orange) fist raised near chin, far left (blue) fist forward;',
      '2 coil start: torso opens slightly toward the viewer, near right (orange) fist cocked near chest/shoulder;',
      '3 deep wind-up: torso twisted open toward the viewer, near right (orange) elbow pulled far back to the LEFT;',
      '4 launch swing: torso twists forward to the right, near right (orange) arm whipping forward across body;',
      '5 peak impact: full cross punch straight out to the RIGHT — near right (orange) arm extended horizontally to the RIGHT in the foreground, torso leaning forward right, black dress completely closed with no slit on the near leg;',
      '6 follow-through: near right (orange) arm swinging down and forward to the right after impact;',
      '7 retract: near right (orange) arm pulling back toward chest/chin, torso uprighting;',
      '8 recover: returning cleanly to the guard stance of pose 1.',
    ],
  },
  north: {
    desc: [
      'STRICT BACK VIEW FACING AWAY (NORTH), matching image 1: she faces AWAY from the viewer (up on the screen) and throws a cross punch forward away from the camera.',
      'CRITICAL: NO HAT! She is BAREHEADED with short wavy black hair only (matching her hairstyle in the other views). The curved light-blue arc near the top of her head in image 1 is a shiny pixel-art HAIR HIGHLIGHT on her black hair, NOT a hat, NOT a helmet, NOT a brim, and NOT a hood! Keep the exact silhouette of her wavy black hair flared at the sides of the neck.',
      'ONLY the back of her bare head (short wavy black hair with the subtle light-blue sheen highlight) and the back of the fitted long-sleeved black evening dress down to her dark heels.',
      'CRITICAL: NO face, NO eyes, NO lips, NO chest/V-neck, NO thigh slit visible from behind (solid black evening gown covering the back and legs down to her heels, matching image 1) in all 8 frames!',
      'Seen from behind: her RIGHT arm and leg (ORANGE in image 2) are on the RIGHT side of the screen and her LEFT arm and leg (BLUE in image 2) are on the LEFT side of the screen.',
    ],
    poses: [
      '1 guard ready: seen from behind, knees bent, left (blue) foot forward (screen left), right (orange) foot back (screen right), right (orange) fist raised on screen right, left (blue) arm tucked on screen left;',
      '2 coil start: torso twists slightly right, right (orange) shoulder coils back;',
      '3 deep wind-up: torso turns right in profile-back, right (orange) arm coiled back near chest/shoulder on screen right;',
      '4 launch swing: right (orange) arm swinging wide out to the RIGHT side of the screen;',
      '5 peak impact: full cross punch away from the viewer — right (orange) arm extending forward/away near the right shoulder, left (blue) arm tucked out on screen left;',
      '6 follow-through: right (orange) arm sweeping wide out to screen right after impact;',
      '7 retract: right (orange) arm pulling back toward body on screen right;',
      '8 recover: returning cleanly to the guard stance of pose 1.',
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
      'Keep exactly this pixel grid, this character size and this height of the planted feet in every cell; only the pose changes.',
    'Image 2 is a reference sheet of 8 key poses of a 3D mannequin throwing a cross punch, seen from the SAME direction as image 1,',
    'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style, outfit or body proportions.',
    'In image 2 the mannequin\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are BLUE, ONLY so you can tell the two sides apart:',
    'follow EXACTLY which arm, fist, shoulder and leg is where in every pose, but draw the limbs strictly with the character\'s OWN colours from image 1 (black long sleeves, warm skin hands and bare skin only where image 1 shows it, fitted black evening dress, dark heels), NEVER orange or blue limbs.',
    'Draw a pixel art sprite sheet of THE SAME WOMAN as image 1 throwing that exact cross punch:',
    `The output is a pixel art canvas of ${W / SCALE}x${H / SCALE} sprite pixels (every sprite pixel a ${SCALE}x${SCALE} block of the ${W}x${H} image),`,
    `split into a grid of 4 columns x 2 rows of equal cells of ${CW}x${CH} sprite pixels, one pose per cell, left to right and top to bottom, in this exact order:`,
    ...cfg.poses,
    ...cfg.desc,
    '20-degree slightly top-down RPG camera matching image 1 and image 2, feet planted cleanly in place on the ground.',
    'Compact top-down RPG proportions matching image 1 (about 44 sprite pixels tall when standing), NOT the mannequin\'s proportions.',
    `Clean pixel art with big crisp square pixels, each sprite pixel a ${SCALE}x${SCALE} block in every cell, no anti-aliasing, no gradients, no blurry outlines,`,
    'same 1-pixel black outline as image 1.',
    'No motion lines, no impact sparks, no dust, no ground, no oval floor shadow, transparent background, no text, no numbers, no grid lines.',
  ].join(' ');

  const charId = await upload(path.join(dir, `template_${view}_${W}.png`), `lady-punch-template-${view}-${W}`);
  const poseId = await upload(path.join(dir, `pose_ref_${view}_${W}.png`), `lady-punch-pose-ref-${view}-${W}`);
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
