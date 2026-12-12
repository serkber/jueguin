// Default 2D Sprite Batcher Shader (Level A Instancing + Level B Material BindGroups).
// Lighting model (multi-light ready):
//   - Scene Ambient   : affects everything (modulated by ground contact AO)
//   - Per-Light Direct: affects ONLY lit areas (1 - shadow)
//   - Per-Light Shadow: affects ONLY shadowed areas (shadow)
//   Final = Albedo * (Ambient * groundAO + mix(Direct, ShadowColor, shadow))

struct Globals {
  screenSize       : vec2f, // [0,1]   physical canvas size in pixels
  cameraPos        : vec2f, // [2,3]   camera center in world pixels
  zoom             : f32,   // [4]     physical pixels per world pixel
  time             : f32,   // [5]     elapsed time in seconds
  pixelSnap        : f32,   // [6]     1.0 = snap quads to whole physical pixels
  renderFlags      : f32,   // [7]     bit0=quantize, bit3=flipNormalY; [DEBUG] bit1=bounds, bit2=rawShadow, bit4=showNormals
  lightVec         : vec2f, // [8,9]   directional shadow vector OR point-light world (Lx, Ly)
  lightHeight      : f32,   // [10]    > 0 = point-light Z height in world px; <= 0 = directional sun
  normalStrength   : f32,   // [11]    0..2.5 normal map relief strength (0 = flat)
  shadowBlur       : f32,   // [12]    max shadow blur radius in world pixels
  contactHard      : f32,   // [13]    0..1 contact hardening (sharp at base, soft at tip)
  contactBoost     : f32,   // [14]    extra ambient darkening near object base (from blurred G channel)
  volumeDepthScale : f32,   // [15]    global multiplier on per-sprite 2.5D footprint depth
  spriteAoStrength : f32,   // [16]    0..1 intensity of vertical ground-contact AO on upright props
  spriteAoHeight   : f32,   // [17]    height in world pixels over which vertical AO fades out
  lightingEnabled  : f32,   // [18]    1.0 = lighting & shadows active, 0.0 = raw unlit sprites
  _pad1            : f32,   // [19]    16-byte alignment
  lightColor       : vec4f, // [20..23] per-light Direct color (rgb) & intensity (a) — lit areas only
  shadowColor      : vec4f, // [24..27] per-light Shadow color (rgb) & intensity (a) — shadowed areas only
  ambientColor     : vec4f, // [28..31] scene-wide Ambient color (rgb) & intensity (a) — everything
};

struct SpriteInstance {
  pos         : vec2f, // world-space anchor position in world pixels
  size        : vec2f, // sprite width & height in world pixels
  uvRect      : vec4f, // (u0, v0, u1, v1) normalized texture coordinates
  tint        : vec4f, // RGBA color multiplier
  pivot       : vec2f, // anchor inside quad: (0,0)=top-left, (0.5,1.0)=bottom-center feet
  rotation    : f32,   // rotation in radians around pivot
  volumeParam : f32,   // 0 = flat ground (receives ground shadow); !=0 = upright; abs>=1.5 = skip sprite AO
  depth       : f32,   // [0..1] NDC Z for GPU depth24plus Z-Test (0 = front, 1 = back)
  _pad0       : f32,
  _pad1       : f32,
  _pad2       : f32,
};

@group(0) @binding(0) var<uniform> g : Globals;
@group(0) @binding(1) var<storage, read> sprites : array<SpriteInstance>;
@group(0) @binding(2) var nearestSamp : sampler;
@group(0) @binding(3) var shadowBlurredTex : texture_2d<f32>;

@group(1) @binding(0) var spriteTex : texture_2d<f32>;
@group(1) @binding(1) var normalTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4f,
  @location(0) uv        : vec2f,
  @location(1) tint      : vec4f,
  @location(2) worldZ    : f32,   // inferred height above ground in world px (< 0 when sprite AO disabled)
  @location(3) worldPos  : vec2f, // world position for point-light radial falloff & normal L vector
  @location(4) isGround  : f32,   // 1.0 for flat ground/decals (reads shadowBlurredTex), 0.0 for upright sprites
  @location(5) rotCS     : vec2f, // (cos(rot), sin(rot)) to rotate tangent-space normal XY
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
  if (g.pixelSnap > 0.5 && abs(s.rotation) < 0.0001) {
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

  // Sample tangent-space normal map (1x1 flat (0.5, 0.5, 1.0) bound when sprite has no normal map)
  let nTex = textureSampleLevel(normalTex, nearestSamp, in.uv, 0.0).rgb * 2.0 - 1.0;
  let flipY = select(1.0, -1.0, (flags & 8u) != 0u);
  let nScaledXY = vec2f(nTex.x, nTex.y * flipY) * g.normalStrength;
  // Rotate normal XY in OpenGL (+Y up) space when sprite is rotated (world +Y down => inverse sign)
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
    // 1. Per-light 3D direction L (OpenGL normal space: +X right, +Y up, +Z out) & radial attenuation
    var atten = 1.0;
    var L : vec3f;
    if (g.lightHeight > 0.0) {
      let dx = g.lightVec.x - in.worldPos.x;
      let dy = in.worldPos.y - g.lightVec.y; // world +Y is down, normal +Y is up
      let dz = max(g.lightHeight - max(in.worldZ, 0.0), 8.0);
      let d2d = length(vec2f(dx, dy));
      let radius = g.lightHeight * 1.45;
      atten = 1.0 / (1.0 + (d2d * d2d) / (radius * radius));
      L = normalize(vec3f(dx, dy, dz));
    } else {
      // lightVec is the ground shadow cast vector (away from sun): sun is (-x, +y in OpenGL, +1 Z)
      L = normalize(vec3f(-g.lightVec.x, g.lightVec.y, 1.0));
    }

    // 2. Normal-mapped diffuse response normalized to flat surface (N=(0,0,1) => ndotl == 1.0)
    //    Tilted toward light => >1.0 catch-light; tilted away => drops to 0.0 (self-shadows into ShadowColor!)
    let ndotl = clamp(dot(N, L) / max(L.z, 0.35), 0.0, 1.35);

    // 3. Sample blurred cast shadow & ground contact AO from Pass 2 (on ground & decals)
    var shadow = 0.0;
    var groundContactAo = 0.0;
    if (in.isGround > 0.5) {
      let screenUv = in.clipPos.xy / g.screenSize;
      let shSample = textureSampleLevel(shadowBlurredTex, nearestSamp, screenUv, 0.0);
      shadow = shSample.r;
      groundContactAo = shSample.g;
    }

    // 4. Decoupled 3-channel lighting + normal self-shadowing:
    //    - Scene Ambient : affects everything (darkened by ground contact AO in crevices)
    //    - Light Direct  : affects ONLY sunlit faces outside cast shadow
    //    - Light Shadow  : affects ONLY cast shadows AND faces turned away from the light
    let directLight = g.lightColor.rgb * (g.lightColor.a * atten);
    let shadowLight = g.shadowColor.rgb * (g.shadowColor.a * atten);

    let directFactor = ndotl * (1.0 - shadow);
    let shadowFactor = clamp(1.0 - min(ndotl, 1.0) * (1.0 - shadow), 0.0, 1.0);
    let perLight = directLight * directFactor + shadowLight * shadowFactor;

    let groundAo = clamp(1.0 - groundContactAo * g.contactBoost, 0.15, 1.0);
    var lit = (g.ambientColor.rgb * g.ambientColor.a) * groundAo + perLight;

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
