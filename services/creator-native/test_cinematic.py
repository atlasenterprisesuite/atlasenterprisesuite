import json
import tempfile
import unittest
from pathlib import Path
from cinematic import trajectory, identity, load_checkpoint, frame_path, record, digest, export_probe

class CinematicTests(unittest.TestCase):
    def test_gravity_and_rebound(self):
        points = trajectory(80, 24, 2.0, 0.35, 0.7)
        self.assertLess(points[8], points[0])
        self.assertGreaterEqual(min(points), .35)
        self.assertTrue(any(b>a for a,b in zip(points, points[1:])))
        self.assertEqual(points, trajectory(80, 24, 2.0, .35, .7))

    def test_corrupt_and_missing_frame_fail_closed(self):
        with tempfile.TemporaryDirectory() as p:
            root = Path(p)
            ident = identity(8)
            state = load_checkpoint(root, ident)
            path = frame_path(root, 1)
            path.write_bytes(b"frame")
            record(root,state,1)
            self.assertEqual(load_checkpoint(root,ident)['frames']['1'],digest(path))
            path.write_bytes(b"bad")
            with self.assertRaisesRegex(RuntimeError,'frame_integrity'):
                load_checkpoint(root,ident)
            path.unlink()
            with self.assertRaisesRegex(RuntimeError,'frame_integrity'):
                load_checkpoint(root,ident)

    def test_mismatched_identity_and_orphan_rejected(self):
        with tempfile.TemporaryDirectory() as p:
            root=Path(p)
            state=load_checkpoint(root,identity(8))
            frame_path(root,1).write_bytes(b"orphan")
            with self.assertRaisesRegex(RuntimeError,'orphan_frame'):
                load_checkpoint(root,identity(8))
            frame_path(root,1).unlink()
            with self.assertRaisesRegex(RuntimeError,'checkpoint_identity'):
                load_checkpoint(root,identity(9))

    def test_exact_frame_contract(self):
        valid={'streams':[{'codec_type':'video','codec_name':'h264','width':480,'height':270,'avg_frame_rate':'24/1','nb_read_frames':'8','pix_fmt':'yuv420p'}]}
        export_probe(valid,8)
        valid['streams'][0]['nb_read_frames']='7'
        with self.assertRaisesRegex(RuntimeError,'mp4_contract'):
            export_probe(valid,8)

if __name__=='__main__': unittest.main()
