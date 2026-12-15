"""Private reference selection and invalidation. Run with scripts/requirements-vps-cpu.txt."""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
has_solver = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if has_solver:
    import numpy as np
    import vps_rgbd as solver


@unittest.skipUnless(has_solver, 'Install scripts/requirements-vps-cpu.txt')
class ReferenceTests(unittest.TestCase):
    def test_complementary_views_before_repeated_matches(self):
        # Second view has many weak matches over the same area. Third covers a new cell.
        scores = np.array([[.8, .7, 0], [.7, .5, 0], [0, 0, .4], [0, 0, 0]])
        counts = [80, 150, 50, 0]
        self.assertEqual(solver.complementary(scores, counts, limit=2), [0, 2])
        self.assertEqual(solver.complementary(scores, counts), [0, 1, 2])

    def test_diverse_pool_keeps_isolated_viewpoints_and_endpoints(self):
        rows = []
        for i in range(900):
            pose = dict(position=dict(x=int(i == 842), y=0, z=0),
                        rotation=dict(x=0, y=int(i == 579), z=0, w=int(i != 579)))
            rows.append((str(i), {'pose': pose}, ''))
        indices = solver.diverse_indices(rows)
        self.assertTrue({0, 579, 842, 899}.issubset(indices))
        self.assertEqual(len(set(indices)), 32)

    def test_reference_identity_includes_calibration_rgb_depth_and_epoch(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            rows = []
            for i in range(2):
                name = f'kf-{i:05d}'
                (path / (name+'.jpg')).write_bytes(b'jpg')
                (path / (name+'.depth')).write_bytes(b'12')
                rows.append(dict(file=name+'.jpg', depth=dict(file=name+'.depth'), pose={'x': i}))

            def save():
                (path/'keyframes.jsonl').write_text('\n'.join(json.dumps(row) for row in rows))
                return solver.inventory(path)[1]

            original = save()
            for suffix in ('.jpg', '.depth'):
                file = path/('kf-00001'+suffix)
                data, stat = file.read_bytes(), file.stat()
                file.write_bytes(b'X'*len(data))
                os.utime(file, ns=(stat.st_atime_ns, stat.st_mtime_ns))
                self.assertNotEqual(original, save())
                file.write_bytes(data)
                self.assertEqual(original, save())
            rows[1]['pose']['x'] = 8
            self.assertNotEqual(original, save())
            rows[1]['epoch'] = 1
            with self.assertRaisesRegex(ValueError, 'epoch'):
                save()
            rows[1]['epoch'] = 0
            rows[1]['imageSha256'] = 'stale'
            with self.assertRaisesRegex(ValueError, 'Changed reference'):
                save()
            rows[1]['depth']['file'] = '../kf-00000.depth'
            with self.assertRaisesRegex(ValueError, 'Invalid depth reference'):
                save()

    def test_no_exact_match_to_reference_bytes(self):
        raw = b'same keyframe'
        ref = solver.Reference([], {hashlib.sha256(raw).hexdigest()}, 'reference')
        frame = dict(image=dict(base64=base64.b64encode(raw)))
        self.assertIsNone(solver.localize(frame, ref))


if __name__ == '__main__':
    unittest.main()
