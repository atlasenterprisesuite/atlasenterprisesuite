import hashlib
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
import semantic_stems as s


def wav(p, frames=4410, value=1000):
    import struct
    with wave.open(str(p), 'wb') as w:
        w.setparams((2, 2, 44100, 0, 'NONE', 'not compressed'))
        w.writeframes(struct.pack('<hh', value, value) * frames)


class SemanticStemsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / 'weights'
        self.repo.mkdir()
        self.weight = self.repo / '1234abcd-12345678.th'
        self.weight.write_bytes(b'synthetic weight placeholder; never execute')
        self.source = self.root / 'source.wav'
        wav(self.source)
        self.manifest = self.root / 'model.json'
        self.config = dict(engine='demucs', runtime_version='4.0.1', signature='1234abcd',
                           weight_file=self.weight.name, sha256=hashlib.sha256(self.weight.read_bytes()).hexdigest(),
                           license='MIT', source='https://example.org/authorized-model', owner_approved=True)
        self.save()
        self.out = self.root / 'result'

    def save(self):
        self.manifest.write_text(json.dumps(self.config), encoding='utf-8')

    def test_unapproved_model_rejected_before_runtime(self):
        self.config['owner_approved'] = False
        self.save()
        with patch.object(s, 'runtime_version') as version:
            with self.assertRaisesRegex(ValueError, 'model_not_approved'):
                s.separate(self.source, self.repo, self.manifest, self.out)
            version.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_hash_mismatch(self):
        self.weight.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'model_hash_mismatch'):
            s.separate(self.source, self.repo, self.manifest, self.out)
        self.assertFalse(self.out.exists())

    def test_unapproved_extra_weight_rejected(self):
        (self.repo / 'extra.th').write_bytes(b'extra')
        with self.assertRaisesRegex(ValueError, 'model_repo_not_isolated'):
            s.separate(self.source, self.repo, self.manifest, self.out)

    def test_missing_runtime_is_blocked(self):
        with patch.object(s, 'runtime_version', side_effect=ValueError('demucs_runtime_unavailable')):
            with self.assertRaisesRegex(ValueError, 'demucs_runtime_unavailable'):
                s.separate(self.source, self.repo, self.manifest, self.out)
        self.assertFalse(self.out.exists())

    def test_local_command_contract_and_validated_output_fixture(self):
        def synthetic_runner(args, **kwargs):
            self.assertEqual(args[:3], [s.sys.executable, '-m', 'demucs'])
            self.assertIn('--repo', args)
            self.assertEqual(args[args.index('--repo')+1], str(self.repo))
            self.assertEqual(args[args.index('--two-stems')+1], 'vocals')
            self.assertEqual(args[args.index('--device')+1], 'cpu')
            self.assertFalse(kwargs['shell'])
            dest = Path(args[args.index('--out')+1]) / self.config['signature'] / 'input'
            dest.mkdir(parents=True)
            wav(dest / 'vocals.wav')
            wav(dest / 'no_vocals.wav', value=500)
        with patch.object(s, 'runtime_version', return_value='4.0.1'), patch.object(s.subprocess, 'run', side_effect=synthetic_runner):
            receipt = s.separate(self.source, self.repo, self.manifest, self.out)
        self.assertEqual(receipt['status'], 'outputs_unreviewed')
        self.assertEqual(receipt['mode'], 'all_vocals_vs_accompaniment')
        self.assertEqual(receipt['files']['vocals.wav']['frames'], 4410)
        self.assertEqual(receipt['files']['no_vocals.wav']['sha256'], s.sha256(self.out / 'no_vocals.wav'))
        self.assertTrue((self.out / 'evidence.json').is_file())

    def test_missing_or_wrong_duration_output_not_published(self):
        def bad_runner(args, **kwargs):
            dest = Path(args[args.index('--out')+1]) / self.config['signature'] / 'input'
            dest.mkdir(parents=True)
            wav(dest / 'vocals.wav', frames=1)
            wav(dest / 'no_vocals.wav')
        with patch.object(s, 'runtime_version', return_value='4.0.1'), patch.object(s.subprocess, 'run', side_effect=bad_runner):
            with self.assertRaisesRegex(ValueError, 'stem_duration_mismatch'):
                s.separate(self.source,self.repo,self.manifest,self.out)
        self.assertFalse(self.out.exists())

    def test_runtime_failure_not_published(self):
        with patch.object(s, 'runtime_version', return_value='4.0.1'), patch.object(s.subprocess, 'run', side_effect=s.subprocess.TimeoutExpired('demucs', 1)):
            with self.assertRaisesRegex(ValueError, 'separation_failed'):
                s.separate(self.source,self.repo,self.manifest,self.out)
        self.assertFalse(self.out.exists())

    def test_existing_output_not_overwritten(self):
        self.out.mkdir()
        with self.assertRaisesRegex(ValueError, 'output_exists'):
            s.separate(self.source,self.repo,self.manifest,self.out)

    def test_license_unknown_rejected_before_runtime(self):
        self.config['license'] = 'Unknown'
        self.save()
        with patch.object(s, 'runtime_version') as version:
            with self.assertRaisesRegex(ValueError, 'model_provenance_or_license_unapproved'):
                s.separate(self.source, self.repo, self.manifest, self.out)
            version.assert_not_called()

    def test_unapproved_runtime_version_rejected(self):
        with patch.object(s, 'runtime_version', return_value='9.0.0'):
            with self.assertRaisesRegex(ValueError, 'runtime_version_mismatch'):
                s.separate(self.source, self.repo, self.manifest, self.out)
        self.assertFalse(self.out.exists())
