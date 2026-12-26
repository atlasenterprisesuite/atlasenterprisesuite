"""Negative TDD and offline smoke tests for ATLAS Cinematic Engine 777."""
from pathlib import Path
import struct
import tempfile
import unittest
import zlib

from cinematic_composer import render, secure_asset, validate_spec


def synthetic_png(path: Path) -> None:
    """Small self-contained RGB PNG fixture (stdlib only)."""
    def chunk(kind: bytes, payload: bytes) -> bytes:
        return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload) & 0xffffffff)
    width = height = 8
    pixels = b''.join(b'\x00' + bytes((20, 40, 58)) * width for _ in range(height))
    path.write_bytes(b'\x89PNG\r\n\x1a\n'
                     + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(pixels))
                     + chunk(b'IEND', b''))


class CinematicSafetyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.assets = self.root / 'assets'
        self.assets.mkdir()
        synthetic_png(self.assets / 'scene.png')
        self.spec = {'size': [360, 640], 'scenes': [{'media': 'scene.png', 'duration': 1.3}]}

    def tearDown(self):
        self.tmp.cleanup()

    def test_accepts_valid_scene(self):
        self.assertEqual(validate_spec(self.spec, self.assets)['total'], 1.3)

    def test_rejects_path_traversal_remote_urls_and_backslashes(self):
        for name in ('../secret.png', '/etc/passwd', 'https://example.com/a.mp4', r'dir\\file.png'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_spec({**self.spec, 'scenes': [{'media': name, 'duration': 1.2}]}, self.assets)

    def test_rejects_symlink_even_if_target_exists(self):
        (self.assets / 'link.png').symlink_to(self.assets / 'scene.png')
        with self.assertRaises(ValueError):
            secure_asset(self.assets, 'link.png', frozenset({'.png'}))

    def test_rejects_invalid_duration(self):
        for duration in (0, -1, 31, float('nan'), True):
            with self.subTest(duration=duration), self.assertRaises(ValueError):
                validate_spec({**self.spec, 'scenes': [{'media': 'scene.png', 'duration': duration}]}, self.assets)

    def test_rejects_untrusted_size_motion_and_unbounded_scene_count(self):
        for change in ({'size': [2000, 4000]}, {'scenes': []},
                       {'scenes': [{'media': 'scene.png', 'duration': 1.0, 'motion': 'shell'}]},
                       {'scenes': [{'media': 'scene.png', 'duration': 8}] * 25}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate_spec({**self.spec, **change}, self.assets)

    def test_no_write_into_asset_root(self):
        with self.assertRaisesRegex(ValueError, 'output_in_asset_root'):
            render(self.spec, self.assets, self.assets / 'proof.mp4')

    def test_offline_smoke_creates_video_and_audio(self):
        result = render(self.spec, self.assets, self.root / 'render' / 'proof.mp4')
        self.assertTrue(result['ok'])
        self.assertEqual(result['dimensions'], [360, 640])
        self.assertFalse(result['published'])
        self.assertFalse(result['generated_photorealistic_footage'])


if __name__ == '__main__':
    unittest.main()

class WordTimingContractTests(unittest.TestCase):
    def setUp(self):
        CinematicSafetyTests.setUp(self)
        import hashlib
        import json
        import wave
        with wave.open(str(self.assets / 'voice.wav'), 'wb') as audio:
            audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            audio.writeframes(b'\0\0' * 16000)
        self.doc = {
            'schema_version': 1,
            'audio_sha256': hashlib.sha256((self.assets / 'voice.wav').read_bytes()).hexdigest(),
            'words': [{'text': 'Volvamos', 'start_ms': 100, 'end_ms': 400, 'confidence': .95},
                      {'text': 'a', 'start_ms': 410, 'end_ms': 480, 'confidence': .93},
                      {'text': 'conectar', 'start_ms': 490, 'end_ms': 900, 'confidence': .94}],
        }
        self.spec.update(voice='voice.wav', script='Volvamos a conectar.', word_alignment='words.json')
        self.write_doc()

    def tearDown(self):
        CinematicSafetyTests.tearDown(self)

    def write_doc(self):
        import json
        (self.assets / 'words.json').write_text(json.dumps(self.doc), encoding='utf-8')

    def test_word_alignment_is_consumed_and_bound_to_voice(self):
        cfg = validate_spec(self.spec, self.assets)
        self.assertEqual(len(cfg['word_cues']), 3)
        self.assertEqual(cfg['word_cues'][0]['start_ms'], 100)
        self.assertEqual(cfg['word_cues'][2]['text'], 'conectar')

    def test_word_alignment_rejects_nonmatching_audio(self):
        self.doc['audio_sha256'] = '0' * 64
        self.write_doc()
        with self.assertRaisesRegex(ValueError, 'alignment_audio_hash_mismatch'):
            validate_spec(self.spec, self.assets)

    def test_word_alignment_rejects_wrong_transcript(self):
        self.doc['words'][0]['text'] = 'Vamos'
        self.write_doc()
        with self.assertRaisesRegex(ValueError, 'alignment_transcript_mismatch'):
            validate_spec(self.spec, self.assets)

    def test_word_alignment_rejects_overlap_low_confidence_and_audio_overrun(self):
        import copy
        baseline = copy.deepcopy(self.doc)
        for field, value in [('start_ms', 390), ('confidence', .2), ('end_ms', 1200)]:
            with self.subTest(field=field):
                self.doc = copy.deepcopy(baseline)
                self.doc['words'][1][field] = value
                self.write_doc()
                with self.assertRaises(ValueError):
                    validate_spec(self.spec, self.assets)

    def test_word_alignment_requires_voice_and_rejects_parallel_caption_source(self):
        for overlay in ({'voice': None}, {'captions': 'other.srt'}):
            with self.subTest(overlay=overlay), self.assertRaises(ValueError):
                validate_spec({**self.spec, **overlay}, self.assets)

    def test_word_alignment_render_consumes_evidence(self):
        result = render(self.spec, self.assets, self.root / 'render' / 'words.mp4')
        self.assertEqual(result['caption_timing'], 'word_evidence')
        self.assertEqual(result['word_count'], 3)
        self.assertEqual(len(result['sha256']), 64)


if __name__ == '__main__':
    unittest.main()
