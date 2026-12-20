"""Local, operator-staged ONNX instance segmentation. No client-supplied graphs or code."""
import argparse
import ast
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tempfile

ENGINES = ("yolo26-seg", "yolo11-seg", "yolov8-seg")
ROOT = Path(__file__).resolve().parents[1] / ".runtime/scan-tags/weights"


def vocabulary(names):
    if not isinstance(names, list) or not 1 <= len(names) <= 1024:
        raise ValueError("Expected a JSON list in class index order")
    if not all(isinstance(n, str) and 0 < len(n) <= 100 and n.isprintable()
               and n.strip() and not re.search(r"[.,;]", n) for n in names):
        raise ValueError("Expected short, nonempty class names without prompt separators")
    normalized = [" ".join(n.lower().split()) for n in names]
    if len(set(normalized)) != len(names):
        raise ValueError("Duplicate class name")
    return normalized


def embedded_labels(model):
    raw = model.get_modelmeta().custom_metadata_map.get("names")
    if not raw:
        return None
    if len(raw) > 131072:
        raise ValueError("Oversized class metadata")
    data = ast.literal_eval(raw)
    return vocabulary([data[i] for i in range(len(data))] if isinstance(data, dict) else data)


def labels_hash(names):
    return hashlib.sha256(json.dumps(names, separators=(",", ":")).encode()).hexdigest()


def checkpoint(path, digest):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 512 << 20:
        raise ValueError("Expected a regular, self-contained model up to 512 MiB")
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("ONNX graph SHA-256 mismatch")
    return raw


def session_for(raw, device):
    import onnxruntime as ort

    providers = ["CPUExecutionProvider"]
    if device == "cuda" or device == "auto" and "CUDAExecutionProvider" in ort.get_available_providers():
        providers.insert(0, "CUDAExecutionProvider")
    elif device not in ("auto", "cpu"):
        raise ValueError("SCAN_YOLO_DEVICE must be auto, cpu or cuda")
    if device == "cuda" and "CUDAExecutionProvider" not in ort.get_available_providers():
        raise ValueError("Requested ONNX CUDA provider unavailable")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    session = ort.InferenceSession(raw, sess_options=opts, providers=providers)
    if device == "cuda" and session.get_providers()[0] != "CUDAExecutionProvider":
        raise ValueError("Requested ONNX CUDA provider could not start")
    # An EP failure during run() must not silently change the recorded provider.
    session.disable_fallback()
    inputs = session.get_inputs()
    outputs = session.get_outputs()
    if len(inputs) != 1 or len(outputs) != 2 or any(o.type != "tensor(float)" for o in inputs + outputs):
        raise ValueError("Expected a single FP32 image input and two FP32 segmentation outputs")
    shape = inputs[0].shape
    if (len(shape) != 4 or (isinstance(shape[0], int) and shape[0] != 1) or shape[1] != 3 or
            not all(isinstance(v, int) and 32 <= v <= 1536 for v in shape[2:])):
        raise ValueError("Expected a single image with fixed NCHW spatial dimensions")
    if session.get_modelmeta().custom_metadata_map.get("task", "segment") != "segment":
        raise ValueError("Expected an instance segmentation graph")
    return session


def decode(outputs, categories, accepted, threshold, limit):
    """Raw channels-first exports need class-aware suppression. End-to-end rows are final."""
    import numpy as np

    predictions, prototypes = sorted(outputs, key=lambda x: x.ndim)
    if (predictions.ndim != 3 or prototypes.ndim != 4 or predictions.shape[0] != 1 or
            prototypes.shape[0] != 1 or not 1 <= prototypes.shape[1] <= 256 or
            not all(0 < v <= 1024 for v in prototypes.shape[2:]) or
            not all(np.isfinite(x).all() for x in outputs)):
        raise ValueError("Invalid YOLO segmentation tensors")
    det, proto = predictions[0], prototypes[0]
    nc, nm = len(categories), len(proto)
    raw, final = det.shape[0] == 4 + nc + nm, det.shape[1] == 6 + nm
    if raw == final:
        raise ValueError("Ambiguous output or class count mismatch")
    if raw:
        det = det.T
        cls = det[:, 4:4 + nc].argmax(axis=1)
        scores = det[np.arange(len(cls)), cls + 4]
        xy, half = det[:, :2], det[:, 2:4] / 2
        boxes = np.concatenate([xy - half, xy + half], axis=1)
    else:
        cls, scores, boxes = det[:, 5], det[:, 4], det[:, :4]
        ids = cls[scores >= threshold]
        if np.any((ids != np.floor(ids)) | (ids < 0) | (ids >= nc)):
            raise ValueError("Class outside the staged vocabulary")
    if np.any((scores < 0) | (scores > 1)):
        raise ValueError("Expected probabilities")
    kept = []
    for i in np.argsort(-scores, kind="stable"):
        if scores[i] < threshold:
            break
        if int(cls[i]) not in accepted:
            continue
        x, y, r, b = boxes[i].tolist()
        if r <= x or b <= y:
            continue
        if raw:
            for j in kept:
                if cls[j] != cls[i]:
                    continue
                l, t, u, v = boxes[j].tolist()
                common = max(0, min(r, u)-max(x, l))*max(0, min(b, v)-max(y, t))
                if common > .5*((r-x)*(b-y)+(u-l)*(v-t)-common):
                    break
            else:
                kept.append(i)
            if not kept or kept[-1] != i:
                continue
        else:
            kept.append(i)
        yield categories[int(cls[i])], float(scores[i]), (x, y, r, b), det[i, -nm:] @ proto.reshape(nm, -1), proto.shape[1:]
        if len(kept) >= limit:
            break


def check_conflicts(instances, packed):
    """Hold both names on nearly identical silhouettes. Keep smaller nested parts."""
    import numpy as np

    bits = np.unpackbits(np.arange(256, dtype=np.uint8)[:, None], axis=1).sum(axis=1)
    for i, current in enumerate(instances):
        for j, other in enumerate(instances[:i]):
            a, b = current["areaPx"], other["areaPx"]
            if current["label"] == other["label"] or min(a, b) < .85 * max(a, b):
                continue
            overlap = int(bits[packed[i] & packed[j]].sum())
            if overlap >= .85 * (a + b - overlap):
                for item in (current, other):
                    if "conflicting-label" not in item["review"]:
                        item["review"].append("conflicting-label")


def segmenter(session, names, labels, threshold, encode, limit):
    import numpy as np
    from PIL import Image

    if set(labels) - set(names):
        raise ValueError("Unknown class in this ONNX export. Clear the filter to include all classes.")
    accepted = {i for i, name in enumerate(names) if not labels or name in labels}
    inp = session.get_inputs()[0]
    h, w = inp.shape[2:]

    def run(raw):
        with Image.open(io.BytesIO(raw)) as src:
            iw, ih = src.size
            if iw * ih > 32 * 1024 * 1024:
                raise ValueError("Mask frame exceeds pixel budget")
            scale = min(w/iw, h/ih)
            sw, sh = max(1, round(iw*scale)), max(1, round(ih*scale))
            dx, dy = (w-sw)//2, (h-sh)//2
            rgb = Image.new("RGB", (w, h), (114, 114, 114))
            rgb.paste(src.convert("RGB").resize((sw, sh), Image.Resampling.BILINEAR), (dx, dy))
        pixels = np.asarray(rgb, dtype=np.float32).transpose(2, 0, 1)[None] / 255
        outputs = session.run(None, {inp.name: pixels})
        instances, packed = [], []
        for name, score, box, logits, shape in decode(outputs, names, accepted, threshold, limit):
            left, top, right, bottom = box
            image = Image.fromarray(logits.reshape(shape)).resize((w, h), Image.Resampling.BILINEAR)
            values = np.asarray(image)[dy:dy+sh, dx:dx+sw]
            x, y = np.arange(sw) + dx + .5, np.arange(sh) + dy + .5
            mask = (values > 0) & ((x >= left) & (x < right)) & ((y >= top) & (y < bottom))[:, None]
            mask = np.asarray(Image.fromarray(mask).resize((iw, ih), Image.Resampling.NEAREST))
            instance = encode(dict(label=name, confidence=score), mask, None)
            if instance:
                instances.append(instance)
                packed.append(np.packbits(mask))
        check_conflicts(instances, packed)
        return iw, ih, instances
    return run


def load(engine, device, labels, threshold, encode, limit):
    if engine not in ENGINES:
        raise ValueError("Unknown export")
    folder = ROOT / engine
    manifest = folder / "manifest.json"
    try:
        if folder.is_symlink() or manifest.is_symlink() or manifest.stat().st_size > 131072:
            raise ValueError("Invalid ONNX model folder")
        info = json.loads(manifest.read_text())
        if info["engine"] != engine:
            raise ValueError("Wrong model slot")
        names = vocabulary(info["labels"])
        if labels_hash(names) != info.get("labelsSha256"):
            raise ValueError("Class vocabulary SHA-256 mismatch")
        graph = checkpoint(folder / "model.onnx", info["sha256"])
        session = session_for(graph, device)
        embedded = embedded_labels(session)
        if embedded and names != embedded:
            raise ValueError("Class vocabulary disagrees with graph metadata")
    except (ModuleNotFoundError, FileNotFoundError):
        print("Stage the ONNX export and install ONNX Runtime", file=sys.stderr)
        raise SystemExit(78)
    return (segmenter(session, names, labels, threshold, encode, limit),
            session.get_providers()[0], {engine: info["sha256"], engine + "/labels": info["labelsSha256"]})


def stage():
    """Offline installer. Never load a pickle or take a model path from an HTTP job."""
    import numpy as np
    parser = argparse.ArgumentParser()
    parser.add_argument("engine", choices=ENGINES)
    parser.add_argument("file", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("--labels", type=Path, help="Ordered JSON string array for graphs without names")
    args = parser.parse_args()
    raw = checkpoint(args.file, args.sha256)
    model = session_for(raw, "cpu")
    names = embedded_labels(model)
    if names:
        if args.labels and vocabulary(json.loads(args.labels.read_text())) != names:
            parser.error("Supplied labels disagree with model metadata")
    elif args.labels:
        names = vocabulary(json.loads(args.labels.read_text()))
    else:
        parser.error("Graph has no class names. Supply --labels with a verified class list.")
    inp = model.get_inputs()[0]
    outputs = model.run(None, {inp.name: np.zeros((1, *inp.shape[1:]), np.float32)})
    list(decode(outputs, names, set(), .3, 1))
    ROOT.mkdir(parents=True, exist_ok=True)
    dest = ROOT / args.engine
    if dest.exists() or dest.is_symlink():
        parser.error("Model slot already in use. Move the old folder aside before staging another export.")
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        slot = Path(temp) / "staged"
        slot.mkdir()
        (slot / "model.onnx").write_bytes(raw)
        info = json.dumps(dict(engine=args.engine, labels=names, sha256=args.sha256, labelsSha256=labels_hash(names)))
        if len(info) > 131072:
            parser.error("Class manifest exceeds 128 KiB")
        (slot / "manifest.json").write_text(info)
        slot.rename(dest)
    print(f"Staged {args.engine} with {len(names)} classes")


if __name__ == "__main__":
    stage()
