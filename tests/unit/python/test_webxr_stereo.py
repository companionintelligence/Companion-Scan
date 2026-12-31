"""Metric, two-depth WebXR fixtures independent of the Meta replay renderer."""
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

from file_links import link_or_skip

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
available = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if available:
    import numpy as np
    from PIL import Image
    import webxr_stereo as stereo


@unittest.skipUnless(available, 'Install scripts/requirements-vps-cpu.txt')
class WebXRStereo(unittest.TestCase):
    def setUp(self):
        stereo.cv2.setNumThreads(1)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.rows = []
        self.rgb = np.random.default_rng(81).integers(24, 230, (240, 320, 3), dtype=np.uint8)
        # Camera looks along world -X, and moves along -Z.
        for i, step in enumerate([-1, 0, 1]):
            img = np.vstack([np.roll(self.rgb[:120], -12*step, axis=1),
                             np.roll(self.rgb[120:], -6*step, axis=1)])
            name = f'kf-{i:05d}.jpg'
            Image.fromarray(img).save(self.root / name, quality=95)
            self.rows.append(dict(index=i, file=name, scaleMode='webxr-metric', epoch=2, arRunId='run.2',
                                  intrinsics=dict(perFrame=True, width=320, height=240, fx=240, fy=240, cx=160, cy=120),
                                  pose=dict(position=dict(x=2, y=1, z=3-.08*step),
                                            rotation=dict(x=0, y=.5**.5, z=0, w=.5**.5))))

    def load(self):
        (self.root / 'keyframes.jsonl').write_text('\n'.join(map(json.dumps, self.rows)))
        return stereo.load(self.root, [0, 1, 2])

    def test_two_depths_colours_and_rotated_world_frame_survive_glb(self):
        rows, images = self.load()
        points, rgb, depth, _ = stereo.fuse(rows, images)
        self.assertGreater(len(points), .6*depth.size)
        data = stereo.glb(points, rgb)
        magic, version, length, n, chunk = struct.unpack_from('<4sIII4s', data)
        self.assertEqual((magic, version, length, chunk), (b'glTF', 2, len(data), b'JSON'))
        scene = json.loads(data[20:20+n])
        self.assertEqual(scene['meshes'][0]['primitives'][0]['mode'], 0)
        self.assertEqual(scene['accessors'][0]['count'], len(points))
        raw = np.frombuffer(data, '<f4', count=len(points)*3, offset=28+n).reshape(-1, 3)
        np.testing.assert_allclose(raw, points, atol=1e-5)
        y, x = np.nonzero(depth)
        expected = np.where(y < 120, 1.6, 3.2)
        self.assertLess(np.percentile(np.abs(depth[y, x] - expected), 95), .05)
        np.testing.assert_allclose(raw[:, 0], 2-depth[y, x], atol=1e-5)
        np.testing.assert_allclose(raw[:, 1], 1-(y-119.5)*depth[y, x]/240, atol=1e-5)
        np.testing.assert_allclose(raw[:, 2], 3-(x-159.5)*depth[y, x]/240, atol=1e-5)
        np.testing.assert_array_equal(rgb, images[1][y, x])

    def test_same_image_pan_and_random_frames_do_not_create_a_cloud(self):
        rows, _ = self.load()
        rng = np.random.default_rng(12)
        for pictures in ([self.rgb]*3, [np.roll(self.rgb, i, axis=1) for i in [12, 0, -12]],
                         [rng.permutation(self.rgb) for _ in rows]):
            with self.assertRaisesRegex(ValueError, 'support|flat pan'):
                stereo.fuse(rows, pictures)

    def test_periodic_detail_can_agree_on_the_wrong_surface(self):
        rows, _ = self.load()
        for period in (8, 12, 25):
            tile = np.tile(self.rgb[:, :period], (1, 1+320//period, 1))[:, :320]
            # Two depths with genuine motion, but each rectified patch has distant copies.
            images = [np.vstack([np.roll(tile[:120], -15*i, axis=1),
                                 np.roll(tile[120:], -6*i, axis=1)]) for i in (-1, 0, 1)]
            for precision in (False, True):
                with self.assertRaisesRegex(stereo.NoSupport, 'Repeating'):
                    stereo._checked_sweep(rows, images, precision=precision, defer_plane=True)

    def test_a_small_repeated_region_does_not_disqualify_the_whole_sweep(self):
        rows, images = self.load()
        images = [pic.copy() for pic in images]
        for image in images:
            image[:24] = np.tile(image[:24, :8], (1, 40, 1))
        for precision in (False, True):
            sweep, _ = stereo._checked_sweep(rows, images, precision=precision)
            self.assertGreater(len(sweep.points), 1000)

    def test_plane_witness_must_be_a_surface_not_a_line_or_intersection(self):
        y, x = np.indices((40, 42))
        front = np.column_stack((x.ravel()*.01, y.ravel()*.01, np.full(x.size, 2.)))
        proof = stereo._confirmed_patch(front, front + [1., 0., .005])
        self.assertEqual(proof['kind'], 'shared-plane')
        self.assertLess(proof['rmsM'], .005)
        self.assertIsNone(stereo._confirmed_patch(front, front[:500]))
        self.assertIsNone(stereo._confirmed_patch(front, front + [0., 0., .08]))
        line = front.copy()
        line[:, 1] = 0.
        self.assertIsNone(stereo._confirmed_patch(front, line))
        crossing = front.copy()
        crossing[:, 2] += .2*(front[:, 1]-.2)
        self.assertIsNone(stereo._confirmed_patch(front, crossing))
        clutter = front.copy()
        clutter[:, 2] += np.random.default_rng(12).uniform(-.019, .019, len(front))
        self.assertIsNone(stereo._confirmed_patch(front, clutter))

    def test_recovery_requires_independent_sweeps_and_real_relief_for_a_frontal_plane(self):
        groups = self.add_second_sweep(4.)
        witnesses, rejected = stereo.solve_sweeps(self.root, groups, precision=True)
        self.assertFalse(rejected)
        rows = [dict(r, index=r['index']+6) for r in self.rows[:3]]
        pan = [np.roll(self.rgb, -12*step, axis=1) for step in (-1, 0, 1)]
        with self.assertRaisesRegex(stereo.NoSupport, 'independent support'):
            stereo.recover_sweep(rows, pan, witnesses)
        with self.assertRaisesRegex(ValueError, 'two independent'):
            stereo.recover_sweep(rows, pan, witnesses[:1])
        with self.assertRaisesRegex(ValueError, 'distinct views'):
            stereo.recover_sweep(rows, pan, witnesses[:1]*2)
        with self.assertRaisesRegex(ValueError, 'tracking frame'):
            stereo.recover_sweep([dict(r, epoch=3) for r in rows], pan, witnesses)
        # A small, separately translated patch below the default 10% trim.
        region = np.s_[88:152, 128:192]
        for step, im in zip((-1, 0, 1), pan):
            im[region] = np.roll(self.rgb, -6*step, axis=1)[region]
        with self.assertRaisesRegex(stereo.NoSupport, 'flat pan'):
            stereo.fuse(rows, pan, precision=True)
        sweep, proof = stereo.recover_sweep(rows, pan, witnesses)
        self.assertEqual(proof['kind'], 'secondary-surface')
        self.assertGreater(proof['support'], 256)
        z = sweep.depth[region]
        self.assertAlmostEqual(np.median(z[z > 0]), 3.2, places=2)

    def test_low_contrast_depth_between_features_requires_real_matches(self):
        rows, _ = self.load()
        # Faint detail on two planes, with small distinct patches every
        # sixteen pixels. Leave a blank strip through both planes.
        y, x = np.indices((240, 320))
        rng = np.random.default_rng(23)
        faint = rng.integers(126, 133, (240, 320, 3), dtype=np.uint8)
        clear = (x % 16 < 4) & (y % 16 < 4)
        faint[clear] = rng.integers(48, 196, (clear.sum(), 3), dtype=np.uint8)
        faint[:, 144:176] = 128
        images = [np.vstack([np.roll(faint[:120], -12*step, axis=1), np.roll(faint[120:], -6*step, axis=1)])
                  for step in (-1, 0, 1)]
        _, _, depth, _ = stereo.fuse(rows, images)
        self.assertGreater(np.mean(depth > 0), .60)
        self.assertFalse(depth[:, 148:172].any())
        expected = np.where(y < 120, 1.6, 3.2)
        self.assertLess(np.percentile(np.abs(depth - expected)[depth > 0], 95), .025)

    def test_depth_step_not_smoothed_across_an_occlusion(self):
        rows, images = self.load()
        _, _, depth, _ = stereo.fuse(rows, images)
        # A neighbourhood covering both depths must abstain near the edge.
        self.assertFalse(depth[117:123, 40:-40].any())

    def test_fitted_depth_requires_two_dimensional_seeds_and_agreement(self):
        y, x = np.indices((64, 64))
        tilted = 1/(.25 + .0005*x + .001*y)
        line = np.where(y == 32, tilted, 0.)
        self.assertFalse(stereo.local_consensus(line, tilted).any())
        sparse = np.where((y % 4 == 0) & (x % 4 == 0), tilted, 0.)
        candidate = tilted.copy()
        candidate[22, 22] = 0.
        candidate[33, 33] *= 1.05
        fitted = stereo.local_consensus(sparse, candidate)
        self.assertEqual(fitted[22, 22], 0)
        self.assertEqual(fitted[33, 33], 0)
        np.testing.assert_allclose(fitted[24:32, 24:32], tilted[24:32, 24:32], atol=1e-6)

    def test_supplied_scale_error_cannot_be_detected_from_the_images(self):
        rows, images = self.load()
        _, _, reference, _ = stereo.fuse(rows, images)
        for i in [0, 2]:
            pose = rows[i]['pose']['position']
            pose['z'] = 3 + 1.05*(pose['z'] - 3)
        _, _, biased, _ = stereo.fuse(rows, images)
        common = (reference > 0) & (biased > 0)
        self.assertGreater(common.mean(), .6)
        np.testing.assert_allclose(biased[common], 1.05*reference[common], atol=1e-5)

    def test_no_or_inconsistent_displacement(self):
        rows, images = self.load()
        for z in (3., 2.96, 3.16, 10.):
            rows[0]['pose']['position']['z'] = z
            with self.assertRaises(ValueError):
                stereo.fuse(rows, images)

    def test_refuse_uncertain_calibration_mixed_tracking_and_traversal(self):
        for key, value in [('arRunId', 'other'), ('epoch', 1), ('scaleMode', 'xr8-absolute'),
                           ('file', '../kf-00000.jpg'), ('file', 'kf-00001.jpg'), ('poseUnavailable', True)]:
            old = self.rows[0].get(key)
            self.rows[0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load()
            self.rows[0][key] = old
        lens = self.rows[1]['intrinsics']
        for key, value in [('perFrame', False), ('fx', 0.), ('cy', float('nan')), ('height', 242)]:
            old = lens[key]
            lens[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load()
            lens[key] = old

    def test_reject_symlinked_photo(self):
        file = self.root / self.rows[1]['file']
        file.unlink()
        link_or_skip(self, file, self.rows[2]['file'])
        with self.assertRaises(ValueError):
            self.load()

    def add_second_sweep(self, shift):
        for row in list(self.rows):
            other = json.loads(json.dumps(row))
            other['index'] += 3
            other['file'] = f"kf-{other['index']:05d}.jpg"
            other['pose']['position']['y'] += shift
            (self.root / other['file']).write_bytes((self.root / row['file']).read_bytes())
            self.rows.append(other)
        self.load()
        return [[0, 1, 2], [3, 4, 5]]

    def test_sweeps_share_one_origin_and_preserve_exact_samples(self):
        groups = self.add_second_sweep(4.)
        pts, rgb, meta = stereo.sweep_cloud(self.root, groups)
        self.assertEqual((meta['arRunId'], meta['epoch']), ('run.2', 2))
        first, second = meta['sweeps']
        n = first['count']
        self.assertGreater(n, 500)
        self.assertEqual(second['offset'], n)
        self.assertEqual(second['indices'], groups[1])
        self.assertLess(pts[:n, 1].max(), pts[n:, 1].min())
        self.assertEqual(len(pts), n + second['count'])
        raw, colour, _, _ = stereo.fuse(*stereo.load(self.root, groups[0]))
        originals = set(map(bytes, np.column_stack([raw, colour])))
        self.assertTrue(all(bytes(p) in originals for p in np.column_stack([pts[:n], rgb[:n]])))
        data = stereo.glb(pts, rgb, meta)
        size = struct.unpack_from('<I', data, 12)[0]
        self.assertEqual(json.loads(data[20:20+size])['nodes'][0]['extras'], meta)
        # At a voxel boundary the GLB's float32 value can fall just to
        # the other side of its float64 input. Test the exported points.
        saved = np.frombuffer(data, '<f4', count=len(pts)*3, offset=28+size).reshape(-1, 3)
        voxels = np.floor(saved.astype(float)/meta['voxelSizeM'])
        self.assertEqual(len(np.unique(voxels, axis=0)), len(saved))

    def test_sweeps_refuse_mixed_frame_even_when_each_sweep_is_valid(self):
        groups = self.add_second_sweep(1.)
        for k, v in [('epoch', 3), ('arRunId', 'separate.2')]:
            old = self.rows[3][k]
            for row in self.rows[3:]:
                row[k] = v
            self.load()
            with self.assertRaisesRegex(ValueError, 'tracking frame'):
                stereo.sweep_cloud(self.root, groups)
            for row in self.rows[3:]:
                row[k] = old
        self.load()
        with self.assertRaisesRegex(ValueError, 'ordered'):
            stereo.sweep_cloud(self.root, [[0, 1, 2], [2, 3, 4]])

    def test_repeated_view_never_doubles_the_point_count(self):
        groups = self.add_second_sweep(0.)
        pts, _, meta = stereo.sweep_cloud(self.root, groups)
        self.assertEqual(meta['sweeps'][1]['count'], 0)
        self.assertEqual(meta['sweeps'][0]['count'], len(pts))
        self.assertNotIn('precision', meta)
        for entry in meta['sweeps']:
            self.assertNotIn('oneSided', entry)
            self.assertEqual(entry['raw'], entry['lowSignal'] + entry['unsupportedPatch']
                             + entry['ambiguousDepth'] + entry['conflicts'] + entry['duplicates'] + entry['count'])

    def test_precision_option_requires_multiple_sweeps_and_records_provenance(self):
        self.add_second_sweep(0.)
        output = self.root / 'points.glb'
        argv = ['webxr_stereo', str(self.root), str(output), '0', '1', '2', '--precision']
        with patch.object(sys, 'argv', argv), patch.object(sys, 'stderr', io.StringIO()) as err:
            with self.assertRaises(SystemExit):
                stereo.main()
            self.assertIn('--precision requires --add', err.getvalue())
            self.assertFalse(output.exists())
        argv.extend(['--add', '3', '4', '5'])
        with patch.object(sys, 'argv', argv), patch.object(sys, 'stdout', io.StringIO()):
            stereo.main()
        raw = output.read_bytes()
        size = struct.unpack_from('<I', raw, 12)[0]
        meta = json.loads(raw[20:20+size])['nodes'][0]['extras']
        self.assertIs(meta['precision'], True)
        for entry in meta['sweeps']:
            self.assertGreater(entry['oneSided'], 0)
            self.assertEqual(entry['raw'], entry['lowSignal'] + entry['unsupportedPatch']
                             + entry['ambiguousDepth'] + entry['oneSided'] + entry['conflicts']
                             + entry['duplicates'] + entry['count'])

    def test_lateral_support_does_not_extend_a_silhouette_or_fill_a_hole(self):
        valid = np.ones((20, 24), dtype=bool)
        valid[:, 12:] = False
        valid[6, 6] = False
        keep = stereo.lateral_support(valid)
        self.assertFalse(keep[:, 0].any())  # No reflected support at the image border
        self.assertFalse(keep[:, 11:].any())
        self.assertFalse(keep[6, 6])
        self.assertTrue(keep[6, 5] and keep[6, 10])
        np.testing.assert_array_equal(keep[:, ::-1], stereo.lateral_support(valid[:, ::-1]))

    def test_lateral_support_needs_five_independent_rays_each_side(self):
        valid = np.zeros((9, 9), dtype=bool)
        valid[:, :5] = True
        valid[1:5, 7] = True
        self.assertFalse(stereo.lateral_support(valid)[4, 4])
        valid[5, 7] = True
        self.assertTrue(stereo.lateral_support(valid)[4, 4])

    def test_precision_rescues_a_locally_supported_plane_without_filling_missing_rays(self):
        y, x = np.indices((64, 64))
        tilted = 1/(.25 + .0005*x + .001*y)
        # The large patch straddles two planes. The smaller one at x=24
        # sees only the near side and still needs independent stereo.
        pair = np.where(x < 32, tilted, tilted + 1.)
        seeds = pair.copy()
        seeds[18:42, 16:31] = 0
        wide = stereo.local_consensus(seeds, pair)
        self.assertEqual(wide[30, 24], 0.)
        stable = stereo.precision_consensus(seeds, pair, pair, 150.)
        self.assertAlmostEqual(stable[30, 24], tilted[30, 24], places=6)
        self.assertEqual(stable[30, 31], 0.)
        self.assertEqual(stable[30, 32], 0.)
        np.testing.assert_array_equal(stable[wide > 0], wide[wide > 0])
        gap = pair.copy()
        gap[30, 24] = 0.
        self.assertEqual(stereo.precision_consensus(seeds, pair, gap, 150.)[30, 24], 0.)

    def test_precision_refuses_disagreement_in_a_weak_patch(self):
        left = np.full((41, 41), 2.)
        right = np.full_like(left, 2.05)
        # A 2.5% disagreement passes the broad high-contrast screen.
        # It must not seed a plane when high-contrast matches are absent.
        self.assertTrue(stereo.agreed(left, right).all())
        self.assertFalse(stereo.precision_consensus(np.zeros_like(left), left, right, 150.).any())

    def test_faint_plane_needs_resolvable_disparity_on_the_shorter_baseline(self):
        pair = np.full((41, 41), 3.)
        seeds = np.zeros_like(pair)
        # A 10 cm change at 3 m displaces a ray by 0.65 px for fx*B=60
        # and 0.86 px for fx*B=80. The reciprocal tolerance is 0.75 px.
        self.assertFalse(stereo.precision_consensus(seeds, pair, pair, 60.).any())
        self.assertAlmostEqual(stereo.precision_consensus(seeds, pair, pair, 80.)[20, 20], 3.)
        # A confident wide fit takes precedence, including at distance.
        self.assertAlmostEqual(stereo.precision_consensus(pair, pair, pair, 60.)[20, 20], 3.)

    def test_precision_rejects_a_horizontal_as_well_as_a_vertical_silhouette(self):
        valid = np.ones((31, 31), dtype=bool)
        valid[16:] = False
        valid[7, 8] = False
        self.assertTrue(stereo.lateral_support(valid)[15, 12])
        keep = stereo.silhouette_support(valid)
        self.assertFalse(keep[14:].any())
        self.assertFalse(keep[7, 8])
        self.assertTrue(keep[7, 12])
        self.assertFalse(keep[0].any())
        self.assertFalse(keep[:, 0].any())
        flipped = stereo.silhouette_support(valid[::-1, ::-1])
        np.testing.assert_array_equal(keep, flipped[::-1, ::-1])
        self.assertFalse(stereo.silhouette_support(valid.T)[:, 14:].any())

    def test_complete_surface_can_bridge_faint_texture_but_never_a_hole(self):
        # The centre has good two-sided matches nearby but no verified
        # outer strips. Require geometric support for all 49 patch rays.
        verified = np.zeros((17, 17), bool)
        verified[6:11, 6:11] = True
        surface = np.ones_like(verified)
        self.assertFalse(stereo.silhouette_support(verified)[8, 8])
        self.assertTrue(stereo.silhouette_support(verified, surface)[8, 8])
        for y, x in ((5, 5), (11, 11), (5, 8), (8, 11)):
            surface[y, x] = False
            self.assertFalse(stereo.silhouette_support(verified, surface)[8, 8])
            surface[y, x] = True
        verified[8, 8] = False
        self.assertFalse(stereo.silhouette_support(verified, surface)[8, 8])

    def test_full_depth_patch_cannot_replace_two_sided_verification(self):
        surface = np.ones((17, 17), bool)
        verified = surface.copy()
        verified[9:] = False
        for mask in (verified, verified.T, verified[::-1], verified[::-1].T):
            self.assertFalse(stereo.silhouette_support(mask, surface)[8, 8])
        # A patch at the image boundary cannot use reflected neighbours.
        valid = np.ones_like(verified)
        self.assertFalse(stereo.silhouette_support(valid, surface)[2, 8])
        self.assertFalse(stereo.silhouette_support(valid, surface)[8, 2])

    def test_precision_island_needs_consistent_baselines(self):
        # Both baselines agree on this small patch. A few retained centre
        # points can bridge its missing outer strips if the geometry agrees.
        surface = np.ones((19, 19), bool)
        valid = np.zeros_like(surface)
        valid[6:13, 8:11] = True
        disparity = np.zeros_like(surface, dtype=float)
        self.assertTrue(stereo.silhouette_support(valid, surface, disparity)[9, 9])
        disparity[9, 9] = .60
        self.assertTrue(stereo.silhouette_support(valid, surface, disparity)[9, 9])
        disparity[:] = .60
        self.assertFalse(stereo.silhouette_support(valid, surface, disparity)[9, 9])
        self.assertTrue(stereo.silhouette_support(surface, surface, disparity)[9, 9])

    def test_disagreement_only_removes_one_sided_support_on_a_broken_surface(self):
        valid = np.ones((25, 25), bool)
        valid[:, 17:] = False
        surface = np.ones_like(valid)
        disparity = np.full(valid.shape, .7)
        self.assertTrue(stereo.silhouette_support(valid, surface, disparity)[12, 12])
        surface[14, 15] = False
        valid[14, 15] = False
        self.assertTrue(stereo.silhouette_support(valid, surface)[12, 12])
        self.assertFalse(stereo.silhouette_support(valid, surface, disparity)[12, 12])
        self.assertFalse(stereo.silhouette_support(valid.T, surface.T, disparity.T)[12, 12])
        disparity[12, 12] = .49
        self.assertTrue(stereo.silhouette_support(valid, surface, disparity)[12, 12])
        self.assertFalse(stereo.silhouette_support(valid, surface, disparity)[14, 15])

    def test_side_views_must_prefer_the_given_depth(self):
        rows, images = self.load()
        y, x = np.indices((240, 320))
        truth = np.where(y < 120, 1.6, 3.2)
        core = (x > 40) & (x < 280) & (np.abs(y-120) > 12)
        # Both layers fit the texture, with the camera rotated into world -X.
        good = stereo.reprojection_support(rows, images, truth)
        self.assertGreater(good[core].mean(), .95)
        for sign in (-1, 1):
            biased = stereo.reprojection_support(rows, images, truth + sign*.10)
            self.assertLess(biased[core].mean(), .05)
        missing = truth.copy()
        missing[:, 40:60] = 0
        self.assertFalse(stereo.reprojection_support(rows, images, missing)[:, 40:60].any())

    def test_identical_costs_and_unreflected_borders_cannot_confirm_depth(self):
        rows, images = self.load()
        same = [np.full_like(img, 145) for img in images]
        z = np.full((240, 320), 1.6)
        self.assertFalse(stereo.reprojection_support(rows, same, z).any())
        # Matching side views cannot override a centre view occlusion.
        blocked = [images[0], np.zeros_like(images[1]), images[2]]
        self.assertFalse(stereo.reprojection_support(rows, blocked, z)[:100].any())
        support = stereo.reprojection_support(rows, images, z)
        self.assertFalse(support[:, :12].any())
        self.assertFalse(support[:, -12:].any())

    def test_sparse_streaks_depth_steps_and_isolated_peaks_are_not_solid_surfaces(self):
        y, x = np.indices((64, 96))
        z = 1.5 + .003*x + .002*y
        z[:24, 34:] += .3
        z[40:48, :] = 0
        z[43:46, :] = 1.
        z[15, 71] -= .12
        z[12, 16] = 0
        mask = stereo.supported_patch(z)
        self.assertTrue(mask[12, 15])   # Nearby smooth slope
        self.assertFalse(mask[12, 16])  # No measurement
        self.assertFalse(mask[15, 71])  # Isolated spike
        self.assertFalse(mask[12, 34])  # Two layers
        self.assertFalse(mask[44, :].any())  # Narrow streak
        self.assertFalse(mask[0, 0])  # Edges cannot borrow reflected matches

    def test_unusable_sweeps_are_reported_and_never_relax_the_required_count(self):
        groups = self.add_second_sweep(4.)
        for row in self.rows[:3]:
            other = dict(row, index=row['index']+6, file=f"kf-{row['index']+6:05d}.jpg")
            (self.root / other['file']).write_bytes((self.root / self.rows[1]['file']).read_bytes())
            self.rows.append(other)
        self.load()
        bad = [6, 7, 8]
        with self.assertRaisesRegex(ValueError, 'two supported'):
            stereo.sweep_cloud(self.root, [groups[0], bad])
        _, _, meta = stereo.sweep_cloud(self.root, [*groups, bad])
        self.assertEqual(len(meta['rejected']), 1)
        self.assertEqual(meta['rejected'][0]['indices'], bad)
        self.assertIn('support', meta['rejected'][0]['reason'])

    def test_conflict_filter_does_not_erase_occluded_points(self):
        row = self.rows[1]
        depth = np.full((240, 320), 2.)
        pts = np.array([[1., 1., 3.], [0., 1., 3.], [-1., 1., 3.], [4., 1., 3.]])
        np.testing.assert_array_equal(stereo.in_free_space(pts, row, depth), [True, False, False, False])
        depth[118:122, 158:162] = 0
        self.assertFalse(stereo.in_free_space(pts, row, depth).any())

    def test_precision_chooses_a_supported_ray_and_keeps_source_order_on_ties(self):
        rows, _ = self.load()
        # Two pairs in shared 1 cm voxels. The second sweep has a flatter
        # patch for the first pair. The second pair ties and stays first.
        points = np.array([[.002, .002, 1.002], [.022, .002, 1.002]])
        depth = np.zeros((240, 320))
        def sweep(shift, score):
            colours = np.full((2, 3), 100 if shift else 42, 'uint8')
            return stereo.Sweep(rows, points+shift, colours, depth, 0, 0, 0, 0, np.array(score))

        a, b = sweep(0, [.001, 0]), sweep(.002, [0, 0])
        xyz, rgb, meta = stereo.combine([a, b], [])
        np.testing.assert_array_equal(xyz, [a.points[1], b.points[0]])
        np.testing.assert_array_equal(rgb, [a.rgb[1], b.rgb[0]])
        self.assertEqual([(r['offset'], r['count'], r['duplicates']) for r in meta['sweeps']],
                         [(0, 1, 1), (1, 1, 1)])

    def test_voxel_ranking_requires_an_intact_patch_and_favours_a_local_fit(self):
        depth = np.ones((21, 21))
        depth[5, 4] = 0
        depth[6, 4] = np.nan
        depth[7, 7] += .035
        surface = stereo.supported_patch(depth)
        gap = stereo.patch_error(depth, surface)
        self.assertTrue(np.isinf(gap[7, 7]))
        self.assertTrue(np.isinf(gap[2, 3]))
        self.assertAlmostEqual(gap[7, 8], .035**2/49)
        depth[5:7, 4] = 1.
        solid = stereo.patch_error(depth, stereo.supported_patch(depth))
        self.assertAlmostEqual(solid[7, 7], 48*.035**2/49)
        self.assertLess(solid[7, 8], solid[7, 7])
        self.assertTrue(np.isinf(solid[3, 3]))
        self.assertAlmostEqual(solid[14, 14], 0.)

    def test_wider_signal_requires_surface_continuity_and_matching_support(self):
        rows, _ = self.load()
        d = np.full((240, 320), 1.6)
        # A thin vertical line just outside the usual 9x9 footprint.
        image = np.full((240, 320, 3), 128, np.uint8)
        image[:, 166] = 172
        surface = np.ones_like(d, bool)
        self.assertFalse(stereo.distinguishable(rows, image, d)[120, 160])
        self.assertTrue(stereo.distinguishable(rows, image, d, surface=surface)[120, 160])
        # The wider footprint must not borrow an edge from a different
        # surface, bridge a missing corner or manufacture a missing ray.
        for area in (np.s_[117:118, 157:158], np.s_[:, 165:168], np.s_[120:121, 160:161]):
            broken = surface.copy()
            broken[area] = False
            self.assertFalse(stereo.distinguishable(rows, image, d, surface=broken)[120, 160])
        d[120, 160] = 0
        self.assertFalse(stereo.distinguishable(rows, image, d, surface=surface)[120, 160])

    def test_precision_signal_keeps_the_distance_and_contrast_floor(self):
        rows, _ = self.load()
        d = np.full((240, 320), 1.6)
        surface = np.ones_like(d, bool)
        image = np.full((240, 320, 3), 128, np.uint8)
        self.assertFalse(stereo.distinguishable(rows, image, d, surface=surface).any())
        image[:, 166] = 148
        self.assertTrue(stereo.distinguishable(rows, image, d, surface=surface)[120, 160])
        rows[0]['pose']['position']['z'] = 3.04
        self.assertFalse(stereo.distinguishable(rows, image, d * 3, surface=surface)[120, 160])
        image[:] = 128
        image[126] = 172
        self.assertFalse(stereo.distinguishable(rows, image, d, surface=surface).any())

    def test_distance_gate_uses_both_baselines_and_horizontal_signal(self):
        rows, _ = self.load()
        y, x = np.indices((240, 320))
        d = np.where(x < 160, 1., 5.)
        ramp = np.repeat((x//2)[:, :, None], 3, axis=2).astype('uint8')
        mask = stereo.distinguishable(rows, ramp, d)
        self.assertTrue(mask[:, 10:150].all())
        self.assertFalse(mask[:, 170:300].any())
        self.assertFalse(stereo.distinguishable(rows, ramp.transpose(1, 0, 2)[:240], d[:, :240]).any())
        # Smaller sideways steps lose disparity sooner, even if only one
        # of the two steps is short.
        rows[0]['pose']['position']['z'] = 3.04
        self.assertFalse(stereo.distinguishable(rows, ramp, d).any())


if __name__ == '__main__':
    unittest.main()
