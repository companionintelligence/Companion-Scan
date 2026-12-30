"""Build private evaluation models from locally staged, checksummed upstream assets."""
import argparse
import hashlib
import json
import os
from pathlib import Path

os.environ["YOLO_AUTOINSTALL"] = "false"
os.environ["YOLO_OFFLINE"] = "true"

import torch
from ultralytics import YOLOE

here = Path(__file__).resolve().parent
checksums = {line.split()[1]: line.split()[0] for line in (here / "assets.sha256").read_text().splitlines()}
labels = json.loads((here / "labels.json").read_text())
p = argparse.ArgumentParser()
p.add_argument("weights", nargs="+", choices=[name for name in checksums if name.endswith(".pt")])
models = p.parse_args().weights
for filename in set(models) | {("mobileclip_blt.ts" if "11s" in name else "mobileclip2_b.ts") for name in models}:
    with open(filename, "rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != checksums[filename]:
            raise ValueError("Unexpected weights for " + filename)

torch.set_num_threads(4)
for path in models:
    net = YOLOE(path)
    net.set_classes(labels, net.get_text_pe(labels))
    net.export(format="onnx", imgsz=640, simplify=True, opset=17, dynamic=False, device="cpu", end2end=False)
