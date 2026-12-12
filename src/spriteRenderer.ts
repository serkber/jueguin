// Minimal sprite renderer: one render pipeline drawing a single textured sprite.
// (Next natural step: an instanced sprite batcher drawing thousands of sprites in a single draw call.)

export interface SpriteDraw {
  x: number; y: number;          // center in physical screen pixels
  width: number; height: number; // on-screen size in pixels
  uv: [number, number, number, number]; // u0, v0, u1, v1
}

const UNIFORM_FLOATS = 12; // 48 bytes — matches struct Uniforms in sprite.wgsl

export class SpriteRenderer {
  private pipeline!: GPURenderPipeline;
  private bindGroup!: GPUBindGroup;
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private readonly sampler: GPUSampler;

  constructor(
    private readonly device: GPUDevice,
    private readonly format: GPUTextureFormat,
    private readonly texture: GPUTexture,
    shaderCode: string,
  ) {
    // Uniform buffer: small per-frame parameters (position, size, UV rect).
    this.uniformBuffer = device.createBuffer({
      label: 'sprite-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // 'nearest' keeps crisp pixel edges with zero filtering blur — essential for pixel art.
    this.sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });

    this.setShader(shaderCode);
  }

  /** (Re)builds the render pipeline. Also called on WGSL hot-reload. */
  setShader(code: string): void {
    const module = this.device.createShaderModule({ label: 'sprite.wgsl', code });

    // Surface WGSL compilation errors/warnings with exact line and column numbers.
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) {
        const log = m.type === 'error' ? console.error : console.warn;
        log(`[sprite.wgsl:${m.lineNum}:${m.linePos}] ${m.message}`);
      }
    });

    // The render pipeline bakes shaders, target format, blend state, and primitive topology.
    this.pipeline = this.device.createRenderPipeline({
      label: 'sprite-pipeline',
      layout: 'auto', // WebGPU infers the bind group layout from shader declarations
      vertex: { module, entryPoint: 'vs_main' },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          // Standard straight-alpha blending: out = src * srcA + dst * (1 - srcA)
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // The bind group wires actual GPU resources to the @binding(n) slots in the shader.
    this.bindGroup = this.device.createBindGroup({
      label: 'sprite-bindgroup',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.texture.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
  }

  /**
   * Records draw commands for the sprite into an active render pass.
   * Note: because there is only one uniform buffer, this supports ONE sprite per frame
   * (queue.writeBuffer executes before the submitted pass runs). A sprite batcher will lift this limit.
   */
  draw(pass: GPURenderPassEncoder, screenW: number, screenH: number, s: SpriteDraw): void {
    const d = this.uniformData;
    d.set([screenW, screenH, s.x, s.y, s.width, s.height, 0, 0, ...s.uv]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, d);

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(6); // 6 vertices = 2 triangles = 1 quad
  }
}
