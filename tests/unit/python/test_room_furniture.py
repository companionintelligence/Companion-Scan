"""Furniture identity across measured fragments, with no model or room assets."""
import base64
from collections import Counter
import io
from itertools import permutations
from pathlib import Path
import sys
import unittest

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from room_furniture import consolidate as consolidate_groups
from room_crosscheck import projection


def consolidate(groups, frames, rows):
    return consolidate_groups(groups, frames, rows, projection, {})


def patch(left, right, height=14):
    return {(x, height, z) for x in range(left, right) for z in range(-25, -20)}


def image(visible=True):
    buf = io.BytesIO()
    # Projected samples fall in the center. A blank mask there vetoes support.
    data = Image.new("L", (192, 192))
    if visible:
        data.paste(255, (48, 80, 144, 160))
    data.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


class FurnitureTests(unittest.TestCase):
    def setUp(self):
        self.frames, self.rows = {}, {}

    def track(self, label, first, second=None):
        cells = {}
        for surface in (first, first if second is None else second):
            n = str(len(self.frames))
            cells[n] = surface
            self.frames[n] = dict(width=192, height=192, depthSource="color-frame", sha256=n,
                                  instances=[dict(label=label, maskPng=image(), confirmedBy="second", detectorScore=.85)])
            pose = dict(position=dict(x=.15*(int(n) % 2), y=1.5, z=2), rotation=dict(x=0, y=0, z=0, w=1))
            self.rows[n] = (dict(pose=pose, depth=dict(intrinsics=dict(fx=120, fy=120, cx=96, cy=96))), "")
        votes = Counter(c for s in cells.values() for c in s)
        return dict(label=label, views={n: 0 for n in cells}, _cells=cells, confidence=.85,
                    worldPos=dict(x=0, y=.725, z=-1.1), visibleSizeM=dict(x=.5, y=.3, z=.3),
                    cells5cm=[[*c, count] for c, count in sorted(votes.items())])

    def test_one_view_contacts_both_ends_without_absorbing_separate_table(self):
        a, b, c = patch(-8, -3), patch(-3, 2), patch(2, 7)
        bridge = self.track("table", a | b | c, b)
        left, right = self.track("table", a), self.track("table", c)
        chess = self.track("table", patch(8, 13))
        for parts in permutations((bridge, left, right)):
            joined, other = consolidate([*parts, chess], self.frames, self.rows)
            self.assertEqual(other, chess)
            self.assertEqual(len(joined["views"]), 6)
            self.assertEqual(joined["cells5cm"], [[*v, 2 if v in b else 3] for v in sorted(a | b | c)])
            self.assertAlmostEqual(joined["visibleSizeM"]["y"], .05)
            self.assertAlmostEqual(joined["visibleSizeM"]["x"], .75)

    def test_no_transitive_join_through_two_different_anchor_views(self):
        a, b, c = patch(-8, -3), patch(-3, 2), patch(2, 7)
        groups = [self.track("table", a | b, b | c), self.track("table", a), self.track("table", c)]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)

    def test_same_frame_or_repeated_photo_vetoes_table_join(self):
        a, b = patch(-8, -3), patch(-3, 2)
        groups = [self.track("table", a | b, b), self.track("table", a)]
        self.frames["2"]["sha256"] = self.frames["1"]["sha256"]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)

    def test_no_table_join_without_shared_height_and_a_confirmed_silhouette(self):
        a, b = patch(-8, -3), patch(-3, 2)
        groups = [self.track("table", a | b, b), self.track("table", a), self.track("table", patch(-8, -3, 16))]
        self.frames["0"]["instances"][0]["maskPng"] = image(False)
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)
        self.frames["0"]["instances"][0]["maskPng"] = image()
        del self.frames["0"]["instances"][0]["confirmedBy"]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)
        self.frames["0"]["instances"][0]["confirmedBy"] = "second"
        joined, different_height = consolidate(groups, self.frames, self.rows)
        self.assertEqual(different_height, groups[-1])
        self.assertEqual(len(joined["views"]), 4)

    def separated_tops(self):
        groups = [self.track("table", patch(-10, -5)), self.track("table", patch(5, 10))]
        # The first two cameras look straight down the room. The others
        # observe from the side. Recenter the sensor to keep the table in view.
        for n in ("2", "3"):
            self.rows[n][0]["pose"]["position"]["x"] = 3
            self.rows[n][0]["depth"]["intrinsics"]["cx"] = 210
        return groups

    def test_cross_angle_confirmation_preserves_only_measured_cells(self):
        parts = self.separated_tops()
        joined, = consolidate(parts, self.frames, self.rows)
        self.assertEqual(joined["cells5cm"], sorted(parts[0]["cells5cm"]+parts[1]["cells5cm"]))
        self.assertEqual(len(joined["views"]), 4)
        for n in ("2", "3"):
            self.rows[n] = self.rows["1"]
        self.assertEqual(consolidate(parts, self.frames, self.rows), parts)

    def test_gap_in_shared_silhouette_prevents_join(self):
        groups = self.separated_tops()
        for n in ("0", "1"):
            buf = io.BytesIO()
            data = Image.new("L", (192, 192), 255)
            data.paste(0, (84, 0, 105, 192))
            data.save(buf, "PNG")
            self.frames[n]["instances"][0]["maskPng"] = base64.b64encode(buf.getvalue()).decode()
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)

    def test_duplicate_crop_may_confirm_but_never_supply_a_missing_endpoint(self):
        groups = self.separated_tops()
        for n in ("2", "3"):
            del self.frames[n]["instances"][0]["confirmedBy"]
        self.track("table", patch(0, 5))
        self.rows["4"] = self.rows["2"]
        mask = self.frames["4"]["instances"][0]
        mask["review"] = ["weak-evidence"]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)
        mask["review"] = ["overlapping-object"]
        joined, = consolidate(groups, self.frames, self.rows)
        self.assertNotIn("4", joined["views"])
        self.frames["2"]["sha256"] = self.frames["0"]["sha256"]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)

    def test_compact_seat_disputed_in_every_complete_view_stays_in_photos(self):
        from room_crosscheck import review
        seat = self.track("sofa", patch(-6, 1))
        for frame in self.frames.values():
            frame["instances"][0].update(bboxPx=[45, 75, 145, 165], alternativeLabels=["chair"])
        self.assertEqual(review(seat, self.frames, self.rows), "conflicting-label")
        # A real sofa can be seen in a crop or have one ambiguous view.
        seat["visibleSizeM"]["z"] = 1.8
        self.assertIsNone(review(seat, self.frames, self.rows))
        seat["visibleSizeM"]["z"] = .8
        other = self.frames["1"]["instances"][0]
        other["bboxPx"][0] = 0
        self.assertIsNone(review(seat, self.frames, self.rows))
        other["bboxPx"][0] = 45
        del other["alternativeLabels"]
        self.assertIsNone(review(seat, self.frames, self.rows))

    def test_both_sides_of_sofa_need_independent_reciprocal_evidence(self):
        groups = [self.track("sofa", patch(-6, 1)), self.track("sofa", patch(0, 8))]
        joined, = consolidate(groups, self.frames, self.rows)
        self.assertEqual(len(joined["views"]), 4)
        self.frames["0"]["instances"][0]["maskPng"] = image(False)
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)
        self.frames["0"]["instances"][0]["maskPng"] = image()
        self.rows["1"] = self.rows["0"]
        self.assertEqual(consolidate(groups, self.frames, self.rows), groups)

    def test_cropped_lamp_must_cover_enough_of_both_observations(self):
        full = self.track("lamp", patch(-8, 9))
        shade = self.track("lamp", patch(-9, -4))
        joined, = consolidate([shade, full], self.frames, self.rows)
        self.assertEqual(len(joined["views"]), 4)
        part = self.track("lamp", patch(-13, -4))
        self.assertEqual(consolidate([part, full], self.frames, self.rows), [part, full])

    def test_lamps_need_substantial_repeated_depth_not_just_neighboring_shades(self):
        a, b = self.track("lamp", patch(-6, 1)), self.track("lamp", patch(0, 8))
        self.assertEqual(consolidate([a, b], self.frames, self.rows), [a, b])
        c = self.track("lamp", patch(-4, 2))
        joined, = consolidate([a, c], self.frames, self.rows)
        self.assertEqual(len(joined["views"]), 4)


if __name__ == "__main__":
    unittest.main()
