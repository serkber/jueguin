# Two-handed overhead throw: from the hold pose (arms up, a box held over the head) to throwing it forward and back
# to standing with the arms down. On the pickaxe / shovel mannequin (copied here as throw_mannequin.blend).
# exec(open(path).read()) inside Blender: defines POSES, setup(), apply_pose(), reach_report(), render_views(),
# key_video().
# The mannequin faces -Y (south camera), feet at y = 0, ground at z = 0. Shoulders at z 1.19, x +-0.33; the chibi's
# head goes from z 1.33 to 2.03; arms reach 0.53 from the shoulder (no stretch). Both arms are IK on GripL / GripR,
# here unparented from the old Pickaxe and placed in world space (left hand = +x; the right one is mirrored).
# The Box (the carried object) is drawn only in the "with object" renders; the model gets the empty-hand poses.
import bpy, math, os
from mathutils import Vector

O = bpy.data.objects
arm = O['metarig']
pb = arm.pose.bones
ARM_REACH = 0.53
BOX = (0.78, 0.6, 0.5)              # box size (x, y, z); held between the hands, its bottom at the hands' height
FOOT_L = (0.15, -0.08, 0.12)        # feet planted, left a little forward
FOOT_R = (-0.15, 0.06, 0.12)

# name, left hand (x, y, z) (right = mirrored x), elbow pole (x, y, z) (mirrored too), hip (dy, dz),
# torso bend (deg, + = forward, spread over spine.001-003; the head counter-rotates to look ahead),
# box: 'held' (between the hands), (x, y, z) centre in flight, or None (gone)
POSES_ALL = [
    ('hold',    (0.40, -0.02, 1.70), (1.2, 0.1, 1.6), ( 0.00,  0.00),   0, 'held'),
    ('gather',  (0.37,  0.12, 1.66), (1.2, 0.2, 1.6), ( 0.03, -0.05), -12, 'held'),   # knees give, leans back
    ('windup',  (0.33,  0.24, 1.58), (1.2, 0.3, 1.5), ( 0.05, -0.08), -22, 'held'),   # box behind the head
    ('drive',   (0.35, -0.08, 1.70), (1.2, 0.1, 1.6), (-0.02, -0.03),   2, 'held'),   # whips forward over the head
    ('release', (0.30, -0.57, 1.38), (1.1, 0.2, 1.2), (-0.06, -0.05),  18, (0, -1.25, 1.75)),  # arms out, box leaves
    ('follow',  (0.27, -0.67, 0.96), (1.0, 0.2, 0.9), (-0.07, -0.08),  28, (0, -2.00, 1.80)),  # arms follow through
    ('recover', (0.32, -0.38, 0.78), (1.0, 0.3, 0.8), (-0.03, -0.05),  12, None),
    ('rest',    (0.37, -0.02, 0.68), (0.9, 0.4, 0.75), ( 0.00,  0.00),   0, None),     # standing, arms down
]
# The animation the user asked for (2026-12-20): 4 frames, hold -> wind-up -> release -> follow through (the game
# goes back to idle after it)
POSES = [p for p in POSES_ALL if p[0] in ('hold', 'windup', 'release', 'follow')]


def setup():
    for o in (O['GripL'], O['GripR'], O['Pickaxe'], arm):
        if o.animation_data:
            o.animation_data_clear()
    for n in ('Pickaxe', 'Shovel'):
        if n in O:
            O[n].hide_render = True
            O[n].hide_set(True)
    for g in ('GripL', 'GripR'):
        o = O[g]
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = mw
    O['FootTgtL'].location = FOOT_L
    O['FootTgtR'].location = FOOT_R
    if 'Box' not in O:
        import bmesh
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        me = bpy.data.meshes.new('Box')
        bm.to_mesh(me); bm.free()
        ob = bpy.data.objects.new('Box', me)
        bpy.context.scene.collection.objects.link(ob)
        mat = bpy.data.materials.get('BoxMat') or bpy.data.materials.new('BoxMat')
        mat.diffuse_color = (0.62, 0.45, 0.28, 1)
        me.materials.append(mat)
    O['Box'].scale = BOX
    for n in ('upper_arm.L', 'forearm.L', 'upper_arm.R', 'forearm.R'):
        pb[n].ik_stretch = 0.0


def apply_pose(p):
    _, hand, pole, (hy, hz), bend, box = p
    hx, hyy, hzz = hand
    O['GripL'].location = (hx, hyy, hzz)
    O['GripR'].location = (-hx, hyy, hzz)
    px, py, pz = pole
    O['PoleL'].location = (px, py, pz)
    O['PoleR'].location = (-px, py, pz)
    root = pb['spine']
    root.location = (0.0, hz, -hy)   # spine is the root bone; its local axes: Y ~ up, Z ~ -world Y
    for n in ('spine.001', 'spine.002', 'spine.003'):
        pb[n].rotation_euler = (math.radians(bend / 3), 0, 0)
    pb['spine.004'].rotation_euler = (math.radians(-bend * 0.3), 0, 0)   # head level, looking ahead
    pb['spine.006'].rotation_euler = (math.radians(-bend * 0.4), 0, 0)
    b = O['Box']
    if box == 'held':
        b.hide_render = False
        b.location = (0.0, hyy, hzz + BOX[2] / 2)
        b.rotation_euler = (0, 0, 0)
    elif box:
        b.hide_render = False
        b.location = box
        b.rotation_euler = (math.radians(-25 if box[1] > -1.5 else -50), 0, 0)
    else:
        b.hide_render = True
    bpy.context.view_layer.update()


def reach_report():
    out = {}
    for p in POSES:
        apply_pose(p)
        r = {}
        for s, g in (('L', 'GripL'), ('R', 'GripR')):
            wrist = arm.matrix_world @ pb['forearm.' + s].tail
            sh = arm.matrix_world @ pb['upper_arm.' + s].head
            r[s] = round((wrist - O[g].matrix_world.translation).length, 3)
            r['sh' + s] = round((O[g].matrix_world.translation - sh).length, 3)
        out[p[0]] = r
    return out


def render_views(out_dir, views, with_box):
    sc = bpy.context.scene
    ims = sc.render.image_settings
    prev = (ims.media_type, ims.file_format, sc.camera)
    ims.media_type = 'IMAGE'; ims.file_format = 'PNG'
    os.makedirs(out_dir, exist_ok=True)
    for v in views:
        sc.camera = O['Cam_' + v]
        for i, p in enumerate(POSES, 1):
            apply_pose(p)
            if not with_box:
                O['Box'].hide_render = True
            sc.render.filepath = os.path.join(out_dir, f'{v}_p{i}.png')
            bpy.ops.render.render(write_still=True)
    ims.media_type, ims.file_format, sc.camera = prev


def key_video(frames=(1, 10, 16, 22), end=34):
    for o in (arm, O['GripL'], O['GripR'], O['PoleL'], O['PoleR'], O['Box']):
        if o.animation_data:
            o.animation_data_clear()

    def key(p, f):
        apply_pose(p)
        for o in (O['GripL'], O['GripR'], O['PoleL'], O['PoleR']):
            o.keyframe_insert('location', frame=f)
        O['Box'].keyframe_insert('location', frame=f); O['Box'].keyframe_insert('rotation_euler', frame=f)
        O['Box'].keyframe_insert('hide_render', frame=f)
        pb['spine'].keyframe_insert('location', frame=f)
        for n in ('spine.001', 'spine.002', 'spine.003', 'spine.004', 'spine.006'):
            pb[n].keyframe_insert('rotation_euler', frame=f)
    for p, f in zip(POSES, frames):
        key(p, f)
    key(POSES[0], end)
    bpy.context.scene.frame_start, bpy.context.scene.frame_end = 1, end - 1
