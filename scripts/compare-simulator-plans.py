"""Run the production floor-plan worker on unlabelled samples of each simulator mesh.

Use a suite from meta-scene-replay.mjs. Ground truth is read separately after
inference. Missing rooms and absent heights remain missing in the report.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import numpy as np

SAMPLES = 120_000
SEED = 1219


def sample_mesh(mesh):
    vertices = np.asarray(mesh["positions"], dtype=float).reshape(-1, 3)
    indices = np.asarray(mesh["indices"]).reshape(-1, 3)
    if (not np.isfinite(vertices).all() or not np.issubdtype(indices.dtype, np.integer)
            or indices.size == 0 or indices.min() < 0 or indices.max() >= len(vertices)):
        raise ValueError("Invalid simulator mesh")
    a, b, c = vertices[indices].transpose(1, 0, 2)
    weights = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    if not 0 < weights.sum() < np.inf:
        raise ValueError("No measurable surface")
    rng = np.random.default_rng(SEED)
    # Sample proportionally to area. Folding a unit square across its diagonal
    # makes uniform barycentric coordinates inside each selected triangle.
    ids = rng.choice(len(a), size=SAMPLES, p=weights / weights.sum())
    u, v = rng.random((2, SAMPLES, 1))
    flip = u + v > 1
    u[flip], v[flip] = 1 - u[flip], 1 - v[flip]
    return (a[ids] + (b[ids] - a[ids]) * u + (c[ids] - a[ids]) * v).astype("<f4")


def corner_errors(reference, predicted):
    """Plan-space distances, with no rescaling or best-fit alignment."""
    if len(reference) != 1 or len(predicted) != 1:
        return {}
    corners = np.asarray(reference[0]["corners"])[:, [0, 2]] * [1, -1]
    points = np.asarray(predicted[0]["polygon"])
    distances = np.linalg.norm(corners[:, None] - points, axis=2)
    offsets = np.r_[distances.min(1), distances.min(0)]
    return dict(referenceCorners=len(corners), predictedCorners=len(points),
                cornerMedianM=round(float(np.median(offsets)), 3),
                cornerWorstM=round(float(offsets.max()), 3))


def compare(source, folder):
    raw = json.loads((source / "room.json").read_text())
    if raw["units"] != "m" or raw["coordinates"] != "local-stage-right-handed-y-up":
        raise ValueError("Expected simulator stage coordinates")
    xyz = sample_mesh(raw["mesh"])
    folder.mkdir()
    header = (f"ply\nformat binary_little_endian 1.0\nelement vertex {len(xyz)}\n"
              "property float x\nproperty float y\nproperty float z\nend_header\n")
    cloud = folder / "raw.ply"
    cloud.write_bytes(header.encode("ascii") + xyz.tobytes())
    plan = folder / "plan.json"
    subprocess.run([
        sys.executable, Path(__file__).with_name("floor_plan_worker.py"),
        "--ply", cloud, "--out-json", plan, "--out-svg", folder / "plan.svg",
        "--out-dxf", folder / "plan.dxf", "--up-axis", "y", "--units", "m",
        "--transform", "1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1",
    ], check=True, timeout=120, capture_output=True)
    output = json.loads(plan.read_text())
    ref = json.loads((source / "replay.json").read_text())
    area = output["areaM2"]
    floors = [p for p in raw["planes"] if p["label"].lower() == "floor"]
    return dict(**corner_errors(floors, output["rooms"]), tag=source.name, planesM2=ref["areaM2"], pointsM2=area,
                referenceHeight=ref["ceilingHeightM"], inferredHeight=output["ceilingHeightM"],
                walls=len(output["walls"]), method=[r["method"] for r in output["rooms"]],
                errorPct=round(100 * (area / ref["areaM2"] - 1), 1) if area is not None else None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    rooms = sorted(path.parent for path in args.suite.glob("*/replay.json"))
    if not rooms:
        parser.error("Expected a Meta replay suite")
    args.output.mkdir(mode=0o700)
    results = [compare(room, args.output / room.name) for room in rooms]
    (args.output / "results.json").write_text(json.dumps(results, indent=2) + "\n")
    print(f"{sum(r['pointsM2'] is not None for r in results)}/{len(results)} closed floor plans")


if __name__ == "__main__":
    main()
