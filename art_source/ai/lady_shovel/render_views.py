import os
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_shovel"
VIDEO_DIR = os.path.join(OUT_ROOT, "videos")
os.makedirs(VIDEO_DIR, exist_ok=True)

scene = bpy.context.scene
arm = bpy.data.objects["Armature"]
shv = bpy.data.objects["Shovel"]
cb = bpy.data.objects["CharacterBase"]

# Active actions
sd_act = bpy.data.actions["Shovel_Dig"]
arm.animation_data.action = sd_act
arm.animation_data.action_slot = sd_act.slots[0]
spd_act = bpy.data.actions["Shovel_Prop_Dig"]
shv.animation_data.action = spd_act
shv.animation_data.action_slot = spd_act.slots[0]
for tr in arm.animation_data.nla_tracks:
    tr.mute = True

scene.frame_start = 1
scene.frame_end = 40
scene.render.fps = 30

if scene.world and scene.world.use_nodes:
    bg = next((n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs["Color"].default_value = (0.94, 0.94, 0.95, 1.0)
        bg.inputs["Strength"].default_value = 1.0

tip_local = max(shv.data.vertices, key=lambda v: v.co.z).co.copy()
rear_local = Vector((0.0, 0.0, 0.0))
FOOT_WORLD = Vector((0.13, -0.22, 0.0))
KEY_FRAMES = [1, 6, 10, 13, 18, 24, 30, 35]
W_CELL, H_CELL = 336, 378

VIEW_CFGS = {
    # view: (cam_name, target_foot_x, target_foot_y, mp4_dy)
    "east":  ("Cam_Right", 114.0, 306.0, -0.35),
    "west":  ("Cam_Left",  222.0, 306.0, -0.35),
    "north": ("Cam_Back",  168.0, 324.0,  0.00),
}

def proj_px(cam, pt_world, w_px, h_px):
    co = world_to_camera_view(scene, cam, pt_world)
    return co.x * w_px, (1.0 - co.y) * h_px

def eval_all_bounds(cam, fr, w_px, h_px):
    scene.frame_set(fr)
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    ev_cb = cb.evaluated_get(dg)
    mesh = ev_cb.to_mesh()
    pts_cb = [proj_px(cam, ev_cb.matrix_world @ v.co, w_px, h_px) for v in mesh.vertices]
    ev_cb.to_mesh_clear()
    tip_px = proj_px(cam, shv.matrix_world @ tip_local, w_px, h_px)
    rear_px = proj_px(cam, shv.matrix_world @ rear_local, w_px, h_px)
    foot_px = proj_px(cam, FOOT_WORLD, w_px, h_px)
    xs = [p[0] for p in pts_cb] + [tip_px[0], rear_px[0]]
    ys = [p[1] for p in pts_cb] + [tip_px[1], rear_px[1]]
    return min(xs), max(xs), min(ys), max(ys), foot_px[0], foot_px[1], tip_px[0], tip_px[1]

def solve_cam_offset(cam, orig_loc, target_fx, target_fy, ortho):
    cam.data.ortho_scale = ortho
    cam.location = orig_loc.copy()
    bpy.context.view_layer.update()
    # Solve cam Y (horizontal for east/west) or cam X (horizontal for north) + cam Z (vertical)
    for _ in range(4):
        bpy.context.view_layer.update()
        fx, fy = proj_px(cam, FOOT_WORLD, W_CELL, H_CELL)
        # Vertical (Z)
        cam.location.z += 0.1
        bpy.context.view_layer.update()
        _, fy_dz = proj_px(cam, FOOT_WORLD, W_CELL, H_CELL)
        cam.location.z -= 0.1
        sz = (fy_dz - fy) / 0.1
        if abs(sz) > 1e-4:
            cam.location.z += (target_fy - fy) / sz
        # Horizontal: Y for east/west, X for north
        bpy.context.view_layer.update()
        fx, fy = proj_px(cam, FOOT_WORLD, W_CELL, H_CELL)
        if cam.name in ("Cam_Right", "Cam_Left"):
            cam.location.y += 0.1
            bpy.context.view_layer.update()
            fx_dh, _ = proj_px(cam, FOOT_WORLD, W_CELL, H_CELL)
            cam.location.y -= 0.1
            sh = (fx_dh - fx) / 0.1
            if abs(sh) > 1e-4:
                cam.location.y += (target_fx - fx) / sh
        else:
            cam.location.x += 0.1
            bpy.context.view_layer.update()
            fx_dh, _ = proj_px(cam, FOOT_WORLD, W_CELL, H_CELL)
            cam.location.x -= 0.1
            sh = (fx_dh - fx) / 0.1
            if abs(sh) > 1e-4:
                cam.location.x += (target_fx - fx) / sh
    bpy.context.view_layer.update()

for view, (cam_name, target_fx, target_fy, mp4_dy) in VIEW_CFGS.items():
    cam = bpy.data.objects[cam_name]
    scene.camera = cam
    orig_loc = cam.location.copy()
    orig_ortho = cam.data.ortho_scale
    print(f"\n========== VIEW: {view.upper()} ({cam_name}) ==========")

    # --- PASS A: MP4 Reference Video (512x512, 1-40, 30 fps) ---
    mp4_path = os.path.join(VIDEO_DIR, f"shovel_{view}.mp4")
    cam.location = orig_loc.copy()
    cam.location.y += mp4_dy
    cam.data.ortho_scale = 2.85 if view in ("east", "west") else 2.65
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.media_type = 'VIDEO'
    scene.render.image_settings.file_format = 'FFMPEG'
    scene.render.ffmpeg.format = 'MPEG4'
    scene.render.ffmpeg.codec = 'H264'
    scene.render.ffmpeg.constant_rate_factor = 'MEDIUM'
    scene.render.filepath = mp4_path
    bpy.ops.render.render(animation=True)
    print(f"Rendered MP4: {mp4_path} ({os.path.getsize(mp4_path)} bytes)")

    # --- PASS B: 8 Key Pose PNGs (336x378 RGBA) ---
    poses_dir = os.path.join(OUT_ROOT, view, "poses")
    os.makedirs(poses_dir, exist_ok=True)
    for fn in os.listdir(poses_dir):
        if fn.lower().endswith(".png"):
            os.remove(os.path.join(poses_dir, fn))

    scene.render.resolution_x = W_CELL
    scene.render.resolution_y = H_CELL
    scene.render.film_transparent = True
    scene.render.image_settings.media_type = 'IMAGE'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'

    chosen = None
    for ortho in (2.55, 2.70, 2.85, 3.00, 3.15):
        solve_cam_offset(cam, orig_loc, target_fx, target_fy, ortho)
        ok = True
        worst = [999, -999, 999, -999]
        for fr in KEY_FRAMES:
            x0, x1, y0, y1, fx, fy, tx, ty = eval_all_bounds(cam, fr, W_CELL, H_CELL)
            worst = [min(worst[0], x0), max(worst[1], x1), min(worst[2], y0), max(worst[3], y1)]
            if x0 < 6 or x1 > W_CELL - 6 or y0 < 10 or y1 > H_CELL - 10:
                ok = False
        print(f"  ortho={ortho:.2f} -> x=[{worst[0]:.1f},{worst[1]:.1f}] y=[{worst[2]:.1f},{worst[3]:.1f}] ok={ok}")
        if ok:
            chosen = (ortho, cam.location.copy())
            break
    if chosen is None:
        chosen = (cam.data.ortho_scale, cam.location.copy())
    cam.data.ortho_scale = chosen[0]
    cam.location = chosen[1]
    bpy.context.view_layer.update()
    print(f"  CHOSEN ortho={chosen[0]:.2f} loc=({chosen[1].x:.3f},{chosen[1].y:.3f},{chosen[1].z:.3f})")

    for idx, fr in enumerate(KEY_FRAMES, 1):
        x0, x1, y0, y1, fx, fy, tx, ty = eval_all_bounds(cam, fr, W_CELL, H_CELL)
        out_p = os.path.join(poses_dir, f"{view}_p{idx}.png")
        scene.render.filepath = out_p
        bpy.ops.render.render(write_still=True)
        print(f"    p{idx} (f{fr:2d}): x=[{x0:5.1f},{x1:5.1f}] y=[{y0:5.1f},{y1:5.1f}] foot=({fx:5.1f},{fy:5.1f}) tip=({tx:5.1f},{ty:5.1f})")

    # Restore original camera transform before next view
    cam.location = orig_loc
    cam.data.ortho_scale = orig_ortho

print("\nALL 3 VIEWS RENDERED (lady_rig.blend NOT modified/saved).")
