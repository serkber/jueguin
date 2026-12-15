// Concept art tool: Qwen-Image-Edit-2511 (Apache 2.0) on the local ComfyUI server, guided by a prompt and up to
// 3 reference images (style, character, pose...). Saves the raw render as-is (no pixel-art processing):
// art_source/ai/<name>/<name>_<seed>.png + prompt.json.
//
// Usage: node tools/ai-concept.mjs "<prompt>" --ref <png|folder>[,...] [--name id] [--count 4] [--seed n]
//          [--size 832x1248] [--steps 8] [--cfg 1] [--negative "..."] [--no-lightning (40 steps, cfg 4)]
//          [--dequant float32|float16|bfloat16|default] (GGUF weights' compute type; float32 is the safe one on RDNA2)
//          [--te-device cpu|default] (text encoder placement, cpu frees ~8 GB of VRAM) [--unet <file.gguf in models/unet>]
//          [--lora <Lightning LoRA file in models/loras>]
// Needs in ComfyUI: custom node ComfyUI-GGUF, models/unet/qwen-image-edit-2511-Q4_K_M.gguf (unsloth),
// models/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors, models/vae/qwen_image_vae.safetensors,
// models/loras/Qwen-Image-Edit-2511-Lightning-8steps-V1.0-fp32.safetensors (lightx2v). See AGENTS.md "AI Pixel Art".

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flags = new Set(['no-lightning']);
const positional = [];
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    if (flags.has(key)) opts[key] = true;
    else opts[key] = args[++i];
  } else positional.push(a);
}
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);

const PROMPT = positional.join(' ').trim();
if (!PROMPT) {
  console.error('Usage: node tools/ai-concept.mjs "<prompt>" --ref <png|folder>[,...] [--name id] [--count 4]');
  process.exit(1);
}
const COMFY = opt('url', process.env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
const NAME = slug(opt('name', PROMPT));
const COUNT = Math.max(1, Number(opt('count', 4)));
const SEED = Number(opt('seed', Math.floor(Math.random() * 2 ** 31)));
const [W, H] = String(opt('size', '832x1248')).split('x').map(Number);
const LIGHTNING = !opts['no-lightning'];
const STEPS = Number(opt('steps', LIGHTNING ? 8 : 40));
const CFG = Number(opt('cfg', LIGHTNING ? 1 : 4));
const NEGATIVE = opt('negative', '');
const DEQUANT = opt('dequant', 'float32');
// Text encoder placement. 'cpu' is NOT recommended: on the CPU it is upcast and needs 20+ GB of system RAM (the
// machine starts swapping). On the GPU it is unloaded anyway before sampling.
const TE_DEVICE = opt('te-device', 'default');
const UNET = opt('unet', 'qwen-image-edit-2511-Q4_K_M.gguf');
// Lightning LoRA file in models/loras (the bf16 variant works just as well and is half the size).
const LORA_FILE = opt('lora', 'Qwen-Image-Edit-2511-Lightning-8steps-V1.0-fp32.safetensors');
const REFS = opts.ref ? expandRefs(String(opts.ref)) : [];
if (REFS.length > 3) {
  console.error(`Qwen-Image-Edit takes at most 3 reference images (got ${REFS.length}).`);
  process.exit(1);
}

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'art_source', 'ai', NAME);

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'concept';
}

function expandRefs(list) {
  const out = [];
  for (const item of list.split(',').map((x) => x.trim()).filter(Boolean)) {
    const abs = path.resolve(item);
    if (!fs.existsSync(abs)) throw new Error(`Reference not found: ${item}`);
    if (fs.statSync(abs).isDirectory()) {
      for (const f of fs.readdirSync(abs).sort()) if (/\.(png|jpe?g|webp)$/i.test(f)) out.push(path.join(abs, f));
    } else out.push(abs);
  }
  return out;
}

async function comfyFetch(route, init) {
  let res;
  try {
    res = await fetch(`${COMFY}${route}`, init);
  } catch {
    throw new Error(`ComfyUI is not reachable at ${COMFY}. Start ComfyUI first (see AGENTS.md, "AI Pixel Art").`);
  }
  if (!res.ok) throw new Error(`ComfyUI ${route} -> HTTP ${res.status}: ${await res.text()}`);
  return res;
}

async function uploadRefs(files) {
  const names = [];
  for (const file of files) {
    const form = new FormData();
    const ext = path.extname(file).toLowerCase();
    form.append('image', new Blob([fs.readFileSync(file)]), `${slug(path.basename(file, ext))}${ext}`);
    form.append('subfolder', 'jueguin-refs');
    form.append('overwrite', 'true');
    const res = await (await comfyFetch('/upload/image', { method: 'POST', body: form })).json();
    names.push(res.subfolder ? `${res.subfolder}/${res.name}` : res.name);
  }
  return names;
}

function buildWorkflow(seed, refNames) {
  const wf = {
    // Dequantize to float32: RDNA2 (RX 6800 XT) has no real bfloat16, and ROCm's kernel compiler aborts on the default path
    unet: {
      class_type: 'UnetLoaderGGUFAdvanced',
      inputs: { unet_name: UNET, dequant_dtype: DEQUANT, patch_dtype: DEQUANT, patch_on_device: false },
    },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: TE_DEVICE } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
  };
  let model = ['unet', 0];
  if (LIGHTNING) {
    wf.lightning = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model, lora_name: LORA_FILE, strength_model: 1 },
    };
    model = ['lightning', 0];
  }
  // Extra LoRAs: --extra-lora file.safetensors[:strength][,more...] (e.g. a sprite sheet LoRA on top of Lightning).
  String(opt('extra-lora', '')).split(',').filter(Boolean).forEach((entry, i) => {
    const [file, strength] = entry.split(':');
    wf[`extraLora${i}`] = { class_type: 'LoraLoaderModelOnly', inputs: { model, lora_name: file, strength_model: Number(strength || 1) } };
    model = [`extraLora${i}`, 0];
  });
  wf.shift = { class_type: 'ModelSamplingAuraFlow', inputs: { model, shift: 3.1, sampling: 'flow' } };
  wf.cfgNorm = { class_type: 'CFGNorm', inputs: { model: ['shift', 0], strength: 1, pre_cfg: false } };
  const images = {};
  refNames.forEach((name, i) => {
    wf[`ref${i}`] = { class_type: 'LoadImage', inputs: { image: name } };
    images[`image${i + 1}`] = [`ref${i}`, 0];
  });
  wf.posText = { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['clip', 0], vae: ['vae', 0], prompt: PROMPT, ...images } };
  wf.negText = { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['clip', 0], vae: ['vae', 0], prompt: NEGATIVE, ...images } };
  wf.pos = { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['posText', 0], reference_latents_method: 'index_timestep_zero' } };
  wf.neg = { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['negText', 0], reference_latents_method: 'index_timestep_zero' } };
  wf.latent = { class_type: 'EmptySD3LatentImage', inputs: { width: W, height: H, batch_size: 1 } };
  wf.sampler = {
    class_type: 'KSampler',
    inputs: {
      model: ['cfgNorm', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0],
      seed, steps: STEPS, cfg: CFG, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    },
  };
  wf.decode = { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['vae', 0] } };
  wf.save = { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: `jueguin/${NAME}` } };
  return wf;
}

async function generate(seed, refNames) {
  const queued = await (await comfyFetch('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: buildWorkflow(seed, refNames), client_id: 'jueguin-ai-concept' }),
  })).json();
  const id = queued.prompt_id;
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const hist = await (await comfyFetch(`/history/${id}`)).json();
    const entry = hist[id];
    if (entry?.status?.status_str === 'error') {
      const err = entry.status.messages?.find((m) => m[0] === 'execution_error')?.[1];
      throw new Error(err
        ? `ComfyUI failed in node "${err.node_id}" (${err.node_type}): ${err.exception_type}: ${String(err.exception_message).trim()}`
        : `ComfyUI failed: ${JSON.stringify(entry.status)}`);
    }
    const img = entry?.outputs?.save?.images?.[0];
    if (img) {
      const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
      return Buffer.from(await (await comfyFetch(`/view?${q}`)).arrayBuffer());
    }
  }
}

fs.mkdirSync(RAW_DIR, { recursive: true });
console.log(`Prompt: "${PROMPT}" | ${REFS.length} reference(s) | ${COUNT} image(s) from seed ${SEED} | ${W}x${H}, ${STEPS} steps, cfg ${CFG}`);
const refNames = await uploadRefs(REFS);
const results = [];
for (let n = 0; n < COUNT; n++) {
  const seed = SEED + n;
  const t = Date.now();
  const buf = await generate(seed, refNames);
  const out = path.join(RAW_DIR, `${NAME}_${seed}.png`);
  fs.writeFileSync(out, buf);
  results.push({ seed, file: path.relative(ROOT, out) });
  console.log(`  [${n + 1}/${COUNT}] seed ${seed}: ${((Date.now() - t) / 1000).toFixed(1)}s -> ${path.relative(ROOT, out)}`);
}
fs.writeFileSync(path.join(RAW_DIR, 'prompt.json'), JSON.stringify({
  model: UNET, teDevice: TE_DEVICE, dequant: DEQUANT, prompt: PROMPT, negative: NEGATIVE, refs: REFS.map((f) => path.relative(ROOT, f)),
  size: [W, H], steps: STEPS, cfg: CFG, lightning: LIGHTNING, results,
}, null, 2));
