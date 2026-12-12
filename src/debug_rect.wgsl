// __DEBUG__-only flat unlit overlay shader (renders tile collision grid & AABBs in 1 instanced draw call).
// Uses localUv to draw a crisp 1px border + translucent fill with zero extra textures or pipelines.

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

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) tint    : vec4f,
  @location(1) localPx : vec2f,
  @location(2) sizePx  : vec2f,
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
  let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
  var screenPx = (worldPos - camPos) * g.zoom + g.screenSize * 0.5;
  if (g.pixelSnap > 0.5) {
    screenPx = round(screenPx);
  }
  let ndc = screenPx / g.screenSize * 2.0 - 1.0;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, 0.02, 1.0);
  out.tint = s.tint;
  out.localPx = corner * s.size * g.zoom;
  out.sizePx = s.size * g.zoom;
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  let dEdge = min(
    min(in.localPx.x, in.sizePx.x - in.localPx.x),
    min(in.localPx.y, in.sizePx.y - in.localPx.y),
  );
  let isBorder = dEdge < 1.25;
  let a = select(in.tint.a * 0.34, min(1.0, in.tint.a * 0.92), isBorder);
  return vec4f(in.tint.rgb, a);
}
