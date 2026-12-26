"""Fixed original animated geometry script. Executed by Blender, not a web service."""
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector

# This script is called with validated arguments by animated_bridge.render_bridge_clip.
root, width, height, fps, frames = sys.argv[sys.argv.index('--') + 1:]
root = Path(root)
width, height, fps, frames = map(int, (width, height, fps, frames))
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
scene = bpy.context.scene


def material(name, rgb, metal=0, emission=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*rgb, 1)
    p.inputs['Metallic'].default_value = metal
    p.inputs['Roughness'].default_value = .25
    p.inputs['Emission Color'].default_value = (*rgb, 1)
    p.inputs['Emission Strength'].default_value = emission
    return m


def curve(name, points, radius, mat, animated=False):
    c = bpy.data.curves.new(name, 'CURVE')
    c.dimensions = '3D'
    c.bevel_depth = radius
    c.bevel_resolution = 3
    sp = c.splines.new('POLY')
    sp.points.add(len(points) - 1)
    for p, xyz in zip(sp.points, points):
        p.co = (*xyz, 1)
    o = bpy.data.objects.new(name, c)
    bpy.context.collection.objects.link(o)
    c.materials.append(mat)
    if animated:
        c.bevel_factor_end = .02
        c.keyframe_insert(data_path='bevel_factor_end', frame=1)
        c.bevel_factor_end = 1
        c.keyframe_insert(data_path='bevel_factor_end', frame=max(2, round(frames * .78)))
    return o


def light(loc, color, strength):
    bpy.ops.object.light_add(type='AREA', location=loc)
    l = bpy.context.object
    l.data.energy, l.data.color, l.data.size = strength, color, 4
    l.rotation_euler = (Vector((0, 0, 1)) - l.location).to_track_quat('-Z', 'Y').to_euler()


gold = material('Emissive gold', (1, .48, .045), .3, 5)
blue = material('Electric blue', (.015, .25, 1), .25, 4)
floor = material('Reflective obsidian', (.015, .025, .052), .87)
bpy.ops.mesh.primitive_plane_add(size=40)
bpy.context.object.data.materials.append(floor)
for j in range(7):
    yy = -.45 + j * .15
    curve('Golden deck filament', [(-2.3 + 4.6*i/60, yy, .65 + .35*math.sin(math.pi*i/60))
          for i in range(61)], .025, gold, True)
for y in (-.48, .48):
    curve('Suspension cable', [(-2.3+4.6*i/60, y, 1.2+.80*((2*i/60-1)**2))
          for i in range(61)], .025, gold, True)
    for x in (-2.3, 2.3):
        curve('Pylon', [(x, y, .03), (x, y, 2)], .045, blue, True)
for j in range(5):
    radius = 1.6 + j * .19
    ring = [(radius*math.cos(i*math.tau/84), 1.3+j*.3, 2.25+radius*math.sin(i*math.tau/84))
            for i in range(85)]
    curve('Blue horizon', ring, .014, blue)
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=.12, location=(-2.3, 0, .8))
orb = bpy.context.object
orb.data.materials.append(gold)
orb.keyframe_insert(data_path='location', frame=1)
orb.location = (2.3, 0, .8)
orb.keyframe_insert(data_path='location', frame=frames)
light((-4, -2, 5), (.05, .25, 1), 1200)
light((4, -1, 4), (1, .45, .07), 900)
bpy.ops.object.camera_add(location=(0, -10, 3.7))
cam = bpy.context.object
cam.rotation_euler = (Vector((0, .4, 1.65)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
cam.data.lens = 38
scene.camera = cam
cam.keyframe_insert(data_path='location', frame=1)
cam.location = (.2, -9.2, 3.45)
cam.keyframe_insert(data_path='location', frame=frames)
scene.world.use_nodes = True
scene.world.node_tree.nodes['Background'].inputs[0].default_value = (.007,.012,.025,1)
scene.world.node_tree.nodes['Background'].inputs[1].default_value = .25
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 6
scene.cycles.use_denoising = False
scene.cycles.max_bounces = 4
scene.render.resolution_x, scene.render.resolution_y = width, height
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = str(root / 'frame_')
scene.render.fps = fps
scene.frame_start, scene.frame_end = 1, frames
scene.use_nodes = True
nodes = scene.node_tree.nodes
nodes.clear()
rl = nodes.new('CompositorNodeRLayers')
glare = nodes.new('CompositorNodeGlare')
glare.glare_type = 'FOG_GLOW'
glare.quality = 'MEDIUM'
glare.threshold = .8
comp = nodes.new('CompositorNodeComposite')
scene.node_tree.links.new(rl.outputs['Image'], glare.inputs['Image'])
scene.node_tree.links.new(glare.outputs['Image'], comp.inputs['Image'])
bpy.ops.render.render(animation=True)
