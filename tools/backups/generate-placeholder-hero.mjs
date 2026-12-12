// Genera un spritesheet de "placeholder" por código (pixel art 32x32, 4 direcciones x 4 frames).
// Sirve mientras no tengamos arte de verdad. Escribe public/assets/hero.png + hero.json
// con el mismo formato que tools/process-spritesheet.mjs, así el juego no nota la diferencia.
//
// Uso: node tools/generate-placeholder-hero.mjs

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const F = 32;                         // tamaño de frame
const ROWS = ['down', 'left', 'right', 'up'];
const COLS = 4;

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const C = {
  outline: hex('#1b1b2a'),
  skin: hex('#f2c79b'), skinDark: hex('#d9a577'),
  hood: hex('#3f8f3f'), hoodDark: hex('#2a6a2e'), hoodLight: hex('#5fb35a'),
  tunic: hex('#4fae4a'), tunicDark: hex('#3a8a37'),
  belt: hex('#6b3e1f'), buckle: hex('#e8c547'),
  boot: hex('#5a3519'), pants: hex('#8a6a4a'),
  steel: hex('#c9d3dd'), hilt: hex('#8a5a2b'),
  eye: hex('#1b1b2a'), blush: hex('#f09a8a'),
};

// Un frame es una matriz de colores (null = transparente).
function makeFrame() {
  const g = Array.from({ length: F }, () => new Array(F).fill(null));
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < F && y < F) g[y][x] = c; };
  const rect = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c); };
  const ellipse = (cx, cy, rx, ry, c) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++)
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) set(x, y, c);
  };
  // Contorno automático: todo píxel vacío que toca un píxel pintado pasa a ser outline.
  const outline = () => {
    const add = [];
    for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
      if (g[y][x]) continue;
      const n = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => g[y + dy]?.[x + dx] && g[y + dy][x + dx] !== C.outline);
      if (n) add.push([x, y]);
    }
    for (const [x, y] of add) g[y][x] = C.outline;
  };
  return { g, set, rect, ellipse, outline };
}

// Fases de la caminata: 0 y 2 = piernas juntas, 1 = paso izquierdo, 3 = paso derecho. En los pasos el cuerpo baja 1px.
function drawFront(fr, phase, back) {
  const bob = phase % 2 === 1 ? 1 : 0;
  const lLeg = phase === 1 ? -1 : 0, rLeg = phase === 3 ? -1 : 0;     // pierna levantada (más corta)
  const lArm = phase === 3 ? 1 : phase === 1 ? -1 : 0;                // brazos en contrafase
  const rArm = -lArm;

  // piernas + botas
  fr.rect(12, 22 + bob, 14, 26 + lLeg, C.pants); fr.rect(12, 26 + lLeg, 14, 28 + lLeg, C.boot);
  fr.rect(17, 22 + bob, 19, 26 + rLeg, C.pants); fr.rect(17, 26 + rLeg, 19, 28 + rLeg, C.boot);

  // espada a la espalda (solo se ve la empuñadura por delante, la hoja por detrás)
  if (back) { fr.rect(20, 12 + bob, 21, 23 + bob, C.steel); fr.rect(19, 13 + bob, 22, 13 + bob, C.hilt); fr.rect(20, 10 + bob, 21, 12 + bob, C.hilt); }

  // brazos
  fr.rect(8, 16 + bob + lArm, 10, 21 + bob + lArm, C.tunicDark); fr.rect(8, 21 + bob + lArm, 10, 22 + bob + lArm, C.skin);
  fr.rect(21, 16 + bob + rArm, 23, 21 + bob + rArm, C.tunicDark); fr.rect(21, 21 + bob + rArm, 23, 22 + bob + rArm, C.skin);

  // torso
  fr.rect(11, 16 + bob, 20, 23 + bob, C.tunic);
  fr.rect(11, 21 + bob, 20, 21 + bob, C.belt);
  if (!back) fr.set(15, 21 + bob, C.buckle), fr.set(16, 21 + bob, C.buckle);
  if (back) fr.rect(11, 16 + bob, 20, 17 + bob, C.hoodDark); // capucha cayendo por la espalda
  if (!back) { fr.rect(13, 23 + bob, 18, 24 + bob, C.tunicDark); } else { fr.rect(13, 23 + bob, 18, 24 + bob, C.tunicDark); }

  // cabeza (capucha)
  fr.ellipse(15.5, 10 + bob, 7.5, 7, C.hood);
  fr.rect(9, 6 + bob, 10, 8 + bob, C.hoodLight);
  if (!back) {
    // cara
    fr.ellipse(15.5, 12 + bob, 5, 4, C.skin);
    fr.rect(11, 7 + bob, 20, 8 + bob, C.hoodDark); // flequillo de sombra
    fr.rect(13, 11 + bob, 13, 12 + bob, C.eye); fr.rect(18, 11 + bob, 18, 12 + bob, C.eye);
    fr.set(12, 13 + bob, C.blush); fr.set(19, 13 + bob, C.blush);
  } else {
    fr.rect(11, 12 + bob, 20, 15 + bob, C.hoodDark);
    fr.set(15, 2 + bob, C.hoodLight); fr.set(16, 3 + bob, C.hoodLight);
    // empuñadura asomando por encima del hombro
    fr.rect(20, 8 + bob, 21, 11 + bob, C.hilt); fr.rect(19, 11 + bob, 22, 11 + bob, C.buckle);
  }
  fr.outline();
}

// Vista lateral mirando a la IZQUIERDA (la derecha es el espejo).
function drawSide(fr, phase) {
  const bob = phase % 2 === 1 ? 1 : 0;
  const stride = phase === 1 ? 2 : phase === 3 ? -2 : 0; // separación de piernas
  const arm = -stride;

  // pierna trasera (más oscura) y delantera
  fr.rect(15 - stride, 22 + bob, 17 - stride, 26, C.pants); fr.rect(14 - stride, 26, 17 - stride, 28, C.boot);
  // espada en la espalda (lado derecho del sprite)
  fr.rect(19, 13 + bob, 20, 24 + bob, C.steel); fr.rect(18, 12 + bob, 21, 12 + bob, C.hilt); fr.rect(19, 9 + bob, 20, 11 + bob, C.hilt);
  fr.rect(15, 16 + bob, 19, 23 + bob, C.tunic);
  fr.rect(15, 21 + bob, 19, 21 + bob, C.belt);
  fr.rect(14, 22 + bob, 20, 24 + bob, C.tunicDark);
  fr.rect(15 + stride, 22 + bob, 17 + stride, 26, C.pants); fr.rect(14 + stride, 26, 17 + stride, 28, C.boot);
  // brazo
  fr.rect(16 + arm, 16 + bob, 18 + arm, 21 + bob, C.tunicDark); fr.rect(16 + arm, 21 + bob, 18 + arm, 22 + bob, C.skin);
  // cabeza
  fr.ellipse(16, 10 + bob, 7, 7, C.hood);
  fr.ellipse(12.5, 12 + bob, 3.5, 3.5, C.skin);
  fr.rect(10, 7 + bob, 15, 8 + bob, C.hoodDark);
  fr.rect(11, 11 + bob, 11, 12 + bob, C.eye);
  fr.set(12, 14 + bob, C.blush);
  fr.rect(20, 5 + bob, 22, 7 + bob, C.hoodLight);
  fr.set(23, 9 + bob, C.hood); fr.set(23, 10 + bob, C.hood); // pico de la capucha
  fr.outline();
}

const out = new PNG({ width: F * COLS, height: F * ROWS.length });
out.data = Buffer.alloc(out.width * out.height * 4); // transparente
ROWS.forEach((dir, r) => {
  for (let c = 0; c < COLS; c++) {
    const fr = makeFrame();
    if (dir === 'down') drawFront(fr, c, false);
    else if (dir === 'up') drawFront(fr, c, true);
    else drawSide(fr, c);
    const mirror = dir === 'right';
    for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
      const col = fr.g[y][mirror ? F - 1 - x : x];
      if (!col) continue;
      const o = ((r * F + y) * out.width + c * F + x) * 4;
      out.data[o] = col[0]; out.data[o + 1] = col[1]; out.data[o + 2] = col[2]; out.data[o + 3] = 255;
    }
  }
});

const dir = path.resolve('public/assets');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'hero.png'), PNG.sync.write(out));
fs.writeFileSync(path.join(dir, 'hero.json'), JSON.stringify({ image: 'hero.png', frameWidth: F, frameHeight: F, columns: COLS, rows: ROWS }, null, 2));
console.log(`OK -> public/assets/hero.png (${out.width}x${out.height}) + hero.json`);
