// Pass 1: Multi-Light 2.5D Ray-Slab Shadow Atlas Caster + Ground Contact AO.
// Renders ALL N shadowed lights in ONE pass into a 2D Shadow Atlas (shadowMaskTex, rgba8unorm, MAX blend):
//   R = 1.0 (unified 3D directional/point shadow silhouette for this light's tile)
//   G = hitH / bH (0.0 at base -> 1.0 at far tip, drives Contact-Hardening blur radius)
//   B = contact darkness & 360° ground AO (written on light 0's tile)
//   A = highest occluder hit height on the ray / MAX_OCCLUDER_H (0 = nothing); MAX blend keeps the tallest caster.
//       Read by godrays.wgsl (volumetric mode): air at height z above this ground point is shadowed only below it.

struct Globals {
  screenSize       : vec2f, // [0,1]
  cameraPos        : vec2f, // [2,3]
  zoom             : f32,   // [4]
  time             : f32,   // [5]
  pixelSnap        : f32,   // [6]
  renderFlags      : f32,   // [7]
  lightCount       : f32,   // [8]
  atlasCols        : f32,   // [9]
  atlasRows        : f32,   // [10]
  normalStrength   : f32,   // [11]
  shadowBlur       : f32,   // [12]
  contactHard      : f32,   // [13]
  contactBoost     : f32,   // [14]
  volumeDepthScale : f32,   // [15]
  spriteAoStrength : f32,   // [16]
  spriteAoHeight   : f32,   // [17]
  lightingEnabled  : f32,   // [18]
  _pad0            : f32,   // [19]
  ambientColor     : vec4f, // [20..23]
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

struct LightData {
  lightVec    : vec2f, // directional shadow vector OR point-light world (Lx, Ly)
  lightHeight : f32,   // > 0 = point-light Z height in world px; <= 0 = directional sun
  radius      : f32,   // point-light attenuation radius in world px (0 = directional)
  directColor : vec4f, // rgb = direct color, a = intensity
  shadowColor : vec4f, // rgb = shadow color, a = intensity
  atlasRect   : vec4f, // (u0, v0, u1, v1) in shadow atlas; u1 <= u0 means unshadowed
};

const MAX_OCCLUDER_H : f32 = 255.0; // must match godrays.wgsl
const STEPS : u32 = 12u;

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;
@group(0) @binding(4) var<storage, read> lights : array<LightData>;
@group(0) @binding(5) var<storage, read> shadowItems : array<u32>;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) worldPos : vec2f,
  @location(1) screenUv : vec2f,
  @location(2) @interpolate(flat) boxMin   : vec2f,
  @location(3) @interpolate(flat) boxSizeH : vec4f, // (width, footprintDepth, verticalH, volumeParam)
  @location(4) @interpolate(flat) uvRect   : vec4f,
  @location(5) @interpolate(flat) lightIdx : u32,
  @location(6) @interpolate(flat) aoSpanX  : vec2f, // contact AO footprint world X (min, max) from the shadow cells
};

fn projectTopCorner(cornerXY : vec2f, verticalH : f32, lt : LightData) -> vec2f {
  if (lt.lightHeight <= 0.0) {
    return cornerXY + lt.lightVec * verticalH;
  }
  let away = cornerXY - lt.lightVec;
  let denom = max(lt.lightHeight - verticalH, 10.0);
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
  let packedItem = shadowItems[ii];
  let spriteIdx = packedItem >> 8u;
  let lightIdx = packedItem & 0xFFu;
  let s = sprites[spriteIdx];
  let lt = lights[lightIdx];

  let boxMinX = s.pos.x - s.pivot.x * s.size.x;
  let boxMaxX = boxMinX + s.size.x;
  // The footprint front edge sits on the lowest authored shadow cell, not on the sprite's bottom edge,
  // so empty transparent margins below the drawn object don't push the shadow down.
  let baseOffset = clamp(s.shadowBase, 0.0, s.size.y - 2.0);
  let frontY = s.pos.y + (1.0 - s.pivot.y) * s.size.y - baseOffset;
  let visibleH = s.size.y - baseOffset;

  let absVol = abs(s.volumeParam);
  let rawDepth = select(absVol, absVol - 2.0, absVol >= 1.5);
  let depthRatio = clamp(rawDepth * g.volumeDepthScale, 0.04, 0.78);
  let footprintDepth = max(2.0, s.size.y * depthRatio);
  let boxMinY = frontY - footprintDepth;
  let boxMaxY = frontY;
  let verticalH = max(2.0, visibleH * (1.0 - depthRatio * 0.55));

  let p0 = projectTopCorner(vec2f(boxMinX, boxMinY), verticalH, lt);
  let p1 = projectTopCorner(vec2f(boxMaxX, boxMinY), verticalH, lt);
  let p2 = projectTopCorner(vec2f(boxMinX, boxMaxY), verticalH, lt);
  let p3 = projectTopCorner(vec2f(boxMaxX, boxMaxY), verticalH, lt);

  let pad = select(vec2f(2.0), vec2f(6.0), lightIdx == 0u);
  let qMin = min(vec2f(boxMinX, boxMinY), min(min(p0, p1), min(p2, p3))) - pad;
  let qMax = max(vec2f(boxMaxX, boxMaxY), max(max(p0, p1), max(p2, p3))) + pad;

  let worldPos = mix(qMin, qMax, corner);

  let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
  let screenPx = (worldPos - camPos) * g.zoom + g.screenSize * 0.5;
  let screenUv = screenPx / g.screenSize;

  // Map screenUv [0..1] directly into this light's tile inside the 2D Shadow Atlas
  let atlasUv = mix(lt.atlasRect.xy, lt.atlasRect.zw, screenUv);

  var out : VsOut;
  out.clipPos = vec4f(atlasUv.x * 2.0 - 1.0, 1.0 - atlasUv.y * 2.0, 0.0, 1.0);
  out.worldPos = worldPos;
  out.screenUv = screenUv;
  out.boxMin = vec2f(boxMinX, boxMinY);
  out.boxSizeH = vec4f(s.size.x, footprintDepth, verticalH, s.volumeParam);
  // Crop the silhouette's UV rect to the part above the footprint base (h = 0 samples the base row)
  let vBase = mix(s.uvRect.y, s.uvRect.w, visibleH / s.size.y);
  out.uvRect = vec4f(s.uvRect.xy, s.uvRect.z, vBase);
  out.lightIdx = lightIdx;
  // Contact AO footprint: only the columns covered by authored shadow cells, not the sprite's empty margins
  let insets = round(s.shadowSpanX);
  let insetL = floor(insets / 1024.0) / 1023.0;
  let insetR = (insets - floor(insets / 1024.0) * 1024.0) / 1023.0;
  let aoMinX = boxMinX + insetL * s.size.x;
  let aoMaxX = max(aoMinX + 1.0, boxMaxX - insetR * s.size.x);
  out.aoSpanX = vec2f(aoMinX, aoMaxX);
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
  // Strictly clip fragment to this light's tile so shadows never bleed into adjacent atlas tiles
  if (in.screenUv.x < 0.0 || in.screenUv.x > 1.0 || in.screenUv.y < 0.0 || in.screenUv.y > 1.0) {
    discard;
    return vec4f(0.0);
  }

  let lt = lights[in.lightIdx];
  let P = in.worldPos;
  let bMin = in.boxMin;
  let bW = in.boxSizeH.x;
  let bD = in.boxSizeH.y;
  let bH = in.boxSizeH.z;
  let isCylinder = in.boxSizeH.w < 0.0;
  let bMax = bMin + vec2f(bW, bD);

  // 1. 360° Ground Contact AO (computed once on light 0's tile, stored in B)
  var ao = 0.0;
  if (in.lightIdx == 0u) {
    let aoMin = vec2f(in.aoSpanX.x, bMin.y);
    let aoMax = vec2f(in.aoSpanX.y, bMax.y);
    var distOutside = 0.0;
    if (isCylinder) {
      let center = (aoMin + aoMax) * 0.5;
      let rad = max((aoMax - aoMin) * 0.5, vec2f(1.0));
      let rel = (P - center) / rad;
      distOutside = max(0.0, (length(rel) - 1.0) * min(rad.x, rad.y));
    } else {
      let dBox = max(aoMin - P, P - aoMax);
      distOutside = length(max(dBox, vec2f(0.0)));
    }
    let aoRange = clamp(min(aoMax.x - aoMin.x, bD) * 0.22, 2.2, 5.5);
    ao = pow(clamp(1.0 - distOutside / aoRange, 0.0, 1.0), 2.2) * 0.65;
  }

  // 2. Analytic 2.5D ray-slab shadow intersection toward this light
  var raySlope : vec2f;
  if (lt.lightHeight <= 0.0) {
    raySlope = -lt.lightVec;
  } else {
    raySlope = (lt.lightVec - P) / max(lt.lightHeight, 8.0);
  }

  let sx = slab1D(P.x, raySlope.x, bMin.x, bMax.x);
  let sy = slab1D(P.y, raySlope.y, bMin.y, bMax.y);
  let hMin = max(0.0, max(sx.x, sy.x));
  let hMax = min(bH, min(sx.y, sy.y));

  var hit = false;
  var hitH = 0.0; // lowest hit (contact hardening)
  var topH = 0.0; // highest hit (god rays)

  if (hMin <= hMax) {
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
        if (!hit) {
          hitH = h;
        }
        hit = true;
        topH = h;
      }
    }
  }

  if (hit) {
    let hRatio = clamp(hitH / bH, 0.0, 1.0);
    let dirContact = select(0.0, pow(1.0 - hRatio, 2.2), in.lightIdx == 0u);
    // Top hit raised by one step so the occluder's own top row still counts as shadowing
    let topEnc = clamp((topH + (hMax - hMin) / f32(STEPS)) / MAX_OCCLUDER_H, 0.0, 1.0);
    return vec4f(1.0, hRatio, max(dirContact, ao), topEnc);
  }

  if (ao > 0.01) {
    return vec4f(0.0, 0.0, ao, 0.0);
  }

  discard;
  return vec4f(0.0);
}
