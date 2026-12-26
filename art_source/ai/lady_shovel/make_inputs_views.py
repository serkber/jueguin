"""Build template_<view>_1344.png and pose_ref_<view>_1344.png for west, east, north.
Composites char6 onto an individual 336x378 cell FIRST so off-center tx NEVER bleeds into neighbor cells."""
import os
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
W, H = 1344, 756
CW, CH = W // 4, H // 2  # 336 x 378
SCALE = 6

# Exact match to render_views.py projected (target_foot_x, target_foot_y)
ANCHORS = {
    "east":  (114, 306),  # tx = 114 - 144 = -30, ty = 306 - 270 = 36
    "west":  (222, 306),  # tx = 222 - 144 = +78, ty = 306 - 270 = 36
    "north": (168, 324),  # tx = 168 - 144 = +24, ty = 324 - 270 = 54
}

for view, (fx, fy) in ANCHORS.items():
    d = os.path.join(BASE, view)
    char = Image.open(os.path.join(d, "sprites", f"char_{view}.png")).convert("RGBA")
    char6 = char.resize((char.width * SCALE, char.height * SCALE), Image.NEAREST)
    tx = fx - char6.width // 2
    ty = fy - 45 * SCALE

    tmpl = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    for r in range(2):
        for c in range(4):
            # Clip cleanly to individual 336x378 cell canvas first!
            cell = Image.new("RGBA", (CW, CH), (255, 255, 255, 255))
            cell.alpha_composite(char6, (tx, ty))
            tmpl.paste(cell, (c * CW, r * CH))
    tmpl_path = os.path.join(d, f"template_{view}_1344.png")
    tmpl.convert("RGB").save(tmpl_path)

    pose_ref = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    for idx in range(8):
        r, c = divmod(idx, 4)
        p = Image.open(os.path.join(d, "poses", f"{view}_p{idx+1}.png")).convert("RGBA")
        if p.size != (CW, CH):
            raise ValueError(f"{view}_p{idx+1} size {p.size} != {(CW, CH)}")
        pose_ref.alpha_composite(p, (c * CW, r * CH))
    pose_path = os.path.join(d, f"pose_ref_{view}_1344.png")
    pose_ref.convert("RGB").save(pose_path)
    print(f"[{view}] saved template (tx={tx}, ty={ty}, feet=({fx},{fy})) + pose_ref")
