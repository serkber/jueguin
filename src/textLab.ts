// Text Lab: standalone test page comparing glyph atlas encodings (Canvas 2D stroke SDF, EDT SDF, blur)
// rendered through a WebGPU instanced-quad text pipeline (src/text.wgsl).
import { initGpu, resizeCanvasToDisplay } from './gpu';
import { installGlobalErrorHandlers, reportError } from './errorOverlay';
import { preprocessWgsl } from './wgslPreprocessor';
import {
  DEFAULT_GLYPH_CHARS,
  createGlyphAtlasTexture,
  ensureFontLoaded,
  layoutGlyphs,
  renderGlyphAtlas,
  type GlyphAtlas,
  type GlyphAtlasMethod,
  type GlyphLayout,
  serializeGlyphAtlas,
} from './glyphAtlas';
import textShader from './text.wgsl?raw';

interface MethodRow {
  id: GlyphAtlasMethod;
  label: string;
  enabled: boolean;
  atlas?: GlyphAtlas;
  texture?: GPUTexture;
  bindGroup?: GPUBindGroup;
}

const METHODS: MethodRow[] = [
  { id: 'stroke-sdf', label: 'Stroke SDF (round)', enabled: true },
  { id: 'stroke-sdf-square', label: 'Stroke SDF (square, miter)', enabled: true },
  { id: 'chebyshev-sdf', label: 'Chebyshev SDF (square reference)', enabled: true },
  { id: 'edt-sdf', label: 'EDT SDF (round reference)', enabled: false },
  { id: 'blur', label: 'Blur (not a distance field)', enabled: false },
];

const settings = {
  text: 'Hola, aventurero! ¿Qué tal?\nJueguin 0123 AVWA fi & @ ñ',
  fontFamily: 'Pixelta',
  fontWeight: 'normal',
  fontPx: 64,
  spread: 18,
  strokeStep: 0.5,
  display: 'text' as 'text' | 'atlas',
  atlasMethod: 'stroke-sdf' as GlyphAtlasMethod,
  viewMode: 0,
  scale: 1,
  weight: 0,
  showFill: true,
  showOutline: true,
  showGlow: true,
  showShadow: true,
  fillColor: '#f4ecd8',
  outlineWidth: 4,
  outlineColor: '#2a1a10',
  glowRadius: 0,
  glowColor: '#ffb040',
  glowAlpha: 0.8,
  shadowX: 2,
  shadowY: 3,
  shadowSoftness: 1.5,
  shadowColor: '#000000',
  shadowAlpha: 0.6,
  wave: 0,
  background: '#2c3a30',
};

/** Fonts shipped in public/fonts (see public/fonts/SOURCE.md), loaded before the first atlas build. */
const BUNDLED_FONTS = [
  { family: 'Pixelta', url: '/fonts/Pixelta.ttf' },
  { family: 'CutePixel', url: '/fonts/CutePixel.ttf' },
];

const SYSTEM_FONTS = [
  'Georgia', 'Segoe UI', 'Arial', 'Verdana', 'Times New Roman', 'Consolas', 'Impact', 'Comic Sans MS',
  'Trebuchet MS', 'serif', 'sans-serif', 'monospace',
];

async function loadBundledFonts(): Promise<void> {
  await Promise.all(BUNDLED_FONTS.map(async (f) => {
    try {
      const face = new FontFace(f.family, `url(${f.url})`);
      await face.load();
      document.fonts.add(face);
    } catch (err) {
      console.error(`[TextLab] Failed to load ${f.url}:`, err);
    }
  }));
}

interface BakeRequest {
  name: string;
  fontFamily: string;
  fontWeight: string;
  fontPx: number;
  spread: number;
  strokeStep: number;
  method: GlyphAtlasMethod;
}

/** Rasterizes DEFAULT_GLYPH_CHARS and saves public/fonts/baked/<name>.png + .json through the dev API. */
async function bakeAtlas(req: BakeRequest): Promise<string> {
  const opts = {
    chars: DEFAULT_GLYPH_CHARS,
    fontFamily: req.fontFamily,
    fontWeight: req.fontWeight,
    fontPx: req.fontPx,
    spread: req.spread,
  };
  if (!(await ensureFontLoaded(opts))) throw new Error(`Font "${req.fontFamily}" is not loaded.`);
  const atlas = renderGlyphAtlas(layoutGlyphs(opts), req.method, req.strokeStep);
  const blob = await atlas.canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const resp = await fetch('/__api/font-atlas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: req.name, png: btoa(binary), meta: serializeGlyphAtlas(atlas) }),
  });
  const result = await resp.json() as { ok: boolean; path?: string; error?: string };
  if (!resp.ok || !result.ok) throw new Error(result.error ?? `HTTP ${resp.status}`);
  return `${result.path} (${atlas.layout.width}×${atlas.layout.height}, ${atlas.buildMs.toFixed(0)} ms)`;
}

/**
 * Headless bake mode: /text.html?bake=<FontFamily>[&name=..][&method=..][&px=..][&spread=..]
 * bakes without touching WebGPU and writes the outcome to the page title ("BAKED ..." / "BAKE FAILED ...").
 */
async function runBakeFromQuery(params: URLSearchParams): Promise<void> {
  const family = params.get('bake')!;
  try {
    await loadBundledFonts();
    const path = await bakeAtlas({
      name: params.get('name') ?? family.toLowerCase(),
      fontFamily: family,
      fontWeight: params.get('weight') ?? 'normal',
      fontPx: Number(params.get('px') ?? 64),
      spread: Number(params.get('spread') ?? 18),
      strokeStep: Number(params.get('step') ?? 0.5),
      method: (params.get('method') ?? 'stroke-sdf-square') as GlyphAtlasMethod,
    });
    document.title = `BAKED ${path}`;
  } catch (err) {
    document.title = `BAKE FAILED ${err instanceof Error ? err.message : String(err)}`;
  }
  document.getElementById('status')!.textContent = document.title;
}

const UNIFORM_FLOATS = 36; // 144 B, must match TextUniforms in text.wgsl
const INSTANCE_FLOATS = 10; // rect(4) + uvRect(4) + params(2)

async function main(): Promise<void> {
  if (__DEBUG__) installGlobalErrorHandlers();
  const query = new URLSearchParams(location.search);
  if (query.has('bake')) {
    await runBakeFromQuery(query);
    return;
  }
  const canvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
  const statusEl = document.getElementById('status')!;
  const panel = document.getElementById('panel')!;
  const gpu = await initGpu(canvas);
  const { device } = gpu;

  const module = device.createShaderModule({ label: 'text.wgsl', code: preprocessWgsl(textShader) });
  const pipeline = device.createRenderPipeline({
    label: 'text-pipeline',
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'vs_main',
      buffers: [{
        arrayStride: INSTANCE_FLOATS * 4,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x4' },
          { shaderLocation: 1, offset: 16, format: 'float32x4' },
          { shaderLocation: 2, offset: 32, format: 'float32x2' },
        ],
      }],
    },
    fragment: {
      module,
      entryPoint: 'fs_main',
      targets: [{
        format: gpu.format,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list' },
  });

  const uniformData = new Float32Array(UNIFORM_FLOATS);
  const uniformBuffer = device.createBuffer({
    label: 'text-uniforms',
    size: UNIFORM_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const group0 = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: sampler },
    ],
  });

  let instanceBuffer: GPUBuffer | null = null;
  let instanceData = new Float32Array(INSTANCE_FLOATS * 256);
  let layout: GlyphLayout | null = null;
  let draws: { row: MethodRow; first: number; count: number }[] = [];
  let instancesDirty = true;

  // ---- Atlas building -------------------------------------------------------------------------
  let buildToken = 0;
  let builtChars = '';
  async function rebuildAtlases(): Promise<void> {
    const token = ++buildToken;
    const extraChars = settings.text + METHODS.map((m) => m.label).join('');
    const chars = DEFAULT_GLYPH_CHARS + Array.from(new Set(Array.from(extraChars))).join('');
    const opts = {
      chars,
      fontFamily: settings.fontFamily,
      fontWeight: settings.fontWeight,
      fontPx: settings.fontPx,
      spread: settings.spread,
    };
    statusEl.textContent = 'Loading font...';
    const fontOk = await ensureFontLoaded(opts);
    if (token !== buildToken) return;
    const newLayout = layoutGlyphs(opts);
    const times: string[] = [];
    for (const row of METHODS) {
      const atlas = renderGlyphAtlas(newLayout, row.id, settings.strokeStep);
      row.texture?.destroy();
      row.atlas = atlas;
      row.texture = createGlyphAtlasTexture(device, atlas);
      row.bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: row.texture.createView() }],
      });
      times.push(`${row.id} ${atlas.buildMs.toFixed(1)} ms`);
    }
    layout = newLayout;
    builtChars = chars;
    instancesDirty = true;
    const inked = Array.from(newLayout.glyphs.values()).filter((g) => g.w > 0).length;
    statusEl.textContent =
      `${fontOk ? '' : '(font not confirmed) '}atlas ${newLayout.width}×${newLayout.height} · ${inked} glyphs · ${times.join(' · ')}`;
    updateStats();
    refreshAtlasView();
  }

  let rebuildTimer = 0;
  function scheduleRebuild(): void {
    window.clearTimeout(rebuildTimer);
    rebuildTimer = window.setTimeout(() => {
      rebuildAtlases().catch((err) => reportFailure('Atlas build failed', err));
    }, 120);
  }

  // ---- Instance generation ------------------------------------------------------------------
  function ensureInstanceCapacity(floats: number): void {
    if (instanceData.length < floats) {
      let n = instanceData.length;
      while (n < floats) n *= 2;
      instanceData = new Float32Array(n);
    }
  }

  /** Writes one quad per inked glyph; returns the next instance index and the block height. */
  function writeText(text: string, x0: number, y0: number, start: number): { next: number; height: number } {
    const L = layout!;
    let penX = x0;
    let baseline = y0 + L.ascent;
    let n = start;
    let glyphIndex = 0;
    for (const ch of text) {
      if (ch === '\n') {
        penX = x0;
        baseline += L.lineHeight;
        continue;
      }
      const g = L.glyphs.get(ch) ?? L.glyphs.get('?');
      if (!g) continue;
      if (g.w > 0) {
        ensureInstanceCapacity((n + 1) * INSTANCE_FLOATS);
        instanceData.set([
          penX + g.offsetX, baseline + g.offsetY, g.w, g.h,
          g.x, g.y, g.x + g.w, g.y + g.h,
          glyphIndex, 0,
        ], n * INSTANCE_FLOATS);
        n++;
      }
      penX += g.advance;
      glyphIndex++;
    }
    return { next: n, height: baseline + L.descent - y0 };
  }

  function rebuildInstances(): void {
    if (!layout) return;
    draws = [];
    let n = 0;
    if (settings.display === 'atlas') {
      const row = METHODS.find((m) => m.id === settings.atlasMethod)!;
      ensureInstanceCapacity(INSTANCE_FLOATS);
      instanceData.set([0, 0, layout.width, layout.height, 0, 0, layout.width, layout.height, 0, 0], 0);
      draws.push({ row, first: 0, count: 1 });
      n = 1;
    } else {
      let y = 0;
      for (const row of METHODS) {
        if (!row.enabled) continue;
        const start = n;
        const block = writeText(`${row.label}\n${settings.text}`, 0, y, n);
        n = block.next;
        draws.push({ row, first: start, count: n - start });
        y += block.height + layout.lineHeight * 0.6;
      }
    }
    const bytes = Math.max(n, 1) * INSTANCE_FLOATS * 4;
    if (!instanceBuffer || instanceBuffer.size < bytes) {
      instanceBuffer?.destroy();
      instanceBuffer = device.createBuffer({
        label: 'text-instances',
        size: Math.max(bytes, 4096),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    if (n > 0) device.queue.writeBuffer(instanceBuffer, 0, instanceData, 0, n * INSTANCE_FLOATS);
    instancesDirty = false;
    updateStats();
  }

  // ---- View (pan / zoom) ------------------------------------------------------------------
  const dpr = () => window.devicePixelRatio || 1;
  let panX = 24;
  let panY = 24;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    panX += e.clientX - lastX;
    panY += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
  });
  const endDrag = () => {
    dragging = false;
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.0015);
    const next = Math.min(32, Math.max(0.05, settings.scale * factor));
    const k = next / settings.scale;
    panX = mx - (mx - panX) * k;
    panY = my - (my - panY) * k;
    settings.scale = next;
    syncControl('scale');
  }, { passive: false });
  canvas.addEventListener('dblclick', () => {
    panX = 24;
    panY = 24;
    settings.scale = 1;
    syncControl('scale');
  });

  // ---- Controls -----------------------------------------------------------------------------
  type Key = keyof typeof settings;
  const syncers = new Map<Key, () => void>();
  function syncControl(key: Key): void {
    syncers.get(key)?.();
  }

  function section(title: string): HTMLElement {
    const sec = document.createElement('div');
    sec.className = 'sec';
    const t = document.createElement('div');
    t.className = 'sec-title';
    t.textContent = title;
    sec.appendChild(t);
    panel.appendChild(sec);
    return sec;
  }

  function rowEl(parent: HTMLElement, label: string): HTMLElement {
    const r = document.createElement('div');
    r.className = 'row';
    const l = document.createElement('span');
    l.className = 'lbl';
    l.textContent = label;
    r.appendChild(l);
    parent.appendChild(r);
    return r;
  }

  function slider(parent: HTMLElement, key: Key, label: string, min: number, max: number, step: number, onChange?: () => void): void {
    const r = rowEl(parent, label);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const val = document.createElement('span');
    val.className = 'val';
    const sync = () => {
      const v = settings[key] as number;
      input.value = String(v);
      val.textContent = step < 1 ? v.toFixed(step < 0.1 ? 2 : 1) : String(v);
    };
    input.addEventListener('input', () => {
      (settings[key] as number) = Number(input.value);
      sync();
      onChange?.();
    });
    sync();
    syncers.set(key, sync);
    r.append(input, val);
  }

  function color(parent: HTMLElement, key: Key, label: string, alphaKey?: Key): void {
    const r = rowEl(parent, label);
    const input = document.createElement('input');
    input.type = 'color';
    input.value = settings[key] as string;
    input.addEventListener('input', () => {
      (settings[key] as string) = input.value;
    });
    r.appendChild(input);
    if (alphaKey) {
      const a = document.createElement('input');
      a.type = 'range';
      a.min = '0';
      a.max = '1';
      a.step = '0.01';
      a.value = String(settings[alphaKey]);
      a.title = 'Alpha';
      a.addEventListener('input', () => {
        (settings[alphaKey] as number) = Number(a.value);
      });
      r.appendChild(a);
    }
  }

  function select<T extends string>(parent: HTMLElement, label: string, options: [T, string][], get: () => T, set: (v: T) => void): void {
    const r = rowEl(parent, label);
    const sel = document.createElement('select');
    for (const [v, text] of options) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = text;
      sel.appendChild(o);
    }
    sel.value = get();
    sel.addEventListener('change', () => set(sel.value as T));
    r.appendChild(sel);
  }

  // Text
  {
    const sec = section('Text');
    const ta = document.createElement('textarea');
    ta.value = settings.text;
    ta.rows = 3;
    ta.addEventListener('input', () => {
      settings.text = ta.value;
      const missing = Array.from(ta.value).some((c) => c !== '\n' && !builtChars.includes(c));
      if (missing) scheduleRebuild();
      else instancesDirty = true;
    });
    sec.appendChild(ta);
  }

  // Font & atlas
  {
    const sec = section('Font & atlas');
    const r = rowEl(sec, 'Family');
    const fam = document.createElement('select');
    const addFamily = (family: string, label = family) => {
      const o = document.createElement('option');
      o.value = family;
      o.textContent = label;
      fam.appendChild(o);
    };
    for (const f of BUNDLED_FONTS) addFamily(f.family, `${f.family} (public/fonts)`);
    for (const f of SYSTEM_FONTS) addFamily(f);
    fam.value = settings.fontFamily;
    fam.addEventListener('change', () => {
      settings.fontFamily = fam.value;
      scheduleRebuild();
    });
    r.appendChild(fam);

    const fr = rowEl(sec, 'Font file');
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.ttf,.otf,.woff,.woff2';
    file.style.flex = '1';
    file.style.minWidth = '0';
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      if (!f) return;
      try {
        const name = `LabFont-${f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_')}`;
        const face = new FontFace(name, await f.arrayBuffer());
        await face.load();
        document.fonts.add(face);
        settings.fontFamily = name;
        addFamily(name, `${f.name} (uploaded)`);
        fam.value = name;
        scheduleRebuild();
      } catch (err) {
        reportFailure('Font load failed', err);
      }
    });
    fr.appendChild(file);

    select(sec, 'Weight', [['normal', 'Normal'], ['bold', 'Bold']], () => settings.fontWeight as 'normal' | 'bold', (v) => {
      settings.fontWeight = v;
      scheduleRebuild();
    });
    slider(sec, 'fontPx', 'Raster px', 12, 128, 1, scheduleRebuild);
    slider(sec, 'spread', 'Spread px', 1, 24, 1, scheduleRebuild);
    slider(sec, 'strokeStep', 'Ring step', 0.1, 2, 0.05, scheduleRebuild);
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = 'Ring step only affects Stroke SDF (one strokeText pass per ring and side).';
    sec.appendChild(note);
  }

  // View
  {
    const sec = section('View');
    select(sec, 'Show', [['text', 'Text rows'], ['atlas', 'Whole atlas']], () => settings.display, (v) => {
      settings.display = v;
      instancesDirty = true;
    });
    select(sec, 'Atlas', METHODS.map((m) => [m.id, m.label] as [GlyphAtlasMethod, string]), () => settings.atlasMethod, (v) => {
      settings.atlasMethod = v;
      instancesDirty = true;
    });
    select(sec, 'Render', [['0', 'Styled text'], ['1', 'Raw field'], ['2', 'Field + contours']], () => String(settings.viewMode) as '0' | '1' | '2', (v) => {
      settings.viewMode = Number(v);
    });
    for (const m of METHODS) {
      const label = document.createElement('label');
      label.className = 'chk';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = m.enabled;
      cb.addEventListener('change', () => {
        m.enabled = cb.checked;
        instancesDirty = true;
      });
      label.append(cb, document.createTextNode(`Row: ${m.label}`));
      sec.appendChild(label);
    }
    slider(sec, 'scale', 'Zoom', 0.05, 32, 0.05);
    slider(sec, 'wave', 'Wave anim', 0, 2, 0.05);
    color(sec, 'background', 'Background');
  }

  // Style
  {
    const sec = section('Style (atlas px)');
    const toggle = (key: 'showFill' | 'showOutline' | 'showGlow' | 'showShadow', text: string) => {
      const label = document.createElement('label');
      label.className = 'chk';
      label.style.marginTop = '4px';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = settings[key];
      cb.addEventListener('change', () => {
        settings[key] = cb.checked;
      });
      const b = document.createElement('b');
      b.textContent = text;
      label.append(cb, b);
      sec.appendChild(label);
    };
    toggle('showFill', 'Fill');
    color(sec, 'fillColor', 'Fill col');
    slider(sec, 'weight', 'Weight', -4, 4, 0.1);
    toggle('showOutline', 'Outline');
    slider(sec, 'outlineWidth', 'Width', 0, 12, 0.1);
    color(sec, 'outlineColor', 'Outline col');
    toggle('showGlow', 'Glow');
    slider(sec, 'glowRadius', 'Radius', 0, 16, 0.1);
    color(sec, 'glowColor', 'Glow col', 'glowAlpha');
    toggle('showShadow', 'Shadow');
    slider(sec, 'shadowX', 'Shadow X', -8, 8, 0.1);
    slider(sec, 'shadowY', 'Shadow Y', -8, 8, 0.1);
    slider(sec, 'shadowSoftness', 'Shadow soft', 0, 8, 0.1);
    color(sec, 'shadowColor', 'Shadow col', 'shadowAlpha');
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = 'Outline + glow + shadow must fit inside the spread: the field is clamped beyond it. '
      + 'With Fill off, outline and glow are drawn hollow so each effect can be seen on its own.';
    sec.appendChild(note);
  }

  // Bake
  {
    const sec = section('Bake');
    const bake = { name: 'cutepixel', method: 'stroke-sdf-square' as GlyphAtlasMethod };
    const r = rowEl(sec, 'Name');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = bake.name;
    nameInput.addEventListener('input', () => {
      bake.name = nameInput.value.trim();
    });
    r.appendChild(nameInput);
    select(sec, 'Method', METHODS.map((m) => [m.id, m.label] as [GlyphAtlasMethod, string]), () => bake.method, (v) => {
      bake.method = v;
    });
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = 'Bake to public/fonts/baked';
    const result = document.createElement('div');
    result.className = 'note';
    result.style.userSelect = 'text';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      result.textContent = 'Baking...';
      try {
        const path = await bakeAtlas({
          name: bake.name,
          fontFamily: settings.fontFamily,
          fontWeight: settings.fontWeight,
          fontPx: settings.fontPx,
          spread: settings.spread,
          strokeStep: settings.strokeStep,
          method: bake.method,
        });
        result.textContent = `Saved ${path}`;
      } catch (err) {
        result.textContent = `Bake failed: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        btn.disabled = false;
      }
    });
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = 'Uses the current font, raster px, spread and ring step, with the default character set.';
    sec.append(btn, note, result);
  }

  // Stats
  const statsEl = document.createElement('div');
  statsEl.className = 'stats';
  section('Stats').appendChild(statsEl);
  function updateStats(): void {
    if (!layout) return;
    const quads = draws.reduce((s, d) => s + d.count, 0);
    statsEl.textContent = [
      `font        ${layout.font}`,
      `atlas       ${layout.width}×${layout.height} r8unorm`,
      `line height ${layout.lineHeight}px`,
      `quads       ${quads} in ${draws.length} draw call(s)`,
      ...METHODS.map((m) => `${m.id.padEnd(11)} ${m.atlas ? m.atlas.buildMs.toFixed(1) : '-'} ms`),
    ].join('\n');
  }

  // ---- Atlas viewer strip (shows the generated Canvas 2D atlas itself, 1:1 texels) -------------
  const atlasStrip = document.getElementById('atlas-strip')!;
  const atlasBar = document.getElementById('atlas-bar')!;
  const atlasCanvas = document.getElementById('atlas-canvas') as HTMLCanvasElement;
  const atlasView = { method: 'stroke-sdf' as GlyphAtlasMethod, zoom: 1, cells: false };
  const atlasButtons = new Map<string, HTMLButtonElement>();
  const atlasInfo = document.createElement('span');
  atlasInfo.className = 'info';

  function barButton(key: string, text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = text;
    b.addEventListener('click', onClick);
    atlasButtons.set(key, b);
    atlasBar.appendChild(b);
    return b;
  }
  {
    const title = document.createElement('span');
    title.className = 'sec-title';
    title.textContent = 'Atlas';
    atlasBar.appendChild(title);
    for (const m of METHODS) {
      barButton(`m:${m.id}`, m.id, () => {
        atlasView.method = m.id;
        refreshAtlasView();
      });
    }
    for (const z of [1, 2, 4]) {
      barButton(`z:${z}`, `${z}×`, () => {
        atlasView.zoom = z;
        refreshAtlasView();
      });
    }
    barButton('cells', 'Cells', () => {
      atlasView.cells = !atlasView.cells;
      refreshAtlasView();
    });
    barButton('hide', 'Hide', () => {
      atlasStrip.classList.toggle('collapsed');
      refreshAtlasView();
    });
    atlasBar.appendChild(atlasInfo);
  }

  function refreshAtlasView(): void {
    for (const [key, b] of atlasButtons) {
      b.classList.toggle('active',
        key === `m:${atlasView.method}` || key === `z:${atlasView.zoom}` || (key === 'cells' && atlasView.cells));
    }
    atlasButtons.get('hide')!.textContent = atlasStrip.classList.contains('collapsed') ? 'Show' : 'Hide';
    const atlas = METHODS.find((m) => m.id === atlasView.method)?.atlas;
    if (!atlas) return;
    const { width, height } = atlas.layout;
    const z = atlasView.zoom;
    atlasCanvas.width = width * z;
    atlasCanvas.height = height * z;
    const ctx = atlasCanvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(atlas.canvas, 0, 0, width * z, height * z);
    if (atlasView.cells) {
      ctx.strokeStyle = 'rgba(255, 80, 60, 0.6)';
      ctx.lineWidth = 1;
      for (const g of atlas.layout.glyphs.values()) {
        if (g.w > 0) ctx.strokeRect(g.x * z + 0.5, g.y * z + 0.5, g.w * z - 1, g.h * z - 1);
      }
    }
    atlasInfo.textContent = `${atlas.method} · ${width}×${height} · ${atlas.buildMs.toFixed(1)} ms`;
  }

  function reportFailure(title: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[TextLab] ${title}:`, err);
    statusEl.textContent = `${title}: ${msg}`;
    if (__DEBUG__) reportError(title, msg);
  }

  // ---- Frame loop ---------------------------------------------------------------------------
  function hexToRgba(hex: string, alpha = 1): [number, number, number, number] {
    const v = parseInt(hex.slice(1), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, alpha];
  }

  const t0 = performance.now();
  function frame(): void {
    resizeCanvasToDisplay(canvas);
    if (layout && instancesDirty) rebuildInstances();

    const s = settings;
    const ratio = dpr();
    const u = uniformData;
    u.set([canvas.width, canvas.height, layout?.width ?? 1, layout?.height ?? 1], 0);
    // Disabled effects: zero alpha, and outline / glow geometry collapses so the next layer starts at the edge
    u.set(hexToRgba(s.fillColor, s.showFill ? 1 : 0), 4);
    u.set(hexToRgba(s.outlineColor, s.showOutline ? 1 : 0), 8);
    u.set(hexToRgba(s.glowColor, s.showGlow ? s.glowAlpha : 0), 12);
    u.set(hexToRgba(s.shadowColor, s.showShadow ? s.shadowAlpha : 0), 16);
    u.set([
      s.spread, s.weight, s.showOutline ? s.outlineWidth : 0, s.showGlow ? s.glowRadius : 0,
      s.shadowX, s.shadowY, s.shadowSoftness, (performance.now() - t0) / 1000,
      s.display === 'atlas' ? 0 : s.wave, s.viewMode, s.scale * ratio, s.showFill ? 0 : 1,
      panX * ratio, panY * ratio, 0, 0,
    ], 20);
    device.queue.writeBuffer(uniformBuffer, 0, uniformData);

    const bg = hexToRgba(s.background);
    const encoder = device.createCommandEncoder({ label: 'text-lab' });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: gpu.context.getCurrentTexture().createView(),
        clearValue: { r: bg[0], g: bg[1], b: bg[2], a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    if (instanceBuffer && draws.length > 0) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group0);
      pass.setVertexBuffer(0, instanceBuffer);
      for (const d of draws) {
        if (!d.row.bindGroup || d.count === 0) continue;
        pass.setBindGroup(1, d.row.bindGroup);
        pass.draw(6, d.count, 0, d.first);
      }
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  await loadBundledFonts();
  await rebuildAtlases();
  requestAnimationFrame(frame);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('[TextLab]', err);
  const status = document.getElementById('status');
  if (status) status.textContent = msg;
  if (__DEBUG__) reportError('Text Lab', msg);
});
