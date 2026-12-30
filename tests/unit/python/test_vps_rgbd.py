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
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
has_solver = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if has_solver:
    import numpy as np
    import vps_rgbd as solver


@unittest.skipUnless(has_solver, 'Install scripts/requirements-vps-cpu.txt')
class ReferenceTests(unittest.TestCase):
    def test_tag_fixture_keeps_reference_times_without_model_inference(self):
        script = Path(__file__).resolve().parents[3] / 'scripts' / 'eval-grounded-sam2.py'
        spec = importlib.util.spec_from_file_location('prepare_tags', script)
        prep = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(prep)
        timing = [{'rgb': 'rgb/1.2.png'}, {'rgb': 'rgb/2.3.png'}]
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp).resolve()
            with (patch.object(sys, 'argv', [str(script), 'desk.tgz', tmp, '--prepare-tags']),
                  patch.object(prep, 'frames', return_value=timing),
                  patch.object(prep, 'prepare_tag_test') as prepare,
                  patch.object(prep.subprocess, 'run') as infer):
                prep.main()
            prepare.assert_called_once_with(Path('desk.tgz'), folder / 'frames', timing)
            infer.assert_not_called()
            self.assertEqual(json.loads((folder / 'timing.json').read_text()),
                             dict(dataset=prep.SEQUENCE, sha256=prep.SHA256, timing=timing))
            self.assertFalse((folder / 'report.json').exists())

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

    def test_map_rays_need_parallax_positive_depth_and_consistent_reprojections(self):
        def view(x, pixels):
            K = np.diag([400., 400., 1.])
            rays = np.c_[pixels, np.ones(len(pixels))] @ np.linalg.inv(K)
            return solver.WideView(np.array(pixels), None, np.array([x, 0., 0.]), rays, K)

        left = view(0., [[0., 0.]]*4)
        right = view(.5, [[-100., 0.], [-20., 0.], [100., 0.], [-100., 10.]])
        ids = np.arange(4)
        xyz, keep = solver.triangulate(left, ids, right, ids)
        np.testing.assert_allclose(xyz[0], [0, 0, 2], atol=1e-9)
        self.assertEqual(keep.tolist(), [True, False, False, False])
        self.assertFalse(solver.triangulate(left, ids, left, ids)[1].any())

    def test_ranked_recovery_counts_distinct_pixels_and_points_before_admission(self):
        K = np.array([[400., 0., 320.], [0., 400., 240.], [0., 0., 1.]])
        rng = np.random.default_rng(55)
        xy = np.array([[120.+40*x, 80.+35*y] for x in range(10) for y in range(10)])
        X = (np.c_[xy, np.ones(len(xy))] @ np.linalg.inv(K).T) * rng.uniform(2, 4, size=(100, 1))
        candidates = [(i, i, x) for i, x in enumerate(X)]
        self.assertIsNone(solver.solve(candidates[:49]*3, xy, K, 640, 480, ranked=True))
        self.assertIsNone(solver.solve(candidates, xy*.05, np.diag([.05, .05, 1]) @ K, 640, 480, ranked=True))
        recovered = solver.solve(candidates*2, xy, K, 640, 480, ranked=True)
        self.assertEqual(recovered['matches'], 100)
        self.assertEqual(recovered['inliers'], 100)

    def test_repeated_floor_alone_cannot_support_a_triangulated_pose(self):
        # A repeating wood texture can shift a camera by several boards with
        # nearly perfect reprojection and consistent motion across both images.
        K = np.array([[400., 0., 320.], [0., 400., 240.], [0., 0., 1.]])
        xy = np.array([[110.+46*i, 300.+23*j] for i in range(10) for j in range(8)])
        candidate = dict(position=dict(x=-4.42, y=2.6, z=0.), rotation=dict(x=0., y=0., z=0., w=1.),
                         reprojectionErrorPx=.8)
        rays = (np.c_[xy, np.ones(len(xy))] @ np.linalg.inv(K).T) * [1., -1., -1.]

        def confirm(heights, extra=0):
            depths = (heights-2.6)/rays[:, 1]
            points = rays*depths[:, None]+[-4.42, 2.6, 0.]
            indices = list(range(len(xy)))+[0]*extra+list(range(10))
            matches = [(.2, i, points[i]) for i in indices]
            pairs = [(i % 3, (i+1) % 3) for i in indices[:-10]]
            pairs += [(i % 3, (i+2) % 3) for i in indices[-10:]]
            return solver.corroborated(candidate, matches, pairs, xy, K, 640, 480)

        # The stage floor can have a nonzero elevation. Ignore centimetres of jitter.
        y = np.linspace(1.07, 1.13, len(xy))
        self.assertFalse(confirm(y))
        y[0] += .7
        self.assertFalse(confirm(y, 40))
        y[::5] += .6
        self.assertTrue(confirm(y))

    def test_multiple_map_baselines_can_recover_an_unseen_view_without_a_pose_hint(self):
        # A textured wall at z = -2 m, cut from three camera centres at the same
        # focal length. Centre offsets are exactly 100 pixels per metre.
        rng = np.random.default_rng(11)
        wall = rng.integers(0, 256, size=(320, 600), dtype=np.uint8)
        intrinsics = dict(width=400, height=320, fx=200., fy=200., cx=200., cy=160.)

        def jpeg(x):
            offset = 100 + round(x*100)
            return solver.cv2.imencode('.jpg', wall[:, offset:offset+400])[1].tobytes()

        def anchor(x, offset=0):
            camera = dict(position=dict(x=x+offset, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))
            return solver.calibrated_features(jpeg(x), intrinsics, camera)

        left, middle, right = anchor(-.4), anchor(0), anchor(.4)
        query = dict(image=dict(base64=base64.b64encode(jpeg(.1))), intrinsics=intrinsics)
        # Two identical descriptors cannot nominate a direct depth correspondence.
        depth = (np.ones((2, 128), 'f'), np.ones((2, 3)))
        ref = solver.Reference([depth]*3, set(), 'test', [left, middle, right])
        result = solver.localize(query, ref)
        self.assertEqual(result['geometry'], 'triangulated')
        self.assertGreaterEqual(result['inliers'], 50)
        self.assertEqual(result['selectedViews'], 3)
        suspect = dict(result, reprojectionErrorPx=1.5)
        self.assertFalse(solver.corroborated(suspect, [], [], None, None, 400, 320))
        np.testing.assert_allclose([result['position'][k] for k in 'xyz'], [.1, 0, 0], atol=.03)
        ref.stereo = [left, left]
        self.assertIsNone(solver.localize(query, ref))
        ref.stereo = [left]
        self.assertIsNone(solver.localize(query, ref))
        ref.stereo = [left, right]
        self.assertIsNone(solver.localize(query, ref))
        # Identical textures in two places agree with relative camera motion in both.
        # Even three-view support at both locations must never pick one by ordering.
        first = [left, middle, right]
        second = [anchor(x, 10) for x in (-.4, 0, .4)]
        for x in (.1, .2):
            query['image']['base64'] = base64.b64encode(jpeg(x))
            for choices in (first+second, second+first, first[::2]+second[::2], second[::2]+first[::2]):
                ref = solver.Reference([depth]*len(choices), set(), 'test', choices)
                self.assertIsNone(solver.localize(query, ref))

    def test_omitted_cameras_skip_geometry_without_fifty_possible_alternative_features(self):
        chosen = list(range(solver.MAX_VIEWS))
        views = [None]*(solver.MAX_VIEWS+2)
        counts = np.ones(len(views), dtype=int)
        nearest = np.ones((len(views), 100), dtype=int)
        nearest[-2:, 49:] = -1  # 98 observations across two cameras, only 49 features.
        # No pose or camera geometry is available until the cheap check passes.
        self.assertTrue(solver.omitted_views_agree(None, views, chosen, counts, nearest, None, None, None, 400, 320))

    def test_blurred_copy_outside_the_stereo_shortlist_can_veto_a_sharper_wall(self):
        rng = np.random.default_rng(11)
        wall = rng.integers(0, 256, size=(320, 640), dtype=np.uint8)
        camera = dict(width=400, height=320, fx=200., fy=200., cx=200., cy=160.)

        def jpeg(x, blurred=False):
            start = 120 + round(x*100)
            image = wall[:, start:start+400]
            if blurred:
                image = solver.cv2.GaussianBlur(image, (3, 3), .85)
            return solver.cv2.imencode('.jpg', image, [solver.cv2.IMWRITE_JPEG_QUALITY, 86 if blurred else 95])[1].tobytes()

        def anchor(x, offset, blurred):
            data = jpeg(x, blurred)
            pose = dict(position=dict(x=x+offset, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))
            # Only a narrow strip has measured depth. Stereo must do the work.
            _, xy, desc = solver.features(data)
            ids = np.argsort(xy[:, 1])[:50]
            u, v = np.floor(xy[ids].T) + .5
            points = np.column_stack([x+offset+(u-200)*.01, (160-v)*.01, np.full(len(u), -2.)])
            return (desc[ids], points), solver.calibrated_features(data, camera, pose)

        sharp = [anchor(x, 0., False) for x in np.linspace(-.74, .74, solver.MAX_VIEWS)]
        other = [anchor(x, 10., True) for x in (-.47, 0., .45)]
        same = [anchor(x, 0., True) for x in (-.47, 0., .45)]
        for x in (.1, .2):
            frame = dict(image=dict(base64=base64.b64encode(jpeg(x))), intrinsics=camera)

            def locate(anchors):
                depth, stereo = zip(*anchors)
                return solver.localize(frame, solver.Reference(depth, set(), 'test', stereo))

            self.assertAlmostEqual(locate(other)['position']['x'], 10.+x, delta=.03)
            self.assertAlmostEqual(locate(sharp+same)['position']['x'], x, delta=.03)
            self.assertIsNone(locate(sharp+other))

    def test_registered_depth_rejects_two_pooled_walls_without_a_strong_single_image(self):
        # Each anchor supplies fewer than 50 inliers. Pooling views recovers
        # both walls even though no single-image PnP can veto the other room.
        rng = np.random.default_rng(11)
        wall = rng.integers(0, 256, size=(320, 640), dtype=np.uint8)
        k = dict(width=400, height=320, fx=200., fy=200., cx=200., cy=160.)

        def jpeg(x, shift=0):
            start = 120 + round(x*100)
            photo = wall[:, start:start+400].copy()
            if shift:
                photo[:12, :12] = 255  # distinct photos, nearly identical texture
            return solver.cv2.imencode('.jpg', photo)[1].tobytes()

        def anchor(x, shift):
            _, xy, desc = solver.features(jpeg(x, shift))
            # Sparse depth samples at pixel centres on a plane two metres away.
            u, v = np.floor(xy[:80].T) + .5
            xyz = np.column_stack([x+shift+(u-200)*.01, (160-v)*.01, np.full(len(u), -2.)])
            return desc[:80], xyz

        a, b = [[anchor(x, shift) for x in (-.6, -.35, -.1, .32, .54, .7)] for shift in (0., 10.)]
        for x in (.1, .2):
            query = dict(image=dict(base64=base64.b64encode(jpeg(x))), intrinsics=k)

            def locate(views):
                return solver.localize(query, solver.Reference(views, set(), 'test'))

            for views, offset in ((a, 0.), (b, 10.)):
                result = locate(views)
                self.assertEqual(result['geometry'], 'registered-depth')
                self.assertGreaterEqual(result['inliers'], 50)
                self.assertFalse(any(c['inliers'] >= 50 for c in result['checks']))
                self.assertAlmostEqual(result['position']['x'], x+offset, delta=.03)
            self.assertIsNone(locate(a+b))
            self.assertIsNone(locate(b+a))

    def test_sparse_depth_requires_opt_in_registered_depth_and_distinct_anchors(self):
        rng = np.random.default_rng(93)
        wall = rng.integers(0, 256, size=(320, 600), dtype=np.uint8)
        camera = dict(width=400, height=320, fx=200., fy=200., cx=200., cy=160.)
        K = np.array([[200., 0., 200.], [0., 200., 160.], [0., 0., 1.]])

        def jpeg(offset):
            return solver.cv2.imencode('.jpg', wall[:, offset:offset+400])[1].tobytes()

        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            rows = []
            for i, x in enumerate((-.4, .4)):
                name = f'kf-{i:05d}'
                (folder/(name+'.jpg')).write_bytes(jpeg(100+round(x*100)))
                (folder/(name+'.depth')).write_bytes(np.full((320, 400), 2000, dtype='<u2').tobytes())
                rows.append(dict(
                    file=name+'.jpg', intrinsics=camera,
                    pose=dict(position=dict(x=x, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                    depth=dict(file=name+'.depth', width=400, height=320, intrinsics=camera, type='uint16le',
                               unit='millimetre', encoding='raw', registration='color-frame')))

            def manifest():
                (folder/'keyframes.jsonl').write_text('\n'.join(map(json.dumps, rows)))

            manifest()
            default = solver.reference(folder)
            self.assertFalse(default.binary)
            ref = solver.reference(folder, default, sparse=True)
            self.assertEqual(len(ref.binary), 2)
            self.assertIs(solver.reference(folder, ref, sparse=True), ref)

            def check(photos):
                return solver.sparse_solve(jpeg(110), camera, photos, K, 400, 320)

            match, count = check(ref.binary)
            self.assertEqual(count, 2)
            self.assertGreaterEqual(match['inliers'], 50)
            self.assertAlmostEqual(match['position']['x'], .1, delta=.05)
            left, right = ref.binary
            self.assertIsNone(check([left]))
            self.assertIsNone(check([left, (right[0], right[1], left[2])]))
            # Repeated wall with two equally well-supported positions.
            shift = np.array([10., 0., 0.])
            other = [(features, xyz+shift, centre+shift) for features, xyz, centre in ref.binary]
            self.assertIsNone(check(ref.binary+other))
            self.assertIsNone(check(other+ref.binary))
            rows[0]['depth']['registration'] = 'unknown'
            manifest()
            with self.assertRaisesRegex(ValueError, 'unregistered-depth'):
                solver.reference(folder, ref, sparse=True)


if __name__ == '__main__':
    unittest.main()
