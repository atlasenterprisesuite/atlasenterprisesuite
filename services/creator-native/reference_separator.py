"""Opt-in local reference-conditioned spectral source separation, not pretrained vocal recognition."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import wave

from semantic_stems import validate_wav, sha256

FFT_SIZE=2048
HOP=512
TEMPLATES=16
ITERATIONS=40
RATE=44100
MAX_MIX_SECONDS=30
MAX_REFERENCE_SECONDS=10
EPS=1e-12


def require_numpy():
    try:
        import numpy as np
        return np
    except ImportError as exc:
        raise ValueError('numpy_runtime_unavailable') from exc


def read_pcm(path,limit):
    np=require_numpy()
    info=validate_wav(path)
    if not FFT_SIZE <= info['frames'] <= RATE*limit:
        raise ValueError('reference_separator_duration_limit')
    with wave.open(str(path),'rb') as f:
        raw=f.readframes(info['frames'])
    pcm=np.frombuffer(raw,dtype='<i2').reshape(-1,2).astype(np.int32)
    if sha256(path)!=info['sha256']:
        raise ValueError('source_changed')
    return pcm,info


def spectra(signal):
    np=require_numpy()
    n=signal.shape[0]
    padded=np.pad(signal,((FFT_SIZE//2,FFT_SIZE//2+HOP),(0,0)))
    frames=np.lib.stride_tricks.sliding_window_view(padded,FFT_SIZE,axis=0)[::HOP]
    win=np.hanning(FFT_SIZE)
    return np.fft.rfft(frames*win,axis=-1),win,n


def magnitude(spec):
    np=require_numpy()
    return np.sqrt(np.mean(np.abs(spec)**2,axis=1)).T


def build_dictionary(pcm):
    np=require_numpy()
    spec,_,_=spectra(pcm.astype(np.float64)/32768)
    mags=magnitude(spec)
    norms=np.linalg.norm(mags,axis=0)
    useful=np.flatnonzero(norms>max(EPS,float(norms.max())*0.08))
    if not useful.size:
        raise ValueError('silent_reference')
    selected=useful[np.linspace(0,len(useful)-1,min(TEMPLATES,len(useful)),dtype=int)]
    return np.ascontiguousarray(mags[:,selected]/norms[selected])


def infer(mixture,voice_dictionary,accompaniment_dictionary):
    np=require_numpy()
    spec,win,n=spectra(mixture.astype(np.float64)/32768)
    mag=magnitude(spec)
    w=np.concatenate((voice_dictionary,accompaniment_dictionary),axis=1)
    # Nonnegative activations with fixed source-labelled learned spectral prototypes.
    numerator=w.T@mag
    gram=w.T@w
    h=np.maximum(numerator,EPS)
    for _ in range(ITERATIONS):
        h*=numerator/np.maximum(gram@h,EPS)
    k=voice_dictionary.shape[1]
    vocal=voice_dictionary@h[:k]
    accompaniment=accompaniment_dictionary@h[k:]
    mask=np.divide(vocal**2,vocal**2+accompaniment**2,
                   out=np.zeros_like(vocal),where=(vocal**2+accompaniment**2)>EPS)
    estimated=np.fft.irfft(spec*mask.T[:,None,:],n=FFT_SIZE,axis=-1)
    length=(estimated.shape[0]-1)*HOP+FFT_SIZE
    output=np.zeros((length,2))
    norm=np.zeros(length)
    for index,frame in enumerate(estimated):
        pos=index*HOP
        output[pos:pos+FFT_SIZE]+=frame.T*win[:,None]
        norm[pos:pos+FFT_SIZE]+=win**2
    output=np.divide(output,norm[:,None],out=np.zeros_like(output),where=norm[:,None]>EPS)
    vocal_pcm=np.rint(output[FFT_SIZE//2:FFT_SIZE//2+n]*32768)
    if not np.isfinite(vocal_pcm).all():
        raise ValueError('reference_estimate_nonfinite')
    vocals=vocal_pcm.astype(np.int32)
    residual=mixture-vocals
    if any(np.min(a)<-32768 or np.max(a)>32767 for a in (vocals,residual)):
        raise ValueError('reference_estimate_clipping')
    return vocals,residual


def write_pcm(path,pcm):
    with wave.open(str(path),'wb') as f:
        f.setparams((2,2,RATE,0,'NONE','not compressed'))
        f.writeframes(pcm.astype('<i2').tobytes())


def separate_reference(mix:Path,voice_sample:Path,accompaniment_sample:Path,output:Path)->dict:
    """Requires operator-authorized independent isolated examples; output needs listening review."""
    np=require_numpy()
    mix,voice_sample,accompaniment_sample,output=map(Path,(mix,voice_sample,accompaniment_sample,output))
    if output.exists() or output.is_symlink():
        raise ValueError('output_exists')
    if not output.parent.is_dir():
        raise ValueError('output_parent_missing')
    mixture,mix_info=read_pcm(mix,MAX_MIX_SECONDS)
    voice,v_info=read_pcm(voice_sample,MAX_REFERENCE_SECONDS)
    accomp,a_info=read_pcm(accompaniment_sample,MAX_REFERENCE_SECONDS)
    if v_info['sha256']==a_info['sha256'] or mix_info['sha256'] in (v_info['sha256'],a_info['sha256']):
        raise ValueError('reference_not_distinct')
    if not np.any(mixture):
        raise ValueError('silent_mixture')
    vd,ad=build_dictionary(voice),build_dictionary(accomp)
    model=hashlib.sha256()
    model.update(f'v1:{FFT_SIZE}:{HOP}:{ITERATIONS}:{vd.shape}:{ad.shape}'.encode())
    for dictionary in (vd,ad):
        model.update(dictionary.astype('<f8').tobytes())
    vocals,residual=infer(mixture,vd,ad)
    with tempfile.TemporaryDirectory(prefix='.atlas-reference-stems-',dir=output.parent) as temp:
        staged=Path(temp)
        files={}
        for name,pcm in [('vocals.wav',vocals),('no_vocals.wav',residual)]:
            write_pcm(staged/name,pcm)
            files[name]=validate_wav(staged/name)
        receipt={'status':'outputs_unreviewed','engine':'reference_spectral_dictionary_v1',
                 'runtime':f'numpy {np.__version__}','model_sha256':model.hexdigest(),
                 'training':{'vocal_reference':v_info,'accompaniment_reference':a_info},
                 'input':mix_info,'files':files,
                 'limitations':'Reference-conditioned spectral approximation; not general neural separation, not vocal identity or lead-only recognition.'}
        (staged/'evidence.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
        output.mkdir()
        try:
            for item in staged.iterdir():
                item.rename(output/item.name)
        except Exception:
            shutil.rmtree(output)
            raise
    return receipt


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mix',type=Path)
    parser.add_argument('voice_reference',type=Path)
    parser.add_argument('accompaniment_reference',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--authorized-audio',action='store_true')
    args=parser.parse_args()
    if not args.authorized_audio:
        parser.error('Explicit authorization for all three audio files is required.')
    try:
        print(json.dumps(separate_reference(args.mix,args.voice_reference,args.accompaniment_reference,args.output),indent=2))
        return 0
    except (ValueError,OSError) as exc:
        print(json.dumps({'status':'blocked','error':str(exc)}),file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main())
