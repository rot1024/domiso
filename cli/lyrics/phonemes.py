"""Hears the sounds of Japanese in a singing: phonemes.py MODEL_DIR VOCALS.wav OUT.f32 NAMES.json

OUT gets, for every 20 ms, the logarithm of how likely every sound is (float32, little endian), and NAMES the
names of the sounds. The model is downloaded to MODEL_DIR when it is not there yet.
"""
import json
import os
import sys
from math import gcd
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from huggingface_hub import hf_hub_download
from scipy.signal import resample_poly
from transformers import HubertForCTC

MODEL = "prj-beatrice/japanese-hubert-base-phoneme-ctc-v6"
REVISION = "bac0517db7c3a61422bbeb7738a5c00c30fb1ea6"
RATE, HOP = 16000, 320
PIECE_SEC, AROUND_SEC = 20, 2  # it hears the song in pieces, each with a little of what is around it
FIELD = 400  # samples that the model needs for one step


def download(model_dir: str) -> None:
    for name in ("config.json", "vocab.json", "model.safetensors"):
        if not (Path(model_dir) / name).is_file():
            hf_hub_download(MODEL, name, revision=REVISION, local_dir=model_dir)


def main(model_dir: str, source: str, out: str, names_out: str) -> None:
    download(model_dir)
    torch.set_num_threads(min(8, os.cpu_count() or 1))
    model = HubertForCTC.from_pretrained(model_dir, local_files_only=True).eval()
    names = json.loads((Path(model_dir) / "vocab.json").read_text(encoding="utf-8"))

    audio, rate = sf.read(source, dtype="float32", always_2d=True)
    by = gcd(RATE, rate)
    mono = torch.from_numpy(resample_poly(audio.mean(1), RATE // by, rate // by).astype(np.float32))
    piece, around, heard = PIECE_SEC * RATE, AROUND_SEC * RATE, []
    with torch.inference_mode():
        for a in range(0, len(mono), piece):
            begin, steps = max(a - around, 0), min(piece, len(mono) - a) // HOP
            sound = torch.nn.functional.pad(mono[begin : a + piece + around], (0, FIELD))
            first = (a - begin) // HOP
            heard.append(model(sound[None]).logits.log_softmax(-1)[0, first : first + steps])
    torch.cat(heard).numpy().astype("<f4").tofile(out)
    Path(names_out).write_text(json.dumps(sorted(names, key=names.get)), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
