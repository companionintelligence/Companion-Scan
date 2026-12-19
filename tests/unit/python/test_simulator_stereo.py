"""Conservative timing checks on simulator reference maps, never on visits."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
has_solver = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if has_solver:
    import numpy as np
    import audit_simulator_stereo as timing


@unittest.skipUnless(has_solver, 'Install scripts/requirements-vps-cpu.txt')
class StereoTimingTests(unittest.TestCase):
    gap, lag, stable = (0, 0, 2), (110, 8, 3), (2, 70, 1)

    def test_evidence_must_be_sustained_and_bounded(self):
        self.assertEqual(timing.pairing([self.stable]*4), list(range(4)))
        self.assertEqual(timing.pairing([(15, 0, 0)]*5), list(range(5)))
        for scores in [[self.gap, self.lag, self.stable, self.stable],
                       [self.gap] + [self.lag]*3 + [self.stable],
                       [self.stable] + [self.lag]*3 + [self.stable]*2,
                       [self.gap, (0, 0, 80), self.stable]]:
            with self.assertRaises(ValueError):
                timing.pairing(scores)

    def test_rectified_positive_disparity_and_distinct_features_only(self):
        xy = np.array([[50., 30.], [51., 31.], [120., 55.], [300., 200.]])
        desc = np.random.default_rng(59).integers(0, 256, (4, 32), dtype=np.uint8)
        left = dict(fx=400, fy=400, cx=220, cy=160)
        right = dict(left, cx=130)
        def hits(shift):
            return timing.support((xy, desc), (xy-[90., 0.]-shift, desc), left, right, .06)
        self.assertEqual(hits([10, 0]), 3)
        for shift in ([10, 4], [-10, 0], [0, 0], [220, 0]):
            self.assertEqual(hits(shift), 0)

    def test_missing_picture_never_becomes_a_synthetic_observation(self):
        scores = [self.gap] + [self.lag]*3 + [self.stable]*2
        selection = timing.pairing(scores)
        self.assertEqual(selection, [1, 2, 3, None, 4, 5])
        report = dict(leftImageAtPose=selection, previousCurrentNext=scores)
        with TemporaryDirectory() as td:
            root = Path(td)
            images = root/'sess-meta-posed'
            images.mkdir()
            (root/'room.json').write_text('{}')
            rows, refs = [], []
            for i in range(6):
                data = bytes([i])
                (images/str(i)).write_bytes(data)
                refs.append(dict(left=dict(sha256=hashlib.sha256(data).hexdigest())))
                rows.append(dict(file=str(i), timestamp=i*100, pose=i))
            meta = dict(source='Meta XR Simulator', name='example')
            timing.derive(root, root/'new', meta, rows, refs, report)
            directory = root/'new'/'sess-meta-posed'
            result = list(map(json.loads, (directory/'keyframes.jsonl').read_text().splitlines()))
            self.assertEqual([r['pose'] for r in result], [0, 1, 2, 4, 5])
            self.assertEqual([(directory/r['file']).read_bytes()[0] for r in result], [1, 2, 3, 4, 5])
            self.assertIsNone(json.loads((root/'new'/'replay.json').read_text())['heldOutEye'])
            self.assertEqual((images/'0').read_bytes(), b'\x00')
            with self.assertRaises(FileExistsError):
                timing.derive(root, root/'new', meta, rows, refs, report)
            (images/'2').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'Changed'):
                timing.derive(root, root/'bad', meta, rows, refs, report)
            self.assertFalse((root/'bad').exists())


if __name__ == '__main__':
    unittest.main()
