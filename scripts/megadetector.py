"""Animal box prompts for SAM 2. Only explicit setup downloads the Microsoft ONNX bundle."""
import hashlib
import io
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

MODEL = "MDV6-apa-rtdetr-c"
ARCHIVE = "https://zenodo.org/records/24790698/files/camera_trap__detector__" + MODEL + ".zip"
ARCHIVE_SHA256 = "8dc0e0533c8656c2f610c6924466a3d5afe921f1ff6b12f58bf42212832b830e"
MODEL_SHA256 = "f47604d1fb47af5071794f1eb6a2c6a2d22e74aa4e52057de398f39ce51eef73"
ROOT = Path(__file__).resolve().parents[1] / ".runtime/scan-tags/weights" / MODEL
SETUP = "Run npm run setup:megadetector on the Scan server."


def verified(path, digest):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def install():
    from urllib.request import Request, urlopen

    ROOT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        archive = Path(tmp) / "bundle.zip"
        with urlopen(Request(ARCHIVE, headers={"User-Agent": "Companion-Scan"}), timeout=120) as remote:
            with archive.open("wb") as out:
                shutil.copyfileobj(remote, out)
        if not verified(archive, ARCHIVE_SHA256):
            raise ValueError("MegaDetector archive digest mismatch")
        with zipfile.ZipFile(archive) as bundle:
            for name in ("LICENSE.md", "ATTRIBUTION.md", "MODEL_CARD.md", "manifest.toml", "labels.txt", "1/model.onnx"):
                temp = Path(tmp) / Path(name).name
                with bundle.open(MODEL + "/" + name) as src, temp.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                if name.endswith(".onnx") and not verified(temp, MODEL_SHA256):
                    raise ValueError("MegaDetector checkpoint digest mismatch")
                target = ROOT / name
                target.parent.mkdir(exist_ok=True)
                temp.replace(target)


def animal_boxes(rows, width, height, threshold):
    """SPARROW RT-DETR TopK returns normalized center, extent, score and class on a direct resize."""
    import math

    scores, boxes = [], []
    for cx, cy, w, h, score, category in rows:
        if category != 0 or not threshold <= score <= 1:
            continue
        if not all(map(math.isfinite, (cx, cy, w, h))):
            continue
        left, right = max(0, cx-w/2), min(1, cx+w/2)
        top, bottom = max(0, cy-h/2), min(1, cy+h/2)
        if left >= right or top >= bottom or (right-left)*(bottom-top) >= 0.9:
            continue
        scores.append(float(score))
        boxes.append([left*width, top*height, right*width, bottom*height])
    return width, height, scores, boxes, ["animal"] * len(scores)


class AnimalDetector:
    def __init__(self, device):
        try:
            import onnxruntime as ort
        except ModuleNotFoundError:
            print(SETUP, file=sys.stderr)
            raise SystemExit(78)
        path = ROOT / "1/model.onnx"
        if not verified(path, MODEL_SHA256):
            print(SETUP, file=sys.stderr)
            raise SystemExit(78)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
        self.device = device.device
        self.device_label = "MegaDetector CPU, SAM 2 " + device.label

    def detect(self, raw, labels, threshold, text_threshold):
        import numpy as np
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as image:
            width, height = image.size
            resized = image.convert("RGB").resize((640, 640), Image.Resampling.BILINEAR)
        rgb = np.asarray(resized, dtype=np.float32) / 255.0
        rows = self.session.run(["output0"], {"images": rgb.transpose(2, 0, 1)[None]})[0][0]
        return animal_boxes(rows.tolist(), width, height, threshold)


if __name__ == "__main__" and sys.argv[1:] == ["--install"]:
    if not verified(ROOT / "1/model.onnx", MODEL_SHA256):
        install()
    print("Verified Microsoft AI for Good Lab " + MODEL)
