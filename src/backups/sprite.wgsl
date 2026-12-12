// Shader de sprite: pinta UN quad texturizado.
// El vertex shader calcula dónde van las 4 esquinas; el fragment shader decide el color de cada píxel.

struct Uniforms {
  screenSize : vec2f,   // tamaño del canvas en píxeles
  spritePos  : vec2f,   // centro del sprite en píxeles (origen arriba-izquierda, Y hacia abajo)
  spriteSize : vec2f,   // tamaño del quad en pantalla, en píxeles
  _pad       : vec2f,   // relleno: los vec4 deben empezar en múltiplos de 16 bytes
  uvRect     : vec4f,   // frame del spritesheet: (u0, v0, u1, v1) en [0,1]
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var spriteTex  : texture_2d<f32>;
@group(0) @binding(2) var spriteSamp : sampler;

struct VsOut {
  @builtin(position) clipPos : vec4f, // posición final que entiende la GPU
  @location(0) uv : vec2f,            // se interpola entre vértices y llega al fragment shader
};

@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> VsOut {
  // Las 6 esquinas (2 triángulos) de un quad unidad. No usamos vertex buffer: las generamos aquí
  // y elegimos una según vertex_index (0..5).
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vi];

  // Esquina en píxeles de pantalla. floor() alinea el quad a píxeles enteros para que el pixel art no "tiemble".
  let topLeft = floor(u.spritePos - u.spriteSize * 0.5);
  let pixel = topLeft + corner * u.spriteSize;

  // Píxeles -> clip space ([-1,1], con Y hacia arriba).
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
