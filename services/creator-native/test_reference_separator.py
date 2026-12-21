import math
import tempfile
import unittest
from pathlib import Path
import wave
import importlib.util

HAS_NUMPY = importlib.util.find_spec('numpy') is not None
if HAS_NUMPY:
    import numpy as np
    from reference_separator import separate_reference, build_dictionary
    from stem_quality import evaluate

@unittest.skipUnless(HAS_NUMPY, 'optional NumPy inference runtime unavailable')
class ReferenceSeparatorTests(unittest.TestCase):
    RATE = 44100

    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)

    def wav(self,name,samples):
        path=self.root/(name+'.wav')
        with wave.open(str(path),'wb') as w:
            w.setparams((2,2,self.RATE,0,'NONE','not compressed'))
            w.writeframes(np.column_stack([samples,samples]).astype('<i2').tobytes())
        return path

    def sources(self,seconds,phase):
        t=np.arange(round(seconds*self.RATE))/self.RATE
        env=0.65+0.25*np.sin(2*np.pi*2*t+phase)
        voice=env*(5000*np.sin(2*np.pi*220*t+phase)+2600*np.sin(2*np.pi*660*t+phase)+1300*np.sin(2*np.pi*1100*t+phase))
        accomp=(0.75+0.15*np.sin(2*np.pi*t+phase))*(4700*np.sin(2*np.pi*330*t+phase)+1800*np.sin(2*np.pi*1320*t+phase)+1400*np.sin(2*np.pi*660*t+2*phase))
        return np.rint(voice).astype(np.int16),np.rint(accomp).astype(np.int16)

    def test_heldout_mono_position_sources_pass_quality_gate(self):
        v,a=self.sources(0.6,0.2)
        vr,ar=self.wav('training-v',v),self.wav('training-a',a)
        held_v,held_a=self.sources(1,1.4) # independent duration, phase and envelopes
        mix=self.wav('mix',held_v+held_a)
        truth_v,truth_a=self.wav('truth-v',held_v),self.wav('truth-a',held_a)
        out=self.root/'out'
        receipt=separate_reference(mix,vr,ar,out)
        self.assertEqual(receipt['status'],'outputs_unreviewed')
        self.assertEqual(receipt['engine'],'reference_spectral_dictionary_v1')
        self.assertEqual(len(receipt['model_sha256']),64)
        result=evaluate(mix,truth_v,truth_a,out/'vocals.wav',out/'no_vocals.wav')
        self.assertEqual(result['status'],'reference_gate_pass',result)
        self.assertGreater(result['voice']['improvement_db'],3)
        self.assertGreater(result['accompaniment']['improvement_db'],3)
        self.assertEqual(result['reconstruction_error_db'],-100)

    def test_reproducible_model_and_outputs(self):
        v,a=self.sources(0.25,0.2)
        vr,ar=self.wav('v',v),self.wav('a',a)
        m,n=self.sources(0.25,1.4)
        mix=self.wav('mix',m+n)
        first=separate_reference(mix,vr,ar,self.root/'one')
        second=separate_reference(mix,vr,ar,self.root/'two')
        self.assertEqual(first['model_sha256'],second['model_sha256'])
        self.assertEqual(first['files'],second['files'])

    def test_silent_reference_rejected(self):
        v,a=self.sources(0.25,0.2)
        with self.assertRaisesRegex(ValueError,'silent_reference'):
            separate_reference(self.wav('mix',v+a),self.wav('silent',np.zeros_like(v)),self.wav('a',a),self.root/'out')
        self.assertFalse((self.root/'out').exists())

    def test_identical_reference_rejected(self):
        v,a=self.sources(0.25,0.2)
        ref=self.wav('same',v)
        with self.assertRaisesRegex(ValueError,'reference_not_distinct'):
            separate_reference(self.wav('mix',v+a),ref,ref,self.root/'out')

    def test_existing_output_rejected(self):
        v,a=self.sources(0.25,0.2)
        out=self.root/'out';out.mkdir()
        with self.assertRaisesRegex(ValueError,'output_exists'):
            separate_reference(self.wav('mix',v+a),self.wav('v',v),self.wav('a',a),out)

    def test_silent_mixture_rejected(self):
        v,a=self.sources(0.25,0.2)
        with self.assertRaisesRegex(ValueError,'silent_mixture'):
            separate_reference(self.wav('mix',np.zeros_like(v)),self.wav('v',v),self.wav('a',a),self.root/'out')

    def test_wrong_reference_labels_fail_independent_quality_gate(self):
        v,a=self.sources(0.6,0.2)
        vr,ar=self.wav('training-v',v),self.wav('training-a',a)
        held_v,held_a=self.sources(1,1.4)
        mix=self.wav('mix',held_v+held_a)
        truth_v,truth_a=self.wav('truth-v',held_v),self.wav('truth-a',held_a)
        out=self.root/'out'
        separate_reference(mix,ar,vr,out)
        result=evaluate(mix,truth_v,truth_a,out/'vocals.wav',out/'no_vocals.wav')
        self.assertEqual(result['status'],'reference_gate_fail')
