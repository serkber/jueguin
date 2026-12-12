// Single-sprite shader: draws ONE textured quad.
// The vertex stage computes the 4 quad corners; the fragment stage samples each pixel's color.

struct Uniforms {
  screenSize : vec2f,   // canvas resolution in physical pixels
  spritePos  : vec2f,   // sprite center in pixels (origin top-left, +Y down)
  spriteSize : vec2f,   // quad size on screen in pixels
  _pad       : vec2f,   // explicit padding: vec4f must align to a 16-byte boundary
  uvRect     : vec4f,   // spritesheet frame: (u0, v0, u1, v1) in [0, 1]
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var spriteTex  : texture_2d<f32>;
@group(0) @binding(2) var spriteSamp : sampler;

struct VsOut {
  @builtin(position) clipPos : vec4f, // clip-space position consumed by the rasterizer
  @location(0) uv : vec2f,            // interpolated across vertices and passed to fs_main
};

@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> VsOut {
  // The 6 corners (2 triangles) of a unit quad. No vertex buffer needed: indexed directly via vertex_index (0..5).
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vi];

  // Corner in screen pixels. floor() snaps the quad to whole pixels so pixel art does not shimmer while moving.
  let topLeft = floor(u.spritePos - u.spriteSize * 0.5);
  let pixel = topLeft + corner * u.spriteSize;

  // Screen pixels -> NDC / clip space ([-1, 1], with +Y pointing up).
  let ndc = pixel / u.screenSize * 2.0 - 1.0;

  var out : VsOut;
  out.clipPos = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = mix(u.uvRect.xy, u.uvRect.zw, corner);
  return out;
}

@fragment
fn fs_main(in : VsOut) -> @location(0) vec4f {
  return textureSample(spriteTex, spriteSamp, in.uv);
}
