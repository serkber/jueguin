// In-game screen-space text from a baked glyph distance-field atlas (see src/textRenderer.ts).
// One instanced quad per glyph; every glyph carries its own transform and effect parameters, so text
// can be animated glyph by glyph (enter / exit effects, typewriter, wobble...).
// Atlas encoding: (value - 0.5) * 2 * spread = signed distance in atlas px, positive inside.

struct TextUniforms {
  viewport: vec2f,        // render target size in px
  atlasSize: vec2f,       // atlas size in px
  fillColor: vec4f,       // straight alpha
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

@group(0) @binding(0) var<uniform> u: TextUniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(0) @binding(2) var atlasTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,                        // atlas px
  @location(1) @interpolate(flat) cell: vec4f,   // atlas px (u0, v0, u1, v1)
  @location(2) @interpolate(flat) fx: vec4f,     // alpha, weight, blur, dissolve
  @location(3) @interpolate(flat) seed: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vi: u32,
  @location(0) rect: vec4f,       // layout px: x, y, w, h
  @location(1) uvRect: vec4f,     // atlas px: u0, v0, u1, v1
  @location(2) xform: vec4f,      // offset x, offset y (layout px), scale, rotation (rad)
  @location(3) fx: vec4f,         // alpha, weight (atlas px), blur (atlas px), dissolve (0..1)
) -> VsOut {
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let c = corners[vi];
  let local = (c - 0.5) * rect.zw * xform.z;
  let cs = cos(xform.w);
  let sn = sin(xform.w);
  let rotated = vec2f(local.x * cs - local.y * sn, local.x * sn + local.y * cs);
  let layoutPos = rect.xy + rect.zw * 0.5 + rotated + xform.xy;
  let screen = u.origin + layoutPos * u.scale;

  var out: VsOut;
  out.pos = vec4f(screen.x / u.viewport.x * 2.0 - 1.0, 1.0 - screen.y / u.viewport.y * 2.0, 0.0, 1.0);
  out.uv = mix(uvRect.xy, uvRect.zw, c);
  out.cell = uvRect;
  out.fx = fx;
  out.seed = rect.x * 0.137 + rect.y * 0.071;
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
  let alpha = in.fx.x;
  let weight = in.fx.y;
  let soft = px + in.fx.z;
  let dissolve = in.fx.w;

  let d = toDist(in.uv) + weight;
  let fillA = smoothstep(-soft, soft, d);
  let outer = d + u.outlineWidth;
  let outlineA = smoothstep(-soft, soft, outer);
  let glowA = select(0.0, pow(saturate(1.0 + outer / max(u.glowRadius, 1e-3)), 2.0), u.glowRadius > 0.0);

  let shadowUv = clamp(in.uv - u.shadowOffset, in.cell.xy, in.cell.zw);
  let ds = toDist(shadowUv) + weight + u.outlineWidth;
  let shadowSoft = max(u.shadowSoftness, px) + in.fx.z;
  let shadowA = smoothstep(-shadowSoft, shadowSoft, ds);

  // Blocky dissolve: each noise block disappears once `dissolve` passes its value; blocks about to go burn.
  let n = hash12(floor(in.uv / u.dissolveCell) + vec2f(in.seed, in.seed * 1.7));
  let keep = select(1.0, step(dissolve, n), dissolve > 0.0);
  let burn = select(0.0, 1.0 - saturate((n - dissolve) / 0.18), dissolve > 0.0);

  let fillCol = mix(u.fillColor.rgb, u.glowColor.rgb * 1.4, burn);
  let outlineCol = mix(u.outlineColor.rgb, u.glowColor.rgb * 0.8, burn);

  var col = layer(u.shadowColor.rgb, shadowA * u.shadowColor.a * (1.0 - dissolve));
  col = over(layer(u.glowColor.rgb, glowA * u.glowColor.a * keep), col);
  col = over(layer(outlineCol, outlineA * u.outlineColor.a * keep), col);
  col = over(layer(fillCol, fillA * u.fillColor.a * keep), col);
  return col * alpha;
}
