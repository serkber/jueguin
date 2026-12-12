// Pass 1: Volumetric 2.5D Ray-Slab Shadow Caster + Ground Contact AO (1 quad = 6 vertices per sprite!).
// Outputs into offscreen shadowMaskTex (rgba8unorm, MAX blend):
//   R = 1.0 (unified 3D directional/point shadow silhouette)
//   G = hitH / bH (0.0 at base -> 1.0 at far tip, drives Contact-Hardening blur radius)
//   B = contact darkness & 360° ground Ambient Occlusion (1.0 right against walls/roots/boots -> 0.0 far away)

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
  volumeParam : f32, // >0 = rectangular box footprint, <0 = elliptical cylinder footprint
  depth       : f32,
  _pad0       : f32,
  _pad1       : f32,
  _pad2       : f32,
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) worldPos : vec2f,
  @location(1) @interpolate(flat) boxMin   : vec2f,
  @location(2) @interpolate(flat) boxSizeH : vec4f, // (width, footprintDepth, verticalH, volumeParam)
  @location(3) @interpolate(flat) uvRect   : vec4f,
};

fn projectTopCorner(cornerXY : vec2f, verticalH : f32) -> vec2f {
  if (g.lightHeight <= 0.0) {
    return cornerXY + g.lightVec * verticalH;
  }
  let away = cornerXY - g.lightVec;
  let denom = max(g.lightHeight - verticalH, 10.0);
  var offset = away * (verticalH / denom);
  let len = length(offset);
  let maxStretch = verticalH * 2.5;
  if (len > maxStretch) {
    offset = offset * (maxStretch / len);
  }
  return cornerXY + offset;
}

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

  let boxMinX = s.pos.x - s.pivot.x * s.size.x;
  let boxMaxX = boxMinX + s.size.x;
  let frontY = s.pos.y + (1.0 - s.pivot.y) * s.size.y;

  let absVol = abs(s.volumeParam);
  let rawDepth = select(absVol, absVol - 2.0, absVol >= 1.5);
  let depthRatio = clamp(rawDepth * g.volumeDepthScale, 0.04, 0.78);
  let footprintDepth = max(2.0, s.size.y * depthRatio);
  let boxMinY = frontY - footprintDepth;
  let boxMaxY = frontY;
  let verticalH = max(2.0, s.size.y * (1.0 - depthRatio * 0.55));

  // Pad bounding quad by 6px so the 360° ground AO skirt around the base never clips.
  let p0 = projectTopCorner(vec2f(boxMinX, boxMinY), verticalH);
  let p1 = projectTopCorner(vec2f(boxMaxX, boxMinY), verticalH);
  let p2 = projectTopCorner(vec2f(boxMinX, boxMaxY), verticalH);
  let p3 = projectTopCorner(vec2f(boxMaxX, boxMaxY), verticalH);

  let pad = vec2f(6.0);
  let qMin = min(vec2f(boxMinX, boxMinY), min(min(p0, p1), min(p2, p3))) - pad;
  let qMax = max(vec2f(boxMaxX, boxMaxY), max(max(p0, p1), max(p2, p3))) + pad;

  let worldPos = mix(qMin, qMax, corner);

  let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
  let screenPx = (worldPos - camPos) * g.zoom + g.screenSize * 0.5;
  let ndc = screenPx / g.screenSize * 2.0 - 1.0;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.worldPos = worldPos;
  out.boxMin = vec2f(boxMinX, boxMinY);
  out.boxSizeH = vec4f(s.size.x, footprintDepth, verticalH, s.volumeParam);
  out.uvRect = s.uvRect;
  return out;
}

fn slab1D(p : f32, slope : f32, bMin : f32, bMax : f32) -> vec2f {
  if (abs(slope) < 1e-5) {
    if (p < bMin || p > bMax) {
      return vec2f(1e9, -1e9);
    }
    return vec2f(-1e9, 1e9);
  }
  let t0 = (bMin - p) / slope;
  let t1 = (bMax - p) / slope;
  return vec2f(min(t0, t1), max(t0, t1));
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  let P = in.worldPos;
  let bMin = in.boxMin;
  let bW = in.boxSizeH.x;
  let bD = in.boxSizeH.y;
  let bH = in.boxSizeH.z;
  let isCylinder = in.boxSizeH.w < 0.0;
  let bMax = bMin + vec2f(bW, bD);

  // 1. Subtle 360° Ground Ambient Occlusion skirt hugging the footprint base (stored in B).
  var distOutside = 0.0;
  if (isCylinder) {
    let center = (bMin + bMax) * 0.5;
    let rad = max((bMax - bMin) * 0.5, vec2f(1.0));
    let rel = (P - center) / rad;
    distOutside = max(0.0, (length(rel) - 1.0) * min(rad.x, rad.y));
  } else {
    let dBox = max(bMin - P, P - bMax);
    distOutside = length(max(dBox, vec2f(0.0)));
  }
  let aoRange = clamp(min(bW, bD) * 0.22, 2.2, 5.5);
  let ao = pow(clamp(1.0 - distOutside / aoRange, 0.0, 1.0), 2.2) * 0.65;

  // 2. Analytic 2.5D ray-slab shadow intersection toward light source.
  var raySlope : vec2f;
  if (g.lightHeight <= 0.0) {
    raySlope = -g.lightVec;
  } else {
    raySlope = (g.lightVec - P) / max(g.lightHeight, 10.0);
  }

  let sx = slab1D(P.x, raySlope.x, bMin.x, bMax.x);
  let sy = slab1D(P.y, raySlope.y, bMin.y, bMax.y);
  let hMin = max(0.0, max(sx.x, sy.x));
  let hMax = min(bH, min(sx.y, sy.y));

  var hit = false;
  var hitH = 0.0;

  if (hMin <= hMax) {
    const STEPS : u32 = 12u;
    for (var i = 0u; i < STEPS; i = i + 1u) {
      let frac = (f32(i) + 0.5) / f32(STEPS);
      let h = mix(hMin, hMax, frac);
      let posObj = P + raySlope * h;

      let uNorm = (posObj.x - bMin.x) / bW;
      let tNorm = (bMax.y - posObj.y) / bD;

      if (isCylinder) {
        let ex = uNorm * 2.0 - 1.0;
        let ey = tNorm * 2.0 - 1.0;
        if (ex * ex + ey * ey > 1.0) {
          continue;
        }
      }

      let vNorm = 1.0 - (h / bH);
      let uv = mix(in.uvRect.xy, in.uvRect.zw, vec2f(uNorm, vNorm));
      let alpha = textureSampleLevel(spriteTex, nearestSamp, uv, 0.0).a;
      if (alpha >= 0.15) {
        hit = true;
        hitH = h;
        break;
      }
    }
  }

  if (hit) {
    let hRatio = clamp(hitH / bH, 0.0, 1.0);
    let dirContact = pow(1.0 - hRatio, 2.2);
    return vec4f(1.0, hRatio, max(dirContact, ao), 1.0);
  }

  if (ao > 0.01) {
    return vec4f(0.0, 0.0, ao, 1.0);
  }

  discard;
  return vec4f(0.0);
}
