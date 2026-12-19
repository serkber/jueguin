# In-place walk cycle on the chibi Rigify mannequin (../../pickaxe/blender/build_mannequin.py), Blender 5.2.
# exec(open(path).read()) inside Blender: walk_pose(t) poses the rig at cycle phase t in [0, 1), key_frames() keys
# every frame of N_CYCLES cycles. Character faces -Y. Left foot contact (front) at t = 0, right at t = 0.5.
import bpy, math
from mathutils import Quaternion, Matrix

arm = bpy.data.objects['metarig']
pb = arm.pose.bones
O = bpy.data.objects
FT = {s: O['FootTgt' + s] for s in 'LR'}

CYCLE = 24          # frames per cycle (two steps) at 24 fps
N_CYCLES = 3
# Exaggerated on purpose: the renders are a motion reference for an image model, so every part has to read clearly
# (also from the front and the back, where a forward / back swing is foreshortened).
STRIDE = 0.17       # half stride: the foot goes from -STRIDE (front) to +STRIDE (back) while planted
LIFT = 0.07         # foot lift at mid swing (low: human walks keep the legs fairly straight)
ANKLE_Z = 0.12
FOOT_X = 0.15
REACH = 0.996       # the hips ride as high as the planted feet allow with the legs at this share of their length
                    # (almost straight: with 0.22 + 0.21 m bones, 0.4 % short bends the knee about 10 degrees, 1.5 % about 20)
BOB = 0.025         # extra hip drop at the down pose, on top of the small drop the stride gives (about 4.5 cm in all)
SWAY = 0.035        # hip sway toward the planted foot
ARM = 30            # upper arm swing, degrees each way
FORE_IN = 45        # forward arm: upper arm turned on its own axis so the bent forearm crosses in front of the torso
                    # (the upper arm itself never goes inside the torso), degrees
FORE_IN_REST = 10   # the same turn with the arm back, degrees
ELBOW_BACK = 25     # elbow bend with the arm back, degrees (never straight: no stick arms)
ELBOW_FWD = 65      # elbow bend with the arm forward, degrees (forearm about level, hand near the belly)
LEAN = 4            # torso lean forward, degrees
TWIST = 8           # hip twist, degrees (the chest turns twice as much the other way)
TOE_OFF = 35        # toe points down: heel lift at the end of stance, held while the foot leaves the ground, degrees
TOE_UP = 25         # toe points up: the foot reaching forward at the end of the swing and at heel strike, degrees
TOE_LEN = 0.17      # ankle to toe tip: the ankle rises this * sin(pitch) to keep the toe on the ground
HEEL_LEN = 0.05     # ankle to heel: the ankle rises this * sin(-pitch) to keep the heel on the ground
HEAD_BOB = 0.02     # head drops this much more than the body at the down pose (head bone not connected), metres
# The head always faces front, level: it cancels the chest twist and lean (see walk_pose).

REST_Q = {s: arm.data.bones['foot.' + s].matrix_local.to_quaternion() for s in 'LR'}
LEG = arm.data.bones['thigh.L'].length + arm.data.bones['shin.L'].length
HIP_Z = arm.data.bones['thigh.L'].head_local.z


def ease(a, b, x):
    """Smooth 0 -> 1 as x goes from a to b."""
    u = min(1.0, max(0.0, (x - a) / (b - a)))
    return u * u * (3 - 2 * u)


def foot(phase):
    """(y, z, pitch) of an ankle at its own phase: stance 0..0.5 (planted, sliding back), swing 0.5..1.
    pitch > 0 = toe down (heel up), pitch < 0 = toe up. z already keeps the toe / heel on the ground."""
    p = phase % 1.0
    if p < 0.5:
        y = -STRIDE + 2 * STRIDE * (p / 0.5)
        lift = 0.0
        # heel strike with the toe up, the foot slaps flat, then the heel rises toward toe-off
        pitch = -TOE_UP * (1 - ease(0.0, 0.12, p)) + TOE_OFF * ease(0.28, 0.5, p) ** 1.3
    else:
        s = (p - 0.5) / 0.5
        y = STRIDE - 2 * STRIDE * (0.5 - 0.5 * math.cos(math.pi * s))
        lift = LIFT * math.sin(math.pi * s)
        # toe still pointing down as the foot leaves the ground behind, then it turns up as the foot reaches forward
        pitch = TOE_OFF * (1 - ease(0.12, 0.5, s)) - TOE_UP * ease(0.45, 0.85, s)
    a = math.radians(pitch)
    z = max(lift, TOE_LEN * math.sin(a) if a > 0 else HEEL_LEN * math.sin(-a))
    return y, z, pitch


def hip_reach(t):
    """Highest the hip joints can be at phase t with both legs (the swinging one too) at REACH of their length."""
    dx = SWAY * math.sin(2 * math.pi * t)
    return min(ANKLE_Z + z + math.sqrt((REACH * LEG) ** 2 - dx ** 2 - y ** 2)
               for y, z, _ in (foot(t), foot(t + 0.5)))


# Hip height over the cycle: hip_reach smoothed without ever going above it (a minimum filter, then a mean of the
# same width), so there are no kinks or one-frame bumps and the legs never have to stretch.
_N, _W = 96, 5
_raw = [hip_reach(i / _N) for i in range(_N)]
_ero = [min(_raw[(i + k) % _N] for k in range(-_W, _W + 1)) for i in range(_N)]
HIP_CURVE = [sum(_ero[(i + k) % _N] for k in range(-_W, _W + 1)) / (2 * _W + 1) for i in range(_N)]


def hip_height(t):
    x = (t % 1.0) * _N
    i = int(x)
    return HIP_CURVE[i] + (HIP_CURVE[(i + 1) % _N] - HIP_CURVE[i]) * (x - i)


def walk_pose(t):
    dx = SWAY * math.sin(2 * math.pi * t)
    for s, ph in (('L', t), ('R', t + 0.5)):
        sg = 1 if s == 'L' else -1
        y, z, pitch = foot(ph)
        FT[s].location = (sg * FOOT_X, y, ANKLE_Z + z)
        FT[s].rotation_quaternion = Quaternion((1, 0, 0), math.radians(pitch)) @ REST_Q[s]
    # the hips ride as high as both legs reach (the swinging leg too: leaving it out made the hips drop in one frame
    # when that foot landed), smoothed, minus a small extra drop just after contact
    dz = hip_height(t) - HIP_Z - BOB * 0.5 * (1 + math.cos(2 * math.pi * (2 * t - 0.17)))  # extra drop just after contact
    pb['spine'].location = (dx, dz, 0.0)  # root local axes: x = world x, y = world z
    pb['spine'].rotation_euler = (0, math.radians(-TWIST * math.cos(2 * math.pi * t)), 0)
    pb['spine.002'].rotation_euler = (math.radians(LEAN), math.radians(2 * TWIST * math.cos(2 * math.pi * t)), 0)
    # bone local y = up: a little extra drop just after the hips, so the head bounces on every step
    pb['spine.006'].location = (0, -HEAD_BOB * 0.5 * (1 + math.cos(2 * math.pi * (2 * t - 0.25))), 0)
    c = math.cos(2 * math.pi * t)  # right arm forward when the left foot is in front
    for s, sw, inward in (('R', c, 1), ('L', -c, -1)):
        fwd = max(0.0, sw)
        ua = pb['upper_arm.' + s]
        ua.rotation_mode = 'YXZ'  # turn on the bone's own axis first, then swing: the elbow stays where the swing puts it
        ua.rotation_euler = (math.radians(ARM * sw), math.radians(-inward * (FORE_IN_REST + (FORE_IN - FORE_IN_REST) * fwd)), 0)
        pb['forearm.' + s].rotation_euler = (math.radians(ELBOW_BACK + (ELBOW_FWD - ELBOW_BACK) * fwd), 0, 0)
    # head: keep its rest orientation in the world (faces front, level) whatever the spine does
    head = pb['spine.006']
    head.rotation_euler = (0, 0, 0)
    bpy.context.view_layer.update()
    want = arm.data.bones['spine.006'].matrix_local.to_quaternion()
    head.rotation_euler = (head.matrix.to_quaternion().inverted() @ want).to_euler('XYZ')


def key_frames():
    for o in (arm, FT['L'], FT['R']):
        o.animation_data_clear()
    for f in range(1, CYCLE * N_CYCLES + 2):
        walk_pose(((f - 1) % CYCLE) / CYCLE)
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
