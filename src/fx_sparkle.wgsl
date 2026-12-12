// Additive sprite shader (firefly sparkles, src/fireflies.ts): the sprite's own shape (texture alpha) tinted and
// added on top, unlit. Same Globals / SpriteInstance layout and vertex stage as fx_glow.wgsl, which instead draws a
// radial orb that ignores most of the texture.

struct Globals {
  screenSize       : vec2f,
  cameraPos        : vec2f,
  zoom             : f32,
  time             : f32,
  pixelSnap        : f32,
  renderFlags      : f32,
  lightCount       : f32,
  atlasCols        : f32,
  atlasRows        : f32,
  normalStrength   : f32,
  shadowBlur       : f32,
  contactHard      : f32,
  contactBoost     : f32,
  volumeDepthScale : f32,
  spriteAoStrength : f32,
  spriteAoHeight   : f32,
  lightingEnabled  : f32,
  _pad0            : f32,
  ambientColor     : vec4f,
};

struct SpriteInstance {
  pos         : vec2f,
  size        : vec2f,
  uvRect      : vec4f,
  tint        : vec4f,
  pivot       : vec2f,
  rotation    : f32,
  volumeParam : f32,
  depth       : f32,
  shadowBase  : f32, // world px from sprite bottom edge to shadow footprint base
  unlit       : f32, // 1 = albedo * tint only, ignoring all lighting (batch.wgsl)
  shadowSpanX : f32, // shadow footprint X insets (1/1023 of width): left * 1024 + right; 0 = full width
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv      : vec2f,
  @location(1) tint    : vec4f,
  @location(2) localUv : vec2f,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vi : u32,
  @builtin(instance_index) ii : u32,
) -> VsOut {
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vi];
  let s = sprites[ii];

  let local = (corner - s.pivot) * s.size;
  let worldPos = s.pos + local;
  let screenPx = (worldPos - g.cameraPos) * g.zoom + g.screenSize * 0.5;
  let ndc = screenPx / g.screenSize * 2.0 - 1.0;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, s.depth, 1.0);
  out.uv = mix(s.uvRect.xy, s.uvRect.zw, corner);
  out.tint = s.tint;
  out.localUv = corner;
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  // textureSampleLevel: pixel art has no mips, and this keeps uniformity analysis happy if a branch is added later
  let tex = textureSampleLevel(spriteTex, nearestSamp, in.uv, 0.0);
  let a = tex.a * in.tint.a;
  return vec4f(tex.rgb * in.tint.rgb * a, a);
}
