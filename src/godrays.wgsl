// God rays (light shafts through dusty air), two passes after the shadow atlas is built:
//   fs_rays:      half-resolution rays per screen pixel into an rgba16float target (rgb = sum of light color * amount,
//                 a = sum of amounts), from the raw shadow mask (Pass 1: R = shadow, A = highest occluder hit height /
//                 255), the blurred atlas (Pass 2) or the casters' silhouettes (godray_silhouette.wgsl).
//   fs_composite: bilinear upscale + disc blur (grp.blur), blended onto the finished frame in the lights' own color
//                 tinted by grp.color, with grp.color.a's blend mode (0 alpha, 1 additive, 2 screen, 3 multiply;
//                 one composite pipeline per mode); alpha = amount * grp.alpha. Lights with godrayLights[i] = 0 skip.
//
// 2.5D geometry: height z is drawn straight up on screen, so the screen pixel whose ground point is W sees, at height
// z, the air above ground point Q = W + (0, z). The light ray through (Q, z) lands on the ground at G (directional:
// Q + lightVec * z; point: Q pushed away from the light). Every point on one light ray shares the same G, so anything
// read at G (shadow, dust noise) is constant along that ray and draws a shaft.
//
// Modes (grp.mode):
//   0 = Volumetric: (Q, z) is in shadow when G is shadowed AND the occluder over G reaches higher than z (mask A),
//       so shafts end at the occluders' tops. Raw (sharp) mask.
//   1 = Directional blur: the same march without the height test, over the blurred atlas: cheaper look, shadow
//       streaks run the whole ray length.
//   2 = Silhouette smear: the casters' screen silhouettes (godray_silhouette.wgsl) extruded along each light (max along
//       the way with a fading tail, so each silhouette stays whole and sharp), then inverted: the light between the
//       objects, for every light. Direction: ground shadow (grp.align 0) or 3D light ray on screen (1), + grp.angle.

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

struct LightData {
  lightVec    : vec2f,
  lightHeight : f32,
  radius      : f32,
  directColor : vec4f,
  shadowColor : vec4f,
  atlasRect   : vec4f,
};

struct GodrayParams {
  mode   : f32,   // 0 = volumetric, 1 = directional blur, 2 = silhouette smear
  alpha  : f32,   // opacity of fully lit air
  height : f32,   // air column height (volumetric) / ray length (blur, silhouette), world px
  dust   : f32,   // 0..1 dust noise breaking the air into shafts
  color  : vec4f, // rgb = god ray color, a = blend mode (0 alpha, 1 additive, 2 screen, 3 multiply)
  blur   : f32,   // composite disc blur radius, world px
  invert : f32,   // 1 = draw the other part (silhouette: the objects' streaks instead of the light between them)
  align  : f32,   // silhouette direction: 0 = along the ground shadow, 1 = along the 3D light ray on screen
  angle  : f32,   // silhouette direction offset, radians (clockwise on screen)
};

const MAX_OCCLUDER_H : f32 = 255.0; // must match the A encoding in shadow_cast.wgsl

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> lights : array<LightData>;
@group(0) @binding(2) var shadowMaskTex : texture_2d<f32>;
@group(0) @binding(3) var shadowBlurTex : texture_2d<f32>;
@group(0) @binding(4) var nearestSamp : sampler;
@group(0) @binding(5) var<uniform> grp : GodrayParams;
@group(0) @binding(6) var silhouetteTex : texture_2d<f32>;
@group(0) @binding(7) var<storage, read> godrayLights : array<f32>; // per light: 1 = casts god rays

@group(1) @binding(0) var raysTex : texture_2d<f32>;
@group(1) @binding(1) var linearSamp : sampler;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv : vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> VsOut {
  // One oversized triangle covering the screen
  let c = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  var out : VsOut;
  out.clipPos = vec4f(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
  out.uv = c;
  return out;
}

fn hash12(p : vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 = p3 + vec3f(dot(p3, p3.yzx + 33.33));
  return fract((p3.x + p3.y) * p3.z);
}

fn valueNoise(p : vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash12(i);
  let b = hash12(i + vec2f(1.0, 0.0));
  let c = hash12(i + vec2f(0.0, 1.0));
  let d = hash12(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/// Dust density on the light ray landing at ground point G (1 = clear air everywhere when dust = 0).
fn dustAt(G : vec2f) -> f32 {
  let t = g.time;
  let n = valueNoise(G * 0.045 + vec2f(t * 0.11, t * 0.04)) * 0.65
        + valueNoise(G * 0.11 - vec2f(t * 0.07, t * 0.13)) * 0.35;
  let shaped = smoothstep(0.25, 0.8, n);
  return mix(1.0, shaped * 1.6, grp.dust);
}

fn snappedCam() -> vec2f {
  return select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
}

/// Atlas UV of world ground point G inside this light's tile; x < 0 when G is off screen (no shadow data there).
fn atlasUvOf(G : vec2f, lt : LightData, cam : vec2f) -> vec2f {
  let screenUv = ((G - cam) * g.zoom + g.screenSize * 0.5) / g.screenSize;
  if (any(screenUv < vec2f(0.0)) || any(screenUv > vec2f(1.0))) {
    return vec2f(-1.0);
  }
  return mix(lt.atlasRect.xy, lt.atlasRect.zw, screenUv);
}

/// Ground point where the light ray through (Q, z) lands.
fn groundOf(Q : vec2f, z : f32, lt : LightData) -> vec2f {
  if (lt.lightHeight <= 0.0) {
    return Q + lt.lightVec * z;
  }
  return Q + (Q - lt.lightVec) * (z / max(lt.lightHeight - z, 4.0));
}

/// Point-light falloff at air point (Q, z), same window shape as batch.wgsl; 1 for the sun.
fn falloff(Q : vec2f, z : f32, lt : LightData) -> f32 {
  if (lt.lightHeight <= 0.0) {
    return 1.0;
  }
  let d = length(vec3f(Q - lt.lightVec, z - lt.lightHeight));
  let r = max(lt.radius, 1.0);
  let x = d / (2.4 * r);
  let win = clamp(1.0 - x * x, 0.0, 1.0);
  return win * win / (1.0 + (d * d) / (r * r));
}

/// Mode 2 for one light: the casters' silhouettes extruded along the light over grp.height (max of the silhouette along
/// the way, fading with distance, so the silhouette itself stays whole and sharp and only the tail fades), then
/// inverted: the light passing between the objects. Point lights fade out with their radius (like their lighting).
/// Returns (lit, reach): lit = light passing between the silhouettes, reach = the same with nothing in the way.
fn silhouetteSmear(W : vec2f, cam : vec2f, lt : LightData) -> vec2f {
  if (lt.directColor.a <= 0.001) {
    return vec2f(0.0);
  }
  // Unit direction in world px pointing back toward the light (where the streak comes from)
  var back : vec2f;
  var len = grp.height;
  var bright = 1.0;
  if (lt.lightHeight <= 0.0) {
    // Ground shadow direction = lightVec; the 3D light ray on screen also climbs 1 px per px of height
    let shadowDir = lt.lightVec;
    let rayDir = vec2f(lt.lightVec.x, lt.lightVec.y + 1.0);
    let dir = select(shadowDir, rayDir, grp.align > 0.5);
    back = -dir / max(length(dir), 1e-4);
  } else {
    // Point light: away from its ground position (like its shadows) or from where its glow is drawn
    let source = select(lt.lightVec, lt.lightVec - vec2f(0.0, lt.lightHeight), grp.align > 0.5);
    let toLight = source - W;
    let dist = length(toLight);
    back = toLight / max(dist, 1e-3);
    len = min(len, dist);
    bright = falloff(W, 0.0, lt);
    if (bright <= 0.001) {
      return vec2f(0.0);
    }
  }
  // Angle offset (clockwise on screen, y down)
  let ca = cos(grp.angle);
  let sa = sin(grp.angle);
  back = vec2f(back.x * ca - back.y * sa, back.x * sa + back.y * ca);

  // About one step per half-res pixel, so the extrusion has no gaps
  let steps = u32(clamp(ceil(len * g.zoom * 0.5), 4.0, 160.0));
  var block = 0.0;
  for (var i = 0u; i <= steps; i = i + 1u) {
    let frac = f32(i) / f32(steps);
    let P = W + back * (frac * len);
    let screenUv = ((P - cam) * g.zoom + g.screenSize * 0.5) / g.screenSize;
    if (all(screenUv >= vec2f(0.0)) && all(screenUv <= vec2f(1.0))) {
      let sil = textureSampleLevel(silhouetteTex, nearestSamp, screenUv, 0.0).r;
      let fade = (1.0 - frac) * (1.0 - frac);
      block = max(block, sil * fade);
    }
  }
  // Inverted: open air lets the light through (off screen counts as open), the extruded silhouettes block it
  let reach = lt.directColor.a * bright;
  return vec2f(reach * (1.0 - block), reach);
}

@fragment
fn fs_rays(in : VsOut) -> @location(0) vec4f {
  let cam = snappedCam();
  let W = cam + (in.uv - vec2f(0.5)) * g.screenSize / g.zoom;
  // Per-pixel start offset (interleaved gradient noise): turns step banding into fine grain the upscale smooths out
  let jitter = fract(52.9829189 * fract(dot(in.clipPos.xy, vec2f(0.06711056, 0.00583715))));
  let silhouetteMode = grp.mode > 1.5;
  let blurMode = grp.mode > 0.5;
  let steps = select(16u, 12u, blurMode);

  // Per light: lit = light reaching this pixel's air, reach = the same with nothing in the way. Invert keeps the
  // blocked part (reach - lit) instead. Output: rgb = sum of light color * amount, a = sum of amounts.
  var colorSum = vec3f(0.0);
  var amountSum = 0.0;
  let n = u32(g.lightCount);
  for (var li = 0u; li < n; li = li + 1u) {
    if (godrayLights[li] < 0.5) {
      continue;
    }
    let lt = lights[li];
    var lr = vec2f(0.0); // (lit, reach)

    if (silhouetteMode) {
      // Shadow casting or not: the silhouettes need no atlas tile
      lr = silhouetteSmear(W, cam, lt);
    } else {
      if (lt.atlasRect.z <= lt.atlasRect.x || lt.directColor.a <= 0.001) {
        continue;
      }
      var H = grp.height;
      if (lt.lightHeight > 0.0) {
        H = min(H, lt.lightHeight - 4.0);
        // Skip point lights too far from this pixel's whole column
        if (length(W - lt.lightVec) > lt.radius * 2.4 + H * 2.0) {
          continue;
        }
      }
      if (H <= 0.0) {
        continue;
      }

      var acc = 0.0;
      var accReach = 0.0;
      var wSum = 0.0;
      for (var i = 0u; i < steps; i = i + 1u) {
        let frac = (f32(i) + jitter) / f32(steps);
        let z = frac * H;
        let Q = W + vec2f(0.0, z);
        let G = groundOf(Q, z, lt);
        let uv = atlasUvOf(G, lt, cam);

        var lit = 1.0;
        if (uv.x >= 0.0) {
          if (blurMode) {
            lit = 1.0 - textureSampleLevel(shadowBlurTex, nearestSamp, uv, 0.0).r;
          } else {
            let m = textureSampleLevel(shadowMaskTex, nearestSamp, uv, 0.0);
            if (m.r > 0.5 && m.a * MAX_OCCLUDER_H > z) {
              lit = 0.0;
            }
          }
        }
        // Blur mode fades the far end of each ray (classic radial-blur decay); volumetric weighs the column evenly
        let w = select(1.0, exp(-2.2 * frac), blurMode);
        let air = w * dustAt(G) * falloff(Q, z, lt);
        acc += lit * air;
        accReach += air;
        wSum += w;
      }
      lr = lt.directColor.a * vec2f(acc, accReach) / max(wSum, 1e-4);
    }

    let amount = select(lr.x, max(lr.y - lr.x, 0.0), grp.invert > 0.5);
    colorSum += lt.directColor.rgb * amount;
    amountSum += amount;
  }

  return vec4f(colorSum, amountSum);
}

@fragment
fn fs_composite(in : VsOut) -> @location(0) vec4f {
  // rgb = sum of light color * amount, a = sum of amounts (both blurred together, so their ratio stays the mix)
  var rays = textureSampleLevel(raysTex, linearSamp, in.uv, 0.0);
  // Disc blur (Vogel spiral), radius in world px
  let radiusPx = grp.blur * g.zoom;
  if (radiusPx > 0.5) {
    const TAPS : u32 = 16u;
    var acc = rays;
    for (var i = 0u; i < TAPS; i = i + 1u) {
      let r = sqrt((f32(i) + 0.5) / f32(TAPS)) * radiusPx;
      let theta = f32(i) * 2.3999632;
      let offset = vec2f(cos(theta), sin(theta)) * r / g.screenSize;
      acc += textureSampleLevel(raysTex, linearSamp, in.uv + offset, 0.0);
    }
    rays = acc / f32(TAPS + 1u);
  }
  let amount = clamp(rays.a, 0.0, 1.0);
  // The lights' own color mix, tinted (multiplied) by the god ray color
  let lightColor = rays.rgb / max(rays.a, 1e-4);
  let col = lightColor * grp.color.rgb;
  let a = clamp(amount * grp.alpha, 0.0, 1.0);
  if (grp.color.a > 2.5) {
    // Multiply (blend: dst * src): fades from white (no change) to the color
    return vec4f(mix(vec3f(1.0), col, a), 1.0);
  }
  // Alpha / additive / screen: premultiplied (the blend state does the rest)
  return vec4f(col * a, a);
}
