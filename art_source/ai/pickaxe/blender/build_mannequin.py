# Chibi mannequin on the Rigify human metarig, with the hero sprite's proportions (2 m tall = 52 sprite rows,
# 1 row = 0.0385 m): head 37 %, shirt down to 0.58 m, legs 25 %. exec(open(path).read()) inside Blender 5.2.
# Arms are a bit longer than the sprite's (0.55 m shoulder to wrist) and stretch in the wind-up.
# Moves the metarig bones (fingers / face bones removed), rebuilds the 'Mannequin' mesh (rigid skin, one vertex group
# per bone) and resets the IK helper empties. Run pose_lib.py afterwards.
import bpy, bmesh
from mathutils import Vector, Matrix

arm = bpy.data.objects['metarig']
V = Vector

# ---- skeleton (character faces -Y)
BONES = {
    'spine':     (V((0, 0.0, 0.55)), V((0, 0.0, 0.72))),
    'spine.001': (V((0, 0.0, 0.72)), V((0, 0.0, 0.90))),
    'spine.002': (V((0, 0.0, 0.90)), V((0, 0.0, 1.08))),
    'spine.003': (V((0, 0.0, 1.08)), V((0, 0.0, 1.25))),
    'spine.004': (V((0, 0.0, 1.25)), V((0, 0.0, 1.29))),
    'spine.005': (V((0, 0.0, 1.29)), V((0, 0.0, 1.33))),
    'spine.006': (V((0, 0.0, 1.33)), V((0, 0.0, 2.0))),
}
for s, sg in (('L', 1), ('R', -1)):
    BONES['shoulder.' + s] = (V((sg * 0.04, 0, 1.2)), V((sg * 0.28, 0, 1.2)))
    BONES['upper_arm.' + s] = (V((sg * 0.33, 0.01, 1.19)), V((sg * 0.39, 0.03, 0.91)))
    BONES['forearm.' + s] = (V((sg * 0.39, 0.03, 0.91)), V((sg * 0.42, 0.0, 0.65)))
    BONES['hand.' + s] = (V((sg * 0.42, 0.0, 0.65)), V((sg * 0.43, -0.01, 0.54)))
    BONES['thigh.' + s] = (V((sg * 0.15, 0.0, 0.55)), V((sg * 0.15, -0.02, 0.33)))
    BONES['shin.' + s] = (V((sg * 0.15, -0.02, 0.33)), V((sg * 0.15, 0.0, 0.12)))
    BONES['foot.' + s] = (V((sg * 0.15, 0.0, 0.12)), V((sg * 0.15, -0.16, 0.04)))
    BONES['toe.' + s] = (V((sg * 0.15, -0.16, 0.04)), V((sg * 0.15, -0.21, 0.04)))
    BONES['heel.02.' + s] = (V((sg * 0.10, 0.08, 0.0)), V((sg * 0.20, 0.08, 0.0)))

win = bpy.context.window_manager.windows[0]
area = next(a for a in win.screen.areas if a.type == 'VIEW_3D')
region = next(r for r in area.regions if r.type == 'WINDOW')
with bpy.context.temp_override(window=win, area=area, region=region, active_object=arm, object=arm,
                               selected_objects=[arm], selected_editable_objects=[arm]):
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones
    for b in list(eb):
        if b.name not in BONES:
            eb.remove(b)
    for n, (h, t) in BONES.items():
        b = eb[n]
        b.use_connect = False
        b.head, b.tail = h, t
        b.roll = 0.0
    for s in 'LR':  # keep arm rolls sensible for the elbow pole
        for n in ('upper_arm.', 'forearm.', 'hand.'):
            eb[n + s].align_roll(V((0, -1, 0)))
    bpy.ops.object.mode_set(mode='OBJECT')
B = arm.data.bones
def H(n): return B[n].head_local.copy()
def T(n): return B[n].tail_local.copy()

# ---- body mesh
M = bpy.data.materials
order = ['skin', 'shirt', 'jeans', 'shoes', 'hair', 'tee', 'wood', 'iron', 'glasses']
if 'glasses' not in M:
    g = M.new('glasses'); g.diffuse_color = (0.03, 0.03, 0.03, 1)
pieces = []
def ellipsoid(bone, center, radii, mname, align=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=14, radius=1.0)
    R = align.to_track_quat('Z', 'Y').to_matrix().to_4x4() if align is not None else Matrix.Identity(4)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ R @ Matrix.Diagonal((*radii, 1)), verts=bm.verts)
    pieces.append((bm, bone, mname))
def seg(bone, a, b, r, mname, r2=None):
    d = b - a
    ellipsoid(bone, (a + b) / 2, (r, r2 or r, d.length / 2 + r * 0.4), mname, align=d)
def box(bone, center, size, mname):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ Matrix.Diagonal((*size, 1)), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.03, segments=2, affect='EDGES')
    pieces.append((bm, bone, mname))

# head: big face, messy hair covering the top and the back, small nose to tell front from back
ellipsoid('spine.006', V((0, 0.0, 1.62)), (0.31, 0.30, 0.32), 'skin')
ellipsoid('spine.006', V((0, 0.09, 1.82)), (0.36, 0.31, 0.21), 'hair')
ellipsoid('spine.006', V((0, 0.12, 1.62)), (0.33, 0.24, 0.28), 'hair')
ellipsoid('spine.006', V((0, -0.31, 1.5)), (0.04, 0.04, 0.05), 'skin')
for gx in (-0.12, 0.12):  # dark glasses: tell front, side and back apart
    ellipsoid('spine.006', V((gx, -0.27, 1.6)), (0.09, 0.05, 0.055), 'glasses')
seg('spine.004', V((0, 0, 1.22)), V((0, 0, 1.36)), 0.1, 'skin')
# torso: long open shirt over a white tee, jeans from the hips
ellipsoid('spine.003', V((0, 0.0, 1.13)), (0.30, 0.19, 0.16), 'shirt')
ellipsoid('spine.002', V((0, 0.0, 0.96)), (0.29, 0.19, 0.17), 'shirt')
ellipsoid('spine.001', V((0, 0.0, 0.76)), (0.28, 0.19, 0.17), 'shirt')
ellipsoid('spine.002', V((0, -0.155, 0.92)), (0.12, 0.05, 0.27), 'tee')
ellipsoid('spine', V((0, 0.0, 0.58)), (0.27, 0.18, 0.1), 'jeans')
for s in 'LR':
    sg = 1 if s == 'L' else -1
    ellipsoid('upper_arm.' + s, H('upper_arm.' + s), (0.1, 0.1, 0.1), 'shirt')
    seg('upper_arm.' + s, H('upper_arm.' + s), T('upper_arm.' + s), 0.09, 'shirt')
    seg('forearm.' + s, H('forearm.' + s), T('forearm.' + s), 0.08, 'skin')
    seg('hand.' + s, H('hand.' + s), T('hand.' + s), 0.075, 'skin', 0.06)
    seg('thigh.' + s, H('thigh.' + s), T('thigh.' + s), 0.11, 'jeans')
    seg('shin.' + s, H('shin.' + s), T('shin.' + s), 0.1, 'jeans')
    box('foot.' + s, V((sg * 0.15, -0.06, 0.06)), (0.2, 0.34, 0.13), 'shoes')

if 'Mannequin' in bpy.data.objects:
    bpy.data.objects.remove(bpy.data.objects['Mannequin'])
me = bpy.data.meshes.new('Mannequin')
bm_all = bmesh.new(); deform = bm_all.verts.layers.deform.verify()
groups = []
for bm, bone, mname in pieces:
    if bone not in groups: groups.append(bone)
    gi = groups.index(bone); mi = order.index(mname); vmap = {}
    for v in bm.verts:
        nv = bm_all.verts.new(v.co); nv[deform][gi] = 1.0; vmap[v] = nv
    for f in bm.faces:
        nf = bm_all.faces.new([vmap[v] for v in f.verts]); nf.material_index = mi; nf.smooth = True
    bm.free()
bm_all.to_mesh(me); bm_all.free()
ob = bpy.data.objects.new('Mannequin', me)
bpy.context.scene.collection.objects.link(ob)
for g in groups: ob.vertex_groups.new(name=g)
for m in order: me.materials.append(M[m])
ob.modifiers.new('Armature', 'ARMATURE').object = arm
ob.parent = arm

# ---- IK helpers
O = bpy.data.objects
for s in 'LR':
    sg = 1 if s == 'L' else -1
    O['FootTgt' + s].location = T('shin.' + s)
    O['FootTgt' + s].rotation_quaternion = B['foot.' + s].matrix_local.to_quaternion()
    O['KneePole' + s].location = (sg * 0.2, -0.8, 0.33)
    O['Pole' + s].location = (sg * 0.9, 0.4, 0.75)
pb = arm.pose.bones
# arms may stretch (cartoon style) when the hands go above the big head
for s in 'LR':
    pb['upper_arm.' + s].ik_stretch = 0.1
    pb['forearm.' + s].ik_stretch = 0.1
    pb['forearm.' + s].constraints['IK'].use_stretch = True
for p in pb:
    p.rotation_mode = 'XYZ'; p.location = (0, 0, 0); p.rotation_euler = (0, 0, 0)
