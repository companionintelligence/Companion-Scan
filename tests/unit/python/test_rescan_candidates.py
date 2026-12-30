"""Contract checks with manufactured model output only. No downloads or device access."""
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'scripts'))
available = all(importlib.util.find_spec(x) for x in ('cv2', 'numpy', 'scipy', 'PIL'))
if available:
    import numpy as np
    from PIL import Image
    from scipy.spatial.transform import Rotation
    import replay_pose_candidate as pose
    import rescan_depth as depth
    spec = importlib.util.spec_from_file_location('score', ROOT / 'tests/support/score-feedforward-depth.py')
    score = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(score)


@unittest.skipUnless(available, "Requires OpenCV, SciPy, NumPy and Pillow")
class Replay(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.lens = dict(width=320, height=240, fx=255, fy=255, cx=160, cy=120, perFrame=True)
        self.rows = []
        self.mats = []
        rot = Rotation.from_euler('y', 53, degrees=True).as_matrix()
        for i in range(7):
            name = f'kf-{i:05d}.jpg'
            buf = io.BytesIO()
            Image.new('RGB', (320, 240), color=(i*30, 0, 0)).save(buf, format="JPEG")
            data = buf.getvalue()
            (self.path/name).write_bytes(data)
            row = dict(index=i, timestamp=i*40, arRunId='A', epoch=0, file=name,
                       sha256=pose.digest(data), bytes=len(data), scaleMode='webxr-metric', intrinsics=self.lens)
            if i in (2, 3):
                row['poseUnavailable'] = True
            else:
                row['pose'] = dict(position=dict(x=i/10, y=1, z=0), rotation=dict(x=0, y=0, z=0, w=1))
            self.rows.append(row)
            m = np.eye(4)
            m[:3, :3] = rot @ np.diag([1., -1., -1.])
            m[:3, 3] = (rot @ [i/10, 1., 0.]) * 3 + [4., 5., 6.]
            self.mats.append(m)
        self.save()

    def save(self):
        (self.path/'keyframes.jsonl').write_text('\n'.join(map(json.dumps, self.rows)))

    def test_nontrivial_rotation_translation_and_scale(self):
        pose.prepare(self.path, self.path/'clips')
        key = json.loads((self.path/'clips/clip-000.json').read_text())['source']
        a = self.path/'poses.npz'
        np.savez(a, data=self.mats, inds=np.arange(7))
        sha = pose.digest(a.read_bytes())
        result = pose.import_clip(self.path, 0, key, a, sha)
        self.assertFalse(result['measured'])
        self.assertEqual([e['index'] for e in result['estimates']], [2, 3])
        self.assertAlmostEqual(result['scale'], 1/3)
        p = result['estimates'][0]['pose']
        np.testing.assert_allclose(list(p['position'].values()), [.2, 1, 0], atol=1e-6)
        self.assertAlmostEqual(abs(p['rotation']['w']), 1)
        with self.assertRaisesRegex(ValueError, 'stale'):
            pose.import_clip(self.path, 0, 'wrong', a, sha)
        with self.assertRaisesRegex(ValueError, 'Unexpected pose artifact'):
            pose.import_clip(self.path, 0, key, a, '0' * 64)
        (self.path/'kf-00002.jpg').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'changed'):
            pose.import_clip(self.path, 0, key, a, sha)

    def test_reset_lens_and_missing_frame_split(self):
        for row in self.rows[2:]:
            row['epoch'] = 1
        self.rows[4]['intrinsics'] = dict(self.lens, fx=256)
        self.rows.pop(3)
        self.save()
        self.assertEqual([len(s) for s in pose.segments(self.path)], [2, 1, 1, 2])

    def test_incomplete_gap_and_unreliable_scale(self):
        m = dict(enumerate(self.mats))
        m.pop(2)
        self.assertEqual(pose.recover(self.rows, m)['estimates'], [])
        m[5][0, 3] += 2
        with self.assertRaisesRegex(ValueError, 'Inconsistent'):
            pose.recover(self.rows, m)
        for row in self.rows:
            if 'pose' in row:
                row['pose']['position']['x'] = 0.
        with self.assertRaisesRegex(ValueError, 'baseline'):
            pose.recover(self.rows, m)

    def test_bad_camera_or_indices(self):
        for indices, sign in (([0, 0, 1], 1), ([0, 2, 7], 1), ([0, 2, 3], -1)):
            buf = io.BytesIO()
            arr = np.stack(self.mats[:3])
            arr[1, :3, 0] *= sign
            np.savez(buf, data=arr, inds=indices)
            with self.assertRaises(ValueError):
                pose.read_poses(buf.getvalue(), 7)

    def test_hidden_jump_or_bad_lens(self):
        self.mats[2][0, 3] += 50
        self.assertEqual(pose.recover(self.rows, dict(enumerate(self.mats)))['estimates'], [])
        self.rows[2]['intrinsics'] = dict(self.lens, fx=-1)
        self.save()
        with self.assertRaisesRegex(ValueError, 'lens'):
            pose.segments(self.path)

    def test_registered_edges_require_two_stable_sides(self):
        z = np.ones((240, 320), dtype=float)
        k = pose.st.camera(self.rows[0])[0]
        self.assertIsNone(depth.next_view(z, k, z)['suggestion'])
        z[:, 160:] = 3
        masked = z.copy()
        masked[:, 158:162] = 0
        for source, side in [(z, 'right'), (masked, 'right'), (masked[:, ::-1], 'left')]:
            ref = z if side == 'right' else z[:, ::-1]
            decision = depth.next_view(source, k, ref)
            self.assertEqual(decision['suggestion']['side'], side)
            self.assertTrue(decision['suggestion']['requiresNewPhoto'])
            self.assertFalse(decision['measured'])
        for bad in (z[:, ::-1], np.zeros_like(z), np.ones_like(z)):
            self.assertIsNone(depth.next_view(masked, k, bad)['suggestion'])
        sky = masked.copy()
        sky[:, 160:] = 0
        self.assertIsNone(depth.next_view(sky, k, z)['suggestion'])

    def test_paired_fallback_crosses_a_gap_only_with_two_sided_support(self):
        z = np.ones((240, 320), dtype=np.float32)
        z[:, 160:] = 2.
        masked = z.copy()
        masked[:, 146:174] = 0
        self.assertIsNone(depth.next_view(masked, pose.st.camera(self.rows[0])[0], z)['suggestion'])
        saved = z.copy()
        for source, reference, side in ((masked, z, 'right'), (masked[:, ::-1], z[:, ::-1], 'left')):
            offer = depth.wider_hint(source, reference)
            self.assertEqual(offer['side'], side)
            self.assertTrue(offer['requiresNewPhoto'])
            self.assertFalse(offer['measured'])
        np.testing.assert_array_equal(z, saved)
        ramp = np.tile(np.linspace(1, 4, 320), (240, 1))
        isolated = np.zeros_like(z)
        isolated[120] = z[120]
        for candidate, stereo in ((masked, z[:, ::-1]), (masked, isolated), (ramp, ramp),
                                  (masked, np.zeros_like(z)), (masked, np.ones_like(z)),
                                  (masked, np.full_like(z, np.nan))):
            self.assertIsNone(depth.wider_hint(candidate, stereo))
        with self.assertRaisesRegex(ValueError, 'registered'):
            depth.wider_hint(masked, z[:-1])

    def test_depth_validity_and_lens(self):
        z = np.array([[1., np.inf, -1, np.nan, 5, 40]])
        ok = np.array([[True, True, True, True, False, True]])
        np.testing.assert_array_equal(depth.masked_z(z, ok), [[1, 0, 0, 0, 0, 0]])
        with self.assertRaises(ValueError):
            depth.masked_z(z, ok.astype(float))
        self.assertGreater(depth.field_of_view(self.lens), 60)
        with self.assertRaises(ValueError):
            depth.field_of_view(dict(self.lens, cx=110))

    def test_shadow_ranking_favours_visible_gaps_without_changing_support(self):
        rows = [self.rows[i] for i in (4, 5, 6)]
        z = np.full((240, 320), 2., np.float32)
        stereo = z.copy()
        stereo[:, 2:24] = 0
        before = stereo.copy()
        candidates = depth.rank_views(rows, {5: z}, {5: stereo}, [[4, 5, 6]])
        self.assertEqual([c['side'] for c in candidates], ['left'])
        choice = candidates[0]
        self.assertAlmostEqual(choice['baselineM'], .1)
        self.assertGreater(choice['expectedVisibleFraction'], 0)
        self.assertTrue(choice['requiresNewPhoto'])
        self.assertFalse(choice['measured'])
        np.testing.assert_array_equal(stereo, before)
        self.assertEqual(depth.rank_views(rows, {5: z}, {5: z}, [[4, 5, 6]]), [])

    def test_shadow_ranking_abstains_without_independent_support(self):
        rows = [self.rows[i] for i in (4, 5, 6)]
        z = np.full((240, 320), 2., np.float32)
        stereo = z.copy()
        stereo[:, 2:24] = 0
        for prior in ({}, {5: np.zeros_like(z)}, {5: stereo * .1}):
            self.assertEqual(depth.rank_views(rows, {5: z}, prior, [[4, 5, 6]]), [])
        # The proposed left pose has already been used in another sweep.
        seen = dict(self.rows[1], pose=dict(self.rows[1]['pose'], position=dict(x=.3, y=1, z=0)))
        self.assertEqual(depth.rank_views(rows+[seen], {5: z}, {5: stereo}, [[4, 5, 6]]), [])
        rows[0]['pose']['position']['x'] = .5
        self.assertEqual(depth.rank_views(rows, {5: z}, {5: stereo}, [[4, 5, 6]]), [])

    def test_shadow_ranking_z_buffers_foreground_and_rejects_tracking_reset(self):
        rows = [self.rows[i] for i in (4, 5, 6)]
        z = np.full((240, 320), 2.04, np.float32)
        z[:, :160] = 1.02
        stereo = z.copy()
        # Left camera moves the foreground 50 px right and the gap only 25.
        # Only the right camera could see the far gap in this projection.
        stereo[:, 162:180] = 0
        def rank():
            return depth.rank_views(rows, {5: z}, {5: stereo}, [[4, 5, 6]])
        self.assertEqual([v['side'] for v in rank()], ['right'])
        stereo[:, 5:15] = 0
        ranked = rank()
        self.assertEqual([v['side'] for v in ranked], ['right', 'left'])
        self.assertGreater(ranked[0]['expectedVisibleFraction'], ranked[1]['expectedVisibleFraction'])
        rows[0]['epoch'] += 1
        with self.assertRaisesRegex(ValueError, 'tracking frame'):
            rank()

    def test_pin_and_exclude_conditioning(self):
        for name in depth.CHECKPOINTS:
            meta = dict(depth.model_identity(name), frames=[])
            self.assertEqual(score.predictor(meta)['model'], name)
            for change in (dict(measured=True), dict(revision='stale'), dict(checkpointSha256='other'),
                           dict(frames=[dict(inputDepthSha256='reference')])):
                with self.assertRaisesRegex(ValueError, 'Unexpected'):
                    score.predictor(dict(meta, **change))
            with self.assertRaisesRegex(ValueError, 'checkpoint'):
                depth.load_model(name, self.path/'kf-00000.jpg', 'cpu')
