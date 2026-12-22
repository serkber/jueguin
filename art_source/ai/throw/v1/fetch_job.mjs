// Download the result of a Scenario job that was already started (free): node fetch_job.mjs <out name>
// reads <out>.json (written by generate.mjs) and saves <out>.png.
import fs from 'node:fs';
const out = process.argv[2];
const { jobId } = JSON.parse(fs.readFileSync(`${out}.json`, 'utf8'));
const AUTH = 'Basic ' + Buffer.from(`${process.env.SCENARIO_API_KEY}:${process.env.SCENARIO_API_SECRET}`).toString('base64');
const get = async (r) => (await fetch('https://api.cloud.scenario.com/v1' + r, { headers: { Authorization: AUTH } })).json();
let j;
for (let i = 0; i < 120; i++) { j = (await get(`/jobs/${jobId}`)).job; if (['success', 'failure', 'canceled'].includes(j.status)) break; await new Promise((r) => setTimeout(r, 5000)); }
console.log(out, j.status, JSON.stringify(j.billing));
if (j.status === 'success') {
  const a = await get(`/assets/${j.metadata.assetIds[0]}`);
  fs.writeFileSync(`${out}.png`, Buffer.from(await (await fetch(a.asset.url)).arrayBuffer()));
  console.log('Saved', `${out}.png`);
}
