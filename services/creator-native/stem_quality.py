"""Reference-audio quality gate for local stem separation; not a model or song-quality certificate."""
from __future__ import annotations
import argparse
from array import array
from contextlib import ExitStack
import json
import math
from pathlib import Path
import sys
import wave

from semantic_stems import validate_wav

# Initial engineering thresholds for known, time-aligned reference mixtures.
MAX_REFERENCE_SECONDS = 30
MIN_IMPROVEMENT_DB = 3.0
MAX_RECONSTRUCTION_ERROR_DB = -20.0
MAX_REFERENCE_ERROR_DB = -60.0
LABELS = ('mixture', 'voice_reference', 'accompaniment_reference', 'voice_estimate', 'accompaniment_estimate')


def db_ratio(numerator: float, denominator: float) -> float:
    if numerator <= 0:
        return -100.0
    if denominator <= 0:
        return 100.0
    return max(-100.0, min(100.0, 10 * (math.log10(numerator) - math.log10(denominator))))


def si_sdr(reference_power: int, estimate_power: int, dot: int) -> float:
    """Uncentered projection-based SI-SDR, clipped to a finite reporting range."""
    if reference_power <= 0:
        raise ValueError('silent_reference')
    if estimate_power <= 0:
        return -100.0
    projected = (dot * dot) / reference_power
    return db_ratio(projected, max(0.0, estimate_power-projected))


def evaluate(mix: Path, voice_ref: Path, accompaniment_ref: Path, voice_est: Path, accompaniment_est: Path) -> dict:
    paths = tuple(map(Path,(mix,voice_ref,accompaniment_ref,voice_est,accompaniment_est)))
    inputs = {label: validate_wav(path) for label,path in zip(LABELS,paths)}
    frames = inputs['mixture']['frames']
    if any(info['frames'] != frames for info in inputs.values()):
        raise ValueError('reference_duration_mismatch')
    if frames > MAX_REFERENCE_SECONDS * inputs['mixture']['sample_rate']:
        raise ValueError('reference_duration_limit')
    energy = [0]*5
    v_mix = a_mix = v_est = a_est = 0
    reference_error = output_error = 0
    with ExitStack() as stack:
        sources = [stack.enter_context(wave.open(str(path),'rb')) for path in paths]
        remaining = frames
        while remaining:
            chunk = min(remaining,16384)
            values = []
            for file in sources:
                pcm = array('h')
                pcm.frombytes(file.readframes(chunk))
                if sys.byteorder != 'little':
                    pcm.byteswap()
                if len(pcm) != chunk*2:
                    raise ValueError('reference_truncated')
                values.append(pcm)
            for m,v,a,p,q in zip(*values):
                energy[0]+=m*m
                energy[1]+=v*v
                energy[2]+=a*a
                energy[3]+=p*p
                energy[4]+=q*q
                v_mix+=v*m
                a_mix+=a*m
                v_est+=v*p
                a_est+=a*q
                reference_error+=(m-v-a)**2
                output_error+=(m-p-q)**2
            remaining-=chunk
    if min(energy[:3]) <= 0:
        raise ValueError('silent_reference')
    if db_ratio(reference_error,energy[0]) > MAX_REFERENCE_ERROR_DB:
        raise ValueError('reference_mix_mismatch')
    # Reconfirm the hashes after reading: no evidence emitted for mutable input.
    from semantic_stems import sha256
    if any(sha256(path) != inputs[label]['sha256'] for label,path in zip(LABELS,paths)):
        raise ValueError('reference_changed')
    def score(ref,est,baseline_dot,estimate_dot):
        baseline=si_sdr(energy[ref],energy[0],baseline_dot)
        separated=si_sdr(energy[ref],energy[est],estimate_dot)
        return {'baseline_si_sdr_db': baseline, 'estimate_si_sdr_db': separated,
                'improvement_db': separated-baseline, 'estimate_silent': energy[est]==0}
    voice = score(1,3,v_mix,v_est)
    accompaniment = score(2,4,a_mix,a_est)
    reconstruction = db_ratio(output_error,energy[0])
    passed = all(not item['estimate_silent'] and item['improvement_db']>=MIN_IMPROVEMENT_DB
                 for item in (voice,accompaniment)) and reconstruction<=MAX_RECONSTRUCTION_ERROR_DB
    return {'status':'reference_gate_pass' if passed else 'reference_gate_fail',
            'scope':'known_reference_fixture_only', 'inputs':inputs, 'voice':voice,
            'accompaniment':accompaniment, 'reference_error_db':db_ratio(reference_error,energy[0]),
            'reconstruction_error_db':reconstruction,
            'thresholds':{'min_improvement_db':MIN_IMPROVEMENT_DB,'max_reconstruction_error_db':MAX_RECONSTRUCTION_ERROR_DB},
            'limitations':'SI-SDR and reconstruction do not verify lead-only removal, perceptual quality, model execution or song-wide accuracy. Values are capped at +/-100 dB.'}


def main() -> int:
    parser=argparse.ArgumentParser(description=__doc__)
    for name in LABELS:
        parser.add_argument(name,type=Path)
    args=parser.parse_args()
    try:
        result=evaluate(*(getattr(args,name) for name in LABELS))
        print(json.dumps(result,indent=2,allow_nan=False))
        return 0 if result['status']=='reference_gate_pass' else 1
    except (ValueError,OSError) as exc:
        print(json.dumps({'status':'blocked','error':str(exc)}),file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main())
