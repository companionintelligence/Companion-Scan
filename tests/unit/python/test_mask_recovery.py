"""No checkpoint downloads. Registration needs the optional OpenCV runtime."""
import hashlib
import io
import os
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from grounded_sam2_worker import PhotoEmbeddings, _configure_registration, detect_batch, encode_instance, staged_detail
from mask_recovery import (_can_add, _can_refine, _can_segment, _detail, _foliage, _local_tracks, _packed,
                           _central_rock, _confirm_rock, _counter_recheck, _ground_crop, _ground_detail,
                           _nested_pane, _recheck_seat, _recheck_water, _recover_pipe, _split_trunks,
                           _refine, _resolve_shape, _terrain_needed, apply, bitmap, detail_crops,
                           foliage_crop, inspect_crop, retry_queries, revisit, select,
                           staged_foliage_crops, terrain_crop, towel_query)


def item(label, x, y, width, height, score=.4):
    mask = np.zeros((200, 320), dtype=bool)
    mask[y:y+height, x:x+width] = True
    return encode_instance(dict(label=label, confidence=score), mask, .85)


def frame(name, raw, *items):
    return dict(width=320, height=200, file=name, sha256=hashlib.sha256(raw).hexdigest(),
                instances=list(items), elapsedMs=0)


class MaskRecoveryTests(unittest.TestCase):
    def test_crossing_stone_requires_independent_local_tracks_and_a_tight_new_outline(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        stump = item("tree stump", 132, 80, 50, 40, .53)
        photo = np.random.default_rng(2).integers(0, 255, size=(200, 320), dtype=np.uint8)
        proposal = dict(label="rock", confidence=.6, bbox=[132, 80, 50, 40])
        candidate = item("rock", 132, 80, 50, 40, .60)
        misplaced = item("rock", 100, 90, 50, 40, .60)
        crop = _central_rock(["tree stump", "rock"], [stump], 320, 200)
        self.assertEqual(crop[0], (80, 50, 240, 150))
        self.assertIsNone(_central_rock(["tree stump"], [stump], 320, 200))
        witness = frame("other", b"other", candidate)
        seeds = np.array([(x, y) for x in range(145, 149) for y in range(100, 104)])
        for tracked, mask, focus, expected in [(True, candidate, [], "rock"), (False, candidate, [], "tree stump"),
                                                (True, misplaced, [], "tree stump"),
                                                (True, candidate, ["tree stump"], "tree stump")]:
            target = frame("one", b"", stump)
            with patch("mask_recovery._alignment", return_value=(np.eye(3), seeds)), \
                    patch("mask_recovery._local_tracks", return_value=tracked):
                _confirm_rock(target, b"", crop, (photo,), [(witness, (photo,))], cv2,
                              Mock(return_value=[proposal]), Mock(return_value=(320, 200, [mask])), .30, focus)
            self.assertEqual(target["instances"][0]["label"], expected)
            if expected == "rock":
                self.assertEqual(target["instances"][0]["confirmation"], "registered:other")

        target = frame("one", b"", stump, candidate)
        with patch("mask_recovery._supports_rock", return_value="other"):
            _confirm_rock(target, b"", crop, (photo,), [], cv2, Mock(return_value=[proposal]),
                          Mock(return_value=(320, 200, [candidate])), .30, [])
        self.assertEqual(target["instances"][0]["label"], "tree stump")

    def test_subtle_stumps_need_terrain_context_and_an_uncontested_sam_outline(self):
        trunks = [item("tree trunk", x, 0, 14, 145) for x in (5, 80, 285)]
        ground = item("forest path", 0, 106, 320, 94, .35)
        subjects = [ground, *trunks]
        labels = ["tree stump"]
        self.assertFalse(_ground_crop(labels, trunks, 320, 200))
        self.assertFalse(_ground_crop([], subjects, 320, 200))
        crop, = _ground_crop(labels, subjects, 320, 200)
        self.assertIn(crop, _ground_crop(labels, subjects, 320, 200, staged=True))
        proposal = dict(label="tree stump", bbox=[130, 150, 25, 20], confidence=.36)
        actual = item("tree stump", 130, 150, 25, 20, .36)
        detail = Mock(return_value=[proposal])
        for extra, mask, expected in [([], actual, True), ([], dict(actual, predictedIoU=.53), False),
                                      ([item("rock", 130, 150, 24, 20)], actual, False),
                                      ([], item("tree stump", 130, 155, 16, 45), False)]:
            target = frame("one", b"", *subjects, *extra)
            _ground_detail(target, b"", crop, .30, None, detail, Mock(return_value=(320, 200, [mask])),
                           encode_instance, [], 12)
            self.assertEqual(any(m["label"] == "tree stump" for m in target["instances"]), expected)
        target = frame("one", b"", *subjects)
        segment = Mock()
        _ground_detail(target, b"", crop, .30, None, detail, segment, encode_instance, [], len(subjects))
        segment.assert_not_called()

    def test_counter_needs_context_and_avoids_stealing_focused_or_stronger_masks(self):
        shelf = item("shelf", 40, 65, 80, 80, .39)
        mask = dict(shelf, label="counter", detectorScore=.37)
        checks = [dict(label=name, confidence=score, bbox=[40, 65, 80, 80])
                  for name, score in [("glass display case", .6), ("bar stool", .43),
                                      ("checkout counter", .37), ("reception desk", .35)]]
        for focus, others, evidence, expected in [([], [], checks, True), (["shelf"], [], checks, False),
                                                  ([], [mask], checks, False), ([], [], checks[:-1], False),
                                                  ([], [], checks[1:], False)]:
            target = frame("one", b"", shelf, *others)
            _counter_recheck(target, b"", evidence, Mock(return_value=(320, 200, [mask])), focus, .30)
            self.assertEqual(target["instances"][0]["label"], "counter" if expected else "shelf")
            if expected:
                self.assertEqual(target["instances"][0]["alternative"]["label"], "shelf")

    def test_seat_tile_keeps_the_original_box_and_avoids_other_seats(self):
        mask = item("stool", 60, 105, 40, 90, .6)
        support = bitmap(mask).copy()
        support[110:130, 65:90] = False
        old = encode_instance(dict(label="stool", confidence=.6), support, .71)
        neighbour = item("stool", 50, 105, 25, 90)
        buf = io.BytesIO()
        Image.new("RGB", (320, 200)).save(buf, format="PNG")
        tile = encode_instance(dict(label="stool", confidence=.6), bitmap(mask)[100:, :160], .85)
        for candidate, expected in [(tile, True), (dict(tile, predictedIoU=.74), False)]:
            target = frame("one", b"", old, neighbour)
            segment = Mock(return_value=(160, 100, [candidate]))
            _recheck_seat(target, buf.getvalue(), segment, encode_instance)
            self.assertEqual(segment.call_args.args[1][2][0]["bbox"], [60, 5, 40, 90])
            pixels = bitmap(target["instances"][0])
            self.assertEqual(bool(pixels[115, 80]), expected)
            self.assertFalse(pixels[115, 70])
            self.assertTrue(pixels[support].all())

    def test_consolidate_pane_only_with_a_second_pane_and_a_distinct_registered_pipe(self):
        parent = item("window", 180, 30, 100, 120, .65)
        top = item("window", 180, 30, 100, 51, .32)
        bottom = item("window", 180, 92, 100, 55, .34)
        pipe = item("pipe", 100, 30, 8, 135, .43)
        self.assertIsNone(_nested_pane([parent, top]))
        self.assertIsNone(_nested_pane([parent, top, top]))
        self.assertIsNone(_nested_pane([parent, top, dict(bottom, review=["needs-another-view"])]))
        pair = _nested_pane([parent, top, bottom])
        self.assertEqual(pair, (0, 1))
        for matches in [True, False]:
            target = frame("one", b"", parent, top, bottom)
            pixels = bitmap(pipe)
            if not matches:
                pixels = np.roll(pixels, 7, axis=1)
            prompt = dict(label="pipe", confidence=.43, bbox=[100, 30, 8, 135], projection=pixels,
                          confirmation="registered:other")
            with patch("mask_recovery._tile_mask", return_value=pipe):
                _recover_pipe(target, b"", pair, [prompt], None, encode_instance, ["window"], 3)
            self.assertEqual(len(target["instances"]), 3)
            if matches:
                merged, second, addition = target["instances"]
                self.assertEqual(merged["pane"], top)
                self.assertEqual(second, bottom)
                self.assertEqual(addition["confirmation"], "registered:other")
                np.testing.assert_array_equal(bitmap(merged), bitmap(parent) | bitmap(top))
            else:
                self.assertEqual(target["instances"], [parent, top, bottom])

    def test_reflection_requires_direct_registration_and_matching_local_sam(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        photo = np.random.default_rng(3).integers(120, 255, size=(200, 320), dtype=np.uint8)
        old = dict(item("pond", 5, 102, 309, 60, .65), predictedIoU=.66)
        precise = item("pond", 40, 93, 234, 56, .65)
        source = frame("second", b"2", precise)
        indirect = frame("third", b"3", dict(precise, confirmation="registered:other"))
        prompt = dict(label="pond", confidence=.65, bbox=[40, 93, 234, 56],
                      projection=bitmap(precise), confirmation="registered:second")
        for witness, matches, result, expected in [(source, [prompt], precise, True), (source, [], precise, False),
                                                    (indirect, [prompt], precise, False),
                                                    (source, [prompt], item("pond", 40, 30, 234, 56), False),
                                                    (source, [prompt], dict(precise, predictedIoU=.84), False)]:
            target = frame("one", b"1", old)
            with patch("mask_recovery.project", return_value=matches), patch("mask_recovery._describe"):
                _recheck_water(target, b"", (photo,), [(witness, (photo,))],
                               Mock(return_value=(320, 200, [result])), cv2)
            self.assertEqual(target["instances"][0].get("confirmation"), "registered:second" if expected else None)

    def test_split_needs_two_independent_registered_stem_pairs_and_room_for_both(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        photo = np.random.default_rng(1).integers(0, 255, size=(200, 320), dtype=np.uint8)
        left = item("tree trunk", 70, 10, 12, 185, .55)
        right = item("tree trunk", 84, 10, 12, 185, .55)
        joined = item("tree trunk", 70, 10, 26, 185, .52)
        def pair(sha):
            return [(.4, stem, photo, (np.eye(3), None), {"file": sha, "sha256": sha}, j)
                    for j, stem in enumerate((left, right))]
        for second, limit, expected in [("b", 2, 2), ("b", 1, 1), ("a", 2, 1)]:
            target = frame("one", b"", joined)
            with patch("mask_recovery._local_tracks", return_value=True):
                _split_trunks(target, photo, pair("a") + pair(second), cv2, encode_instance, limit)
            self.assertEqual(len(target["instances"]), expected)
            if expected == 2:
                a, b = target["instances"]
                self.assertTrue(a["confirmation"].startswith("registered:"))
                np.testing.assert_array_equal(bitmap(a) | bitmap(b), bitmap(joined))
                self.assertFalse(np.any(bitmap(a) & bitmap(b)))

    def test_dedicated_worker_disables_nested_threads_but_respects_user_setting(self):
        cv2 = Mock()
        with patch.dict(os.environ, {"OPENCV_FOR_THREADS_NUM": "2"}):
            _configure_registration(cv2, 5)
        with patch.dict(os.environ, clear=True):
            _configure_registration(cv2, 1)
            cv2.setNumThreads.assert_not_called()
            _configure_registration(cv2, 5)
            cv2.setNumThreads.assert_called_once_with(0)

    def test_detail_crops_need_direct_context_and_bounded_staging(self):
        pipe = item("pipe", 112, 20, 15, 140)
        side = item("pipe", 2, 20, 10, 150)
        self.assertFalse(detail_crops(["pipe"], [side, side], 320, 200))
        self.assertFalse(detail_crops(["pipe"], [side, dict(pipe, confirmation="registered:a")], 320, 200))
        self.assertFalse(detail_crops(["pipe"], [pipe, side], 1601, 200))
        self.assertEqual(detail_crops(["pipe"], [pipe, side], 320, 200), [((80, 50, 240, 150), {"pipe": "pipe"})])
        rocks = [item("rock", x, 100, 20, 30) for x in (30, 60)]
        shrub = item("bush", 10, 100, 120, 80)
        self.assertFalse(detail_crops(["moss"], rocks, 320, 200))
        self.assertFalse(detail_crops(["rock"], [*rocks, shrub], 320, 200))
        staged = detail_crops(["moss"], [*rocks, shrub], 320, 200, staged=True)
        self.assertEqual(len(staged), 2)
        self.assertEqual(detail_crops(["moss"], [*rocks, shrub], 320, 200), staged[:1])

    def test_detail_requires_detector_color_and_original_sam_and_respects_limit(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        bush = item("bush", 10, 90, 50, 90)
        mask = item("moss", 20, 80, 120, 100)
        crop = ((0, 60, 160, 180), {"moss": "moss"})
        detail = Mock(return_value=[dict(label="moss", bbox=[20, 80, 120, 100], confidence=.4)])
        segment = Mock(return_value=(320, 200, [mask]))
        for color, limit, accepted in [((80, 120, 40), 3, True), ((20, 20, 20), 3, False),
                                       ((80, 120, 40), 1, False)]:
            photo = frame("one", b"x", bush)
            buf = io.BytesIO()
            Image.new("RGB", (320, 200), color).save(buf, format="PNG")
            _detail(photo, buf.getvalue(), crop, .30, cv2, detail, segment, encode_instance, limit)
            self.assertEqual(len(photo["instances"]), 1 + accepted)
            if accepted:
                self.assertEqual(photo["instances"][-1]["confirmation"], "detail:moss")
                np.testing.assert_array_equal(bitmap(photo["instances"][-1]), bitmap(mask) & ~bitmap(bush))

    def test_rail_and_rock_closeups_are_bounded_by_local_context(self):
        low = item("railing", 200, 155, 110, 45)
        high = item("railing", 20, 10, 90, 55)
        self.assertFalse(detail_crops(["railing"], [high], 320, 200))
        self.assertFalse(detail_crops(["railing"], [low, high], 320, 200))
        crops = detail_crops(["railing"], [low], 320, 200)
        self.assertEqual(crops, [((160, 50, 320, 150), {"railing": "railing"})])
        self.assertIn(crops[0], detail_crops(["railing"], [low], 320, 200, staged=True))
        trunk = item("tree trunk", 60, 0, 20, 140)
        rocks = [item("rock", x, 100, 20, 30) for x in (30, 60, 100)]
        self.assertFalse(detail_crops(["rock"], rocks, 320, 200))
        self.assertFalse(detail_crops(["rock"], [trunk, *rocks[:-1]], 320, 200))
        crops = detail_crops(["rock"], [trunk, *rocks], 320, 200)
        self.assertEqual(len(crops), 1)
        self.assertIsNone(crops[0][1]["tree trunk"])

    def test_tree_detail_preserves_a_preexisting_neighbour(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        trees = [item("tree", x, 20, 28, 160) for x in (50, 90, 160)]
        photo = frame("one", b"x", *trees)
        crop, = detail_crops(["tree"], trees, 320, 200)
        self.assertIn(crop, detail_crops(["tree"], trees, 320, 200, staged=True))
        mask = item("tree", 0, 20, 74, 160)
        detail = Mock(return_value=[dict(label="tree", bbox=[0, 20, 74, 160], confidence=.4)])
        segment = Mock(return_value=(320, 200, [mask]))
        _detail(photo, b"x", crop, .30, cv2, detail, segment, encode_instance, 12)
        recovered = photo["instances"][-1]
        self.assertEqual(recovered.get("confirmation"), "detail:tree")
        np.testing.assert_array_equal(bitmap(recovered), bitmap(mask) & ~bitmap(trees[0]))
        self.assertEqual(photo["instances"][:-1], trees)
        self.assertFalse(detail_crops(["tree"], photo["instances"], 320, 200))

    def test_kitchen_crop_requires_a_clear_unoccupied_side_of_a_tall_appliance(self):
        labels = ["refrigerator", "cabinet"]
        fridge = item("refrigerator", 99, 18, 75, 154, .75)
        left = item("cabinet", 25, 90, 70, 78, .74)
        right = item("cabinet", 179, 10, 65, 125, .70)
        crops = detail_crops(labels, [fridge, left], 320, 200)
        self.assertEqual(len(crops), 1)
        self.assertIn(crops[0], detail_crops(labels, [fridge, left], 320, 200, staged=True))
        self.assertFalse(detail_crops(["refrigerator"], [fridge, left], 320, 200))
        self.assertFalse(detail_crops(labels, [fridge], 320, 200))
        self.assertFalse(detail_crops(labels, [fridge, left, right], 320, 200))
        self.assertFalse(detail_crops(labels, [dict(fridge, review=["needs-another-view"]), left], 320, 200))
        self.assertFalse(detail_crops(labels, [dict(fridge, confirmation="registered:a"), left], 320, 200))
        self.assertFalse(detail_crops(labels, [item("refrigerator", 99, 10, 60, 44), left], 320, 200))

    def test_overhead_panel_focuses_the_free_side_below_the_top_row(self):
        fridge = item("refrigerator", 105, 65, 64, 130, .75)
        left = item("cabinet", 35, 70, 70, 115, .68)
        overhead = item("cabinet", 168, 0, 65, 48)
        self.assertEqual(detail_crops(["cabinet"], [fridge, left], 320, 200)[0][0], (107, 0, 320, 150))
        for upper, expected in [(overhead, 50), (dict(overhead, review=["near-full-frame"]), 0),
                                (item("cabinet", 250, 0, 64, 48), 0)]:
            subjects = [fridge, left, upper]
            crop, = detail_crops(["cabinet"], subjects, 320, 200)
            self.assertEqual(crop[0], (107, expected, 320, 150))
        boxes = [dict(label="refrigerator", bbox=[105, 65, 64, 130]),
                 dict(label="cabinet", bbox=[35, 70, 70, 115]),
                 dict(label="cabinet", bbox=[168, 0, 65, 48])]
        staged = detail_crops(["cabinet"], boxes, 320, 200, staged=True)
        self.assertEqual(len(staged), 2)
        self.assertIn(detail_crops(["cabinet"], [fridge, left, overhead], 320, 200)[0], staged)

    def test_cabinet_front_must_be_adjacent_distinct_and_photo_only(self):
        fridge = item("refrigerator", 99, 18, 75, 154, .75)
        left = item("cabinet", 25, 90, 70, 78, .74)
        right = item("cabinet", 179, 10, 65, 125, .70)
        crop, = detail_crops(["cabinet"], [fridge, left], 320, 200)
        for candidate, limit, gain in [(right, 3, 1), (right, 2, 0), (left, 3, 0),
                                       (dict(right, predictedIoU=.63), 3, 0),
                                       (item("cabinet", 252, 10, 65, 125), 3, 0),
                                       (item("cabinet", 110, 50, 65, 125), 3, 0)]:
            photo = frame("one", b"x", fridge, left)
            detail = Mock(return_value=[dict(label="cabinet", bbox=[179, 10, 65, 125],
                                              confidence=candidate["detectorScore"], confirmation="crop:cabinet door")])
            segment = Mock(return_value=(320, 200, [candidate]))
            _detail(photo, b"x", crop, .30, None, detail, segment, encode_instance, limit)
            self.assertEqual(len(photo["instances"]), 2 + gain)
            if gain:
                self.assertEqual(photo["instances"][-1]["confirmation"], "detail:cabinet")

    def test_overexposed_weak_sightings_need_another_view(self):
        buf = io.BytesIO()
        pixels = np.zeros((200, 320), dtype=np.uint8)
        pixels[20:110, 30:140] = 250
        Image.fromarray(pixels).save(buf, format="PNG")
        raw = buf.getvalue()
        towel = item("towel", 30, 20, 110, 90, .34)
        for tag, held in [(towel, True), (dict(towel, detectorScore=.8), False),
                          (dict(towel, label="window"), False), (item("sink", 180, 20, 110, 90, .34), False)]:
            photo = frame("one", raw, dict(tag))
            revisit([photo], lambda _: raw, None, None, [tag["label"]], [tag["label"]], .3, 12)
            result, = photo["instances"]
            self.assertEqual(result["review"], ["needs-another-view"] if held else [])
            self.assertEqual(result["maskPng"], tag["maskPng"])

    def test_small_towel_needs_review_only_if_an_alternative_matches_the_same_box(self):
        bath = item("bathtub", 40, 30, 210, 90, .8)
        towel = item("towel", 100, 157, 22, 20, .42)
        competitor = dict(label="bathroom scale", confidence=.4, bbox=[100, 157, 22, 20])
        labels = ["bathtub", "towel"]
        direct = towel_query(labels, [bath, towel], 320, 200)
        self.assertIn("bath towel", direct)
        self.assertEqual(direct, towel_query(labels, [dict(label="bathtub"),
                         dict(label="towel", confidence=.42, bbox=[100, 157, 22, 20])], 320, 200))
        self.assertFalse(towel_query(labels, [towel], 320, 200))
        self.assertFalse(towel_query(["bathtub"], [bath, towel], 320, 200))
        buf = io.BytesIO()
        Image.new("RGB", (320, 200), (70, 70, 70)).save(buf, format="PNG")
        raw = buf.getvalue()
        for tag, checks, called, held in [
                (towel, [competitor], True, True),
                (towel, [dict(competitor, confidence=.33)], True, False),
                (towel, [dict(competitor, bbox=[130, 157, 22, 20])], True, False),
                (towel, [competitor, dict(competitor, label="bath towel")], True, False),
                (towel, [dict(competitor, label="chair")], True, False),
                (towel, [], True, False),
                (dict(towel, detectorScore=.58), [competitor], False, False),
                (item("towel", 120, 120, 60, 72), [competitor], False, False)]:
            photo = frame("one", raw, bath, dict(tag))
            detect = Mock(return_value=checks)
            revisit([photo], lambda _: raw, detect, None, labels, ["towel"], .3, 2)
            self.assertEqual(detect.call_count, int(called))
            self.assertEqual(len(photo["instances"]), 2)
            self.assertEqual(photo["instances"][1]["review"], ["needs-another-view"] if held else [])
            self.assertEqual(photo["instances"][1]["maskPng"], tag["maskPng"])

    def test_accelerator_stages_conflicting_items_without_displacing_positive_retry(self):
        detector = Mock()
        distractor = dict(label="bathroom scale", confidence=.48, bbox=[100, 157, 22, 20])
        detector.compact_boxes.return_value = [distractor]
        boxes = [dict(label="bathtub", bbox=[40, 30, 210, 90], confidence=.85),
                 dict(label="towel", bbox=[100, 157, 22, 20], confidence=.41)]
        for extras, label in [([], "bathroom scale"), (["counter", "chair"], "checkout counter")]:
            candidates = boxes + [dict(label=k, bbox=[20, 20, 60, 70], confidence=.6) for k in extras]
            labels = [item["label"] for item in candidates]
            cache = {}
            detector.reset_mock()
            with patch("grounded_sam2_worker.read_frame", return_value=b"photo"), \
                    patch("grounded_sam2_worker.detect_boxes", return_value=(320, 200, candidates)):
                detect_batch([Path("test.jpg")], detector, labels, .3, recovery=cache)
            detector.compact_boxes.assert_called_once()
            self.assertIn(label, cache["test.jpg"][0])
            self.assertEqual(list(cache["test.jpg"][0]), detector.compact_boxes.call_args.args[1])

    def test_terrain_skips_a_filled_trunk_but_not_a_competing_stump(self):
        trunk = item("tree trunk", 20, 15, 60, 150)
        crop = ((0, 50, 160, 160), {"rock": "rock", "tree trunk": "tree trunk"})
        self.assertFalse(_terrain_needed([trunk], crop))
        self.assertTrue(_terrain_needed([trunk, item("tree stump", 90, 65, 35, 40)], crop))
        self.assertTrue(_terrain_needed([trunk], (crop[0], {"fallen log": "fallen log"})))

    def test_disambiguation_needs_two_distinct_unopposed_witnesses(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        gray = np.arange(200 * 320).reshape(200, 320).astype(np.uint8)
        local = item("opening", 20, 20, 60, 80, .6)
        photo = frame("one", b"one", local)
        pair = np.eye(3), np.array([[25, 25], [32, 60], [42, 34], [64, 22]])
        def vote(name, label="door", x=20):
            if name == "b":
                transform = np.array([[1., 0., -8.], [0., 1., 0.], [0., 0., 1.]])
                return (.4, item(label, x + 8, 20, 60, 80), np.roll(gray, 8, axis=1),
                        (transform, pair[1]), frame(name, name.encode()), 0)
            return (.4, item(label, x, 20, 60, 80), gray, pair, frame(name, name.encode()), 0)
        for votes in [[vote("b"), vote("b")], [vote("a"), vote("c")], [vote("a"), vote("b", x=75)],
                      [vote("a"), vote("b"), vote("c", "window")]]:
            _resolve_shape(photo, gray, votes, cv2)
            self.assertEqual(photo["instances"], [local])
        _resolve_shape(photo, gray, [vote("b"), vote("a")], cv2)
        updated = photo["instances"][0]
        self.assertEqual(updated["confirmation"], "registered:a")
        self.assertEqual(updated["witnesses"], ["a", "b"])
        self.assertEqual(updated["alternative"]["label"], "opening")
        self.assertEqual(updated["maskPng"], local["maskPng"])
        self.assertEqual(updated["label"], "door")

    def test_full_protected_frame_skips_only_append_work(self):
        photo = frame("one", b"x", item("chair", 4, 6, 35, 45))
        self.assertFalse(_can_add(photo, ["chair"], 1))
        fail = Mock(side_effect=AssertionError)
        revisit([photo], lambda _: b"x", fail, fail, ["counter", "chair"], ["chair"], .3, 1, cv2=fail)
        fail.assert_not_called()
        self.assertEqual(len(photo["instances"]), 1)

    def test_low_confidence_repeats_can_still_make_space(self):
        photo = frame("one", b"x", *(item("leaf", x, 6, 8, 20, .31) for x in (4, 20, 40)))
        self.assertFalse(_can_segment(photo, [dict(confidence=.31)], [], 3))
        self.assertTrue(_can_segment(photo, [dict(confidence=.31), dict(confidence=.35)], [], 3))
        self.assertFalse(_can_segment(photo, [dict(confidence=.35)], ["leaf"], 3))

    def test_a_small_projection_does_not_drop_its_viable_batch_partner(self):
        photo = frame("one", b"x")
        tiny = dict(projection=bitmap(item("stem", 3, 3, 5, 25)), confidence=.6)
        larger = dict(projection=bitmap(item("stem", 3, 3, 12, 120)), confidence=.6)
        self.assertFalse(_can_segment(photo, [tiny], [], 12))
        self.assertTrue(_can_segment(photo, [tiny, larger], [], 12))

    def test_refinement_can_update_full_photo_but_needs_target_evidence(self):
        trunk = item("tree trunk", 3, 4, 50, 120, .4)
        retry = dict(label="tree trunk", confidence=.55)
        self.assertTrue(_can_refine([trunk], retry, [], 1, encode_instance))
        self.assertFalse(_can_refine([], retry, [], 12, encode_instance))
        self.assertFalse(_can_refine([trunk], dict(retry, confidence=.41), [], 12, encode_instance))
        self.assertFalse(_can_refine([trunk], dict(retry, label="rock"), [], 12, encode_instance))

    def test_same_photo_features_stay_inside_job_storage_budget(self):
        features = [Mock(), Mock()]
        for tensor in features:
            tensor.untyped_storage.return_value.nbytes.return_value = 5
        cache = PhotoEmbeddings(budget=12)
        cache.remember(b"a", features)
        cache.remember(b"a", features)
        cache.remember(b"b", features)
        self.assertIs(cache.get(b"a"), features)
        self.assertIsNone(cache.get(b"b"))
        self.assertEqual(cache.remaining, 2)
        self.assertIsNone(PhotoEmbeddings().get(b"a"))

    def test_registration_packing_preserves_every_overlapping_mask(self):
        items = [item("tree", 4*i, 0, 85, 128) for i in range(12)]
        packed = _packed(items)
        for index, obj in enumerate(items):
            np.testing.assert_array_equal((packed & (1 << index)) != 0, bitmap(obj))
        self.assertRaises(ValueError, _packed, items * 2)

    def test_foliage_is_requested_direct_evidence_with_a_free_slot(self):
        parent = item("tree trunk", 12, 8, 210, 150)
        crop = ((0, 0, 320, 150), {"tree branch": "branch"})
        self.assertEqual(foliage_crop(["branch"], [parent], 320, 200), crop)
        proposal = dict(label="tree trunk", bbox=[12, 8, 210, 150], confidence=.4)
        self.assertEqual(foliage_crop(["branch"], [proposal], 320, 200), crop)
        self.assertIsNone(foliage_crop(["tree trunk"], [parent], 320, 200))
        for old in [dict(parent, confirmation="registered:b"), dict(parent, predictedIoU=.3),
                    dict(parent, review=["needs-another-view"])]:
            self.assertIsNone(foliage_crop(["branch"], [old], 320, 200))
        self.assertIsNone(foliage_crop(["branch"], [parent, item("branch", 0, 0, 20, 10)], 320, 200))
        fail = Mock(side_effect=AssertionError)
        revisit([frame("a", b"a", parent)], lambda _: b"a", fail, fail, ["branch"], ["tree trunk"],
                .3, 1, cv2=fail, detail=fail, encode=encode_instance)
        fail.assert_not_called()

    def test_components_need_detector_and_new_pixel_support(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Components require OpenCV")
        for label, source, child, dark in [
                ("branch", item("tree trunk", 12, 8, 210, 180), item("branch", 0, 16, 210, 20), (24, 30)),
                ("hedge", item("shrub", 180, 70, 130, 50), item("hedge", 170, 105, 150, 24), (110, 120))]:
            photo = frame("one", b"image", source)
            gray = np.full((200, 320), 160, np.uint8)
            gray[slice(*dark)] = 30
            detail = Mock(return_value=[dict(label=label, bbox=[0, 0, 320, 180], confidence=.4)])
            sampler = Mock(return_value=(320, 200, [child]))

            def attempt(image):
                _foliage(photo, b"image", image, [label], .30, cv2, detail, sampler, encode_instance)

            attempt(np.zeros_like(gray))
            detail.assert_not_called()
            detail.return_value[0]["confidence"] = .25
            attempt(gray)
            sampler.assert_not_called()
            detail.return_value[0]["confidence"] = .4
            sampler.return_value = (320, 200, [item(label, 5, 180, 80, 15)])
            attempt(gray)
            self.assertEqual(photo["instances"], [source])
            sampler.return_value = (320, 200, [child])
            attempt(gray)
            self.assertEqual(len(photo["instances"]), 2, label)
            result = photo["instances"][1]
            self.assertEqual(result["confirmation"], "detail:" + label)
            self.assertFalse((bitmap(result) & ~(bitmap(source) & bitmap(child))).any())
            self.assertEqual(result["detail"]["parentBox"], source["bboxPx"])
            attempt(gray)
            self.assertEqual(len(photo["instances"]), 2)

    def test_staged_parent_crop_survives_empty_or_suppressed_sam_proposals(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Components require OpenCV")
        path = Path("kf-00000.jpg")
        parent = dict(label="tree trunk", bbox=[12, 8, 210, 180], confidence=.4)
        child = dict(label="branch", bbox=[0, 16, 210, 20], confidence=.4)
        leaf = dict(label="leaf", bbox=[0, 0, 12, 12], confidence=.4)
        labels = ["tree trunk", "branch", "leaf"]
        gray = np.full((200, 320), 160, np.uint8)
        gray[24:30] = 30
        buf = io.BytesIO()
        Image.fromarray(gray).save(buf, format="JPEG")
        raw = buf.getvalue()
        for boxes in ([parent, child], [parent] + [leaf] * 11):
            cache, detector = {}, Mock()
            detector.compact_boxes.return_value = [
                dict(label="tree branch", bbox=[0, 0, 290, 110], confidence=.4)]
            with patch("grounded_sam2_worker.read_frame", return_value=raw), \
                    patch("grounded_sam2_worker.detect_boxes", return_value=(320, 200, boxes)):
                detect_batch([path], detector, labels, .3, recovery=cache)
            detector.compact_boxes.assert_called_once()
            self.assertEqual(staged_detail(cache, "other.jpg", ((0, 0, 320, 150), {"tree branch": "branch"})), [])
            self.assertEqual(staged_detail(cache, path.name, ((1, 0, 320, 150), {"tree branch": "branch"})), [])
            # One proposed mask disappeared. A free slot and new SAM support are still required.
            photo = frame(path.name, raw, item("tree trunk", 12, 8, 210, 180),
                          *(item("leaf", i * 10, 174, 8, 8) for i in range(len(boxes) - 2)))
            segment = Mock(return_value=(320, 200, [item("branch", 0, 16, 210, 20)]))
            _foliage(photo, raw, gray, labels, .3, cv2,
                     lambda _, file, crop: staged_detail(cache, file, crop), segment, encode_instance)
            self.assertEqual(len(photo["instances"]), len(boxes))
            self.assertEqual(photo["instances"][-1]["confirmation"], "detail:branch")
            segment.assert_called_once()

    def test_staged_crops_are_bounded_and_stable_when_parent_order_changes(self):
        labels = ["branch", "hedge"]
        left = dict(label="shrub", bbox=[5, 60, 130, 40], confidence=.4)
        right = dict(left, bbox=[182, 60, 130, 40])
        trunk = dict(label="tree trunk", bbox=[12, 8, 210, 180], confidence=.4)
        parents = [trunk, right, left] * 4
        crops = staged_foliage_crops(labels, parents, 320, 200)
        self.assertEqual([box for box, _ in crops],
                         [(0, 0, 320, 150), (0, 50, 160, 200), (160, 50, 320, 200)])
        self.assertEqual(staged_foliage_crops(labels, parents[::-1], 320, 200), crops)
        self.assertEqual(staged_foliage_crops(["chair"], parents, 320, 200), [])
        self.assertEqual(staged_foliage_crops(labels, parents, 320, 1601), [])
        self.assertEqual(staged_foliage_crops(labels, parents, 320, 127), [])
        self.assertEqual(staged_foliage_crops(labels, [dict(left, review=["spill"])], 320, 200), [])
        # A mask can grow beyond its original box or shift across the center.
        self.assertEqual(staged_foliage_crops(labels, [dict(trunk, bbox=[12, 8, 159, 180])], 320, 200),
                         crops[:1])
        self.assertEqual(staged_foliage_crops(labels, [dict(left, bbox=[94, 60, 130, 40])], 320, 200),
                         crops[1:])
        # SAM may exclude the largest parent. The two remaining shrubs tie on area.
        masks = [item("shrub", x, 60, 130, 40) for x in (182, 5)]
        self.assertEqual(foliage_crop(labels, masks, 320, 200), crops[1])
        self.assertEqual(foliage_crop(labels, masks[::-1], 320, 200), crops[1])
        self.assertEqual(foliage_crop(labels, masks[:1], 320, 200), crops[2])

    def test_registered_shrub_in_a_bed_needs_tracks_and_strong_target_support(self):
        crop = item("shrub", 70, 40, 50, 40)
        proposal = dict(label="shrub", confidence=.4, confirmation="registered:a", projection=bitmap(crop))
        bed = item("flower bed", 10, 10, 240, 160)
        photo = frame("b", b"image", bed)
        apply(photo, [crop], [proposal], [])
        self.assertEqual(photo["instances"], [bed])
        tracked = dict(proposal, trackedPlant=True)
        for rejected in [dict(crop, predictedIoU=.66), item("shrub", 78, 40, 50, 40)]:
            apply(photo, [rejected], [tracked], [])
            self.assertEqual(photo["instances"], [bed])
        apply(photo, [crop], [tracked], [])
        apply(photo, [crop], [tracked], [])
        self.assertEqual(len(photo["instances"]), 2)
        self.assertEqual(photo["instances"][-1]["confirmation"], "registered:a")

    def test_registered_bush_does_not_claim_a_foreground_rock(self):
        bush = item("bush", 30, 30, 120, 100)
        rock = item("rock", 50, 70, 20, 18)
        photo = frame("b", b"image", rock)
        proposal = dict(label="bush", confidence=.4, confirmation="registered:a", projection=bitmap(bush))
        apply(photo, [bush], [proposal], [], encode=encode_instance)
        self.assertEqual(photo["instances"][0], rock)
        recovered = photo["instances"][1]
        self.assertEqual(recovered["areaPx"], bush["areaPx"] - rock["areaPx"])
        self.assertFalse((bitmap(recovered) & bitmap(rock)).any())
        competing = item("rock", 35, 35, 100, 80)
        blocked = frame("c", b"image", competing)
        apply(blocked, [bush], [proposal], [], encode=encode_instance)
        self.assertEqual(blocked["instances"], [competing])

    def test_registered_trunks_keep_their_own_evidence_in_reordered_batch(self):
        trunks = [item("tree trunk", x, 0, 16, 180, score=score) for x, score in [(15, .42), (78, .48)]]
        proposals = [dict(label="tree trunk", confidence=t["detectorScore"],
                          confirmation="registered:" + str(i), projection=bitmap(t)) for i, t in enumerate(trunks)]
        photo = frame("b", b"image")
        apply(photo, list(reversed(trunks)), proposals, [])
        self.assertEqual([it["confirmation"] for it in photo["instances"]], ["registered:1", "registered:0"])

    def test_detail_crop_is_bounded_and_translated_to_original_photo(self):
        clipped = item("rock", 0, 80, 42, 40, score=.31)
        visible = item("rock", 200, 80, 50, 50, score=.37)
        labels = ["rock", "tree trunk"]
        self.assertIsNone(terrain_crop(["chair"], [clipped], 320, 200))
        crop = terrain_crop(labels, [clipped, visible], 320, 200)
        self.assertEqual(crop[0], (160, 50, 320, 160))
        buf = io.BytesIO()
        Image.new("RGB", (320, 200)).save(buf, format="PNG")
        detector = Mock()
        detector.compact_boxes.return_value = [
            dict(label="tree stump", confidence=.9, bbox=[9, 10, 60, 60]),
            dict(label="rock", confidence=.28, bbox=[9, 10, 60, 60]),
            dict(label="rock", confidence=.75, bbox=[0, 10, 60, 60]),
            dict(label="rock", confidence=.4, bbox=[9, 10, 60, 60])]
        found = inspect_crop(buf.getvalue(), crop, detector, .3)
        self.assertEqual(found, [dict(label="rock", confirmation="crop:rock",
                                      confidence=.4, bbox=[169, 60, 60, 60])])

    def test_sharp_log_requires_hold_and_elongated_confirming_support(self):
        original = dict(item("fallen log", 0, 135, 320, 65), recoveredAtScale=448,
                        review=["needs-another-view"])
        photo = frame("one", b"x", original)
        proposal = dict(confidence=.4, confirmation="crop:fallen log")
        for candidate in [item("fallen log", 30, 140, 35, 35), item("fallen log", 80, 10, 160, 10)]:
            _refine(photo, candidate, proposal, encode_instance, None, [], None, 12)
        self.assertEqual(photo["instances"], [original])
        _refine(photo, item("fallen log", 70, 155, 155, 12), proposal, encode_instance, None, [], None, 12)
        self.assertEqual(len(photo["instances"]), 2)
        self.assertEqual(original["review"], ["needs-another-view"])

    def test_low_foreground_is_metered_only_for_the_retry(self):
        labels = ["tree trunk", "fallen log", "rock"]
        spill = dict(item("fallen log", 0, 135, 320, 65), recoveredAtScale=448,
                     review=["needs-another-view"])
        self.assertIsNone(terrain_crop(labels, [spill], 1, 1))
        box = terrain_crop(labels, [spill], 320, 200)
        self.assertEqual(box[0], (0, 112, 320, 200))
        buf = io.BytesIO()
        Image.new("RGB", (320, 200), color=(40, 40, 40)).save(buf, format="PNG")
        detector = Mock()
        detector.compact_boxes.return_value = [
            dict(label="fallen log", confidence=.68, bbox=[1, 6, 307, 70]),
            dict(label="fallen log", confidence=.52, bbox=[8, 9, 190, 15])]
        found = inspect_crop(buf.getvalue(), box, detector, .3)
        self.assertEqual(found[0]["bbox"], [8, 121, 190, 15])
        with Image.open(io.BytesIO(detector.compact_boxes.call_args.args[0])) as detail:
            self.assertGreater(detail.getpixel((1, 1))[0], 40)
        with Image.open(buf) as original:
            self.assertEqual(original.getpixel((1, 1))[0], 40)

    def test_crop_can_only_repair_a_supported_trunk_outline(self):
        mask = np.zeros((200, 320), bool)
        mask[20:170, 100:170] = True
        mask[90:120, 125:145] = False
        trunk = encode_instance(dict(label="tree trunk", confidence=.34), mask, .81)
        photo = frame("one", b"x", trunk)
        proposal = dict(confidence=.45, confirmation="crop:tree trunk")
        outside = item("tree trunk", 165, 85, 22, 40, score=.45)
        _refine(photo, outside, proposal, encode_instance, None, [], None, 12)
        self.assertEqual(photo["instances"], [trunk])
        repair = item("tree trunk", 125, 85, 20, 40, score=.45)
        _refine(photo, repair, proposal, encode_instance, None, [], None, 12)
        self.assertEqual(len(photo["instances"]), 1)
        np.testing.assert_array_equal(bitmap(photo["instances"][0]), mask | bitmap(repair))

    def test_crop_cannot_turn_a_registered_trunk_into_an_independent_vote(self):
        mask = np.zeros((200, 320), bool)
        mask[20:170, 100:170] = True
        mask[90:120, 125:145] = False
        trunk = encode_instance(dict(label="tree trunk", confidence=.34), mask, .81)
        trunk["confirmation"] = "registered:kf-00000.jpg"
        photo = frame("two", b"x", trunk)
        proposal = dict(label="tree trunk", confidence=.45, confirmation="crop:tree trunk")
        repair = item("tree trunk", 125, 85, 20, 40, score=.45)
        _refine(photo, repair, proposal, encode_instance, None, [], None, 12)
        self.assertEqual(photo["instances"][0]["confirmation"], "registered:kf-00000.jpg")
        np.testing.assert_array_equal(bitmap(photo["instances"][0]), mask)
        self.assertFalse(_can_refine(photo["instances"], proposal, [], 12, encode_instance))

    def test_a_single_competing_detection_cannot_displace_a_stump(self):
        old = item("tree stump", 230, 65, 60, 60, score=.32)
        photo = frame("one", b"x", old)
        rock = item("rock", 230, 65, 60, 60, score=.47)
        _refine(photo, rock, dict(confidence=.47, confirmation="crop:rock"),
                encode_instance, None, [], None, 12)
        self.assertEqual(photo["instances"], [old])

    def test_local_tracks_require_distributed_texture(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Registration requires OpenCV")
        image = np.random.default_rng(9).integers(0, 255, (150, 180), dtype=np.uint8)
        area = np.zeros_like(image, dtype=bool)
        area[20:80, 30:100] = True
        self.assertTrue(_local_tracks(image, image, area, cv2))
        self.assertFalse(_local_tracks(image * 0, image, area, cv2))

    def test_contrast_uses_only_request_and_retains_detector_score(self):
        src = frame("a", b"one", item("chair", 20, 95, 30, 50))
        labels = ["counter", "chair"]
        self.assertFalse(retry_queries(["desk", "chair"], src["instances"]))
        proposal = dict(label="checkout counter", confidence=.45, bbox=[110, 65, 120, 100])
        checks = [dict(proposal, label="bar stool"), dict(proposal, confidence=.24), proposal]
        chosen = select(src, checks, labels, .3)
        self.assertEqual(chosen, [dict(proposal, label="counter", confirmation=proposal["label"])])
        counter = item("counter", 110, 65, 120, 100, score=.45)
        apply(src, [counter], chosen, ["chair"])
        self.assertEqual(src["instances"][-1]["detectorScore"], .45)
        self.assertEqual(src["instances"][-1]["confirmation"], "checkout counter")
        self.assertFalse(select(src, checks, labels, .3))

    def test_conflict_review_bad_mask_and_capacity_are_not_bypassed(self):
        chair = item("chair", 75, 35, 45, 60)
        chair["review"] = ["needs-another-view"]
        src = frame("a", b"x", chair)
        chosen = [dict(label="counter", confidence=.4, confirmation="checkout counter")]
        for obj in (item("counter", 75, 35, 45, 60),
                    dict(item("counter", 165, 30, 45, 60), review=["near-full-frame"]),
                    dict(item("counter", 165, 30, 45, 60), predictedIoU=.57)):
            apply(src, [obj], chosen, [])
        apply(src, [item("counter", 130, 35, 80, 60)], chosen, [], limit=1)
        self.assertEqual(src["instances"], [chair])

    def test_reject_changed_photo_and_unchanged_budget_for_no_query(self):
        src = frame("a", b"one")
        fail = Mock(side_effect=AssertionError)
        with self.assertRaisesRegex(ValueError, "changed"):
            revisit([src], lambda _: b"two", fail, fail, ["chair"], ["chair"], .3, 12)
        revisit([src], lambda _: b"one", fail, fail, ["chair"], ["chair"], .3, 12)
        fail.assert_not_called()

    def test_registered_prompt_needs_independent_segmentation(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Registration requires OpenCV")
        rng = np.random.default_rng(4)
        image = rng.integers(0, 255, (200, 320), dtype=np.uint8)
        frames = {"a": cv2.imencode(".png", image)[1].tobytes(),
                  "b": cv2.imencode(".png", np.roll(image, 7, axis=1))[1].tobytes()}
        caller = threading.get_ident()

        def read(name):
            self.assertEqual(threading.get_ident(), caller)
            return frames[name]

        for x, threads in [(40, 2), (87, 2), (40, 1), (87, 1)]:
            a = frame("a", frames["a"], item("window", 80, 40, 130, 125))
            b = frame("b", frames["b"])
            sampler = Mock(return_value=(320, 200, [item("window", x, 40, 130, 125)]))
            with patch.object(cv2, "getNumThreads", return_value=threads):
                revisit([a, b], read, None, sampler, ["window"], ["window"], .3, 12, cv2=cv2)
            sampler.assert_called_once()
            self.assertEqual(len(b["instances"]), int(x == 87))
            if b["instances"]:
                self.assertEqual(b["instances"][0]["confirmation"], "registered:a")
                self.assertEqual(b["instances"][0]["bboxPx"][0], 87)
