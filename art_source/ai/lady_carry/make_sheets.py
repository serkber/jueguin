"""Stitch rendered Lift_Throw and Carry_Walk PNGs into contact sheets and GIFs."""
import glob
import os
from PIL import Image, ImageDraw

RENDER_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_carry\renders"
ART_DIR = r"C:\Users\SerkBer\.gemini\antigravity\brain\18502432-a8a2-44bf-91ec-2254d545fa83"
os.makedirs(ART_DIR, exist_ok=True)


def make_strip(subdir, labels, out_name):
    paths = sorted(glob.glob(os.path.join(RENDER_ROOT, subdir, "*.png")))
    assert paths, f"No frames in {subdir}"
    imgs = [Image.open(p).convert("RGB") for p in paths]
    w, h = imgs[0].size
    hdr = 24
    sheet = Image.new("RGB", (w * len(imgs), h + hdr), (28, 28, 34))
    draw = ImageDraw.Draw(sheet)
    for i, im in enumerate(imgs):
        sheet.paste(im, (i * w, hdr))
        lbl = labels[i] if i < len(labels) else f"f{i+1}"
        draw.text((i * w + 8, 6), lbl, fill=(230, 230, 238))
    out_p = os.path.join(ART_DIR, out_name)
    sheet.save(out_p)
    print(f"Saved sheet: {out_p} ({sheet.size[0]}x{sheet.size[1]})")


def make_4view_grid(prefix, labels, out_name):
    views = ["south", "east", "west", "north"]
    rows = []
    for v in views:
        paths = sorted(glob.glob(os.path.join(RENDER_ROOT, f"{prefix}_{v}", "*.png")))
        rows.append((v.upper(), [Image.open(p).convert("RGB") for p in paths]))
    w, h = rows[0][1][0].size
    cols = len(rows[0][1])
    lbl_w = 72
    hdr = 26
    sheet = Image.new("RGB", (lbl_w + w * cols, hdr + h * len(views)), (24, 24, 28))
    draw = ImageDraw.Draw(sheet)
    for c in range(cols):
        draw.text((lbl_w + c * w + 8, 7), labels[c], fill=(230, 230, 238))
    for r, (vname, imgs) in enumerate(rows):
        y0 = hdr + r * h
        draw.text((10, y0 + h // 2 - 6), vname, fill=(180, 210, 185))
        for c, im in enumerate(imgs):
            sheet.paste(im, (lbl_w + c * w, y0))
    out_p = os.path.join(ART_DIR, out_name)
    sheet.save(out_p)
    print(f"Saved 4-view grid: {out_p} ({sheet.size[0]}x{sheet.size[1]})")


def make_gif(subdir, out_name, duration_ms=67):
    paths = sorted(glob.glob(os.path.join(RENDER_ROOT, subdir, "*.png")))
    imgs = [Image.open(p).convert("RGBA") for p in paths]
    out_p = os.path.join(ART_DIR, out_name)
    imgs[0].save(out_p, save_all=True, append_images=imgs[1:], duration=duration_ms, loop=0)
    print(f"Saved GIF: {out_p} ({len(imgs)} frames)")


make_4view_grid(
    "lift_throw",
    ["f1 Grab", "f6 Hoist", "f12 Press", "f18 Hold", "f23 Wind", "f27 Release", "f32 Follow", "f38 Rec"],
    "lady_lift_throw_4views.png",
)
make_strip(
    "lift_throw_diag34",
    ["f1 Grab (3/4)", "f12 Press (3/4)", "f18 Hold (3/4)", "f23 Wind (3/4)", "f27 Release (3/4)"],
    "lady_lift_throw_diag34.png",
)
make_4view_grid(
    "carry_walk",
    ["f1", "f5", "f9", "f13", "f17", "f21", "f25", "f29"],
    "lady_carry_walk_4views.png",
)
make_gif("lift_throw_gif_south", "lady_lift_throw_south.gif", duration_ms=67)
make_gif("lift_throw_gif_east",  "lady_lift_throw_east.gif",  duration_ms=67)
make_gif("carry_walk_gif_south", "lady_carry_walk_south.gif", duration_ms=67)
make_gif("carry_walk_gif_east",  "lady_carry_walk_east.gif",  duration_ms=67)
