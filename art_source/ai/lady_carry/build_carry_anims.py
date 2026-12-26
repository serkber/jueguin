"""Build Lift_Throw (1..40) and Carry_Walk (1..30) animations on lady_rig.blend.

Preserves Walk, Cross_Punch, Shovel_Dig, and all existing ShovelIK_* constraints untouched.
Uses dedicated CarryProp / CarryGripL / CarryGripR / CarryElbowPoleL/R / CarryFootTgtL/R empties
and CarryIK_* constraints isolated via CONSTANT influence=0.0 keyframes in other actions.
"""
import math
import os
import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

BLEND_PATH = r"c:\Projects\Jueguin\art_source\ai\lady_punch\blender\lady_rig.blend"

scene = bpy.context.scene
arm = bpy.data.objects["Armature"]
cb = bpy.data.objects["CharacterBase"]
shv = bpy.data.objects["Shovel"]

# ---------------------------------------------------------------------------
# Blender 5.3 Action Slot helpers
# ---------------------------------------------------------------------------
def get_or_create_action(name: str, obj: bpy.types.Object) -> bpy.types.Action:
    act = bpy.data.actions.get(name)
    if act is None:
        act = bpy.data.actions.new(name=name)
    if not obj.animation_data:
        obj.animation_data_create()
    if len(act.slots) == 0:
        slot = act.slots.new(id_type='OBJECT', name=obj.name)
    else:
        slot = act.slots[0]
    act.use_fake_user = True
    obj.animation_data.action = act
    obj.animation_data.action_slot = slot
    return act


def bind_action(obj: bpy.types.Object, act: bpy.types.Action) -> None:
    if not obj.animation_data:
        obj.animation_data_create()
    obj.animation_data.action = act
    if len(act.slots) > 0:
        obj.animation_data.action_slot = act.slots[0]


def get_fcurves(act: bpy.types.Action):
    """Return the channelbag fcurves list for Blender 5.3 layered actions."""
    slot = act.slots[0]
    for layer in act.layers:
        for strip in layer.strips:
            cb_bag = strip.channelbag(slot)
            if cb_bag is not None:
                return cb_bag.fcurves
    return []


def clear_action_keys(act: bpy.types.Action) -> None:
    # Remove all layers and start fresh so re-runs are deterministic
    while len(act.layers) > 0:
        act.layers.remove(act.layers[0])
    # Ensure a slot exists
    if len(act.slots) == 0:
        act.slots.new(id_type='OBJECT', name="OBSlot")


def set_key_interpolation(act: bpy.types.Action, data_path: str, interp: str = 'CONSTANT', frame: int | None = None):
    for fc in get_fcurves(act):
        if fc.data_path == data_path:
            for kp in fc.keyframe_points:
                if frame is None or abs(kp.co.x - frame) < 0.01:
                    kp.interpolation = interp


def key_const_inf(act: bpy.types.Action, bone_name: str, cname: str, value: float, frame: int = 1):
    pb = arm.pose.bones[bone_name]
    con = pb.constraints[cname]
    dp = f'pose.bones["{bone_name}"].constraints["{cname}"].influence'
    # Remove existing keys on this fcurve to avoid clutter on re-run
    for fc in list(get_fcurves(act)):
        if fc.data_path == dp:
            while len(fc.keyframe_points) > 0:
                fc.keyframe_points.remove(fc.keyframe_points[0])
    con.influence = value
    con.keyframe_insert(data_path="influence", frame=frame)
    set_key_interpolation(act, dp, 'CONSTANT', frame)


def get_or_create_empty(name: str, parent: bpy.types.Object | None = None, size: float = 0.06) -> bpy.types.Object:
    obj = bpy.data.objects.get(name)
    if obj is None:
        obj = bpy.data.objects.new(name, None)
        obj.empty_display_type = 'PLAIN_AXES'
        obj.empty_display_size = size
        scene.collection.objects.link(obj)
    obj.parent = parent
    obj.hide_render = True
    return obj


# ---------------------------------------------------------------------------
# 1. Measure standing reference poses from Walk f1
# ---------------------------------------------------------------------------
walk_act = bpy.data.actions["Walk"]
bind_action(arm, walk_act)
scene.frame_set(1)
bpy.context.view_layer.update()

rest_hips_world = (arm.matrix_world @ arm.pose.bones["mixamorig:Hips"].head).copy()
rest_foot_l = (arm.matrix_world @ arm.pose.bones["mixamorig:LeftFoot"].head).copy()
rest_foot_r = (arm.matrix_world @ arm.pose.bones["mixamorig:RightFoot"].head).copy()

dg = bpy.context.evaluated_depsgraph_get()
ev = cb.evaluated_get(dg)
m = ev.to_mesh()
head_top_z = max((ev.matrix_world @ v.co).z for v in m.vertices)
ev.to_mesh_clear()

# Shoulder rest positions and bone lengths
arm_len_l = arm.data.bones["mixamorig:LeftArm"].length + arm.data.bones["mixamorig:LeftForeArm"].length
arm_len_r = arm.data.bones["mixamorig:RightArm"].length + arm.data.bones["mixamorig:RightForeArm"].length
print(f"Measured: head_top_z={head_top_z:.3f} rest_hips={tuple(round(v,3) for v in rest_hips_world)} arm_len=({arm_len_l:.3f},{arm_len_r:.3f})")

# Mute NLA tracks during authoring
for tr in arm.animation_data.nla_tracks:
    tr.mute = True

# ---------------------------------------------------------------------------
# 2. Create dedicated Carry rig empties + IK constraints (idempotent)
# ---------------------------------------------------------------------------
carry_prop = get_or_create_empty("CarryProp", None, size=0.12)
carry_grip_l = get_or_create_empty("CarryGripL", carry_prop, size=0.06)
carry_grip_r = get_or_create_empty("CarryGripR", carry_prop, size=0.06)
carry_grip_l.location = Vector((+0.22, 0.0, 0.0))  # Character's LEFT is +X when facing -Y
carry_grip_r.location = Vector((-0.22, 0.0, 0.0))  # Character's RIGHT is -X when facing -Y

carry_pole_l = get_or_create_empty("CarryElbowPoleL", None, size=0.08)
carry_pole_r = get_or_create_empty("CarryElbowPoleR", None, size=0.08)
carry_foot_l = get_or_create_empty("CarryFootTgtL", None, size=0.08)
carry_foot_r = get_or_create_empty("CarryFootTgtR", None, size=0.08)
knee_pole_l = bpy.data.objects["KneePoleL"]
knee_pole_r = bpy.data.objects["KneePoleR"]

def ensure_ik(bone_name: str, cname: str, target: bpy.types.Object, pole: bpy.types.Object, pole_angle: float):
    pb = arm.pose.bones[bone_name]
    con = pb.constraints.get(cname)
    if con is None:
        con = pb.constraints.new('IK')
        con.name = cname
    con.target = target
    con.pole_target = pole
    con.pole_angle = pole_angle
    con.chain_count = 2
    con.use_stretch = False
    con.influence = 0.0
    return con

# Mixamo arm pole angles: Left is ~0 rad, Right is ~pi rad for exact bilateral symmetry
pa_arm_l = 0.0
pa_arm_r = math.pi
pa_leg_l = arm.pose.bones["mixamorig:LeftLeg"].constraints["ShovelIK_FootL"].pole_angle
pa_leg_r = arm.pose.bones["mixamorig:RightLeg"].constraints["ShovelIK_FootR"].pole_angle

ensure_ik("mixamorig:LeftForeArm",  "CarryIK_L",     carry_grip_l, carry_pole_l, pa_arm_l)
ensure_ik("mixamorig:RightForeArm", "CarryIK_R",     carry_grip_r, carry_pole_r, pa_arm_r)
ensure_ik("mixamorig:LeftLeg",      "CarryIK_FootL", carry_foot_l, knee_pole_l,  pa_leg_l)
ensure_ik("mixamorig:RightLeg",     "CarryIK_FootR", carry_foot_r, knee_pole_r,  pa_leg_r)

SHOVEL_CONS = [
    ("mixamorig:LeftForeArm",  "ShovelIK_L"),
    ("mixamorig:RightForeArm", "ShovelIK_R"),
    ("mixamorig:LeftLeg",      "ShovelIK_FootL"),
    ("mixamorig:RightLeg",     "ShovelIK_FootR"),
]
CARRY_CONS = [
    ("mixamorig:LeftForeArm",  "CarryIK_L"),
    ("mixamorig:RightForeArm", "CarryIK_R"),
    ("mixamorig:LeftLeg",      "CarryIK_FootL"),
    ("mixamorig:RightLeg",     "CarryIK_FootR"),
]

# ---------------------------------------------------------------------------
# 3. Isolate CarryIK_* = 0.0 in ALL existing actions (Walk, Cross_Punch, Shovel_Dig)
# ---------------------------------------------------------------------------
for existing_name in ("Walk", "Cross_Punch", "Shovel_Dig"):
    act = bpy.data.actions[existing_name]
    bind_action(arm, act)
    for bname, cname in CARRY_CONS:
        key_const_inf(act, bname, cname, 0.0, frame=1)
    print(f"Isolated CarryIK_* = 0.0 in {existing_name}")

# Helper to compute world-axis rotation delta applied to a pose bone
def apply_world_delta_rot(pb: bpy.types.PoseBone, rot_euler_xyz_deg: tuple[float, float, float]):
    """Rotate `pb` around Blender world X/Y/Z axes by degrees (additive over rest-basis pose)."""
    rot_w = Euler([math.radians(a) for a in rot_euler_xyz_deg], 'XYZ').to_matrix().to_4x4()
    mw = arm.matrix_world @ pb.matrix
    # Rotate bone matrix around its head in world space
    head = mw.translation.copy()
    new_mw = Matrix.Translation(head) @ rot_w @ Matrix.Translation(-head) @ mw
    pb.matrix = arm.matrix_world.inverted() @ new_mw
    bpy.context.view_layer.update()


def set_bone_world_head(pb: bpy.types.PoseBone, world_pos: Vector):
    mw = arm.matrix_world @ pb.matrix
    mw.translation = world_pos
    pb.matrix = arm.matrix_world.inverted() @ mw
    bpy.context.view_layer.update()


def reset_pose_bones_to_rest():
    for pb in arm.pose.bones:
        pb.location = Vector((0, 0, 0))
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0))
        pb.rotation_euler = Euler((0, 0, 0))
        pb.scale = Vector((1, 1, 1))
    bpy.context.view_layer.update()


def align_bone_direction(pb: bpy.types.PoseBone, desired_dir_world: Vector):
    """Orient bone's Y (head->tail) axis toward desired_dir_world cleanly."""
    mw = arm.matrix_world @ pb.matrix
    cur_dir = (mw.to_3x3() @ Vector((0, 1, 0))).normalized()
    tgt_dir = desired_dir_world.normalized()
    q_delta = cur_dir.rotation_difference(tgt_dir)
    head = mw.translation.copy()
    new_mw = Matrix.Translation(head) @ q_delta.to_matrix().to_4x4() @ Matrix.Translation(-head) @ mw
    pb.matrix = arm.matrix_world.inverted() @ new_mw
    bpy.context.view_layer.update()


# ---------------------------------------------------------------------------
# 4. Author Lift_Throw (1..40, 30 fps) + helper actions
# ---------------------------------------------------------------------------
# Character faces -Y; Left is +X; Right is -X; Up is +Z.
# Positive world-X rotation tilts top of spine/torso forward toward -Y.
# For Mixamo LeftShoulder (+X): positive world-Y rotates tip UP (+Z)? Let's verify by direction helper!
# Actually align_bone_direction on LeftShoulder/RightShoulder is 100% immune to axis sign confusion.

lt_act = get_or_create_action("Lift_Throw", arm)
clear_action_keys(lt_act)
bind_action(arm, lt_act)

cp_lt_act = get_or_create_action("CarryProp_LiftThrow", carry_prop)
clear_action_keys(cp_lt_act)
bind_action(carry_prop, cp_lt_act)

pl_lt_act = get_or_create_action("CarryPoleL_LiftThrow", carry_pole_l)
clear_action_keys(pl_lt_act)
bind_action(carry_pole_l, pl_lt_act)

pr_lt_act = get_or_create_action("CarryPoleR_LiftThrow", carry_pole_r)
clear_action_keys(pr_lt_act)
bind_action(carry_pole_r, pr_lt_act)

# Fixed wide athletic foot targets for Lift_Throw
FOOT_L_POS = Vector((+0.16, -0.06, 0.10))
FOOT_R_POS = Vector((-0.16, +0.08, 0.10))
carry_foot_l.location = FOOT_L_POS
carry_foot_r.location = FOOT_R_POS
# Clear any stray actions on feet/knees
for o in (carry_foot_l, carry_foot_r):
    if o.animation_data:
        o.animation_data.action = None

# Keyframes:
#   frame, hips_dx, hips_dy, hips_dz, spine_pitch_deg (+fwd/-back), neck_head_pitch_deg,
#   shrug_deg (+up), prop_pos (x,y,z), half_grip_x,
#   pole_l (x,y,z), pole_r (x,y,z),
#   hand_dir_l, hand_dir_r
# Note: resting head_top_z ~ 1.522 m; shoulder sockets shrug up to ~1.22 m; arm reach = 0.466 m.
# Max safe overhead wrist height when shrugging: ~1.22 + 0.40 = 1.62 m (clean slight elbow bend!).
# At overhead hold: wrists at (+/-0.20, -0.04, 1.58) frame the sides/top of her head cleanly!
LIFT_KEYS = [
    # f1: Deep squat reach to pick up heavy boulder/box in front (knees bent, hands outside knees)
    (1,  0.00, +0.06, -0.28,  36.0, -24.0,  0.0, (0.00, -0.29, 0.54), 0.22,
     (+0.68, -0.22, 0.64), (-0.68, -0.22, 0.64), (0.0, -0.95, -0.25), (0.0, -0.95, -0.25)),
    # f6: Hoist past knees to chest
    (6,  0.00, +0.03, -0.12,  16.0,  -8.0,  8.0, (0.00, -0.31, 0.90), 0.22,
     (+0.70, +0.05, 0.84), (-0.70, +0.05, 0.84), (-0.15, -0.65, 0.75), (+0.15, -0.65, 0.75)),
    # f12: Press upward past face (elbows flared cleanly outward)
    (12, 0.00,  0.00, -0.02,   4.0,   0.0, 20.0, (0.00, -0.22, 1.36), 0.23,
     (+0.78, -0.15, 1.10), (-0.78, -0.15, 1.10), (-0.25, -0.20, 0.95), (+0.25, -0.20, 0.95)),
    # f18: HOLD OVERHEAD (canonical carry/hold pose — wide framing, zero head clipping!)
    (18, 0.00,  0.00,  0.00,  -2.0,   2.0, 30.0, (0.00, -0.04, 1.61), 0.23,
     (+0.78, -0.18, 1.24), (-0.78, -0.18, 1.24), (-0.30, -0.05, 0.95), (+0.30, -0.05, 0.95)),
    # f23: Throw wind-up (pull back behind head, slight arch back)
    (23, 0.00, +0.03, -0.02, -10.0,   6.0, 26.0, (0.00, +0.15, 1.56), 0.23,
     (+0.78, -0.05, 1.26), (-0.78, -0.05, 1.26), (-0.25, +0.25, 0.93), (+0.25, +0.25, 0.93)),
    # f27: Throw release (explosive forward heave)
    (27, 0.00, -0.04, -0.04,  18.0, -10.0, 14.0, (0.00, -0.44, 1.36), 0.21,
     (+0.72, -0.18, 1.10), (-0.72, -0.18, 1.10), (0.0,  -0.96, 0.28), (0.0, -0.96, 0.28)),
    # f32: Follow-through (arms forward-down, absorbing weight)
    (32, 0.00, -0.02, -0.07,  22.0, -14.0,  0.0, (0.00, -0.40, 0.94), 0.20,
     (+0.64, +0.05, 0.84), (-0.64, +0.05, 0.84), (0.0,  -0.88, -0.46), (0.0, -0.88, -0.46)),
    # f38: Recover upright, hands relaxing down to sides
    (38, 0.00,  0.00,  0.00,   0.0,   0.0,  0.0, (0.00, -0.04, 0.78), 0.24,
     (+0.55, +0.35, 0.90), (-0.55, +0.35, 0.90), (0.0,  -0.10, -1.00), (0.0, -0.10, -1.00)),
    # f40: Hold neutral recovery
    (40, 0.00,  0.00,  0.00,   0.0,   0.0,  0.0, (0.00, -0.04, 0.78), 0.24,
     (+0.55, +0.35, 0.90), (-0.55, +0.35, 0.90), (0.0,  -0.10, -1.00), (0.0, -0.10, -1.00)),
]

# Constraint influences in Lift_Throw
for bname, cname in SHOVEL_CONS:
    key_const_inf(lt_act, bname, cname, 0.0, frame=1)
for bname, cname in CARRY_CONS:
    key_const_inf(lt_act, bname, cname, 1.0, frame=1)

# First key the helper empties at all keyframes
for (fr, hx, hy, hz, sp, hp, shrug, ppos, gx, pl, pr, hdl, hdr) in LIFT_KEYS:
    carry_prop.location = Vector(ppos)
    carry_prop.keyframe_insert(data_path="location", frame=fr)
    carry_grip_l.location = Vector((+gx, 0.0, 0.0))
    carry_grip_l.keyframe_insert(data_path="location", frame=fr)
    carry_grip_r.location = Vector((-gx, 0.0, 0.0))
    carry_grip_r.keyframe_insert(data_path="location", frame=fr)
    carry_pole_l.location = Vector(pl)
    carry_pole_l.keyframe_insert(data_path="location", frame=fr)
    carry_pole_r.location = Vector(pr)
    carry_pole_r.keyframe_insert(data_path="location", frame=fr)

# Now pose spine/hips/shoulders/head/hands and verify IK reach at every keyframe
BONES_TO_KEY = [
    "mixamorig:Hips", "mixamorig:Spine", "mixamorig:Spine1", "mixamorig:Spine2",
    "mixamorig:Neck", "mixamorig:Head",
    "mixamorig:LeftShoulder", "mixamorig:RightShoulder",
    "mixamorig:LeftHand", "mixamorig:RightHand",
    "mixamorig:LeftFoot", "mixamorig:RightFoot",
]

# Read Walk f1 rest basis for clean standing reference
bind_action(arm, walk_act)
scene.frame_set(1)
bpy.context.view_layer.update()
stand_hips_pos = (arm.matrix_world @ arm.pose.bones["mixamorig:Hips"].head).copy()
# Use clean rest pose for spine/arms while keeping neutral standing hips height
bind_action(arm, lt_act)

print("\n=== LIFT_THROW KEYFRAME BUILD & REACH CHECK ===")
for (fr, hx, hy, hz, sp, hp, shrug, ppos, gx, pl, pr, hdl, hdr) in LIFT_KEYS:
    scene.frame_set(fr)
    reset_pose_bones_to_rest()
    # Set Hips position
    hips = arm.pose.bones["mixamorig:Hips"]
    target_hips = Vector((hx, hy, stand_hips_pos.z + hz))
    set_bone_world_head(hips, target_hips)

    # Distribute torso pitch cleanly across Spine / Spine1 / Spine2
    # Positive world-X rotation tilts top forward toward -Y? Check sign!
    # Right-hand rule around +X: +Y goes to +Z, +Z goes to -Y! YES! +X tilts UP(+Z) toward FWD(-Y).
    apply_world_delta_rot(arm.pose.bones["mixamorig:Spine"],  (sp * 0.30, 0.0, 0.0))
    apply_world_delta_rot(arm.pose.bones["mixamorig:Spine1"], (sp * 0.35, 0.0, 0.0))
    apply_world_delta_rot(arm.pose.bones["mixamorig:Spine2"], (sp * 0.35, 0.0, 0.0))
    apply_world_delta_rot(arm.pose.bones["mixamorig:Neck"],   (hp * 0.45, 0.0, 0.0))
    apply_world_delta_rot(arm.pose.bones["mixamorig:Head"],   (hp * 0.55, 0.0, 0.0))

    # Elevate shoulders naturally when lifting overhead (positive Z tilt along clavicle)
    sh_z = math.sin(math.radians(shrug))
    sh_x = math.cos(math.radians(shrug))
    align_bone_direction(arm.pose.bones["mixamorig:LeftShoulder"],  Vector((+sh_x, -0.18, sh_z)))
    align_bone_direction(arm.pose.bones["mixamorig:RightShoulder"], Vector((-sh_x, -0.18, sh_z)))

    # Let IK evaluate, then align hands/wrists cleanly along desired palm direction
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()

    # Measure reach BEFORE hand alignment
    sh_l = arm.matrix_world @ arm.pose.bones["mixamorig:LeftArm"].head
    sh_r = arm.matrix_world @ arm.pose.bones["mixamorig:RightArm"].head
    gl = carry_grip_l.matrix_world.translation
    gr = carry_grip_r.matrix_world.translation
    dl = (gl - sh_l).length
    dr = (gr - sh_r).length
    pct_l = 100.0 * dl / arm_len_l
    pct_r = 100.0 * dr / arm_len_r

    # Orient hands so wrists aren't twisted
    align_bone_direction(arm.pose.bones["mixamorig:LeftHand"],  Vector(hdl))
    align_bone_direction(arm.pose.bones["mixamorig:RightHand"], Vector(hdr))
    bpy.context.view_layer.update()

    # Measure actual IK errors & elbow symmetry
    hl_act = arm.matrix_world @ arm.pose.bones["mixamorig:LeftForeArm"].tail
    hr_act = arm.matrix_world @ arm.pose.bones["mixamorig:RightForeArm"].tail
    el_pos = arm.matrix_world @ arm.pose.bones["mixamorig:LeftForeArm"].head
    er_pos = arm.matrix_world @ arm.pose.bones["mixamorig:RightForeArm"].head
    fl_act = arm.matrix_world @ arm.pose.bones["mixamorig:LeftLeg"].tail
    fr_act = arm.matrix_world @ arm.pose.bones["mixamorig:RightLeg"].tail
    eL = (hl_act - gl).length
    eR = (hr_act - gr).length
    fL = (fl_act - carry_foot_l.matrix_world.translation).length
    fR = (fr_act - carry_foot_r.matrix_world.translation).length
    print(f"  f{fr:2d}: reach=({pct_l:5.1f}%,{pct_r:5.1f}%) elbowL=({el_pos.x:+.2f},{el_pos.y:+.2f},{el_pos.z:+.2f}) elbowR=({er_pos.x:+.2f},{er_pos.y:+.2f},{er_pos.z:+.2f}) err=(eL={eL:.3f},eR={eR:.3f},fL={fL:.3f},fR={fR:.3f})")

    # Keep feet flat on floor
    align_bone_direction(arm.pose.bones["mixamorig:LeftFoot"],  Vector((+0.12, -0.82, -0.56)))
    align_bone_direction(arm.pose.bones["mixamorig:RightFoot"], Vector((-0.12, -0.82, -0.56)))

    for bn in BONES_TO_KEY:
        pb = arm.pose.bones[bn]
        pb.keyframe_insert(data_path="rotation_quaternion", frame=fr)
        if bn == "mixamorig:Hips":
            pb.keyframe_insert(data_path="location", frame=fr)

# ---------------------------------------------------------------------------
# 5. Author Carry_Walk (1..30, 30 fps) — Walk legs + steady overhead carry arms
# ---------------------------------------------------------------------------
cw_act = bpy.data.actions.get("Carry_Walk")
if cw_act is not None:
    bpy.data.actions.remove(cw_act)
cw_act = walk_act.copy()
cw_act.name = "Carry_Walk"
cw_act.use_fake_user = True
bind_action(arm, cw_act)

# Isolate constraints: CarryIK_L/R ON, CarryIK_FootL/R OFF (Walk drives legs), ShovelIK_* OFF
for bname, cname in SHOVEL_CONS:
    key_const_inf(cw_act, bname, cname, 0.0, frame=1)
key_const_inf(cw_act, "mixamorig:LeftForeArm",  "CarryIK_L",     1.0, frame=1)
key_const_inf(cw_act, "mixamorig:RightForeArm", "CarryIK_R",     1.0, frame=1)
key_const_inf(cw_act, "mixamorig:LeftLeg",      "CarryIK_FootL", 0.0, frame=1)
key_const_inf(cw_act, "mixamorig:RightLeg",     "CarryIK_FootR", 0.0, frame=1)

# Create CarryProp_CarryWalk synced to Walk hips vertical bob
cp_cw_act = get_or_create_action("CarryProp_CarryWalk", carry_prop)
clear_action_keys(cp_cw_act)
bind_action(carry_prop, cp_cw_act)

pl_cw_act = get_or_create_action("CarryPoleL_CarryWalk", carry_pole_l)
clear_action_keys(pl_cw_act)
bind_action(carry_pole_l, pl_cw_act)

pr_cw_act = get_or_create_action("CarryPoleR_CarryWalk", carry_pole_r)
clear_action_keys(pr_cw_act)
bind_action(carry_pole_r, pr_cw_act)

# Dampen Walk Spine1/Spine2 twist so torso stays steadier while carrying overhead
# First sample Walk hips bob per frame 1..30
bind_action(arm, cw_act)
hips_zs = []
for fr in range(1, 31):
    scene.frame_set(fr)
    bpy.context.view_layer.update()
    hips_zs.append((arm.matrix_world @ arm.pose.bones["mixamorig:Hips"].head).z)
hips_z_avg = sum(hips_zs) / len(hips_zs)

for fr in range(1, 31):
    dz = (hips_zs[fr - 1] - hips_z_avg) * 0.65
    carry_prop.location = Vector((0.0, -0.04, 1.59 + dz))
    carry_prop.keyframe_insert(data_path="location", frame=fr)
    carry_grip_l.location = Vector((+0.23, 0.0, 0.0))
    carry_grip_l.keyframe_insert(data_path="location", frame=fr)
    carry_grip_r.location = Vector((-0.23, 0.0, 0.0))
    carry_grip_r.keyframe_insert(data_path="location", frame=fr)
    carry_pole_l.location = Vector((+0.78, -0.18, 1.22 + dz))
    carry_pole_l.keyframe_insert(data_path="location", frame=fr)
    carry_pole_r.location = Vector((-0.78, -0.18, 1.22 + dz))
    carry_pole_r.keyframe_insert(data_path="location", frame=fr)

# Override shoulders/spine/head/hands gently on Carry_Walk frames so elbows never pop & wrists hold cleanly
print("\n=== CARRY_WALK BUILD & REACH CHECK ===")
for fr in range(1, 31):
    scene.frame_set(fr)
    bpy.context.view_layer.update()
    # Dampen upper-torso twist from Walk by blending halfway toward upright
    for bn in ("mixamorig:Spine1", "mixamorig:Spine2"):
        pb = arm.pose.bones[bn]
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0)).slerp(pb.rotation_quaternion, 0.45)
        pb.keyframe_insert(data_path="rotation_quaternion", frame=fr)
    # Keep head steady facing forward
    for bn in ("mixamorig:Neck", "mixamorig:Head"):
        pb = arm.pose.bones[bn]
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0)).slerp(pb.rotation_quaternion, 0.35)
        pb.keyframe_insert(data_path="rotation_quaternion", frame=fr)
    # Shrug shoulders comfortably up
    sh_z = math.sin(math.radians(30.0))
    sh_x = math.cos(math.radians(30.0))
    align_bone_direction(arm.pose.bones["mixamorig:LeftShoulder"],  Vector((+sh_x, -0.18, sh_z)))
    align_bone_direction(arm.pose.bones["mixamorig:RightShoulder"], Vector((-sh_x, -0.18, sh_z)))
    arm.pose.bones["mixamorig:LeftShoulder"].keyframe_insert(data_path="rotation_quaternion", frame=fr)
    arm.pose.bones["mixamorig:RightShoulder"].keyframe_insert(data_path="rotation_quaternion", frame=fr)
    align_bone_direction(arm.pose.bones["mixamorig:LeftHand"],  Vector((-0.30, -0.05, 0.95)))
    align_bone_direction(arm.pose.bones["mixamorig:RightHand"], Vector((+0.30, -0.05, 0.95)))
    arm.pose.bones["mixamorig:LeftHand"].keyframe_insert(data_path="rotation_quaternion", frame=fr)
    arm.pose.bones["mixamorig:RightHand"].keyframe_insert(data_path="rotation_quaternion", frame=fr)

    if fr in (1, 8, 15, 23, 30):
        bpy.context.view_layer.update()
        sh_l = arm.matrix_world @ arm.pose.bones["mixamorig:LeftArm"].head
        sh_r = arm.matrix_world @ arm.pose.bones["mixamorig:RightArm"].head
        gl = carry_grip_l.matrix_world.translation
        gr = carry_grip_r.matrix_world.translation
        pct_l = 100.0 * (gl - sh_l).length / arm_len_l
        pct_r = 100.0 * (gr - sh_r).length / arm_len_r
        eL = ((arm.matrix_world @ arm.pose.bones["mixamorig:LeftForeArm"].tail) - gl).length
        eR = ((arm.matrix_world @ arm.pose.bones["mixamorig:RightForeArm"].tail) - gr).length
        print(f"  f{fr:2d}: reach=({pct_l:5.1f}%,{pct_r:5.1f}%) err=(eL={eL:.3f},eR={eR:.3f})")

# ---------------------------------------------------------------------------
# 6. Verify ALL existing actions remained isolated & untouched
# ---------------------------------------------------------------------------
print("\n=== EXISTING ACTIONS ISOLATION CHECK ===")
for name, fr in [("Walk", 8), ("Cross_Punch", 25), ("Shovel_Dig", 13)]:
    bind_action(arm, bpy.data.actions[name])
    scene.frame_set(fr)
    bpy.context.view_layer.update()
    c_infs = [round(arm.pose.bones[b].constraints[c].influence, 2) for b, c in CARRY_CONS]
    s_infs = [round(arm.pose.bones[b].constraints[c].influence, 2) for b, c in SHOVEL_CONS]
    print(f"  {name:12s} f{fr:2d}: CarryIK={c_infs} ShovelIK={s_infs}")
    assert all(x == 0.0 for x in c_infs), f"CarryIK leaked into {name}!"

# Leave Lift_Throw f18 (Hold Overhead) active when saving
bind_action(arm, lt_act)
bind_action(carry_prop, cp_lt_act)
bind_action(carry_pole_l, pl_lt_act)
bind_action(carry_pole_r, pr_lt_act)
scene.frame_set(18)
scene.frame_start = 1
scene.frame_end = 40
scene.render.fps = 30
bpy.context.view_layer.update()

bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
print(f"\nSAVED: {BLEND_PATH} ({os.path.getsize(BLEND_PATH)} bytes)")
