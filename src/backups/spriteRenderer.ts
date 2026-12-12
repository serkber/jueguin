// Renderer mínimo: un pipeline que pinta un único sprite con una textura.
// (El siguiente paso natural será un "batcher" que pinte miles de sprites en una sola draw call.)

export interface SpriteDraw {
  x: number; y: number;          // centro en píxeles de pantalla
  width: number; height: number; // tamaño en pantalla
  uv: [number, number, number, number]; // u0, v0, u1, v1
}

const UNIFORM_FLOATS = 12; // 48 bytes, ver struct Uniforms en sprite.wgsl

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
    // Buffer de uniforms: datos pequeños que cambian cada frame (posición, frame de animación...).
    this.uniformBuffer = device.createBuffer({
      label: 'sprite-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // 'nearest' = sin suavizado, píxeles nítidos: lo que queremos para pixel art.
    this.sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });

    this.setShader(shaderCode);
  }

  /** (Re)crea el pipeline. Se llama también al editar el .wgsl en caliente. */
  setShader(code: string): void {
    const module = this.device.createShaderModule({ label: 'sprite.wgsl', code });

    // Muestra en consola los errores de compilación del WGSL con línea y columna.
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) {
        const log = m.type === 'error' ? console.error : console.warn;
        log(`[sprite.wgsl:${m.lineNum}:${m.linePos}] ${m.message}`);
      }
    });

    // El pipeline lo fija casi todo: shaders, formato de salida, blending, tipo de primitiva...
    this.pipeline = this.device.createRenderPipeline({
      label: 'sprite-pipeline',
      layout: 'auto', // WebGPU deduce los bindings leyendo el shader
      vertex: { module, entryPoint: 'vs_main' },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          // Alpha blending clásico: color = src * a + dst * (1 - a)
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // El bind group "enchufa" los recursos reales a los @binding del shader.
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
   * Graba los comandos para pintar el sprite dentro de un render pass ya abierto.
   * Ojo: como hay un único uniform buffer, solo sirve para UN sprite por frame
   * (writeBuffer se aplica antes de ejecutar el pass). El batcher resolverá esto.
   */
  draw(pass: GPURenderPassEncoder, screenW: number, screenH: number, s: SpriteDraw): void {
    const d = this.uniformData;
    d.set([screenW, screenH, s.x, s.y, s.width, s.height, 0, 0, ...s.uv]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, d);

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(6); // 6 vértices = 2 triángulos = 1 quad
  }
}
