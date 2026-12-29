import hashlib
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from grounded_sam2_worker import encode_instance
from mask_recovery import _clipped_stump, _terrain_witnesses, _verify_terrain, bitmap


def instance(label, x, y, w, h, score=.35):
    mask = np.zeros((200, 320), dtype=bool)
    mask[y:y+h, x:x+w] = True
    return encode_instance(dict(label=label, confidence=score), mask, .89)


def photo(name, *items):
    return dict(width=320, height=200, file=name, sha256=hashlib.sha256(name.encode()).hexdigest(),
                instances=list(items), elapsedMs=0)


class TerrainReview(unittest.TestCase):
    def setUp(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Needs OpenCV")
        self.cv2 = cv2
        self.edge = instance('tree stump', 0, 80, 22, 78)
        self.target = photo('target', self.edge)
        self.gray = np.random.default_rng(33).integers(0, 255, size=(200, 320), dtype=np.uint8)
        self.trunk = instance('tree trunk', 0, 80, 22, 78)
        self.sources = [(photo(n, self.trunk, instance('tree trunk', 150, 0, 11, 89),
                              instance('tree trunk', 235, 0, 17, 52),
                              instance('forest path', 60, 80, 210, 40)), (self.gray,)) for n in ('a', 'b')]
        self.correct = instance('tree stump', 133, 127, 30, 24)
        self.proposal = dict(label='tree stump', confidence=.46, bbox=[133, 127, 30, 24])
        self.model = Mock(return_value=(320, 200, [self.correct]))
        self.detector = Mock(return_value=[self.proposal])

    def test_never_contest_strong_focused_reviewed_or_interior_detections(self):
        self.assertIsNone(_clipped_stump(self.target, ['tree stump']))
        for change in [dict(confirmation='registered:z'), dict(review=['weak']), dict(detectorScore=.65),
                       dict(bboxPx=[9, 50, 80, 130]), dict(focusLabel='tree stump')]:
            self.assertIsNone(_clipped_stump(photo('target', dict(self.edge, **change)), []))

    def test_original_witnesses_must_be_distinct_agree_and_match_the_image(self):
        def votes(sources, changed=True):
            with patch('mask_recovery._alignment', return_value=(np.eye(3), None)), \
                    patch('mask_recovery._changed_view', return_value=changed):
                return _terrain_witnesses(self.target, self.edge, (self.gray,), sources, self.cv2)
        self.assertFalse(votes(self.sources, changed=False))
        self.assertEqual(len(votes(self.sources)), 2)
        self.assertFalse(votes([self.sources[0]] * 2))
        self.assertFalse(votes([self.sources[0], (photo('target', self.trunk), (self.gray,))]))
        self.assertFalse(votes([self.sources[0], (photo('b', self.trunk), (255-self.gray,))]))
        self.assertFalse(votes([self.sources[0], (photo('b', self.trunk), (self.gray[:80],))]))
        self.assertFalse(votes([self.sources[0], (dict(photo('b', self.trunk), width=250), (self.gray,))]))
        for change in [dict(label='rock'), dict(label='tree stump'), dict(confirmation='registered:c')]:
            self.assertFalse(votes([self.sources[0], (photo('b', dict(self.trunk, **change)), (self.gray,))]))
        self.assertFalse(votes([*self.sources, (photo('c', self.edge), (self.gray,))]))

    def check(self, tracks=True):
        with patch('mask_recovery._alignment', return_value=(np.eye(3), None)), \
                patch('mask_recovery._changed_view', return_value=True), \
                patch('mask_recovery._local_tracks', return_value=tracks):
            _verify_terrain(self.target, b'target', (self.gray,), self.sources,
                            ['tree stump', 'tree trunk', 'forest path'], [], lambda f: f['file'].encode(),
                            self.detector, self.model, encode_instance, .3, self.cv2)

    def test_local_sam_and_two_fresh_crops_are_required(self):
        self.check()
        self.assertEqual([c.args[0] for c in self.model.call_args_list], [b'a', b'b', b'target'])
        result, = self.target['instances']
        self.assertTrue(np.array_equal(bitmap(result), bitmap(self.correct)))
        self.assertEqual(result['witnesses'], ['a', 'b'])
        self.assertEqual(result['confirmation'], 'registered:a')
        self.assertEqual(result['alternative']['bboxPx'], self.edge['bboxPx'])

    def test_reject_no_tracks_disagreement_or_bad_target(self):
        self.check(False)
        self.assertEqual(self.target['instances'], [self.edge])
        bad = instance('tree stump', 175, 143, 35, 26)
        for middle, last in [(bad, self.correct), (self.correct, bad),
                             (self.correct, dict(self.correct, predictedIoU=.33)),
                             (self.correct, dict(self.correct, predictedIoU=1.1)),
                             (self.correct, dict(self.correct, label="log")),
                             (dict(self.correct, label="tree trunk"), self.correct)]:
            self.model.side_effect = [(320, 200, [m]) for m in (self.correct, middle, last)]
            self.check()
            self.assertEqual(self.target['instances'], [self.edge])

    def test_moss_requires_green_pixels_and_keeps_the_bush_separate(self):
        cv2 = self.cv2
        rock = instance("rock", 60, 100, 160, 90)
        shrub = instance("bush", 70, 125, 40, 40)
        mask = instance("moss", 60, 100, 160, 90)
        votes = [("rock", source, np.eye(3), self.gray) for source, _ in self.sources]
        support = bitmap(mask).copy()
        support[100:108, :] = False
        for colour, accepted in [([70, 140, 120], True), ([90, 90, 90], False)]:
            image = np.full((200, 320, 3), colour, np.uint8)
            raw = cv2.imencode(".png", image)[1].tobytes()
            target = photo("target", self.edge, rock, shrub)
            with patch("mask_recovery._terrain_witnesses", return_value=votes), \
                    patch("mask_recovery._terrain_projection", return_value=(support, .44, True)):
                _verify_terrain(target, raw, (self.gray,), [], ["moss"], [], None, None,
                                Mock(return_value=(320, 200, [mask])), encode_instance, .3, cv2)
            result, old_rock, old_shrub = target["instances"]
            self.assertEqual([old_rock, old_shrub], [rock, shrub])
            if accepted:
                self.assertEqual(result["label"], "moss")
                self.assertTrue(np.array_equal(bitmap(result), support & ~bitmap(shrub)))
            else:
                self.assertEqual(result, self.edge)
