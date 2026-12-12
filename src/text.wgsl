// Text rendering from a single-channel glyph atlas (see src/glyphAtlas.ts).
// One instanced quad per glyph, so every glyph can be animated independently in the vertex shader.
// The atlas stores 0.5 at the glyph edge and (value - 0.5) * 2 * spread = signed distance in atlas px
// (positive inside). Fill, outline, glow and drop shadow are all derived from that distance.

struct TextUniforms {
  viewport: vec2f,        // canvas size in physical px
  atlasSize: vec2f,       // atlas size in px
  fillColor: vec4f,       // straight alpha
  outlineColor: vec4f,
  glowColor: vec4f,
  shadowColor: vec4f,
  spread: f32,            // distance encoded at value 0 / 1, in atlas px
  weight: f32,            // edge offset in atlas px (> 0 = bolder)
  outlineWidth: f32,      // atlas px
  glowRadius: f32,        // atlas px beyond the outline
  shadowOffset: vec2f,    // atlas px
  shadowSoftness: f32,    // atlas px
  time: f32,              // seconds
  wave: f32,              // per-glyph animation amount (0 = static)
  viewMode: f32,          // 0 = styled text, 1 = raw field, 2 = raw field + distance contours
  scale: f32,             // screen px per atlas px
  hollow: f32,            // 1 = draw outline / glow only outside the layer beneath (to view effects alone)
  origin: vec2f,          // screen-space position of layout (0, 0)
  _pad1: vec2f,
};

@group(0) @binding(0) var<uniform> u: TextUniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(1) @binding(0) var atlasTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,                     // atlas px
  @location(1) @interpolate(flat) cell: vec4f, // atlas px (u0, v0, u1, v1), clamps offset samples to the glyph
};

@vertex
fn vs_main(
  @builtin(vertex_index) vi: u32,
  @location(0) rect: vec4f,    // layout px: x, y, w, h
  @location(1) uvRect: vec4f,  // atlas px: u0, v0, u1, v1
  @location(2) params: vec2f,  // x = glyph index in its line block
) -> VsOut {
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let c = corners[vi];

  // Per-glyph animation: bounce + sway around the cell centre.
  let phase = u.time * 4.0 - params.x * 0.45;
  let bounce = sin(phase) * u.wave * 6.0;
  let angle = sin(phase * 0.8) * u.wave * 0.15;
  let halfSize = rect.zw * 0.5;
  let local = (c - 0.5) * rect.zw;
  let cs = cos(angle);
  let sn = sin(angle);
  let rotated = vec2f(local.x * cs - local.y * sn, local.x * sn + local.y * cs);
  let layoutPos = rect.xy + halfSize + rotated - vec2f(0.0, bounce);

  let screen = u.origin + layoutPos * u.scale;
  var out: VsOut;
  out.pos = vec4f(screen.x / u.viewport.x * 2.0 - 1.0, 1.0 - screen.y / u.viewport.y * 2.0, 0.0, 1.0);
  out.uv = mix(uvRect.xy, uvRect.zw, c);
  out.cell = uvRect;
  return out;
}

fn sampleField(uvPx: vec2f) -> f32 {
  return textureSampleLevel(atlasTex, atlasSampler, uvPx / u.atlasSize, 0.0).r;
}

fn toDist(v: f32) -> f32 {
  return (v - 0.5) * 2.0 * u.spread;
}

// Premultiplied "over".
fn over(src: vec4f, dst: vec4f) -> vec4f {
  return src + dst * (1.0 - src.a);
}

fn layer(color: vec4f, coverage: f32) -> vec4f {
  let a = color.a * coverage;
  return vec4f(color.rgb * a, a);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4f {
  // Atlas px covered by one screen px: the antialiasing width at any zoom (computed before any branch).
  let px = max(length(fwidth(in.uv)) * 0.70710678, 1e-4);

  let raw = sampleField(in.uv);
  let dist = toDist(raw);

  if (u.viewMode >= 0.5) {
    var col = vec3f(raw);
    if (u.viewMode >= 1.5) {
      // Contours every 2 atlas px (blue) and the 0.5 edge (red). In a true SDF they are evenly spaced.
      let band = abs(fract(dist * 0.5 + 0.5) - 0.5) * 2.0;
      let contour = 1.0 - saturate(band / px - 0.5);
      col = mix(col, vec3f(0.25, 0.55, 1.0), contour * 0.8);
      let edge = 1.0 - saturate(abs(dist) / px - 0.5);
      col = mix(col, vec3f(1.0, 0.2, 0.15), edge);
    }
    return vec4f(col, 1.0);
  }

  let d = dist + u.weight;
  let fillA = saturate(d / px + 0.5);
  let outer = d + u.outlineWidth;
  let outlineA = saturate(outer / px + 0.5);
  let glowA = select(0.0, pow(saturate(1.0 + outer / max(u.glowRadius, 1e-3)), 2.0), u.glowRadius > 0.0);

  let shadowUv = clamp(in.uv - u.shadowOffset, in.cell.xy, in.cell.zw);
  let ds = toDist(sampleField(shadowUv)) + u.weight + u.outlineWidth;
  let soft = max(u.shadowSoftness, px);
  let shadowA = smoothstep(-soft, soft, ds);

  let hollow = u.hollow > 0.5;
  let outlineRing = select(outlineA, outlineA * (1.0 - fillA), hollow);
  let glowRing = select(glowA, glowA * (1.0 - outlineA), hollow);

  var col = layer(u.shadowColor, shadowA);
  col = over(layer(u.glowColor, glowRing), col);
  col = over(layer(u.outlineColor, outlineRing), col);
  col = over(layer(u.fillColor, fillA), col);
  return col;
}
