// Default 2D Sprite Batcher Shader (Level A Instancing + Level B Material BindGroups + N-Light Shadow Atlas).
// Lighting model:
//   - Scene Ambient   : affects everything (modulated by ground contact AO from light 0)
//   - Per-Light i     : Direct affects ONLY sunlit/lit faces; ShadowColor affects ONLY shadowed/back faces
//   Final = Albedo * (Ambient * groundAO + sum_i (Direct_i * directFactor_i + ShadowColor_i * shadowFactor_i))

struct Globals {
  screenSize       : vec2f, // [0,1]
  cameraPos        : vec2f, // [2,3]
  zoom             : f32,   // [4]
  time             : f32,   // [5]
  pixelSnap        : f32,   // [6]
  renderFlags      : f32,   // [7]  bit0=quantize, bit3=flipNormalY; [DEBUG] bit1=bounds, bit2=rawShadow, bit4=showNormals
  lightCount       : f32,   // [8]  active lights in lights[]
  atlasCols        : f32,   // [9]  shadow atlas tile columns
  atlasRows        : f32,   // [10] shadow atlas tile rows
  normalStrength   : f32,   // [11] 0..2.5 normal map relief strength
  shadowBlur       : f32,   // [12]
  contactHard      : f32,   // [13]
  contactBoost     : f32,   // [14]
  volumeDepthScale : f32,   // [15]
  spriteAoStrength : f32,   // [16]
  spriteAoHeight   : f32,   // [17]
  lightingEnabled  : f32,   // [18]
  _pad0            : f32,   // [19]
  ambientColor     : vec4f, // [20..23] scene-wide Ambient color (rgb) & intensity (a)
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
  atlasRect   : vec4f, // (u0, v0, u1, v1) in shadowBlurredTex; u1 <= u0 means unshadowed
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;
@group(0) @binding(3) var shadowBlurredTex : texture_2d<f32>;
@group(0) @binding(4) var<storage, read> lights : array<LightData>;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;
@group(1) @binding(1) var normalTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv        : vec2f,
  @location(1) tint      : vec4f,
  @location(2) worldZ    : f32,
  @location(3) worldPos  : vec2f,
  @location(4) isGround  : f32,
  @location(5) rotCS     : vec2f,
  @location(7) @interpolate(flat) unlit : f32,
  // #ifdef DEBUG
  @location(6) localUv   : vec2f,
  // #endif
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
  let corner = corners[vi];
  let s = sprites[ii];

  let local = (corner - s.pivot) * s.size;
  let c = cos(s.rotation);
  let sn = sin(s.rotation);
  let rotated = vec2f(local.x * c - local.y * sn, local.x * sn + local.y * c);
  let worldPos = s.pos + rotated;

  let camPos = select(g.cameraPos, round(g.cameraPos * g.zoom) / g.zoom, g.pixelSnap > 0.5);
  var screenPx = (worldPos - camPos) * g.zoom + g.screenSize * 0.5;
  // Snap unrotated quads and quarter turns (e.g. turned ground tiles): their corners stay on the pixel grid
  if (g.pixelSnap > 0.5 && abs(sin(2.0 * s.rotation)) < 0.0001) {
    screenPx = round(screenPx);
  }

  let ndc = screenPx / g.screenSize * 2.0 - 1.0;

  let absVol = abs(s.volumeParam);
  let isGround = absVol < 0.001;
  let wantsAo = !isGround && absVol < 1.5;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, s.depth, 1.0);
  out.uv = mix(s.uvRect.xy, s.uvRect.zw, corner);
  out.tint = s.tint;
  out.worldZ = select(-1.0, (1.0 - corner.y) * s.size.y, wantsAo);
  out.worldPos = worldPos;
  out.isGround = select(0.0, 1.0, isGround);
  out.rotCS = vec2f(c, sn);
  out.unlit = s.unlit;
  // #ifdef DEBUG
  out.localUv = corner;
  // #endif
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  let flags = u32(g.renderFlags);
  var col = textureSample(spriteTex, nearestSamp, in.uv) * in.tint;

  // #ifdef DEBUG
  if ((flags & 2u) != 0u) {
    let edge = min(min(in.localUv.x, 1.0 - in.localUv.x), min(in.localUv.y, 1.0 - in.localUv.y));
    if (edge < 0.04) {
      return vec4f(0.55, 0.78, 0.95, 0.75);
    }
  }
  // #endif

  if (col.a < 0.01) {
    discard;
  }

  // Unlit sprites (fire, glowing FX...) keep their authored colors: no ambient, direct light, shadows or AO
  if (in.unlit > 0.5) {
    return col;
  }

  // Sample tangent-space normal map (1x1 flat (0.5, 0.5, 1.0) bound when sprite has no normal map)
  let nTex = textureSampleLevel(normalTex, nearestSamp, in.uv, 0.0).rgb * 2.0 - 1.0;
  let flipY = select(1.0, -1.0, (flags & 8u) != 0u);
  let nScaledXY = vec2f(nTex.x, nTex.y * flipY) * g.normalStrength;
  let nRotXY = vec2f(
    nScaledXY.x * in.rotCS.x + nScaledXY.y * in.rotCS.y,
    -nScaledXY.x * in.rotCS.y + nScaledXY.y * in.rotCS.x,
  );
  let N = normalize(vec3f(nRotXY, max(nTex.z, 0.01)));

  // #ifdef DEBUG
  if ((flags & 16u) != 0u) {
    return vec4f(N * 0.5 + 0.5, col.a);
  }
  // #endif

  if (g.lightingEnabled > 0.5) {
    let screenUv = in.clipPos.xy / g.screenSize;
    let numLights = u32(g.lightCount);

    // Ground contact AO comes from light 0's tile G channel (light-independent geometric AO)
    var groundContactAo = 0.0;
    if (in.isGround > 0.5 && numLights > 0u) {
      let l0 = lights[0];
      if (l0.atlasRect.z > l0.atlasRect.x) {
        let aoUv = mix(l0.atlasRect.xy, l0.atlasRect.zw, screenUv);
        groundContactAo = textureSampleLevel(shadowBlurredTex, nearestSamp, aoUv, 0.0).g;
      }
    }

    let groundAo = clamp(1.0 - groundContactAo * g.contactBoost, 0.05, 1.0);
    var lit = (g.ambientColor.rgb * g.ambientColor.a) * groundAo;

    // Accumulate all N lights (Sun + Mouse Point Light + Oscillating Firefly Lights!)
    for (var li = 0u; li < numLights; li = li + 1u) {
      let lt = lights[li];
      var atten = 1.0;
      var L : vec3f;

      if (lt.lightHeight > 0.0) {
        let dx = lt.lightVec.x - in.worldPos.x;
        let dy = in.worldPos.y - lt.lightVec.y; // world +Y is down, OpenGL normal +Y is up
        let dz = max(lt.lightHeight - max(in.worldZ, 0.0), 6.0);
        let d2d = length(vec2f(dx, dy));
        let r = max(lt.radius, 12.0);
        let maxDist = r * 2.4;
        if (d2d >= maxDist) {
          continue;
        }
        let win = clamp(1.0 - (d2d * d2d) / (maxDist * maxDist), 0.0, 1.0);
        atten = (win * win) / (1.0 + (d2d * d2d) / (r * r));
        if (atten < 0.002) {
          continue;
        }
        L = normalize(vec3f(dx, dy, dz));
      } else {
        L = normalize(vec3f(-lt.lightVec.x, lt.lightVec.y, 1.0));
      }

      let ndotl = clamp(dot(N, L) / max(L.z, 0.35), 0.0, 1.35);

      var shadow = 0.0;
      if (in.isGround > 0.5 && lt.atlasRect.z > lt.atlasRect.x) {
        let shUv = mix(lt.atlasRect.xy, lt.atlasRect.zw, screenUv);
        shadow = textureSampleLevel(shadowBlurredTex, nearestSamp, shUv, 0.0).r;
      }

      let directLight = lt.directColor.rgb * (lt.directColor.a * atten);
      let shadowLight = lt.shadowColor.rgb * (lt.shadowColor.a * atten);
      let directFactor = ndotl * (1.0 - shadow);
      let shadowFactor = clamp(1.0 - min(ndotl, 1.0) * (1.0 - shadow), 0.0, 1.0);
      lit += directLight * directFactor + shadowLight * shadowFactor;
    }

    // Vertical ground-contact AO on upright static props (houses, trees, statues — not characters)
    if (in.worldZ >= 0.0 && g.spriteAoStrength > 0.001 && g.spriteAoHeight > 0.1) {
      let t = smoothstep(0.0, g.spriteAoHeight, in.worldZ);
      let spriteAo = mix(1.0 - g.spriteAoStrength * 0.55, 1.0, t);
      lit *= spriteAo;
    }

    col = vec4f(col.rgb * lit, col.a);
  }

  return col;
}
