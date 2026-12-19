"""Check 2D worker evidence against original photos before attaching any local geometry."""
import argparse
import base64
import hashlib
import io
import json
import re
from pathlib import Path

from PIL import Image
from _exit_with_parent import exit_with_parent
import grounded_sam2_worker as sam
import mask_geometry
import room_crosscheck as room
import scan_tag_models as models


def load(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > sam.MAX_OUTPUT:
        raise ValueError("Invalid mask evidence size")
    return json.loads(path.read_bytes())


def checked_fixed(path, engine, threshold, folder, names):
    """Do not import worker-supplied paths, geometry, tracking IDs or object proposals."""
    result = load(path)
    model = models.MASK_ENGINES[engine]
    if (result["schemaVersion"] != 1 or result["engine"] != engine or result["labels"] or
            result["threshold"] != threshold or result["models"] != {model: models.REVISIONS[model]} or
            not re.fullmatch(r"[\w .,:()/-]{1,100}", result["device"]) or
            [f["file"] for f in result["frames"]] != names):
        raise ValueError("Unexpected model or frames")
    config = (models.ROOT / model.split("/")[1] / "config.json").read_bytes()
    if hashlib.sha256(config).hexdigest() != models.FILES[model]["config.json"]:
        raise ValueError("Invalid local label config")
    labels = {label: model == models.EOMT and int(i) in models.SURFACES
              for i, label in json.loads(config)["id2label"].items() if label != "N/A"}
    for f in result["frames"]:
        photo = folder / f["file"]
        if photo.is_symlink() or not photo.is_file() or photo.stat().st_size > sam.MAX_OUTPUT:
            raise ValueError("Invalid source image")
        with photo.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != f["sha256"]:
                raise ValueError("Photo changed")
        with Image.open(photo) as image:
            w, h = image.size
        if (w*h > 32*1024*1024 or (w, h) != (f["width"], f["height"]) or
                set(f) != {"file", "sha256", "width", "height", "elapsedMs", "instances"} or
                type(f["elapsedMs"]) is not int or not 0 <= f["elapsedMs"] <= 900000 or
                not isinstance(f["instances"], list) or len(f["instances"]) > sam.MAX_INSTANCES):
            raise ValueError("Invalid mask frame")
        for item in f["instances"]:
            if (set(item) != {"label", "areaPx", "centroidPx", "bboxPx", "maskPng", "predictedIoU", "review", "detectorScore"} or
                    item["label"] not in labels or type(item["detectorScore"]) not in (float, int) or
                    item["predictedIoU"] is not None or not threshold - .000001 <= item["detectorScore"] <= 1 or
                    type(item["areaPx"]) is not int or
                    not all(type(x) is int for x in item["bboxPx"]) or
                    not isinstance(item["review"], list) or
                    any(flag not in ("near-full-frame", "surface") for flag in item["review"]) or
                    ("surface" in item["review"]) != labels[item["label"]] or
                    len(item["centroidPx"]) != 2 or len(item["bboxPx"]) != 4 or
                    not all(type(x) in (float, int) and item["bboxPx"][i] <= x <= item["bboxPx"][i+2]
                            for i, x in enumerate(item["centroidPx"]))):
                raise ValueError("Invalid mask attributes")
            with Image.open(io.BytesIO(base64.b64decode(item["maskPng"], validate=True))) as mask:
                if mask.format != "PNG" or mask.size != (w, h) or mask.mode not in ("1", "L"):
                    raise ValueError("Invalid mask format")
                if "transparency" in mask.info or (mask.mode == "L" and any(mask.histogram()[1:255])):
                    raise ValueError("Nonbinary mask")
                bounds = mask.getbbox()
                if (not bounds or [bounds[0], bounds[1], bounds[2]-1, bounds[3]-1] != item["bboxPx"] or
                        w*h-mask.histogram()[0] != item["areaPx"] or
                        (item["areaPx"] >= w*h*.9) != ("near-full-frame" in item["review"])):
                    raise ValueError("Invalid mask extent")
    return result


def main():
    exit_with_parent("fuse-masks")
    parser = argparse.ArgumentParser()
    parser.add_argument("--session-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--frame", action="append", required=True)
    parser.add_argument("--fixed", type=Path, required=True)
    parser.add_argument("--engine", choices=[*models.MASK_ENGINES, "room-crosscheck"], required=True)
    parser.add_argument("--threshold", type=float, required=True)
    parser.add_argument("--scan-id")
    parser.add_argument("--sam", type=Path)
    parser.add_argument("--anchors", type=Path)
    parser.add_argument("--preview", action="store_true")
    a = parser.parse_args()
    cross = a.engine == "room-crosscheck"
    if (len(a.frame) > 16 or len(set(a.frame)) != len(a.frame) or cross != bool(a.sam) or
            not all(re.fullmatch(r"kf-[0-9]+\.(?:jpe?g|png)", f, re.I) for f in a.frame)):
        raise ValueError("Invalid mask request")
    anchors = load(a.anchors) if a.anchors else None
    previous = {f["file"]: f for f in anchors["frames"]} if anchors else {}
    names = [name for name in a.frame if name not in previous]
    fixed = checked_fixed(a.fixed, room.RF if cross else a.engine, a.threshold, a.session_dir, names)
    data = load(a.sam) if cross else fixed
    if cross:
        for f, evidence in zip(data["frames"], fixed["frames"], strict=True):
            room.combine(f, evidence, sam.MAX_INSTANCES)
        data["device"] = f'RF-DETR Small {fixed["device"]}, Grounded SAM 2 {data["device"]}'
        data["models"].update(fixed["models"])
    if anchors:
        if anchors["models"] != data["models"] or not previous.keys() <= set(a.frame):
            raise ValueError("Incompatible mask batches")
        for name, frame in previous.items():
            path = a.session_dir / name
            if path.is_symlink() or not path.is_file() or path.stat().st_size > sam.MAX_OUTPUT:
                raise ValueError("Anchor changed")
            with path.open("rb") as source:
                if hashlib.file_digest(source, "sha256").hexdigest() != frame["sha256"]:
                    raise ValueError("Anchor changed")
        previous.update({f["file"]: f for f in data["frames"]})
        data["frames"] = [previous[name] for name in a.frame]
        if anchors["device"] != data["device"]:
            data["device"] = anchors["device"] + " / " + data["device"]
    result = dict(schemaVersion=1, engine=a.engine, labels=data["labels"], threshold=a.threshold,
                  sessionId=a.session_dir.name, scanId=a.scan_id, maxInstancesPerFrame=sam.MAX_INSTANCES,
                  device=data["device"], models=data["models"], frames=data["frames"])
    if not a.preview:
        result["objects"] = mask_geometry.lift(a.session_dir, data["frames"], review_groups=room.review_groups if cross else None)
    payload = json.dumps(result, allow_nan=False).encode()
    if len(payload) > sam.MAX_OUTPUT:
        raise ValueError("Mask output too large")
    a.out.write_bytes(payload)


if __name__ == "__main__":
    main()
