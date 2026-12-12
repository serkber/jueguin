// Screen-space text renderer: baked glyph distance-field atlas + one instanced quad per glyph (src/text_ui.wgsl).
// Callers lay text out with `shape()`, then push one `GlyphInstance` per glyph each frame with its own
// transform, colour and effect values, so every glyph can be animated independently.
import { loadBakedGlyphAtlas, type GlyphInfo, type GlyphLayout } from './glyphAtlas';
import { preprocessWgsl } from './wgslPreprocessor';
import textUiShader from './text_ui.wgsl?raw';

export interface ShapedGlyph {
  char: string;
  glyph: GlyphInfo;
  /** Cell top-left in layout px (atlas px units), relative to the text block's top-left. */
  x: number;
  y: number;
  /** Index among the inked glyphs of the block (useful to stagger animations). */
  index: number;
  /** 0-based line index within the shaped text block. */
  line: number;
  /** 0-based inked-glyph column index within its line. */
  col: number;
  /** Total inked glyphs on this glyph's line. */
  lineCols: number;
}

export interface ShapedText {
  glyphs: ShapedGlyph[];
  width: number;
  height: number;
}

export interface ShapeOptions {
  letterSpacing?: number; // extra layout px between glyphs
  lineSpacing?: number;   // extra layout px between lines
  align?: 'left' | 'center' | 'right';
}

export interface GlyphInstance {
  offsetX?: number;  // layout px
  offsetY?: number;  // layout px
  scale?: number;    // uniform scale around the cell centre
  scaleX?: number;   // optional per-axis scale multiplier (multiplied with `scale`)
  scaleY?: number;   // optional per-axis scale multiplier (multiplied with `scale`)
  rotation?: number; // radians
  alpha?: number;
  weight?: number;   // atlas px, > 0 = bolder
  blur?: number;     // atlas px of extra edge softness
  dissolve?: number; // 0 = intact, 1 = fully dissolved
  // Optional per-glyph style overrides (when omitted, falls back to the uniform TextStyle)
  fillColor?: [number, number, number, number];
  outlineColor?: [number, number, number, number];
  glowColor?: [number, number, number, number];
  shadowColor?: [number, number, number, number];
  outlineWidth?: number;
  glowRadius?: number;
  shadowOffset?: [number, number];
  shadowSoftness?: number;
  dissolveCell?: number;
}

export interface TextStyle {
  fillColor: [number, number, number, number];
  outlineColor: [number, number, number, number];
  glowColor: [number, number, number, number];
  shadowColor: [number, number, number, number];
  outlineWidth: number;   // atlas px
  glowRadius: number;     // atlas px
  shadowOffset: [number, number]; // atlas px
  shadowSoftness: number; // atlas px
  dissolveCell: number;   // atlas px
}

const UNIFORM_FLOATS = 32; // 128 B, must match TextUniforms in text_ui.wgsl
const INSTANCE_FLOATS = 40; // 10 x vec4f = 160 B, must match GlyphGpu in text_ui.wgsl

interface DrawSlot {
  uniformBuffer: GPUBuffer;
  instanceBuffer: GPUBuffer;
  capacity: number;
  bindGroup: GPUBindGroup;
}

export class TextRenderer {
  readonly layout: GlyphLayout;
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly textureView: GPUTextureView;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private readonly slots: DrawSlot[] = [];
  private activeEncoder: GPUCommandEncoder | null = null;
  private slotCursor = 0;
  private instanceData = new Float32Array(INSTANCE_FLOATS * 64);
  private count = 0;

  static async create(device: GPUDevice, format: GPUTextureFormat, atlasBaseUrl: string): Promise<TextRenderer> {
    const atlas = await loadBakedGlyphAtlas(device, atlasBaseUrl);
    return new TextRenderer(device, format, atlas.layout, atlas.texture);
  }

  private constructor(device: GPUDevice, format: GPUTextureFormat, layout: GlyphLayout, texture: GPUTexture) {
    this.device = device;
    this.layout = layout;
    const module = device.createShaderModule({ label: 'text_ui.wgsl', code: preprocessWgsl(textUiShader) });
    this.pipeline = device.createRenderPipeline({
      label: 'text-ui',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs_main',
      },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.textureView = texture.createView();
  }

  /** Returns an isolated buffer slot for this draw call so multiple `render()` calls per frame never overwrite each other. */
  private acquireSlot(encoder: GPUCommandEncoder, minGlyphs: number): DrawSlot {
    if (encoder !== this.activeEncoder) {
      this.activeEncoder = encoder;
      this.slotCursor = 0;
    }
    const idx = this.slotCursor++;
    const cap = Math.max(64, minGlyphs);
    const existing = this.slots[idx];
    if (existing && existing.capacity >= minGlyphs) {
      return existing;
    }
    const uniformBuffer = existing?.uniformBuffer ?? this.device.createBuffer({
      label: `text-ui-uniforms-${idx}`,
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    existing?.instanceBuffer.destroy();
    const instanceBuffer = this.device.createBuffer({
      label: `text-ui-instances-${idx}`,
      size: cap * INSTANCE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = this.device.createBindGroup({
      label: `text-ui-bg-${idx}`,
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.textureView },
        { binding: 3, resource: { buffer: instanceBuffer } },
      ],
    });
    const slot: DrawSlot = { uniformBuffer, instanceBuffer, capacity: cap, bindGroup };
    this.slots[idx] = slot;
    return slot;
  }

  /**
   * Word-wraps `text` into `\n`-separated lines so no line exceeds `maxLayoutWidth` (in font atlas layout px).
   * Respects explicit `\n` line breaks and breaks overlong words cleanly by character if needed.
   */
  wrapText(text: string, maxLayoutWidth: number, letterSpacing = 0): string {
    if (maxLayoutWidth <= 0 || !text) return text;
    const L = this.layout;
    const measure = (s: string): number => {
      let w = 0;
      let i = 0;
      for (const ch of s) {
        const g = L.glyphs.get(ch) ?? L.glyphs.get('?');
        if (!g) continue;
        if (i > 0) w += letterSpacing;
        w += g.advance;
        i++;
      }
      return w;
    };

    const outLines: string[] = [];
    for (const rawLine of text.split('\n')) {
      const words = rawLine.split(' ');
      let current = '';
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (!current || measure(candidate) <= maxLayoutWidth) {
          if (measure(candidate) <= maxLayoutWidth) {
            current = candidate;
            continue;
          }
          // Single word wider than maxLayoutWidth: split character by character
          let chunk = '';
          for (const ch of candidate) {
            const next = chunk + ch;
            if (chunk && measure(next) > maxLayoutWidth) {
              outLines.push(chunk);
              chunk = ch;
            } else {
              chunk = next;
            }
          }
          current = chunk;
        } else {
          outLines.push(current);
          current = word;
        }
      }
      outLines.push(current);
    }
    return outLines.join('\n');
  }

  /**
   * Lays out `text` (with `\n` line breaks) in layout px. Unknown characters fall back to '?'.
   * Letter / line spacing are extra layout px; `align` places each line inside the block's width.
   */
  shape(text: string, opts: ShapeOptions = {}): ShapedText {
    const L = this.layout;
    const letterSpacing = opts.letterSpacing ?? 0;
    const lineStep = L.lineHeight + (opts.lineSpacing ?? 0);
    const glyphs: ShapedGlyph[] = [];
    const lines: { start: number; width: number }[] = [];
    let lineStart = 0;
    let lineWidth = 0;
    let lineIdx = 0;
    let colIdx = 0;
    let penX = 0;
    let baseline = L.ascent;
    for (const char of text) {
      if (char === '\n') {
        lines.push({ start: lineStart, width: lineWidth });
        lineStart = glyphs.length;
        lineWidth = 0;
        lineIdx++;
        colIdx = 0;
        penX = 0;
        baseline += lineStep;
        continue;
      }
      const glyph = L.glyphs.get(char) ?? L.glyphs.get('?');
      if (!glyph) continue;
      if (glyph.w > 0) {
        glyphs.push({
          char,
          glyph,
          x: penX + glyph.offsetX,
          y: baseline + glyph.offsetY,
          index: glyphs.length,
          line: lineIdx,
          col: colIdx++,
          lineCols: 0,
        });
      }
      penX += glyph.advance;
      lineWidth = penX;
      penX += letterSpacing;
    }
    lines.push({ start: lineStart, width: lineWidth });
    const width = Math.max(0, ...lines.map((l) => l.width));
    const align = opts.align ?? 'left';
    lines.forEach((line, i) => {
      const end = i + 1 < lines.length ? lines[i + 1].start : glyphs.length;
      const cols = end - line.start;
      const shift = align === 'left' ? 0 : (width - line.width) * (align === 'center' ? 0.5 : 1);
      for (let g = line.start; g < end; g++) {
        glyphs[g].lineCols = cols;
        glyphs[g].x += shift;
      }
    });
    return { glyphs, width, height: baseline + L.descent };
  }

  /** Clears the glyphs queued for this frame. */
  begin(): void {
    this.count = 0;
  }

  /** Queues one glyph (positions relative to the block drawn by the next `render`). */
  push(g: ShapedGlyph, inst: GlyphInstance = {}): void {
    const needed = (this.count + 1) * INSTANCE_FLOATS;
    if (this.instanceData.length < needed) {
      const grown = new Float32Array(this.instanceData.length * 2);
      grown.set(this.instanceData);
      this.instanceData = grown;
    }
    const { glyph } = g;
    const s = inst.scale ?? 1;
    const sx = s * (inst.scaleX ?? 1);
    const sy = s * (inst.scaleY ?? 1);
    const base = this.count * INSTANCE_FLOATS;
    const d = this.instanceData;

    // [0..3] rect, [4..7] uvRect
    d[base + 0] = g.x;
    d[base + 1] = g.y;
    d[base + 2] = glyph.w;
    d[base + 3] = glyph.h;
    d[base + 4] = glyph.x;
    d[base + 5] = glyph.y;
    d[base + 6] = glyph.x + glyph.w;
    d[base + 7] = glyph.y + glyph.h;

    // [8..11] xform, [12..15] rotFx
    d[base + 8] = inst.offsetX ?? 0;
    d[base + 9] = inst.offsetY ?? 0;
    d[base + 10] = sx;
    d[base + 11] = sy;
    d[base + 12] = inst.rotation ?? 0;
    d[base + 13] = inst.alpha ?? 1;
    d[base + 14] = inst.weight ?? 0;
    d[base + 15] = inst.blur ?? 0;

    // [16..31] optional per-glyph layer colours (alpha < 0 => use uniform TextStyle)
    const writeCol = (off: number, col?: [number, number, number, number]) => {
      if (col) {
        d[off] = col[0];
        d[off + 1] = col[1];
        d[off + 2] = col[2];
        d[off + 3] = col[3];
      } else {
        d[off] = 0;
        d[off + 1] = 0;
        d[off + 2] = 0;
        d[off + 3] = -1;
      }
    };
    writeCol(base + 16, inst.fillColor);
    writeCol(base + 20, inst.outlineColor);
    writeCol(base + 24, inst.glowColor);
    writeCol(base + 28, inst.shadowColor);

    // [32..35] layerParams (< 0 => use uniform TextStyle)
    d[base + 32] = inst.outlineWidth ?? -1;
    d[base + 33] = inst.glowRadius ?? -1;
    d[base + 34] = inst.shadowSoftness ?? -1;
    d[base + 35] = inst.dissolveCell ?? -1;

    // [36..39] shadowDis
    if (inst.shadowOffset) {
      d[base + 36] = inst.shadowOffset[0];
      d[base + 37] = inst.shadowOffset[1];
      d[base + 38] = 1;
    } else {
      d[base + 36] = 0;
      d[base + 37] = 0;
      d[base + 38] = 0;
    }
    d[base + 39] = inst.dissolve ?? 0;

    this.count++;
  }

  /**
   * Draws the queued glyphs on top of `view` (loadOp 'load', no depth) in a pass of its own.
   * `originX/Y` is the screen px position of layout (0, 0); `scale` is screen px per atlas px.
   */
  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number,
    originX: number, originY: number, scale: number, style: TextStyle): void {
    if (this.count === 0) return;
    const slot = this.acquireSlot(encoder, this.count);
    this.device.queue.writeBuffer(slot.instanceBuffer, 0, this.instanceData, 0, this.count * INSTANCE_FLOATS);

    const u = this.uniformData;
    u.set([screenW, screenH, this.layout.width, this.layout.height], 0);
    u.set(style.fillColor, 4);
    u.set(style.outlineColor, 8);
    u.set(style.glowColor, 12);
    u.set(style.shadowColor, 16);
    u.set([
      this.layout.spread, style.outlineWidth, style.glowRadius, style.shadowSoftness,
      style.shadowOffset[0], style.shadowOffset[1], style.dissolveCell, scale,
      originX, originY, 0, 0,
    ], 20);
    this.device.queue.writeBuffer(slot.uniformBuffer, 0, u);

    const pass = encoder.beginRenderPass({
      label: 'text-ui',
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, slot.bindGroup);
    pass.draw(6, this.count);
    pass.end();
  }
}
