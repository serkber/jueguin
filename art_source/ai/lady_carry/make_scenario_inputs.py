"""Build template_<view>_1344.png and pose_ref_<view>_1344.png for lift_throw and carry_walk
across all 4 asymmetric views (south, west, east, north)."""
import os
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
SPRITE_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_punch"
W, H = 1344, 756
CW, CH = W // 4, H // 2  # 336 x 378
SCALE = 6
FX, FY = 168, 324  # Exact match to render_scenario_poses.py

for action in ("lift_throw", "carry_walk"):
    for view in ("south", "west", "east", "north"):
        d = os.path.join(BASE, action, view)
        os.makedirs(d, exist_ok=True)
        char = Image.open(os.path.join(SPRITE_ROOT, view, "sprites", f"char_{view}.png")).convert("RGBA")
        char6 = char.resize((char.width * SCALE, char.height * SCALE), Image.NEAREST)
        tx = FX - char6.width // 2   # 168 - 144 = 24
        ty = FY - 45 * SCALE         # 324 - 270 = 54

        tmpl = Image.new("RGBA", (W, H), (255, 255, 255, 255))
        for r in range(2):
            for c in range(4):
                cell = Image.new("RGBA", (CW, CH), (255, 255, 255, 255))
                cell.alpha_composite(char6, (tx, ty))
                tmpl.paste(cell, (c * CW, r * CH))
        tmpl_path = os.path.join(d, f"template_{view}_{W}.png")
        tmpl.convert("RGB").save(tmpl_path)

        pose_ref = Image.new("RGBA", (W, H), (255, 255, 255, 255))
        for idx in range(8):
            r, c = divmod(idx, 4)
            p = Image.open(os.path.join(d, "poses", f"{view}_p{idx+1}.png")).convert("RGBA")
            if p.size != (CW, CH):
                raise ValueError(f"{action}/{view}_p{idx+1} size {p.size} != {(CW, CH)}")
            pose_ref.alpha_composite(p, (c * CW, r * CH))
        pose_path = os.path.join(d, f"pose_ref_{view}_{W}.png")
        pose_ref.convert("RGB").save(pose_path)
        print(f"[{action}/{view}] saved template (tx={tx}, ty={ty}) + pose_ref")
