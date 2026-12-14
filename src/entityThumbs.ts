// Small pixel-art thumbnails of entities (the build-mode hotbar and the Scene editor's entity browser).

import { ENTITY_TILE, isSpriteFlipped, type EntityDef } from './entities';

/** One <img> per spritesheet URL (village tileset, animal sheets, ...), shared by every thumbnail. */
const images = new Map<string, HTMLImageElement>();

/** Shared <img> for a spritesheet URL (may still be loading: check `complete` / listen for `load`). */
export function sheetImage(url: string): HTMLImageElement {
  return imageFor(url);
}

function imageFor(url: string): HTMLImageElement {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.src = url;
    images.set(url, img);
  }
  return img;
}

/**
 * Canvas showing `def` at 1:1 pixels (scale it with CSS + `image-rendering: pixelated`). Static entities show
 * their tile rect; animated ones their idle-down frame. `sheetUrl` overrides the spritesheet (e.g. the URL of the
 * texture actually loaded for it).
 */
export function createEntityThumb(def: EntityDef, sheetUrl = def.albedoUrl): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  const s = def.sprite;
  cv.width = s ? s.frameW : def.w * ENTITY_TILE;
  cv.height = s ? s.frameH : def.h * ENTITY_TILE;
  const img = imageFor(sheetUrl);
  const draw = () => {
    const ctx = cv.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (isSpriteFlipped(def, 'down')) ctx.setTransform(-1, 0, 0, 1, cv.width, 0);
    if (s) {
      ctx.drawImage(img, s.idle.cols.down * s.frameW, s.idle.row * s.frameH, s.frameW, s.frameH, 0, 0, cv.width, cv.height);
    } else {
      ctx.drawImage(img, def.col * ENTITY_TILE, def.row * ENTITY_TILE, cv.width, cv.height, 0, 0, cv.width, cv.height);
    }
  };
  if (img.complete && img.naturalWidth > 0) draw();
  else img.addEventListener('load', draw, { once: true });
  return cv;
}
