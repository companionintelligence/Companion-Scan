"""Offline experiment. Use repeated Android evidence to adjudicate uncertain full-frame labels."""
import argparse
import json
from pathlib import Path
import uuid


def overlap(a, b):
    def area(box):
        return max(0, box[2]-box[0])*max(0, box[3]-box[1])
    cross = area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])])
    return cross / max(1e-12, area(a) + area(b) - cross)


def combine(scenes, mobile, vocabulary):
    decisions = []
    if len(scenes) != len(mobile):
        raise ValueError("Mismatched capture counts")
    for env, second in zip(scenes, mobile):
        for key in ("name", "yaw", "gridSha256", "textureSha256"):
            if env[key] != second[key]:
                raise ValueError("Incompatible inputs")
        env["models"].update(second["models"])
        used = set()
        for obj in env["objects"]:
            if obj["confidence"] >= .55:
                continue
            options = [tag for tag in second["objects"] if tag["label"] in vocabulary and
                       tag["objectId"] not in used and len(set(tag["views"])) >= 3 and
                       tag["confidence"] >= .50 and overlap(tag["bbox"], obj["bbox"]) >= .75]
            if not options:
                continue
            alt = max(options, key=lambda tag: tag["confidence"])
            used.add(alt["objectId"])
            if obj["label"] == alt["label"]:
                continue
            # Keep the segmentation and pose from the full frame. The score on
            # a relabelled object is the mobile classifier's score, never a sum.
            uid = uuid.uuid5(uuid.NAMESPACE_URL, obj["objectId"] + "/" + alt["objectId"])
            evidence = dict(initialLabel=obj["label"], initialScore=obj["confidence"],
                            labelSource="android-onnx", labelViews=alt["views"],
                            labelMaskSha256=alt["maskSha256"], boxIoU=overlap(alt["bbox"], obj["bbox"]))
            obj.update(id="thing-sg-" + uid.hex, objectId=str(uid), label=alt["label"],
                       confidence=alt["confidence"], recognition=evidence)
            decisions.append(dict(scene=env["name"], objectId=obj["objectId"], label=obj["label"], **evidence))
    return decisions


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("full", type=Path)
    p.add_argument("mobile", type=Path)
    p.add_argument("out", type=Path)
    args = p.parse_args()
    scenes = json.loads(args.full.read_text())
    decisions = combine(scenes, json.loads(args.mobile.read_text()),
                        json.loads(Path(__file__).with_name("general.json").read_text()))
    args.out.write_text(json.dumps(scenes, indent=2))
    args.out.with_suffix(".changes.json").write_text(json.dumps(decisions, indent=2))
    print(len(decisions), "labels changed")
