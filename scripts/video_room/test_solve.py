"""Exercise real CPU reconstruction on small, deterministic synthetic camera walks."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

if __package__:
    from .solve import _evidence, _flow_neighbor, _nonplanar, _project, _triangulate, solve_frames
else:
    from solve import _evidence, _flow_neighbor, _nonplanar, _project, _triangulate, solve_frames


def _sequence(folder, mode, count=8):
    """Render textured, front-facing patches at three depths with known camera motion."""
    w, h, f = 288, 196, 250.
    v, u = np.mgrid[:h, :w].astype(np.float32)
    x = (u - (w - 1)/2) / f
    y = (v - (h - 1)/2) / f
    rng = np.random.default_rng(871)
    texture = rng.integers(0, 256, (6, 720, 1024), dtype=np.uint8)
    layers = [cv2.GaussianBlur(t, (5, 5), .85) for t in texture]
    files = []
    for i in range(count):
        # Translate sideways, or pivot a camera at a single point in space.
        pure = mode == 'rotate'
        offset = 0 if pure else (i * 7 / (count-1) - 3.5) * .135
        theta = (i-3.5)*.039 if pure else 0
        z = np.cos(theta) - np.sin(theta)*x
        dx = (np.cos(theta)*x + np.sin(theta))/z
        dy = y/z
        frame = np.zeros((h, w), dtype=np.uint8)
        for j, depth in enumerate((5.3, 3.4, 2.15)):
            if mode == 'flat' and j:
                break
            X = dx*depth + offset
            Y = dy*depth
            visible = (np.ones_like(x, dtype=bool) if j == 0 else
                       ((X > .44) & (X < 1.61) & (Y > -.68) & (Y < .48)) if j == 1 else
                       ((X > -.84) & (X < .04) & (Y > -.29) & (Y < .61)))
            layer = layers[j + (3 if mode == 'cut' and i >= 4 else 0)]
            value = cv2.remap(layer, (X*f/depth + 512).astype('f'),
                              (Y*f/depth + 360).astype('f'), cv2.INTER_LINEAR)
            frame[visible] = value[visible]
        files.append(folder / f'private-{i}.jpg')
        if not cv2.imwrite(str(files[-1]), frame):
            raise RuntimeError('JPEG writer unavailable')
    return files


class SolveTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.work = self.root / 'scratch'
        self.work.mkdir()
        (self.work/'unrelated.txt').write_text('unchanged')

    def tearDown(self):
        self.assertEqual(list(self.work.iterdir()), [self.work/'unrelated.txt'])
        self.assertEqual((self.work/'unrelated.txt').read_text(), 'unchanged')

    def test_recover_and_reproject(self):
        frames = _sequence(self.root, 'walk')
        d = solve_frames(frames, self.work, focal_px=250)
        points, cameras = d['points'], d['cameras']
        self.assertGreater(len(points), 160)
        self.assertEqual(d['colors'].shape, points.shape)
        self.assertEqual(d['colors'].dtype, np.uint8)
        self.assertGreater(d['metrics']['flow_points'], 50)
        json.dumps(d['metrics'], allow_nan=False)
        self.assertEqual([v['index'] for v in cameras], list(range(len(frames))))
        np.testing.assert_allclose(cameras[0]['R'], np.diag([1., -1., -1.]), atol=1e-6)
        np.testing.assert_allclose(cameras[0]['t'], 0, atol=1e-6)
        counts = np.zeros(len(points), dtype=int)
        centers = []
        for view in cameras:
            centers.append(-view['R'].T @ view['t'])
            self.assertAlmostEqual(view['K'][0, 0], 250)
            ids = view['ids']
            self.assertEqual(len(np.unique(ids)), len(ids))
            counts[ids] += 1
            pixel, _ = cv2.projectPoints(points[ids], view['R'], view['t'], view['K'], view['dist'])
            error = np.linalg.norm(pixel.reshape(-1, 2)-view['uv'], axis=1)
            self.assertLess(error.max(), 2.81)
            self.assertTrue(np.all(points[ids] @ view['R'][2]+view['t'][2] > 0))
        self.assertGreaterEqual(counts.min(), 3)
        self.assertTrue(np.all(np.diff(np.array(centers)[:, 0]) > 0))

    def test_weak_motion_and_cuts_fail_closed(self):
        for mode in ('rotate', 'flat', 'cut'):
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                solve_frames(_sequence(self.root, mode), self.work, focal_px=250)

    def test_lens_fit_cannot_manufacture_parallax_on_a_static_panorama(self):
        # A pinhole camera pans about a fixed center. With free intrinsics a
        # different, curved lens and a fictitious arc of camera centers can
        # explain those pixels to a fraction of a pixel on a unit sphere.
        yaw, pitch = np.deg2rad(np.mgrid[-50:51:5, -28:29:5].reshape(2, -1))
        points = np.column_stack((np.sin(yaw)*np.cos(pitch), np.sin(pitch),
                                  np.cos(yaw)*np.cos(pitch)))
        pinhole = np.array([[480., 0, 479.5], [0, 480., 359.5], [0, 0, 1.]])
        fitted = pinhole.copy()
        fitted[0, 0] = fitted[1, 1] = 480*1.296
        views, curved = [], []
        distortion = np.array([.19, 0, 0, 0, 0])
        for angle in np.deg2rad(np.arange(-24, 25, 8)):
            r = cv2.Rodrigues(np.array([0., angle, 0.]))[0]
            observed = _project(points, dict(R=r, t=np.zeros(3), K=pinhole, dist=np.zeros(5)))[0]
            visible = (observed >= 0).all(1) & (observed < [959, 719]).all(1)
            view = dict(width=960, height=720, K=fitted, dist=distortion,
                        R=r, t=np.array([0., 0., .296]), ids=np.flatnonzero(visible), uv=observed[visible])
            projected = _project(points[visible], view)[0]
            self.assertLess(np.linalg.norm(projected-view['uv'], axis=1).max(), 2.8)
            views.append(view)

            # Conversely, a genuinely curved lens breaks the homography in
            # the original pixels. Its corrected tracks still show a pure pan.
            lens = dict(width=960, height=720, R=r, K=pinhole, dist=distortion, t=np.zeros(3))
            observed = _project(points, lens)[0]
            visible = (observed >= 0).all(1) & (observed < [959, 719]).all(1)
            curved.append(dict(**lens, ids=np.flatnonzero(visible), uv=observed[visible]))
        with self.assertRaisesRegex(ValueError, 'depth variation'):
            _evidence(points, views)
        with self.assertRaisesRegex(ValueError, 'depth variation'):
            _evidence(points, curved)

    def test_degenerate_homography_cannot_vote_for_depth(self):
        xy = np.column_stack((np.arange(40.), np.zeros(40)))
        self.assertFalse(_nonplanar(xy, xy))

    def test_translated_distorted_views_still_supply_depth(self):
        rng = np.random.default_rng(871)
        points = rng.uniform([-1.1, -.75, 2.], [1.1, .75, 5.3], size=(300, 3))
        lens = np.array([[480., 0, 479.5], [0, 480., 359.5], [0, 0, 1.]])
        for k in (-.16, .19):
            with self.subTest(k=k):
                views = []
                for x in np.linspace(-.4, .4, 8):
                    view = dict(width=960, height=720, K=lens, dist=np.array([k, 0, 0, 0, 0]),
                                R=np.eye(3), t=np.array([x, 0., 0.]), ids=np.arange(len(points)))
                    view['uv'] = _project(points, view)[0]
                    views.append(view)
                self.assertGreaterEqual(_evidence(points, views)['nonplanar_views'], 2)

    def test_repeated_frame_malformed_inputs_and_sparse_evidence(self):
        frames = _sequence(self.root, 'walk')
        with self.assertRaises(ValueError):
            solve_frames([frames[0]] * 6, self.work)
        with self.assertRaises(ValueError):
            solve_frames(frames[:5], self.work)
        with self.assertRaises(ValueError):
            solve_frames(frames, self.work, focal_px=float('nan'))
        frames[2].write_bytes(b'invalid')
        with self.assertRaises(ValueError):
            solve_frames(frames, self.work)
        for i, frame in enumerate(frames):
            cv2.imwrite(str(frame), np.full((192, 320), 12*i, dtype=np.uint8))
        with self.assertRaises(ValueError):
            solve_frames(frames, self.work)

    def test_widen_flow_window_only_with_track_support(self):
        xyz = np.tile([0., 0., 4.], (40, 1))
        views = [dict(R=np.eye(3), t=np.array([i*.06, 0., 0.]), ids=np.arange(len(xyz)))
                 for i in range(-4, 5)]
        self.assertEqual(_flow_neighbor(views, xyz, 4, 1), 7)
        self.assertEqual(_flow_neighbor(views, xyz, 4, -1), 1)
        views[6]['ids'] = np.arange(3)
        self.assertEqual(_flow_neighbor(views, xyz, 4, 1), 5)

    def test_bad_flow_or_no_baseline_cannot_add_depth(self):
        xyz = np.array([[.2, -.03, 3.], [.1, 0, 4.], [-.15, .08, 6.]])
        K = np.array([[520., 0, 300], [0, 520, 200], [0, 0, 1.]])
        views = [dict(K=K, dist=np.array([-.04, 0, 0, 0, 0.]), R=np.eye(3),
                      t=np.array([x, .0, .0])) for x in (.24, .0, -.24)]
        obs = [_project(xyz, v)[0] for v in views]
        pts, accepted = _triangulate(views, obs)
        np.testing.assert_allclose(pts, xyz, atol=1e-6)
        self.assertTrue(accepted.all())
        obs[1][0] += [3., 10.]
        _, kept = _triangulate(views, obs)
        self.assertEqual(kept.tolist(), [False, True, True])
        _, kept = _triangulate(views[:1]*3, obs[:1]*3)
        self.assertFalse(kept.any())


if __name__ == '__main__':
    unittest.main()
