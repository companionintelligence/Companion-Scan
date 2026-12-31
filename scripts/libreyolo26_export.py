"""Download a pinned LibreYOLO26 checkpoint, export it to ONNX and put it where Scan reads it.

LibreYOLO publishes PyTorch weights only, and Scan runs ONNX graphs. This runs once, on an operator's request
(scripts/setup-libreyolo26.mjs). No job and no server request reaches it.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from urllib.request import Request, urlopen

import yolo_masks

ROOT = Path(__file__).resolve().parents[1] / ".runtime"
SUFFIX = {"detect": "", "segment": "-seg"}
# (Hugging Face commit, SHA-256 of the .pt file). The digest is checked before the file is opened.
WEIGHTS = {
    "detect": {
        "n": ("f6ad57553687c5cbfcdc41a43f2ff45774816916", "a522e29901d2fa6c80ef530dec8d301d37ffdcedd8f2262ef865f6e378ffe74c"),
        "s": ("1457a12306f7685184d8f9a0270efd595de1f7b7", "183c9d093c42d5725284bcf75d58907667f4683f7c7097f1aceab0921425b09d"),
        "m": ("0276ef451404304c75d20a5fbd571b5b4c9dbb16", "2f90603108f2a107098043fce4c2e9032c7547bb534378b99f745437fd05b843"),
    },
    "segment": {
        "n": ("c504eff4305be9b75d1416d32e26fbab34e6f3e3", "24fa819b61448c5f662b395bbe45c8e187d3429caba8e4f25b7b2fede06fc9dd"),
        "s": ("d6341bd430c5267758dcbd1cbe54de6fc27ff361", "fe2fc35cf5d89e64d8a9d5308e00a16c88f3449de5aace1947dc1c196db002b5"),
        "m": ("ec7536494e2ba6c50623b97331bbf9b7cc9f7782", "10d7dee3fd6fd5ad3d487dfccaf4ae428efd8b4e78da19fbd0a922d20e36033b"),
    },
}


def fetch(name, revision, file, limit):
    url = f"https://huggingface.co/LibreYOLO/{name}/resolve/{revision}/{file}"
    with urlopen(Request(url, headers={"User-Agent": "companion-scan-setup"}), timeout=60) as reply:
        raw = reply.read(limit + 1)
    if not 0 < len(raw) <= limit:
        raise ValueError(f"Unexpected size for {file}")
    return raw


def export(task, size, folder):
    """The graph's bytes, and the licence files that go with the weights."""
    name = f"LibreYOLO26{size}{SUFFIX[task]}"
    revision, digest = WEIGHTS[task][size]
    print(f"Downloading {name}")
    raw = fetch(name, revision, f"{name}.pt", 256 << 20)
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"{name}.pt is not the pinned file")
    notices = {file: fetch(name, revision, file, 1 << 20) for file in ("LICENSE", "NOTICE")}
    weights = folder / f"{name}.pt"
    weights.write_bytes(raw)
    from libreyolo import LibreYOLO

    graph = folder / f"{name}.onnx"
    LibreYOLO(str(weights), device="cpu").export(format="onnx", output_path=str(graph))
    return graph.read_bytes(), notices


def detection_manifest(raw):
    """What server/libreyolo26.ts needs to know about the graph, read from the graph itself."""
    import numpy as np
    import onnxruntime as ort

    model = ort.InferenceSession(raw, providers=["CPUExecutionProvider"])
    meta = model.get_modelmeta().custom_metadata_map
    inp, = model.get_inputs()
    side = inp.shape[2]
    if meta.get("model_family") != "libreyolo26" or meta.get("task") != "detect" or inp.shape[3] != side:
        raise ValueError("Expected a square LibreYOLO26 detection graph")
    labels = yolo_masks.embedded_labels(model)
    boxes, scores = model.run(["boxes", "scores"], {inp.name: np.zeros((1, 3, side, side), np.float32)})
    if boxes.shape[::2] != (1, 4) or scores.shape != (1, boxes.shape[1], len(labels)):
        raise ValueError("Unexpected LibreYOLO26 output layout")
    return dict(engine="libreyolo26", size=meta["size"], side=side, labels=labels,
                sha256=hashlib.sha256(raw).hexdigest())


def destination(task):
    return ROOT / "libreyolo26" if task == "detect" else yolo_masks.ROOT / "libreyolo26-seg"


def install(task, size):
    dest = destination(task)
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(f"{dest} is already there. Move it aside to set up another one.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        slot = Path(temp) / "staged"
        slot.mkdir()
        raw, notices = export(task, size, Path(temp))
        info = detection_manifest(raw) if task == "detect" else yolo_masks.manifest_for("libreyolo26-seg", raw)
        (slot / "model.onnx").write_bytes(raw)
        (slot / "manifest.json").write_text(json.dumps(info))
        for file, text in notices.items():
            (slot / file).write_bytes(text)
        slot.rename(dest)
    print(f"LibreYOLO26 {size} ({task}) is in {dest}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("task", choices=WEIGHTS)
    parser.add_argument("size", choices=("n", "s", "m"))
    args = parser.parse_args()
    try:
        install(args.task, args.size)
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
