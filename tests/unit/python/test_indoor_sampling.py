"""Synthetic RGB-D coverage tests. No model downloads or accelerator required."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from indoor_sampling import anchors, diversify, floor_revisit, revisit, select


class SamplingTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.manifest = self.folder / "keyframes.jsonl"
        intrinsics = dict(fx=40, fy=40, cx=20, cy=20, width=40, height=40)
        self.rows = []
        for i in range(8):
            prefix = f"kf-{i:05}"
            (self.folder / (prefix + ".depth")).write_bytes(np.full((40, 40), 2000, dtype="<u2").tobytes())
            self.rows.append(dict(file=prefix + ".jpg", intrinsics=intrinsics,
                                  pose=dict(position=dict(x=i*.12, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                                  depth=dict(file=prefix + ".depth", width=40, height=40, unit="millimetre",
                                             type="uint16le", encoding="raw", registration="color-frame",
                                             intrinsics=intrinsics)))
        self.names = [r["file"] for r in self.rows]
        self.save()

    def save(self):
        self.manifest.write_text("".join(json.dumps(row)+"\n" for row in self.rows))

    def test_only_real_separated_views_can_seed_pairs(self):
        look = np.array([0., 0., -1.])
        cells = {(0, y, 0): 1 for y in range(8)}
        view = (np.zeros(3), look, cells)
        for other in [(np.array([.04, 0., 0.]), look, cells),
                      (np.ones(3), -look, cells),
                      (np.ones(3), look, {(1, y, 0): 1 for y in range(8)})]:
            self.assertEqual(anchors([view, other], 1), [])

    def test_uncertain_surface_can_change_the_revisit(self):
        look = np.array([0., 0., -1.])
        # View B covers many new surfaces. View C sees a much smaller region from view A.
        cell = (0, 0, -1)
        views = [(np.zeros(3), look, {cell: 1.}),
                 (np.array([.2, 0, 0]), look, {(1, y, 0): 1 for y in range(8)}),
                 (np.array([.3, 0, 0]), look, {cell: 1.})]
        self.assertEqual(revisit(views, ["a", "b", "c"], [], [0], 2), [0, 1])
        slots = [(["a"], [cell], .8, 1)]
        self.assertEqual(revisit(views, ["a", "b", "c"], slots, [0], 2), [0, 2])

    def test_crowded_views_get_a_separated_downward_pair_within_budget(self):
        level = np.array([0., 0., -1.])
        down = np.array([0., -.6, -.8])
        cells = {(i, 0, 0): .12 for i in range(13)}
        # A level view scores higher for every target but shares the same clutter.
        views = [(np.zeros(3), level, cells), (np.array([.2, 0, 0]), down, cells),
                 (np.array([.4, 0, 0]), down, cells),
                 (np.array([.3, 0, 0]), level, {key: 1. for key in cells})]
        slots = [(["a"], [key], .65, 1) for key in cells]

        def pick(uncertain, budget=3):
            return revisit(views, ["a", "b", "c", "d"], uncertain, [0], budget)

        self.assertEqual(pick(slots), [0, 1, 2])
        self.assertEqual(pick(slots, 2), [0, 3])
        self.assertIn(3, pick(slots[:-1]))
        views[2] = (np.array([.21, 0, 0]), down, cells)
        self.assertIn(3, pick(slots))  # repeated camera pose cannot support the pair

    def test_widely_separated_downward_glimpses_leave_room_for_upper_surfaces(self):
        down = np.array([0., -.6, -.8])
        level = np.array([0., 0., -1.])
        low = {(i, -3, 0): .12 for i in range(13)}
        high = {(i, 2, 0): .95 for i in range(3)}
        views = [(np.zeros(3), level, low | high),
                 (np.array([.2, 0, 0]), down, low),
                 (np.array([1.5, 0, 0]), down, low),
                 (np.array([.3, 0, 0]), level, high)]
        slots = [(["a"], [key], .65, 1) for key in low | high]
        names = ["a", "b", "c", "d"]
        self.assertEqual(revisit(views, names, slots, [0], 3), [0, 1, 3])
        # With a closer supporting view, the downward pair is still useful.
        views[2] = (np.array([.6, 0, 0]), down, low)
        self.assertEqual(revisit(views, names, slots, [0], 3), [0, 1, 2])

    def test_two_repeated_views_of_the_same_surface_can_cover_another_at_two_angles(self):
        level = np.array([0., 0., -1.])
        down = np.array([0., -.6, -.8])
        cells = {(i, 1, 0): .9 for i in range(6)}
        other = {(i, 1, 1): .8 for i in range(6)}
        views = [(np.array([.1*i, 0., 0.]), level, cells) for i in range(4)]
        views += [(np.array([1., 0., 0.]), level, other),
                  (np.array([1.2, 0., 0.]), down, other)]
        original = [0, 1, 2, 3]
        slots = [(["a"], list(other), .4, 3)]
        votes = np.zeros((6, 1))
        coverage = np.array([0., 0., 0., 0., .8, .21]).reshape(-1, 1)

        def pick():
            return diversify(views, [0, 1], original, votes, slots, coverage)

        self.assertEqual(pick(), [0, 1, 4, 5])
        coverage[5, 0] = 0
        self.assertEqual(pick(), original)
        coverage[5, 0] = .21
        votes[2:4, 0] = .6
        self.assertEqual(pick(), original)
        votes[:] = 0
        views[5] = (views[4][0], down, other)
        self.assertEqual(pick(), original)  # just looking down from the same position
        views[5] = (np.array([1.2, 0., 0.]), down, other)
        views[2] = (views[2][0], level, other)
        self.assertEqual(pick(), original)  # nearby position but distinct surfaces

    def test_elevated_survey_replaces_only_unsupported_revisits_with_low_and_overhead_pair(self):
        cells = {(x, 2, 0): 1. for x in range(4)}
        high = [(np.array([x, 5., 0.]), np.array([1., 0., 0.]), cells) for x in range(4)]
        down = np.array([.6, -.8, 0.])
        views = high + [(np.array([0., 1., 0.]), down, cells),
                        (np.array([0., 3., 0.]), down, cells),
                        (np.array([2., 1., 0.]), np.array([-.6, -.8, 0.]), cells)]
        votes = np.zeros((len(views), 1))
        original = [0, 1, 2, 3]
        self.assertEqual(floor_revisit(views, [0], original, votes), [0, 4, 5, 6])
        votes[2, 0] = .1
        self.assertEqual(floor_revisit(views, [0], original, votes), [0, 2, 4, 5])
        votes[3, 0] = .1
        self.assertEqual(floor_revisit(views, [0], original, votes), original)
        votes[:] = 0
        views[5] = (views[5][0], down, {})
        self.assertEqual(floor_revisit(views, [0], original, votes), original)

    def test_odd_budget_empty_masks_and_excluded_pose(self):
        self.rows[0]["poseUnavailable"] = True
        self.save()
        original = self.manifest.read_bytes()
        picks = select(self.folder, self.names, 5)
        self.assertEqual(len(picks), 2)
        evidence = self.folder / "anchors.json"
        evidence.write_text(json.dumps({"frames": [
            dict(file=name, width=40, height=40, sha256="0"*64, instances=[]) for name in picks]}))
        final = select(self.folder, self.names, 5, evidence)
        self.assertTrue(set(picks).issubset(final))
        self.assertEqual(len(final), 5)
        self.assertEqual(sorted(set(final)), final)
        self.assertNotIn(self.names[0], final)
        self.assertEqual(self.manifest.read_bytes(), original)

    def test_fail_closed_on_mixed_tracking_missing_depth_and_unsafe_inputs(self):
        for names in [self.names + ["../kf-00001.jpg"], self.names * 2, self.names[:4]]:
            self.assertEqual(select(self.folder, names, 4), [])
        self.rows[-1]["epoch"] = 1
        self.save()
        self.assertEqual(select(self.folder, self.names, 4), [])
        self.rows[-1].pop("epoch")
        self.rows[0].pop("depth")
        self.save()
        self.assertEqual(select(self.folder, self.names, 4), [])


class PriorityTests(unittest.TestCase):
    def test_prioritize_only_a_geometry_supported_partner(self):
        weights = {(x,0,0): 1 for x in range(12)}
        look = np.array([0.,0.,-1.])
        views = [(np.array([i*.12,0,0]), look, weights if i<3 else {}) for i in range(4)]
        self.assertEqual(anchors(views,1),[0])
        self.assertEqual(anchors(views,1,{2}),[2])
        self.assertNotIn(3,anchors(views,1,{3}))


if __name__ == "__main__":
    unittest.main()
