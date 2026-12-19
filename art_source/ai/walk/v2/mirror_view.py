# Make one side view from the other by mirroring the cleaned frames (e.g. west from east), keeping the feet anchor
# at x = FW / 2 (frame size FRAME, default 64, feet row FOOT_Y, default 58). Writes the same outputs as process.py: frames, x8 copies, sheet, preview GIF, x3
# comparison with the target view's original sprite, zip.
# Usage: python mirror_view.py <src result dir> <src view> <out dir> <out view>
import os, shutil, sys, zipfile
import numpy as np
from PIL import Image

src_dir, src_view, out_dir, view = sys.argv[1:5]
DIR = os.path.dirname(os.path.abspath(__file__))
FW = FH = int(os.environ.get('FRAME', 64))
FOOT_Y = int(os.environ.get('FOOT_Y', 58))
sheet = np.array(Image.open(os.path.join(src_dir, f'out_{src_view}', f'walk_{src_view}_sheet.png')).convert('RGBA'))
n = sheet.shape[1] // FW
frames = []
for i in range(n):
    f = sheet[:, i * FW:(i + 1) * FW]
    assert not f[:, 0, 3].any(), f'frame {i + 1} touches the left edge'
    m = np.zeros_like(f)
    m[:, 1:] = f[:, :0:-1]  # mirror around x = FW / 2 (x -> FW - x)
    frames.append(m)

d = os.path.join(out_dir, f'out_{view}')
shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
name = f'walk_{view}'
for i, f in enumerate(frames):
    im = Image.fromarray(f)
    im.save(f'{d}/{name}_{i + 1:02d}.png')
    im.resize((FW * 8, FH * 8), Image.NEAREST).save(f'{d}/{name}_{i + 1:02d}_x8.png')
Q = np.concatenate(frames, axis=1)
Image.fromarray(Q).save(f'{d}/{name}_sheet.png')
Image.fromarray(Q).resize((Q.shape[1] * 8, FH * 8), Image.NEAREST).save(f'{d}/{name}_sheet_x8.png')
gf = []
for f in frames:
    bg = Image.new('RGBA', (FW, FH), (210, 210, 210, 255)); bg.alpha_composite(Image.fromarray(f))
    gf.append(bg.convert('RGB').resize((FW * 4, FH * 4), Image.NEAREST))
gf[0].save(f'{d}/{name}_preview.gif', save_all=True, append_images=gf[1:],
           duration=125, loop=0)
orig = Image.open(os.path.join(DIR, 'sprites', f'char_{view}.png')).convert('RGBA')
cmp_img = Image.new('RGBA', (FW * (n + 1), FH), (210, 210, 210, 255))
cmp_img.alpha_composite(orig, ((FW - orig.width) // 2, FOOT_Y + 1 - orig.height))
for i, f in enumerate(frames):
    cmp_img.alpha_composite(Image.fromarray(f), ((i + 1) * FW, 0))
cmp_img.resize((cmp_img.width * 3, cmp_img.height * 3), Image.NEAREST).save(os.path.join(out_dir, 'compare_x3.png'))
with zipfile.ZipFile(os.path.join(out_dir, f'{name}_frames.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(d)):
        z.write(os.path.join(d, f), f)
print('done', d)
