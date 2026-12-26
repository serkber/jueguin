import os
import bpy

VIDEOS = {
    "south": r"C:\Users\SerkBer\.gemini\antigravity\brain\18502432-a8a2-44bf-91ec-2254d545fa83\.user_uploaded\media_1798116971380_008f0a1d.mp4",
    "west":  r"C:\Users\SerkBer\.gemini\antigravity\brain\18502432-a8a2-44bf-91ec-2254d545fa83\.user_uploaded\media_1798116971326_d6fc789d.mp4",
    "east":  r"C:\Users\SerkBer\.gemini\antigravity\brain\18502432-a8a2-44bf-91ec-2254d545fa83\.user_uploaded\media_1798116971353_d46c1343.mp4",
    "north": r"C:\Users\SerkBer\.gemini\antigravity\brain\18502432-a8a2-44bf-91ec-2254d545fa83\.user_uploaded\media_1798116971337_e5c8a43a.mp4",
}

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_walk_video\raw_frames"

scene = bpy.context.scene
scene.render.resolution_x = 768
scene.render.resolution_y = 768
scene.render.resolution_percentage = 100
scene.render.use_sequencer = True
scene.render.image_settings.media_type = 'IMAGE'
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'

# CRITICAL: bypass Filmic/AgX tone mapping so pure white stays (255, 255, 255)!
scene.view_settings.view_transform = 'Standard'
scene.view_settings.look = 'None'
scene.view_settings.exposure = 0.0
scene.view_settings.gamma = 1.0
scene.sequencer_colorspace_settings.name = 'sRGB'

se = scene.sequence_editor_create()

for view, path in VIDEOS.items():
    out_dir = os.path.join(OUT_ROOT, view)
    os.makedirs(out_dir, exist_ok=True)
    # Remove any old strips
    for s in list(se.strips):
        se.strips.remove(s)
    strip = se.strips.new_movie(name=view, filepath=path, channel=1, frame_start=1)
    n_frames = int(strip.frame_final_duration)
    scene.frame_start = 1
    scene.frame_end = n_frames
    scene.render.filepath = os.path.join(out_dir, "f_")
    print(f"[{view}] decoding {n_frames} frames -> {out_dir}")
    bpy.ops.render.render(animation=True)
    print(f"[{view}] done ({len([x for x in os.listdir(out_dir) if x.endswith('.png')])} PNGs)")

print("ALL_DECODED_OK")
