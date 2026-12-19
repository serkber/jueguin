# Pose reference sheet from the user's own video of the dig (video_ref/<view>.mp4, 480x856 portrait, the action done 3
# times: use ONE repetition). Frames were extracted with imageio-ffmpeg's ffmpeg into frames/<view>30/g_NNN.png
# (full frame rate from START s). The camera doesn't move, so one scale and one offset for all 8 frames keep the
# motion: the person's height (head top to the front shoe's sole) maps to the sprite's 39 rows at 6 px, the front sole
# to the feet row of the template (row 58) and the feet's centre to FEET_X, like make_sheets.py. The room stays in the
# frame (the prompt says the image shows the motion only).
# Usage: python make_video_sheet.py <view>   -> pose_ref_<view>_video.png
import sys
from PIL import Image

S, W, H = 6, 1344, 756
CW, CH = W // 4, H // 2
FEET = 58
FEET_X = {'south': 28, 'north': 28, 'east': 24}
# per view: video frames (8 key poses of one repetition), head top y, front sole y and feet centre x in the video frame
VIEWS = {
    # second repetition (3.5 s + 1.3 s at 29.4 fps): ready, start, thrust, lowest, pry, lift, hands up, back
    'south': dict(dir='frames/south30', frames=[3, 9, 12, 15, 18, 21, 25, 32], head=165, sole=715, feet_x=245),
    # second repetition (3.4 s + 1.5 s): ready, start, thrust, lowest, pry, arms reaching forward, hands back, back
    'east': dict(dir='frames/east30', frames=[1, 5, 8, 11, 15, 20, 28, 36], head=178, sole=675, feet_x=230),
    # second repetition (3.5 s + 1.4 s), seen from behind
    'north': dict(dir='frames/north30', frames=[1, 13, 16, 19, 22, 26, 31, 38], head=170, sole=725, feet_x=200)  # body centre: the feet are off to one side,
}

v = sys.argv[1]
c = VIEWS[v]
k = 39 * S / (c['sole'] - c['head'])
sheet = Image.new('RGB', (W, H), 'white')
for i, n in enumerate(c['frames']):
    im = Image.open(f"{c['dir']}/g_{n:03d}.png").convert('RGB')
    im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    cell = Image.new('RGB', (CW, CH), 'white')
    cell.paste(im, (round(FEET_X[v] * S - c['feet_x'] * k), round(FEET * S - c['sole'] * k)))
    sheet.paste(cell, ((i % 4) * CW, (i // 4) * CH))
sheet.save(f'pose_ref_{v}_video.png')
print('scale', round(k, 3))
