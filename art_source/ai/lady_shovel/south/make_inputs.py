"""Build template_south_1344.png and pose_ref_south_1344.png (4x2 grid of 336x378 cells)."""
import os
from PIL import Image

D = os.path.dirname(os.path.abspath(__file__))
W, H = 1344, 756
CW, CH = W // 4, H // 2  # 336 x 378
SCALE = 6

# 1) template_south_1344.png (pure white RGB, char_south.png scaled 6x -> 288x288)
#    Placed at x=24 (4 sprite px), y=18 (3 sprite px -> feet at y=18+45*6=288, 90px=15 sprite px below feet for blade!)
char = Image.open(os.path.join(D, "sprites", "char_south.png")).convert("RGBA")
char6 = char.resize((char.width * SCALE, char.height * SCALE), Image.NEAREST)
tx = (CW - char6.width) // 2
ty = 18

tmpl = Image.new("RGBA", (W, H), (255, 255, 255, 255))
for r in range(2):
    for c in range(4):
        tmpl.alpha_composite(char6, (c * CW + tx, r * CH + ty))
tmpl_path = os.path.join(D, "template_south_1344.png")
tmpl.convert("RGB").save(tmpl_path)
print(f"Saved {tmpl_path}: {W}x{H}, char6={char6.size} at cell ({tx},{ty}), feet_y={ty + 45*SCALE}")

# 2) pose_ref_south_1344.png (pure white RGB, 8 rendered Blender poses)
pose_ref = Image.new("RGBA", (W, H), (255, 255, 255, 255))
for idx in range(8):
    r, c = divmod(idx, 4)
    p = Image.open(os.path.join(D, "poses", f"south_p{idx+1}.png")).convert("RGBA")
    if p.size != (CW, CH):
        raise ValueError(f"Unexpected pose size {p.size}, expected {(CW, CH)}")
    pose_ref.alpha_composite(p, (c * CW, r * CH))
pose_path = os.path.join(D, "pose_ref_south_1344.png")
pose_ref.convert("RGB").save(pose_path)
print(f"Saved {pose_path}: {W}x{H}")
