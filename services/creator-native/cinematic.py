"""Offline ATLAS Native Composer extension; not an HTTP route or a scheduler."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path


WIDTH, HEIGHT, FPS = 480, 270, 24
MAX_FRAMES = 96


def trajectory(count, fps, start, radius, restitution):
    """Fixed-step gravity + floor collision (illustrative, not scientific validation)."""
    z, v, out = start, 0.0, []
    dt = 1 / (fps * 10)
    for _ in range(count):
        out.append(z)
        for _ in range(10):
            v -= 9.81 * dt
            z += v * dt
            if z < radius:
                z = radius
                v = -v * restitution
    return out


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def identity(count, blender_version='test'):
    if type(count) is not int or not 1 <= count <= MAX_FRAMES:
        raise ValueError('frame_count_invalid')
    return {'schema': 1, 'frames': count, 'fps': FPS, 'width': WIDTH,
            'height': HEIGHT, 'blender': blender_version,
            'source_sha256': digest(Path(__file__).resolve())}


def frame_path(root, n):
    return root / f'frame-{n:04d}.png'


def atomic_json(path, value):
    tmp = path.with_suffix('.tmp')
    if tmp.is_symlink() or path.is_symlink():
        raise RuntimeError('unsafe_checkpoint')
    with tmp.open('w', encoding='utf-8') as f:
        json.dump(value, f, sort_keys=True, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_checkpoint(root, ident):
    path = root / 'checkpoint.json'
    if path.is_symlink():
        raise RuntimeError('unsafe_checkpoint')
    if path.exists():
        if path.stat().st_size > 65536:
            raise RuntimeError('checkpoint_size')
        state = json.loads(path.read_text())
        if set(state) != {'identity','frames'} or state['identity'] != ident:
            raise RuntimeError('checkpoint_identity')
    else:
        state = {'identity': ident, 'frames': {}}
        atomic_json(path, state)
    frames = state['frames']
    if not isinstance(frames, dict) or list(sorted(frames, key=lambda x: int(x))) != [
            str(n) for n in range(1,len(frames)+1)] or len(frames)>ident['frames']:
        raise RuntimeError('checkpoint_sequence')
    for key, sha in frames.items():
        p = frame_path(root, int(key))
        if not isinstance(sha,str) or not re.fullmatch('[0-9a-f]{64}',sha) or p.is_symlink() or not p.is_file() or digest(p)!=sha:
            raise RuntimeError('frame_integrity')
    for p in root.glob('frame-*.png'):
        if p.name not in {frame_path(root,int(n)).name for n in frames}:
            raise RuntimeError('orphan_frame')
    return state


def record(root,state,n):
    if n != len(state['frames']) + 1 or n > state['identity']['frames']:
        raise RuntimeError('checkpoint_sequence')
    p = frame_path(root,n)
    if p.is_symlink() or not p.is_file():
        raise RuntimeError('frame_integrity')
    state['frames'][str(n)] = digest(p)
    atomic_json(root/'checkpoint.json', state)


def export_probe(probe,count):
    streams=probe.get('streams',[])
    if len(streams)!=1:
        raise RuntimeError('mp4_contract')
    v=streams[0]
    expected={'codec_type':'video','codec_name':'h264','width':WIDTH,'height':HEIGHT,
              'avg_frame_rate':f'{FPS}/1','nb_read_frames':str(count),'pix_fmt':'yuv420p'}
    if any(v.get(k)!=value for k,value in expected.items()):
        raise RuntimeError('mp4_contract')


def render_blender(root, ident, limit):
    import bpy
    from mathutils import Vector
    state=load_checkpoint(root,ident)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.render.engine='CYCLES'
    scene.cycles.device='CPU'
    scene.cycles.samples=12
    scene.cycles.use_denoising=False
    scene.render.resolution_x=WIDTH
    scene.render.resolution_y=HEIGHT
    scene.render.resolution_percentage=100
    scene.render.fps=FPS
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGB'
    scene.render.threads_mode='FIXED'
    scene.render.threads=4
    scene.world=bpy.data.worlds.new('Midnight')
    scene.world.use_nodes=True
    scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.025,.035,.07,1)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value=.35
    def material(name, color, metal, rough):
        m=bpy.data.materials.new(name);m.use_nodes=True
        b=m.node_tree.nodes.get('Principled BSDF')
        b.inputs['Base Color'].default_value=(*color,1)
        b.inputs['Metallic'].default_value=metal
        b.inputs['Roughness'].default_value=rough
        return m
    def aim(obj,target):
        obj.rotation_euler=(Vector(target)-obj.location).to_track_quat('-Z','Y').to_euler()
    bpy.ops.mesh.primitive_plane_add(size=200)
    bpy.context.object.data.materials.append(material('Obsidian',(.018,.025,.048),.65,.23))
    balls=[]
    colors=[(.02,.42,.8),(.88,.35,.035),(.03,.78,.59)]
    for i,color in enumerate(colors):
        radius=.35+i*.06
        bpy.ops.mesh.primitive_uv_sphere_add(segments=32,ring_count=16,radius=radius)
        ball=bpy.context.object
        for polygon in ball.data.polygons: polygon.use_smooth=True
        ball.data.materials.append(material(f'Alloy {i}',color,.75,.22))
        balls.append((ball,trajectory(ident['frames'],FPS,1.7+i*.55,radius,.72-i*.1)))
    for name,loc,power,col,size in [
        ('Key',(-3,-4,6),1500,(.30,.65,1),4),
        ('Rim',(3,2,4),1800,(1,.36,.09),3),
        ('Fill',(1,-3,2),650,(.35,1,.8),3)]:
        bpy.ops.object.light_add(type='AREA',location=loc)
        lamp=bpy.context.object;lamp.name=name;lamp.data.energy=power
        lamp.data.color=col;lamp.data.shape='DISK';lamp.data.size=size;aim(lamp,(0,0,1))
    bpy.ops.object.camera_add()
    cam=bpy.context.object;scene.camera=cam;cam.data.lens=43
    for n in range(len(state['frames'])+1, min(ident['frames'],limit)+1):
        t=(n-1)/max(ident['frames']-1,1)
        for i,(ball,z) in enumerate(balls): ball.location=(i*1.35-1.35,0,z[n-1])
        cam.location=(5-t*1.5,-8,3.1-t*.6);aim(cam,(0,0,1.25))
        scene.frame_set(n)
        temp=root/'pending.png'
        if temp.is_symlink(): raise RuntimeError('unsafe_frame')
        scene.render.filepath=str(temp)
        bpy.ops.render.render(write_still=True)
        if not temp.is_file(): raise RuntimeError('render_missing')
        os.replace(temp,frame_path(root,n))
        record(root,state,n)


def run(root: Path, count: int, limit: int):
    # Local UNIX kernel lock; no separate ATLAS queue or service.
    import fcntl
    from native_composer import _require_binary
    blender=_require_binary('blender')
    ffmpeg=_require_binary('ffmpeg')
    ffprobe=_require_binary('ffprobe')
    version=subprocess.check_output([blender,'--version'],text=True,timeout=30).splitlines()[0]
    ident=identity(count,version)
    if not 1<=limit<=count: raise ValueError('limit_invalid')
    if not root.is_absolute() or root.is_symlink(): raise ValueError('private_absolute_job_directory_required')
    root.mkdir(mode=0o700,parents=False,exist_ok=True)
    if root.resolve()!=root or root.stat().st_uid!=os.getuid() or root.stat().st_mode & 0o077:
        raise ValueError('private_absolute_job_directory_required')
    fd=os.open(root/'job.lock', os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        state=load_checkpoint(root,ident)
        reused=len(state['frames'])
        if reused<limit:
            subprocess.run([blender,'-b','--factory-startup','--disable-autoexec','--python-exit-code','1',
                            '--python',str(Path(__file__).resolve()),'--','worker',str(root),
                            json.dumps(ident),str(limit)],check=True,timeout=900,pass_fds=(fd,))
        state=load_checkpoint(root,ident)
        if len(state['frames'])<count:
            return {'status':'checkpointed','frames':len(state['frames']),'reused':reused}
        for name in ('preview.pending.mp4','preview.mp4','evidence.json'):
            if (root/name).is_symlink(): raise RuntimeError('unsafe_output')
        temp=root/'preview.pending.mp4'
        subprocess.run([ffmpeg,'-nostdin','-v','error','-y','-framerate',str(FPS),
                        '-start_number','1','-i',str(root/'frame-%04d.png'),'-frames:v',str(count),
                        '-an','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',
                        str(temp)],check=True,timeout=120)
        probe=json.loads(subprocess.check_output([ffprobe,'-v','error','-count_frames','-show_streams',
                                                 '-of','json',str(temp)],timeout=60))
        export_probe(probe,count)
        subprocess.run([ffmpeg,'-nostdin','-v','error','-xerror','-i',str(temp),'-f','null','-'],
                       check=True,timeout=120)
        output=root/'preview.mp4'
        os.replace(temp,output)
        evidence={'status':'local_verified','identity':ident,'reused_frames':reused,
                  'frame_sha256':state['frames'],'mp4_sha256':digest(output),'probe':probe,
                  'release_ready':False,'audio':False,
                  'ffmpeg':subprocess.check_output([ffmpeg,'-version'],text=True,timeout=10).splitlines()[0]}
        atomic_json(root/'evidence.json',evidence)
        return evidence
    finally:
        os.close(fd)


if __name__=='__main__':
    if '--' in sys.argv:
        args=sys.argv[sys.argv.index('--')+1:]
        if len(args)!=4 or args[0]!='worker': raise RuntimeError('invalid_worker_args')
        render_blender(Path(args[1]),json.loads(args[2]),int(args[3]))
    else:
        p=argparse.ArgumentParser(description=__doc__)
        p.add_argument('job_dir',type=Path)
        p.add_argument('--frames',type=int,default=48)
        p.add_argument('--stop-after',type=int)
        args=p.parse_args()
        print(json.dumps(run(args.job_dir,args.frames,args.frames if args.stop_after is None else args.stop_after)))
