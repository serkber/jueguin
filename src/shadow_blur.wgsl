// Pass 2: Multi-Light Contact-Hardening Shadow & Contact-AO Blur Pass (1 fullscreen draw for ALL N atlas tiles!).
// Reads Pass 1's raw offscreen shadowMaskTex atlas (@group(1) @binding(0))
// and writes the blurred (R = shadow [0..1], G = contactAO [0..1]) into shadowBlurredTex atlas,
// strictly clamping blur taps inside each light's atlas tile to prevent cross-tile bleeding.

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
  _pad2       : f32,
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;

@group(1) @binding(0) var shadowMaskTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv : vec2f,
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
  let c = corners[vi];
  let _keepLayout = sprites[ii].pos.x;

  var out : VsOut;
  out.clipPos = vec4f(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
  out.uv = c;
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  let flags = u32(g.renderFlags);
  let quantize = (flags & 1u) != 0u;

  let grid = vec2f(max(g.atlasCols, 1.0), max(g.atlasRows, 1.0));
  let cell = min(floor(in.uv * grid), grid - vec2f(1.0));
  let tileMin = cell / grid;
  let tileMax = (cell + vec2f(1.0)) / grid;
  let texDims = vec2f(textureDimensions(shadowMaskTex));
  let halfTexel = 0.5 / max(texDims, vec2f(1.0));
  let clampMin = tileMin + halfTexel;
  let clampMax = tileMax - halfTexel;

  var baseUv = clamp(in.uv, clampMin, clampMax);
  if (quantize) {
    // Snap to the center of the WORLD pixel under this fragment. The grid must be anchored to world space
    // (same camera transform as shadow_cast.wgsl), not to the screen origin: a screen-anchored grid slides
    // against the world whenever the camera moves by a sub-art-pixel step, making the quantized penumbra
    // crawl and flicker.
    let localUv = (baseUv - tileMin) * grid;
    let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
    let worldPx = (localUv * g.screenSize - g.screenSize * 0.5) / g.zoom + camPos;
    let cellCenterWorld = floor(worldPx) + vec2f(0.5);
    let cellCenterScreen = (cellCenterWorld - camPos) * g.zoom + g.screenSize * 0.5;
    baseUv = clamp(tileMin + (cellCenterScreen / g.screenSize) / grid, clampMin, clampMax);
  }

  let center = textureSampleLevel(shadowMaskTex, nearestSamp, baseUv, 0.0);

  // #ifdef DEBUG
  // Raw visualization mode (shows ALL atlas tiles side-by-side with subtle grid dividers!)
  if ((flags & 4u) != 0u) {
    let localUv = (in.uv - tileMin) * grid;
    let border = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
    if (g.atlasCols > 1.0 && border < 0.006) {
      return vec4f(0.24, 0.25, 0.30, 1.0);
    }
    let bg = vec3f(0.07, 0.07, 0.09);
    let vis = vec3f(center.r * 0.88, center.g * 0.85, center.b * 0.95);
    let m = max(center.r, max(center.g, center.b));
    return vec4f(mix(bg, vis, clamp(m * 0.95, 0.0, 1.0)), 1.0);
  }
  // #endif

  let maxRadiusPx = g.shadowBlur * g.zoom;
  var shadow = center.r;
  var contact = center.b;

  if (maxRadiusPx > 0.35) {
    // Convert screen-pixel blur radius into atlas-tile UV delta
    let uvPerScreenPx = (1.0 / g.screenSize) / grid;

    var localHeight = center.g;
    for (var k = 0u; k < 8u; k = k + 1u) {
      let ang = f32(k) * 0.78539816;
      let dir = vec2f(cos(ang), sin(ang)) * uvPerScreenPx;
      let s1 = textureSampleLevel(shadowMaskTex, nearestSamp, clamp(baseUv + dir * maxRadiusPx, clampMin, clampMax), 0.0);
      let s2 = textureSampleLevel(shadowMaskTex, nearestSamp, clamp(baseUv + dir * (maxRadiusPx * 0.45), clampMin, clampMax), 0.0);
      localHeight = max(localHeight, max(s1.g * s1.r, s2.g * s2.r));
    }

    let heightFactor = mix(1.0, clamp(localHeight * 1.15, 0.05, 1.0), g.contactHard);
    let radiusPx = maxRadiusPx * heightFactor;

    if (radiusPx > 0.35) {
      var accShadow = 0.0;
      var accContact = 0.0;
      for (var i = 0u; i < 16u; i = i + 1u) {
        let r = sqrt((f32(i) + 0.5) / 16.0) * radiusPx;
        let theta = f32(i) * 2.3999632;
        let tapUv = clamp(baseUv + vec2f(cos(theta), sin(theta)) * r * uvPerScreenPx, clampMin, clampMax);
        let tap = textureSampleLevel(shadowMaskTex, nearestSamp, tapUv, 0.0);
        accShadow += tap.r;
        accContact += tap.b;
      }
      shadow = accShadow / 16.0;
      contact = accContact / 16.0;
    }
  }

  if (quantize && g.shadowBlur > 0.05) {
    shadow = floor(shadow * 4.0 + 0.5) / 4.0;
    contact = floor(contact * 4.0 + 0.5) / 4.0;
  }

  return vec4f(shadow, contact, 0.0, 1.0);
}
