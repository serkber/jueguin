// God rays, silhouette technique, step 1: screen-space silhouette mask of the shadow casters as drawn (sprite alpha),
// into the half-resolution godraySilhouette target (R = coverage, MAX blend). godrays.wgsl then smears it along the
// light (fs_rays, mode 2) and blurs + blends it over the frame (fs_composite).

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
  shadowBase  : f32,
  unlit       : f32,
  shadowSpanX : f32,
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv : vec2f,
  @location(1) alpha : f32,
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

  // Same placement as batch.wgsl (pivot, rotation, snapped camera)
  let local = (corner - s.pivot) * s.size;
  let c = cos(s.rotation);
  let sn = sin(s.rotation);
  let rotated = vec2f(local.x * c - local.y * sn, local.x * sn + local.y * c);
  let worldPos = s.pos + rotated;
  let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
  let screenPx = (worldPos - camPos) * g.zoom + g.screenSize * 0.5;
  let ndc = screenPx / g.screenSize * 2.0 - 1.0;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = mix(s.uvRect.xy, s.uvRect.zw, corner);
  out.alpha = s.tint.a;
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  let a = textureSampleLevel(spriteTex, nearestSamp, in.uv, 0.0).a * in.alpha;
  if (a < 0.15) {
    discard;
    return vec4f(0.0);
  }
  return vec4f(1.0, 0.0, 0.0, 1.0);
}
