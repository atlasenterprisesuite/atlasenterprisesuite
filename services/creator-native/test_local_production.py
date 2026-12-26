"""Local production module contracts; runtime-dependent E2E is separate."""
from pathlib import Path
import tempfile
import unittest

from animated_bridge import render_bridge_clip
from local_voice import synthesize_local_voice
from word_alignment import recognize_local, file_sha256


class LocalProductionTests(unittest.TestCase):
    def test_animation_rejects_invalid_size_frames_and_output(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / 'clip.mp4'
            for kwargs in ({'width': 999, 'height': 999}, {'fps': 60},
                           {'frames': 0}, {'frames': 151}, {'frames': True}):
                with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                    render_bridge_clip(output, **kwargs)
            output.touch()
            with self.assertRaisesRegex(ValueError, 'animation_unsafe_output'):
                render_bridge_clip(output)

    def test_recognizer_rejects_missing_local_model_without_remote_fallback(self):
        import wave
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            voice = base / 'voice.wav'
            with wave.open(str(voice), 'wb') as audio:
                audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                audio.writeframes(b'\0\0' * 16000)
            with self.assertRaisesRegex(RuntimeError, 'alignment_local_model_unavailable'):
                recognize_local(voice, 'Volvamos a conectar.', base / 'absent-model')

    def test_voice_rejects_unavailable_local_model(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            with self.assertRaisesRegex(RuntimeError, 'voice_local_model_unavailable'):
                synthesize_local_voice('Volvamos a conectar.', base/'model.onnx',
                    base/'model.json', base/'voice.wav', model_sha256='0'*64,
                    config_sha256='0'*64)

    def test_voice_rejects_digest_mismatch_and_existing_output(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            model, config, output = base/'model.onnx', base/'model.json', base/'voice.wav'
            model.write_bytes(b'fixture'); config.write_text('{}')
            with self.assertRaisesRegex(ValueError, 'voice_model_digest_mismatch'):
                synthesize_local_voice('Volvamos a conectar.', model, config, output,
                    model_sha256='0'*64, config_sha256=file_sha256(config))
            output.touch()
            with self.assertRaisesRegex(ValueError, 'voice_unsafe_output'):
                synthesize_local_voice('Volvamos a conectar.', model, config, output,
                    model_sha256=file_sha256(model), config_sha256=file_sha256(config))


if __name__ == '__main__':
    unittest.main()
