// Glyph atlas generation from Canvas 2D text rendering.
//
// Glyphs are rasterized with the browser's own font engine (`fillText` / `strokeText`) into an
// OffscreenCanvas, encoded as a single-channel distance-like field and uploaded to an `r8unorm`
// texture that any WebGPU pipeline can sample.
//
// Encodings (value stored per texel, 0.5 = glyph edge, > 0.5 = inside):
//   - 'stroke-sdf': exact-ish Euclidean SDF built only with Canvas 2D. A stroke of width 2d with
//                   round joins/caps covers exactly the points within distance d of the outline,
//                   so stacking rings of increasing width with `lighten` / `darken` compositing
//                   leaves each texel with the value of its true distance to the edge.
//   - 'stroke-sdf-square': same rings with MITER joins. For fonts made only of horizontal and vertical
//                   edges (pixel fonts) a mitered stroke of width 2d covers exactly the points within
//                   Chebyshev distance d (max(|dx|, |dy|)), so offsets keep square corners. Wrong for
//                   fonts with curves or diagonals (miters overshoot there).
//   - 'chebyshev-sdf': reference square-metric SDF: coverage raster + separable Chebyshev distance
//                   transform (row sweeps, then a vertical min-max pass).
//   - 'edt-sdf':    reference SDF: coverage raster + Felzenszwalb exact Euclidean distance transform.
//   - 'blur':       Gaussian-blurred coverage (`ctx.filter = blur()`): NOT a distance field,
//                   kept to compare how it distorts corners and thin strokes.
//   - 'bitmap':     plain antialiased coverage (for pixel fonts / nearest sampling).

export type GlyphAtlasMethod = 'stroke-sdf' | 'stroke-sdf-square' | 'chebyshev-sdf' | 'edt-sdf' | 'blur' | 'bitmap';

export interface GlyphLayoutOptions {
  /** Characters to include (duplicates are ignored). */
  chars: string;
  fontFamily: string;
  /** CSS font-weight, e.g. 'normal', 'bold', '600'. */
  fontWeight?: string;
  /** Raster size in atlas pixels. */
  fontPx: number;
  /** Maximum encoded distance in atlas pixels (also the padding around every glyph). */
  spread: number;
  /** Atlas width in pixels (default 1024). */
  maxWidth?: number;
}

export interface GlyphInfo {
  char: string;
  /** Cell rectangle in atlas pixels (w = h = 0 for blank glyphs such as space). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Cell top-left relative to the pen position on the baseline. */
  offsetX: number;
  offsetY: number;
  /** Horizontal pen advance in atlas pixels. */
  advance: number;
}

export interface GlyphLayout {
  font: string;
  fontPx: number;
  spread: number;
  width: number;
  height: number;
  ascent: number;
  descent: number;
  lineHeight: number;
  glyphs: Map<string, GlyphInfo>;
}

export interface GlyphAtlas {
  layout: GlyphLayout;
  method: GlyphAtlasMethod;
  canvas: OffscreenCanvas;
  buildMs: number;
}

export const DEFAULT_GLYPH_CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~' +
  'áéíóúÁÉÍÓÚñÑüÜ¿¡çÇ€…·';

function cssFont(opts: GlyphLayoutOptions): string {
  const family = /[\s,'"]/.test(opts.fontFamily) && !/["',]/.test(opts.fontFamily)
    ? `"${opts.fontFamily}"`
    : opts.fontFamily;
  return `${opts.fontWeight ?? 'normal'} ${opts.fontPx}px ${family}`;
}

/** Waits until the font is available to Canvas 2D (otherwise fillText silently uses a fallback). */
export async function ensureFontLoaded(opts: GlyphLayoutOptions): Promise<boolean> {
  const font = cssFont(opts);
  try {
    await document.fonts.load(font, opts.chars);
    return document.fonts.check(font, opts.chars);
  } catch {
    return false;
  }
}

/** Measures every glyph and shelf-packs the cells into an atlas. Depends only on font and spread. */
export function layoutGlyphs(opts: GlyphLayoutOptions): GlyphLayout {
  const font = cssFont(opts);
  const maxWidth = opts.maxWidth ?? 1024;
  const pad = Math.ceil(opts.spread) + 1;
  const ctx = new OffscreenCanvas(1, 1).getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  const ref = ctx.measureText('Hg');
  const ascent = Math.ceil(ref.fontBoundingBoxAscent || opts.fontPx * 0.8);
  const descent = Math.ceil(ref.fontBoundingBoxDescent || opts.fontPx * 0.25);

  const glyphs = new Map<string, GlyphInfo>();
  let penX = 0;
  let penY = 0;
  let rowH = 0;
  for (const char of new Set(Array.from(opts.chars))) {
    if (char === '\n' || char === '\r' || char === '\t') continue;
    const m = ctx.measureText(char);
    const left = Math.ceil(m.actualBoundingBoxLeft);
    const right = Math.ceil(m.actualBoundingBoxRight);
    const asc = Math.ceil(m.actualBoundingBoxAscent);
    const desc = Math.ceil(m.actualBoundingBoxDescent);
    const inkW = left + right;
    const inkH = asc + desc;
    if (inkW <= 0 || inkH <= 0) {
      glyphs.set(char, { char, x: 0, y: 0, w: 0, h: 0, offsetX: 0, offsetY: 0, advance: m.width });
      continue;
    }
    const w = inkW + pad * 2;
    const h = inkH + pad * 2;
    if (penX + w > maxWidth) {
      penX = 0;
      penY += rowH;
      rowH = 0;
    }
    glyphs.set(char, { char, x: penX, y: penY, w, h, offsetX: -left - pad, offsetY: -asc - pad, advance: m.width });
    penX += w;
    rowH = Math.max(rowH, h);
  }

  return {
    font,
    fontPx: opts.fontPx,
    spread: opts.spread,
    width: maxWidth,
    height: Math.max(1, penY + rowH),
    ascent,
    descent,
    lineHeight: ascent + descent,
    glyphs,
  };
}

function prepareCtx(canvas: OffscreenCanvas, layout: GlyphLayout, background: string, readBack = false): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: readBack });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = layout.font;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round'; // Euclidean rings: miter joins would overshoot the true distance at sharp corners
  ctx.lineCap = 'round';
  ctx.miterLimit = 10; // Only used by square rings: 90° corners need a miter ratio of sqrt(2)
  return ctx;
}

/** Calls `draw` once per inked glyph with its pen position inside the atlas. */
function forEachGlyph(layout: GlyphLayout, draw: (char: string, penX: number, penY: number) => void): void {
  for (const g of layout.glyphs.values()) {
    if (g.w === 0) continue;
    draw(g.char, g.x - g.offsetX, g.y - g.offsetY);
  }
}

function gray(v: number): string {
  const c = Math.round(Math.min(1, Math.max(0, v)) * 255);
  return `rgb(${c},${c},${c})`;
}

/** Distance field from Canvas 2D strokes only (see file header). `square` = miter joins (Chebyshev metric). */
function renderStrokeSdf(layout: GlyphLayout, step: number, square: boolean): OffscreenCanvas {
  const { width, height, spread } = layout;
  const value = (signedDist: number) => 0.5 + signedDist / (2 * spread);
  // Descending ring order lets the antialiased ring borders interpolate between steps.
  const rings: number[] = [];
  for (let d = spread; d > 1e-4; d -= step) rings.push(d);

  // Outside: start at 0 (far), keep the MAX ring value covering each texel, then cut the glyph interior.
  const outer = new OffscreenCanvas(width, height);
  const octx = prepareCtx(outer, layout, '#000');
  octx.globalCompositeOperation = 'lighten';
  if (square) octx.lineJoin = 'miter';
  for (const d of rings) {
    octx.strokeStyle = gray(value(-d));
    octx.lineWidth = d * 2;
    forEachGlyph(layout, (c, x, y) => octx.strokeText(c, x, y));
  }
  octx.globalCompositeOperation = 'destination-out';
  octx.fillStyle = '#fff';
  forEachGlyph(layout, (c, x, y) => octx.fillText(c, x, y));

  // Inside: start at 1 (deep inside), keep the MIN ring value covering each texel.
  const result = new OffscreenCanvas(width, height);
  const ictx = prepareCtx(result, layout, '#fff');
  ictx.globalCompositeOperation = 'darken';
  if (square) ictx.lineJoin = 'miter';
  for (const d of rings) {
    ictx.strokeStyle = gray(value(d));
    ictx.lineWidth = d * 2;
    forEachGlyph(layout, (c, x, y) => ictx.strokeText(c, x, y));
  }

  // Outer layer on top: its antialiased hole blends both halves around the 0.5 edge.
  ictx.globalCompositeOperation = 'source-over';
  ictx.drawImage(outer, 0, 0);
  return result;
}

function renderCoverage(layout: GlyphLayout, blurSigma = 0, readBack = false): OffscreenCanvas {
  const canvas = new OffscreenCanvas(layout.width, layout.height);
  const ctx = prepareCtx(canvas, layout, '#000', readBack);
  if (blurSigma > 0) ctx.filter = `blur(${blurSigma}px)`;
  ctx.fillStyle = '#fff';
  forEachGlyph(layout, (c, x, y) => ctx.fillText(c, x, y));
  return canvas;
}

const INF = 1e20;

/** 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, lower envelope of parabolas). */
function edt1d(grid: Float64Array, offset: number, stride: number, length: number,
  f: Float64Array, v: Uint16Array, z: Float64Array): void {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset];
  let k = 0;
  for (let q = 1; q < length; q++) {
    f[q] = grid[offset + q * stride];
    let s = 0;
    // Pop parabolas hidden by the new one. Never pops k = 0 because z[0] = -INF.
    for (;;) {
      const r = v[k];
      s = (f[q] - f[r] + q * q - r * r) / (2 * (q - r));
      if (s > z[k]) break;
      k--;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < length; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    grid[offset + q * stride] = f[r] + (q - r) * (q - r);
  }
}

function edt2d(grid: Float64Array, width: number, height: number): void {
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const v = new Uint16Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < width; x++) edt1d(grid, x, width, height, f, v, z);
  for (let y = 0; y < height; y++) edt1d(grid, y * width, 1, width, f, v, z);
}

/** Reference SDF: antialiased coverage -> exact Euclidean distance transform (sub-pixel edge from coverage). */
function renderEdtSdf(layout: GlyphLayout): OffscreenCanvas {
  const { width, height, spread } = layout;
  const canvas = renderCoverage(layout, 0, true);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, width, height);
  const data = img.data;
  const size = width * height;
  const outer = new Float64Array(size); // squared distance to the nearest inside texel
  const inner = new Float64Array(size); // squared distance to the nearest outside texel
  for (let i = 0; i < size; i++) {
    const a = data[i * 4] / 255;
    if (a >= 1) {
      outer[i] = 0;
      inner[i] = INF;
    } else if (a <= 0) {
      outer[i] = INF;
      inner[i] = 0;
    } else {
      const d = 0.5 - a; // sub-pixel edge offset estimated from coverage
      outer[i] = d > 0 ? d * d : 0;
      inner[i] = d < 0 ? d * d : 0;
    }
  }
  edt2d(outer, width, height);
  edt2d(inner, width, height);
  for (let i = 0; i < size; i++) {
    const signedDist = Math.sqrt(inner[i]) - Math.sqrt(outer[i]); // positive inside
    const c = Math.round(Math.min(1, Math.max(0, 0.5 + signedDist / (2 * spread))) * 255);
    data[i * 4] = c;
    data[i * 4 + 1] = c;
    data[i * 4 + 2] = c;
    data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Chebyshev distance (in texels, capped at `maxD`) from every texel to the nearest texel with seed = 1.
 * Separable: per-row distance with two linear sweeps, then per column d = min over k of max(k, rowDist(y ± k)),
 * with an early exit once k reaches the best distance found.
 */
function chebyshevTransform(seed: Uint8Array, width: number, height: number, maxD: number): Float32Array {
  const rowDist = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let d = maxD;
    for (let x = 0; x < width; x++) {
      d = seed[row + x] ? 0 : Math.min(maxD, d + 1);
      rowDist[row + x] = d;
    }
    d = maxD;
    for (let x = width - 1; x >= 0; x--) {
      d = seed[row + x] ? 0 : Math.min(maxD, d + 1);
      if (d < rowDist[row + x]) rowDist[row + x] = d;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = rowDist[y * width + x];
      for (let k = 1; k < best; k++) {
        if (y - k >= 0) best = Math.min(best, Math.max(k, rowDist[(y - k) * width + x]));
        if (y + k < height) best = Math.min(best, Math.max(k, rowDist[(y + k) * width + x]));
      }
      out[y * width + x] = best;
    }
  }
  return out;
}

/** Reference square-metric SDF: coverage raster -> separable Chebyshev distance transform. */
function renderChebyshevSdf(layout: GlyphLayout): OffscreenCanvas {
  const { width, height, spread } = layout;
  const canvas = renderCoverage(layout, 0, true);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, width, height);
  const data = img.data;
  const size = width * height;
  const inside = new Uint8Array(size);
  const outside = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const isIn = data[i * 4] >= 128 ? 1 : 0;
    inside[i] = isIn;
    outside[i] = 1 - isIn;
  }
  const maxD = Math.ceil(spread) + 2;
  const toInside = chebyshevTransform(inside, width, height, maxD);
  const toOutside = chebyshevTransform(outside, width, height, maxD);
  for (let i = 0; i < size; i++) {
    const a = data[i * 4] / 255;
    let signedDist: number;
    if (inside[i]) {
      // Texel centres sit 0.5 texel from the edge between them; edge texels use their coverage instead
      signedDist = toOutside[i] > 1 ? toOutside[i] - 0.5 : a - 0.5;
    } else {
      signedDist = toInside[i] > 1 ? 0.5 - toInside[i] : a - 0.5;
    }
    const c = Math.round(Math.min(1, Math.max(0, 0.5 + signedDist / (2 * spread))) * 255);
    data[i * 4] = c;
    data[i * 4 + 1] = c;
    data[i * 4 + 2] = c;
    data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Rasterizes `layout` with the given encoding. `strokeStep` (atlas px between rings) only affects the stroke methods. */
export function renderGlyphAtlas(layout: GlyphLayout, method: GlyphAtlasMethod, strokeStep = 0.5): GlyphAtlas {
  const t0 = performance.now();
  let canvas: OffscreenCanvas;
  switch (method) {
    case 'stroke-sdf': canvas = renderStrokeSdf(layout, Math.max(0.05, strokeStep), false); break;
    case 'stroke-sdf-square': canvas = renderStrokeSdf(layout, Math.max(0.05, strokeStep), true); break;
    case 'chebyshev-sdf': canvas = renderChebyshevSdf(layout); break;
    case 'edt-sdf': canvas = renderEdtSdf(layout); break;
    case 'blur': canvas = renderCoverage(layout, layout.spread / 2); break;
    case 'bitmap': canvas = renderCoverage(layout); break;
  }
  return { layout, method, canvas, buildMs: performance.now() - t0 };
}

/** Uploads an atlas into a single-channel `r8unorm` texture ready for sampling in any pipeline. */
export function createGlyphAtlasTexture(device: GPUDevice, atlas: GlyphAtlas, label = `glyph-atlas:${atlas.method}`): GPUTexture {
  const { width, height } = atlas.layout;
  const texture = device.createTexture({
    label,
    size: [width, height],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: atlas.canvas }, { texture }, [width, height]);
  return texture;
}

// ---- Baked atlases ---------------------------------------------------------------------------
// A baked atlas is a grayscale PNG (field in the red channel) plus a JSON file with the layout, so the
// game loads it like any other texture instead of rasterizing glyphs at startup.

export interface BakedGlyphAtlasMeta {
  version: 1;
  font: string;
  method: GlyphAtlasMethod;
  fontPx: number;
  spread: number;
  width: number;
  height: number;
  ascent: number;
  descent: number;
  lineHeight: number;
  /** char -> [x, y, w, h, offsetX, offsetY, advance] in atlas px */
  glyphs: Record<string, [number, number, number, number, number, number, number]>;
}

export function serializeGlyphAtlas(atlas: GlyphAtlas): BakedGlyphAtlasMeta {
  const L = atlas.layout;
  const glyphs: BakedGlyphAtlasMeta['glyphs'] = {};
  const r = (v: number) => Math.round(v * 1000) / 1000;
  for (const g of L.glyphs.values()) glyphs[g.char] = [g.x, g.y, g.w, g.h, g.offsetX, g.offsetY, r(g.advance)];
  return {
    version: 1,
    font: L.font,
    method: atlas.method,
    fontPx: L.fontPx,
    spread: L.spread,
    width: L.width,
    height: L.height,
    ascent: L.ascent,
    descent: L.descent,
    lineHeight: L.lineHeight,
    glyphs,
  };
}

export interface LoadedGlyphAtlas {
  layout: GlyphLayout;
  method: GlyphAtlasMethod;
  texture: GPUTexture;
}

/** Loads `<baseUrl>.json` + `<baseUrl>.png` (as written by the Text Lab "Bake" button) into an r8unorm texture. */
export async function loadBakedGlyphAtlas(device: GPUDevice, baseUrl: string): Promise<LoadedGlyphAtlas> {
  const [metaResp, pngResp] = await Promise.all([fetch(`${baseUrl}.json`), fetch(`${baseUrl}.png`)]);
  if (!metaResp.ok) throw new Error(`Failed to fetch glyph atlas "${baseUrl}.json" (HTTP ${metaResp.status}).`);
  if (!pngResp.ok) throw new Error(`Failed to fetch glyph atlas "${baseUrl}.png" (HTTP ${pngResp.status}).`);
  const meta = (await metaResp.json()) as BakedGlyphAtlasMeta;
  if (meta.version !== 1) throw new Error(`Unsupported glyph atlas version ${String(meta.version)} in "${baseUrl}.json".`);
  const bitmap = await createImageBitmap(await pngResp.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

  const glyphs = new Map<string, GlyphInfo>();
  for (const [char, [x, y, w, h, offsetX, offsetY, advance]] of Object.entries(meta.glyphs)) {
    glyphs.set(char, { char, x, y, w, h, offsetX, offsetY, advance });
  }
  const layout: GlyphLayout = {
    font: meta.font,
    fontPx: meta.fontPx,
    spread: meta.spread,
    width: meta.width,
    height: meta.height,
    ascent: meta.ascent,
    descent: meta.descent,
    lineHeight: meta.lineHeight,
    glyphs,
  };

  const texture = device.createTexture({
    label: `glyph-atlas:${baseUrl.split('/').pop()}`,
    size: [bitmap.width, bitmap.height],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [bitmap.width, bitmap.height]);
  bitmap.close();
  return { layout, method: meta.method, texture };
}
