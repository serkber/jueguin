// Two-Level Auto-Batching & 3-Pass Physically-Decoupled Lighting Renderer for WebGPU:
//   - Pass 1 (shadow_cast.wgsl):    2.5D ray-slab silhouettes -> shadowMaskTex (R=mask, G=height, B=contact/AO)
//   - Pass 2 (shadow_blur.wgsl):    contact-hardening Vogel blur -> shadowBlurredTex (R=shadow, G=contactAO)
//   - Pass 3 (batch.wgsl + fx):     Main Scene sampling shadowBlurredTex at @group(0) @binding(3) so Ambient
//                                   and Direct light are physically decoupled (Direct is blocked in shadow!).

import type { TextureInfo } from './gpu';
import { reportError } from './errorOverlay';
import { preprocessWgsl } from './wgslPreprocessor';
import { cloneLightingSettings, DEFAULT_LIGHTING_SETTINGS } from './lightingPresets';

export type BlendMode = 'alpha' | 'additive' | 'max' | 'replace';
export type DepthMode = 'none' | 'read-write' | 'read-only' | 'always';
export type VolumeShape = 'box' | 'cylinder';

export type FlushReason =
  | 'Pass start'
  | 'Texture change (Level B @group(1) swap)'
  | 'Shader / Pipeline change'
  | 'Layer split'
  | 'Disjoint caster index'
  | 'Forced unbatched (Level B stress test)';

export interface LightCommand {
  mode: 'directional' | 'point';
  x: number;                    // directional lightVec.x OR point world X
  y: number;                    // directional lightVec.y OR point world Y
  height: number;               // > 0 for point light Z height, <= 0 for directional
  radius: number;               // point light attenuation radius in world px
  directColor: [number, number, number];
  directIntensity: number;
  shadowColor?: [number, number, number];
  shadowIntensity?: number;
  castShadow?: boolean;         // default: true
  godRays?: boolean;            // casts god rays (default: true)
}

export interface SpriteCommand {
  texture: TextureInfo;
  pipelineId?: string;          // default: 'sprite-alpha'
  layer: number;                // 0 = ground, 1 = decals, 2 = fallback blob, 3 = y-sorted world, 4 = VFX
  layerName: string;
  castShadow?: boolean;
  receiveSpriteAo?: boolean;    // default true for upright casters; set false on characters
  /**
   * Upright sprite that does NOT cast a shadow (e.g. fire, magic FX props). Without this, non-casters are
   * lit like flat ground (they receive the shadow atlas + ground contact AO). Ignored when castShadow is true.
   */
  upright?: boolean;
  volumeDepth?: number;        // 0..0.78: fraction of sprite height representing ground footprint depth (-Y)
  volumeShape?: VolumeShape;    // 'box' (buildings/walls) or 'cylinder' (trees/characters)
  /**
   * World px from the sprite's bottom edge up to the base of its shadow footprint (the lowest shadow cell).
   * Lets sprites with empty transparent margins below the drawn object cast from where the object stands.
   */
  shadowBase?: number;
  /**
   * Horizontal extent of the shadow footprint as fractions of the sprite width `[minU, maxU]` (from the authored
   * shadow cells). Limits the ground contact AO to where the object actually stands. Default `[0, 1]`.
   */
  shadowSpanX?: [number, number];
  /** Draw the sprite with its albedo * tint only, ignoring ambient, lights, shadows and AO (e.g. fire). */
  unlit?: boolean;
  ySort?: boolean;
  sortY?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  uv: [number, number, number, number];
  tint?: [number, number, number, number];
  pivotX?: number;
  pivotY?: number;
  rotation?: number;
}

export interface LightingSettings {
  enabled: boolean;             // master umbrella toggle: Scene Ambient, Light, Shadows, Contact AO, Sprite AO

  // Scene-wide lighting (affects everything)
  ambientEnabled: boolean;                // false = no ambient light (ambient intensity treated as 0)
  ambientColor: [number, number, number]; // Scene Ambient RGB [0..1]
  ambientIntensity: number;               // Scene Ambient multiplier (0..1.5)
  contactBoost: number;                   // extra ambient darkening in tight ground crevices (blurred G channel)
  spriteAoStrength: number;
  spriteAoHeight: number;
  normalStrength: number;                 // 0..2.5 tangent-space normal map relief strength
  flipNormalY: boolean;                   // true for DirectX (-Y up) normal maps; false for OpenGL (+Y up)
  showNormals: boolean;                   // [__DEBUG__ only] render unpacked normals directly

  // Per-light properties (ready to generalize into a lights[] array)
  directEnabled: boolean;                 // false = Light #1 adds neither direct light nor shadow tint (its contact AO stays)
  mode: 'directional' | 'point';
  lightColor: [number, number, number];   // Direct light RGB [0..1] — lit areas only
  lightIntensity: number;                 // Direct light multiplier (0..2)
  shadowColor: [number, number, number];  // Shadow color RGB [0..1] — shadowed areas only
  shadowIntensity: number;                // Shadow color multiplier (0..1.5)
  sunAngleDeg: number;
  sunLength: number;
  pointLightX: number;
  pointLightY: number;
  pointLightHeight: number;
  blurRadius: number;
  contactHardening: number;
  volumeDepthScale: number;
  pixelQuantize: boolean;
  showRawMask: boolean;         // [__DEBUG__ only]

  // God rays (light shafts, godrays.wgsl); drawn only with lighting on
  godraysEnabled: boolean;
  godrayMode: GodrayMode;
  godrayBlend: GodrayBlend;     // how the rays are blended over the frame
  godrayColor: [number, number, number]; // RGB [0..1] of the rays
  godrayAlpha: number;          // opacity of the rays where fully on (0..1)
  godrayHeight: number;         // air column height (volumetric) / ray length (blur, silhouette), world px (8..240)
  godrayBlur: number;           // final softening radius, world px (0..16)
  godrayDust: number;           // 0..1 drifting dust noise that breaks the air into shafts (volumetric / blur)
  godrayInvert: boolean;        // draw the other part (silhouette: the objects' streaks instead of the light)
  godrayAlign: GodrayAlign;     // silhouette smear direction
  godrayAngle: number;          // silhouette smear direction offset, degrees (clockwise on screen)
}

/**
 * `volumetric`: lit air from the shadow atlas, shafts stop at the occluders' tops. `blur`: shadow atlas smeared along
 * the light. `silhouette`: the casters' screen silhouettes smeared along the light (no shadow atlas).
 */
export type GodrayMode = 'volumetric' | 'blur' | 'silhouette';
export type GodrayBlend = 'alpha' | 'additive' | 'screen' | 'multiply';
/** Silhouette smear direction: `shadow` = along the ground shadows, `ray` = along the 3D light ray as seen on screen. */
export type GodrayAlign = 'shadow' | 'ray';
export const GODRAY_BLENDS: readonly GodrayBlend[] = ['alpha', 'additive', 'screen', 'multiply'];

export interface DrawCallRecord {
  index: number;
  passIndex: 1 | 2 | 3;
  passName: string;
  pipelineId: string;
  shaderLabel: string;
  blendMode: BlendMode;
  targetFormat: GPUTextureFormat;
  textureName: string;
  normalMapName: string;
  textureUrl: string;
  isGpuTarget: boolean;
  textureWidth: number;
  textureHeight: number;
  textureSize: string;
  layer: number;
  layerName: string;
  firstInstance: number;
  instanceCount: number;
  vertsPerInstance: number;
  vertexCount: number;
  byteOffset: number;
  byteLength: number;
  yMin: number;
  yMax: number;
  uvSamples: [number, number, number, number][];
  flushReason: FlushReason;
  pipelineSwitched: boolean;
  bindGroupSwitched: boolean;
  executed: boolean;
}

export interface FrameStats {
  totalSprites: number;
  totalBatches: number;
  pass1Batches: number;
  pass2Batches: number;
  pass3Batches: number;
  activeLights: number;
  shadowAtlasSize: string;
  executedDrawCalls: number;
  pipelineSwitches: number;
  bindGroupSwitches: number;
  verticesDrawn: number;
  bufferCapacity: number;
  bufferBytesUsed: number;
  cpuRecordMs: number;
  drawCalls: DrawCallRecord[];
}

export interface ShaderCompileResult {
  ok: boolean;
  compileMs: number;
  messages: { type: string; lineNum: number; linePos: number; message: string }[];
}

interface RegisteredPipeline {
  id: string;
  order: number;
  shaderLabel: string;
  blendMode: BlendMode;
  depthMode: DepthMode;
  targetFormat: GPUTextureFormat;
  sourceCode: string;
  initialSourceCode: string;
  gpuPipeline: GPURenderPipeline;
}

interface InternalCommand {
  texture: TextureInfo;
  pipelineId: string;
  layer: number;
  layerName: string;
  castShadow: boolean;
  receiveSpriteAo: boolean;
  upright: boolean;
  volumeShape: VolumeShape;
  volumeDepth: number;
  shadowBase: number;
  shadowSpanX: [number, number];
  unlit: boolean;
  ySort: boolean;
  resolvedSortY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  uv: [number, number, number, number];
  tint: [number, number, number, number];
  pivotX: number;
  pivotY: number;
  rotation: number;
}

/** GPU objects of the god rays passes (godrays.wgsl), created by `SpriteBatcher.registerGodrays()`. */
interface GodrayResources {
  group0Layout: GPUBindGroupLayout;
  group1Layout: GPUBindGroupLayout;
  raysPipeline: GPURenderPipeline;
  compositePipelines: Record<GodrayBlend, GPURenderPipeline>;
  paramsBuffer: GPUBuffer;
  paramsData: Float32Array<ArrayBuffer>;
  lightMaskBuffer: GPUBuffer;         // per light: 1 = casts god rays (LightCommand.godRays), 0 = not
  lightMaskData: Float32Array<ArrayBuffer>;
  linearSampler: GPUSampler;
  target: GPUTexture | null;          // half-res ray amount (GODRAY_FORMAT)
  targetView: GPUTextureView | null;
  silhouette: GPUTexture | null;      // half-res caster silhouettes (SILHOUETTE_FORMAT), silhouette mode
  silhouetteView: GPUTextureView | null;
  group0: GPUBindGroup | null;        // null = rebuild (atlases or targets changed)
  group1: GPUBindGroup | null;        // null = rebuild (target changed)
}

/** GodrayParams in godrays.wgsl: mode, alpha, height, dust, color.rgb + blend, blur, invert, align, angle. */
const GODRAY_PARAM_FLOATS = 12;

const WHITE_TINT: [number, number, number, number] = [1, 1, 1, 1];
const FULL_SPAN_X: [number, number] = [0, 1];

interface PendingBatch {
  passIndex: 1 | 2 | 3;
  passName: string;
  pipeline: RegisteredPipeline;
  texture: TextureInfo;
  layer: number;
  layerName: string;
  firstInstance: number;
  count: number;
  vertsPerInstance: number;
  reason: FlushReason;
}

const FLOATS_PER_INSTANCE = 20; // 80 bytes per SpriteInstance (aligned to 16B)
const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * 4;
const GLOBALS_FLOATS = 24;      // 96 bytes for struct Globals
const FLOATS_PER_LIGHT = 16;    // 64 bytes per LightData
const MAX_LIGHTS = 64;
const SHADOW_FORMAT: GPUTextureFormat = 'rgba8unorm';
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';
const GODRAY_FORMAT: GPUTextureFormat = 'rgba16float';
const SILHOUETTE_FORMAT: GPUTextureFormat = 'rgba8unorm';

export class SpriteBatcher {
  private readonly group0Layout: GPUBindGroupLayout;
  private readonly group1Layout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;

  private readonly globalsBuffer: GPUBuffer;
  private readonly globalsData = new Float32Array(GLOBALS_FLOATS);
  private readonly sampler: GPUSampler;
  private readonly dummyShadowTex: GPUTexture;
  private readonly dummyShadowView: GPUTextureView;
  private readonly flatNormalTex: GPUTexture;
  private readonly flatNormalView: GPUTextureView;

  private instanceCapacity = 2048;
  private instanceBuffer: GPUBuffer;
  private instanceData = new Float32Array(this.instanceCapacity * FLOATS_PER_INSTANCE);

  private readonly lightsBuffer: GPUBuffer;
  private readonly lightsData = new Float32Array(MAX_LIGHTS * FLOATS_PER_LIGHT);
  private readonly extraLights: LightCommand[] = [];

  private shadowItemsCapacity = 4096;
  private shadowItemsBuffer: GPUBuffer;
  private shadowItemsData = new Uint32Array(this.shadowItemsCapacity);
  private shadowItemsCount = 0;

  // Separate @group(0) bind groups so Pass 1 & 2 never bind shadowBlurredTex as both texture & render attachment!
  private pass12Group0BindGroup!: GPUBindGroup;
  private pass3Group0BindGroup!: GPUBindGroup;

  private shadowMaskInfo: TextureInfo | null = null;
  private shadowBlurredInfo: TextureInfo | null = null;
  private depthTex: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private depthW = 0;
  private depthH = 0;

  private readonly pipelines = new Map<string, RegisteredPipeline>();
  private readonly textureBindGroups = new WeakMap<GPUTexture, GPUBindGroup>();
  private readonly textureOrder = new WeakMap<GPUTexture, number>();
  private nextTexOrder = 1;
  private nextPipeOrder = 0;

  // Pooled command list + O(N) bucket buffers (zero per-frame JS allocations!)
  private readonly commandPool: InternalCommand[] = [];
  private commandCount = 0;
  private readonly orderedCommands: InternalCommand[] = [];
  private readonly bucketMap = new Map<number, InternalCommand[]>();
  private readonly bucketKeys: number[] = [];

  // God rays (godrays.wgsl, optional: only after registerGodrays()): half-res passes + blended composite
  private godrays: GodrayResources | null = null;

  // Debug-only resources (allocated only when __DEBUG__ is true)
  private previewGlobalsBuffer: GPUBuffer | null = null;
  private previewGroup0BindGroup: GPUBindGroup | null = null;
  private readbackBuffer: GPUBuffer | null = null;
  private readbackBufferSize = 0;
  private readbackInFlight = false;
  private lastReadbackTime = 0;
  wantShadowReadback = false;
  shadowPreviewImageData: ImageData | null = null;

  forceIndividualDraws = false;
  splitByLayer = true;
  showQuadBounds = false;
  stepLimit: number | null = null;

  readonly lighting: LightingSettings = cloneLightingSettings(DEFAULT_LIGHTING_SETTINGS);

  lastStats: FrameStats = {
    totalSprites: 0,
    totalBatches: 0,
    pass1Batches: 0,
    pass2Batches: 0,
    pass3Batches: 0,
    activeLights: 1,
    shadowAtlasSize: '—',
    executedDrawCalls: 0,
    pipelineSwitches: 0,
    bindGroupSwitches: 0,
    verticesDrawn: 0,
    bufferCapacity: this.instanceCapacity,
    bufferBytesUsed: 0,
    cpuRecordMs: 0,
    drawCalls: [],
  };

  constructor(
    private readonly device: GPUDevice,
    private readonly targetFormat: GPUTextureFormat,
  ) {
    this.group0Layout = device.createBindGroupLayout({
      label: 'batcher-group0-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.group1Layout = device.createBindGroupLayout({
      label: 'batcher-group1-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    this.pipelineLayout = device.createPipelineLayout({
      label: 'batcher-pipeline-layout',
      bindGroupLayouts: [this.group0Layout, this.group1Layout],
    });

    this.globalsBuffer = device.createBuffer({
      label: 'batcher-globals',
      size: GLOBALS_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    if (__DEBUG__) {
      this.previewGlobalsBuffer = device.createBuffer({
        label: 'batcher-preview-globals',
        size: GLOBALS_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }

    this.sampler = device.createSampler({
      label: 'nearest-sampler',
      magFilter: 'nearest',
      minFilter: 'nearest',
    });

    // 1x1 zeroed dummy texture bound at @group(0) @binding(3) during Pass 1/2 or when Lighting is OFF
    this.dummyShadowTex = device.createTexture({
      label: 'dummy-shadow-1x1',
      size: [1, 1],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.dummyShadowTex },
      new Uint8Array([0, 0, 0, 255]),
      { bytesPerRow: 4 },
      [1, 1],
    );
    this.dummyShadowView = this.dummyShadowTex.createView({ label: 'view:dummy-shadow' });

    // 1x1 flat tangent-space normal (128, 128, 255) -> N = (0, 0, 1) for sprites without a normal map
    this.flatNormalTex = device.createTexture({
      label: 'flat-normal-1x1',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.flatNormalTex },
      new Uint8Array([128, 128, 255, 255]),
      { bytesPerRow: 4 },
      [1, 1],
    );
    this.flatNormalView = this.flatNormalTex.createView({ label: 'view:flat-normal' });

    this.instanceBuffer = this.createInstanceBuffer(this.instanceCapacity);
    this.lightsBuffer = device.createBuffer({
      label: `batcher-lights(${MAX_LIGHTS})`,
      size: MAX_LIGHTS * FLOATS_PER_LIGHT * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.shadowItemsBuffer = this.createShadowItemsBuffer(this.shadowItemsCapacity);
    this.rebuildGroup0BindGroups();
  }

  private createInstanceBuffer(capacity: number): GPUBuffer {
    return this.device.createBuffer({
      label: `batcher-instances(${capacity})`,
      size: capacity * BYTES_PER_INSTANCE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private createShadowItemsBuffer(capacity: number): GPUBuffer {
    return this.device.createBuffer({
      label: `batcher-shadow-items(${capacity})`,
      size: capacity * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private rebuildGroup0BindGroups(): void {
    this.pass12Group0BindGroup = this.device.createBindGroup({
      label: 'batcher-group0-pass12',
      layout: this.group0Layout,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: this.dummyShadowView },
        { binding: 4, resource: { buffer: this.lightsBuffer } },
        { binding: 5, resource: { buffer: this.shadowItemsBuffer } },
      ],
    });

    this.pass3Group0BindGroup = this.device.createBindGroup({
      label: 'batcher-group0-pass3',
      layout: this.group0Layout,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: this.shadowBlurredInfo?.view ?? this.dummyShadowView },
        { binding: 4, resource: { buffer: this.lightsBuffer } },
        { binding: 5, resource: { buffer: this.shadowItemsBuffer } },
      ],
    });

    if (__DEBUG__ && this.previewGlobalsBuffer) {
      this.previewGroup0BindGroup = this.device.createBindGroup({
        label: 'batcher-preview-group0',
        layout: this.group0Layout,
        entries: [
          { binding: 0, resource: { buffer: this.previewGlobalsBuffer } },
          { binding: 1, resource: { buffer: this.instanceBuffer } },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: this.dummyShadowView },
          { binding: 4, resource: { buffer: this.lightsBuffer } },
          { binding: 5, resource: { buffer: this.shadowItemsBuffer } },
        ],
      });
    }
  }

  private ensureShadowItemsCapacity(required: number): void {
    if (required <= this.shadowItemsCapacity) return;
    let next = this.shadowItemsCapacity;
    while (next < required) next *= 2;
    this.shadowItemsBuffer.destroy();
    this.shadowItemsCapacity = next;
    this.shadowItemsData = new Uint32Array(next);
    this.shadowItemsBuffer = this.createShadowItemsBuffer(next);
    this.rebuildGroup0BindGroups();
  }

  private ensureCapacity(required: number): void {
    if (required <= this.instanceCapacity) return;
    let next = this.instanceCapacity;
    while (next < required) next *= 2;
    this.instanceBuffer.destroy();
    this.instanceCapacity = next;
    this.instanceData = new Float32Array(next * FLOATS_PER_INSTANCE);
    this.instanceBuffer = this.createInstanceBuffer(next);
    this.rebuildGroup0BindGroups();
  }

  private ensureShadowTargets(
    screenW: number,
    screenH: number,
    numShadowLights: number,
  ): { mask: TextureInfo; blurred: TextureInfo; cols: number; rows: number } {
    const n = Math.max(1, numShadowLights);
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const scale = n === 1 ? 1.0 : 0.5;
    const tileW = Math.max(64, Math.min(Math.round(screenW * scale), Math.floor(4096 / cols)));
    const tileH = Math.max(64, Math.min(Math.round(screenH * scale), Math.floor(4096 / rows)));
    const w = tileW * cols;
    const h = tileH * rows;

    if (
      this.shadowMaskInfo &&
      this.shadowBlurredInfo &&
      this.shadowMaskInfo.width === w &&
      this.shadowMaskInfo.height === h
    ) {
      return { mask: this.shadowMaskInfo, blurred: this.shadowBlurredInfo, cols, rows };
    }

    this.shadowMaskInfo?.texture.destroy();
    this.shadowBlurredInfo?.texture.destroy();

    let usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    if (__DEBUG__) usage |= GPUTextureUsage.COPY_SRC;

    const maskTex = this.device.createTexture({
      label: 'shadowMaskAtlas',
      size: [w, h],
      format: SHADOW_FORMAT,
      usage,
    });
    this.shadowMaskInfo = {
      id: '__gpu_shadow_mask__',
      name: `shadowMaskAtlas (${cols}×${rows})`,
      url: '',
      width: w,
      height: h,
      texture: maskTex,
      view: maskTex.createView({ label: 'view:shadowMaskAtlas' }),
    };

    const blurTex = this.device.createTexture({
      label: 'shadowBlurredAtlas',
      size: [w, h],
      format: SHADOW_FORMAT,
      usage,
    });
    this.shadowBlurredInfo = {
      id: '__gpu_shadow_blurred__',
      name: `shadowBlurredAtlas (${cols}×${rows})`,
      url: '',
      width: w,
      height: h,
      texture: blurTex,
      view: blurTex.createView({ label: 'view:shadowBlurredAtlas' }),
    };

    this.rebuildGroup0BindGroups();
    if (this.godrays) this.godrays.group0 = null; // points at the old atlases
    return { mask: this.shadowMaskInfo, blurred: this.shadowBlurredInfo, cols, rows };
  }

  /**
   * Enables god rays (drawn when `lighting.godraysEnabled` and shadows are on). `code` = godrays.wgsl: `fs_rays`
   * renders the lit-air amount at half resolution (from the shadow atlases, or from the casters' silhouettes drawn by
   * `silhouetteCode` = godray_silhouette.wgsl), `fs_composite` blurs it and blends it onto the frame.
   */
  registerGodrays(rawCode: string, silhouetteCode: string): void {
    const device = this.device;
    this.registerPipeline('godray-silhouette', 'godray_silhouette.wgsl', silhouetteCode, 'max', SILHOUETTE_FORMAT, 'none');

    const code = preprocessWgsl(rawCode, { DEBUG: __DEBUG__ });
    const module = device.createShaderModule({ label: 'godrays.wgsl', code });
    if (__DEBUG__) {
      module.getCompilationInfo().then((info) => {
        for (const m of info.messages) {
          if (m.type === 'error') reportError('WGSL (godrays.wgsl)', `Line ${m.lineNum}:${m.linePos} — ${m.message}`);
        }
      });
    }

    const group0Layout = device.createBindGroupLayout({
      label: 'godrays-group0-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const group1Layout = device.createBindGroupLayout({
      label: 'godrays-group1-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const raysPipeline = device.createRenderPipeline({
      label: 'pipeline:godrays-rays',
      layout: device.createPipelineLayout({ label: 'godrays-rays-layout', bindGroupLayouts: [group0Layout] }),
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_rays', targets: [{ format: GODRAY_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });

    // One composite pipeline per blend mode; fs_composite outputs premultiplied color (multiply: the factor itself)
    const compositeLayout = device.createPipelineLayout({
      label: 'godrays-composite-layout',
      bindGroupLayouts: [group0Layout, group1Layout],
    });
    const keepAlpha: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one', operation: 'add' };
    const blendColor: Record<GodrayBlend, GPUBlendComponent> = {
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      additive: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      screen: { srcFactor: 'one', dstFactor: 'one-minus-src', operation: 'add' },
      multiply: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
    };
    const compositePipelines = {} as Record<GodrayBlend, GPURenderPipeline>;
    for (const blend of GODRAY_BLENDS) {
      compositePipelines[blend] = device.createRenderPipeline({
        label: `pipeline:godrays-composite-${blend}`,
        layout: compositeLayout,
        vertex: { module, entryPoint: 'vs_main' },
        fragment: {
          module,
          entryPoint: 'fs_composite',
          targets: [{ format: this.targetFormat, blend: { color: blendColor[blend], alpha: keepAlpha } }],
        },
        primitive: { topology: 'triangle-list' },
      });
    }

    this.godrays?.paramsBuffer.destroy();
    this.godrays?.lightMaskBuffer.destroy();
    this.godrays?.target?.destroy();
    this.godrays?.silhouette?.destroy();
    this.godrays = {
      group0Layout,
      group1Layout,
      raysPipeline,
      compositePipelines,
      paramsBuffer: device.createBuffer({
        label: 'godrays-params',
        size: GODRAY_PARAM_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
      paramsData: new Float32Array(GODRAY_PARAM_FLOATS),
      lightMaskBuffer: device.createBuffer({
        label: `godrays-light-mask(${MAX_LIGHTS})`,
        size: MAX_LIGHTS * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
      lightMaskData: new Float32Array(MAX_LIGHTS),
      linearSampler: device.createSampler({ label: 'godrays-linear', magFilter: 'linear', minFilter: 'linear' }),
      target: null,
      targetView: null,
      silhouette: null,
      silhouetteView: null,
      group0: null,
      group1: null,
    };
  }

  /** Half-resolution god ray targets and their bind groups, (re)created when the screen or the atlases change. */
  private ensureGodrayResources(screenW: number, screenH: number, mask: TextureInfo, blurred: TextureInfo): GodrayResources {
    const gr = this.godrays!;
    const w = Math.max(1, Math.ceil(screenW / 2));
    const h = Math.max(1, Math.ceil(screenH / 2));
    if (!gr.target || gr.target.width !== w || gr.target.height !== h) {
      gr.target?.destroy();
      gr.silhouette?.destroy();
      gr.target = this.device.createTexture({
        label: 'godraysHalfRes',
        size: [w, h],
        format: GODRAY_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      gr.targetView = gr.target.createView({ label: 'view:godraysHalfRes' });
      gr.silhouette = this.device.createTexture({
        label: 'godraySilhouette',
        size: [w, h],
        format: SILHOUETTE_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      gr.silhouetteView = gr.silhouette.createView({ label: 'view:godraySilhouette' });
      gr.group0 = null;
      gr.group1 = null;
    }
    if (!gr.group0) {
      gr.group0 = this.device.createBindGroup({
        label: 'godrays-group0',
        layout: gr.group0Layout,
        entries: [
          { binding: 0, resource: { buffer: this.globalsBuffer } },
          { binding: 1, resource: { buffer: this.lightsBuffer } },
          { binding: 2, resource: mask.view },
          { binding: 3, resource: blurred.view },
          { binding: 4, resource: this.sampler },
          { binding: 5, resource: { buffer: gr.paramsBuffer } },
          { binding: 6, resource: gr.silhouetteView! },
          { binding: 7, resource: { buffer: gr.lightMaskBuffer } },
        ],
      });
    }
    if (!gr.group1) {
      gr.group1 = this.device.createBindGroup({
        label: 'godrays-group1',
        layout: gr.group1Layout,
        entries: [
          { binding: 0, resource: gr.targetView! },
          { binding: 1, resource: gr.linearSampler },
        ],
      });
    }
    return gr;
  }

  private ensureDepthTarget(w: number, h: number): GPUTextureView {
    if (this.depthView && this.depthW === w && this.depthH === h) {
      return this.depthView;
    }
    this.depthTex?.destroy();
    this.depthTex = this.device.createTexture({
      label: 'main-depth24plus',
      size: [w, h],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTex.createView({ label: 'view:main-depth24plus' });
    this.depthW = w;
    this.depthH = h;
    return this.depthView;
  }

  private getDepthStencilState(mode: DepthMode): GPUDepthStencilState | undefined {
    if (mode === 'none') return undefined;
    if (mode === 'always') {
      return { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' };
    }
    if (mode === 'read-only') {
      return { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' };
    }
    return { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal' };
  }

  private getBlendState(mode: BlendMode): GPUBlendState | undefined {
    if (mode === 'replace') return undefined;
    if (mode === 'max') {
      return {
        color: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
      };
    }
    if (mode === 'additive') {
      return {
        color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      };
    }
    return {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
  }

  registerPipeline(
    id: string,
    shaderLabel: string,
    rawCode: string,
    blendMode: BlendMode = 'alpha',
    formatOverride?: GPUTextureFormat,
    depthMode: DepthMode = 'none',
  ): void {
    const targetFormat = formatOverride ?? this.targetFormat;
    const processedCode = preprocessWgsl(rawCode, { DEBUG: __DEBUG__ });
    const module = this.device.createShaderModule({ label: shaderLabel, code: processedCode });

    if (__DEBUG__) {
      module.getCompilationInfo().then((info) => {
        for (const m of info.messages) {
          if (m.type === 'error') {
            reportError(`WGSL (${shaderLabel})`, `Line ${m.lineNum}:${m.linePos} — ${m.message}`);
          }
        }
      });
    }

    const gpuPipeline = this.device.createRenderPipeline({
      label: `pipeline:${id}`,
      layout: this.pipelineLayout,
      vertex: { module, entryPoint: 'vs_main' },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{ format: targetFormat, blend: this.getBlendState(blendMode) }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: this.getDepthStencilState(depthMode),
    });

    this.pipelines.set(id, {
      id,
      order: this.nextPipeOrder++,
      shaderLabel,
      blendMode,
      depthMode,
      targetFormat,
      sourceCode: rawCode,
      initialSourceCode: rawCode,
      gpuPipeline,
    });
  }

  async updatePipelineShaderAsync(id: string, newRawCode: string): Promise<ShaderCompileResult> {
    const entry = this.pipelines.get(id);
    if (!entry) throw new Error(`Unknown pipeline "${id}".`);

    const t0 = performance.now();
    const processed = preprocessWgsl(newRawCode, { DEBUG: __DEBUG__ });
    this.device.pushErrorScope('validation');
    const module = this.device.createShaderModule({ label: entry.shaderLabel, code: processed });
    const info = await module.getCompilationInfo();

    const messages = info.messages.map((m) => ({
      type: m.type,
      lineNum: m.lineNum,
      linePos: m.linePos,
      message: m.message,
    }));

    if (messages.some((m) => m.type === 'error')) {
      await this.device.popErrorScope();
      return { ok: false, compileMs: performance.now() - t0, messages };
    }

    let candidate: GPURenderPipeline | null = null;
    try {
      candidate = await this.device.createRenderPipelineAsync({
        label: `pipeline:${id}`,
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: 'vs_main' },
        fragment: {
          module,
          entryPoint: 'fs_main',
          targets: [{ format: entry.targetFormat, blend: this.getBlendState(entry.blendMode) }],
        },
        primitive: { topology: 'triangle-list' },
        depthStencil: this.getDepthStencilState(entry.depthMode),
      });
    } catch (err) {
      await this.device.popErrorScope();
      messages.push({ type: 'error', lineNum: 1, linePos: 1, message: (err as Error).message });
      return { ok: false, compileMs: performance.now() - t0, messages };
    }

    const validationErr = await this.device.popErrorScope();
    if (validationErr || !candidate) {
      messages.push({
        type: 'error',
        lineNum: 1,
        linePos: 1,
        message: validationErr ? validationErr.message : 'Pipeline validation failed.',
      });
      return { ok: false, compileMs: performance.now() - t0, messages };
    }

    entry.gpuPipeline = candidate;
    entry.sourceCode = newRawCode;
    return { ok: true, compileMs: performance.now() - t0, messages };
  }

  getPipelineIds(): { id: string; shaderLabel: string; blendMode: BlendMode }[] {
    return [...this.pipelines.values()]
      .filter((p) => p.id !== 'shadow-raw-preview')
      .map((p) => ({
        id: p.id,
        shaderLabel: p.shaderLabel,
        blendMode: p.blendMode,
      }));
  }

  getPipelineSource(id: string): { current: string; initial: string } {
    const p = this.pipelines.get(id);
    if (!p) throw new Error(`Unknown pipeline "${id}".`);
    return { current: p.sourceCode, initial: p.initialSourceCode };
  }

  private getTextureBindGroup(tex: TextureInfo): GPUBindGroup {
    let bg = this.textureBindGroups.get(tex.texture);
    if (!bg) {
      bg = this.device.createBindGroup({
        label: `tex-bg:${tex.name}`,
        layout: this.group1Layout,
        entries: [
          { binding: 0, resource: tex.view },
          { binding: 1, resource: tex.normalMap?.view ?? this.flatNormalView },
        ],
      });
      this.textureBindGroups.set(tex.texture, bg);
    }
    return bg;
  }

  private getTexOrder(tex: GPUTexture): number {
    let ord = this.textureOrder.get(tex);
    if (ord === undefined) {
      ord = this.nextTexOrder++;
      this.textureOrder.set(tex, ord);
    }
    return ord;
  }

  /** Device and target format this batcher renders with (to create sibling batchers, e.g. the entity preview). */
  get gpuDevice(): GPUDevice {
    return this.device;
  }

  get format(): GPUTextureFormat {
    return this.targetFormat;
  }

  begin(): void {
    this.commandCount = 0;
    this.extraLights.length = 0;
  }

  submitLight(cmd: LightCommand): void {
    if (this.extraLights.length < MAX_LIGHTS - 1) {
      this.extraLights.push(cmd);
    }
  }

  submit(cmd: SpriteCommand): void {
    const idx = this.commandCount++;
    let slot = this.commandPool[idx];
    if (!slot) {
      slot = {
        texture: cmd.texture,
        pipelineId: 'sprite-alpha',
        layer: 0,
        layerName: '',
        castShadow: false,
        receiveSpriteAo: true,
        upright: false,
        volumeShape: 'cylinder',
        volumeDepth: 0.32,
        shadowBase: 0,
        shadowSpanX: FULL_SPAN_X,
        unlit: false,
        ySort: false,
        resolvedSortY: 0,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        uv: cmd.uv,
        tint: WHITE_TINT,
        pivotX: 0.5,
        pivotY: 1.0,
        rotation: 0,
      };
      this.commandPool[idx] = slot;
    }
    slot.texture = cmd.texture;
    slot.pipelineId = cmd.pipelineId ?? 'sprite-alpha';
    slot.layer = cmd.layer;
    slot.layerName = cmd.layerName;
    slot.castShadow = cmd.castShadow === true;
    slot.receiveSpriteAo = cmd.receiveSpriteAo !== false;
    slot.upright = cmd.upright === true;
    slot.volumeShape = cmd.volumeShape ?? 'cylinder';
    slot.volumeDepth = cmd.volumeDepth ?? 0.32;
    slot.shadowBase = Math.max(0, Math.min(cmd.height, cmd.shadowBase ?? 0));
    slot.shadowSpanX = cmd.shadowSpanX ?? FULL_SPAN_X;
    slot.unlit = cmd.unlit === true;
    slot.ySort = cmd.ySort === true;
    slot.resolvedSortY = cmd.ySort ? (cmd.sortY ?? cmd.y) : 0;
    slot.x = cmd.x;
    slot.y = cmd.y;
    slot.width = cmd.width;
    slot.height = cmd.height;
    slot.uv = cmd.uv;
    slot.tint = cmd.tint ?? WHITE_TINT;
    slot.pivotX = cmd.pivotX ?? 0.5;
    slot.pivotY = cmd.pivotY ?? 1.0;
    slot.rotation = cmd.rotation ?? 0;
  }

  renderFrame(
    encoder: GPUCommandEncoder,
    mainTargetView: GPUTextureView,
    params: {
      screenW: number;
      screenH: number;
      cameraX: number;
      cameraY: number;
      zoom: number;
      time: number;
      pixelSnap: boolean;
      clearColor: GPUColor;
    },
  ): FrameStats {
    const t0 = __DEBUG__ ? performance.now() : 0;
    const useLighting = this.lighting.enabled;
    const useShadows = useLighting && this.pipelines.has('shadow-cast') && this.pipelines.has('shadow-blur');

    const count = this.commandCount;
    if (count === 0) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: mainTargetView, clearValue: params.clearColor, loadOp: 'clear', storeOp: 'store' }],
      });
      pass.end();
      return this.lastStats;
    }

    // 0. Build the active light list (Light 0 = Primary Sun/Mouse + N extra point/directional lights)
    const lt = this.lighting;
    const rad = (lt.sunAngleDeg * Math.PI) / 180;
    const primaryLight: LightCommand = {
      mode: lt.mode,
      x: lt.mode === 'directional' ? Math.cos(rad) * lt.sunLength : lt.pointLightX,
      y: lt.mode === 'directional' ? Math.sin(rad) * lt.sunLength : lt.pointLightY,
      height: lt.mode === 'directional' ? 0 : lt.pointLightHeight,
      radius: lt.mode === 'directional' ? 0 : lt.pointLightHeight * 1.45,
      directColor: lt.lightColor,
      directIntensity: lt.directEnabled ? lt.lightIntensity : 0,
      shadowColor: lt.shadowColor,
      shadowIntensity: lt.directEnabled ? lt.shadowIntensity : 0,
      // Kept casting even when disabled: light 0's shadow tile also carries the ground contact AO
      castShadow: true,
    };

    const allLights: LightCommand[] = [primaryLight, ...this.extraLights];
    const lightCount = Math.min(allLights.length, MAX_LIGHTS);

    // Assign 2D Shadow Atlas tiles to all shadow-casting lights
    const shadowedLightIndices: number[] = [];
    if (useShadows) {
      for (let li = 0; li < lightCount; li++) {
        if (allLights[li].castShadow !== false) shadowedLightIndices.push(li);
      }
    }
    const targets = useShadows && shadowedLightIndices.length > 0
      ? this.ensureShadowTargets(params.screenW, params.screenH, shadowedLightIndices.length)
      : null;

    const atlasCols = targets?.cols ?? 1;
    const atlasRows = targets?.rows ?? 1;
    const lightAtlasRects: [number, number, number, number][] = new Array(lightCount);
    for (let li = 0; li < lightCount; li++) lightAtlasRects[li] = [0, 0, 0, 0];
    if (targets) {
      for (let slot = 0; slot < shadowedLightIndices.length; slot++) {
        const li = shadowedLightIndices[slot];
        const col = slot % atlasCols;
        const row = Math.floor(slot / atlasCols);
        lightAtlasRects[li] = [
          col / atlasCols,
          row / atlasRows,
          (col + 1) / atlasCols,
          (row + 1) / atlasRows,
        ];
      }
    }

    // Upload LightData storage buffer (@group(0) @binding(4))
    for (let li = 0; li < lightCount; li++) {
      const L = allLights[li];
      const o = li * FLOATS_PER_LIGHT;
      const sc = L.shadowColor ?? [0, 0, 0];
      const rect = lightAtlasRects[li];
      this.lightsData[o + 0] = L.x;
      this.lightsData[o + 1] = L.y;
      this.lightsData[o + 2] = L.mode === 'directional' ? 0 : Math.max(L.height, 4);
      this.lightsData[o + 3] = L.mode === 'directional' ? 0 : Math.max(L.radius, 12);
      this.lightsData[o + 4] = L.directColor[0];
      this.lightsData[o + 5] = L.directColor[1];
      this.lightsData[o + 6] = L.directColor[2];
      this.lightsData[o + 7] = L.directIntensity;
      this.lightsData[o + 8] = sc[0];
      this.lightsData[o + 9] = sc[1];
      this.lightsData[o + 10] = sc[2];
      this.lightsData[o + 11] = L.shadowIntensity ?? 0;
      this.lightsData[o + 12] = rect[0];
      this.lightsData[o + 13] = rect[1];
      this.lightsData[o + 14] = rect[2];
      this.lightsData[o + 15] = rect[3];
    }
    this.device.queue.writeBuffer(this.lightsBuffer, 0, this.lightsData.buffer, 0, lightCount * FLOATS_PER_LIGHT * 4);

    const forceSplit = __DEBUG__ && this.forceIndividualDraws;
    const layerSplit = !__DEBUG__ || this.splitByLayer;

    // 1. O(N) Bucketing by (layer, pipeline, texture) — ZERO CPU Y-sorting!
    this.bucketKeys.length = 0;
    for (const arr of this.bucketMap.values()) arr.length = 0;

    for (let i = 0; i < count; i++) {
      const c = this.commandPool[i];
      const pipe = this.pipelines.get(c.pipelineId);
      if (!pipe) throw new Error(`Sprite submitted with unregistered pipeline "${c.pipelineId}".`);
      const texOrd = this.getTexOrder(c.texture.texture);
      const casterBit = c.castShadow ? 1 : 0;
      const key = ((layerSplit ? c.layer : 0) << 18) | (pipe.order << 12) | (texOrd << 1) | casterBit;

      let bucket = this.bucketMap.get(key);
      if (!bucket) {
        bucket = [];
        this.bucketMap.set(key, bucket);
      }
      if (bucket.length === 0) this.bucketKeys.push(key);
      bucket.push(c);
    }

    this.bucketKeys.sort((a, b) => a - b);

    this.orderedCommands.length = count;
    let outIdx = 0;
    for (let b = 0; b < this.bucketKeys.length; b++) {
      const bucket = this.bucketMap.get(this.bucketKeys[b])!;
      for (let j = 0; j < bucket.length; j++) {
        this.orderedCommands[outIdx++] = bucket[j];
      }
    }

    // 2. Build Pass 1 (Multi-Light 2D Shadow Atlas: pack (spriteIdx, lightIdx) grouped by texture with radius culling!)
    const pass1Batches: PendingBatch[] = [];
    this.shadowItemsCount = 0;
    if (useShadows && targets && shadowedLightIndices.length > 0) {
      const shadowPipe = this.pipelines.get('shadow-cast')!;
      for (let i = 0; i < count; i++) {
        const c = this.orderedCommands[i];
        if (!c.castShadow) continue;

        const maxSpriteDim = Math.max(c.width, c.height);
        for (let sIdx = 0; sIdx < shadowedLightIndices.length; sIdx++) {
          const li = shadowedLightIndices[sIdx];
          const L = allLights[li];
          // Per-light 2D radius culling for point lights (massive speedup for N fireflies!)
          if (L.mode === 'point') {
            const dx = c.x - L.x;
            const dy = (c.y - c.height * 0.5) - L.y;
            const cullDist = L.radius * 2.4 + maxSpriteDim;
            if (dx * dx + dy * dy > cullDist * cullDist) continue;
          }

          const itemIdx = this.shadowItemsCount++;
          if (itemIdx >= this.shadowItemsCapacity) {
            this.ensureShadowItemsCapacity(itemIdx + 1);
          }
          this.shadowItemsData[itemIdx] = ((i << 8) | (li & 0xFF)) >>> 0;

          const prev = pass1Batches.at(-1);
          let reason: FlushReason | null = null;
          if (!prev) {
            reason = 'Pass start';
          } else if (forceSplit) {
            reason = 'Forced unbatched (Level B stress test)';
          } else if (prev.texture.texture !== c.texture.texture) {
            reason = 'Texture change (Level B @group(1) swap)';
          }

          if (reason || !prev) {
            pass1Batches.push({
              passIndex: 1,
              passName: `Pass 1 · Shadow Atlas (${shadowedLightIndices.length}L)`,
              pipeline: shadowPipe,
              texture: c.texture,
              layer: c.layer,
              layerName: 'Shadow Casters (Multi-Light)',
              firstInstance: itemIdx,
              count: 1,
              vertsPerInstance: 6,
              reason: reason ?? 'Pass start',
            });
          } else {
            prev.count++;
          }
        }
      }
      if (this.shadowItemsCount > 0) {
        this.device.queue.writeBuffer(this.shadowItemsBuffer, 0, this.shadowItemsData.buffer, 0, this.shadowItemsCount * 4);
      }
    }

    // 3. Build Pass 2 (Contact-Hardening Blur: shadowMaskTex -> shadowBlurredTex)
    const pass2Batches: PendingBatch[] = [];
    if (useShadows && targets) {
      pass2Batches.push({
        passIndex: 2,
        passName: 'Pass 2 · Shadow & AO Blur',
        pipeline: this.pipelines.get('shadow-blur')!,
        texture: targets.mask,
        layer: 2,
        layerName: 'Shadow Blur (Vogel Disk)',
        firstInstance: 0,
        count: 1,
        vertsPerInstance: 6,
        reason: 'Pass start',
      });
    }

    // 4. Build Pass 3 (Main Framebuffer with depth24plus Z-Test — 1 draw per layer/pipeline/texture!)
    const pass3Batches: PendingBatch[] = [];
    for (let i = 0; i < count; i++) {
      const c = this.orderedCommands[i];
      const pipe = this.pipelines.get(c.pipelineId)!;

      const prev = pass3Batches.at(-1);
      let reason: FlushReason | null = null;
      if (!prev) {
        reason = 'Pass start';
      } else if (forceSplit) {
        reason = 'Forced unbatched (Level B stress test)';
      } else if (prev.pipeline.id !== pipe.id) {
        reason = 'Shader / Pipeline change';
      } else if (prev.texture.texture !== c.texture.texture) {
        reason = 'Texture change (Level B @group(1) swap)';
      } else if (layerSplit && prev.layer !== c.layer) {
        reason = 'Layer split';
      }

      if (reason || !prev) {
        pass3Batches.push({
          passIndex: 3,
          passName: 'Pass 3 · Main Framebuffer (Z-Test)',
          pipeline: pipe,
          texture: c.texture,
          layer: c.layer,
          layerName: c.layerName,
          firstInstance: i,
          count: 1,
          vertsPerInstance: 6,
          reason: reason ?? 'Pass start',
        });
      } else {
        prev.count++;
      }
    }

    const p1Count = pass1Batches.length;
    const p2Count = pass2Batches.length;
    const totalBatches = p1Count + p2Count + pass3Batches.length;

    // 5. Pack all instances ONCE into the GPU storage buffer (including hardware Z-Test depth)
    this.ensureCapacity(count);
    const data = this.instanceData;

    for (let i = 0; i < count; i++) {
      const c = this.orderedCommands[i];
      const o = i * FLOATS_PER_INSTANCE;
      const tint = c.tint;
      // |volumeParam| encoding read by batch.wgsl: 0 = flat ground (receives shadow atlas + contact AO),
      // (0, 1.5) = upright WITH vertical Sprite AO, >= 1.5 = upright WITHOUT it. Upright non-casters use a
      // tiny non-zero depth so they are never shaded as ground.
      const isUpright = c.castShadow || c.upright;
      const volDepth = c.castShadow ? c.volumeDepth : (c.upright ? 0.01 : 0);
      const skipAoOffset = isUpright && !c.receiveSpriteAo ? 2.0 : 0.0;
      const packed = volDepth + skipAoOffset;
      const signedVolume = c.volumeShape === 'box' ? packed : -packed;

      // NDC Z in [0..1] (0 = front/closest, 1 = back/farthest)
      const layerBase = Math.max(0.02, 0.96 - c.layer * 0.16);
      const yNorm = Math.max(0, Math.min(1, (c.resolvedSortY + 1024) / 16384));
      const zDepth = c.ySort ? (layerBase - yNorm * 0.14) : layerBase;

      data[o + 0] = c.x;
      data[o + 1] = c.y;
      data[o + 2] = c.width;
      data[o + 3] = c.height;
      data[o + 4] = c.uv[0];
      data[o + 5] = c.uv[1];
      data[o + 6] = c.uv[2];
      data[o + 7] = c.uv[3];
      data[o + 8] = tint[0];
      data[o + 9] = tint[1];
      data[o + 10] = tint[2];
      data[o + 11] = tint[3];
      data[o + 12] = c.pivotX;
      data[o + 13] = c.pivotY;
      data[o + 14] = c.rotation;
      data[o + 15] = signedVolume;
      data[o + 16] = zDepth;
      data[o + 17] = c.shadowBase;
      data[o + 18] = c.unlit ? 1 : 0;
      // Shadow footprint X span packed as integer insets (1/1023 of the width): left * 1024 + right; 0 = full width
      const insetL = Math.round(Math.max(0, Math.min(1, c.shadowSpanX[0])) * 1023);
      const insetR = Math.round(Math.max(0, Math.min(1, 1 - c.shadowSpanX[1])) * 1023);
      data[o + 19] = insetL * 1024 + insetR;
    }

    const bytesUsed = count * BYTES_PER_INSTANCE;
    this.device.queue.writeBuffer(this.instanceBuffer, 0, data.buffer, 0, bytesUsed);

    // 6. Upload Globals uniform buffer (96 bytes)
    let renderFlags = lt.pixelQuantize ? 1 : 0;
    if (lt.flipNormalY) renderFlags |= 8;
    if (__DEBUG__ && this.showQuadBounds) renderFlags |= 2;
    if (__DEBUG__ && lt.showNormals) renderFlags |= 16;

    this.globalsData.set([
      params.screenW,
      params.screenH,
      params.cameraX,
      params.cameraY,
      params.zoom,
      params.time,
      params.pixelSnap ? 1 : 0,
      renderFlags,
      lightCount,
      atlasCols,
      atlasRows,
      lt.normalStrength,
      lt.blurRadius,
      lt.contactHardening,
      lt.contactBoost,
      lt.volumeDepthScale,
      useLighting ? lt.spriteAoStrength : 0,
      lt.spriteAoHeight,
      useLighting ? 1 : 0,
      0,
      lt.ambientColor[0], lt.ambientColor[1], lt.ambientColor[2], lt.ambientEnabled ? lt.ambientIntensity : 0,
    ]);
    this.device.queue.writeBuffer(this.globalsBuffer, 0, this.globalsData);

    const maxStep = (__DEBUG__ && this.stepLimit !== null)
      ? Math.max(0, Math.min(this.stepLimit, totalBatches))
      : totalBatches;

    let pipelineSwitches = 0;
    let bindGroupSwitches = 0;
    let executedDrawCalls = 0;
    let verticesDrawn = 0;
    const records: DrawCallRecord[] = [];

    const recordTelemetry = (
      bi: number,
      b: PendingBatch,
      willExecute: boolean,
      pipeSwitched: boolean,
      bgSwitched: boolean,
    ) => {
      if (!__DEBUG__) return;

      let yMin = Infinity, yMax = -Infinity;
      const uvSet = new Set<string>();
      const uvSamples: [number, number, number, number][] = [];
      const endInst = b.firstInstance + b.count;
      const stride = b.count > 256 ? Math.floor(b.count / 128) : 1;
      for (let ii = b.firstInstance; ii < endInst; ii += stride) {
        const spriteIdx = b.passIndex === 1 ? (this.shadowItemsData[ii] >>> 8) : ii;
        const cmd = this.orderedCommands[spriteIdx];
        if (!cmd) continue;
        if (cmd.y < yMin) yMin = cmd.y;
        if (cmd.y > yMax) yMax = cmd.y;
        if (uvSamples.length < 32 && !b.texture.id.startsWith('__gpu_')) {
          const key = `${cmd.uv[0].toFixed(4)},${cmd.uv[1].toFixed(4)},${cmd.uv[2].toFixed(4)},${cmd.uv[3].toFixed(4)}`;
          if (!uvSet.has(key)) {
            uvSet.add(key);
            uvSamples.push(cmd.uv);
          }
        }
      }

      records.push({
        index: bi,
        passIndex: b.passIndex,
        passName: b.passName,
        pipelineId: b.pipeline.id,
        shaderLabel: b.pipeline.shaderLabel,
        blendMode: b.pipeline.blendMode,
        targetFormat: b.pipeline.targetFormat,
        textureName: b.texture.name,
        normalMapName: b.texture.normalMap?.name ?? 'flat (1×1)',
        textureUrl: b.texture.url,
        isGpuTarget: b.texture.id.startsWith('__gpu_'),
        textureWidth: b.texture.width,
        textureHeight: b.texture.height,
        textureSize: `${b.texture.width}×${b.texture.height}`,
        layer: b.layer,
        layerName: b.layerName,
        firstInstance: b.firstInstance,
        instanceCount: b.count,
        vertsPerInstance: b.vertsPerInstance,
        vertexCount: b.count * b.vertsPerInstance,
        byteOffset: b.firstInstance * BYTES_PER_INSTANCE,
        byteLength: b.count * BYTES_PER_INSTANCE,
        yMin: Number.isFinite(yMin) ? yMin : 0,
        yMax: Number.isFinite(yMax) ? yMax : 0,
        uvSamples,
        flushReason: b.reason,
        pipelineSwitched: pipeSwitched,
        bindGroupSwitched: bgSwitched,
        executed: willExecute,
      });
    };

    // 7. Execute PASS 1: Offscreen Volumetric Shadow Mask
    // Runs (as a bare clear) even with zero casters, otherwise the atlas keeps the previous frame's shadows.
    if (useShadows && targets) {
      const pass1 = encoder.beginRenderPass({
        label: 'pass1-shadow-mask',
        colorAttachments: [{
          view: targets.mask.view,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      pass1.setBindGroup(0, this.pass12Group0BindGroup);
      bindGroupSwitches++;

      let boundPipe: string | null = null;
      let boundTex: GPUTexture | null = null;

      for (let i = 0; i < p1Count; i++) {
        const b = pass1Batches[i];
        const willExecute = i < maxStep;
        let pSw = false, bSw = false;

        if (willExecute) {
          if (boundPipe !== b.pipeline.id) {
            pass1.setPipeline(b.pipeline.gpuPipeline);
            boundPipe = b.pipeline.id;
            pipelineSwitches++;
            pSw = true;
          }
          if (boundTex !== b.texture.texture) {
            pass1.setBindGroup(1, this.getTextureBindGroup(b.texture));
            boundTex = b.texture.texture;
            bindGroupSwitches++;
            bSw = true;
          }
          pass1.draw(b.vertsPerInstance, b.count, 0, b.firstInstance);
          executedDrawCalls++;
          verticesDrawn += b.count * b.vertsPerInstance;
        }
        recordTelemetry(i, b, willExecute, pSw, bSw);
      }
      pass1.end();
    }

    // 8. Execute PASS 2: Contact-Hardening Blur (shadowMaskTex -> shadowBlurredTex)
    if (useShadows && targets && p2Count > 0) {
      const pass2 = encoder.beginRenderPass({
        label: 'pass2-shadow-blur',
        colorAttachments: [{
          view: targets.blurred.view,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      pass2.setBindGroup(0, this.pass12Group0BindGroup);
      bindGroupSwitches++;

      const b = pass2Batches[0];
      const globalIdx = p1Count;
      const willExecute = globalIdx < maxStep;
      if (willExecute) {
        pass2.setPipeline(b.pipeline.gpuPipeline);
        pass2.setBindGroup(1, this.getTextureBindGroup(b.texture));
        pass2.draw(6, 1, 0, 0);
        pipelineSwitches++;
        bindGroupSwitches++;
        executedDrawCalls++;
        verticesDrawn += 6;
      }
      recordTelemetry(globalIdx, b, willExecute, willExecute, willExecute);
      pass2.end();

      if (__DEBUG__) {
        const previewTarget = maxStep <= p1Count ? targets.mask : targets.blurred;
        this.maybeScheduleShadowReadback(encoder, previewTarget);
      }
    }

    // 8b. God rays, half resolution (shadow atlases or caster silhouettes); blended onto the frame after Pass 3
    const showsAtlasPreview = __DEBUG__ && (lt.showRawMask || (maxStep >= 1 && maxStep <= p1Count + p2Count));
    const godrays = this.godrays && useShadows && targets && lt.godraysEnabled && lt.godrayAlpha > 0 &&
      !showsAtlasPreview
      ? this.ensureGodrayResources(params.screenW, params.screenH, targets.mask, targets.blurred)
      : null;
    if (godrays) {
      const p = godrays.paramsData;
      p[0] = lt.godrayMode === 'silhouette' ? 2 : lt.godrayMode === 'blur' ? 1 : 0;
      p[1] = lt.godrayAlpha;
      p[2] = Math.max(1, Math.min(250, lt.godrayHeight));
      p[3] = lt.godrayDust;
      p[4] = lt.godrayColor[0];
      p[5] = lt.godrayColor[1];
      p[6] = lt.godrayColor[2];
      p[7] = Math.max(0, GODRAY_BLENDS.indexOf(lt.godrayBlend));
      p[8] = Math.max(0, lt.godrayBlur);
      p[9] = lt.godrayInvert ? 1 : 0;
      p[10] = lt.godrayAlign === 'ray' ? 1 : 0;
      p[11] = (lt.godrayAngle * Math.PI) / 180;
      this.device.queue.writeBuffer(godrays.paramsBuffer, 0, p);
      for (let li = 0; li < lightCount; li++) godrays.lightMaskData[li] = allLights[li].godRays === false ? 0 : 1;
      this.device.queue.writeBuffer(godrays.lightMaskBuffer, 0, godrays.lightMaskData, 0, lightCount);

      // Silhouette mode: the shadow casters' screen silhouettes (one draw per run of casters sharing a texture)
      if (lt.godrayMode === 'silhouette') {
        const silPass = encoder.beginRenderPass({
          label: 'godrays-silhouette',
          colorAttachments: [{
            view: godrays.silhouetteView!,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          }],
        });
        const silPipe = this.pipelines.get('godray-silhouette');
        if (silPipe) {
          silPass.setPipeline(silPipe.gpuPipeline);
          silPass.setBindGroup(0, this.pass12Group0BindGroup);
          let runStart = -1;
          let runTex: TextureInfo | null = null;
          const flush = (end: number) => {
            if (runTex && runStart >= 0 && end > runStart) {
              silPass.setBindGroup(1, this.getTextureBindGroup(runTex));
              silPass.draw(6, end - runStart, 0, runStart);
            }
          };
          for (let i = 0; i < count; i++) {
            const c = this.orderedCommands[i];
            if (!c.castShadow) {
              flush(i);
              runStart = -1;
              runTex = null;
              continue;
            }
            if (runTex === null || runTex.texture !== c.texture.texture) {
              flush(i);
              runStart = i;
              runTex = c.texture;
            }
          }
          flush(count);
        }
        silPass.end();
      }

      const raysPass = encoder.beginRenderPass({
        label: 'godrays-half-res',
        colorAttachments: [{
          view: godrays.targetView!,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      raysPass.setPipeline(godrays.raysPipeline);
      raysPass.setBindGroup(0, godrays.group0!);
      raysPass.draw(3);
      raysPass.end();
    }

    // 9. Execute PASS 3: Main Framebuffer with depth24plus Z-Test
    const depthView = this.ensureDepthTarget(params.screenW, params.screenH);
    const pass3 = encoder.beginRenderPass({
      label: 'pass3-main-scene',
      colorAttachments: [{
        view: mainTargetView,
        clearValue: params.clearColor,
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // Debug raw offscreen visualization (when "Show raw shadow buffer" is checked OR stepping Pass 1/2)
    const showOffscreenPreview = __DEBUG__ && useShadows && targets &&
      this.previewGlobalsBuffer && this.previewGroup0BindGroup && this.pipelines.has('shadow-raw-preview') &&
      (lt.showRawMask || (maxStep >= 1 && maxStep <= p1Count + p2Count));

    if (showOffscreenPreview && targets) {
      const previewGlobals = new Float32Array(this.globalsData);
      previewGlobals[7] = renderFlags | 4; // bit 2 = raw mask visualization
      this.device.queue.writeBuffer(this.previewGlobalsBuffer!, 0, previewGlobals);

      const previewTex = (maxStep >= 1 && maxStep <= p1Count) || lt.showRawMask ? targets.mask : targets.blurred;
      pass3.setBindGroup(0, this.previewGroup0BindGroup!);
      pass3.setPipeline(this.pipelines.get('shadow-raw-preview')!.gpuPipeline);
      pass3.setBindGroup(1, this.getTextureBindGroup(previewTex));
      pass3.draw(6, 1, 0, 0);

      for (let k = 0; k < pass3Batches.length; k++) {
        recordTelemetry(p1Count + p2Count + k, pass3Batches[k], false, false, false);
      }
    } else {
      pass3.setBindGroup(0, useShadows ? this.pass3Group0BindGroup : this.pass12Group0BindGroup);
      bindGroupSwitches++;

      let boundPipe: string | null = null;
      let boundTex: GPUTexture | null = null;

      for (let k = 0; k < pass3Batches.length; k++) {
        const globalIdx = p1Count + p2Count + k;
        const b = pass3Batches[k];
        const willExecute = globalIdx < maxStep;
        let pSw = false, bSw = false;

        if (willExecute) {
          if (boundPipe !== b.pipeline.id) {
            pass3.setPipeline(b.pipeline.gpuPipeline);
            boundPipe = b.pipeline.id;
            pipelineSwitches++;
            pSw = true;
          }
          if (boundTex !== b.texture.texture) {
            pass3.setBindGroup(1, this.getTextureBindGroup(b.texture));
            boundTex = b.texture.texture;
            bindGroupSwitches++;
            bSw = true;
          }
          pass3.draw(b.vertsPerInstance, b.count, 0, b.firstInstance);
          executedDrawCalls++;
          verticesDrawn += b.count * b.vertsPerInstance;
        }
        recordTelemetry(globalIdx, b, willExecute, pSw, bSw);
      }
    }
    pass3.end();

    // 10. God rays composite: blurred upscale of the half-res ray amount, blended in the god ray color (godrayBlend)
    if (godrays) {
      const compositePass = encoder.beginRenderPass({
        label: 'godrays-composite',
        colorAttachments: [{ view: mainTargetView, loadOp: 'load', storeOp: 'store' }],
      });
      compositePass.setPipeline(godrays.compositePipelines[lt.godrayBlend] ?? godrays.compositePipelines.alpha);
      compositePass.setBindGroup(0, godrays.group0!);
      compositePass.setBindGroup(1, godrays.group1!);
      compositePass.draw(3);
      compositePass.end();
    }

    if (__DEBUG__) {
      this.lastStats = {
        totalSprites: count,
        totalBatches,
        pass1Batches: p1Count,
        pass2Batches: p2Count,
        pass3Batches: pass3Batches.length,
        activeLights: lightCount,
        shadowAtlasSize: targets ? `${targets.mask.width}×${targets.mask.height} (${atlasCols}×${atlasRows})` : '—',
        executedDrawCalls,
        pipelineSwitches,
        bindGroupSwitches,
        verticesDrawn,
        bufferCapacity: this.instanceCapacity,
        bufferBytesUsed: bytesUsed,
        cpuRecordMs: performance.now() - t0,
        drawCalls: records,
      };
    }

    return this.lastStats;
  }

  private maybeScheduleShadowReadback(encoder: GPUCommandEncoder, target: TextureInfo): void {
    if (!__DEBUG__ || !this.wantShadowReadback || this.readbackInFlight) return;
    const now = performance.now();
    if (now - this.lastReadbackTime < 150) return;

    const w = target.width;
    const h = target.height;
    const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
    const requiredBytes = bytesPerRow * h;

    if (!this.readbackBuffer || this.readbackBufferSize < requiredBytes) {
      this.readbackBuffer?.destroy();
      this.readbackBuffer = this.device.createBuffer({
        label: 'shadow-inspector-readback',
        size: requiredBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      this.readbackBufferSize = requiredBytes;
    }

    encoder.copyTextureToBuffer(
      { texture: target.texture },
      { buffer: this.readbackBuffer, bytesPerRow, rowsPerImage: h },
      [w, h],
    );

    const buf = this.readbackBuffer;
    this.readbackInFlight = true;
    this.lastReadbackTime = now;

    window.setTimeout(async () => {
      try {
        await buf.mapAsync(GPUMapMode.READ, 0, requiredBytes);
        const mapped = new Uint8Array(buf.getMappedRange(0, requiredBytes));
        const step = Math.max(1, Math.floor(Math.max(w, h) / 360));
        const pw = Math.max(1, Math.floor(w / step));
        const ph = Math.max(1, Math.floor(h / step));
        const img = new ImageData(pw, ph);
        const dst = img.data;

        for (let py = 0; py < ph; py++) {
          const rowStart = py * step * bytesPerRow;
          for (let px = 0; px < pw; px++) {
            const si = rowStart + px * step * 4;
            const r = mapped[si];
            const g = mapped[si + 1];
            const b = mapped[si + 2];
            const di = (py * pw + px) * 4;
            if (r > 0 || g > 0 || b > 0) {
              dst[di] = Math.min(255, Math.round(r * 0.88));
              dst[di + 1] = Math.min(255, Math.round(g * 0.85));
              dst[di + 2] = Math.min(255, Math.round(b * 0.95));
              dst[di + 3] = 255;
            }
          }
        }
        buf.unmap();
        this.shadowPreviewImageData = img;
      } catch {
        // Safe to ignore if buffer resized mid-flight
      } finally {
        this.readbackInFlight = false;
      }
    }, 0);
  }
}
