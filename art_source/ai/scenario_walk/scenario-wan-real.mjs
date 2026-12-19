// One Wan 2.2 Animate (Move) run: a real walking video drives the character image. Exactly ONE paid job.
// Usage: node scenario-wan-real.mjs <video.mp4> <character.png> <outDir> [resolution=480p]
import fs from 'node:fs';
import path from 'node:path';

const [videoPath, charPath, outDir, resolution = '480p'] = process.argv.slice(2);
const AUTH = 'Basic ' + Buffer.from(`${process.env.SCENARIO_API_KEY}:${process.env.SCENARIO_API_SECRET}`).toString('base64');
const API = 'https://api.cloud.scenario.com/v1';
fs.mkdirSync(outDir, { recursive: true });
async function api(method, route, body) {
  const res = await fetch(API + route, { method, headers: { Authorization: AUTH, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Free: video upload (single part, file under 5 MB).
const video = fs.readFileSync(videoPath);
if (video.length >= 5 * 1024 * 1024) throw new Error('Video over 5 MB: multipart upload not implemented');
const up = (await api('POST', '/uploads', { fileName: path.basename(videoPath), contentType: 'video/mp4', kind: 'video', parts: 1, fileSize: video.length })).upload;
const put = await fetch(up.parts[0].url, { method: 'PUT', body: video });
if (!put.ok) throw new Error(`PUT part -> ${put.status}`);
await api('POST', `/uploads/${up.id}/action`, { action: 'complete' });
let videoId;
for (let i = 0; i < 60; i++) {
  await sleep(2000);
  const u = (await api('GET', `/uploads/${up.id}`)).upload;
  if (u.status === 'imported' && u.entityId) { videoId = u.entityId; break; }
  if (u.status === 'failed') throw new Error('Upload failed: ' + u.errorMessage);
}
if (!videoId) throw new Error('Upload did not finish');
console.log('Video asset', videoId);

// Free: character image upload.
const charId = (await api('POST', '/assets', { image: 'data:image/png;base64,' + fs.readFileSync(charPath).toString('base64'), name: 'wan-character' })).asset.id;
console.log('Character asset', charId);

// The ONE paid job.
const job = await api('POST', '/generate/custom/model_wan-2-2-14b-animate-move', { videoUrl: videoId, imageUrl: charId, resolution, mergeAudio: false });
const jobId = job.job.jobId;
let last;
for (let i = 0; i < 300; i++) {
  await sleep(5000);
  last = await api('GET', `/jobs/${jobId}`);
  if (['success', 'failure', 'canceled'].includes(last.job.status)) break;
}
console.log('Wan', jobId, last.job.status, JSON.stringify(last.job.billing));
if (last.job.status !== 'success') { console.log(JSON.stringify(last.job).slice(0, 1500)); process.exit(1); }
const a = await api('GET', `/assets/${last.job.metadata.assetIds[0]}`);
fs.writeFileSync(path.join(outDir, 'animated_1.mp4'), Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
console.log('Saved', path.join(outDir, 'animated_1.mp4'));
