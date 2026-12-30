"""Collect scored masks from raw YOLOE segmentation ONNX exports. No reference objects."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import time

import cv2
import numpy as np

from views import cameras, VIEWS, W, H, LABELS

THRESHOLD = .15


def predict(net, image):
    rgb = cv2.resize(image, (640, 480))
    padded = cv2.copyMakeBorder(rgb, 80, 80, 0, 0, cv2.BORDER_CONSTANT, value=(114, 114, 114))
    raw, proto = net.run(None, {net.get_inputs()[0].name: cv2.dnn.blobFromImage(padded, 1/255, swapRB=True)})
    assert raw.shape == (1, 4 + len(LABELS) + 32, 8400) and proto.shape == (1, 32, 160, 160)
    rows = raw[0].T
    scores = rows[:, 4:-32].max(axis=1)
    rows = rows[scores >= THRESHOLD]
    scores = scores[scores >= THRESHOLD]
    if not len(rows):
        return
    classes = rows[:, 4:-32].argmax(axis=1)
    boxes = rows[:, :4].copy()
    boxes[:, :2] -= boxes[:, 2:] / 2
    indices = cv2.dnn.NMSBoxesBatched(boxes.tolist(), scores.tolist(), classes.tolist(), THRESHOLD, .55)
    for k in indices[:40]:
        label = LABELS[classes[k]]
        if label == "person":
            continue
        x, y, w, h = boxes[k]
        x0, y0, x1, y1 = np.rint(np.clip(np.array([x, y, x+w, y+h]) / 4, 0, 160)).astype(int)
        logits = (rows[k, -32:] @ proto[0].reshape(32, -1)).reshape(160, 160)
        crop = np.zeros_like(logits)
        crop[y0:y1, x0:x1] = logits[y0:y1, x0:x1]
        mask = (cv2.resize(crop[20:140], (W, H)) > 0).astype("uint8")
        yield label, float(scores[k]), mask


def collect(folder, models, detector):
    start = time.monotonic()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "models.json").write_text(json.dumps(models))
    for env in cameras():
        items = []
        for i in range(len(VIEWS)):
            image = cv2.imread(str(Path("frames") / env["name"] / f"{i}.jpg"))
            for label, score, mask in detector(image):
                if cv2.countNonZero(mask) < 144:
                    continue
                ok, png = cv2.imencode(".png", mask, [cv2.IMWRITE_PNG_BILEVEL, 1])
                assert ok
                items.append(dict(view=i, label=label, confidence=score, mask=base64.b64encode(png).decode()))
        (folder / (env["name"] + ".json")).write_text(json.dumps(items))
        print(folder, env["name"], len(items), round(time.monotonic()-start, 2), flush=True)


if __name__ == "__main__":
    import onnxruntime as ort
    parser = argparse.ArgumentParser()
    parser.add_argument("onnx", nargs="+", type=Path)
    for path in parser.parse_args().onnx:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
        collect(Path(path.stem), {path.name: hashlib.sha256(path.read_bytes()).hexdigest()},
                lambda image: predict(session, image))
