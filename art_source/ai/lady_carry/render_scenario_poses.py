"""Render transparent 336x378 key-pose PNGs for Lift_Throw and Carry_Walk across all 4 game cameras.
Does NOT modify or save lady_rig.blend.
"""
import os
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_carry"
W_CELL, H_CELL = 336, 378
TARGET_FX, TARGET_FY = 168.0, 324.0

scene = bpy.context.scene
arm = bpy.data.objects["Armature"]
cb = bpy.data.objects["CharacterBase"]
shv = bpy.data.objects["Shovel"]
carry_prop = bpy.data.objects["CarryProp"]
carry_pole_l = bpy.data.objects["CarryElbowPoleL"]
carry_pole_r = bpy.data.objects["CarryElbowPoleR"]

# Hide shovel for empty-hand lift/carry poses
shv.hide_render = True
for tr in arm.animation_data.nla_tracks:
    tr.mute = True


def bind(obj, act_name):
    act = bpy.data.actions[act_name]
    if not obj.animation_data:
        obj.animation_data_create()
    obj.animation_data.action = act
    if len(act.slots) > 0:
        obj.animation_data.action_slot = act.slots[0]


def proj_px(cam, pt_world, w_px, h_px):
    co = world_to_camera_view(scene, cam, pt_world)
    return co.x * w_px, (1.0 - co.y) * h_px


def eval_bounds(cam, fr):
    scene.frame_set(fr)
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    ev_cb = cb.evaluated_get(dg)
    mesh = ev_cb.to_mesh()
    pts = [proj_px(cam, ev_cb.matrix_world @ v.co, W_CELL, H_CELL) for v in mesh.vertices]
    ev_cb.to_mesh_clear()
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), max(xs), min(ys), max(ys)


def solve_cam_offset(cam, orig_loc, foot_world, ortho):
    cam.data.ortho_scale = ortho
    cam.location = orig_loc.copy()
    horiz_axis = 'y' if cam.name in ("Cam_Right", "Cam_Left") else 'x'
    for _ in range(4):
        bpy.context.view_layer.update()
        fx, fy = proj_px(cam, foot_world, W_CELL, H_CELL)
        # Vertical (Z)
        cam.location.z += 0.1
        bpy.context.view_layer.update()
        _, fy_dz = proj_px(cam, foot_world, W_CELL, H_CELL)
        cam.location.z -= 0.1
        sz = (fy_dz - fy) / 0.1
        if abs(sz) > 1e-4:
            cam.location.z += (TARGET_FY - fy) / sz
        # Horizontal (Y for east/west, X for south/north)
        bpy.context.view_layer.update()
        fx, fy = proj_px(cam, foot_world, W_CELL, H_CELL)
        setattr(cam.location, horiz_axis, getattr(cam.location, horiz_axis) + 0.1)
        bpy.context.view_layer.update()
        fx_dh, _ = proj_px(cam, foot_world, W_CELL, H_CELL)
        setattr(cam.location, horiz_axis, getattr(cam.location, horiz_axis) - 0.1)
        sh = (fx_dh - fx) / 0.1
        if abs(sh) > 1e-4:
            setattr(cam.location, horiz_axis, getattr(cam.location, horiz_axis) + (TARGET_FX - fx) / sh)
    bpy.context.view_layer.update()


# Measure exact standing floor contact midpoint on Lift_Throw f18
bind(arm, "Lift_Throw")
bind(carry_prop, "CarryProp_LiftThrow")
bind(carry_pole_l, "CarryPoleL_LiftThrow")
bind(carry_pole_r, "CarryPoleR_LiftThrow")
scene.frame_set(18)
bpy.context.view_layer.update()
fl = arm.matrix_world @ arm.pose.bones["mixamorig:LeftFoot"].head
fr_p = arm.matrix_world @ arm.pose.bones["mixamorig:RightFoot"].head
FOOT_WORLD = Vector(((fl.x + fr_p.x) * 0.5, (fl.y + fr_p.y) * 0.5, 0.0))
print(f"Measured standing FOOT_WORLD midpoint: ({FOOT_WORLD.x:.3f}, {FOOT_WORLD.y:.3f}, {FOOT_WORLD.z:.3f})")

scene.render.resolution_x = W_CELL
scene.render.resolution_y = H_CELL
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.media_type = 'IMAGE'
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'

CAMS = {
    "south": "Cam_Front",
    "east":  "Cam_Right",
    "west":  "Cam_Left",
    "north": "Cam_Back",
}

ACTIONS = [
    ("lift_throw", "Lift_Throw", "CarryProp_LiftThrow", "CarryPoleL_LiftThrow", "CarryPoleR_LiftThrow", [1, 6, 12, 18, 23, 27, 32, 38]),
    ("carry_walk", "Carry_Walk", "CarryProp_CarryWalk", "CarryPoleL_CarryWalk", "CarryPoleR_CarryWalk", [1, 5, 9, 13, 17, 21, 25, 29]),
]

for folder, arm_act, prop_act, pl_act, pr_act, key_frames in ACTIONS:
    bind(arm, arm_act)
    bind(carry_prop, prop_act)
    bind(carry_pole_l, pl_act)
    bind(carry_pole_r, pr_act)
    for view, cam_name in CAMS.items():
        cam = bpy.data.objects[cam_name]
        scene.camera = cam
        orig_loc = cam.location.copy()
        orig_ortho = cam.data.ortho_scale

        chosen = None
        for ortho in (2.50, 2.60, 2.70, 2.85, 3.00):
            solve_cam_offset(cam, orig_loc, FOOT_WORLD, ortho)
            ok = True
            worst = [999, -999, 999, -999]
            for fr in key_frames:
                x0, x1, y0, y1 = eval_bounds(cam, fr)
                worst = [min(worst[0], x0), max(worst[1], x1), min(worst[2], y0), max(worst[3], y1)]
                if x0 < 10 or x1 > W_CELL - 10 or y0 < 10 or y1 > H_CELL - 10:
                    ok = False
            if ok:
                chosen = (ortho, cam.location.copy(), worst)
                break
        if chosen is None:
            chosen = (cam.data.ortho_scale, cam.location.copy(), worst)
        cam.data.ortho_scale = chosen[0]
        cam.location = chosen[1]
        bpy.context.view_layer.update()

        poses_dir = os.path.join(OUT_ROOT, folder, view, "poses")
        os.makedirs(poses_dir, exist_ok=True)
        for fn in os.listdir(poses_dir):
            if fn.lower().endswith(".png"):
                os.remove(os.path.join(poses_dir, fn))

        w = chosen[2]
        print(f"[{folder}/{view}] ortho={chosen[0]:.2f} bounds x=[{w[0]:.1f},{w[1]:.1f}] y=[{w[2]:.1f},{w[3]:.1f}]")
        for idx, fr in enumerate(key_frames, 1):
            scene.frame_set(fr)
            bpy.context.view_layer.update()
            scene.render.filepath = os.path.join(poses_dir, f"{view}_p{idx}.png")
            bpy.ops.render.render(write_still=True)

        cam.location = orig_loc
        cam.data.ortho_scale = orig_ortho

print("ALL SCENARIO POSES RENDERED (lady_rig.blend NOT modified).")
