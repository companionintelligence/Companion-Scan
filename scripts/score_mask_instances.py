"""Bounding-box checks on the seven TUM RGB-D Freiburg 1 Desk images in eval-grounded-sam2.py.

Approximate boxes from visual inspection of source JPEGs, independent of the model boxes.
Coordinates are inclusive xyxy. Include partial standalone screens (front, back or edge),
visible external keyboards (exclude laptop keys), and laptops. This sample says nothing
about performance on unmarked classes, pixel accuracy, or unique objects across photos.
"""
import argparse
import json
from pathlib import Path

# RGB-D Dataset and Benchmark for SLAM, J. Sturm et al., TU Munich, CC BY 4.0.
# https://cvg.cit.tum.de/data/datasets/rgbd-dataset
DESK = [
    dict(monitor=[(0,143,75,333), (25,84,255,295)], keyboard=[(0,347,180,479)]),
    dict(monitor=[(190,0,349,133), (366,0,500,167), (495,0,625,74)], keyboard=[(479,93,586,259)]),
    dict(monitor=[(171,0,356,192), (335,0,534,140)], keyboard=[(183,157,375,233)], laptop=[(0,114,188,329)]),
    dict(laptop=[(0,0,162,104)]),
    dict(monitor=[(267,0,375,79), (326,34,477,277), (478,26,618,290), (594,34,639,184)],
         keyboard=[(227,160,324,224), (259,81,353,119)]),
    dict(monitor=[(250,118,424,273), (292,141,514,348), (503,155,639,334), (442,41,539,148)],
         keyboard=[(339,329,551,471)]),
    dict(keyboard=[(477,0,639,140)]),
]
JPEG_SHA = [
    "7a0c89245f4270b82440720058cedb4fadd6cb1f9598b0092c172badb1fa8058",
    "87918f4c4d2334d051f2bed79c1805b3c30df0dc702b7ba9164512e75e236358",
    "e49497bef9692412a60e4a386a53ea6e4c07221e8eb0d20a4e65e4362ca70ec4",
    "814f660b47f2bb7751a2822adcf0225b81641993afdd0331a3eb019a85f05421",
    "aa09afacffa4a1f0bef7601c2ebd92285e480a652f45a16c8e46adbd1308706c",
    "76ab3a708325e92a6f463824aa6618f73316933d252abfe1f1e42938cd9fdc5e",
    "8898f1057a4f265a084c5d4b1d0b7b7b0ac375e8b1afab11a43201404ac3d617",
]
LABELS = sorted(set().union(*DESK))


def iou(a, b):
    def area(box):
        return (box[2] - box[0] + 1) * (box[3] - box[1] + 1)
    overlap = 1
    for axis in (0, 1):
        overlap *= max(0, min(a[axis+2], b[axis+2]) - max(a[axis], b[axis]) + 1)
    return overlap / (area(a) + area(b) - overlap)


def match(actual, expected):
    """At most one match per target and per proposal. High scores claim the closest target first."""
    remaining = list(expected)
    for item in sorted(actual, key=lambda i: -i["detectorScore"]):
        if not remaining:
            break
        overlap, index = max((iou(box, item["bboxPx"]), i) for i, box in enumerate(remaining))
        if overlap >= 0.5:
            remaining.pop(index)
    return len(expected) - len(remaining)


def score(data):
    frames = {f["file"]: f for f in data["frames"]}
    if len(frames) != len(DESK) or len(data["frames"]) != len(DESK):
        raise ValueError("Expected one entry per desk frame")
    counts = {label: dict(predicted=0, expected=0, matched=0) for label in [*LABELS, "overall"]}
    for index, reference in enumerate(DESK):
        frame = frames[f"kf-{index:05d}.jpg"]
        if (frame["width"], frame["height"]) != (640, 480) or frame["sha256"] != JPEG_SHA[index]:
            raise ValueError("Expected the same 640x480 desk JPEGs. Check the frame selection and JPEG encoder.")
        for label in LABELS:
            expected = reference.get(label, [])
            actual = [i for i in frame["instances"] if i["label"] == label]
            hits = match(actual, expected)
            for row in (counts[label], counts["overall"]):
                row["predicted"] += len(actual)
                row["expected"] += len(expected)
                row["matched"] += hits
    for row in counts.values():
        row["precision"] = round(row["matched"] / row["predicted"], 4) if row["predicted"] else None
        row["recall"] = round(row["matched"] / row["expected"], 4)
    return counts


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("masks", type=Path)
    print(json.dumps(score(json.loads(cli.parse_args().masks.read_text())), indent=2))
