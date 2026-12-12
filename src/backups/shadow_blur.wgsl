// Pass 2: Contact-Hardening Shadow & Contact-AO Blur Pass.
// Reads Pass 1's raw offscreen shadowMaskTex (@group(1) @binding(0): R=mask, G=height, B=contact/AO)
// and writes the blurred (R = shadow [0..1], G = contactAO [0..1]) into offscreen shadowBlurredTex.
// Pass 3 (batch.wgsl) samples shadowBlurredTex once per pixel to physically decouple Direct & Ambient light!

struct Globals {
  screenSize       : vec2f,
  cameraPos        : vec2f,
  zoom             : f32,
  time             : f32,
  pixelSnap        : f32,
  renderFlags      : f32,
  lightVec         : vec2f,
  lightHeight      : f32,
  normalStrength   : f32,
  shadowBlur       : f32,
  contactHard      : f32,
  contactBoost     : f32,
  volumeDepthScale : f32,
  spriteAoStrength : f32,
  spriteAoHeight   : f32,
  lightingEnabled  : f32,
  _pad1            : f32,
  lightColor       : vec4f,
  shadowColor      : vec4f,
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
  _pad0       : f32,
  _pad1       : f32,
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

  var baseUv = in.uv;
  if (quantize) {
    let worldGridPx = floor(in.clipPos.xy / g.zoom) * g.zoom + g.zoom * 0.5;
    baseUv = worldGridPx / g.screenSize;
  }

  let center = textureSampleLevel(shadowMaskTex, nearestSamp, baseUv, 0.0);

  // #ifdef DEBUG
  // Raw visualization mode (used when "Show raw shadow buffer" or stepping Pass 1/2 in Draw Call Inspector)
  if ((flags & 4u) != 0u) {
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
    let texel = 1.0 / g.screenSize;

    // 8-tap neighborhood height search for contact-hardening blur radius
    var localHeight = center.g;
    for (var k = 0u; k < 8u; k = k + 1u) {
      let ang = f32(k) * 0.78539816;
      let dir = vec2f(cos(ang), sin(ang));
      let s1 = textureSampleLevel(shadowMaskTex, nearestSamp, baseUv + dir * maxRadiusPx * texel, 0.0);
      let s2 = textureSampleLevel(shadowMaskTex, nearestSamp, baseUv + dir * (maxRadiusPx * 0.45) * texel, 0.0);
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
        let tap = textureSampleLevel(shadowMaskTex, nearestSamp, baseUv + vec2f(cos(theta), sin(theta)) * r * texel, 0.0);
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

  // Output blurred shadow mask in R and blurred contact/AO intensity in G
  return vec4f(shadow, contact, 0.0, 1.0);
}

