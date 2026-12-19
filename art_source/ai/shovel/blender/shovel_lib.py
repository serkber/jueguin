# One shovel dig (push the blade into the ground, lever, lift a little soil, back to the start; no throw) on the
# pickaxe mannequin (../../pickaxe/blender/pickaxe_mannequin.blend, saved as shovel_mannequin.blend here).
# exec(open(path).read()) inside Blender: defines POSES, setup(), apply_pose(), reach_report(), render_views().
# The mannequin faces -Y (south camera), feet at y = 0, ground at z = 0. The old Pickaxe object is kept as the
# tool's frame (origin = top of the handle, handle along local +Z) and hidden; the Shovel mesh is its child.
# Hands: right hand at the top of the handle (GripR), left hand down the shaft (GripL); both arms are IK.
# key_video(frames, end) keys the poses for the preview videos (rendered with the Shovel visible).
import bpy, math, os
from mathutils import Vector

O = bpy.data.objects
arm = O['metarig']
pk = O['Pickaxe']
pb = arm.pose.bones
GRIP_TOP = 0.03
ARM_REACH = 0.53                   # shoulder to wrist with the elbow almost straight (arms don't stretch: ik_stretch 0)
SHAFT, BLADE = 0.56, 0.26          # top of the handle to the tip of the blade: 0.80 (sized to the chibi's reach)
LENGTH = SHAFT + BLADE - 0.02
# Stance from the user's photos (2026-12-19): left foot forward, right foot back, knees a little bent, torso leaning
# forward with the head up looking ahead, right hand at the right hip (top of the handle), left hand low in front.
# The chibi's short arms can't cross a wide torso to a hand low on the right hip: the top of the handle sits just
# right of the belly's centre and the torso leans further than in the photos (55-70 deg) so the left hand reaches.
FOOT_L = (0.15, -0.14, 0.12)
FOOT_R = (-0.15, 0.16, 0.12)

# name, top of the handle = right hand (x, y, z), aim point of the blade (x, y, z; the tip is LENGTH along that line),
# the left hand slides on the shaft to the lowest point its arm reaches (the chibi's arms are short),
# hip (dy, dz), torso bend (deg, + = forward, spread over spine.001-003); the head counter-rotates to look ahead.
POSES = [
    ('ready',  (-0.04, -0.14, 0.59), (0.10, -0.62,  0.00), ( 0.06, -0.11), 60),  # blade resting on the ground in front
    ('raise',  (-0.04, -0.14, 0.69), (0.10, -0.58,  0.14), ( 0.04, -0.08), 50),  # lift it a little to drive it in
    ('push',   (-0.04, -0.18, 0.55), (0.10, -0.58, -0.12), ( 0.01, -0.14), 66),  # weight forward, blade into the ground
    ('lever',  (-0.06, -0.04, 0.47), (0.12, -0.70, -0.06), ( 0.09, -0.15), 68),  # top pushed down and back: blade pries
    ('lift',   (-0.04, -0.12, 0.55), (0.10, -0.74,  0.22), ( 0.07, -0.12), 60),  # blade out with the soil
    ('hold',   (-0.04, -0.14, 0.63), (0.08, -0.76,  0.40), ( 0.04, -0.09), 50),  # soil held up a little
    ('lower',  (-0.04, -0.14, 0.61), (0.10, -0.68,  0.12), ( 0.05, -0.10), 56),  # lowering it back
    ('back',   (-0.04, -0.14, 0.59), (0.10, -0.62,  0.01), ( 0.06, -0.11), 60),  # back to the start
]


def setup():
    for o in (pk, O['GripR'], arm):
        if o.animation_data:
            o.animation_data_clear()
    pk.scale = (1.0, 1.0, 1.0)
    pk.rotation_mode = 'QUATERNION'
    pk.hide_render = True
    pk.hide_set(True)
    O['GripR'].location = (0, 0, GRIP_TOP)
    O['FootTgtL'].location = FOOT_L
    O['FootTgtR'].location = FOOT_R
    if 'Shovel' in O:
        old = O['Shovel'].data
        bpy.data.objects.remove(O['Shovel'])
        bpy.data.meshes.remove(old)
    import bmesh
    from mathutils import Matrix
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.018, radius2=0.018, depth=SHAFT,
                          matrix=Matrix.Translation((0, 0, SHAFT / 2)))
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((0.14, 0.04, 0.03, 1)))
    blade = bmesh.ops.create_cube(bm, size=1.0)
    for v in blade['verts']:
        v.co = Vector((v.co.x * 0.20, v.co.y * 0.012, SHAFT + (v.co.z + 0.5) * BLADE - 0.02))
    me = bpy.data.meshes.new('Shovel')
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new('Shovel', me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = pk
    mat = bpy.data.materials.get('ShovelMat') or bpy.data.materials.new('ShovelMat')
    mat.diffuse_color = (0.45, 0.45, 0.5, 1)
    me.materials.append(mat)


def apply_pose(p):
    _, top, aim, (hy, hz), bend = p
    top, aim = Vector(top), Vector(aim)
    d = (aim - top).normalized()
    pk.location = top
    pk.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d)
    for n in ('upper_arm.L', 'forearm.L', 'upper_arm.R', 'forearm.R'):
        pb[n].ik_stretch = 0.0
    root = pb['spine']
    root.location = (0.0, hz, -hy)   # spine is the root bone; its local axes: Y ~ up, Z ~ -world Y
    for n in ('spine.001', 'spine.002', 'spine.003'):
        pb[n].rotation_euler = (math.radians(bend / 3), 0, 0)
    pb['spine.004'].rotation_euler = (math.radians(-bend * 0.3), 0, 0)   # head up, looking ahead
    pb['spine.006'].rotation_euler = (math.radians(-bend * 0.4), 0, 0)
    bpy.context.view_layer.update()
    shoulder = arm.matrix_world @ pb['upper_arm.L'].head
    ts = [i / 100 for i in range(10, 61)]
    reach = [t for t in ts if (top + d * t - shoulder).length <= ARM_REACH]
    # lowest reachable point on the shaft, else the nearest one
    grip = max(reach) if reach else min(ts, key=lambda t: (top + d * t - shoulder).length)
    O['GripL'].location = (0, 0, grip)
    bpy.context.view_layer.update()


def blade_tip():
    return pk.matrix_world @ Vector((0, 0, LENGTH))


def reach_report():
    out = {}
    for p in POSES:
        apply_pose(p)
        r = {}
        for s, g in (('L', 'GripL'), ('R', 'GripR')):
            wrist = arm.matrix_world @ pb['forearm.' + s].tail
            r[s] = round((wrist - O[g].matrix_world.translation).length, 3)
        t = blade_tip()
        r['tip'] = (round(t.y, 2), round(t.z, 2))
        out[p[0]] = r
    return out


def render_views(out_dir, views, with_tool):
    sc = bpy.context.scene
    ims = sc.render.image_settings
    prev = (ims.media_type, ims.file_format, sc.camera)
    ims.media_type = 'IMAGE'; ims.file_format = 'PNG'
    O['Shovel'].hide_render = not with_tool
    os.makedirs(out_dir, exist_ok=True)
    for v in views:
        sc.camera = O['Cam_' + v]
        for i, p in enumerate(POSES, 1):
            apply_pose(p)
            sc.render.filepath = os.path.join(out_dir, f'{v}_p{i}.png')
            bpy.ops.render.render(write_still=True)
    O['Shovel'].hide_render = False
    ims.media_type, ims.file_format, sc.camera = prev


def key_video(frames=(1, 10, 17, 26, 35, 44, 56, 64), end=73):
    for o in (pk, arm, O['GripL']):
        if o.animation_data:
            o.animation_data_clear()

    def key(p, f):
        apply_pose(p)
        pk.keyframe_insert('location', frame=f); pk.keyframe_insert('rotation_quaternion', frame=f)
        O['GripL'].keyframe_insert('location', frame=f)
        pb['spine'].keyframe_insert('location', frame=f)
        for n in ('spine.001', 'spine.002', 'spine.003', 'spine.004', 'spine.006'):
            pb[n].keyframe_insert('rotation_euler', frame=f)
    for p, f in zip(POSES, frames):
        key(p, f)
    key(POSES[0], end)
    bpy.context.scene.frame_start, bpy.context.scene.frame_end = 1, end - 1
