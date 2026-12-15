// Asset tool: draws OpenPose-style skeleton sheets of a walk cycle, as pose references for Qwen-Image-Edit
// (tools/ai-concept.mjs --ref ...). Standard OpenPose 18-keypoint colors on black, one skeleton per frame, side by side.
// Chibi proportions (big head), so the model keeps the character's SNES-style build.
//
// Usage: node tools/ai-pose.mjs --view side|front|back --out <file.png> [--frames 4] [--frame 416x832]
//   side: facing left, 4-pose cycle (contact, passing, contact with the other leg, passing).
//   front / back: 4-pose cycle seen from the front / back (feet alternate, arms swing).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const VIEW = opt('view', 'side');
const OUT = opt('out', `art_source/ai/poses/walk-${VIEW}.png`);
const [FW, FH] = String(opt('frame', '416x832')).split('x').map(Number);
const FRAMES = Number(opt('frames', 4));

const COLORS = [[255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0], [85, 255, 0], [0, 255, 0],
  [0, 255, 85], [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255], [170, 0, 255],
  [255, 0, 255], [255, 0, 170], [255, 0, 85]];
// 0 nose, 1 neck, 2 R shoulder, 3 R elbow, 4 R wrist, 5 L shoulder, 6 L elbow, 7 L wrist, 8 R hip, 9 R knee,
// 10 R ankle, 11 L hip, 12 L knee, 13 L ankle, 14 R eye, 15 L eye, 16 R ear, 17 L ear.
const LIMBS = [[1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13],
  [1, 0], [0, 14], [14, 16], [0, 15], [15, 17]];

const S = FH / 832;
// Poses in a 416x832 frame, x relative to the body centre, y down. Ground at y 780.
function sidePose(phase) {
  // phase 0: contact (near/left leg forward), 1: passing (near leg planted, far leg lifted),
  // 2: contact (far/right leg forward), 3: passing (far leg planted, near leg lifted).
  const bob = phase % 2 ? -12 : 0;
  const p = {};
  p[1] = [0, 420 + bob]; p[0] = [-62, 300 + bob]; p[15] = [-42, 272 + bob]; p[17] = [18, 290 + bob];
  p[2] = [4, 445 + bob]; p[5] = [-4, 445 + bob]; p[8] = [6, 600 + bob]; p[11] = [-6, 600 + bob];
  const leg = (hip, knee, ankle) => [hip, knee, ankle];
  const fwd = [[-28, 690], [-72, 778]], back = [[28, 690], [62, 770]];
  const plant = [[-4, 690 + bob], [0, 778]], lift = [[-24, 672 + bob], [18, 738]];
  const [near, far] = phase === 0 ? [fwd, back] : phase === 1 ? [plant, lift] : phase === 2 ? [back, fwd] : [lift, plant];
  [p[12], p[13]] = near; [p[9], p[10]] = far;
  // Arms swing against the legs of the same side.
  const armF = [[-26, 505 + bob], [-46, 560 + bob]], armB = [[24, 505 + bob], [44, 558 + bob]], armD = [[0, 512 + bob], [-4, 575 + bob]];
  const [nearArm, farArm] = phase === 0 ? [armB, armF] : phase === 2 ? [armF, armB] : [armD, armD];
  [p[6], p[7]] = nearArm; [p[3], p[4]] = farArm;
  void leg;
  return p;
}
function frontPose(phase, back) {
  // Seen from the front: the stepping foot comes down / up the screen a little and its knee bends; arms swing.
  const bob = phase % 2 ? -10 : 0;
  const sx = back ? -1 : 1; // the character's right is on screen left from the front, on screen right from the back
  const p = {};
  p[1] = [0, 420 + bob];
  if (!back) { p[0] = [0, 300 + bob]; p[14] = [-34, 280 + bob]; p[15] = [34, 280 + bob]; p[16] = [-70, 292 + bob]; p[17] = [70, 292 + bob]; }
  else { p[16] = [70 * sx * -1, 292 + bob]; p[17] = [-70 * sx * -1, 292 + bob]; }
  p[2] = [-46 * sx, 448 + bob]; p[5] = [46 * sx, 448 + bob];
  p[8] = [-26 * sx, 600 + bob]; p[11] = [26 * sx, 600 + bob];
  const stepR = phase === 0, stepL = phase === 2;
  p[9] = [-28 * sx, (stepR ? 680 : 690) + bob]; p[10] = [-30 * sx, stepR ? 784 : phase === 3 ? 760 : 776];
  p[12] = [28 * sx, (stepL ? 680 : 690) + bob]; p[13] = [30 * sx, stepL ? 784 : phase === 1 ? 760 : 776];
  // Arm of the side whose leg is back swings forward (shown as a shorter, lower arm on screen).
  const armFwd = (x) => [[x * 1.1, 512 + bob], [x * 1.05, 560 + bob]], armBack = (x) => [[x * 1.2, 500 + bob], [x * 1.25, 548 + bob]];
  const armRest = (x) => [[x * 1.15, 508 + bob], [x * 1.2, 565 + bob]];
  [p[3], p[4]] = stepL ? armFwd(-50 * sx) : stepR ? armBack(-50 * sx) : armRest(-50 * sx);
  [p[6], p[7]] = stepR ? armFwd(50 * sx) : stepL ? armBack(50 * sx) : armRest(50 * sx);
  return p;
}

const W = FW * FRAMES, H = FH;
const img = new PNG({ width: W, height: H });
for (let i = 0; i < W * H; i++) img.data.set([0, 0, 0, 255], i * 4);
const blend = (x, y, c, a) => {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const o = (y * W + x) * 4;
  for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(img.data[o + k] * (1 - a) + c[k] * a);
};
const disc = (cx, cy, r, c, a = 1) => {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) blend(cx + x, cy + y, c, a);
};
const line = (a, b, w, c) => {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
  // Draw once into a mask so the 0.6 alpha (OpenPose style) is not applied twice where the brush overlaps.
  const mask = new Set();
  for (let i = 0; i <= n; i++) {
    const x = a[0] + (b[0] - a[0]) * i / n, y = a[1] + (b[1] - a[1]) * i / n;
    for (let dy = -w; dy <= w; dy++) for (let dx = -w; dx <= w; dx++) if (dx * dx + dy * dy <= w * w) mask.add(`${Math.round(x + dx)},${Math.round(y + dy)}`);
  }
  for (const k of mask) { const [x, y] = k.split(',').map(Number); blend(x, y, c, 0.6); }
};
for (let f = 0; f < FRAMES; f++) {
  const phase = f % 4;
  const pose = VIEW === 'side' ? sidePose(phase) : frontPose(phase, VIEW === 'back');
  const cx = f * FW + FW / 2;
  const pt = (k) => pose[k] && [cx + pose[k][0] * S, pose[k][1] * S];
  LIMBS.forEach(([a, b], i) => { const A = pt(a), B = pt(b); if (A && B) line(A, B, Math.round(7 * S), COLORS[i]); });
  for (let k = 0; k < 18; k++) { const P = pt(k); if (P) disc(P[0], P[1], Math.round(8 * S), COLORS[k]); }
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(img));
console.log(`${OUT} (${W}x${H}, ${FRAMES} frames, ${VIEW})`);
