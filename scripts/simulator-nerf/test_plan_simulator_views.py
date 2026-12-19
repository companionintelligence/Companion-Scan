"""Measured-geometry planning tests. No camera, image, visit or simulator required."""

import json
import math
from pathlib import Path
import tempfile
import unittest

import numpy as np

from plan_simulator_views import path, plan
from supplement_path import _rotation
from test_supplement_path import cube


def box(label, origin, size):
    return dict(label=label, origin=origin, box3=[0, 0, 0, *size], rotation=[0, 0, 0, 1])


def aisle():
    outline = [[0, 0], [3.4, 0], [3.4, 7.2], [0, 7.2]]
    anchors = [
        box("STORAGE", [2.65, 0, 6.2], [.50, .9, .50]),
        box("STORAGE", [1.90, 0, 6.75], [1.22, .95, .40]),
        box("STORAGE", [.50, 0, 6.8], [.50, .85, .35]),
        dict(label="WALL_ART", origin=[1.3, 1.95, 7.17]),
    ]
    return dict(floor=dict(xz=outline, elevationM=0), heightM=3), anchors, cube(hi=(3.4, 3, 7.2))


def tapered():
    outline = [[.25, 0], [3.9, 0], [3.9, 4], [0, 4], [0, 1.9]]
    anchors = [
        box("STORAGE", [2.2, 0, .08], [1.2, 1.42, .64]),
        box("STORAGE", [.05, 0, 2.8], [.35, 1.7, .7]),
        box("OTHER", [1.45, 0, 3.5], [.5, .8, .4]),
        box("LAMP", [1.2, 0, .55], [.5, 1.65, .65]),
        dict(label="WINDOW_FRAME", origin=[1.3, 1.6, 3.98]),
        dict(label="WALL_ART", origin=[.1, 1.8, 1.1]),
    ]
    return dict(floor=dict(xz=outline, elevationM=0), heightM=3), anchors, cube(hi=(3.9, 3, 4))


class GeometryViewTest(unittest.TestCase):
    def test_aisle_passes_alternate_and_look_towards_the_closest_pair(self):
        ref, anchors, mesh = aisle()
        poses = plan(ref, anchors, mesh)
        self.assertEqual(len(poses), 40)
        self.assertEqual(poses, plan(ref, anchors[::-1], mesh))
        for leg in range(4):
            start, end = poses[leg*10][0], poses[leg*10+9][0]
            self.assertGreater((end[0]-start[0])*(-1)**leg, 1.)
            self.assertLess(start[2], 6.2)
        np.testing.assert_allclose([np.linalg.norm(q) for _, q in poses], 1.)
        self.assertTrue(all(-_rotation(q)[2, 2] > 0 for _, q in poses))
        self.assertTrue(all(np.dot(a[1], b[1]) >= 0 for a, b in zip(poses, poses[1:])))

    def test_concave_room_sweeps_stay_in_the_recess_and_use_the_tall_landmark(self):
        outline = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 6], [0, 6]]
        ref = dict(floor=dict(xz=outline, elevationM=0), heightM=3)
        storage = [box("STORAGE", [.05, 0, 5.3], [.32, 1.8, .6]),
                   box("STORAGE", [3.2, 0, 1.9], [.54, .9, .53]),
                   dict(label="WINDOW_FRAME", origin=[2.3, 1.5, 5.])]
        mesh = cube(hi=(4, 3, 6))
        poses = plan(ref, storage, mesh)
        self.assertEqual(len(poses), 32)
        for head, rotation in poses:
            self.assertTrue(.2 < head[0] < 2.1 and head[2] > 3.)
            ray = [.21, .9, 5.6]-np.array(head)
            np.testing.assert_allclose(-_rotation(rotation)[:, 2], ray/np.linalg.norm(ray), atol=1e-6)
        ref['floor']['xz'] = outline[::-1]
        self.assertEqual(poses, plan(ref, storage, mesh))
        with self.assertRaises(ValueError):
            plan(ref, storage+[box("DESK", [0., 0., 3.8], [2.3, 2.1, .9])], mesh)

    def test_perimeter_views_look_across_opposing_walls_and_adapt_to_changed_furniture(self):
        ref, anchors, mesh = tapered()
        poses = plan(ref, anchors, mesh)
        self.assertEqual(len(poses), 44)
        self.assertGreater(_rotation(poses[0][1])[2, 2], .5)
        self.assertLess(_rotation(poses[-1][1])[2, 2], -.5)
        anchors[2]["origin"][2] -= .14
        changed = plan(ref, anchors, mesh)
        self.assertAlmostEqual(changed[0][0][2], poses[0][0][2]-.14)
        self.assertNotEqual(changed[-1][1], poses[-1][1])

    def test_stage_translation_and_yaw_preserve_both_surveys(self):
        delta = [4, .2, -3]
        for fixture in (aisle, tapered):
            for angle in (math.pi/2, -.63):
                ref, anchors, mesh = fixture()
                original = plan(ref, anchors, mesh)
                q = [0, math.sin(angle/2), 0, math.cos(angle/2)]
                r = _rotation(q)
                floor = ref["floor"]
                floor["xz"] = (np.insert(floor["xz"], 1, 0., axis=1) @ r.T + delta)[:, [0, 2]].tolist()
                floor["elevationM"] += delta[1]
                for anchor in anchors:
                    anchor.update(origin=(r @ anchor["origin"]+delta).tolist(), rotation=q)
                rotated = plan(ref, anchors, mesh @ r.T+delta)
                for (p, a), (point, b) in zip(original, rotated):
                    np.testing.assert_allclose(point, r @ p+delta, atol=1e-7)
                    np.testing.assert_allclose(_rotation(b), r @ _rotation(a), atol=1e-7)

    def test_rejects_unsupported_boundaries_boxes_and_mesh_between_stops(self):
        ref, anchors, mesh = aisle()
        poses = plan(ref, anchors, mesh)
        # The gap from the first to second pass clears both camera endpoints.
        middle = np.mean([poses[9][0], poses[10][0]], axis=0)
        self.assertGreater(min(np.linalg.norm(middle-p) for p, _ in poses), .25)
        extra = box("UNLABELLED", (middle-.01).tolist(), [.02]*3)
        with self.assertRaisesRegex(ValueError, "box"):
            plan(ref, anchors+[extra], mesh)
        with self.assertRaisesRegex(ValueError, "mesh"):
            plan(ref, anchors, np.vstack([mesh, cube(middle-.01, middle+.01)]))
        with self.assertRaisesRegex(ValueError, "boundary"):
            plan(dict(ref, heightM=1.8), anchors, mesh)
        with self.assertRaisesRegex(ValueError, "anchor"):
            plan(ref, [], mesh)
        with self.assertRaisesRegex(ValueError, "anchor"):
            plan(ref, [dict(anchors[0], locateResult=-1), *anchors[1:]], mesh)
        ref["floor"]["xz"][0][0] = float("nan")
        with self.assertRaisesRegex(ValueError, "outline"):
            plan(ref, anchors, mesh)

    def test_harness_requires_only_native_bounds_and_validated_mesh(self):
        ref, anchors, mesh = tapered()
        with tempfile.TemporaryDirectory() as directory:
            bounds = Path(directory) / "bounds"
            bounds.mkdir()
            vertices = mesh.reshape(-1, 3).astype("<f4")
            indices = np.arange(len(vertices), dtype="<u4")
            anchors.append(dict(label="GLOBAL_MESH", meshFile="test.bin", vertices=len(vertices),
                                indices=len(indices), origin=[0]*3, rotation=[0, 0, 0, 1],
                                locateResult=0, meshResult=0))
            (bounds / "floor-reference.json").write_text(json.dumps(ref))
            (bounds / "spaces.json").write_text(json.dumps(dict(spaces=anchors)))
            (bounds / "test.bin").write_bytes(vertices.tobytes()+indices.tobytes())
            self.assertEqual(path(directory), plan(ref, anchors, mesh))
            (bounds / "test.bin").write_bytes(b"truncated")
            with self.assertRaisesRegex(ValueError, "mesh"):
                path(directory)


if __name__ == "__main__":
    unittest.main()
