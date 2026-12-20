# Blender 5.2, background. Colours the walk mannequin's limbs like ../../run/blender/run_mannequin.blend (right arm and
# leg orange, left green: the run v2 pose references) and renders key poses for the hoodie character's pose sheets.
#   blender -b ../../run/blender/run_mannequin.blend --python limb_colors.py -- dump <json>
#       per-face material names of the run mannequin (already coloured)
#   blender -b ../../walk/blender/walk_mannequin.blend --python limb_colors.py -- walk <json> <out_dir> <blend_out>
#       copies those face materials onto the walk mannequin (same mesh), saves a copy, renders 8 poses per view
#   blender -b ../../run/blender/run_mannequin.blend --python limb_colors.py -- run <out_dir> <views...>
#       renders 8 run poses per view (the run's own render_poses frames)
import bpy, json, os, sys

args = sys.argv[sys.argv.index('--') + 1:]
mode = args[0]
me = bpy.data.objects['Mannequin'].data
sc = bpy.context.scene


def render(out_dir, views, cycle, n=8):
    ims = sc.render.image_settings
    ims.media_type = 'IMAGE'; ims.file_format = 'PNG'
    os.makedirs(out_dir, exist_ok=True)
    for v in views:
        sc.camera = bpy.data.objects['WalkCam_' + v]
        for i in range(n):
            sc.frame_set(1 + i * cycle // n)
            sc.render.filepath = os.path.join(out_dir, f'{v}_p{i + 1}.png')
            bpy.ops.render.render(write_still=True)


if mode == 'dump':
    names = [me.materials[p.material_index].name for p in me.polygons]
    mats = {m.name: list(m.diffuse_color) for m in me.materials if m.name.startswith('limb_')}
    json.dump({'verts': len(me.vertices), 'faces': names, 'mats': mats}, open(args[1], 'w'))
elif mode == 'walk':
    d = json.load(open(args[1]))
    assert len(me.vertices) == d['verts'] and len(me.polygons) == len(d['faces']), 'meshes differ'
    for name, col in d['mats'].items():
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        m.diffuse_color = col
        if name not in me.materials:
            me.materials.append(m)
    idx = {m.name: i for i, m in enumerate(me.materials)}
    for p, name in zip(me.polygons, d['faces']):
        p.material_index = idx[name]
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args[3]), copy=True)
    render(args[2], ('south', 'north', 'east'), 24)
elif mode == 'run':
    render(args[1], args[2:], 16)
print('LIMB_COLORS_DONE', mode)
