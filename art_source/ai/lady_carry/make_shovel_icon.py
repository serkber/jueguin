import os
from PIL import Image

OUT_PATH = r"c:\Projects\Jueguin\public\library\jueguin\items\shovel.png"
PREVIEW_PATH = r"c:\Projects\Jueguin\art_source\ai\lady_carry\shovel_icon_x8.png"
os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
os.makedirs(os.path.dirname(PREVIEW_PATH), exist_ok=True)

# 16x16 pixel-art diagonal shovel matching Lady's shovel palette:
#   . = transparent
#   o = outline (#141218)
#   D = wood dark (#52301a)
#   W = wood mid (#7a4b2a)
#   L = wood light (#a86e40)
#   s = steel dark (#556073)
#   S = steel mid (#8f9bb0)
#   H = steel highlight (#c2cede)
PALETTE = {
    ".": (0, 0, 0, 0),
    "o": (20, 18, 24, 255),
    "D": (82, 48, 26, 255),
    "W": (122, 75, 42, 255),
    "L": (168, 110, 64, 255),
    "s": (85, 96, 115, 255),
    "S": (143, 155, 176, 255),
    "H": (194, 206, 222, 255),
}

GRID = [
    "...........ooo..",
    "..........oLLDo.",
    "..........oWoWo.",
    "..........oLWo..",
    ".........oLWo...",
    "........oLWo....",
    ".......oLWo.....",
    "......oLWo......",
    "...oooLWo.......",
    "..oHHssWo.......",
    ".oHSHHSo........",
    ".oHSSSsHo.......",
    ".oHSSssso.......",
    ".oSSssoo........",
    ".ossoo..........",
    "..oo............",
]

assert len(GRID) == 16 and all(len(r) == 16 for r in GRID)

img = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
px = img.load()
for y, row in enumerate(GRID):
    for x, ch in enumerate(row):
        px[x, y] = PALETTE[ch]

img.save(OUT_PATH)
img.resize((128, 128), Image.NEAREST).save(PREVIEW_PATH)
print(f"Saved {OUT_PATH} and preview {PREVIEW_PATH}")
