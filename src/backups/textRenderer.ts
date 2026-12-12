// Screen-space text renderer: baked glyph distance-field atlas + one instanced quad per glyph (src/text_ui.wgsl).
// Callers lay text out with `shape()`, then push one `GlyphInstance` per glyph each frame with its own
// transform and effect values, so every glyph can be animated independently.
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
  scale?: number;    // around the cell centre
  rotation?: number; // radians
  alpha?: number;
  weight?: number;   // atlas px, > 0 = bolder
  blur?: number;     // atlas px of extra edge softness
  dissolve?: number; // 0 = intact, 1 = fully dissolved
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
const INSTANCE_FLOATS = 16; // rect(4) + uvRect(4) + xform(4) + fx(4)

export class TextRenderer {
  readonly layout: GlyphLayout;
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private instanceBuffer: GPUBuffer | null = null;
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
        buffers: [{
          arrayStride: INSTANCE_FLOATS * 4,
          stepMode: 'instance',
          attributes: [0, 1, 2, 3].map((i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' as const })),
        }],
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
    this.uniformBuffer = device.createBuffer({
      label: 'text-ui-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      label: 'text-ui',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
        { binding: 2, resource: texture.createView() },
      ],
    });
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
    let penX = 0;
    let baseline = L.ascent;
    for (const char of text) {
      if (char === '\n') {
        lines.push({ start: lineStart, width: lineWidth });
        lineStart = glyphs.length;
        lineWidth = 0;
        penX = 0;
        baseline += lineStep;
        continue;
      }
      const glyph = L.glyphs.get(char) ?? L.glyphs.get('?');
      if (!glyph) continue;
      if (glyph.w > 0) {
        glyphs.push({ char, glyph, x: penX + glyph.offsetX, y: baseline + glyph.offsetY, index: glyphs.length });
      }
      penX += glyph.advance;
      lineWidth = penX;
      penX += letterSpacing;
    }
    lines.push({ start: lineStart, width: lineWidth });
    const width = Math.max(0, ...lines.map((l) => l.width));
    const align = opts.align ?? 'left';
    if (align !== 'left') {
      lines.forEach((line, i) => {
        const end = i + 1 < lines.length ? lines[i + 1].start : glyphs.length;
        const shift = (width - line.width) * (align === 'center' ? 0.5 : 1);
        for (let g = line.start; g < end; g++) glyphs[g].x += shift;
      });
    }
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
    this.instanceData.set([
      g.x, g.y, glyph.w, glyph.h,
      glyph.x, glyph.y, glyph.x + glyph.w, glyph.y + glyph.h,
      inst.offsetX ?? 0, inst.offsetY ?? 0, inst.scale ?? 1, inst.rotation ?? 0,
      inst.alpha ?? 1, inst.weight ?? 0, inst.blur ?? 0, inst.dissolve ?? 0,
    ], this.count * INSTANCE_FLOATS);
    this.count++;
  }

  /**
   * Draws the queued glyphs on top of `view` (loadOp 'load', no depth) in a pass of its own.
   * `originX/Y` is the screen px position of layout (0, 0); `scale` is screen px per atlas px.
   * One style per frame for now (single uniform buffer).
   */
  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number,
    originX: number, originY: number, scale: number, style: TextStyle): void {
    if (this.count === 0) return;
    const bytes = this.count * INSTANCE_FLOATS * 4;
    if (!this.instanceBuffer || this.instanceBuffer.size < bytes) {
      this.instanceBuffer?.destroy();
      this.instanceBuffer = this.device.createBuffer({
        label: 'text-ui-instances',
        size: Math.max(bytes, INSTANCE_FLOATS * 4 * 64),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.instanceBuffer, 0, this.instanceData, 0, this.count * INSTANCE_FLOATS);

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
    this.device.queue.writeBuffer(this.uniformBuffer, 0, u);

    const pass = encoder.beginRenderPass({
      label: 'text-ui',
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, this.instanceBuffer);
    pass.draw(6, this.count);
    pass.end();
  }
}
