// Asset tool: runs the "LPC Four-Direction Walk" LoRA (Baragi-AI, FLUX.2 Klein base 9B, FLUX non-commercial license)
// on the local ComfyUI. The LoRA edits LPC-style 4x2 walking sheets (8 frames of 64x64 per direction) and standing
// characters, driven by task tokens (see the model card). Models in ComfyUI/models:
//   unet/flux-2-klein-base-9b-Q8_0.gguf (unsloth), text_encoders/qwen_3_8b_fp8mixed.safetensors,
//   vae/flux2-vae.safetensors (Comfy-Org), loras/LPC_FourDirection_Walk_ComfyUI.safetensors.
//
// Usage: node tools/ai-lpc.mjs --input <png> --prompt "<TASK_...: ...>" --name <id>
//          [--size 2048x1024] [--denoise 0.9] [--strength 1.2] [--steps 11] [--cfg 3.5] [--pag 1.5]
//          [--seed n] [--count 1] [--negative "..."] [--unet file.gguf]
//   The input is scaled with nearest neighbour to --size (2048x1024 for 4x2 sheets, 1024x1024 for standing tasks),
//   encoded as the reference latent (positive AND negative, like the official Klein edit graph) and, with --denoise < 1,
//   also used as the starting latent. Renders go to art_source/ai/<name>/<name>_<seed>.png.

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) opts[args[i].slice(2)] = args[++i];
const opt = (n, d) => (opts[n] !== undefined ? opts[n] : d);
const COMFY = opt('url', 'http://127.0.0.1:8188');
const INPUT = opt('input', null);
const PROMPT = opt('prompt', null);
if (!INPUT || !PROMPT) { console.error('Usage: node tools/ai-lpc.mjs --input <png> --prompt "<TASK_...>" --name <id> (see header)'); process.exit(1); }
const NAME = opt('name', 'lpc');
const [W, H] = String(opt('size', '2048x1024')).split('x').map(Number);
const DENOISE = Number(opt('denoise', 0.9));
const STRENGTH = Number(opt('strength', 1.2));
const STEPS = Number(opt('steps', 11));
const CFG = Number(opt('cfg', 3.5));
const PAG = Number(opt('pag', 1.5));
const SEED = Number(opt('seed', 981958406821486));
const COUNT = Number(opt('count', 1));
const NEGATIVE = opt('negative', 'random composition, low quality, scattered, dynamic movement, out of position');
const UNET = opt('unet', 'flux-2-klein-base-9b-Q8_0.gguf');
const OUT_DIR = path.join('art_source', 'ai', NAME);

async function comfy(route, init) {
  const res = await fetch(COMFY + route, init);
  if (!res.ok) throw new Error(`ComfyUI ${route} -> HTTP ${res.status}: ${await res.text()}`);
  return res;
}

// Nearest-neighbour resize onto a white canvas of exactly W x H (the LoRA was trained on pure white backgrounds).
function prepareInput(file) {
  const src = PNG.sync.read(fs.readFileSync(file));
  const out = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.floor((x * src.width) / W), sy = Math.floor((y * src.height) / H);
    const i = (sy * src.width + sx) * 4, o = (y * W + x) * 4, a = src.data[i + 3] / 255;
    for (let k = 0; k < 3; k++) out.data[o + k] = Math.round(src.data[i + k] * a + 255 * (1 - a));
    out.data[o + 3] = 255;
  }
  return PNG.sync.write(out);
}

function workflow(seed, image) {
  const wf = {
    load: { class_type: 'LoadImage', inputs: { image } },
    unet: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: UNET } },
    lora: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['unet', 0], lora_name: 'LPC_FourDirection_Walk_ComfyUI.safetensors', strength_model: STRENGTH } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_8b_fp8mixed.safetensors', type: 'flux2', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    pos: { class_type: 'CLIPTextEncode', inputs: { text: PROMPT, clip: ['clip', 0] } },
    neg: { class_type: 'CLIPTextEncode', inputs: { text: NEGATIVE, clip: ['clip', 0] } },
    enc: { class_type: 'VAEEncode', inputs: { pixels: ['load', 0], vae: ['vae', 0] } },
    posRef: { class_type: 'ReferenceLatent', inputs: { conditioning: ['pos', 0], latent: ['enc', 0] } },
    negRef: { class_type: 'ReferenceLatent', inputs: { conditioning: ['neg', 0], latent: ['enc', 0] } },
    noise: { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    sched: { class_type: 'Flux2Scheduler', inputs: { steps: STEPS, width: W, height: H } },
    samplerSel: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    empty: { class_type: 'EmptyFlux2LatentImage', inputs: { width: W, height: H, batch_size: 1 } },
  };
  let model = ['lora', 0];
  if (PAG > 0) { wf.pag = { class_type: 'PerturbedAttentionGuidance', inputs: { model, scale: PAG } }; model = ['pag', 0]; }
  wf.guider = { class_type: 'CFGGuider', inputs: { model, positive: ['posRef', 0], negative: ['negRef', 0], cfg: CFG } };
  let sigmas = ['sched', 0], latent = ['empty', 0];
  if (DENOISE < 1) {
    wf.split = { class_type: 'SplitSigmasDenoise', inputs: { sigmas, denoise: DENOISE } };
    sigmas = ['split', 1];
    latent = ['enc', 0];
  }
  wf.sample = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['noise', 0], guider: ['guider', 0], sampler: ['samplerSel', 0], sigmas, latent_image: latent } };
  wf.decode = { class_type: 'VAEDecode', inputs: { samples: ['sample', 0], vae: ['vae', 0] } };
  wf.save = { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: `jueguin/${NAME}` } };
  return wf;
}

const form = new FormData();
form.append('image', new Blob([prepareInput(INPUT)]), `${NAME}-input.png`);
form.append('subfolder', 'jueguin-refs');
form.append('overwrite', 'true');
const up = await (await comfy('/upload/image', { method: 'POST', body: form })).json();
const image = up.subfolder ? `${up.subfolder}/${up.name}` : up.name;
fs.mkdirSync(OUT_DIR, { recursive: true });
console.log(`${PROMPT.slice(0, 80)}... | ${W}x${H}, ${STEPS} steps, cfg ${CFG}, PAG ${PAG}, LoRA ${STRENGTH}, denoise ${DENOISE}`);
for (let n = 0; n < COUNT; n++) {
  const seed = SEED + n, t = Date.now();
  const { prompt_id: id } = await (await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow(seed, image) }) })).json();
  let buf;
  while (!buf) {
    await new Promise((r) => setTimeout(r, 1000));
    const e = (await (await comfy(`/history/${id}`)).json())[id];
    if (e?.status?.status_str === 'error') {
      const err = e.status.messages?.find((m) => m[0] === 'execution_error')?.[1];
      throw new Error(err ? `${err.node_type}: ${err.exception_type}: ${String(err.exception_message).trim()}` : JSON.stringify(e.status));
    }
    const img = e?.outputs?.save?.images?.[0];
    if (img) buf = Buffer.from(await (await comfy(`/view?${new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type })}`)).arrayBuffer());
  }
  const out = path.join(OUT_DIR, `${NAME}_${seed}.png`);
  fs.writeFileSync(out, buf);
  console.log(`  [${n + 1}/${COUNT}] seed ${seed}: ${((Date.now() - t) / 1000).toFixed(1)}s -> ${out}`);
}
fs.writeFileSync(path.join(OUT_DIR, 'prompt.json'), JSON.stringify({ input: INPUT, prompt: PROMPT, negative: NEGATIVE, size: [W, H], steps: STEPS, cfg: CFG, pag: PAG, strength: STRENGTH, denoise: DENOISE, seed: SEED, count: COUNT, unet: UNET }, null, 2));
