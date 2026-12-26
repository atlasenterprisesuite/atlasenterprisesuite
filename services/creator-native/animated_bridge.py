"""Trusted offline Blender producer of a bounded original 3D bridge clip.

The clip is a normal staged video asset for cinematic_composer.render.
No new service/API, provider account, arbitrary .blend or arbitrary script.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from word_alignment import file_sha256


def render_bridge_clip(output: Path, width: int = 360, height: int = 640,
                       fps: int = 24, frames: int = 24) -> dict:
    if (type(width) is not int or type(height) is not int or
        (width, height) not in {(360, 640), (720, 1280), (1080, 1920)}):
        raise ValueError('animation_invalid_dimensions')
    if type(fps) is not int or fps not in {24, 25, 30} or type(frames) is not int or not fps <= frames <= 5 * fps:
        raise ValueError('animation_invalid_frame_count')
    if output.suffix.lower() != '.mp4' or output.exists() or output.is_symlink():
        raise ValueError('animation_unsafe_output')
    bins = {name: shutil.which(name) for name in ('blender', 'ffmpeg', 'ffprobe')}
    if not all(bins.values()):
        raise RuntimeError('animation_local_runtime_unavailable')
    script = Path(__file__).with_name('blender_bridge_scene.py').resolve(strict=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='atlas-3d-', dir=output.parent) as temporary:
        work = Path(temporary).resolve()
        subprocess.run([bins['blender'], '-b', '-t', '4', '--python-exit-code', '1',
                        '--python', str(script), '--', str(work), str(width), str(height),
                        str(fps), str(frames)], check=True, stdout=subprocess.DEVNULL,
                       stderr=subprocess.PIPE, timeout=900)
        files = sorted(work.glob('frame_*.png'))
        if len(files) != frames:
            raise RuntimeError('animation_missing_frames')
        # The fixed-name scene must emit genuine changing content rather than still duplication.
        if file_sha256(files[0]) == file_sha256(files[-1]):
            raise RuntimeError('animation_static_frames')
        clip = work / 'clip.mp4'
        subprocess.run([bins['ffmpeg'], '-v', 'error', '-nostdin', '-framerate', str(fps),
                        '-start_number', '1', '-i', str(work / 'frame_%04d.png'), '-frames:v', str(frames),
                        '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(clip)],
                       check=True, stderr=subprocess.PIPE, timeout=180)
        raw = subprocess.check_output([bins['ffprobe'], '-v', 'error', '-count_frames', '-select_streams', 'v:0',
            '-show_entries', 'stream=width,height,nb_read_frames,avg_frame_rate,codec_name',
            '-of', 'json', str(clip)], text=True, timeout=30)
        video = json.loads(raw)['streams'][0]
        from fractions import Fraction
        if ((video['width'], video['height']) != (width, height) or int(video['nb_read_frames']) != frames
                or Fraction(video['avg_frame_rate']) != fps or video['codec_name'] != 'h264'):
            raise RuntimeError('animation_invalid_render')
        # Decode the entire stream before accepting the local artifact.
        subprocess.run([bins['ffmpeg'], '-v', 'error', '-xerror', '-i', str(clip),
                        '-f', 'null', '-'], check=True, stderr=subprocess.PIPE, timeout=180)
        digest = file_sha256(clip)
        os.link(clip, output)
    return {'sha256': digest, 'frame_count': frames, 'fps': fps, 'size': [width, height],
            'duration_seconds': frames / fps, 'source': 'original-blender-animated-geometry'}
