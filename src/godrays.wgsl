// Fog (fog.ts): a scene-wide layer of drifting noise over the image, lit by the lights and erased by fog shadows.
//   godray_silhouette.wgsl draws the shadow casters' screen silhouettes into a half-res mask (silhouetteTex).
//   fs_rays:      per half-res pixel: fog density = flat 3D value noise in screen space (z = time; grp noise*),
//                 times opacity; color = fog color * (scene ambient + every light's color * intensity * falloff),
//                 so each light tints and brightens the fog in its range. Lights with fog shadows (fogShadows[i].on)
//                 smear the silhouettes along themselves over their length (max along the way with a fading tail,
//                 so each silhouette stays whole and sharp) and remove `erase` of the fog under the smear (point
//                 lights only within their range). Output premultiplied: (color * a, a), rgba16float.
//   fs_composite: bilinear upscale + disc blur (grp.blur), blended onto the finished frame by grp.blend: premultiplied
//                 color for alpha / additive / screen, the multiply factor (1 where there is no fog) for multiply.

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

// fog.ts writeFogParams
struct FogParams {
  color       : vec4f, // rgb = fog color, a = opacity
  noise       : f32,   // 0 = even fog .. 1 = patchy
  noiseSpeed  : f32,   // noise shape change, cells per second
  noiseSize   : f32,   // noise cell width, world px
  noiseAspect : f32,   // vertical squish (cell is noiseSize / noiseAspect tall)
  noiseScroll : vec2f, // drift, px/s (screen x / y)
  blur        : f32,   // composite disc blur radius, world px
  blend       : f32,   // 0 alpha, 1 additive, 2 screen, 3 multiply (fog.ts FOG_BLENDS)
};

// Per light (fog.ts writeFogShadow), 32 bytes
struct FogShadow {
  on     : f32,   // 1 = this light's silhouette smear removes fog
  erase  : f32,   // 0..1 of the fog removed under the smear
  length : f32,   // smear length, world px
  align  : f32,   // direction: 0 = along the ground shadow, 1 = along the 3D light ray on screen
  angle  : f32,   // direction offset, radians (clockwise on screen)
  _pad0  : f32,
  _pad1  : f32,
  _pad2  : f32,
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> lights : array<LightData>;
@group(0) @binding(4) var nearestSamp : sampler;
@group(0) @binding(5) var<uniform> grp : FogParams;
@group(0) @binding(6) var silhouetteTex : texture_2d<f32>;
@group(0) @binding(7) var<storage, read> fogShadows : array<FogShadow>;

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

fn hash13(p : vec3f) -> f32 {
  var p3 = fract(p * 0.1031);
  p3 = p3 + vec3f(dot(p3, p3.zyx + 31.32));
  return fract((p3.x + p3.y) * p3.z);
}

/// 3D value noise in 0..1 (z = time, so the 2D pattern changes shape smoothly).
fn valueNoise3(p : vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let x00 = mix(hash13(i), hash13(i + vec3f(1.0, 0.0, 0.0)), u.x);
  let x10 = mix(hash13(i + vec3f(0.0, 1.0, 0.0)), hash13(i + vec3f(1.0, 1.0, 0.0)), u.x);
  let x01 = mix(hash13(i + vec3f(0.0, 0.0, 1.0)), hash13(i + vec3f(1.0, 0.0, 1.0)), u.x);
  let x11 = mix(hash13(i + vec3f(0.0, 1.0, 1.0)), hash13(i + vec3f(1.0, 1.0, 1.0)), u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

/// Dust density at world point W for one light (GodrayLight dust*): flat two-octave value noise in screen space (world px
/// from the screen center, so it doesn't move with the camera and isn't warped by the light), squished vertically by
/// dustAspect, drifting by dustScroll px/s and changing shape at dustSpeed cells/s. 1 = clear air everywhere when dust = 0.
/// Fog density 0..1 at world point W: flat two-octave value noise in screen space (world px from the screen center,
/// so it doesn't move with the camera), squished vertically by noiseAspect, drifting by noiseScroll px/s and changing
/// shape at noiseSpeed cells/s; noise = 0 gives even fog.
fn fogDensity(W : vec2f, cam : vec2f) -> f32 {
  let t = g.time;
  let z = t * grp.noiseSpeed;
  let p = (W - cam) - grp.noiseScroll * t;
  let c = vec2f(p.x, p.y * grp.noiseAspect) / grp.noiseSize;
  let n = valueNoise3(vec3f(c, z)) * 0.65
        + valueNoise3(vec3f(c * 2.0 + vec2f(17.0, 5.0), z * 1.7 + 3.1)) * 0.35;
  return mix(1.0, smoothstep(0.2, 0.8, n), grp.noise);
}

fn snappedCam() -> vec2f {
  return select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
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

/// One light's fog shadow at W: the casters' silhouettes extruded along the light over sh.length (max of the
/// silhouette along the way, fading with distance, so the silhouette itself stays whole and sharp and only the tail
/// fades), times the light's range for point lights. 0 = nothing in the way, 1 = fully behind a silhouette.
fn fogShadowAt(W : vec2f, cam : vec2f, lt : LightData, sh : FogShadow) -> f32 {
  if (lt.directColor.a <= 0.001) {
    return 0.0;
  }
  // Unit direction in world px pointing back toward the light (where the streak comes from)
  var back : vec2f;
  var len = sh.length;
  var inRange = 1.0;
  if (lt.lightHeight <= 0.0) {
    // Ground shadow direction = lightVec; the 3D light ray on screen also climbs 1 px per px of height
    let shadowDir = lt.lightVec;
    let rayDir = vec2f(lt.lightVec.x, lt.lightVec.y + 1.0);
    let dir = select(shadowDir, rayDir, sh.align > 0.5);
    back = -dir / max(length(dir), 1e-4);
  } else {
    // Point light: only within its range (same window as its lighting)
    let d = length(vec3f(W - lt.lightVec, -lt.lightHeight));
    let x = d / (2.4 * max(lt.radius, 1.0));
    let win = clamp(1.0 - x * x, 0.0, 1.0);
    inRange = win * win;
    if (inRange <= 0.001) {
      return 0.0;
    }
    // Away from its ground position (like its shadows) or from where its glow is drawn
    let source = select(lt.lightVec, lt.lightVec - vec2f(0.0, lt.lightHeight), sh.align > 0.5);
    let toLight = source - W;
    let dist = length(toLight);
    back = toLight / max(dist, 1e-3);
    len = min(len, dist);
  }
  // Angle offset (clockwise on screen, y down)
  let ca = cos(sh.angle);
  let sa = sin(sh.angle);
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
  return block * inRange;
}

@fragment
fn fs_rays(in : VsOut) -> @location(0) vec4f {
  let cam = snappedCam();
  let W = cam + (in.uv - vec2f(0.5)) * g.screenSize / g.zoom;

  var a = grp.color.a * fogDensity(W, cam);
  // Light on the fog: scene ambient + every light in its range (unlit fog color when lighting is off)
  var light = vec3f(1.0);
  if (g.lightingEnabled > 0.5) {
    light = g.ambientColor.rgb * g.ambientColor.a;
  }
  let n = u32(g.lightCount);
  for (var li = 0u; li < n; li = li + 1u) {
    let lt = lights[li];
    if (g.lightingEnabled > 0.5) {
      light += lt.directColor.rgb * lt.directColor.a * falloff(W, 0.0, lt);
    }
    let sh = fogShadows[li];
    if (sh.on > 0.5 && a > 0.001) {
      a *= 1.0 - clamp(sh.erase * fogShadowAt(W, cam, lt, sh), 0.0, 1.0);
    }
  }
  a = clamp(a, 0.0, 1.0);
  return vec4f(grp.color.rgb * light * a, a);
}

@fragment
fn fs_composite(in : VsOut) -> @location(0) vec4f {
  // Premultiplied fog (rgb * a, a)
  var fog = textureSampleLevel(raysTex, linearSamp, in.uv, 0.0);
  // Disc blur (Vogel spiral), radius in world px
  let radiusPx = grp.blur * g.zoom;
  if (radiusPx > 0.5) {
    const TAPS : u32 = 16u;
    var acc = fog;
    for (var i = 0u; i < TAPS; i = i + 1u) {
      let r = sqrt((f32(i) + 0.5) / f32(TAPS)) * radiusPx;
      let theta = f32(i) * 2.3999632;
      let offset = vec2f(cos(theta), sin(theta)) * r / g.screenSize;
      acc += textureSampleLevel(raysTex, linearSamp, in.uv + offset, 0.0);
    }
    fog = acc / f32(TAPS + 1u);
  }
  let a = clamp(fog.a, 0.0, 1.0);
  // Multiply (blend: dst * src): white (no change) where there is no fog, fading to the fog color as it thickens
  if (grp.blend > 2.5) {
    return vec4f(fog.rgb + vec3f(1.0 - a), a);
  }
  // Alpha / additive / screen: premultiplied (the blend state does the rest)
  return vec4f(fog.rgb, a);
}
