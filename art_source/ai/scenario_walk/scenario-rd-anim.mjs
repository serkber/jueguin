// Retro Diffusion Animation on Scenario: 4-direction 48x48 walk cycle from one existing sprite.
// Usage: node scenario-rd-anim.mjs <sprite48.png> <outDir> [prompt] [seed]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('E:/Proyectos/Jueguin/package.json');
const { PNG } = require('pngjs');

const [input, outDir, promptArg, seedArg] = process.argv.slice(2);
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

// The model drops transparency: flatten the sprite on plain white at its native 48x48.
const src = PNG.sync.read(fs.readFileSync(input));
const flat = new PNG({ width: src.width, height: src.height });
for (let i = 0; i < src.data.length; i += 4) {
  const a = src.data[i + 3] / 255;
  for (let c = 0; c < 3; c++) flat.data[i + c] = Math.round(src.data[i + c] * a + 255 * (1 - a));
  flat.data[i + 3] = 255;
}
const flatBuf = PNG.sync.write(flat);
fs.writeFileSync(path.join(outDir, 'rd_input.png'), flatBuf);
const up = await api('POST', '/assets', { image: 'data:image/png;base64,' + flatBuf.toString('base64'), name: 'rd-walk-input' });
const assetId = up.asset.id;
console.log('Uploaded', assetId);

const prompt = promptArg || 'young person with messy black hair, olive green hoodie, ripped grey jeans, brown boots';
const body = { prompt, image: assetId, style: 'four_angle_walking', width: 48, height: 48, returnSpritesheet: true };
if (seedArg) body.seed = Number(seedArg);
const job = await api('POST', '/generate/custom/model_retrodiffusion-animation', body);
const jobId = job.job.jobId;
console.log('Job', jobId);
let last;
for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 4000));
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('Status', last.job.status, 'billing', JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
fs.writeFileSync(path.join(outDir, `rd_job_${jobId}.json`), JSON.stringify({ body, job: last.job }, null, 2));
let n = 0;
for (const id of last.job.metadata.assetIds) {
  const a = await api('GET', `/assets/${id}`);
  const buf = Buffer.from(await (await fetch(a.asset.url)).arrayBuffer());
  const file = path.join(outDir, `rd_sheet_${++n}.png`);
  fs.writeFileSync(file, buf);
  const p = PNG.sync.read(buf);
  console.log('Saved', file, `${p.width}x${p.height}`);
}
