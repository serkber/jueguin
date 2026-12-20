# Rewrites the hero's prompt lines in the copied generate scripts for the hoodie character.
import sys
R = [
    ("Run cycle of the yellow-jacket character", "Run cycle of the hoodie character (copied from ../../run)"),
    ("Walk cycle of the yellow-jacket character (sprites/src_sheet.png", "Walk cycle of the hoodie character (copied from ../../walk/v2; sprites/char_<view>.png"),
    ("the whole face, the open grey shirt with its yellow lining over the white t-shirt, never a side or back view.",
     "the whole face under the long black bangs, the front of the baggy olive green hoodie with its kangaroo pocket, never a side or back view."),
    ("only the back of the head (hair and ears, no face) and the back of the grey shirt with the yellow panel, never a front or side view.",
     "only the back of the head (messy black hair, no face) and the back of the olive green hoodie with the hood lying on the shoulders, never a front or side view."),
    ("(grey sleeves, skin, dark blue jeans, black shoes)", "(olive green sleeves, skin, grey-blue ripped jeans, dark brown boots)"),
    ("same messy brown hair with the same volume, same face,", "same messy spiky black hair with the same volume and the long bangs over the eyes, same face,"),
    ("same open grey short-sleeved shirt with yellow lining, same white t-shirt, same dark blue jeans, same black shoes.",
     "same baggy olive green long-sleeved hoodie (hood down, the same dirt stains), same grey-blue ripped jeans with the same torn patches, same dark brown boots."),
    ("the shirt seen from the side", "the hoodie seen from the side, the hood behind the neck"),
    ("run1-", "hoodie-run1-"), ("run2-", "hoodie-run2-"), ("walk2-", "hoodie-walk2-"),
]
for f in sys.argv[1:]:
    s = open(f, encoding='utf-8').read()
    for a, b in R:
        s = s.replace(a, b)
    open(f, 'w', encoding='utf-8').write(s)
