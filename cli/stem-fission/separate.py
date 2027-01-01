"""Takes a song apart: separate.py WEIGHTS_DIR SONG.wav VOCALS.wav BACKING.wav

Weights that are not in WEIGHTS_DIR yet are downloaded there.
"""
import sys

import torch
from stem_fission import StemSeparator, load_audio, save_wav


def vocals_of(song, rate: int, weights: str):
    separate = lambda **kind: StemSeparator.from_pretrained("v1-Small", stems=["vocals"], weights_dir=weights, **kind).separate(song, rate)["vocals"].cpu()
    # Stem Fission only looks for CUDA itself. On an M5, 16 bits on the Mac's GPU were 7 times as fast as the
    # processor, with a difference of -69 dB.
    if torch.backends.mps.is_available():
        try:
            voice = separate(device="mps", dtype=torch.float16)
            if voice.isfinite().all():
                return voice
        except RuntimeError as e:  # too little memory, most likely
            print(f"The GPU could not be used: {e}", file=sys.stderr)
        torch.mps.empty_cache()
        return separate(device="cpu")
    return separate()


def main(weights: str, source: str, vocals: str, backing: str) -> None:
    song, rate = load_audio(source)
    voice = vocals_of(song, rate, weights)
    save_wav(vocals, voice, rate)
    save_wav(backing, song - voice, rate)  # what is left, so that both together are the song again


if __name__ == "__main__":
    main(*sys.argv[1:])
