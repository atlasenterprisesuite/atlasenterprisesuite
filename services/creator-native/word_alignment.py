"""Offline word-timing evidence for the cinematic compositor.

The validator binds timestamps to an exact staged voice asset and approved script.
Valid evidence is not a human pronunciation/quality attestation. The optional
local recognizer requires a pre-provisioned model; never downloads a model or
uses a remote API. An unavailable/uncertain recognizer is a hard failure.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import unicodedata
from typing import Any

MAX_ALIGNMENT_BYTES = 1_000_000
MAX_WORDS = 3000
MIN_CONFIDENCE = 0.70
_WORD = re.compile(r"[^\W_]+(?:['’\-][^\W_]+)*", re.UNICODE)


def file_sha256(path: Path) -> str:
    with path.open('rb') as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def script_words(script: Any) -> list[str]:
    if not isinstance(script, str) or len(script) > 50_000:
        raise ValueError('alignment_invalid_script')
    tokens = _WORD.findall(unicodedata.normalize('NFC', script))
    if not tokens or len(tokens) > MAX_WORDS or any(len(t) > 80 for t in tokens):
        raise ValueError('alignment_invalid_script')
    return tokens


def normalized(text: str) -> str:
    return unicodedata.normalize('NFC', text).casefold()


def voice_duration_ms(voice: Path) -> int:
    ffprobe = shutil.which('ffprobe')
    if not ffprobe:
        raise RuntimeError('ffprobe_not_available')
    raw = subprocess.check_output(
        [ffprobe, '-v', 'error', '-select_streams', 'a:0',
         '-show_entries', 'stream=duration', '-of', 'json', str(voice)],
        text=True, timeout=20,
    )
    rows = json.loads(raw).get('streams', [])
    try:
        duration = float(rows[0]['duration'])
    except (IndexError, KeyError, ValueError, TypeError) as exc:
        raise ValueError('alignment_unverified_voice_duration') from exc
    if not math.isfinite(duration) or not 0 < duration <= 180:
        raise ValueError('alignment_invalid_voice_duration')
    return math.floor(duration * 1000)


def validate_document(doc: Any, voice: Path, script: Any, total_ms: int) -> list[dict]:
    approved = script_words(script)
    if not isinstance(doc, dict) or type(doc.get('schema_version')) is not int or doc['schema_version'] != 1:
        raise ValueError('alignment_invalid_schema')
    if doc.get('audio_sha256') != file_sha256(voice):
        raise ValueError('alignment_audio_hash_mismatch')
    limit = min(total_ms, voice_duration_ms(voice))
    rows = doc.get('words')
    if not isinstance(rows, list) or len(rows) != len(approved):
        raise ValueError('alignment_transcript_mismatch')
    cues: list[dict] = []
    previous_end = 0
    for row, expected in zip(rows, approved):
        if not isinstance(row, dict) or not isinstance(row.get('text'), str):
            raise ValueError('alignment_invalid_word')
        # Allow recognizer punctuation, but not multiple tokens or markup in output.
        recognized = script_words(row['text'])
        if len(recognized) != 1 or normalized(recognized[0]) != normalized(expected):
            raise ValueError('alignment_transcript_mismatch')
        start, end = row.get('start_ms'), row.get('end_ms')
        confidence = row.get('confidence')
        if (type(start) is not int or type(end) is not int or
                not previous_end <= start < end <= limit):
            raise ValueError('alignment_invalid_interval')
        if (type(confidence) not in (int, float) or not math.isfinite(confidence)
                or not MIN_CONFIDENCE <= confidence <= 1):
            raise ValueError('alignment_low_or_invalid_confidence')
        cues.append({'text': expected, 'start_ms': start, 'end_ms': end,
                     'confidence': float(confidence)})
        previous_end = end
    return cues


def read_word_alignment(path: Path, voice: Path, script: Any, total_ms: int) -> list[dict]:
    with path.open('rb') as source:
        raw = source.read(MAX_ALIGNMENT_BYTES + 1)
    if not raw or len(raw) > MAX_ALIGNMENT_BYTES:
        raise ValueError('alignment_invalid_size')
    try:
        doc = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeError) as exc:
        raise ValueError('alignment_invalid_json') from exc
    return validate_document(doc, voice, script, total_ms)


def _timestamp(ms: int) -> str:
    h, remaining = divmod(ms, 3_600_000)
    m, remaining = divmod(remaining, 60_000)
    s, millis = divmod(remaining, 1000)
    return f'{h:02}:{m:02}:{s:02},{millis:03}'


def write_word_srt(cues: list[dict], path: Path) -> None:
    path.write_text('\n'.join(
        f"{i}\n{_timestamp(cue['start_ms'])} --> {_timestamp(cue['end_ms'])}\n{cue['text']}\n"
        for i, cue in enumerate(cues, 1)
    ), encoding='utf-8')


def recognize_local(voice: Path, script: str, model_dir: Path, language: str = 'es') -> dict:
    """Trusted offline operator only; model_dir must be an installed local model."""
    approved = script_words(script)
    duration = voice_duration_ms(voice)
    if not model_dir.is_dir() or not (model_dir / 'model.bin').is_file():
        raise RuntimeError('alignment_local_model_unavailable')
    if language not in {'es', 'en'}:
        raise ValueError('alignment_unsupported_language')
    try:
        import numpy as np
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError('alignment_local_recognizer_unavailable') from exc
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise RuntimeError('ffmpeg_not_available')
    digest = file_sha256(voice)
    raw = subprocess.check_output(
        [ffmpeg, '-nostdin', '-v', 'error', '-i', str(voice),
         '-map', '0:a:0', '-ar', '16000', '-ac', '1', '-f', 'f32le', 'pipe:1'],
        timeout=60,
    )
    if not raw or len(raw) > 180 * 16000 * 4:
        raise ValueError('alignment_invalid_decoded_audio')
    model = WhisperModel(str(model_dir.resolve()), device='cpu',
                         compute_type='int8', local_files_only=True, cpu_threads=4)
    # Brief context silence reduces first-word clipping on short utterances.
    # Remove the exact padding from recognizer timestamps before validating.
    pad_samples = 4000
    pad_ms = 250
    audio = np.pad(np.frombuffer(raw, dtype='<f4'), (pad_samples, pad_samples))
    segments, _info = model.transcribe(audio,
        language=language, word_timestamps=True, condition_on_previous_text=False)
    rows = []
    try:
        for segment in segments:
            if not segment.words:
                raise ValueError('alignment_missing_recognizer_words')
            for word in segment.words:
                rows.append({'text': word.word.strip(),
                             'start_ms': max(0, round(word.start * 1000) - pad_ms),
                             'end_ms': min(duration, round(word.end * 1000) - pad_ms),
                             'confidence': float(word.probability)})
                if len(rows) > len(approved):
                    raise ValueError('alignment_transcript_mismatch')
    except Exception as exc:
        raise RuntimeError('alignment_recognition_failed') from exc
    doc = {'schema_version': 1, 'audio_sha256': digest, 'words': rows}
    validate_document(doc, voice, script, duration)
    return doc
