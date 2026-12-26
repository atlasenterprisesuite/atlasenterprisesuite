"""Opt-in offline neural voice. No model download, provider API or voice clone."""
from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import wave

from word_alignment import file_sha256, script_words


def synthesize_local_voice(script: str, model: Path, config: Path, output: Path,
                           *, model_sha256: str, config_sha256: str,
                           length_scale: float = 1.08) -> dict:
    # Whole-script synthesis preserves model prosody better than forced per-word speech;
    # this is not an objective naturalness guarantee.
    script_words(script)
    if not isinstance(length_scale, (int, float)) or isinstance(length_scale, bool) or not .85 <= length_scale <= 1.25:
        raise ValueError('voice_invalid_length_scale')
    for path, digest in ((model, model_sha256), (config, config_sha256)):
        if not path.is_file() or path.is_symlink():
            raise RuntimeError('voice_local_model_unavailable')
        if file_sha256(path) != digest:
            raise ValueError('voice_model_digest_mismatch')
    if model.suffix != '.onnx' or config.suffix != '.json':
        raise ValueError('voice_invalid_model_files')
    if output.suffix.lower() != '.wav' or output.exists() or output.is_symlink():
        raise ValueError('voice_unsafe_output')
    try:
        from piper_tts import PiperVoice, SynthesisConfig
    except ImportError as exc:
        raise RuntimeError('voice_local_runtime_unavailable') from exc
    engine = PiperVoice.load(str(model.resolve()), config_path=str(config.resolve()), use_cuda=False)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='atlas-voice-', dir=output.parent) as tmp:
        wav = Path(tmp) / 'voice.wav'
        with wave.open(str(wav), 'wb') as handle:
            engine.synthesize_wav(script, handle, SynthesisConfig(
                length_scale=length_scale, noise_scale=.55, noise_w_scale=.65,
                sentence_silence=.12,
            ))
        with wave.open(str(wav), 'rb') as handle:
            rate, samples = handle.getframerate(), handle.getnframes()
            duration = samples / rate if rate else 0
            if not math.isfinite(duration) or not .1 <= duration <= 180 or handle.getnchannels() != 1:
                raise RuntimeError('voice_invalid_audio')
        digest = file_sha256(wav)
        # Fail if the trusted operator's destination already exists.
        os.link(wav, output)
    return {'audio_sha256': digest, 'model_sha256': model_sha256,
            'config_sha256': config_sha256, 'duration_seconds': duration,
            'sample_rate': rate, 'engine': 'piper-local-cpu', 'human_approved': False}
