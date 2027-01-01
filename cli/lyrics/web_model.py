"""Makes the phoneme model small enough for a web page: web_model.py MODEL_DIR OUT_DIR

Writes phonemes-<hash>.onnx, phonemes.json, which names it, and NOTICE.txt to OUT_DIR. The weights are kept in 8 bits
(378 MB become 96 MB); what the model hears hardly changes. The model is downloaded to MODEL_DIR when it is not
there yet. Needs the packages of the web group: uv run --project cli/lyrics --group web …
"""
import hashlib
import json
import sys
import tempfile
from pathlib import Path

import numpy as np
import onnx
import torch
from onnx import helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import HubertForCTC
from transformers.models.hubert import modeling_hubert

from phonemes import FIELD, MODEL, RATE, REVISION, download

# Its license asks for this wherever the model is passed on.
NOTICE = f"""The phoneme model in this folder is made from {MODEL}
(https://huggingface.co/{MODEL}, revision {REVISION}),
which is licensed under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
Changes: converted to ONNX, with the weights rounded to 8 bits.
"""


class Sounds(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, audio):
        return self.model(audio).logits.log_softmax(-1)


def shrink_convolutions(model: onnx.ModelProto) -> None:
    """Keeps large convolution weights in 8 bits, a scale per channel; they become floats again when loaded."""
    graph = model.graph
    weights = {w.name: w for w in graph.initializer}
    for node in [n for n in graph.node if n.op_type == "Conv" and n.input[1] in weights]:
        name = node.input[1]
        weight = numpy_helper.to_array(weights[name])
        if weight.size < 50_000:
            continue
        scale = np.maximum(np.abs(weight).max(tuple(range(1, weight.ndim))), 1e-12) / 127
        small = np.rint(weight / scale.reshape(-1, *[1] * (weight.ndim - 1))).clip(-127, 127).astype(np.int8)
        graph.initializer.remove(weights.pop(name))
        parts = {"small": small, "scale": scale.astype(np.float32), "zero": np.zeros(len(scale), np.int8)}
        graph.initializer.extend(numpy_helper.from_array(x, f"{name}_{part}") for part, x in parts.items())
        graph.node.insert(0, helper.make_node("DequantizeLinear", [f"{name}_{part}" for part in parts], [name], axis=0))


def main(model_dir: str, out_dir: str) -> None:
    download(model_dir)
    # There is no padding to mask, and the function that makes the mask can't be traced.
    modeling_hubert.create_bidirectional_mask = lambda *args, **kwargs: None
    model = HubertForCTC.from_pretrained(model_dir, local_files_only=True, attn_implementation="eager").eval()
    names = json.loads((Path(model_dir) / "vocab.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as work:
        whole, small = f"{work}/whole.onnx", f"{work}/small.onnx"
        torch.onnx.export(
            Sounds(model), (torch.randn(1, 5 * RATE + FIELD),), whole, input_names=["audio"], output_names=["likely"],
            dynamic_axes={"audio": {1: "samples"}, "likely": {1: "steps"}}, opset_version=17, dynamo=False,
        )
        quantize_dynamic(whole, small, op_types_to_quantize=["MatMul"], weight_type=QuantType.QInt8, per_channel=True)
        made = onnx.load(small)
    shrink_convolutions(made)
    data = made.SerializeToString(deterministic=True)
    digest = hashlib.sha256(data).hexdigest()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    file = f"phonemes-{digest[:8]}.onnx"
    (out / file).write_bytes(data)
    about = {"file": file, "bytes": len(data), "sha256": digest, "names": sorted(names, key=names.get)}
    (out / "phonemes.json").write_text(json.dumps(about), encoding="utf-8")
    (out / "NOTICE.txt").write_text(NOTICE, encoding="utf-8")
    print(f"{out / file} ({len(data) / 1e6:.0f} MB)")


if __name__ == "__main__":
    main(*sys.argv[1:])
