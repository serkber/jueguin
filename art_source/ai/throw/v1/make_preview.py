# Contact sheets of the mannequin renders: 4 views (rows) x the poses (columns), with and without the box, and an
# animated preview of the 4 views side by side. (The first 8-pose version is kept in 8poses/.)
from PIL import Image, ImageDraw
views = ['south', 'north', 'east', 'west']
names = ['1 hold', '2 windup', '3 release', '4 follow']
ms = [300, 220, 120, 400]   # per pose, like a one-shot throw (the game then goes back to idle)
n = len(names)
cell = 256


def load(folder, v, i):
    im = Image.open(f'{folder}/{v}_p{i + 1}.png').convert('RGBA')
    bg = Image.new('RGBA', im.size, 'white'); bg.alpha_composite(im)
    return bg.convert('RGB').resize((cell, cell), Image.LANCZOS)


for folder, out in (('poses_box', 'preview_box.png'), ('poses', 'preview.png')):
    sheet = Image.new('RGB', (cell * n, cell * 4), 'white')
    for r, v in enumerate(views):
        for i in range(n):
            sheet.paste(load(folder, v, i), (i * cell, r * cell))
    d = ImageDraw.Draw(sheet)
    for i, name in enumerate(names): d.text((i * cell + 6, 4), name, fill='black')
    for r, v in enumerate(views): d.text((6, r * cell + 18), v, fill='black')
    sheet.save(out)

frames = []
for i in range(n):
    row = Image.new('RGB', (cell * 4, cell), 'white')
    for c, v in enumerate(views):
        row.paste(load('poses_box', v, i), (c * cell, 0))
    frames.append(row)
frames[0].save('preview_box.gif', save_all=True, append_images=frames[1:], duration=ms, loop=0)
print('ok')
