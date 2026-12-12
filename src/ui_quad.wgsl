// Screen-space pixel-art UI quad shader: supports crisp nearest-neighbor 9-slice boxes (medium-box, little-box),
// regular pixel-art sprites (portraits), and solid tinted rectangles (when bound to a 1x1 white texture).

struct UiUniforms {
  viewport: vec2f, // screen width, height in physical px
  _pad: vec2f,
};

// 3 x vec4f = 12 floats (48 B) per quad
struct UiQuad {
  rect: vec4f,   // screen px: x, y, w, h
  params: vec4f, // texW, texH, sliceSrcPx (0 = plain sprite), pixelScale (screen px per border texel)
  tint: vec4f,   // straight-alpha RGBA multiplier
};

@group(0) @binding(0) var<uniform> u: UiUniforms;
@group(0) @binding(1) var nearestSamp: sampler;
@group(0) @binding(2) var<storage, read> quads: array<UiQuad>;

@group(1) @binding(0) var uiTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) localPx: vec2f,
  @location(1) @interpolate(flat) idx: u32,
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
  let q = quads[ii];
  let c = corners[vi];
  let localPx = c * q.rect.zw;
  let screen = q.rect.xy + localPx;

  var out: VsOut;
  out.pos = vec4f(screen.x / u.viewport.x * 2.0 - 1.0, 1.0 - screen.y / u.viewport.y * 2.0, 0.0, 1.0);
  out.localPx = localPx;
  out.idx = ii;
  return out;
}

fn mapNineSliceAxis(p: f32, dstLen: f32, srcLen: f32, sliceSrc: f32, scale: f32) -> f32 {
  if (sliceSrc <= 0.0) {
    return (p / max(dstLen, 1e-4)) * srcLen;
  }
  let bDst = min(sliceSrc * scale, dstLen * 0.5);
  if (p < bDst) {
    return (p / max(bDst, 1e-4)) * sliceSrc;
  }
  if (p > dstLen - bDst) {
    return srcLen - ((dstLen - p) / max(bDst, 1e-4)) * sliceSrc;
  }
  let midDst = max(dstLen - 2.0 * bDst, 1e-4);
  let midSrc = max(srcLen - 2.0 * sliceSrc, 0.0);
  return sliceSrc + ((p - bDst) / midDst) * midSrc;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4f {
  let q = quads[in.idx];
  let texSize = max(q.params.xy, vec2f(1.0));
  let sliceSrc = q.params.z;
  let scale = max(1.0, q.params.w);

  let tx = mapNineSliceAxis(in.localPx.x, q.rect.z, texSize.x, sliceSrc, scale);
  let ty = mapNineSliceAxis(in.localPx.y, q.rect.w, texSize.y, sliceSrc, scale);
  let uv = clamp(vec2f(tx, ty) / texSize, vec2f(0.0), vec2f(1.0));

  let sample = textureSampleLevel(uiTex, nearestSamp, uv, 0.0);
  return sample * q.tint;
}
