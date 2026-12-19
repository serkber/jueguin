// Downloads curated CC0 (Public Domain) 2D RPG pixel-art & audio asset packs from their official
// GitHub repositories and generates public/library/catalog.json with dimensions and categories.
//
// Sources (all CC0-1.0 Public Domain):
//   1. sparklinlabs/superpowers-asset-packs (ninja-adventure, medieval-fantasy, rpg-battle-system)
//   2. pixel-boy/NinjaAdventure (content/ world tilesets, characters, particles, UI, audio)
//   3. Cwsmvp/OurFirstGameOOP — verbatim copy of the full "Ninja Adventure - Asset Pack" by Pixel-Boy & AAA
//      (https://pixel-boy.itch.io/ninja-adventure-asset-pack, CC0, LICENSE.txt included in the repo).
//      Only Actor/Animal, Actor/Character (main sheets + facesets) and Actor/Monster are fetched.
//
// Each pack's license, authors and source URL are written to catalog.json (packs[] and items[].license)
// and to public/library/<packId>/SOURCE.md.
//
// Usage: node tools/fetch-free-assets.mjs

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const OUT_ROOT = path.resolve('public/library');
const CONCURRENCY = 20;

const CC0 = 'CC0-1.0';

// Per-pack metadata (license, authors, where it came from). Written to catalog.json and SOURCE.md.
const PACK_INFO = {
  'ninja-adventure': {
    license: CC0, author: 'Pixel-Boy',
    sourceUrl: 'https://github.com/sparklinlabs/superpowers-asset-packs/tree/master/ninja-adventure',
  },
  'medieval-fantasy': {
    license: CC0, author: 'Pixel-Boy',
    sourceUrl: 'https://github.com/sparklinlabs/superpowers-asset-packs/tree/master/medieval-fantasy',
  },
  'rpg-battle': {
    license: CC0, author: 'Pixel-Boy',
    sourceUrl: 'https://github.com/sparklinlabs/superpowers-asset-packs/tree/master/rpg-battle-system',
  },
  'ninja-world': {
    license: CC0, author: 'Pixel-Boy',
    sourceUrl: 'https://github.com/pixel-boy/NinjaAdventure',
  },
  custom: {
    license: 'Project-owned (user-provided)', author: 'Jueguin project',
    sourceUrl: 'local: public/library/custom/',
  },
  jueguin: {
    license: 'Project-owned', author: 'Jueguin project',
    sourceUrl: 'local: public/library/jueguin/',
  },
  'ninja-actors': {
    license: CC0, author: 'Pixel-Boy & AAA',
    sourceUrl: 'https://pixel-boy.itch.io/ninja-adventure-asset-pack',
    mirrorUrl: 'https://github.com/Cwsmvp/OurFirstGameOOP/tree/main/Ninja%20Adventure%20-%20Asset%20Pack/Actor',
  },
};

// Local, user-provided packs: never downloaded, just indexed from public/library/<packId>/.
// A PNG may ship a sidecar <name>.json (e.g. a sprite generator export) whose spritesheet.cell_size /
// columns / rows describe its frame grid.
const LOCAL_PACKS = [
  { packId: 'custom', packName: 'Custom (Project-owned)' },
  { packId: 'jueguin', packName: 'Jueguin' },  // the project's own art (e.g. characters/hero, built by art_source/ai/hero_sheet)
];

// Optional per-subset filters: `include` / `exclude` are regexes tested against the path inside the subset.
const SOURCES = [
  {
    repo: 'sparklinlabs/superpowers-asset-packs',
    branch: 'master',
    subsets: [
      { prefix: 'ninja-adventure/', packId: 'ninja-adventure', packName: 'Ninja Adventure (Pixel-Boy)' },
      { prefix: 'medieval-fantasy/', packId: 'medieval-fantasy', packName: 'Medieval Fantasy (Pixel-Boy)' },
      { prefix: 'rpg-battle-system/', packId: 'rpg-battle', packName: 'RPG Battle System (Pixel-Boy)' },
    ],
  },
  {
    repo: 'pixel-boy/NinjaAdventure',
    branch: 'main',
    subsets: [
      { prefix: 'content/', packId: 'ninja-world', packName: 'Ninja World Tiles & Props (Pixel-Boy)' },
      { prefix: 'audio/', packId: 'ninja-world', packName: 'Ninja World Tiles & Props (Pixel-Boy)' },
    ],
  },
  {
    repo: 'Cwsmvp/OurFirstGameOOP',
    branch: 'main',
    subsets: [
      {
        prefix: 'Ninja Adventure - Asset Pack/Actor/',
        packId: 'ninja-actors',
        packName: 'Ninja Adventure Actors (Pixel-Boy & AAA)',
        include: /^(Animal|Character|Monster)\//,
        exclude: /\/SeparateAnim\//,
      },
    ],
  },
];

const ALLOWED_EXT = new Set(['.png', '.ogg', '.wav', '.mp3']);
const SKIP_PATTERNS = [/mockup/i, /preview/i, /music-art-cover/i, /\.import$/i];

function inferCategory(relPath, ext) {
  if (ext !== '.png') return 'Audio';
  const p = relPath.toLowerCase();
  if (/(^|\/)(animals?)(\/|$)/.test(p)) return 'Animals';
  if (/(^|\/)(characters?|char)(\/|$)/.test(p)) return 'Characters';
  if (/(^|\/)(monsters?|boss)(\/|$)/.test(p)) return 'Monsters';
  if (/(^|\/)(weapons?)(\/|$)/.test(p)) return 'Weapons';
  if (/(^|\/)(items?|potion)(\/|$)/.test(p)) return 'Items';
  if (/(^|\/)(fx|particles?)(\/|$)/.test(p)) return 'FX & Particles';
  if (/(^|\/)(hud|ui)(\/|$)/.test(p) || /font/i.test(p)) return 'UI & Fonts';
  if (/(^|\/)(background-elements|backgrounds|map|destroyable|tilesets?)(\/|$)/.test(p)) return 'Tilesets & Props';
  return 'Misc';
}

const CREATURE_CATEGORIES = new Set(['Characters', 'Monsters', 'Animals']);

function inferGridHint(w, h, relPath, category) {
  const p = relPath.toLowerCase();
  const creature = CREATURE_CATEGORIES.has(category);
  // Explicit frame size encoded in filename, e.g. "sprite-sheet-158x173.png"
  const explicit = p.match(/(\d+)x(\d+)\.png$/);
  if (explicit) {
    const fw = Number(explicit[1]), fh = Number(explicit[2]);
    if (fw > 0 && fh > 0 && w % fw === 0 && h % fh === 0 && (w > fw || h > fh)) {
      const cols = w / fw, rows = h / fh;
      return { cols, rows, frameW: fw, frameH: fh, axis: 'row', frameCount: cols, layout: `${cols}x${rows} (${fw}x${fh})` };
    }
  }
  // Ninja Adventure character sheet: 64x112 = 4 direction columns x 7 rows (rows 0..3 = 4-frame walk)
  if (creature && w === 64 && h === 112) {
    return { cols: 4, rows: 7, frameW: 16, frameH: 16, axis: 'col', frameCount: 4, layout: '4 dirs x 7 rows (16x16)' };
  }
  // Ninja Adventure monster 4x4 directional sheet: 64x64 = 4 direction columns x 4 vertical walk frames
  if (creature && w === 64 && h === 64) {
    return { cols: 4, rows: 4, frameW: 16, frameH: 16, axis: 'col', frameCount: 4, layout: '4x4 dirs sheet (16x16)' };
  }
  if ((creature || category === 'FX & Particles') && w > h && w % h === 0 && w / h >= 2 && w / h <= 16) {
    const cols = w / h;
    return { cols, rows: 1, frameW: h, frameH: h, axis: 'row', frameCount: cols, layout: `${cols}x1 strip` };
  }
  // Ninja Adventure animal SpriteSheet*.png: 2 frames side by side with non-square frames (e.g. 44x17, 60x16, 32x23)
  if (category === 'Animals' && /spriteshee/.test(p) && w % 2 === 0 && w / 2 <= 32 && h <= 32) {
    const fw = w / 2;
    return { cols: 2, rows: 1, frameW: fw, frameH: h, axis: 'row', frameCount: 2, layout: `2x1 strip (${fw}x${h})` };
  }
  if (category === 'FX & Particles' && w > h * 2) {
    for (const cols of [4, 5, 6, 7, 8, 3, 2]) {
      if (w % cols === 0 && Math.abs(w / cols - h) <= 6) {
        return { cols, rows: 1, frameW: w / cols, frameH: h, axis: 'row', frameCount: cols, layout: `${cols}x1 FX strip` };
      }
    }
  }
  if (p.includes('tileset') || (category === 'Tilesets & Props' && w >= 64 && h >= 64 && w % 16 === 0 && h % 16 === 0)) {
    return { cols: w / 16, rows: h / 16, frameW: 16, frameH: 16, axis: 'tile', frameCount: 1, layout: '16x16 tile grid' };
  }
  return null;
}

/** Grid hint from a sidecar JSON next to the PNG ({ spritesheet: { cell_size: {width,height} } } or { cell: {w,h} }). */
function sidecarGridHint(pngPath, w, h) {
  const jsonPath = pngPath.replace(/\.png$/i, '.json');
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    // PixelLab-style export (spritesheet.cell_size) or the native sprite format (cell, src/spriteAnimations.ts)
    const fw = Number(meta?.spritesheet?.cell_size?.width ?? meta?.cell?.w);
    const fh = Number(meta?.spritesheet?.cell_size?.height ?? meta?.cell?.h);
    if (!(fw > 0 && fh > 0) || w % fw !== 0 || h % fh !== 0) return null;
    const cols = w / fw, rows = h / fh;
    return { cols, rows, frameW: fw, frameH: fh, axis: 'row', frameCount: cols, layout: `${cols}x${rows} (${fw}x${fh})` };
  } catch {
    return null;
  }
}

function prettyName(relPath) {
  const noExt = relPath.replace(/\.[^.]+$/, '');
  const parts = noExt.split('/').filter(Boolean);
  const last = parts.at(-1) || noExt;
  // Include parent folder name when filename is generic like "walk.png", "sprite.png", "idle.png"
  if (/^(walk|idle|attack|dead|jump|sprite|faceset|sheet|anim|\d+)$/i.test(last) && parts.length >= 2) {
    return `${parts.at(-2)} · ${last}`;
  }
  return parts.slice(-2).join(' / ');
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'jueguin-asset-fetcher' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
}

async function runPool(items, limit, worker) {
  let idx = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

async function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const tasks = [];

  for (const src of SOURCES) {
    console.log(`Listing tree for ${src.repo}@${src.branch}...`);
    const treeData = await fetchJson(`https://api.github.com/repos/${src.repo}/git/trees/${src.branch}?recursive=1`);
    for (const node of treeData.tree) {
      if (node.type !== 'blob') continue;
      const ext = path.extname(node.path).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) continue;
      if (SKIP_PATTERNS.some((re) => re.test(node.path))) continue;

      const sub = src.subsets.find((s) => node.path.startsWith(s.prefix));
      if (!sub) continue;

      const relInPack = node.path.slice(sub.prefix.length);
      if (sub.include && !sub.include.test(relInPack)) continue;
      if (sub.exclude && sub.exclude.test(relInPack)) continue;
      const localRel = `${sub.packId}/${relInPack}`;
      const destPath = path.join(OUT_ROOT, localRel);
      const rawUrl = `https://raw.githubusercontent.com/${src.repo}/${src.branch}/${node.path.split('/').map(encodeURIComponent).join('/')}`;

      tasks.push({
        id: localRel,
        packId: sub.packId,
        packName: sub.packName,
        relInPack,
        ext,
        destPath,
        rawUrl,
        url: `/library/${localRel}`,
      });
    }
  }

  for (const lp of LOCAL_PACKS) {
    const root = path.join(OUT_ROOT, lp.packId);
    if (!fs.existsSync(root)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) continue;
        const relInPack = path.relative(root, full).split(path.sep).join('/');
        const localRel = `${lp.packId}/${relInPack}`;
        tasks.push({
          id: localRel, packId: lp.packId, packName: lp.packName, relInPack, ext,
          destPath: full, rawUrl: null, url: `/library/${localRel}`,
        });
      }
    };
    walk(root);
  }

  console.log(`Found ${tasks.length} assets. Downloading remote ones with concurrency ${CONCURRENCY}...`);
  let done = 0;
  await runPool(tasks, CONCURRENCY, async (t) => {
    if (t.rawUrl) await downloadFile(t.rawUrl, t.destPath);
    done++;
    if (done % 100 === 0 || done === tasks.length) {
      console.log(`  Downloaded ${done}/${tasks.length}`);
    }
  });

  console.log('Indexing image dimensions and spritesheet metadata...');
  const items = [];
  for (const t of tasks) {
    const category = inferCategory(t.relInPack, t.ext);
    const type = t.ext === '.png' ? 'image' : 'audio';
    let width = 0, height = 0, gridHint = null;
    const sizeBytes = fs.statSync(t.destPath).size;

    if (type === 'image') {
      try {
        const png = PNG.sync.read(fs.readFileSync(t.destPath));
        width = png.width;
        height = png.height;
        gridHint = sidecarGridHint(t.destPath, width, height) ?? inferGridHint(width, height, t.relInPack, category);
      } catch (err) {
        console.warn(`Skipping unreadable PNG ${t.id}: ${err.message}`);
        continue;
      }
    }

    items.push({
      id: t.id,
      name: prettyName(t.relInPack),
      path: `public/library/${t.id}`,
      url: t.url,
      packId: t.packId,
      packName: t.packName,
      category,
      license: PACK_INFO[t.packId]?.license ?? CC0,
      type,
      ext: t.ext.slice(1),
      width,
      height,
      sizeBytes,
      gridHint,
    });
  }

  items.sort((a, b) => a.category.localeCompare(b.category) || a.packId.localeCompare(b.packId) || a.id.localeCompare(b.id));

  const catalog = {
    generatedAt: new Date().toISOString(),
    license: 'CC0-1.0 (Public Domain)',
    totalCount: items.length,
    packs: [...new Map(items.map((i) => [i.packId, { id: i.packId, name: i.packName, ...PACK_INFO[i.packId] }])).values()],
    categories: [...new Set(items.map((i) => i.category))],
    items,
  };

  for (const pack of catalog.packs) {
    const count = items.filter((i) => i.packId === pack.id).length;
    const lines = [
      `# ${pack.name}`,
      '',
      (pack.license ?? CC0) === CC0
        ? `- License: ${CC0} (https://creativecommons.org/publicdomain/zero/1.0/)`
        : `- License: ${pack.license}`,
      `- Author(s): ${pack.author ?? 'unknown'}`,
      `- Source: ${pack.sourceUrl ?? 'unknown'}`,
      ...(pack.mirrorUrl ? [`- Downloaded from (verbatim mirror of the source): ${pack.mirrorUrl}`] : []),
      `- Assets indexed: ${count}`,
      '',
      (pack.license ?? CC0) === CC0
        ? 'Generated by tools/fetch-free-assets.mjs. Attribution is not required by CC0 but is appreciated.'
        : 'Generated by tools/fetch-free-assets.mjs.',
      '',
    ];
    fs.writeFileSync(path.join(OUT_ROOT, pack.id, 'SOURCE.md'), lines.join('\n'));
  }

  const catalogPath = path.join(OUT_ROOT, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2));
  console.log(`Catalog written -> public/library/catalog.json (${items.length} assets)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
