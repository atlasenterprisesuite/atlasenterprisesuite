"""Opt-in local Demucs adapter. No service route, model installer, provider, or network fallback."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path
from urllib.parse import urlparse

MAX_SECONDS = 300
SAMPLE_RATE = 44100
MAX_WEIGHT_BYTES = 1024 * 1024 * 1024
TIMEOUT_SECONDS = 1800
ALLOWED_LICENSES = {'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0'}


def sha256(path: Path) -> str:
    with path.open('rb') as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
        return digest.hexdigest()


def runtime_version() -> str:
    try:
        for package in ('torch', 'torchaudio'):
            importlib.metadata.version(package)
        return importlib.metadata.version('demucs')
    except importlib.metadata.PackageNotFoundError as exc:
        raise ValueError('demucs_runtime_unavailable') from exc


def model_config(repo: Path, manifest: Path) -> dict:
    if not manifest.is_file() or manifest.stat().st_size > 16384:
        raise ValueError('invalid_model_manifest')
    try:
        config = json.loads(manifest.read_text(encoding='utf-8'))
    except (ValueError, OSError) as exc:
        raise ValueError('invalid_model_manifest') from exc
    if not isinstance(config, dict) or config.get('engine') != 'demucs' or config.get('owner_approved') is not True:
        raise ValueError('model_not_approved')
    source = config.get('source')
    license_id = config.get('license')
    if not isinstance(source, str) or urlparse(source).scheme != 'https' or not urlparse(source).hostname or not isinstance(license_id, str) or license_id not in ALLOWED_LICENSES:
        raise ValueError('model_provenance_or_license_unapproved')
    sig = config.get('signature')
    filename = config.get('weight_file')
    checksum = config.get('sha256')
    if not isinstance(sig, str) or not re.fullmatch(r'[0-9a-f]{8}', sig) or not isinstance(filename, str) or not re.fullmatch(sig + r'-[0-9a-f]{8}\.th', filename) or not isinstance(checksum, str) or not re.fullmatch(r'[0-9a-f]{64}', checksum):
        raise ValueError('invalid_model_manifest')
    if not isinstance(config.get('runtime_version'), str) or not re.fullmatch(r'\d+\.\d+\.\d+', config['runtime_version']):
        raise ValueError('invalid_runtime_version')
    if not repo.is_dir() or repo.is_symlink():
        raise ValueError('model_repo_unavailable')
    entries = list(repo.iterdir())
    weight = repo / filename
    if len(entries) != 1 or entries[0] != weight or weight.is_symlink() or not weight.is_file():
        raise ValueError('model_repo_not_isolated')
    if not 0 < weight.stat().st_size <= MAX_WEIGHT_BYTES:
        raise ValueError('model_size_invalid')
    if sha256(weight) != checksum:
        raise ValueError('model_hash_mismatch')
    return config


def validate_wav(path: Path) -> dict:
    if not path.is_file() or path.is_symlink() or path.stat().st_size > SAMPLE_RATE * MAX_SECONDS * 4 + 65536:
        raise ValueError('wav_file_invalid')
    try:
        with wave.open(str(path), 'rb') as w:
            frames = w.getnframes()
            if w.getparams()[:3] != (2, 2, SAMPLE_RATE) or not 0 < frames <= SAMPLE_RATE * MAX_SECONDS:
                raise ValueError('wav_format_or_duration_invalid')
            count = 0
            while count < frames:
                expected = min(65536, frames - count)
                data = w.readframes(expected)
                if len(data) != expected * 4:
                    raise ValueError('wav_truncated')
                count += expected
    except (wave.Error, EOFError) as exc:
        raise ValueError('wav_format_invalid') from exc
    return {'frames': frames, 'sample_rate': SAMPLE_RATE, 'channels': 2, 'sha256': sha256(path)}


def separate(source: Path, repo: Path, manifest: Path, output: Path) -> dict:
    """Local operator invocation only, trusted licensed checkpoint and offline environment required.
    All vocals are separated together. No claim of lead-only or acoustic quality.
    """
    source, repo, manifest, output = map(Path, (source, repo, manifest, output))
    if output.exists() or output.is_symlink():
        raise ValueError('output_exists')
    if not output.parent.is_dir():
        raise ValueError('output_parent_missing')
    config = model_config(repo, manifest)
    version = runtime_version()
    if version != config['runtime_version']:
        raise ValueError('runtime_version_mismatch')
    info = validate_wav(source)
    with tempfile.TemporaryDirectory(prefix='.atlas-stem-', dir=output.parent) as temp:
        work = Path(temp).resolve()
        staged = work / 'validated'
        staged.mkdir()
        copied = work / 'input.wav'
        shutil.copyfile(source, copied)
        if sha256(copied) != info['sha256']:
            raise ValueError('source_changed')
        # Demucs local repo mode prevents the default model download path.
        # OS-level offline isolation is an operator prerequisite, not provided by this function.
        args = [sys.executable, '-m', 'demucs', '--repo', str(repo.resolve()), '-n', config['signature'],
                '--device', 'cpu', '--jobs', '0', '--shifts', '0', '--two-stems', 'vocals',
                '--clip-mode', 'clamp', '--out', str(work / 'raw'), str(copied)]
        try:
            subprocess.run(args, cwd=work, shell=False, check=True, timeout=TIMEOUT_SECONDS,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (subprocess.SubprocessError, OSError) as exc:
            raise ValueError('separation_failed') from exc
        raw = work / 'raw' / config['signature'] / 'input'
        files = {}
        for name in ('vocals.wav', 'no_vocals.wav'):
            src = raw / name
            meta = validate_wav(src)
            if meta['frames'] != info['frames']:
                raise ValueError('stem_duration_mismatch')
            shutil.copyfile(src, staged / name)
            if sha256(staged / name) != meta['sha256']:
                raise ValueError('stem_changed')
            files[name] = meta
        # Re-check checkpoint identity; this is not a sandbox for hostile model files.
        if sha256(repo / config['weight_file']) != config['sha256']:
            raise ValueError('model_changed')
        receipt = {'status': 'outputs_unreviewed', 'engine': 'demucs', 'runtime_version': version,
                   'mode': 'all_vocals_vs_accompaniment', 'model_sha256': config['sha256'],
                   'model_license': config['license'], 'model_source': config['source'],
                   'input': info, 'files': files}
        (staged / 'evidence.json').write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')
        # Exclusive directory creation: never replace a pre-existing destination.
        output.mkdir()
        try:
            for item in staged.iterdir():
                item.rename(output / item.name)
        except Exception:
            shutil.rmtree(output)
            raise
        return receipt


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--repo', required=True, type=Path)
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--authorized-audio', action='store_true')
    parser.add_argument('--offline-environment', action='store_true')
    args = parser.parse_args()
    if not args.authorized_audio or not args.offline_environment:
        parser.error('Explicit audio authorization and offline environment required.')
    try:
        result = separate(args.input, args.repo, args.manifest, args.output)
    except (ValueError, OSError) as exc:
        print(json.dumps({'status': 'blocked', 'error': str(exc)}), file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
