# In-place run cycle on the chibi Rigify mannequin, Blender 5.2: ../../walk/blender/walk_lib.py turned into a run
# (run_mannequin.blend is a copy of walk_mannequin.blend). exec(open(path).read()) inside Blender: run_pose(t) poses
# the rig at cycle phase t in [0, 1), key_frames() keys every frame of N_CYCLES cycles, render_poses() / render_video()
# render with the WalkCam_<view> cameras. Character faces -Y. Left foot lands (front) at t = 0, right at t = 0.5.
# What makes it a run and not a walk: each foot is planted for only STANCE of the cycle, so there are two flight
# phases with both feet off the ground; the swing foot kicks up behind and the knee drives forward high; the body is
# lowest at mid-stance and rises in the flight; arms bent about 90 degrees pump forward and back; the torso leans.
import bpy, math, os
from mathutils import Quaternion

arm = bpy.data.objects['metarig']
pb = arm.pose.bones
O = bpy.data.objects
FT = {s: O['FootTgt' + s] for s in 'LR'}

CYCLE = 16          # frames per cycle (two steps) at 24 fps: 3 steps a second
N_CYCLES = 4
STANCE = 0.30       # share of the cycle a foot is planted: 0.2 of flight after each step (40 % of the cycle airborne)
FRONT = 0.13        # the foot lands this far in front of the hips...
BACK = 0.26         # ...and pushes off this far behind them, with the leg straight
REACH_OUT = 0.06    # the swinging foot reaches this much further forward before it comes back to land
LIFT = 0.30         # foot lift in the swing (high: heel kick behind, then the knee drives forward)
ANKLE_Z = 0.12
FOOT_X = 0.13
REACH = 0.99        # hips ride as high as the planted feet allow at this share of the leg (knees softer than a walk)
LOW = -0.04         # hip height relative to rest just after landing (the landing leg takes the weight, knee bent)
HIGH = 0.12         # hip height relative to rest at mid-flight: the whole body is up, both feet clear of the ground
SWAY = 0.02
ARM = 55            # upper arm swing, degrees each way
FORE_IN = 30
FORE_IN_REST = 8
ELBOW_BACK = 80     # elbows bent about 90 degrees all the time
ELBOW_FWD = 105
LEAN = 14           # torso lean forward, degrees
TWIST = 10
TOE_OFF = 65        # toe pointed down as the foot pushes off, held through the heel kick behind
TOE_UP = 25         # toe up as the foot reaches forward to land (heel first, then flat)
TOE_LEN = 0.17
HEEL_LEN = 0.05
HEAD_BOB = 0.015

REST_Q = {s: arm.data.bones['foot.' + s].matrix_local.to_quaternion() for s in 'LR'}
LEG = arm.data.bones['thigh.L'].length + arm.data.bones['shin.L'].length
HIP_Z = arm.data.bones['thigh.L'].head_local.z
MID_STANCE = STANCE / 2
HIP_LOW_T = 0.08    # phase of the lowest hips (after landing): they then rise so the leg is straight at toe-off


def ease(a, b, x):
    u = min(1.0, max(0.0, (x - a) / (b - a)))
    return u * u * (3 - 2 * u)


def foot(phase):
    """(y, z, pitch, planted) of an ankle at its own phase: stance 0..STANCE, swing STANCE..1."""
    p = phase % 1.0
    if p < STANCE:
        u = p / STANCE
        y = -FRONT + (FRONT + BACK) * u
        lift = 0.0
        # lands on the heel with the toe up, slaps flat, then rolls onto the toes to push off
        pitch = -TOE_UP * (1 - ease(0.0, 0.25, u)) + TOE_OFF * ease(0.45, 1.0, u) ** 1.2
        planted = True
    else:
        s = (p - STANCE) / (1 - STANCE)
        # stays back while the heel kicks up, then sweeps forward under the body with the knee high, then reaches out
        y = BACK - (BACK + FRONT) * ease(0.15, 0.8, s) - REACH_OUT * math.sin(math.pi * ease(0.55, 1.0, s))
        # height of the foot's LOWEST point (toe or heel) above the ground: off the ground from the first swing frame
        lift = LIFT * math.sin(math.pi * s) ** 0.75 * ease(1.0, 0.7, s) ** 0.5  # eases down to the landing
        pitch = TOE_OFF * (1 - ease(0.25, 0.6, s)) - TOE_UP * ease(0.6, 0.9, s)
        planted = False
    a = math.radians(pitch)
    low = TOE_LEN * math.sin(a) if a > 0 else HEEL_LEN * math.sin(-a)  # ankle height that puts toe / heel on the ground
    z = low + lift
    return y, z, pitch, planted


def sole_clearance(phase):
    """Height of the lowest point of a foot above the ground (0 while planted)."""
    y, z, pitch, planted = foot(phase)
    a = math.radians(pitch)
    return z - (TOE_LEN * math.sin(a) if a > 0 else HEEL_LEN * math.sin(-a))


def hip_target(t):
    """Lowest just after a landing, up through the push-off (the planted leg straightens) and the flight."""
    h = (2 * (t - HIP_LOW_T)) % 1.0  # step phase, 0 at the lowest hips
    w = ease(0.0, 0.42, h) * (1 - ease(0.7, 1.0, h))  # rise through the push-off, stay up in flight, drop to land
    return HIP_Z + LOW + (HIGH - LOW) * w


def hip_reach(t):
    dx = SWAY * math.sin(2 * math.pi * t)
    out = hip_target(t)
    for y, z, _, planted in (foot(t), foot(t + 0.5)):
        if planted:
            out = min(out, ANKLE_Z + z + math.sqrt(max(0.0, (REACH * LEG) ** 2 - dx ** 2 - y ** 2)))
    return out


_N, _W = 96, 1
_raw = [hip_reach(i / _N) for i in range(_N)]
_ero = [min(_raw[(i + k) % _N] for k in range(-_W, _W + 1)) for i in range(_N)]
HIP_CURVE = [sum(_ero[(i + k) % _N] for k in range(-_W, _W + 1)) / (2 * _W + 1) for i in range(_N)]


def hip_height(t):
    x = (t % 1.0) * _N
    i = int(x)
    return HIP_CURVE[i] + (HIP_CURVE[(i + 1) % _N] - HIP_CURVE[i]) * (x - i)


def run_pose(t):
    dx = SWAY * math.sin(2 * math.pi * t)
    for s, ph in (('L', t), ('R', t + 0.5)):
        sg = 1 if s == 'L' else -1
        y, z, pitch, _ = foot(ph)
        FT[s].location = (sg * FOOT_X, y, ANKLE_Z + z)
        FT[s].rotation_quaternion = Quaternion((1, 0, 0), math.radians(pitch)) @ REST_Q[s]
    # lowest at mid-stance of either foot (twice a cycle)
    dz = hip_height(t) - HIP_Z
    pb['spine'].location = (dx, dz, 0.0)
    pb['spine'].rotation_euler = (0, math.radians(-TWIST * math.cos(2 * math.pi * t)), 0)
    pb['spine.002'].rotation_euler = (math.radians(LEAN), math.radians(2 * TWIST * math.cos(2 * math.pi * t)), 0)
    pb['spine.006'].location = (0, -HEAD_BOB * 0.5 * (1 + math.cos(2 * math.pi * (2 * t - 2 * MID_STANCE - 0.1))), 0)
    c = math.cos(2 * math.pi * t)  # right arm forward when the left foot is in front
    for s, sw, inward in (('R', c, 1), ('L', -c, -1)):
        fwd = max(0.0, sw)
        ua = pb['upper_arm.' + s]
        ua.rotation_mode = 'YXZ'
        ua.rotation_euler = (math.radians(ARM * sw), math.radians(-inward * (FORE_IN_REST + (FORE_IN - FORE_IN_REST) * fwd)), 0)
        pb['forearm.' + s].rotation_euler = (math.radians(ELBOW_BACK + (ELBOW_FWD - ELBOW_BACK) * fwd), 0, 0)
    head = pb['spine.006']
    head.rotation_euler = (0, 0, 0)
    bpy.context.view_layer.update()
    want = arm.data.bones['spine.006'].matrix_local.to_quaternion()
    head.rotation_euler = (head.matrix.to_quaternion().inverted() @ want).to_euler('XYZ')
    bpy.context.view_layer.update()


def key_frames():
    for o in (arm, FT['L'], FT['R']):
        o.animation_data_clear()
    for f in range(1, CYCLE * N_CYCLES + 2):
        run_pose(((f - 1) % CYCLE) / CYCLE)
        for s in 'LR':
            FT[s].keyframe_insert('location', frame=f)
            FT[s].keyframe_insert('rotation_quaternion', frame=f)
        pb['spine'].keyframe_insert('location', frame=f)
        pb['spine'].keyframe_insert('rotation_euler', frame=f)
        pb['spine.006'].keyframe_insert('location', frame=f)
        for n in ('spine.002', 'spine.006', 'upper_arm.L', 'upper_arm.R', 'forearm.L', 'forearm.R'):
            pb[n].keyframe_insert('rotation_euler', frame=f)
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = 1, CYCLE * N_CYCLES


def render_poses(out_dir, views, n=8):
    """n key poses of one cycle per view (every CYCLE / n frames, starting at the left foot's landing)."""
    sc = bpy.context.scene
    ims = sc.render.image_settings
    prev = (ims.media_type, ims.file_format, sc.camera)
    ims.media_type = 'IMAGE'; ims.file_format = 'PNG'
    os.makedirs(out_dir, exist_ok=True)
    for v in views:
        sc.camera = O['WalkCam_' + v]
        for i in range(n):
            sc.frame_set(1 + i * CYCLE // n)
            sc.render.filepath = os.path.join(out_dir, f'{v}_p{i + 1}.png')
            bpy.ops.render.render(write_still=True)
    ims.media_type, ims.file_format, sc.camera = prev


def render_video(out_dir, views):
    sc = bpy.context.scene
    ims = sc.render.image_settings
    prev = (ims.media_type, ims.file_format, sc.camera)
    ims.media_type = 'VIDEO'; ims.file_format = 'FFMPEG'
    sc.render.ffmpeg.format = 'MPEG4'; sc.render.ffmpeg.codec = 'H264'
    os.makedirs(out_dir, exist_ok=True)
    for v in views:
        sc.camera = O['WalkCam_' + v]
        sc.render.filepath = os.path.join(out_dir, f'run_{v}.mp4')
        bpy.ops.render.render(animation=True)
    ims.media_type, ims.file_format, sc.camera = prev
