"""Build a portable crop-by-crop review from a completed, audited Compass replay."""
import argparse
import base64
import json
from pathlib import Path
from views import ROOT


def build(source, replay, rejected, frames, out):
    report = json.loads((replay / 'extras.json').read_text())
    scenes = json.loads(source.read_text())
    summary = json.loads((replay / 'results.json').read_text())
    images = {}
    objects = {}
    for scene in scenes:
        name = scene["name"]
        frame = (frames / name / "0.jpg").read_bytes()
        images[name] = dict(title=scene["title"], jpeg=base64.b64encode(frame).decode())
        objects.update({obj["objectId"]: obj for obj in scene["objects"]})
    removed = {r["objectId"]: r["reason"] for r in json.loads(rejected.read_text())}
    for entry in report["entries"]:
        key = entry["objectId"]
        if entry["kept"] == (key in removed):
            raise ValueError("Disposition mismatch for " + key)
        obj = objects[key]
        entry.update(bbox=obj["bbox"], pixel=obj["pixel"], views=len(obj["views"]),
                     rejection=removed.get(key))
    anchors = []
    catalog = json.loads((ROOT / "environments.json").read_text())
    for env, result in zip(catalog, summary["scenes"], strict=True):
        if env["name"] != result["name"]:
            raise ValueError("Mismatched Compass environment")
        for ref in env["objects"]:
            if "anchorReview" not in ref:
                continue
            match = next(m for m in result["matches"] if m["reference"] == ref["objectId"])
            anchors.append(dict(scene=env["name"], label=ref["label"], original=ref["anchorReview"]["from"],
                                corrected=ref["pixel"], detected=objects[match["objectId"]]["pixel"],
                                errorM=match["errorM"], surface=ref["anchorReview"]["surface"]))
    payload = json.dumps(dict(**report, images=images, anchors=anchors), separators=(",", ":")).replace("<", "\\u003c")
    template = Path(__file__).with_name("extras.html").read_text()
    out.write_text(template.replace("/*DATA*/null", payload))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("replay", type=Path)
    p.add_argument("rejected", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--frames", type=Path, default=Path("frames"))
    args = p.parse_args()
    build(args.source, args.replay, args.rejected, args.frames, args.out)
