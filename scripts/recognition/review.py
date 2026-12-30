"""Build an offline review of matched, displaced and missed objects, using only completed runs."""
import argparse
from base64 import b64encode
import json
from pathlib import Path

from score import score
from views import ROOT


def build(output, runs):
    scenes = json.loads((ROOT / "environments.json").read_text())
    data = []
    for scene in scenes:
        frame = (Path("frames") / scene["name"] / "0.jpg").read_bytes()
        data.append(dict(title=scene["title"], source=scene["source"], image=b64encode(frame).decode(),
                         refs=[{k: o[k] for k in ("objectId", "label", "pixel", "bbox")}
                               for o in scene["objects"]]))
    results = []
    for title, folder, inputs in runs:
        markers = json.loads((Path(folder) / "markers.json").read_text())
        report = score(Path(inputs), markers)
        assert report == json.loads((Path(folder) / "results.json").read_text())
        for row, env in zip(report["scenes"], json.loads(Path(inputs).read_text())):
            row["proposals"] = [{k: o.get(k) for k in ("objectId", "label", "pixel", "bbox", "views", "confidence", "recognition")}
                                for o in env["objects"]]
        audit = Path(folder) / "misses.json"
        misses = json.loads(audit.read_text()) if audit.exists() else []
        results.append(dict(title=title, residuals=misses, **report))
    payload = json.dumps(dict(images=data, runs=results), separators=(",", ":")).replace("<", "\\u003c")
    template = Path(__file__).with_name("inspect.html").read_text()
    output.write_text(template.replace("/*REPORT*/null", payload))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("output", type=Path)
    p.add_argument("--run", action="append", nargs=3, required=True, metavar=("TITLE", "DIRECTORY", "SCENES"))
    args = p.parse_args()
    build(args.output, args.run)
