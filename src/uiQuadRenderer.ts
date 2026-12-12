// Screen-space pixel-art UI quad renderer (src/ui_quad.wgsl): draws crisp 9-slice HUD boxes, pixel-art portraits,
// and solid highlight rectangles in a single post-scene overlay pass.

import type { TextureInfo } from './gpu';
import uiQuadShader from './ui_quad.wgsl?raw';
import { preprocessWgsl } from './wgslPreprocessor';

const QUAD_FLOATS = 12; // 3 x vec4f = 48 B

interface QueuedBatch {
  texView: GPUTextureView;
  first: number;
  count: number;
}

export class UiQuadRenderer {
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(4);
  private readonly whiteTex: GPUTexture;
  private readonly whiteView: GPUTextureView;

  private quadBuffer: GPUBuffer | null = null;
  private group0: GPUBindGroup | null = null;
  private readonly texBindGroups = new WeakMap<GPUTextureView, GPUBindGroup>();

  private quadData = new Float32Array(QUAD_FLOATS * 32);
  private quadCount = 0;
  private batches: QueuedBatch[] = [];

  constructor(device: GPUDevice, format: GPUTextureFormat) {
    this.device = device;
    const module = device.createShaderModule({ label: 'ui_quad.wgsl', code: preprocessWgsl(uiQuadShader) });
    this.pipeline = device.createRenderPipeline({
      label: 'ui-quad',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs_main' },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
    });

    this.uniformBuffer = device.createBuffer({
      label: 'ui-quad-uniforms',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });

    this.whiteTex = device.createTexture({
      label: 'ui-quad-white-1x1',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.whiteTex },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4 },
      [1, 1],
    );
    this.whiteView = this.whiteTex.createView();

    this.ensureQuadBuffer(32);
  }

  private ensureQuadBuffer(minQuads: number): void {
    const bytes = Math.max(32, minQuads) * QUAD_FLOATS * 4;
    if (this.quadBuffer && this.quadBuffer.size >= bytes && this.group0) return;
    this.quadBuffer?.destroy();
    this.quadBuffer = this.device.createBuffer({
      label: 'ui-quad-instances',
      size: bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.group0 = this.device.createBindGroup({
      label: 'ui-quad-g0',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.quadBuffer } },
      ],
    });
  }

  private getTexBindGroup(texView: GPUTextureView): GPUBindGroup {
    let bg = this.texBindGroups.get(texView);
    if (!bg) {
      bg = this.device.createBindGroup({
        label: 'ui-quad-g1',
        layout: this.pipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: texView }],
      });
      this.texBindGroups.set(texView, bg);
    }
    return bg;
  }

  begin(): void {
    this.quadCount = 0;
    this.batches.length = 0;
  }

  private pushRaw(
    texView: GPUTextureView,
    x: number,
    y: number,
    w: number,
    h: number,
    texW: number,
    texH: number,
    sliceSrcPx: number,
    pixelScale: number,
    tint: [number, number, number, number],
  ): void {
    const needed = (this.quadCount + 1) * QUAD_FLOATS;
    if (this.quadData.length < needed) {
      const grown = new Float32Array(this.quadData.length * 2);
      grown.set(this.quadData);
      this.quadData = grown;
    }
    const base = this.quadCount * QUAD_FLOATS;
    const d = this.quadData;
    d[base + 0] = x;
    d[base + 1] = y;
    d[base + 2] = w;
    d[base + 3] = h;
    d[base + 4] = texW;
    d[base + 5] = texH;
    d[base + 6] = sliceSrcPx;
    d[base + 7] = pixelScale;
    d[base + 8] = tint[0];
    d[base + 9] = tint[1];
    d[base + 10] = tint[2];
    d[base + 11] = tint[3];

    const last = this.batches[this.batches.length - 1];
    if (last && last.texView === texView) {
      last.count++;
    } else {
      this.batches.push({ texView, first: this.quadCount, count: 1 });
    }
    this.quadCount++;
  }

  /** Draws a nearest-neighbor 9-sliced box (`sliceSrcPx` border texels scaled by `pixelScale` screen px). */
  drawNineSlice(
    tex: TextureInfo,
    x: number,
    y: number,
    w: number,
    h: number,
    sliceSrcPx: number,
    pixelScale: number,
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void {
    this.pushRaw(tex.view, x, y, w, h, tex.width, tex.height, sliceSrcPx, pixelScale, tint);
  }

  /** Draws a crisp nearest-neighbor sprite stretched to `(x, y, w, h)`. */
  drawSprite(
    tex: TextureInfo,
    x: number,
    y: number,
    w: number,
    h: number,
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void {
    this.pushRaw(tex.view, x, y, w, h, tex.width, tex.height, 0, 1, tint);
  }

  /** Draws a solid RGBA rectangle in screen px. */
  drawRect(x: number, y: number, w: number, h: number, color: [number, number, number, number]): void {
    this.pushRaw(this.whiteView, x, y, w, h, 1, 1, 0, 1, color);
  }

  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number): void {
    if (this.quadCount === 0) return;
    this.ensureQuadBuffer(this.quadCount);
    this.device.queue.writeBuffer(this.quadBuffer!, 0, this.quadData, 0, this.quadCount * QUAD_FLOATS);
    this.uniformData[0] = screenW;
    this.uniformData[1] = screenH;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);

    const pass = encoder.beginRenderPass({
      label: 'ui-quad',
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group0!);
    for (const b of this.batches) {
      pass.setBindGroup(1, this.getTexBindGroup(b.texView));
      pass.draw(6, b.count, 0, b.first);
    }
    pass.end();
  }
}
