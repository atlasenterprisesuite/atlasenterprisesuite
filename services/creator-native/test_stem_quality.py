import math
import struct
import tempfile
import unittest
import wave
from pathlib import Path
from stem_quality import evaluate


class StemQualityTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.voice = [round(8000 * math.sin(2 * math.pi * 220 * i / 44100)) for i in range(4410)]
        self.music = [round(6000 * math.sin(2 * math.pi * 330 * i / 44100)) for i in range(4410)]
        self.mix = [v+m for v,m in zip(self.voice,self.music)]
        self.files = [self.write(name, samples) for name,samples in
                      [('mix',self.mix),('voice',self.voice),('music',self.music)]]

    def write(self, name, samples):
        path = self.root / (name+'.wav')
        with wave.open(str(path),'wb') as w:
            w.setparams((2,2,44100,0,'NONE','not compressed'))
            w.writeframes(b''.join(struct.pack('<hh',x,x) for x in samples))
        return path

    def test_exact_sources_pass_with_traceable_hashes(self):
        report = evaluate(*self.files,self.write('est-v',self.voice),self.write('est-m',self.music))
        self.assertEqual(report['status'],'reference_gate_pass')
        self.assertGreater(report['voice']['improvement_db'],10)
        self.assertGreater(report['accompaniment']['improvement_db'],10)
        self.assertEqual(report['reconstruction_error_db'],-100)
        self.assertEqual(len(report['inputs']['voice_estimate']['sha256']),64)

    def test_mixture_copy_is_not_separation(self):
        report=evaluate(*self.files,self.write('est-v',self.mix),self.write('est-m',self.mix))
        self.assertEqual(report['status'],'reference_gate_fail')
        self.assertAlmostEqual(report['voice']['improvement_db'],0,places=6)
        self.assertAlmostEqual(report['accompaniment']['improvement_db'],0,places=6)

    def test_swapped_sources_fail_despite_exact_reconstruction(self):
        report=evaluate(*self.files,self.write('est-v',self.music),self.write('est-m',self.voice))
        self.assertEqual(report['status'],'reference_gate_fail')
        self.assertEqual(report['reconstruction_error_db'],-100)

    def test_silence_estimate_fails(self):
        report=evaluate(*self.files,self.write('est-v',[0]*len(self.voice)),self.write('est-m',self.mix))
        self.assertEqual(report['status'],'reference_gate_fail')
        self.assertEqual(report['voice']['estimate_silent'],True)

    def test_reject_misaligned_input_length(self):
        with self.assertRaisesRegex(ValueError,'reference_duration_mismatch'):
            evaluate(*self.files,self.write('est-v',self.voice[:-1]),self.write('est-m',self.music))

    def test_reject_invalid_reference_mixture(self):
        bad=self.write('bad-mix',self.voice)
        with self.assertRaisesRegex(ValueError,'reference_mix_mismatch'):
            evaluate(bad,self.files[1],self.files[2],self.write('est-v',self.voice),self.write('est-m',self.music))

    def test_reject_silent_ground_truth(self):
        silence=self.write('silent',[0]*len(self.voice))
        with self.assertRaisesRegex(ValueError,'silent_reference'):
            evaluate(self.files[2],silence,self.files[2],silence,self.files[2])
