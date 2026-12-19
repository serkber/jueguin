// Upload a pixel character to Scenario and ask an image-edit model for a 4-frame walk cycle sheet.
// Usage: node scenario-walk.mjs <char.png> <outDir> [modelId] [numOutputs]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [input, outDir, modelId = 'model_google-gemini-3-1-flash', num = '2'] = process.argv.slice(2);
const KEY = process.env.SCENARIO_API_KEY, SECRET = process.env.SCENARIO_API_SECRET;
if (!KEY || !SECRET) throw new Error('Missing SCENARIO_API_KEY / SCENARIO_API_SECRET');
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';
fs.mkdirSync(outDir, { recursive: true });

async function api(method, route, body) {
  const res = await fetch(API + route, {
    method,
    headers: { Authorization: AUTH, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

// Nearest-neighbour upscale x8 on a solid magenta background (image models handle big crisp pixels better).
const src = PNG.sync.read(fs.readFileSync(input));
const S = 8;
const up = new PNG({ width: src.width * S, height: src.height * S });
for (let y = 0; y < up.height; y++) for (let x = 0; x < up.width; x++) {
  const si = ((Math.floor(y / S) * src.width) + Math.floor(x / S)) * 4;
  const di = (y * up.width + x) * 4;
  const a = src.data[si + 3] / 255;
  up.data[di] = Math.round(src.data[si] * a + 255 * (1 - a));
  up.data[di + 1] = Math.round(src.data[si + 1] * a);
  up.data[di + 2] = Math.round(src.data[si + 2] * a + 255 * (1 - a));
  up.data[di + 3] = 255;
}
const upBuf = PNG.sync.write(up);
fs.writeFileSync(path.join(outDir, 'reference_x8.png'), upBuf);

const uploaded = await api('POST', '/assets', {
  image: 'data:image/png;base64,' + upBuf.toString('base64'),
  name: 'walk-reference',
});
const assetId = uploaded.asset?.id;
console.log('Uploaded reference asset', assetId);

const prompt = [
  'Pixel art sprite sheet of THIS EXACT character from the reference image: a 4-frame walk cycle,',
  'the character walking toward the viewer (front view, facing down, same top-down RPG 3/4 perspective and same orientation as the reference).',
  'Four frames side by side in a single horizontal row, evenly spaced, same size and scale as each other:',
  'frame 1 contact pose with left leg forward, frame 2 passing pose (legs together, body 1 pixel higher),',
  'frame 3 contact pose with right leg forward, frame 4 passing pose (legs together, body 1 pixel higher).',
  'Arms swing opposite to the legs. Keep the exact same design, colors, palette, outline, hair, clothes and proportions in every frame;',
  'only the legs, arms and a small body bob change. Crisp hard-edged pixel art, no anti-aliasing, no blur, no shading changes,',
  'no text, no labels, no shadows on the ground, flat solid pure magenta #FF00FF background.',
].join(' ');

const job = await api('POST', `/generate/custom/${modelId}`, {
  prompt,
  referenceImages: [assetId],
  aspectRatio: '16:9',
  resolution: '1K',
  numOutputs: Number(num),
});
const jobId = job.job?.jobId ?? job.job?.id;
console.log('Job', jobId, 'creativeUnitsCost', job.creativeUnitsCost ?? job.job?.metadata?.creativeUnitsCost ?? '?');
fs.writeFileSync(path.join(outDir, 'prompt.json'), JSON.stringify({ modelId, prompt, assetId, jobId }, null, 2));

let status = '';
let last;
for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await api('GET', `/jobs/${jobId}`);
  status = last.job?.status;
  if (status === 'success' || status === 'failure' || status === 'canceled') break;
}
console.log('Status', status);
if (status !== 'success') { console.log(JSON.stringify(last).slice(0, 1500)); process.exit(1); }
const ids = last.job.metadata?.assetIds ?? [];
let n = 0;
for (const id of ids) {
  const a = await api('GET', `/assets/${id}`);
  const url = a.asset?.url;
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
  const file = path.join(outDir, `raw_${++n}.png`);
  fs.writeFileSync(file, buf);
  console.log('Saved', file, buf.length, 'bytes');
}
