# One-off edit of walk/generate.mjs and run/generate.mjs: name the limbs by the pose references' colours
# (blender/limb_colors.py: right arm and leg orange, left green), template mode always on, run north on the v2 prompt.
import os
HERE = os.path.dirname(os.path.abspath(__file__))


def edit(f, pairs):
    p = os.path.join(HERE, f)
    s = open(p, encoding='utf-8').read()
    for a, b in pairs:
        assert s.count(a) == 1, (f, a)
        s = s.replace(a, b)
    open(p, 'w', encoding='utf-8').write(s)


BACK = ("    'Seen from behind, the character\\'s right side (ORANGE limbs in image 2) is on the RIGHT of the screen and its "
        "left side (GREEN limbs) on the LEFT of the screen.',\n")
edit('walk/generate.mjs', [
    ("// Usage: node generate.mjs <south|north|west|east> [--2k] [--dry] [--out <name>]   (1K reads char_<view>_7x.png, pose_ref_<view>_1344.png)",
     "// Hoodie copy: always --template (template_<view>_1344.png from ../make_inputs.py), pose references with the right arm and\n"
     "// leg orange and the left ones green (../blender/limb_colors.py, ../make_pose_sheets.py), and the prompt names each pose's\n"
     "// limbs by colour like ../../run/v2. West is mirrored from east (mirror_view.py). No --2k inputs here.\n"
     "// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]"),
    ("const TEMPLATE = process.argv.includes('--template') && !HI;", "const TEMPLATE = !HI;"),
    ("    'the arms swing forward and back, so the forward hand looks a bit bigger and lower.',\n",
     "    'the arms swing forward and back, so the forward hand looks a bit bigger and lower.',\n"
     "    'Seen from the front, the character\\'s right side (ORANGE limbs in image 2) is on the LEFT of the screen and its left side (GREEN limbs) on the RIGHT of the screen.',\n"),
    ("    'Seen from behind, the lifted foot shows the sole of the shoe, and the arms swing forward and back beside the body.',\n",
     "    'Seen from behind, the lifted foot shows the sole of the shoe, and the arms swing forward and back beside the body.',\n" + BACK),
    ("the hood behind the neck, never a front or back view.',\n  ],\n};",
     "the hood behind the neck, never a front or back view.',\n"
     "    'The character\\'s right side (ORANGE limbs in image 2) faces the viewer: the orange arm and leg are the NEAR ones, drawn in front of the body;',\n"
     "    'the green arm and leg are the FAR ones, behind the body and partly hidden by it.',\n  ],\n};"),
    ("  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',\n",
     "  'in a grid of 4 columns x 2 rows. It shows the MOTION only, not the style or the body proportions.',\n"
     "  'In image 2 the mannequin\\'s RIGHT arm and leg are ORANGE and its LEFT arm and leg are GREEN, only so you can tell the two sides apart:',\n"
     "  'follow exactly which limb is where in every pose, but draw the limbs with the character\\'s own colours (olive green sleeves, skin, grey-blue ripped jeans, dark brown boots), never orange or green.',\n"),
    ("'1 contact: one foot steps in front, heel down, the other foot behind on its toes, the opposite arm forward;'",
     "'1 contact: the left (green) foot steps in front, heel down, the right (orange) foot behind on its toes, the right (orange) arm forward and the left (green) arm back;'"),
    ("'2 down: the body is at its lowest, the front leg takes the weight with the knee a little bent;'",
     "'2 down: the body is at its lowest, the left (green) leg in front takes the weight with the knee a little bent;'"),
    ("'3 passing: the supporting leg is straight under the body, the other foot is lifted and passes it, the arms are close to the body;'",
     "'3 passing: the left (green) leg is straight under the body, the right (orange) foot is lifted and passes it, the arms are close to the body;'"),
    ("'4 up: the body is at its highest, the lifted foot reaches forward;'",
     "'4 up: the body is at its highest, the right (orange) foot reaches forward;'"),
    ("'5 to 8: the same four poses with the legs and the arms swapped (the other foot steps in front).'",
     "'5 to 8: the same four poses with the sides swapped: in 5 the right (orange) foot steps in front and the left (green) arm is forward.'"),
])
edit('run/generate.mjs', [
    ("// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]",
     "// Hoodie copy: north uses the same coloured-limb references (../blender/limb_colors.py) and this prompt too.\n"
     "// Usage: node generate.mjs <south|north|east> [--dry] [--out <name>]"),
    ("beside the body.',\n  ],", "beside the body.',\n" + BACK + "  ],"),
])
print('ok')
