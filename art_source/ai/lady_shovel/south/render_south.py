import os
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_shovel"
VIDEO_PATH = os.path.join(OUT_ROOT, "videos", "shovel_south.mp4")
POSES_DIR = os.path.join(OUT_ROOT, "south", "poses")
os.makedirs(os.path.dirname(VIDEO_PATH), exist_ok=True)
os.makedirs(POSES_DIR, exist_ok=True)

scene = bpy.context.scene
arm = bpy.data.objects["Armature"]
shv = bpy.data.objects["Shovel"]
cb = bpy.data.objects["CharacterBase"]
cam = bpy.data.objects["Cam_Front"]

# Ensure Shovel_Dig and Shovel_Prop_Dig active
sd_act = bpy.data.actions["Shovel_Dig"]
arm.animation_data.action = sd_act
arm.animation_data.action_slot = sd_act.slots[0]
spd_act = bpy.data.actions["Shovel_Prop_Dig"]
shv.animation_data.action = spd_act
shv.animation_data.action_slot = spd_act.slots[0]
for tr in arm.animation_data.nla_tracks:
    tr.mute = True

# Hide helper empties from render just in case (empties don't render, this keeps things explicit)
scene.camera = cam
scene.frame_start = 1
scene.frame_end = 40
scene.render.fps = 30

orig_loc = cam.location.copy()
orig_ortho = cam.data.ortho_scale
tip_local = max(shv.data.vertices, key=lambda v: v.co.z).co.copy()
print("Shovel tip_local:", tuple(round(c, 4) for c in tip_local))

# Compute evaluated CharacterBase + Shovel projected Y bounds helper
def proj_y_px(pt_world, height_px):
    co = world_to_camera_view(scene, cam, pt_world)
    # world_to_camera_view gives y=0 at bottom, y=1 at top -> pixel y from top:
    return (1.0 - co.y) * height_px

def eval_bounds(fr, height_px):
    scene.frame_set(fr)
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    ev_cb = cb.evaluated_get(dg)
    mesh = ev_cb.to_mesh()
    ys = [proj_y_px(ev_cb.matrix_world @ v.co, height_px) for v in mesh.vertices]
    ev_cb.to_mesh_clear()
    tip_w = shv.matrix_world @ tip_local
    tip_y = proj_y_px(tip_w, height_px)
    foot_y = proj_y_px(Vector((0.13, -0.22, 0.0)), height_px)
    return min(ys), max(ys), foot_y, tip_y

# --- PASS A: Reference MP4 video (512x512, 1-40, 30fps) ---
cam.location = orig_loc.copy()
cam.location.z -= 0.14  # shift down slightly so blade tip has clean bottom margin
cam.data.ortho_scale = 2.72
scene.render.resolution_x = 512
scene.render.resolution_y = 512
scene.render.resolution_percentage = 100
scene.render.film_transparent = False
# Clean light grey-white background for MP4 readability
if scene.world and scene.world.use_nodes:
    bg = next((n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs["Color"].default_value = (0.94, 0.94, 0.95, 1.0)
        bg.inputs["Strength"].default_value = 1.0

scene.render.image_settings.media_type = 'VIDEO'
scene.render.image_settings.file_format = 'FFMPEG'
scene.render.ffmpeg.format = 'MPEG4'
scene.render.ffmpeg.codec = 'H264'
scene.render.ffmpeg.constant_rate_factor = 'MEDIUM'
scene.render.filepath = VIDEO_PATH
if not os.path.exists(VIDEO_PATH) or os.path.getsize(VIDEO_PATH) < 1000:
    bpy.ops.render.render(animation=True)
    print("Rendered MP4:", VIDEO_PATH, "size:", os.path.getsize(VIDEO_PATH))
else:
    print("MP4 already exists, skipping:", VIDEO_PATH, "size:", os.path.getsize(VIDEO_PATH))

# --- PASS B: 8 Key Pose PNGs (336x378 RGBA, transparent) ---
# Frame camera so planted LeftFoot sole (0.13, -0.22, 0.0) projects to y_px ~ 286 of 378
# AND f13/f18 blade tip projects <= 362 (>= 16 px bottom margin)!
H_CELL = 378
W_CELL = 336
scene.render.resolution_x = W_CELL
scene.render.resolution_y = H_CELL
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.media_type = 'IMAGE'
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'

# Search clean (ortho_scale, cam_dz) mathematically without rendering
best_cfg = None
KEY_FRAMES = [1, 6, 10, 13, 18, 24, 30, 35]
for ortho in (2.55, 2.65, 2.75, 2.85, 2.95, 3.05, 3.15):
    cam.data.ortho_scale = ortho
    cam.location = orig_loc.copy()
    bpy.context.view_layer.update()
    # Solve dz linearly in 3 iterations (always update view_layer so cam.matrix_world refreshes!)
    for _ in range(3):
        bpy.context.view_layer.update()
        fy = proj_y_px(Vector((0.13, -0.22, 0.0)), H_CELL)
        cam.location.z += 0.1
        bpy.context.view_layer.update()
        fy2 = proj_y_px(Vector((0.13, -0.22, 0.0)), H_CELL)
        cam.location.z -= 0.1
        slope = (fy2 - fy) / 0.1
        cam.location.z += (286.0 - fy) / slope
    bpy.context.view_layer.update()
    min_y1, max_y1, fy1, _ = eval_bounds(1, H_CELL)
    _, _, _, ty13 = eval_bounds(13, H_CELL)
    _, _, _, ty18 = eval_bounds(18, H_CELL)
    max_tip = max(ty13, ty18)
    print(f"ortho={ortho:.2f} dz={cam.location.z - orig_loc.z:+.3f} -> f1=[{min_y1:.1f},{max_y1:.1f}] foot_y={fy1:.1f} tip13={ty13:.1f} tip18={ty18:.1f}")
    if min_y1 >= 18.0 and max_tip <= 362.0:
        best_cfg = (ortho, cam.location.z)
        break

if best_cfg is None:
    # Fall back to the largest ortho tested (still logged)
    best_cfg = (cam.data.ortho_scale, cam.location.z)

cam.data.ortho_scale, cam.location.z = best_cfg
print(f"CHOSEN pose cam: ortho={cam.data.ortho_scale:.2f} loc=({cam.location.x:.3f},{cam.location.y:.3f},{cam.location.z:.3f})")

# Clear stale poses
for fn in os.listdir(POSES_DIR):
    if fn.lower().endswith(".png"):
        os.remove(os.path.join(POSES_DIR, fn))

print("\n=== PROJECTED BOUNDS FOR 8 KEY POSES ===")
for idx, fr in enumerate(KEY_FRAMES, 1):
    min_y, max_y, fy, ty = eval_bounds(fr, H_CELL)
    out_p = os.path.join(POSES_DIR, f"south_p{idx}.png")
    scene.render.filepath = out_p
    bpy.ops.render.render(write_still=True)
    print(f"  p{idx} (f{fr:2d}): char_y=[{min_y:5.1f},{max_y:5.1f}] foot_y={fy:5.1f} tip_y={ty:5.1f} -> {os.path.basename(out_p)}")

print("HEADLESS RENDER DONE (lady_rig.blend NOT modified/saved).")
