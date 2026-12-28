"""Score the fixed CC0 views locally on CPU. Requires cached safetensors (see benchmark notes)."""

import hashlib
import io
import json
import os
import resource
import sys
import time
from pathlib import Path

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

import torch
from huggingface_hub import snapshot_download
from PIL import Image
from transformers import Owlv2ForObjectDetection, Owlv2Processor, SiglipModel, SiglipProcessor

from score import FRAMES, QUERIES

MODELS = {
    "owlv2": (
        "google/owlv2-base-patch16-ensemble",
        "cfd3195ba4ea9592eec887ded089f4c08eff231d",
        "e1e130b9e404cf91a75ad45644c1da9d7fa5284085eecc864266a6923efb99e7",
        Owlv2Processor, Owlv2ForObjectDetection,
    ),
    "siglip": (
        "google/siglip-base-patch16-224",
        "7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed",
        "2c63cb7d1f2e95ba501893cbb8faeb4ea9a3af295498d35097126228659c2af8",
        SiglipProcessor, SiglipModel,
    ),
}


@torch.inference_mode()
def run(method, directory):
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    cached = method == "siglip_cached"
    name, revision, digest, processor_type, model_type = MODELS["siglip" if cached else method]
    path = Path(snapshot_download(name, revision=revision, local_files_only=True))
    with (path / "model.safetensors").open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != digest:
            raise ValueError("Model checksum mismatch")

    images = {frame: (directory / (frame + ".jpg")).read_bytes() for frame in FRAMES}
    prompts = [f"a photo of a {label.lower()}." for label in QUERIES]
    started = time.perf_counter()
    processor = processor_type.from_pretrained(path, local_files_only=True, use_fast=False)
    model = model_type.from_pretrained(path, local_files_only=True, use_safetensors=True).eval()

    if cached:
        tokens = processor(text=prompts, padding="max_length", return_tensors="pt")
        text = torch.nn.functional.normalize(model.get_text_features(**tokens))

    def predict(data):
        with Image.open(io.BytesIO(data)) as photo:
            image = photo.convert("RGB")
        # A score for each query independently. Do not infer identity or coordinates.
        if cached:
            pixels = processor(images=image, return_tensors="pt")
            visual = torch.nn.functional.normalize(model.get_image_features(**pixels))
            logits = ((text @ visual.T) * model.logit_scale.exp() + model.logit_bias)[:, 0]
        else:
            inputs = processor(text=prompts, images=image, padding="max_length", return_tensors="pt")
            output = model(**inputs)
            logits = output.logits[0].amax(dim=0) if method == "owlv2" else output.logits_per_image[0]
        return dict(zip(QUERIES, logits.sigmoid().tolist(), strict=True))

    predict(images[FRAMES[0]])
    first_ms = (time.perf_counter() - started) * 1000
    scores, timings = {}, []
    for frame, image in images.items():
        started = time.perf_counter()
        scores[frame] = predict(image)
        timings.append((time.perf_counter() - started) * 1000)
    print(json.dumps({
        "methods": {method: scores},
        "first_ms": first_ms, "ms": timings,
        "peak_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "hashes": {f: hashlib.sha256(data).hexdigest() for f, data in images.items()},
    }, allow_nan=False))


if __name__ == "__main__":
    run(sys.argv[1], Path(sys.argv[2]))
