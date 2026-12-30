"""Depth registration, occlusion and multi-view invariants without model downloads."""
import base64
import hashlib
import io
from itertools import permutations
import os
from pathlib import Path
import tempfile
import sys
import unittest
from unittest.mock import Mock, patch
import zlib

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from mask_geometry import lift
import megadetector
from megadetector import animal_boxes
from scan_tag_models import ALIASES

import json


class GeometryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.frames = []
        self.lens = dict(fx=40, fy=40, cx=20, cy=20, width=40, height=40)
        self.pose = dict(position=dict(x=1, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))

    def add_frame(self, x=1, epoch=0, sensor=False, registration="color-frame", bad=False,
                  spans=((6, 16), (24, 34)), image_sha="a"*64, z=0):
        name = f"kf-{len(self.frames):05d}"
        depth = np.full((40,40), 2000, dtype="<u2")
        if bad:
            depth[:] = 0
        if sensor:
            path = self.folder / (name + ".sensor-depth.png")
            Image.fromarray(depth).save(path)
            record = dict(file=path.name, width=40, height=40, units="mm", kind="z",
                          pose={**self.pose, "position":dict(x=x+0.05, y=0, z=0)}, intrinsics=self.lens)
        else:
            path = self.folder / (name + ".depth")
            path.write_bytes(zlib.compress(depth.tobytes()))
            record = dict(file=path.name, width=40, height=40, unit="millimetre", type="uint16le",
                          registration=registration, encoding="deflate", intrinsics=self.lens)
        row = dict(file=name+".jpg", depth=record, epoch=epoch, pose={**self.pose, "position":dict(x=x, y=0, z=z)},
                   depthSha256=hashlib.sha256(path.read_bytes()).hexdigest(), intrinsics=self.lens, imageSha256=image_sha)
        with (self.folder / "keyframes.jsonl").open("a") as f:
            print(json.dumps(row), file=f)
        instances = []
        for left, right in spans:
            mask = np.zeros((40,40), dtype=bool)
            mask[15:25, left:right] = True
            buf = io.BytesIO()
            Image.fromarray(mask).save(buf, format="PNG")
            instances.append(dict(label="chair", review=[], areaPx=int(mask.sum()), detectorScore=0.8,
                                  maskPng=base64.b64encode(buf.getvalue()).decode()))
        self.frames.append(dict(file=row["file"], width=40, height=40, sha256=image_sha, instances=instances))

    def test_registered_mask_does_not_vote_for_its_own_source(self):
        self.add_frame()
        self.add_frame(x=1.03, image_sha="b"*64)
        for item, source in zip(self.frames[1]["instances"], ("registered:kf-00000.jpg", "detail:branch")):
            item["confirmation"] = source
        tags = lift(self.folder, self.frames)
        self.assertEqual(len(tags), 2)
        for tag in tags:
            self.assertEqual(list(tag["views"]), ["kf-00000.jpg"])
            self.assertTrue(all(cell[-1] == 1 for cell in tag["cells5cm"]))
        self.assertEqual(len(self.frames[1]["instances"]), 2)

    def test_crosscheck_agreement_needs_two_independent_photos(self):
        from room_crosscheck import combine, review_groups
        import copy

        for x, sha, expected in [(1, "b", 0), (1.10, "a", 0), (1.10, "b", 2)]:
            with self.subTest(position=x, image=sha):
                self.frames.clear()
                self.add_frame()
                self.add_frame(x=x, image_sha=sha*64, spans=((4, 14), (22, 32)))
                for frame in self.frames:
                    frame["elapsedMs"] = 10
                    for item in frame["instances"]:
                        item.update(label="monitor", detectorScore=0.38, predictedIoU=0.9)
                    rf = copy.deepcopy(frame)
                    for item in rf["instances"]:
                        item.update(label="tv", detectorScore=0.42, predictedIoU=None)
                    combine(frame, rf, 12)
                    self.assertEqual(len(frame["instances"]), 2)
                    self.assertEqual(frame["elapsedMs"], 20)
                    self.assertTrue(all(m["label"] == "monitor" and "confirmedBy" in m for m in frame["instances"]))
                tags = lift(self.folder, self.frames, review_groups=review_groups)
                self.assertEqual(len(tags), expected)
                if not expected:
                    self.assertIn("needs-another-view", self.frames[0]["instances"][0]["review"])

    def test_crosscheck_preserves_strong_unprompted_objects_and_refuses_changed_photos(self):
        from room_crosscheck import combine, review_groups
        for i in range(4):
            self.add_frame(x=1+0.05*i, image_sha=str(i)*64, spans=((6-i, 16-i), (24-i, 34-i)))
        for frame in self.frames:
            frame["elapsedMs"] = 10
            weak, strong = frame["instances"]
            weak.update(label="bird", detectorScore=0.40, predictedIoU=None)
            strong.update(label="bird", detectorScore=0.80, predictedIoU=None)
            evidence = dict(frame)
            frame["instances"] = []
            for changed in [dict(sha256="e"*64), dict(width=999), dict(file="other.jpg")]:
                with self.assertRaisesRegex(ValueError, "Photo changed"):
                    combine(frame, {**evidence, **changed}, 12)
            combine(frame, evidence, 12)
        tags = lift(self.folder, self.frames, review_groups=review_groups)
        self.assertEqual([o["label"] for o in tags], ["bird"])
        self.assertIn("weak-evidence", self.frames[0]["instances"][1]["review"])

    def test_crosscheck_recovers_stable_fixtures_and_vetoes_duplicate_3d_labels(self):
        from room_crosscheck import review_groups, SAM
        for i in range(4):
            self.add_frame(x=1+0.05*i, image_sha=str(i)*64, spans=((6-i, 16-i), (6-i, 16-i)))
            for item, label in zip(self.frames[-1]["instances"], ("cabinet", "shelf")):
                item.update(label=label, maskSource=SAM, detectorScore=0.36, predictedIoU=0.94)
        tags = lift(self.folder, self.frames, review_groups=review_groups)
        self.assertEqual([o["label"] for o in tags], ["cabinet"])
        self.assertIn("overlapping-object", self.frames[0]["instances"][1]["review"])

    def test_crosscheck_repeated_sam_masks_need_geometry_quality_and_independence(self):
        from room_crosscheck import review_groups, SAM
        for case, expected in (("stable", 1), ("border", 0), ("conflict", 0),
                               ("retry", 0), ("weak", 0), ("static-good-pair", 0)):
            with self.subTest(case=case):
                self.frames.clear()
                self.add_frame(spans=((6, 16),))
                second = (10, 20) if case == "border" else (4, 14)
                self.add_frame(x=1.1, image_sha=("a" if case == "retry" else "b")*64, spans=(second,))
                if case == "static-good-pair":
                    self.add_frame(image_sha="c"*64, spans=((6, 16),))
                for f in self.frames:
                    f["instances"][0].update(label="cabinet", maskSource=SAM, detectorScore=0.43, predictedIoU=0.94)
                second = self.frames[1]["instances"][0]
                if case == "conflict":
                    second["alternativeLabels"] = ["chair"]
                if case in ("weak", "static-good-pair"):
                    second["predictedIoU"] = 0.70
                tags = lift(self.folder, self.frames, review_groups=review_groups)
                self.assertEqual(len(tags), expected)
                json.dumps(tags)

    def test_crosscheck_same_label_fragments_keep_both_adjacent_objects(self):
        from room_crosscheck import review_groups, SAM
        # The two crops of the left seat share only 30% of their surface.
        # Their wider middle views overlap enough to identify the duplicate,
        # while the adjacent right seat is separate in every image.
        for i, start in enumerate((6, 10, 13, 17)):
            shift = 2*i
            self.add_frame(x=1+shift*0.05, image_sha=str(i)*64,
                           spans=((start-shift, start+10-shift), (28-shift, 38-shift)))
            for item in self.frames[-1]["instances"]:
                item.update(label="chair", maskSource=SAM, predictedIoU=0.94)
        tags = lift(self.folder, self.frames, review_groups=review_groups)
        self.assertEqual(len(tags), 2)
        self.assertEqual(sorted(len(t["views"]) for t in tags), [2, 4])
        self.assertEqual(sum("overlapping-object" in f["instances"][0]["review"] for f in self.frames), 2)
        self.assertTrue(all(not f["instances"][1]["review"] for f in self.frames))

    def test_duplicate_rank_prefers_coverage_after_two_confirmations(self):
        from room_crosscheck import duplicate_rank
        def rank(label, size, count, views):
            group = dict(label=label, cells5cm=range(size), views=range(views))
            return duplicate_rank(group, {}, {}, count)
        self.assertLess(rank("sofa", 100, 2, 3), rank("sofa", 60, 3, 3))
        self.assertLess(rank("sofa", 60, 2, 3), rank("sofa", 100, 1, 2))
        # A fitted planar surface retains the confirmation ratio tiebreak.
        self.assertLess(rank("table", 60, 3, 3), rank("table", 100, 2, 3))

    def test_duplicate_rank_uses_independent_symmetric_voxel_agreement(self):
        from room_crosscheck import duplicate_rank
        def rank(points, digest="b", offset=0.1):
            cells = {0:set(range(100)), 1:set(points)}
            frames = {0:dict(sha256="a"), 1:dict(sha256=digest)}
            rows = {n:(dict(pose={**self.pose, "position":dict(x=n*offset, y=0, z=0)}), "") for n in cells}
            group = dict(label="cabinet", views=cells, _cells=cells, cells5cm=list(cells[0] | cells[1]))
            return duplicate_rank(group, frames, rows, 0)
        self.assertLess(rank(range(10, 110)), rank(range(300)))
        self.assertLess(rank(range(10, 110)), rank(range(100), digest="a"))
        self.assertLess(rank(range(10, 110)), rank(range(100), offset=0.01))

    def _fixture(self, label, observations, *, conflict=(), clipped=False, repeat=False):
        """Synthetic 5 cm depth cells in distinct keyframes, after lifting."""
        from collections import Counter
        from room_crosscheck import review_groups, SAM

        frames, rows, cells = {}, {}, {}
        for i, (points, score) in enumerate(observations):
            name = f"kf-{i:05d}.jpg"
            mask = dict(maskSource=SAM, detectorScore=score, predictedIoU=0.98,
                        bboxPx=[0 if clipped else 1, 1, 20, 30], review=[])
            if i in conflict:
                mask["alternativeLabels"] = ["monitor"]
            frames[name] = dict(sha256=f"{0 if repeat else i:064x}", instances=[mask], width=40, height=40)
            rows[name] = (dict(scaleMode="native-metric",
                               pose={**self.pose, "position":dict(x=1+i*0.1, y=0, z=0)}), "")
            cells[name] = points
        votes = Counter(p for points in cells.values() for p in points)
        vertices = np.asarray(list(votes)) * 0.05
        group = dict(label=label, confidence=max(s for _,s in observations), _cells=cells,
                     views={n:0 for n in cells}, cells5cm=[[*p, n] for p,n in votes.items()],
                     worldPos=dict(zip("xyz", (vertices.max(0) + vertices.min(0) + 0.05) / 2)),
                     visibleSizeM=dict(zip("xyz", np.ptp(vertices, axis=0) + 0.05)))
        return review_groups([group], frames, rows)

    def test_tabletop_uses_repeated_broad_horizontal_plane_and_keeps_veto_cells(self):
        top = {(x, 15, z) for x in range(20) for z in range(10)}
        leg = {(0, y, 0) for y in range(15)}
        table, = self._fixture("table", [(top | leg, 0.7), (top, 0.7)])
        self.assertAlmostEqual(table["worldPos"]["y"], 0.75, delta=0.05)
        self.assertLess(table["visibleSizeM"]["y"], 0.16)
        self.assertIn([0, 0, 0, 1], table["cells5cm"])
        # A narrow ledge at the top of a leg cannot move the box.
        ledge = {(x, 15, 0) for x in range(40)}
        table, = self._fixture("table", [(ledge | leg, 0.7), (ledge, 0.7)])
        self.assertAlmostEqual(table["visibleSizeM"]["y"], 0.8)

    def test_repeated_broad_top_outweighs_low_angle_clutter_only_across_three_views(self):
        top = {(x, 15, z) for x in range(15) for z in range(12)}
        low = {(x, y, 0) for x in range(24) for y in range(11)}
        views = [(top | low, .70), (top, .75)]
        table, = self._fixture("table", views)
        self.assertGreater(table["visibleSizeM"]["y"], .60)
        table, = self._fixture("table", [*views, (top, .76)])
        self.assertLess(table["visibleSizeM"]["y"], .10)
        self.assertAlmostEqual(table["worldPos"]["y"], .775)
        self.assertIn([23, 0, 0, 1], table["cells5cm"])

    def test_rotated_wall_art_needs_a_clean_independent_pair_to_override_one_dispute(self):
        art = {(x, y, x) for x in range(16) for y in range(14)}
        foreground = {(x, 7, z) for x in range(8) for z in range(25, 30)}
        observations = [(art | foreground, 0.48), (art, 0.41), (art, 0.46)]
        tag, = self._fixture("painting", observations, conflict=(1,))
        self.assertAlmostEqual(tag["worldPos"]["z"], 0.4, delta=0.05)
        self.assertFalse(self._fixture("painting", observations, conflict=(1, 2)))
        self.assertFalse(self._fixture("painting", observations, repeat=True))
        horizontal = {(x, 0, z) for x in range(16) for z in range(14)}
        self.assertFalse(self._fixture("painting", [(horizontal, 0.38), (horizontal, 0.37)]))

    def test_cabinet_recovery_requires_depth_relief_and_trims_a_single_view_extension(self):
        door = {(x, y, 0) for x in range(16) for y in range(20)}
        storage = door | {(x, y, 8) for x in (0, 15) for y in range(20)}
        extra = {(x, y, 0) for x in range(16, 60) for y in range(20)}
        self.assertFalse(self._fixture("cabinet", [(door, 0.38), (door, 0.36)]))
        pair = [(storage | extra, 0.38), (storage, 0.36)]
        self.assertFalse(self._fixture("cabinet", pair, conflict=(0,)))
        cabinet, = self._fixture("cabinet", pair)
        self.assertAlmostEqual(cabinet["worldPos"]["x"], 0.40)
        self.assertAlmostEqual(cabinet["visibleSizeM"]["x"], 0.80)
        self.assertIn([58, 10, 0, 1], cabinet["cells5cm"])
        crop = {(x, y, 0) for x in range(6) for y in range(3)}
        self.assertFalse(self._fixture("cabinet", [(crop, 0.46)]*2, clipped=True))
        self.assertTrue(self._fixture("cabinet", [(crop, 0.46)]*2))

    def test_dresser_and_cabinet_require_a_unique_geometric_pair(self):
        from room_crosscheck import review_groups, SAM
        body = {(x, y, z) for x in range(12) for y in range(12) for z in (0, 6)}
        for case in ("clear", "one-conflict", "both-conflict", "ambiguous", "static",
                     "retry", "same-photo", "flat", "partial", "nearby", "weak"):
            with self.subTest(case=case):
                frames, rows, groups = {}, {}, []
                for i in range(3 if case == "ambiguous" else 2):
                    name = str(i if case != "same-photo" else 0)
                    label = "cabinet" if i else "dresser"
                    frame = frames.setdefault(name, dict(sha256=str(0 if case == "retry" else i)*64, instances=[]))
                    index = len(frame["instances"])
                    mask = dict(maskSource=SAM, detectorScore=0.37, predictedIoU=0.93 if case == "weak" else 0.98,
                                label=label, sourceLabel=label, review=[])
                    if case == "both-conflict" or case == "one-conflict" and i == 0:
                        mask["alternativeLabels"] = ["monitor"]
                    frame["instances"].append(mask)
                    x = 1 if case == "static" else 1 + i*0.25
                    rows[name] = (dict(pose={**self.pose, "position":dict(x=x, y=0, z=0)}), "")
                    cells = body
                    if case == "flat":
                        cells = {p for p in body if p[2] == 0}
                    elif case == "partial" and i:
                        cells = {p for p in body if p[0] < 5}
                    groups.append(dict(label=label, views={name:index}, confidence=0.37,
                                       worldPos=dict(x=i if case=="nearby" else 0, y=0, z=0),
                                       _cells={name:cells}, cells5cm=[[*v, 1] for v in sorted(cells)]))
                tags = review_groups(groups, frames, rows)
                if case in ("clear", "one-conflict"):
                    self.assertEqual([g["label"] for g in tags], ["cabinet"])
                    self.assertEqual(tags[0]["views"], {"0":0, "1":0})
                    self.assertEqual(tags[0]["cells5cm"], [[*v, 2] for v in sorted(body)])
                    self.assertEqual(frames["0"]["instances"][0]["label"], "cabinet")
                    self.assertEqual(frames["0"]["instances"][0]["sourceLabel"], "dresser")
                else:
                    self.assertFalse(tags)
                    self.assertEqual(frames["0"]["instances"][0]["label"], "dresser")

    def test_crosscheck_partial_surfaces_require_reciprocal_projection(self):
        from room_crosscheck import review_groups, SAM
        # Cameras see the entire bed, but depth registration only resolves
        # the left or right portion. The two depth strips share two columns.
        for case in ("overlap", "one-way", "adjacent", "opposite", "unconfirmed"):
            with self.subTest(case=case):
                partial = case in ("opposite", "adjacent", "unconfirmed")
                self.frames.clear()
                path = self.folder / "keyframes.jsonl"
                path.write_text("")
                for i in range(4):
                    offset = 2*i
                    start = 8 if i < 2 or case not in ("adjacent", "one-way") else (18 if partial else 17)
                    self.add_frame(x=1+offset*0.05, image_sha=str(i)*64,
                                   spans=((start-offset, start+20-offset),))
                    item = self.frames[-1]["instances"][0]
                    item.update(label="bed", maskSource=SAM, predictedIoU=0.95)
                    if case in ("opposite", "adjacent"):
                        item["confirmedBy"] = "rf-detr-seg-small"
                rows = [json.loads(line) for line in path.read_text().splitlines()]
                for i, row in enumerate(rows):
                    values = np.zeros((40, 40), dtype="<u2")
                    count = 10 if partial else 11
                    start = (8 if i < 2 else 28-count) - 2*i
                    values[:, start:start+count] = 2000
                    raw = zlib.compress(values.tobytes())
                    (self.folder / row["depth"]["file"]).write_bytes(raw)
                    row["depthSha256"] = hashlib.sha256(raw).hexdigest()
                path.write_text("".join(json.dumps(row)+"\n" for row in rows))
                tags = lift(self.folder, self.frames, review_groups=review_groups)
                self.assertEqual(len(tags), 1 if case in ("overlap", "opposite") else 2)
                self.assertTrue(all(len(tag["views"]) == 2 for tag in tags))
                self.assertTrue(all(max(cell[3] for cell in tag["cells5cm"]) == 2 for tag in tags))

    def test_furniture_fragments_stay_in_photos_even_when_detectors_agree(self):
        from room_crosscheck import review_groups, SAM
        for i in range(2):
            self.add_frame(x=1+i*0.1, image_sha=str(i)*64, spans=((6-2*i, 10-2*i), (24-2*i, 28-2*i)))
            for item, label in zip(self.frames[-1]["instances"], ("chair", "cup")):
                item.update(label=label, maskSource=SAM, predictedIoU=0.95, confirmedBy="rf-detr-seg-small")
                mask = np.zeros((40,40), dtype=bool)
                left = (6 if label=="chair" else 24) - 2*i
                mask[15:20, left:left+5] = True
                buf = io.BytesIO()
                Image.fromarray(mask).save(buf, format="PNG")
                item.update(areaPx=25, maskPng=base64.b64encode(buf.getvalue()).decode())
        tags = lift(self.folder, self.frames, review_groups=review_groups)
        self.assertEqual([tag["label"] for tag in tags], ["cup"])
        self.assertEqual(self.frames[0]["instances"][0]["review"], ["weak-evidence"])

    def test_triplet_needs_an_independent_third_mask(self):
        from room_crosscheck import review_groups, SAM
        for retry in (True, False):
            with self.subTest(retry=retry):
                self.frames.clear()
                for i in range(3):
                    shift = i*2
                    self.add_frame(x=1+shift*0.05, image_sha=str(1 if retry and i==2 else i)*64,
                                   spans=((8-shift, 18-shift),))
                    self.frames[-1]["instances"][0].update(
                        label="painting", maskSource=SAM, predictedIoU=0.87, detectorScore=0.41)
                tags = lift(self.folder, self.frames, review_groups=review_groups)
                self.assertEqual(len(tags), 0 if retry else 1)

    def test_only_weak_cropped_beds_need_horizontal_support(self):
        from room_crosscheck import review_groups, SAM
        # Synthetic calibrated 5 cm support. Rotate the long narrow console
        # to ensure its axis-aligned bounding box cannot make it look broad.
        for case in ("desk", "console", "rotated-console", "bed", "small-complete", "strong", "table"):
            with self.subTest(case=case):
                self.frames.clear()
                label = "table" if case == "table" else "bed"
                score = 0.9 if case == "strong" else 0.59
                rows = {}
                for i in range(2):
                    self.add_frame(x=1+i*0.1, image_sha=str(i)*64, spans=((6-i, 16-i),))
                    frame = self.frames[-1]
                    frame["instances"][0].update(label=label, maskSource=SAM, detectorScore=score,
                        confirmedBy="rf-detr-seg-small", bboxPx=[2 if case=="small-complete" else 0, 4, 24, 28])
                    rows[frame["file"]] = (dict(scaleMode="native-metric",
                        pose={**self.pose, "position":dict(x=1+i*0.1, y=0, z=0)}), "")
                width, length = (18, 40) if case == "bed" else (8, 36) if "console" in case else (14, 18)
                cells = [[x, 8, z, 2] for x in range(width) for z in range(length)]
                if case == "rotated-console":
                    cells = [[round((x-z)/np.sqrt(2)), y, round((x+z)/np.sqrt(2)), n] for x,y,z,n in cells]
                frames = {f["file"]:f for f in self.frames}
                group = dict(label=label, confidence=score, views={name:0 for name in frames}, cells5cm=cells,
                             visibleSizeM=dict(x=width*0.05, y=0.3, z=length*0.05))
                tags = review_groups([group], frames, rows)
                held = case in ("desk", "console", "rotated-console")
                self.assertEqual(len(tags), 0 if held else 1)
                self.assertEqual(self.frames[0]["instances"][0]["review"], ["weak-evidence"] if held else [])

    def test_two_nearby_chairs_and_reprojected_depth(self):
        self.add_frame()
        self.add_frame(sensor=True)
        tags = lift(self.folder, self.frames)
        self.assertEqual(len(tags), 2)
        self.assertEqual([len(t["views"]) for t in tags], [2, 2])
        for obj, x in zip(tags, [0.55,1.45]):
            self.assertAlmostEqual(obj["worldPos"]["x"], x, places=4)
            self.assertEqual(obj["worldPos"]["z"], -2)
            self.assertTrue(any(cell[3] == 2 for cell in obj["cells5cm"]))

    def test_surface_refinement_preserves_two_neighbors_and_unmodified_depth_votes(self):
        # Distinct, touching chairs and 2 mm of registration jitter about a voxel face.
        for i, z in enumerate((-.002, -.002, .002, .002)):
            shift = 2*i
            self.add_frame(x=1+shift*.05, z=z, image_sha=str(i)*64,
                           spans=((8-shift, 18-shift), (18-shift, 28-shift)))
        with patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="0"):
            baseline = lift(self.folder, self.frames)
        self.assertEqual(len(baseline), 4)
        with patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1"):
            for order in permutations(self.frames):
                tags = lift(self.folder, order)
                self.assertEqual(len(tags), 2)
                for index, tag in enumerate(tags):
                    self.assertEqual(tag["views"], {f["file"]:index for f in self.frames})
                    self.assertEqual(tag["cells5cm"], sorted(cell for old in baseline
                        if index in old["views"].values() for cell in old["cells5cm"]))

    @patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1")
    def test_surface_refinement_rejects_retry_static_and_parallel_surfaces(self):
        for count in (2, 4):
            for case in ("independent", "same-image", "static", "separate-depth"):
                with self.subTest(count=count, case=case):
                    self.frames.clear()
                    for i in range(count):
                        shift = 0 if case == "static" else 2*i
                        digest = 0 if case == "same-image" else i
                        delta = .02 if case == "separate-depth" else .002
                        self.add_frame(x=1+shift*.05, z=delta if i < count//2 else -delta,
                                       image_sha=str(digest)*64, spans=((8-shift, 18-shift),))
                    tags = lift(self.folder, self.frames)
                    self.assertEqual(len(tags), 1 if case == "independent" else 2)

    @patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1")
    def test_clipped_mask_needs_independent_measured_projections(self):
        # One crop at the edge of the frame, followed by larger views across a
        # voxel boundary. The original seed must survive different frame order.
        for case in ("match", "interior", "same-image", "static", "parallel", "one-view", "neighbor"):
            with self.subTest(case=case):
                self.frames = []
                offset = 1 if case == "interior" else 0
                self.add_frame(z=.002, image_sha="0"*64, spans=((offset, 6+offset),))
                for i in (1, 2, 3):
                    shift = 4 if case == "static" else 2*i+2
                    spans = [(shift, shift+16)]
                    if case == "neighbor" and i == 1:
                        spans.append((shift+16, shift+24))
                    # These views remain in the same 5 cm cells as the anchor,
                    # but their surfaces are too far from the crop in depth.
                    far = case == "parallel" or (case == "one-view" and i > 1)
                    self.add_frame(x=1-shift*.05, z=-.04 if far else -.002,
                                   image_sha=str(0 if case == "same-image" else i)*64, spans=spans)
                for order in (self.frames, self.frames[::-1]):
                    tags = lift(self.folder, order)
                    first = next(tag for tag in tags if "kf-00000.jpg" in tag["views"])
                    self.assertEqual(len(first["views"]), 4 if case == "match" else 1)
                    self.assertEqual(next(iter(first["views"])), "kf-00000.jpg")
                    if case == "match":
                        self.assertEqual(len(tags), 1)
                        self.assertEqual(sum(c[3] for c in first["cells5cm"]), 60+3*160)
                        self.assertEqual(len(first["cells5cm"]), 60+160)

    @patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1")
    def test_two_clipped_views_require_a_shared_witness_and_a_real_baseline(self):
        for case in ("match", "static", "retry", "one-interior", "one-distant"):
            with self.subTest(case=case):
                self.frames = []
                self.add_frame(z=.002, image_sha="0"*64, spans=((0, 6),))
                self.add_frame(x=1 if case == "static" else 1.1, z=.042 if case == "one-distant" else .002,
                               image_sha=("0" if case == "retry" else "1")*64,
                               spans=((1 if case == "one-interior" else 0, 6),))
                for i in range(3):
                    shift = 4+i*2
                    self.add_frame(x=1-shift*.05, z=-.002 if i == 0 else -.04,
                                   image_sha=str(i+2)*64, spans=((shift, shift+16),))
                trace = []
                tags = lift(self.folder, self.frames, trace=trace.append)
                self.assertEqual(len(tags), 1 if case == "match" else 2)
                proof = [event for event in trace if event["stage"] == "edge"]
                self.assertEqual(proof, [dict(stage="edge", crops=["kf-00000.jpg", "kf-00001.jpg"],
                                              anchors=["kf-00002.jpg"])] if case == "match" else [])

    @patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1")
    def test_combined_mask_across_cell_boundary_stays_in_review(self):
        for shift in range(4):
            spans = ((6, 16), (24, 34)) if shift < 2 else ((6, 34),)
            self.add_frame(x=1+shift*.05, z=.002 if shift < 2 else -.002, image_sha=str(shift)*64,
                           spans=[(l-shift, r-shift) for l, r in spans])
        trace = []
        tags = lift(self.folder, self.frames, trace=trace.append)
        self.assertEqual([t["worldPos"]["x"] for t in tags], [.55, 1.45])
        self.assertTrue(all(len(t["views"]) == 2 for t in tags))
        self.assertEqual([f["instances"][0]["review"] for f in self.frames[2:]],
                         [["spans-multiple-instances"]] * 2)
        self.assertEqual(sum(e["stage"] == "result" for e in trace), 2)
        self.assertNotIn("maskPng", json.dumps(trace))

    def test_joined_masks_do_not_swallow_neighbors_or_tag_the_gap(self):
        # Two cameras see each chair, two return one continuous mask across the gap.
        # At 2 m each image pixel covers 5 cm. Shift masks with the camera.
        for shift in range(4):
            spans = ((6, 16), (24, 34)) if shift < 2 else ((6, 34),)
            self.add_frame(x=1 + shift*0.05, spans=[(l-shift, r-shift) for l, r in spans])
        for order in permutations(range(4)):
            with self.subTest(order=order):
                frames = [self.frames[i] for i in order]
                for frame in frames:
                    for item in frame["instances"]:
                        item["review"] = []
                tags = sorted(lift(self.folder, frames), key=lambda obj: obj["worldPos"]["x"])
                self.assertEqual([t["worldPos"]["x"] for t in tags], [0.55, 1.45])
                for tag, start in zip(tags, (6, 24)):
                    self.assertEqual(tag["visibleSizeM"]["x"], 0.45)
                    self.assertEqual(len(tag["views"]), 2)
                    self.assertEqual(tag["cells5cm"],
                                     [[x, y, -40, 2] for x in range(start, start+10) for y in range(-5, 5)])
                for frame in self.frames[2:]:
                    self.assertEqual(frame["instances"][0]["review"], ["spans-multiple-instances"])
                    self.assertEqual(frame["instances"][0]["splitEvidence"],
                                     {"file": "kf-00000.jpg", "indices": [0, 1]})

    def test_overlapping_proposals_and_partial_views_are_not_separate_instances(self):
        self.add_frame(spans=((6, 16),))
        self.add_frame(spans=((6, 13), (8, 15)))
        tags = lift(self.folder, self.frames)
        self.assertEqual(len(tags), 1)
        self.assertEqual(len(tags[0]["views"]), 2)
        self.assertEqual(self.frames[1]["instances"][1]["review"], ["overlapping-same-frame"])

    def test_partial_views_can_reconcile_only_with_two_independent_common_views(self):
        # The first and last crops overlap by only 20%. Each middle crop
        # directly agrees with every other crop by at least 60%.
        for case in ("independent", "one-middle", "same-photo", "same-position", "retried-crop"):
            with self.subTest(case=case):
                self.frames = []
                for i, start in enumerate((6, 6, 10, 10, 14, 14)):
                    if i == 3 and case == "one-middle":
                        continue
                    offset = 2*(2 if i == 3 and case == "same-position" else i)
                    digest = 2 if i == 3 and case == "same-photo" else i
                    if i == 5 and case == "retried-crop":
                        digest = 0
                    self.add_frame(x=1+offset*0.05, image_sha=f"{digest:064x}",
                                   spans=[(start-offset, start-offset+10)])
                tags = lift(self.folder, self.frames)
                if case == "independent":
                    self.assertEqual(len(tags), 1)
                    self.assertEqual(len(tags[0]["views"]), 6)
                    self.assertEqual(next(iter(tags[0]["views"])), "kf-00000.jpg")
                    self.assertEqual(tags[0]["visibleSizeM"]["x"], 0.85)
                else:
                    self.assertEqual(len(tags), 2)

    def test_animal_boxes_are_normalized_center_size_and_filtered_before_sam(self):
        rows = [[0.25, 0.5, 0.5, 0.25, 0.8, 0], [0.5, 0.5, 1, 1, 0.99, 0],
                [0.5, 0.5, 0.2, 0.2, 0.99, 1], [0.5, 0.5, 0.2, 0.2, 0.99, 2],
                [0.5, 0.5, 0.2, 0.2, 0.1, 0], [float("nan"), 0.5, 0.2, 0.2, 0.8, 0]]
        self.assertEqual(animal_boxes(rows, 640, 480, 0.3),
                         (640, 480, [0.8], [[0, 180, 320, 300]], ["animal"]))

    def test_animal_detector_checks_weights_then_maps_rgb_tensor_to_source_pixels(self):
        ort = Mock()
        session = ort.InferenceSession.return_value
        session.run.return_value = [np.array([[[.5, .5, .5, .5, .75, 0], [.5, .5, .1, .1, .95, 1]]])]
        with patch.dict(sys.modules, {"onnxruntime": ort}), patch.object(megadetector, "ROOT", self.folder):
            graph = self.folder / "1/model.onnx"
            graph.parent.mkdir()
            graph.write_bytes(b"offline detector")
            with patch("sys.stderr", new=io.StringIO()), self.assertRaises(SystemExit) as unavailable:
                megadetector.AnimalDetector(Mock())
            self.assertEqual(unavailable.exception.code, 78)
            ort.InferenceSession.assert_not_called()
            with patch.object(megadetector, "MODEL_SHA256", hashlib.sha256(graph.read_bytes()).hexdigest()):
                detector = megadetector.AnimalDetector(Mock(device="cpu", label="CPU"))
        self.assertEqual(ort.InferenceSession.call_args.kwargs["providers"], ["CPUExecutionProvider"])
        photo = io.BytesIO()
        Image.new("RGB", (120, 80), (255, 0, 0)).save(photo, format="PNG")
        self.assertEqual(detector.detect(photo.getvalue(), [], .3, .3),
                         (120, 80, [.75], [[30, 20, 90, 60]], ["animal"]))
        outputs, feeds = session.run.call_args.args
        self.assertEqual(outputs, ["output0"])
        self.assertEqual(feeds["images"].shape, (1, 3, 640, 640))
        np.testing.assert_array_equal(feeds["images"][0, :, 0, 0], [1., 0., 0.])

    def test_wildlife_keeps_each_sighting_separate_even_in_identical_voxels(self):
        self.add_frame()
        self.add_frame()
        for frame in self.frames:
            for item in frame["instances"]:
                item["label"] = "animal"
        tags = lift(self.folder, self.frames, single_frame=True)
        self.assertEqual(len(tags), 4)
        self.assertTrue(all(len(t["views"]) == 1 and not t["cells5cm"] for t in tags))

    def test_panoptic_surfaces_never_lift_into_object_inventory_despite_registered_depth(self):
        self.add_frame()
        self.add_frame()
        for frame in self.frames:
            frame["instances"][0].update(label="floor-wood", review=["surface"])
        tags = lift(self.folder, self.frames)
        self.assertEqual([tag["label"] for tag in tags], ["chair"])
        self.assertEqual(len(tags[0]["views"]), 2)

    def test_repeated_unconfirmed_racks_stay_in_photo_review_with_valid_depth(self):
        self.add_frame()
        self.add_frame()
        for frame in self.frames:
            frame["instances"][0].update(label="shelving unit", review=["needs-another-view"])
        tags = lift(self.folder, self.frames)
        self.assertEqual([tag["label"] for tag in tags], ["chair"])
        for frame in self.frames:
            self.assertEqual(frame["instances"][0]["review"], ["needs-another-view"])

    def test_reject_mixed_epochs(self):
        self.add_frame()
        self.add_frame(epoch=2)
        self.assertFalse(lift(self.folder, self.frames))

    def test_unsettled_pose_does_not_produce_a_world_tag(self):
        self.add_frame()
        path = self.folder / "keyframes.jsonl"
        row = json.loads(path.read_text())
        path.write_text(json.dumps(dict(row, poseUnavailable=True))+"\n")
        self.assertFalse(lift(self.folder, self.frames))
        self.assertEqual(self.frames[0]["instances"][0]["review"], ["invalid-pose"])

    def test_different_viewpoints_without_shared_cells_are_separate(self):
        self.add_frame()
        self.add_frame(x=4)
        self.assertEqual(len(lift(self.folder, self.frames)), 4)

    def test_no_evidence_no_geometry(self):
        self.add_frame(registration="unverified")
        self.add_frame(bad=True)
        self.add_frame()
        self.frames[-1]["sha256"] = "b"*64
        self.add_frame()
        (self.folder / "kf-00003.depth").write_bytes(b"wrong")
        self.add_frame()
        for item in self.frames[-1]["instances"]:
            item["review"] = ["near-full-frame"]
        self.assertFalse(lift(self.folder, self.frames))
        self.assertEqual([f["instances"][0]["review"][0] for f in self.frames],
                         ["unregistered-depth", "sparse-depth", "changed-image", "changed-depth", "near-full-frame"])

    def test_monitor_does_not_enter_biological_shortlist(self):
        self.assertNotIn("monitor", ALIASES)
        self.assertEqual(ALIASES["potted plant"], "plant")


if __name__ == "__main__":
    unittest.main()
