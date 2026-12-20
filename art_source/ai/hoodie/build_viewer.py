# Self-contained viewer of the hoodie character's walk / run (4 directions, play, fps, zoom, idle sprite beside each),
# compare_all_x3.png (original sprite + 8 frames per view, x3) and a per-view report (height, width, frame differences).
# Usage: python build_viewer.py   (after process.py / mirror_view.py wrote <walk|run>/result_<view>/out_<view>/)
import base64, io, json, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
VIEWS = ('south', 'north', 'east', 'west')
ANIMS = {'walk': 125, 'run': 90}  # the hero's frame timings (hero.json)


def b64(im):
    buf = io.BytesIO(); im.save(buf, 'PNG'); return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


data, rows = {}, []
for a, ms in ANIMS.items():
    data[a] = {'ms': ms, 'views': {}}
    for v in VIEWS:
        sheet = Image.open(os.path.join(HERE, a, f'result_{v}', f'out_{v}', f'{a}_{v}_sheet.png')).convert('RGBA')
        idle = Image.open(os.path.join(HERE, a, 'sprites', f'char_{v}.png')).convert('RGBA')
        frame = Image.new('RGBA', (48, 48)); frame.alpha_composite(idle, ((48 - idle.width) // 2, 42 - idle.height))
        data[a]['views'][v] = {'sheet': b64(sheet), 'idle': b64(frame)}
        fr = [np.array(sheet)[:, i * 48:(i + 1) * 48] for i in range(sheet.width // 48)]
        bbs = [Image.fromarray(f).getbbox() for f in fr]
        diffs = [int((np.abs(fr[i].astype(int) - fr[(i + 1) % 8].astype(int)).sum(2) > 0).sum()) for i in range(8)]
        print(f'{a:4} {v:5} h {[b[3] - b[1] for b in bbs]} w {[b[2] - b[0] for b in bbs]} diff {diffs}')
        cmp = Image.new('RGBA', (48 * 9, 48), (210, 210, 210, 255))
        cmp.alpha_composite(frame, (0, 0)); cmp.alpha_composite(sheet, (48, 0))
        rows.append(cmp)
out = Image.new('RGBA', (48 * 9, 48 * len(rows)), (210, 210, 210, 255))
for i, r in enumerate(rows):
    out.alpha_composite(r, (0, i * 48))
out.resize((out.width * 3, out.height * 3), Image.NEAREST).save(os.path.join(HERE, 'compare_all_x3.png'))

html = '''<!DOCTYPE html><html><head><meta charset="utf-8"><title>Hoodie walk / run</title><style>
body{background:#18181c;color:#ccc;font:13px ui-monospace,monospace;margin:16px}
.bar{display:flex;gap:14px;align-items:center;margin-bottom:14px}.bar button{background:#2a2a30;color:#ddd;border:1px solid #3a3a44;padding:4px 10px;cursor:pointer}
.bar button.on{background:#3d5a80}.grid{display:grid;grid-template-columns:repeat(4,auto);gap:18px;justify-content:start}
.cell{display:flex;flex-direction:column;gap:6px}.pair{display:flex;gap:6px}canvas{image-rendering:pixelated;border:1px solid #2c2c34}
</style></head><body><div class="bar"><button data-a="walk" class="on">Walk</button><button data-a="run">Run</button>
<button id="play">Pause</button><label>fps <input id="fps" type="range" min="2" max="16" value="8"><span id="fv"></span></label>
<label>zoom <input id="zoom" type="range" min="2" max="10" value="5"><span id="zv"></span></label>
<label>bg <select id="bg"><option value="#5a7a3a">grass</option><option value="#8a7050">dirt</option><option value="#d2d2d2">light</option><option value="#202024">dark</option></select></label>
<span id="fr"></span></div><div class="grid" id="grid"></div><script>
const DATA = __DATA__, VIEWS = ['south','north','east','west'];
let anim = 'walk', frame = 0, playing = true, last = 0;
const imgs = {}; const grid = document.getElementById('grid'); const cells = {};
for (const a in DATA) for (const v of VIEWS) for (const k of ['sheet','idle']) { const i = new Image(); i.src = DATA[a].views[v][k]; imgs[a+v+k] = i; }
for (const v of VIEWS) { const c = document.createElement('div'); c.className = 'cell'; c.innerHTML = '<div>'+v+'</div><div class="pair"><canvas></canvas><canvas></canvas></div>'; grid.appendChild(c); cells[v] = c.querySelectorAll('canvas'); }
const $ = (id) => document.getElementById(id);
function setFps(ms) { $('fps').value = Math.round(1000 / ms); }
document.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { anim = b.dataset.a; document.querySelectorAll('[data-a]').forEach(x => x.classList.toggle('on', x === b)); setFps(DATA[anim].ms); });
$('play').onclick = () => { playing = !playing; $('play').textContent = playing ? 'Pause' : 'Play'; };
addEventListener('keydown', e => { if (e.key === 'ArrowRight') frame = (frame + 1) % 8; if (e.key === 'ArrowLeft') frame = (frame + 7) % 8; if (e.key === ' ') $('play').click(); });
setFps(DATA.walk.ms);
function draw(t) {
  const fps = +$('fps').value, z = +$('zoom').value; $('fv').textContent = fps; $('zv').textContent = 'x' + z;
  if (playing && t - last > 1000 / fps) { frame = (frame + 1) % 8; last = t; }
  $('fr').textContent = 'frame ' + (frame + 1) + ' / 8';
  for (const v of VIEWS) {
    [[imgs[anim+v+'sheet'], frame * 48], [imgs[anim+v+'idle'], 0]].forEach(([im, sx], k) => {
      const c = cells[v][k]; c.width = c.height = 48 * z; const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
      g.fillStyle = $('bg').value; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, sx, 0, 48, 48, 0, 0, 48 * z, 48 * z);
    });
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
</script></body></html>'''
open(os.path.join(HERE, 'hoodie_viewer.html'), 'w', encoding='utf-8').write(html.replace('__DATA__', json.dumps(data)))
print('done')
