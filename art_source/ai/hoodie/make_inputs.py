# Inputs for the hoodie character's walk / run (same pipeline as ../walk/v2 and ../run/v2):
# src/<view>.png = the user's 48x48 frames (south, east, north); sprites/char_<view>.png = cropped sprite;
# template_<view>_1344.png = the x7 frame standing in all 4x2 cells (48x54 sprite px), feet bottom on row 49, white bg.
import os
import sys
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
for sub in ('walk', 'run'):
    for v in ('south', 'north', 'east'):
        fr = Image.open(os.path.join(HERE, 'src', f'{v}.png')).convert('RGBA')
        bb = fr.getbbox()
        fr.crop(bb).save(os.path.join(HERE, sub, 'sprites', f'char_{v}.png'))
        cell = Image.new('RGBA', (48, 54), (255, 255, 255, 255))
        cell.alpha_composite(fr, (0, 49 - bb[3]))
        sheet = Image.new('RGB', (192, 108), 'white')
        for i in range(8):
            sheet.paste(cell.convert('RGB'), ((i % 4) * 48, (i // 4) * 54))
        sheet.resize((1344, 756), Image.NEAREST).save(os.path.join(HERE, sub, f'template_{v}_1344.png'))
        print(sub, v, bb)
