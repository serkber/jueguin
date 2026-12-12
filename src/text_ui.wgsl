// In-game screen-space text from a baked glyph distance-field atlas (see src/textRenderer.ts).
// One instanced quad per glyph; every glyph carries its own transform, colour and SDF effect overrides
// in a storage buffer so every property of the text system can be animated independently per letter.
// Atlas encoding: (value - 0.5) * 2 * spread = signed distance in atlas px, positive inside.

struct TextUniforms {
  viewport: vec2f,        // render target size in px
  atlasSize: vec2f,       // atlas size in px
  fillColor: vec4f,       // straight alpha (base style defaults)
  outlineColor: vec4f,
  glowColor: vec4f,       // also the colour of the dissolve embers
  shadowColor: vec4f,
  spread: f32,
  outlineWidth: f32,      // atlas px
  glowRadius: f32,        // atlas px beyond the outline
  shadowSoftness: f32,    // atlas px
  shadowOffset: vec2f,    // atlas px
  dissolveCell: f32,      // atlas px per dissolve noise block (blocky, pixel-art dissolve)
  scale: f32,             // screen px per atlas px
  origin: vec2f,          // screen px of layout (0, 0)
  _pad: vec2f,
};

// 10 x vec4f = 40 floats (160 B) per glyph. Negative sentinel values fall back to TextUniforms.
struct GlyphGpu {
  rect: vec4f,            // [0..3]   layout px: x, y, w, h
  uvRect: vec4f,          // [4..7]   atlas px: u0, v0, u1, v1
  xform: vec4f,           // [8..11]  offsetX, offsetY (layout px), scaleX, scaleY
  rotFx: vec4f,           // [12..15] rotation (rad), alpha, weight (atlas px), blur (atlas px)
  fillColor: vec4f,       // [16..19] rgb + alpha; alpha < 0 => u.fillColor
  outlineColor: vec4f,    // [20..23] rgb + alpha; alpha < 0 => u.outlineColor
  glowColor: vec4f,       // [24..27] rgb + alpha; alpha < 0 => u.glowColor
  shadowColor: vec4f,     // [28..31] rgb + alpha; alpha < 0 => u.shadowColor
  layerParams: vec4f,     // [32..35] outlineWidth (<0 => u), glowRadius (<0 => u), shadowSoftness (<0 => u), dissolveCell (<0 => u)
  shadowDis: vec4f,       // [36..39] shadowOffset.x, shadowOffset.y, hasShadowOffset (>0.5 => override), dissolve (0..1)
};

@group(0) @binding(0) var<uniform> u: TextUniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(0) @binding(2) var atlasTex: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> glyphs: array<GlyphGpu>;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,                      // atlas px
  @location(1) @interpolate(flat) idx: u32,
  @location(2) @interpolate(flat) seed: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vi: u32,
  @builtin(instance_index) ii: u32,
) -> VsOut {
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let g = glyphs[ii];
  let c = corners[vi];
  let local = (c - 0.5) * g.rect.zw * g.xform.zw;
  let cs = cos(g.rotFx.x);
  let sn = sin(g.rotFx.x);
  let rotated = vec2f(local.x * cs - local.y * sn, local.x * sn + local.y * cs);
  let layoutPos = g.rect.xy + g.rect.zw * 0.5 + rotated + g.xform.xy;
  let screen = u.origin + layoutPos * u.scale;

  var out: VsOut;
  out.pos = vec4f(screen.x / u.viewport.x * 2.0 - 1.0, 1.0 - screen.y / u.viewport.y * 2.0, 0.0, 1.0);
  out.uv = mix(g.uvRect.xy, g.uvRect.zw, c);
  out.idx = ii;
  out.seed = g.rect.x * 0.137 + g.rect.y * 0.071;
  return out;
}

fn toDist(uvPx: vec2f) -> f32 {
  let v = textureSampleLevel(atlasTex, atlasSampler, uvPx / u.atlasSize, 0.0).r;
  return (v - 0.5) * 2.0 * u.spread;
}

fn hash12(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453);
}

fn over(src: vec4f, dst: vec4f) -> vec4f {
  return src + dst * (1.0 - src.a);
}

fn layer(color: vec3f, a: f32) -> vec4f {
  return vec4f(color * a, a);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4f {
  // Atlas px per screen px (computed before any branch: derivatives need uniform control flow).
  let px = max(length(fwidth(in.uv)) * 0.70710678, 1e-4);
  let g = glyphs[in.idx];

  let alpha = g.rotFx.y;
  let weight = g.rotFx.z;
  let soft = px + g.rotFx.w;
  let dissolve = g.shadowDis.w;

  let fillColor = select(u.fillColor, g.fillColor, g.fillColor.a >= 0.0);
  let outlineColor = select(u.outlineColor, g.outlineColor, g.outlineColor.a >= 0.0);
  let glowColor = select(u.glowColor, g.glowColor, g.glowColor.a >= 0.0);
  let shadowColor = select(u.shadowColor, g.shadowColor, g.shadowColor.a >= 0.0);

  let outlineWidth = select(u.outlineWidth, g.layerParams.x, g.layerParams.x >= 0.0);
  let glowRadius = select(u.glowRadius, g.layerParams.y, g.layerParams.y >= 0.0);
  let shadowSoftBase = select(u.shadowSoftness, g.layerParams.z, g.layerParams.z >= 0.0);
  let dissolveCell = max(0.5, select(u.dissolveCell, g.layerParams.w, g.layerParams.w >= 0.0));
  let shadowOffset = select(u.shadowOffset, g.shadowDis.xy, g.shadowDis.z > 0.5);

  let d = toDist(in.uv) + weight;
  let fillA = smoothstep(-soft, soft, d);
  let outer = d + outlineWidth;
  let outlineA = smoothstep(-soft, soft, outer);
  let glowA = select(0.0, pow(saturate(1.0 + outer / max(glowRadius, 1e-3)), 2.0), glowRadius > 0.0);

  let shadowUv = clamp(in.uv - shadowOffset, g.uvRect.xy, g.uvRect.zw);
  let ds = toDist(shadowUv) + weight + outlineWidth;
  let shadowSoft = max(shadowSoftBase, px) + g.rotFx.w;
  let shadowA = smoothstep(-shadowSoft, shadowSoft, ds);

  // Blocky dissolve: each noise block disappears once `dissolve` passes its value; blocks about to go burn.
  let n = hash12(floor(in.uv / dissolveCell) + vec2f(in.seed, in.seed * 1.7));
  let keep = select(1.0, step(dissolve, n), dissolve > 0.0);
  let burn = select(0.0, 1.0 - saturate((n - dissolve) / 0.18), dissolve > 0.0);

  let fillCol = mix(fillColor.rgb, glowColor.rgb * 1.4, burn);
  let outlineCol = mix(outlineColor.rgb, glowColor.rgb * 0.8, burn);

  var col = layer(shadowColor.rgb, shadowA * shadowColor.a * (1.0 - dissolve));
  col = over(layer(glowColor.rgb, glowA * glowColor.a * keep), col);
  col = over(layer(outlineCol, outlineA * outlineColor.a * keep), col);
  col = over(layer(fillCol, fillA * fillColor.a * keep), col);
  return col * alpha;
}
