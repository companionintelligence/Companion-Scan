"""Voxel cloud agreement in the simulator frame. Measured planes also serve as training priors."""

import hashlib
import html
import json
import struct
import argparse
from pathlib import Path

import numpy as np


def inside(xz, poly):
    x, z = xz[:, 0], xz[:, 1]
    result = np.zeros(x.shape, bool)
    for a, b in zip(poly, np.roll(poly, -1, axis=0)):
        dz = b[1] - a[1]
        if abs(dz) < 1e-8:
            continue
        result ^= ((a[1] > z) != (b[1] > z)) & (x < a[0] + (z - a[1]) * (b[0] - a[0]) / dz)
    return result


def inspect_plane(points, ref, step):
    poly = np.asarray(ref["xz"])
    y = ref["elevationM"]
    origin = np.floor(poly.min(0) / step) * step
    w, h = np.ceil((poly.max(0) - origin) / step).astype(int)
    rows, cols = np.indices((h, w))
    centers = origin + (np.stack([cols, rows], -1).reshape(-1, 2) + 0.5) * step
    in_shape = inside(centers, poly)
    xz = points[:, [0, 2]]
    i, j = np.floor((xz - origin) / step).astype(int).T
    valid = (i >= 0) & (j >= 0) & (i < w) & (j < h) & inside(xz, poly)
    delta = np.full(w * h, np.inf)
    np.minimum.at(delta, i[valid] + w * j[valid], np.abs(points[valid, 1] - y))
    occupied = np.isfinite(delta) & in_shape
    count = int(sum(in_shape))
    near = (delta <= 0.1) & in_shape
    far = (delta > 0.3) & occupied

    def pct(mask):
        return round(float(np.count_nonzero(mask)) / count * 100, 2)

    stats = {
        "elevation_m": y,
        "area_reference_m2": ref["areaM2"],
        "inside_cells": count,
        "occupied_cells": int(sum(occupied)),
        "cells_with_point_pct": pct(occupied),
        "cells_with_point_within_10cm_pct": pct(near),
        "occupied_but_no_point_within_30cm_pct_of_all": pct(far),
        "median_closest_y_error_occupied_m": round(float(np.median(delta[occupied])), 3)
        if occupied.any()
        else None,
    }
    shade = np.select(
        [near, occupied & (delta <= 0.3), far, in_shape],
        ["#55d7ad", "#c7c789", "#e98860", "#394951"],
        default="none",
    ).reshape(h, w)
    return stats, shade


def draw(name, maps, step, out):
    doc = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 940 610" role="img">',
        '<rect width="940" height="610" fill="#0b1d23"/>',
        '<g font-family="system-ui, sans-serif" fill="#eaf2f4">',
    ]

    def label(x, y, text, size=16):
        doc.append(f'<text x="{x}" y="{y}" font-size="{size}">{html.escape(str(text))}</text>')

    label(26, 38, name + " · learned point coverage", 23)
    label(26, 65, "OpenXR STAGE · right is +X, down is +Z · each cell is 25 cm square")
    s = min(417 / max(grid.shape) for _, grid in maps.values())
    for k, (plane, (stats, grid)) in enumerate(maps.items()):
        x = 26 + 464 * k
        label(
            x,
            102,
            plane.title() + "   " + str(stats["cells_with_point_within_10cm_pct"]) + "% within 10 cm",
            19,
        )
        ox = x + (416 - grid.shape[1] * s) / 2
        oy = 119 + (416 - grid.shape[0] * s) / 2
        for j, i in zip(*np.nonzero(grid != "none")):
            doc.append(
                f'<rect x="{ox + i * s:.2f}" y="{oy + j * s:.2f}" width="{s * 0.94:.2f}" height="{s * 0.94:.2f}" fill="{grid[j, i]}"/>'
            )
    for idx, (name, color) in enumerate(
        [
            ("Up to 10 cm", "#55d7ad"),
            ("10 to 30 cm", "#c7c789"),
            ("Over 30 cm", "#e98860"),
            ("No points", "#394951"),
        ]
    ):
        x = 26 + 210 * idx
        doc.append(f'<rect x="{x}" y="551" width="15" height="15" fill="{color}"/>')
        label(x + 22, 565, name)
    label(
        26,
        594,
        "Smallest vertical gap to the simulator plane in each cell. Furniture and occlusion affect coverage.",
        15,
    )
    out.write_text("".join(doc) + "</g></svg>")


def check(folder, src=None):
    root = Path(folder)
    ref = root / "reference.json"
    if not ref.exists():
        reference = Path(src) / root.name / "bounds/floor-reference.json"
        data = json.loads(reference.read_text())
        assert "Simulator" in data["source"]
        ref.write_text(json.dumps(data, indent=2) + "\n")
    reference = json.loads(ref.read_text())
    raw = (root / "field-points.glb").read_bytes()
    j = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20 : 20 + j])
    accessor = doc["accessors"][0]
    n = accessor["count"]
    assert accessor["type"] == "VEC3" and accessor["componentType"] == 5126 and n > 0
    points = np.frombuffer(raw, dtype="<f4", count=3 * n, offset=28 + j).reshape(-1, 3)
    step = 0.25
    maps = {k: inspect_plane(points, reference[k], step) for k in ["floor", "ceiling"]}
    stats = {k: x[0] for k, x in maps.items()}
    floor, ceil = reference["floor"]["elevationM"], reference["ceiling"]["elevationM"]
    stats.update(
        points=n,
        step_m=step,
        frame="OpenXR STAGE, +Y up, metres",
        geometry_sha256=hashlib.sha256(raw).hexdigest(),
        reference_sha256=hashlib.sha256(ref.read_bytes()).hexdigest(),
        outside_floor_polygon_pct=round(
            100 * float((~inside(points[:, [0, 2]], np.array(reference["floor"]["xz"]))).mean()), 2
        ),
        below_floor_by_over_10cm_pct=round(100 * float((points[:, 1] < floor - 0.1).mean()), 2),
        above_ceiling_by_over_10cm_pct=round(100 * float((points[:, 1] > ceil + 0.1).mean()), 2),
    )
    if (root / "field.npz").exists():
        with np.load(root / "field.npz", allow_pickle=False) as m:
            lo = m["center"] - m["radius"]
            hi = m["center"] + m["radius"]
        poly = np.asarray(reference["floor"]["worldXYZ"])
        stats["domain"] = {
            "min": lo.tolist(),
            "max": hi.tolist(),
            "ceiling_above_field_m": round(max(ceil - float(hi[1]), 0), 3),
            "floor_below_field_m": round(max(float(lo[1]) - floor, 0), 3),
            "outside_xz_perimeter_vertices": int(
                np.sum(np.any((poly[:, [0, 2]] < lo[[0, 2]]) | (poly[:, [0, 2]] > hi[[0, 2]]), axis=1))
            ),
        }
    (root / "alignment.json").write_text(json.dumps(stats, indent=2) + "\n")
    draw(root.name, maps, step, root / "coverage.svg")
    return {p: stats[p]["cells_with_point_within_10cm_pct"] for p in ("floor", "ceiling")}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("rooms", type=Path, nargs="+")
    cli.add_argument("--simulator", type=Path, default=Path("../simulator"))
    args = cli.parse_args()
    for room in args.rooms:
        print(room, check(room, args.simulator))
