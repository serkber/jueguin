# Pickaxe ground strike on the Rigify human metarig + mannequin (Blender 5.2).
# exec(open(path).read()) inside Blender: defines POSES, apply_pose(), key_all(), reach_report().
import bpy, math
from mathutils import Vector

arm = bpy.data.objects['metarig']
pk = bpy.data.objects['Pickaxe']
gr = bpy.data.objects['GripR']
pb = arm.pose.bones

# name: frame, butt (y, z), handle angle from vertical (deg, + = tilted forward), right grip along handle,
#       hip (dy, dz), torso bend (deg, + = forward, spread over spine.001-003), head (deg, + = look down)
POSES = [
    # chibi mannequin (build_mannequin.py); ground poses solved for arm reach, impact ~1 m in front of the feet
    ('ready',   1,  (-0.35, 0.98),  135, 0.08, (0.02, -0.04), 20,  0),
    ('dip',     7,  (-0.36, 0.95),  138, 0.08, (0.03, -0.08), 25,  2),
    ('lift',    13, (-0.36, 1.05),   75, 0.07, (0.00, -0.03),  8,  0),
    ('windup',  21, (-0.28, 1.85),  -40, 0.30, (0.01,  0.00), -4, -6),
    ('windup2', 29, (-0.18, 1.90),  -70, 0.35, (0.03,  0.00), -8, -6),
    ('swing',   34, (-0.31, 1.36),   45, 0.07, (0.00, -0.02),  8,  0),
    ('impact',  37, (-0.33, 0.74),  115, 0.07, (0.06, -0.10), 45,  6),
    ('hold',    45, (-0.33, 0.74),  115, 0.07, (0.06, -0.10), 45,  6),
    ('recover', 55, (-0.35, 0.96),  132, 0.08, (0.02, -0.05), 22,  2),
    ('loop',    65, (-0.35, 0.98),  135, 0.08, (0.02, -0.04), 20,  0),
]
PICK_SCALE = 1.1
KEYS = {p[0]: p for p in POSES}


def apply_pose(p):
    _, _, (by, bz), ang, grip, (hy, hz), bend, head = p
    pk.scale = (PICK_SCALE,) * 3
    pk.location = (0.0, by, bz)
    pk.rotation_euler = (math.radians(ang), 0.0, 0.0)
    gr.location = (0.0, 0.0, grip)
    root = pb['spine']
    # spine is the root bone; its local axes: Y ~ up, Z ~ -world Y
    root.location = (0.0, hz, -hy)
    for n in ('spine.001', 'spine.002', 'spine.003'):
        pb[n].rotation_euler = (math.radians(bend / 3), 0, 0)
    pb['spine.004'].rotation_euler = (math.radians(head * 0.4), 0, 0)
    pb['spine.006'].rotation_euler = (math.radians(head * 0.6), 0, 0)


def key_all(p):
    apply_pose(p)
    f = p[1]
    pk.keyframe_insert('location', frame=f); pk.keyframe_insert('rotation_euler', frame=f)
    gr.keyframe_insert('location', frame=f)
    pb['spine'].keyframe_insert('location', frame=f)
    for n in ('spine.001', 'spine.002', 'spine.003', 'spine.004', 'spine.006'):
        pb[n].keyframe_insert('rotation_euler', frame=f)


def reach_report():
    bpy.context.view_layer.update()
    out = {}
    gl = bpy.data.objects['GripL'].matrix_world.translation
    g2 = gr.matrix_world.translation
    for s, g in (('L', gl), ('R', g2)):
        wrist = arm.matrix_world @ pb['forearm.' + s].tail
        out[s] = round((wrist - g).length, 3)
    return out
