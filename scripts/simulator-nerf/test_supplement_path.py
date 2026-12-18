"""CPU-only checks for the default supplement and full synthetic trajectory. No simulator or image input."""

import json
import math
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from supplement_path import _guard, _Mesh, _triangles, full_path, matrix, mesh_path, path, plan


class SupplementTest(unittest.TestCase):
    reference = {
        "floor": {"xz": [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]], "elevationM": .09},
        "heightM": 8.75,
    }
    spaces = [{"box3": [0, 0, 0, 1, 1, 1], "origin": [1, .09, 1], "rotation": [0, 0, 0, 1]}]
    prior = [[[2.5, 1.56, .5], [0, 0, 0, 1]]] * 72

    def test_shallow_furniture_views_preserve_stereo_counts_and_room_clearance(self):
        poses, report = plan(self.prior, self.reference, self.spaces)
        self.assertEqual(len(poses), 16)
        self.assertEqual((report["originalPoseCount"], report["newPoseCount"]), (72, 16))
        self.assertEqual(len(report["newPositions"]), 16)
        for i, ((position, rotation), detail) in enumerate(zip(poses, report["newPositions"])):
            x, y, z = position
            self.assertTrue(0 < x < 6 and 0 < z < 5 and (x < 3 or z < 3))
            self.assertGreater(detail["minimumOutlineAndBoxClearanceM"], .15)
            self.assertAlmostEqual(np.linalg.norm(rotation), 1)
            # Check the actual OpenXR forward vector independently of the requested pitch.
            view = np.array(matrix(position + rotation))
            pitch = math.degrees(math.asin(-view[1, 2]))
            self.assertAlmostEqual(pitch, detail["pitchDegrees"])
            if i < 12:
                self.assertEqual(detail["ring"], "overhead")
                self.assertAlmostEqual(y, 4.09)
                self.assertLessEqual(pitch, -54.99)
            else:
                self.assertEqual(detail["ring"], "waist")
                self.assertAlmostEqual(y, 1.21)
                self.assertTrue(-29 < pitch < -12)

    def test_full_replays_the_prior_and_texture_pass_before_arc_and_detail(self):
        for height in (3, 8.75):
            reference = {**self.reference, "heightM": height}
            supplement, _ = plan(self.prior, reference, self.spaces)
            poses, report = plan(self.prior, reference, self.spaces, full=True)
            self.assertEqual(poses[:88], self.prior + supplement)
            self.assertEqual(len(poses), 116)
            self.assertEqual(report["newPoseCount"], 44)
            self.assertEqual((report["arc"]["first"], report["detail"]["first"]), (88, 100))
            target = np.array(report["arc"]["target"])
            for pos, q in poses[88:100]:
                ray = target - pos
                np.testing.assert_allclose(-np.array(matrix(pos + q))[:3, 2], ray / np.linalg.norm(ray), atol=1e-9)
            for i, (pos, q) in enumerate(poses[100:]):
                pitch = math.degrees(math.asin(-matrix(pos + q)[1][2]))
                if height > 5:
                    self.assertGreater(pos[1], height / 2)
                    self.assertAlmostEqual(pitch, 57 if i >= 12 else 12 if i % 3 == 1 else 0)
                else:
                    self.assertLess(pos[1], 1.12)
                    self.assertAlmostEqual(pitch, (-4, 4, -10, 10)[i % 4])

    def test_empty_room_uses_a_lateral_pass_without_claiming_a_target(self):
        poses, report = plan(self.prior, self.reference, [], full=True)
        self.assertIsNone(report["arc"]["target"])
        self.assertEqual(len({tuple(p) for p, _ in poses[88:100]}), 12)

    def test_bad_pose_and_room_data_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "rotation"):
            plan(self.prior[:-1] + [[[0, 0, 0], [0] * 4]], self.reference, [], full=True)
        with self.assertRaisesRegex(ValueError, "floor"):
            plan(self.prior, {**self.reference, "heightM": float("nan")}, [], full=True)
        for key, value in [("box3", [0] * 5), ("origin", [0, 0, float("inf")]), ("rotation", [0] * 4)]:
            with self.assertRaisesRegex(ValueError, "box"):
                plan(self.prior, self.reference, [{**self.spaces[0], key: value}], full=True)

    def test_cannot_mix_old_and_new_views_on_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source" / "Room"
            target = Path(directory) / "new" / "Room"
            for folder in (source, target):
                bounds = folder / "bounds"
                bounds.mkdir(parents=True)
                for name in ("floor.csv", "ceiling.csv", "scene.csv"):
                    (bounds / name).write_text(name)
                (bounds / "floor-reference.json").write_text(json.dumps(self.reference))
                (bounds / "spaces.json").write_text(json.dumps({"spaces": self.spaces}))
            (source / "trajectory.json").write_text(json.dumps(self.prior))
            (source / "source.jsonl").write_text("\n".join(json.dumps({"requested": p}) for p in self.prior))
            with patch.dict(os.environ, PREVIOUS_SIMULATOR=str(source.parent)):
                full = full_path(target)
                self.assertEqual(len(full), 116)
                (target / "trajectory.json").write_text(json.dumps(full))
                self.assertEqual(full_path(target), full)
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    path(target)
                full[-1][1] = [0, 0, 0, 1]
                (target / "trajectory.json").write_text(json.dumps(full))
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    full_path(target)
                (target / "trajectory.json").unlink()
                poses = path(target)
                (target / "trajectory.json").write_text(json.dumps(poses))
                self.assertEqual(path(target), poses)
                poses[-1][1] = [0, 0, 0, 1]
                (target / "trajectory.json").write_text(json.dumps(poses))
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    path(target)
                (target / "bounds" / "ceiling.csv").write_text("changed")
                with self.assertRaisesRegex(ValueError, "Mismatched ceiling"):
                    path(target)


def cube(lo=(0, 0, 0), hi=(4, 4, 4)):
    points = np.array([lo, hi], dtype=float)
    vertices = np.array([[x, y, z] for x in points[:, 0] for y in points[:, 1] for z in points[:, 2]])
    quads = [[0, 4, 6, 2], [1, 5, 7, 3], [0, 1, 3, 2], [4, 5, 7, 6], [0, 4, 5, 1], [2, 6, 7, 3]]
    return vertices[[indices for a, b, c, d in quads for indices in ([a, b, c], [a, c, d])]]


def native(bounds):
    points = cube().reshape(-1, 3)
    indices = np.arange(len(points), dtype='<u4')
    (bounds / 'mesh.bin').write_bytes(points.astype('<f4').tobytes() + indices.tobytes())
    return dict(label="GLOBAL_MESH", meshFile='mesh.bin', vertices=len(points), indices=len(indices),
                origin=[0, 0, 0], rotation=[0, 0, 0, 1], locateResult=0, meshResult=0)


class MeshPathTest(unittest.TestCase):
    def test_current_stage_mesh_validates_transform_path_and_indices(self):
        with tempfile.TemporaryDirectory() as directory:
            bounds = Path(directory)
            mesh = native(bounds)
            rotated = dict(mesh, rotation=[0, 1, 0, 0], origin=[4, 0, 4])
            np.testing.assert_allclose(_triangles(bounds, [rotated]), cube()*[-1, 1, -1] + [4, 0, 4])
            for bad in ([], [mesh, mesh], [dict(mesh, meshFile="../mesh.bin")], [dict(mesh, meshResult=-1)],
                        [dict(mesh, locateResult=-1)], [dict(mesh, indices=7)], [dict(mesh, rotation=[0]*4)]):
                with self.assertRaisesRegex(ValueError, "mesh"):
                    _triangles(bounds, bad)
            file = bounds / "mesh.bin"
            file.write_bytes(file.read_bytes()[:-4] + b'\xff'*4)
            with self.assertRaisesRegex(ValueError, "index"):
                _triangles(bounds, [mesh])

    def test_rejects_a_blocked_lens_and_an_open_image_corner(self):
        head = np.array([2., 2., 1.])
        self.assertTrue(_Mesh(cube()).clear(head, np.eye(3)))
        # Centre ray fits, right eye looks past the edge of the wall.
        cut = cube()
        cut[:2, :, 0] *= 2.01/4
        room = _Mesh(cut)
        self.assertTrue(room._enclosed(head))
        self.assertFalse(room.clear(head, np.diag([-1, 1, -1])))
        # Centre and both eyes fit but the upper corners look through the opening.
        cut = cube()
        cut[:2, :, 1] *= 2.5/4
        room = _Mesh(cut)
        self.assertTrue(room.clear(head, np.diag([-1, 1, -1])))
        self.assertFalse(room.clear(head, np.eye(3)))

    def test_rejects_solid_furniture_and_a_sloping_piece_between_probe_rays(self):
        head = np.array([2., 2., 2.])
        furniture = cube((1, 1, 1), (3, 3, 3))
        self.assertFalse(_Mesh(np.vstack((cube(), furniture))).clear(head, np.eye(3)))
        piece = head + np.array([[[.08, .07, .06], [.13, .06, .09], [.09, .12, .08]]])
        self.assertFalse(_Mesh(np.vstack((cube(), piece))).clear(head, np.eye(3)))
        # Closest point on the face interior, with all edges outside the sphere.
        sheet = head + np.array([[[-1., -1., .04], [1., -1., .04], [0., 1., .04]]])
        self.assertFalse(_Mesh(np.vstack((cube(), sheet))).clear(head, np.eye(3)))

    def test_never_changes_target_arc_or_emits_unsupported_poses(self):
        poses = [[[2., 2., 2.], [0, 0, 0, 1]]]
        furniture = dict(box3=[0, 0, 0, 1, 1, 1], origin=[1.5, 1.5, 1.5], rotation=[0, 0, 0, 1])
        ref = {"floor": {"xz": [[0, 0], [4, 0], [4, 4], [0, 4]]}}
        with self.assertRaisesRegex(ValueError, "arc"):
            _guard(poses, ref, [furniture], cube(), dict(first=0, count=1))
        with self.assertRaisesRegex(ValueError, "No mesh-supported"):
            _guard(poses, ref, [], cube(hi=(4, 1, 4)), dict(first=1, count=0))

    def test_mesh_path_relocates_unsafe_prior_without_changing_unchecked_route(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "prior" / "Room"
            target = Path(directory) / "fresh" / "Room"
            prior = [[[4.2, 1.5, 2], [0, 0, 0, 1]]] + [[[2, 1.3, 1.8], [0, 0, 0, 1]]] * 71
            for root in (source, target):
                bounds = root / "bounds"
                bounds.mkdir(parents=True)
                for name in ("floor.csv", "ceiling.csv", "scene.csv"):
                    (bounds / name).write_text(name)
            bounds = target / "bounds"
            ref = {"floor": {"xz": [[0, 0], [4.5, 0], [4.5, 4], [0, 4]], "elevationM": 0}, "heightM": 4}
            (bounds / "floor-reference.json").write_text(json.dumps(ref))
            (bounds / "spaces.json").write_text(json.dumps({"spaces": [native(bounds)]}))
            (source / "trajectory.json").write_text(json.dumps(prior))
            (source / "source.jsonl").write_text("\n".join(json.dumps({"requested": p}) for p in prior))
            with patch.dict(os.environ, PREVIOUS_SIMULATOR=str(source.parent)):
                baseline = full_path(target)
                poses = mesh_path(target)
                self.assertEqual(baseline[:72], prior)
                self.assertEqual(len(poses), 116)
                self.assertEqual(poses[1:72], prior[1:])
                self.assertEqual(poses[88:100], baseline[88:100])
                self.assertLessEqual(poses[0][0][0], 3.82)
                self.assertEqual(poses[0][0][1], prior[0][0][1])
                self.assertEqual([q for _, q in poses], [q for _, q in baseline])
                report = json.loads((target / "replay.json").read_text())["meshGuard"]
                self.assertEqual(report["adjustments"][0]["original"], prior[0][0])
                self.assertEqual(report["adjustments"][0]["chosen"], poses[0][0])
                (target / "trajectory.json").write_text(json.dumps(poses))
                self.assertEqual(mesh_path(target), poses)
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    full_path(target)


if __name__ == "__main__":
    unittest.main()
