import unittest

import cv2
import numpy as np

from audit_extras import compare, read_review
from refine import ALTERNATIVES, redundancy, verify_label
from curate import anchor, nearest, review
from fuse import Depth, clusters, distinct
from hybrid import combine
from score import match
from views import W, H, VIEWS, basis, cameras, projected


def obj(key, x=0, label="chair", box=(0, 0, 1, 1)):
    return dict(objectId=key, position=[x, 0, 0], label=label, bbox=box)


class Recognition(unittest.TestCase):
    def test_no_review_data(self):
        rooms = cameras()
        self.assertEqual(len(rooms), 15)
        self.assertTrue(all("objects" not in r and "projection" not in r for r in rooms))

    def test_duplicate_proposals_cannot_inflate_counts(self):
        self.assertEqual(len(match([obj("one"), obj("two")], [obj("p")], .25)), 1)
        self.assertEqual(len(match([obj("one")], [obj("p"), obj("q")], .25)), 1)
        # Greedy nearest-first would strand the second target.
        hits = match([obj("one"), obj("two", .3)], [obj("p", .1), obj("q", -.2)], .25)
        self.assertEqual({m["objectId"] for m in hits}, {"p", "q"})

    def test_gates(self):
        ref = [obj("r")]
        self.assertEqual(len(match(ref, [obj("p", .25, box=(0, 0, .5, 1))], .25)), 1)
        for other in [obj("p", .25001), obj("p", label="sofa"), obj("p", box=(0, 0, .49, 1))]:
            self.assertFalse(match(ref, [other], .25))
        self.assertEqual(len(match([obj("r", label="glasshouse")], [obj("p", label="greenhouse")], .25)), 1)
        self.assertFalse(match([obj("r", label="table")], [obj("p", label="desk")], .25))

    def test_hybrid_requires_distinct_views_and_same_capture(self):
        def run(views, confidence=.5, source="same"):
            camera = dict(name="room", yaw=15, gridSha256="same", textureSha256="sha", models={})
            primary = dict(camera, objects=[dict(obj("one"), confidence=confidence)])
            tag = dict(obj("two", label="bench"), confidence=.8, views=views, maskSha256="mask")
            device = dict(camera, objects=[tag], gridSha256=source)
            return combine([primary], [device], ["bench"])
        self.assertFalse(run([1, 1, 2]))
        self.assertFalse(run([1, 2, 3], .9))
        with self.assertRaises(ValueError):
            run([1, 2, 3], source="different")
        [change] = run([1, 2, 3])
        self.assertEqual(change["label"], "bench")
        self.assertEqual(change["initialLabel"], "chair")

    def test_evidence_requires_distinct_views_and_corroboration(self):
        raw = dict(obj("one"), confidence=.7, views=[0, 0, 1], maskSha256="abc")
        scores = {"chair": -1., "bench": -5.}
        self.assertIsNone(review(raw, scores, []))
        raw["views"] = [0, 1, 2, 3]
        result = review(raw, scores, [])
        self.assertEqual(result["label"], "chair")
        self.assertEqual(result["recognition"]["support"], 4)
        rival = {"chair": -8., "bench": -3.}
        self.assertIsNone(review(raw, rival, []))
        self.assertIsNone(review(raw, rival, [dict(obj("b", box=(0, 0, .4, 1)), confidence=.8)]))
        # The crop classifier cannot turn a chair into a different item.
        confirmed = review(raw, rival, [dict(obj("b"), confidence=.45)])
        self.assertEqual(confirmed["label"], "chair")
        self.assertEqual(confirmed["recognition"]["peerConfidence"], .45)

    def test_whole_structure_label_requires_margin(self):
        raw = dict(obj("h", label="house"), confidence=.6, views=[0, 1, 2, 3])
        scores = {"house": -3., "greenhouse": -1.}
        result = review(raw, scores, [])
        self.assertEqual(result["label"], "greenhouse")
        self.assertNotEqual(result["objectId"], raw["objectId"])
        self.assertEqual(result["recognition"]["initialLabel"], "house")
        self.assertEqual(result["recognition"]["labelSource"], "siglip2")
        scores["greenhouse"] = -2.8
        peer = dict(obj("h2", label="house"), confidence=.5)
        self.assertEqual(review(raw, scores, [peer])["label"], "house")

    def test_occluder_never_wins_facade_snap(self):
        mask = np.zeros((H, W), dtype="u1")
        mask[250:450, 300:600] = 1
        tree = np.zeros_like(mask)
        tree[200:500, 400:510] = 1
        group = dict(views={0: mask, 2: mask, 3: mask})
        method, visible, center = anchor(dict(label="building", pixel=[450, 350]), group, mask, tree)
        self.assertEqual(method, "visible-facade")
        self.assertFalse(np.any(visible & tree))
        self.assertTrue(np.any(visible))
        self.assertIsNone(nearest(np.zeros_like(visible), center, Depth(cameras()[0])))

    def test_table_anchor_is_on_repeated_surface(self):
        mask = np.zeros((H, W), dtype="u1")
        mask[300:430, 340:520] = 1
        extra = mask.copy()
        extra[:, :400] = 0
        group = dict(views={0: mask, 2: mask, 3: extra})
        method, surface, center = anchor(dict(label="table"), group, mask, np.zeros_like(mask))
        self.assertEqual(method, "shared-surface")
        np.testing.assert_array_equal(surface, extra)
        self.assertGreater(center[0], 400)
        mask[350:390, 420:450] = 0
        method, surface, center = anchor(dict(label="table"), group, mask, np.zeros_like(mask))
        self.assertEqual(method, "open-frame")
        self.assertFalse(surface[365, 430])
        self.assertIsNone(anchor(dict(label="table"), dict(views={2: mask}), mask, mask))

    def test_occluded_building_prefers_largest_visible_patch(self):
        mask = np.zeros((H, W), dtype="u1")
        mask[120:190, 20:321] = 1
        occluder = np.zeros_like(mask)
        occluder[:, 99:200] = 1
        group = dict(views={0: mask, 2: mask, 4: mask})
        method, visible, target = anchor(dict(label="house", pixel=[195, 150]), group, mask, occluder)
        self.assertEqual(method, "visible-facade")
        self.assertFalse(visible[:, :200].any())
        self.assertTrue(visible[155, 260])
        self.assertEqual(target, (260, 154.5))

    def test_group_and_two_separate_frames(self):
        a = np.zeros((40, 60), dtype="u1")
        a[:, :25] = 1
        b = np.fliplr(a).copy()
        art = dict(label="painting")
        items = [(art, a), (art, a | b), (art, b)]
        self.assertEqual(redundancy(items), {1: "aggregate-mask"})
        self.assertEqual(redundancy([items[1], items[2]]), {1: "nested-mask"})
        self.assertFalse(redundancy([items[0], items[2]]))
        self.assertFalse(redundancy([items[1], (dict(label="chair"), b)]))

    def test_partial_overlap_can_be_two_instances(self):
        a = np.zeros((10, 30), dtype="u1")
        a[:, :20] = 1
        seat = dict(label="chair")
        self.assertFalse(redundancy([(seat, a), (seat, np.fliplr(a))]))

    def test_only_strong_competitors_veto_label(self):
        candidate = dict(label="stool", recognition={"peerConfidence": .4})
        scores = dict.fromkeys(ALTERNATIVES["stool"], -6.)
        scores["stool"] = -5.
        context = dict(scores)
        context["wooden bench"] = -4.5
        self.assertIsNone(verify_label(candidate, scores, context))
        context["wooden bench"] = -1.
        self.assertEqual(verify_label(candidate, scores, context), "competing-label")
        self.assertEqual(candidate["recognition"]["contextAlternative"]["label"], "wooden bench")

    def test_weak_container_requires_confirmation(self):
        candidate = dict(label="bottle", recognition={"peerConfidence": .25})
        scores = dict.fromkeys(ALTERNATIVES["bottle"], -8.)
        scores["bottle"] = -7.
        self.assertEqual(verify_label(candidate, scores, scores), "ambiguous-container")
        candidate["recognition"]["peerConfidence"] = .45
        self.assertIsNone(verify_label(candidate, scores, scores))

    def test_visual_audit_rejects_identity_drift(self):
        rows = read_review()
        self.assertEqual([sum(r["verdict"] == v for r in rows) for v in ("real","duplicate","false")],
                         [84, 5, 18])
        known = {str(i) for i in range(55)}
        row = dict(objectId="extra", label="chair", scene="room", verdict="real", duplicateOf="")
        before = {k: ("room", dict(obj(k), maskSha256="mask", pixel=[1, 1])) for k in known | {"extra"}}
        receipts = {"extra": "thing"}
        self.assertEqual(compare(before, before, known, receipts, [row])["real"], 1)
        with self.assertRaises(ValueError):
            compare(before, before, known, receipts, [dict(row, label="table")])
        with self.assertRaises(ValueError):
            compare(before, {**before, "unknown": before["extra"]}, known, receipts, [row])
        changed = dict(before, extra=("room", dict(before["extra"][1], position=[2,3,4])))
        with self.assertRaises(ValueError):
            compare(before, changed, known, receipts, [row])

    def test_view_alignment(self):
        for view in range(len(VIEWS)):
            mask = np.zeros((H, W), dtype="u1")
            cv2.circle(mask, (480, 360), 6, 1, -1)
            p = np.linalg.solve(basis(0), basis(view) @ [480, 360, 1])
            x, y = np.rint(p[:2] / p[2]).astype(int)
            self.assertTrue(projected(mask, view)[y, x])

    def test_concave_foreground_and_empty(self):
        depth = Depth(cameras()[0])
        mask = np.zeros((H, W), dtype="u1")
        self.assertIsNone(depth.sample(mask))
        cv2.circle(mask, (480, 360), 45, 1, 12)
        (x, y), ray, distance = depth.sample(mask)
        self.assertTrue(mask[y, x])
        self.assertAlmostEqual(np.linalg.norm(ray), 1)
        self.assertGreaterEqual(distance, .5)

    def test_one_vote_and_one_label_per_mask(self):
        import base64
        image = np.zeros((H, W), dtype="u1")
        image[300:400, 420:520] = 255
        row = dict(view=0, label="table", mask=base64.b64encode(cv2.imencode(".png", image)[1]), confidence=.35)
        self.assertFalse(list(clusters([row, row], False)))
        rival = dict(row, label="desk", confidence=.30)
        groups = list(distinct(clusters([row, rival], False, anchor=True), 16))
        self.assertEqual([g[0]["label"] for g in groups], ["table"])


if __name__ == "__main__":
    unittest.main()
