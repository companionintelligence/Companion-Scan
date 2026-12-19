#!/usr/bin/env python3
"""Unit tests for scripts/floor_plan_worker.py: its DXF writer, and which walls it finds in a walked room.

    python3 -I -B -m unittest discover -s tests/unit/python -p test_floor_plan_dxf.py

Each drawing is parsed back from its text: the sections and the layer table, the entities on each layer and how many,
their coordinates against the plan's own, what the text says about units, and that the DXF and the SVG of one plan are
the same way up. The writer uses the standard library only, so those tests run without numpy (an empty module stands
in for the import at the top of the worker). The runs of the whole worker, from a point cloud to its files, including
a DXF that cannot be written, need numpy and are skipped without it, and so are the rooms of WallsOfAWalkedRoom.
"""
import contextlib
import importlib.util
import io
import json
import math
import random
import re
import struct
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

WORKER = Path(__file__).resolve().parents[3] / "scripts" / "floor_plan_worker.py"
HAS_NUMPY = importlib.util.find_spec("numpy") is not None
LAYERS = ["0", "WALLS", "ROOMS", "DIMENSIONS", "NOTES"]


def load_worker():
    stand_in = not HAS_NUMPY and "numpy" not in sys.modules
    if stand_in:
        sys.modules["numpy"] = types.ModuleType("numpy")
    try:
        spec = importlib.util.spec_from_file_location("floor_plan_worker", WORKER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        if stand_in:
            del sys.modules["numpy"]


worker = load_worker()


# ── A small DXF reader ────────────────────────────────────────────────────────

def read_pairs(text):
    """A DXF's (group code, value) pairs. Raises on a file that is not made of pairs of lines."""
    lines = text.split("\n")
    if lines[-1] != "":
        raise ValueError("the last line is not ended")
    lines = lines[:-1]
    if len(lines) % 2:
        raise ValueError("an odd number of lines")
    return [(int(lines[i]), lines[i + 1]) for i in range(0, len(lines), 2)]


def records(pairs):
    """The pairs cut at every group code 0: (type, [(code, value), ...])."""
    out = []
    for code, value in pairs:
        if code == 0:
            out.append((value, []))
        else:
            out[-1][1].append((code, value))
    return out


class Dxf:
    def __init__(self, text):
        self.pairs = read_pairs(text)
        self.sections = {}
        order = []
        current = None
        for kind, body in records(self.pairs):
            if kind == "SECTION":
                current = dict(body[:1])[2]
                order.append(current)
                self.sections[current] = {"head": body[1:], "records": []}
            elif kind == "ENDSEC":
                current = None
            elif kind != "EOF":
                self.sections[current]["records"].append((kind, body))
        self.order = order

    def header(self):
        """{variable: {code: value}} of the HEADER section."""
        variables, name = {}, None
        for code, value in self.sections["HEADER"]["head"]:
            if code == 9:
                name = value
                variables[name] = {}
            else:
                variables[name][code] = value
        return variables

    def layers(self):
        return [dict(body)[2] for kind, body in self.sections["TABLES"]["records"] if kind == "LAYER"]

    def entities(self, kind=None, layer=None):
        found = [(k, dict(body)) for k, body in self.sections["ENTITIES"]["records"]]
        return [(k, e) for k, e in found if (kind is None or k == kind) and (layer is None or e.get(8) == layer)]

    def lines(self):
        """Each LINE on WALLS as (x1, y1, x2, y2)."""
        return [tuple(float(e[c]) for c in (10, 20, 11, 21)) for _, e in self.entities("LINE", "WALLS")]

    def polylines(self):
        """Each POLYLINE with its VERTEX points: (head, [(x, y), ...])."""
        out, open_head, points = [], None, []
        for kind, e in self.entities():
            if kind == "POLYLINE":
                open_head, points = e, []
            elif kind == "VERTEX":
                assert open_head is not None, "a VERTEX outside a POLYLINE"
                points.append((float(e[10]), float(e[20])))
            elif kind == "SEQEND":
                out.append((open_head, points))
                open_head = None
        assert open_head is None, "a POLYLINE with no SEQEND"
        return out

    def texts(self, layer):
        return [e[1] for _, e in self.entities("TEXT", layer)]


# ── Plans ─────────────────────────────────────────────────────────────────────

def wall(x1, y1, x2, y2):
    return {"x1": x1, "y1": y1, "x2": x2, "y2": y2, "lengthM": round(math.hypot(x2 - x1, y2 - y1), 3)}


# A room that is not symmetric about either axis, so a flipped or swapped drawing cannot pass: an L of walls plus two.
WALLS = [
    wall(-1.0, 0.5, 4.0, 0.5),      # 5.0, level
    wall(4.0, 0.5, 4.0, 3.5),       # 3.0, upright
    wall(4.0, 3.5, 1.0, 3.5),       # 3.0, level, drawn right to left
    wall(1.0, 3.5, -1.0, 2.0),      # 2.5, slanted
    wall(-1.0, 2.0, -1.0, 0.5),     # 1.5, upright, drawn downwards
]
ROOM = {"polygon": [[-1.0, 0.5], [4.0, 0.5], [4.0, 3.5], [1.0, 3.5], [-1.0, 2.0]], "areaM2": 13.5, "method": "convex-hull"}
BOUNDS = ((-1.3, 0.2), (4.3, 3.8))


def draw(units="m", walls=WALLS, rooms=(ROOM,), bounds=BOUNDS):
    return Dxf(worker.render_dxf(walls, list(rooms), bounds, units))


# Openings and a room name, as the job driver adds them to a plan (src/shared/floor_plan_openings.ts).
OPENINGS = [
    {"kind": "door", "wall": 0, "x1": 0.5, "y1": 0.5, "x2": 1.4, "y2": 0.5, "width": 0.9, "confidence": 0.72},
    {"kind": "window", "wall": 1, "x1": 4.0, "y1": 1.0, "x2": 4.0, "y2": 2.2, "width": 1.2, "confidence": 0.5},
]
NAMED_ROOM = {**ROOM, "suggestedName": {"name": "bedroom", "confidence": 0.68, "objects": ["bed"], "estimate": True}}


class EstimatesDrawn(unittest.TestCase):
    def test_openings_are_lines_on_their_own_layer_worded_as_estimates(self):
        dxf = Dxf(worker.render_dxf(WALLS, [NAMED_ROOM], BOUNDS, "m", OPENINGS))
        self.assertEqual(dxf.layers(), LAYERS + ["OPENINGS"])
        lines = [(float(e[10]), float(e[20]), float(e[11]), float(e[21])) for _, e in dxf.entities("LINE", "OPENINGS")]
        self.assertEqual(lines, [(o["x1"], o["y1"], o["x2"], o["y2"]) for o in OPENINGS])
        self.assertEqual(dxf.texts("OPENINGS"), ["door ~0.90 m (estimate 72%)", "window ~1.20 m (estimate 50%)"])
        self.assertEqual(dxf.texts("ROOMS"), ["possibly bedroom (estimate 68%)"])
        self.assertIn(worker.ESTIMATES_NOTE, dxf.texts("NOTES"))
        self.assertEqual(len(dxf.entities("LINE", "WALLS")), len(WALLS))

    def test_the_svg_draws_the_same_and_says_estimate(self):
        svg = worker.render_svg(WALLS, [NAMED_ROOM], BOUNDS, "m", OPENINGS)
        self.assertIn('class="opening opening-door"', svg)
        self.assertIn('class="opening opening-window"', svg)
        self.assertIn("door ~0.90 m (estimate 72%)", svg)
        self.assertIn("possibly bedroom (estimate 68%)", svg)
        self.assertIn(worker.ESTIMATES_NOTE, svg)

    def test_a_plan_in_other_units_labels_no_opening_in_metres(self):
        dxf = Dxf(worker.render_dxf(WALLS, [ROOM], BOUNDS, "session", OPENINGS[:1]))
        self.assertEqual(dxf.texts("OPENINGS"), ["door ~0.90 (estimate 72%)"])

    def test_a_plan_with_neither_draws_as_it_did(self):
        self.assertEqual(worker.render_svg(WALLS, [ROOM], BOUNDS, "m", []), worker.render_svg(WALLS, [ROOM], BOUNDS, "m"))
        self.assertEqual(worker.render_dxf(WALLS, [ROOM], BOUNDS, "m", []), worker.render_dxf(WALLS, [ROOM], BOUNDS, "m"))
        self.assertNotIn("estimate ", worker.render_svg(WALLS, [ROOM], BOUNDS, "m"))

    def test_only_known_kinds_and_names_and_finite_numbers_are_written(self):
        openings = [{**OPENINGS[0], "kind": "<script>"}, {**OPENINGS[0], "x1": float("nan")}, "door", {}]
        room = {**ROOM, "suggestedName": {"name": "<script>alert(1)</script>", "confidence": 0.5}}
        self.assertEqual(worker.render_svg(WALLS, [room], BOUNDS, "m", openings), worker.render_svg(WALLS, [ROOM], BOUNDS, "m"))
        self.assertEqual(worker.render_dxf(WALLS, [room], BOUNDS, "m", openings), worker.render_dxf(WALLS, [ROOM], BOUNDS, "m"))

    def test_from_plan_draws_a_plan_json_again_without_a_point_cloud(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            plan = {"units": "m", "walls": WALLS, "rooms": [NAMED_ROOM], "openings": OPENINGS}
            (out / "plan.json").write_text(json.dumps(plan))
            argv = [str(WORKER), "--from-plan", str(out / "plan.json"), "--out-svg", str(out / "plan.svg"),
                    "--out-dxf", str(out / "plan.dxf")]
            with mock.patch.object(sys, "argv", argv):
                worker.main()
            self.assertIn("door ~0.90 m (estimate 72%)", (out / "plan.svg").read_text())
            self.assertEqual(len(Dxf((out / "plan.dxf").read_text()).entities("LINE", "OPENINGS")), 2)
            self.assertEqual(json.loads((out / "plan.json").read_text()), plan, "the JSON is read, not written")

    def test_partial_plan_redraw_states_coverage_and_omits_north(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            plan = {"units": "m", "walls": WALLS[:2], "rooms": [], "missingCoverage": ["floor", "walls"]}
            (out / "plan.json").write_text(json.dumps(plan))
            worker.draw_from_plan(out / "plan.json", out / "plan.svg", out / "plan.dxf")
            svg = (out / "plan.svg").read_text()
            notes = " ".join(Dxf((out / "plan.dxf").read_text()).texts("NOTES"))
            self.assertNotIn(">N</text>", svg)
            for drawing in (svg, notes):
                self.assertIn("Height unavailable", drawing)
                self.assertIn("Area unavailable", drawing)

    def test_from_plan_refuses_a_file_that_is_not_a_plan_and_a_run_still_needs_its_cloud(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / "plan.json").write_text("[]")
            for argv in ([str(WORKER), "--from-plan", str(out / "plan.json"), "--out-svg", str(out / "plan.svg")],
                         [str(WORKER), "--out-svg", str(out / "plan.svg")]):
                with mock.patch.object(sys, "argv", argv), contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as stopped:
                        worker.main()
                self.assertEqual(stopped.exception.code, 2)
            self.assertFalse((out / "plan.svg").exists())


class DxfStructure(unittest.TestCase):
    def test_is_an_ascii_r12_drawing_with_the_sections_and_layers_in_order(self):
        text = worker.render_dxf(WALLS, [ROOM], BOUNDS, "m")
        text.encode("ascii")
        self.assertNotIn("\r", text)
        self.assertTrue(text.startswith("  0\nSECTION\n  2\nHEADER\n"))
        self.assertTrue(text.endswith("  0\nEOF\n"))
        dxf = Dxf(text)
        self.assertEqual(dxf.order, ["HEADER", "TABLES", "BLOCKS", "ENTITIES"])
        self.assertEqual(dxf.header()["$ACADVER"], {1: "AC1009"})
        self.assertEqual(dxf.layers(), LAYERS)
        self.assertEqual(dict(dxf.sections["TABLES"]["records"])["STYLE"][0], (2, "STANDARD"))
        # Every entity is on a layer the table declares, and nothing newer than R12 is used.
        self.assertTrue(all(e[8] in LAYERS for _, e in dxf.entities()))
        self.assertEqual({kind for kind, _ in dxf.entities()}, {"LINE", "POLYLINE", "VERTEX", "SEQEND", "TEXT"})

    def test_counts_one_line_per_wall_one_closed_polyline_per_room_and_four_dimensions(self):
        dxf = draw()
        self.assertEqual(len(dxf.entities("LINE", "WALLS")), len(WALLS))
        self.assertEqual(len(dxf.entities("POLYLINE", "ROOMS")), 1)
        self.assertEqual(len(dxf.entities("VERTEX", "ROOMS")), len(ROOM["polygon"]))
        self.assertEqual(len(dxf.entities("SEQEND", "ROOMS")), 1)
        self.assertEqual(len(dxf.entities("TEXT", "DIMENSIONS")), 4)
        self.assertEqual(len(dxf.entities("TEXT", "NOTES")), 4)

    def test_writes_the_plan_s_own_coordinates_unflipped_and_closes_each_outline(self):
        dxf = draw()
        self.assertEqual(dxf.lines(), [(w["x1"], w["y1"], w["x2"], w["y2"]) for w in WALLS])
        (head, points), = dxf.polylines()
        self.assertEqual(head[66], "1")
        self.assertEqual(head[70], "1", "closed")
        self.assertEqual(points, [tuple(p) for p in ROOM["polygon"]])
        # Flat: every z is zero.
        for _, entity in dxf.entities():
            for code in (30, 31):
                if code in entity:
                    self.assertEqual(float(entity[code]), 0.0)

    def test_extents_hold_everything_drawn(self):
        dxf = draw()
        header = dxf.header()
        lo = (float(header["$EXTMIN"][10]), float(header["$EXTMIN"][20]))
        hi = (float(header["$EXTMAX"][10]), float(header["$EXTMAX"][20]))
        for _, e in dxf.entities():
            for xc, yc in ((10, 20), (11, 21)):
                if xc in e and not (e[8] == "ROOMS" and float(e[xc]) == 0.0 and float(e[yc]) == 0.0):
                    self.assertTrue(lo[0] <= float(e[xc]) <= hi[0], (e, lo, hi))
                    self.assertTrue(lo[1] <= float(e[yc]) <= hi[1], (e, lo, hi))

    def test_a_plan_with_nothing_found_is_still_a_drawing_that_says_what_it_is(self):
        dxf = draw(walls=[], rooms=[], bounds=((0.0, 0.0), (1.0, 1.0)))
        self.assertEqual({kind for kind, _ in dxf.entities()}, {"TEXT"})
        self.assertEqual({e[8] for _, e in dxf.entities()}, {"NOTES"})
        self.assertEqual(dxf.layers(), LAYERS)

    def test_the_same_plan_gives_the_same_bytes(self):
        self.assertEqual(
            worker.render_dxf(WALLS, [ROOM], BOUNDS, "session"),
            worker.render_dxf(WALLS, [ROOM], BOUNDS, "session"),
        )


class DxfUnits(unittest.TestCase):
    def test_metres_only_for_a_metric_plan(self):
        for units, insunits, label, unit_note in (
            ("m", "6", "5.00 m", "Drawing units: metres (1 drawing unit = 1 m)"),
            ("m-estimated", "6", "5.00 m", "Drawing units: approximate metres (1 drawing unit = about 1 m)"),
            ("session", "0", "5.00", "Drawing units: AR session units, not known to be metres"),
            ("cloud", "0", "5.00", "Drawing units: point cloud units, not known to be metres"),
        ):
            with self.subTest(units=units):
                dxf = draw(units)
                self.assertEqual(dxf.header()["$INSUNITS"], {70: insunits})
                labels = dxf.texts("DIMENSIONS")
                self.assertEqual(labels[0], label, "the longest wall first")
                metric = units in ("m", "m-estimated")
                for text in labels:
                    self.assertRegex(text, r"^\d+\.\d\d m$" if metric else r"^\d+\.\d\d$")
                self.assertEqual(
                    dxf.texts("NOTES"),
                    ["Companion Scan floor plan", worker.DISCLAIMERS[units], unit_note, worker.DXF_AXES_NOTE],
                )

    def test_never_claims_survey_grade(self):
        for units in worker.DISCLAIMERS:
            with self.subTest(units=units):
                words = " ".join(draw(units).texts("NOTES")).lower()
                self.assertIn("not survey-grade", words)
                self.assertEqual(words.count("survey"), 1)


def svg_walls(svg):
    """The SVG's wall strokes as (x1, y1, x2, y2) in its pixels, y downwards."""
    pattern = r'<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="#23262b" stroke-width="6"'
    return [tuple(float(v) for v in m) for m in re.findall(pattern, svg)]


class DxfAgainstSvg(unittest.TestCase):
    """The two drawings of one plan show the same picture: SVG pixel = (100 x + a, b - 100 y)."""

    def offsets(self, walls, svg, dxf):
        (x1, y1, *_), (u1, v1, *_) = svg_walls(svg)[0], dxf.lines()[0]
        return x1 - 100 * u1, y1 + 100 * v1

    def test_walls_lie_where_the_svg_draws_them(self):
        svg = worker.render_svg(WALLS, [ROOM], BOUNDS, "m")
        dxf = draw()
        a, b = self.offsets(WALLS, svg, dxf)
        self.assertEqual(len(svg_walls(svg)), len(dxf.lines()))
        for (sx1, sy1, sx2, sy2), (x1, y1, x2, y2) in zip(svg_walls(svg), dxf.lines()):
            for got, want in ((sx1, 100 * x1 + a), (sy1, b - 100 * y1), (sx2, 100 * x2 + a), (sy2, b - 100 * y2)):
                self.assertAlmostEqual(got, want, delta=0.11)

    def test_labels_say_the_same_sit_in_the_same_place_and_read_the_same_way_round(self):
        rng = random.Random(7)
        slanted = [wall(rng.uniform(-3, 3), rng.uniform(-3, 3), rng.uniform(-3, 3), rng.uniform(-3, 3)) for _ in range(12)]
        for walls in (WALLS, *([w] for w in slanted)):
            svg = worker.render_svg(walls, [], BOUNDS, "m")
            dxf = draw(walls=walls, rooms=[])
            a, b = self.offsets(walls, svg, dxf)
            labels = re.findall(
                r'<text class="dimension" x="([-\d.]+)" y="([-\d.]+)"[^>]*rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)">'
                r'([^<]+)</text>',
                svg,
            )
            entities = dxf.entities("TEXT", "DIMENSIONS")
            self.assertEqual(len(labels), len(entities))
            for (_, _, angle, cx, cy, text), (_, e) in zip(labels, entities):
                self.assertEqual(e[1], text)
                self.assertEqual(e[72], "1", "centred")
                self.assertEqual((e[10], e[20]), (e[11], e[21]))
                # SVG turns clockwise, DXF counter-clockwise.
                self.assertAlmostEqual((float(angle) + float(e[50]) + 180) % 360 - 180, 0, delta=0.06)
                # The SVG's text is 10 px "up" from (cx, cy) in its turned frame.
                turn = math.radians(float(angle))
                px, py = float(cx) + 10 * math.sin(turn), float(cy) - 10 * math.cos(turn)
                self.assertAlmostEqual(100 * float(e[11]) + a, px, delta=0.2)
                self.assertAlmostEqual(b - 100 * float(e[21]), py, delta=0.2)
                # Never upside down.
                self.assertTrue(float(e[50]) <= 90 or float(e[50]) >= 270 or abs(float(e[50]) % 360) < 1e-6, e[50])


def box_room_ply(path, width=4.0, depth=3.0, height=2.5, step=0.02):
    """A binary PLY of a box room's floor, ceiling and walls, Y up, from (0, 0, 0)."""
    def span(length):
        return [i * step for i in range(int(round(length / step)) + 1)]

    points = []
    for x in span(width):
        for z in span(depth):
            points += [(x, 0.0, z), (x, height, z)]
    for y in span(height):
        for x in span(width):
            points += [(x, y, 0.0), (x, y, depth)]
        for z in span(depth):
            points += [(0.0, y, z), (width, y, z)]
    header = (
        "ply\nformat binary_little_endian 1.0\n"
        f"element vertex {len(points)}\nproperty float x\nproperty float y\nproperty float z\nend_header\n"
    )
    path.write_bytes(header.encode("ascii") + b"".join(struct.pack("<3f", *p) for p in points))


@unittest.skipUnless(HAS_NUMPY, "numpy is not installed for this interpreter")
class WorkerRun(unittest.TestCase):
    def run_worker(self, out, *extra):
        ply = out / "cloud.ply"
        box_room_ply(ply)
        command = [sys.executable, str(WORKER), "--ply", str(ply), "--out-json", str(out / "plan.json"),
                   "--out-svg", str(out / "plan.svg"), "--up-axis", "y", *extra]
        return subprocess.run(command, check=True, capture_output=True, text=True)

    def test_out_dxf_writes_the_json_plan_s_walls_and_room(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self.run_worker(out, "--out-dxf", str(out / "plan.dxf"), "--units", "m")
            plan = json.loads((out / "plan.json").read_text())
            dxf = Dxf((out / "plan.dxf").read_bytes().decode("ascii"))
            self.assertGreaterEqual(len(plan["walls"]), 4)
            self.assertEqual(dxf.lines(), [(w["x1"], w["y1"], w["x2"], w["y2"]) for w in plan["walls"]])
            self.assertEqual([points for _, points in dxf.polylines()],
                             [[tuple(p) for p in room["polygon"]] for room in plan["rooms"]])
            self.assertEqual(dxf.header()["$INSUNITS"], {70: "6"})
            self.assertIn(plan["disclaimer"], dxf.texts("NOTES"))
            # 4 x 3 m, drawn looking down the up axis: world x to the right, world -z up the page.
            xs = [x for line in dxf.lines() for x in (line[0], line[2])]
            ys = [y for line in dxf.lines() for y in (line[1], line[3])]
            for got, want in ((min(xs), 0.0), (max(xs), 4.0), (min(ys), -3.0), (max(ys), 0.0)):
                self.assertAlmostEqual(got, want, delta=0.1)

    def test_without_out_dxf_no_dxf_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self.run_worker(out)
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["cloud.ply", "plan.json", "plan.svg"])

    def test_a_dxf_that_cannot_be_written_is_said_and_fails_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            run = self.run_worker(out, "--out-dxf", str(out / "no-such-folder" / "plan.dxf"))
            self.assertIn("floor-plan: DXF not written:", run.stderr)
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["cloud.ply", "plan.json", "plan.svg"])

    def test_a_dxf_that_fails_part_way_is_not_left_behind(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            box_room_ply(out / "cloud.ply")
            argv = [str(WORKER), "--ply", str(out / "cloud.ply"), "--out-json", str(out / "plan.json"),
                    "--out-svg", str(out / "plan.svg"), "--out-dxf", str(out / "plan.dxf"), "--up-axis", "y"]
            said = io.StringIO()
            # A letter the file's ASCII refuses, so the write fails with the file already open.
            with mock.patch.object(worker, "render_dxf", return_value="\u00e9"), mock.patch.object(sys, "argv", argv), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(said):
                worker.main()
            self.assertIn("floor-plan: DXF not written:", said.getvalue())
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["cloud.ply", "plan.json", "plan.svg"])


def walked_cloud(room, cameras, furniture=(), noise=0.0, rays=40000):
    """The points a walk gives: each camera puts as many on what it sees near as on what it sees far.

    Boxes are (x0, y0, z0, x1, y1, z1) in metres, Y up. The room is seen from inside. `noise` is a share of the distance.
    """
    np = worker.np
    rng = np.random.default_rng(3)
    points = []
    for camera in np.asarray(cameras, dtype=float):
        way = rng.normal(size=(rays, 3))
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        reach = None
        for box in (room, *furniture):
            faces = (np.reshape(box, (2, 3)) - camera)[:, None] / way
            enters, leaves = faces.min(axis=0).max(axis=1), faces.max(axis=0).min(axis=1)
            if reach is None:
                reach = leaves
            else:
                hit = (enters < leaves) & (enters > 0)
                reach = np.where(hit, np.minimum(reach, enters), reach)
        points.append(camera + way * (reach * (1 + noise * rng.normal(size=rays)))[:, None])
    return np.concatenate(points)


@unittest.skipUnless(HAS_NUMPY, "numpy is not installed for this interpreter")
class WallsOfAWalkedRoom(unittest.TestCase):
    ROUND = [(2 + 1.1 * math.cos(a), 1.45, 1.5 + 0.8 * math.sin(a)) for a in (2 * math.pi * k / 16 for k in range(16))]

    def plan(self, cloud):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            header = (
                "ply\nformat binary_little_endian 1.0\n"
                f"element vertex {len(cloud)}\nproperty float x\nproperty float y\nproperty float z\nend_header\n"
            )
            (out / "cloud.ply").write_bytes(header.encode("ascii") + cloud.astype("<f4").tobytes())
            subprocess.run([sys.executable, str(WORKER), "--ply", str(out / "cloud.ply"), "--out-json", str(out / "plan.json"),
                            "--out-svg", str(out / "plan.svg"), "--up-axis", "y", "--units", "m"], check=True, capture_output=True)
            return json.loads((out / "plan.json").read_text())

    @staticmethod
    def dense_l():
        # Two rectangular floor panels, no ceiling cut through the inward corner.
        np = worker.np
        rng = np.random.default_rng(6924)
        ring = np.array([(0, 0), (2, 0), (2, 2), (4, 2), (4, 5), (0, 5)])
        clouds = []
        for a, b in zip(ring, np.roll(ring, -1, axis=0)):
            points = a + rng.random((6000, 1)) * (b - a)
            clouds.append(np.column_stack([points[:, 0], rng.uniform(0, 3, 6000), -points[:, 1]]))
        for h in (0, 3):
            points = rng.uniform([0, 0], [4, 5], size=(50000, 2))
            points = points[(points[:, 0] < 2) | (points[:, 1] > 2)]
            clouds.append(np.column_stack([points[:, 0], np.full(len(points), h), -points[:, 1]]))
        return np.vstack(clouds), ring

    def test_dense_l_shape_preserves_reentrant_corner_and_real_section(self):
        np = worker.np
        cloud, ring = self.dense_l()
        plan = self.plan(cloud)
        self.assertEqual(plan["rooms"][0]["method"], "supported-contour")
        polygon = np.array(plan["rooms"][0]["polygon"])
        self.assertEqual(len(polygon), 6)
        self.assertAlmostEqual(plan["areaM2"], 16, delta=.6)
        self.assertLess(np.linalg.norm(polygon[:, None] - ring, axis=2).min(1).max(), .09)
        self.assertEqual(plan["wallCount"], len(polygon))
        section = plan["section"]
        self.assertLessEqual(len(section["points"]), 4096)
        self.assertTrue(len(section["points"]) > 0)
        self.assertTrue(all(abs(x - round(x)) < .001 or abs(y - round(y)) < .001
                            for x, y in section["points"]))

    def test_diagonal_runs_keep_the_reentrant_corner_without_bridging_an_unseen_wall(self):
        np = worker.np
        cloud, _ = self.dense_l()
        c, s = math.cos(math.radians(36)), math.sin(math.radians(36))
        rotated = cloud @ np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
        self.assertAlmostEqual(self.plan(rotated)["areaM2"], 16, delta=.6)
        self.assertIsNone(self.plan(rotated[cloud[:, 0] != 4])["areaM2"])

    def test_dense_floor_and_ceiling_cannot_replace_the_missing_face(self):
        cloud, _ = self.dense_l()
        remaining = cloud[cloud[:, 0] != 4]
        self.assertIsNone(self.plan(remaining)["areaM2"])

    def test_facade_does_not_enclose_a_room(self):
        cloud, _ = self.dense_l()
        plan = self.plan(cloud[cloud[:, 0] == 4])
        self.assertIsNone(plan["areaM2"])
        self.assertIsNone(plan["ceilingHeightM"])

    def test_two_levels_with_a_stairwell_are_not_one_extruded_space(self):
        np = worker.np
        cloud, _ = self.dense_l()
        upper = cloud + [0, 3, 0]
        both = np.vstack([cloud, upper])
        stairwell = ((both[:, 0] > .5) & (both[:, 0] < 1.5) & (both[:, 2] < -2)
                     & (both[:, 2] > -4) & (both[:, 1] == 3))
        joined = self.plan(both[~stairwell])
        self.assertIsNone(joined["areaM2"])
        self.assertIsNone(joined["ceilingHeightM"])
        self.assertTrue(joined["possibleMultipleLevels"])
        for level in (cloud, upper):
            self.assertAlmostEqual(self.plan(level)["areaM2"], 16, delta=.6)

    def test_walls_and_dense_furniture_do_not_set_the_height(self):
        np = worker.np
        cloud = walked_cloud((0, 0, 0, 4, 2.5, 3), self.ROUND, rays=6000)
        walls = cloud[(cloud[:, 1] > 0.15) & (cloud[:, 1] < 2.35)]
        rng = np.random.default_rng(12)
        # More returns from two shelves than from any individual wall.
        shelves = rng.uniform([1.2, 0, 1.0], [2.4, 1, 1.8], size=(60000, 3))
        shelves[:, 1] = np.where(shelves[:, 1] < .5, .8, 1.8)
        plan = self.plan(np.vstack([walls, shelves]))
        self.assertEqual(plan["missingCoverage"], ["floor", "ceiling"])
        self.assertIsNone(plan["floorZ"])
        self.assertIsNone(plan["ceilingZ"])
        self.assertIsNone(plan["ceilingHeightM"])
        self.assertAlmostEqual(plan["areaM2"], 12, delta=.4)

    def test_wall_free_patches_cannot_establish_a_room_height(self):
        # A close-up of two horizontal shelves supports two planes, neither one a room boundary.
        points = worker.np.random.default_rng(2).uniform([0, 0, 0], [2, 1, 1.5], size=(10000, 3))
        points[:, 1] = worker.np.where(points[:, 1] < .5, .9, 1.7)
        plan = self.plan(points)
        self.assertEqual(plan["wallCount"], 0)
        self.assertEqual(plan["missingCoverage"], ["floor", "ceiling", "walls"])
        self.assertIsNone(plan["floorZ"])
        self.assertIsNone(plan["ceilingZ"])
        self.assertIsNone(plan["ceilingHeightM"])

    def test_one_horizontal_surface_does_not_imply_the_other(self):
        cloud = walked_cloud((0, 0, 0, 4, 2.5, 3), self.ROUND, rays=6000)
        for missing, select in [("floor", cloud[:, 1] > .1), ("ceiling", cloud[:, 1] < 2.4)]:
            with self.subTest(missing=missing):
                plan = self.plan(cloud[select])
                self.assertEqual(plan["missingCoverage"], [missing])
                self.assertIsNone(plan["ceilingHeightM"])
                self.assertEqual(plan["floorZ"], None if missing == "floor" else 0)
                self.assertEqual(plan["ceilingZ"], None if missing == "ceiling" else 2.5)

    def test_furnished_room_with_an_unseen_wall_has_no_invented_outline(self):
        # Side tables, shelving and a tall cabinet. Removing the back wall leaves plenty of false closing lines.
        furniture = [(.3, 0, .4, 1, .7, 1), (2.9, 0, 1.8, 3.7, .9, 2.5),
                     (1.1, 0, 2.3, 2.8, 1.9, 2.6), (3.3, 0, .2, 3.9, 2.1, .8)]
        cloud = walked_cloud((0, 0, 0, 4, 2.5, 3), [(2, 1.5, 1.4), (2.7, 1.4, 1.2)], furniture, rays=70000)
        plan = self.plan(cloud[cloud[:, 2] < 2.99])
        self.assertGreaterEqual(plan["wallCount"], 3)
        self.assertEqual(plan["missingCoverage"], ["walls"])
        self.assertEqual(plan["rooms"], [])
        self.assertIsNone(plan["areaM2"])
        self.assertIsNone(plan["perimeterM"])
        self.assertAlmostEqual(plan["ceilingHeightM"], 2.5, delta=.02)

    def test_a_room_walked_at_one_end_has_its_far_wall(self):
        cameras = [(0.8 + 3.7 * k / 15, 1.45, 1.5 + 0.4 * math.sin(k)) for k in range(16)]
        plan = self.plan(walked_cloud((0, 0, 0, 9, 2.6, 3), cameras, noise=0.005))
        self.assertAlmostEqual(plan["areaM2"], 27, delta=0.5)
        self.assertEqual(plan["wallCount"], 4)
        for wall, length in zip(plan["walls"], (9, 9, 3, 3)):
            self.assertAlmostEqual(wall["lengthM"], length, delta=0.2)

    def test_snapping_does_not_draw_a_second_dimension_on_the_same_segment(self):
        np = worker.np
        walls = [
            {"a": np.array([0., 0.]), "b": np.array([1.8, 0.]), "length": 1.8},
            {"a": np.array([.6, .10]), "b": np.array([1.2, .16]), "length": math.hypot(.6, .06)},
        ]
        self.assertEqual(len(worker.without_repeats(walls)), 2)
        snapped, _ = worker.snap_rectilinear(walls)
        self.assertEqual(len(snapped), 1)
        self.assertEqual(snapped[0]["length"], 1.8)

    def test_the_blur_of_a_noisy_cloud_is_not_a_second_wall(self):
        plan = self.plan(walked_cloud((0, 0, 0, 4, 2.5, 3), self.ROUND, noise=0.03))
        self.assertEqual(plan["wallCount"], 4)
        self.assertAlmostEqual(plan["areaM2"], 12, delta=0.3)

    def test_a_table_top_is_not_a_wall(self):
        table = (1.3, 0.72, 1.0, 2.7, 0.76, 2.0)
        plan = self.plan(walked_cloud((0, 0, 0, 4, 2.5, 3), self.ROUND, [table]))
        for wall in plan["walls"]:
            middle = (wall["x1"] + wall["x2"]) / 2, (wall["y1"] + wall["y2"]) / 2
            self.assertTrue(min(abs(middle[0]), abs(middle[0] - 4), abs(middle[1]), abs(middle[1] + 3)) < 0.1, wall)
        self.assertEqual(plan["wallCount"], 4)


if __name__ == "__main__":
    unittest.main()
