"""Render multi-angle inspection frames for Lift_Throw and Carry_Walk (does NOT overwrite lady_rig.blend)."""
import os
import bpy
from mathutils import Vector

OUT_ROOT = r"c:\Projects\Jueguin\art_source\ai\lady_carry\renders"
os.makedirs(OUT_ROOT, exist_ok=True)

scene = bpy.context.scene
arm = bpy.data.objects["Armature"]
shv = bpy.data.objects["Shovel"]
carry_prop = bpy.data.objects["CarryProp"]
carry_pole_l = bpy.data.objects["CarryElbowPoleL"]
carry_pole_r = bpy.data.objects["CarryElbowPoleR"]

# Hide shovel cleanly for empty-hand lift/carry renders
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

# Light neutral background
if scene.world and scene.world.use_nodes:
    bg = next((n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs["Color"].default_value = (0.93, 0.93, 0.95, 1.0)
        bg.inputs["Strength"].default_value = 1.0

scene.render.film_transparent = False
scene.render.image_settings.media_type = 'IMAGE'
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.resolution_percentage = 100

CAMS = {
    "south": bpy.data.objects["Cam_Front"],
    "east":  bpy.data.objects["Cam_Right"],
    "west":  bpy.data.objects["Cam_Left"],
    "north": bpy.data.objects["Cam_Back"],
}

# Create a temporary 3/4 diagnostic camera for pose & armpit inspection
cam_34_data = bpy.data.cameras.new("Cam_Diag34")
cam_34_data.type = 'ORTHO'
cam_34_data.ortho_scale = 2.45
cam_34 = bpy.data.objects.new("Cam_Diag34", cam_34_data)
scene.collection.objects.link(cam_34)
cam_34.location = Vector((-3.8, -5.2, 2.35))
direction = Vector((0.0, 0.0, 0.90)) - cam_34.location
cam_34.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

def render_seq(subdir, cam, frames, res_x=280, res_y=320, ortho=2.50):
    d = os.path.join(OUT_ROOT, subdir)
    os.makedirs(d, exist_ok=True)
    orig_ortho = cam.data.ortho_scale
    cam.data.ortho_scale = ortho
    scene.camera = cam
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    for i, fr in enumerate(frames, 1):
        scene.frame_set(fr)
        bpy.context.view_layer.update()
        scene.render.filepath = os.path.join(d, f"f_{i:02d}_fr{fr:02d}.png")
        bpy.ops.render.render(write_still=True)
    cam.data.ortho_scale = orig_ortho
    print(f"Rendered {subdir}: {len(frames)} frames")

# 1. Lift_Throw key poses across all 4 game cameras
LIFT_FRAMES = [1, 6, 12, 18, 23, 27, 32, 38]
bind(arm, "Lift_Throw")
bind(carry_prop, "CarryProp_LiftThrow")
bind(carry_pole_l, "CarryPoleL_LiftThrow")
bind(carry_pole_r, "CarryPoleR_LiftThrow")
for view, cam in CAMS.items():
    render_seq(f"lift_throw_{view}", cam, LIFT_FRAMES, res_x=256, res_y=292, ortho=2.55)

# 2. 3/4 diagnostic check of Grab (f1), Hold (f18), Release (f27)
render_seq("lift_throw_diag34", cam_34, [1, 12, 18, 23, 27], res_x=360, res_y=400, ortho=2.45)

# 3. Animated South & East frames for Lift_Throw GIF (every 2 frames: 20 frames)
render_seq("lift_throw_gif_south", CAMS["south"], list(range(1, 41, 2)), res_x=256, res_y=292, ortho=2.55)
render_seq("lift_throw_gif_east",  CAMS["east"],  list(range(1, 41, 2)), res_x=256, res_y=292, ortho=2.55)

# 4. Carry_Walk 8 evenly-spaced poses (South, East, West, North)
CW_FRAMES = [1, 5, 9, 13, 17, 21, 25, 29]
bind(arm, "Carry_Walk")
bind(carry_prop, "CarryProp_CarryWalk")
bind(carry_pole_l, "CarryPoleL_CarryWalk")
bind(carry_pole_r, "CarryPoleR_CarryWalk")
for view in ("south", "east", "west", "north"):
    render_seq(f"carry_walk_{view}", CAMS[view], CW_FRAMES, res_x=256, res_y=292, ortho=2.55)

# 5. Carry_Walk GIF frames (every 2 frames: 15 frames)
render_seq("carry_walk_gif_south", CAMS["south"], list(range(1, 30, 2)), res_x=256, res_y=292, ortho=2.55)
render_seq("carry_walk_gif_east",  CAMS["east"],  list(range(1, 30, 2)), res_x=256, res_y=292, ortho=2.55)

print("ALL RENDERS COMPLETE (lady_rig.blend NOT modified).")
