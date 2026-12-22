# Step 8 of the sprite-animation-from-video skill for the throw: compare_all_x3.png (each view's hold sprite + its 4
# frames, x3), frame-to-frame pixel differences per view, and viewer/throw_viewer.html (self-contained, base64 images:
# the 4 directions playing side by side, play / pause, step, speed, zoom, the hold sprite next to each).
# Usage: python make_viewer.py   (after process.py / mirror_view.py wrote result_<view>/)
import base64, io, os
import numpy as np
from PIL import Image

DIR = os.path.dirname(os.path.abspath(__file__))
VIEWS = ['south', 'north', 'east', 'west']
DURATIONS = [300, 220, 120, 400]
FW = FH = 72


def frames(v):
    d = os.path.join(DIR, f'result_{v}', f'out_{v}')
    return [Image.open(os.path.join(d, f'throw_{v}_{i:02d}.png')).convert('RGBA') for i in range(1, 5)]


rows = [Image.open(os.path.join(DIR, f'result_{v}', 'compare_x3.png')) for v in VIEWS]
cmp_all = Image.new('RGBA', (max(r.width for r in rows), sum(r.height for r in rows)), (210, 210, 210, 255))
y = 0
for r in rows:
    cmp_all.paste(r, (0, y)); y += r.height
cmp_all.save(os.path.join(DIR, 'compare_all_x3.png'))

for v in VIEWS:
    fs = [np.array(f) for f in frames(v)]
    diffs = [int(((fs[i][..., 3] > 0) != (fs[i - 1][..., 3] > 0)).sum() + (np.abs(fs[i][..., :3].astype(int) - fs[i - 1][..., :3]).sum(axis=2) > 30).sum())
             for i in range(1, len(fs))]
    heights = []
    for f in fs:
        ys = np.nonzero(f[..., 3])[0]
        heights.append(int(ys.max() - ys.min() + 1))
    print(f'{v}: rows {heights}, pixel diffs between frames {diffs}')


def b64(im):
    buf = io.BytesIO(); im.save(buf, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


data = {v: [b64(f) for f in frames(v)] for v in VIEWS}
hold = {v: b64(Image.open(os.path.join(DIR, 'sprites', f'hold_{v}.png')).convert('RGBA')) for v in VIEWS}
cards = ''.join(f'''
  <div class="card"><div class="lbl">{v}</div>
    <div class="pair"><canvas class="hold" data-v="{v}" width="{FW}" height="{FH}"></canvas><canvas class="anim" data-v="{v}" width="{FW}" height="{FH}"></canvas></div>
  </div>''' for v in VIEWS)
js_frames = '{' + ','.join(f'"{v}":[' + ','.join(f'"{s}"' for s in data[v]) + ']' for v in VIEWS) + '}'
js_hold = '{' + ','.join(f'"{v}":"{hold[v]}"' for v in VIEWS) + '}'
html = f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Throw preview</title>
<style>
body{{margin:0;background:#18181c;color:#e4e4e7;font:13px/1.4 -apple-system,"Segoe UI",Inter,sans-serif}}
header{{padding:12px 16px;border-bottom:1px solid rgba(255,255,255,.08);display:flex;gap:18px;align-items:center;flex-wrap:wrap}}
h1{{font-size:15px;margin:0;font-weight:600}}
button{{font:inherit;color:#e4e4e7;background:#1f1f23;border:1px solid rgba(255,255,255,.12);border-radius:3px;padding:4px 12px;cursor:pointer}}
button:hover{{background:#28282d}}
label{{display:flex;gap:8px;align-items:center;color:#a1a1aa}}
.mono{{font-family:ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums}}
#grid{{display:flex;flex-wrap:wrap;gap:16px;padding:16px}}
.card{{border:1px solid rgba(255,255,255,.08);padding:8px}}
.lbl{{color:#82828b;font:11px ui-monospace,Consolas,monospace;margin-bottom:6px}}
.pair{{display:flex;gap:8px}}
canvas{{image-rendering:pixelated;background:#c8c8c8}}
</style></head><body>
<header><h1>Hero throw · 4 frames</h1>
<button id="play">Pause</button><button id="prev">&#9664;</button><button id="next">&#9654;</button>
<span class="mono" id="fr">1 / 4</span>
<label>Speed <input id="speed" type="range" min="0.25" max="2" step="0.25" value="1"><span class="mono" id="sv">1x</span></label>
<label>Zoom <input id="zoom" type="range" min="2" max="8" step="1" value="5"><span class="mono" id="zv">5x</span></label>
<span style="color:#82828b">left: the hold sprite (frame 1's source) · right: the animation · timings {DURATIONS} ms</span>
</header>
<div id="grid">{cards}</div>
<script>
const F={js_frames}, HOLD={js_hold}, DUR={DURATIONS};
const img=(s)=>{{const i=new Image();i.src=s;return i;}};
const fr={{}}, hd={{}};
for(const v in F){{fr[v]=F[v].map(img);hd[v]=img(HOLD[v]);}}
let i=0, playing=true, speed=1, acc=0, last=performance.now();
const draw=()=>{{
  document.querySelectorAll('canvas.anim').forEach(c=>{{const x=c.getContext('2d');x.clearRect(0,0,72,72);x.drawImage(fr[c.dataset.v][i],0,0);}});
  document.querySelectorAll('canvas.hold').forEach(c=>{{const x=c.getContext('2d');x.clearRect(0,0,72,72);const h=hd[c.dataset.v];x.drawImage(h,Math.round((72-h.width)/2),62-h.height);}});
  document.getElementById('fr').textContent=(i+1)+' / 4';
}};
const zoom=(z)=>{{document.querySelectorAll('canvas').forEach(c=>{{c.style.width=72*z+'px';c.style.height=72*z+'px';}});document.getElementById('zv').textContent=z+'x';}};
const tick=(t)=>{{const dt=t-last;last=t;if(playing){{acc+=dt*speed;while(acc>=DUR[i]){{acc-=DUR[i];i=(i+1)%4;}}}}draw();requestAnimationFrame(tick);}};
document.getElementById('play').onclick=(e)=>{{playing=!playing;e.target.textContent=playing?'Pause':'Play';}};
document.getElementById('prev').onclick=()=>{{playing=false;document.getElementById('play').textContent='Play';i=(i+3)%4;}};
document.getElementById('next').onclick=()=>{{playing=false;document.getElementById('play').textContent='Play';i=(i+1)%4;}};
document.getElementById('speed').oninput=(e)=>{{speed=+e.target.value;document.getElementById('sv').textContent=speed+'x';}};
document.getElementById('zoom').oninput=(e)=>zoom(+e.target.value);
zoom(5);requestAnimationFrame(tick);
</script></body></html>'''
os.makedirs(os.path.join(DIR, 'viewer'), exist_ok=True)
open(os.path.join(DIR, 'viewer', 'throw_viewer.html'), 'w', encoding='utf-8').write(html)
print('viewer ok')
