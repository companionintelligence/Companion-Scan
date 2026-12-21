"""Stereo support cannot turn a masked model ray or unsupported hole into a measurement."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'scripts'))
available = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if available:
    import numpy as np
    from PIL import Image
    import mapanything_support as support
    spec = importlib.util.spec_from_file_location('compare', ROOT/'tests/support/score-mapanything-support.py')
    compare = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(compare)


@unittest.skipUnless(available, 'Requires OpenCV, SciPy, NumPy and Pillow')
class Support(unittest.TestCase):
    def setUp(self):
        support.cv2.setNumThreads(1)

    def test_local_scale_corrects_two_surfaces_without_using_even_rows(self):
        anchors = np.full((128, 128), 2.)
        anchors[:, 64:] = 4.
        predicted = np.full_like(anchors, 2.4)
        predicted[:, 64:] = 3.2
        predicted[60, 13] = 0
        before, after, factor = support.dense_pair(anchors, predicted)
        self.assertGreater(abs(before[60, 24] - 2), .1)
        self.assertAlmostEqual(after[60, 24], 2)
        self.assertAlmostEqual(after[60, 96], 4)
        np.testing.assert_array_equal(before > 0, after > 0)
        self.assertEqual(after[60, 13], 0)
        anchors[::2] = 9.0
        other = support.dense_pair(anchors, predicted)
        np.testing.assert_array_equal(other[0], before)
        np.testing.assert_array_equal(other[1], after)
        self.assertEqual(other[2], factor)
        self.assertIsNone(support.dense_pair(anchors[:1], predicted[:1]))

    def test_plane_requires_surrounding_support_and_rejects_model_steps(self):
        anchors = np.full((120, 120), 2.)
        predicted = anchors.copy()
        anchors[55:65, 55:65] = 0
        filled = support.supported_planes(anchors, predicted, fill=True)
        self.assertAlmostEqual(filled[60, 60], 2.)
        self.assertFalse(filled[anchors > 0].any())
        predicted[60, 60] = 1.
        self.assertEqual(support.supported_planes(anchors, predicted, fill=True)[60, 60], 0)
        anchors[:, 60:] = 0
        self.assertFalse(support.supported_planes(anchors, predicted, fill=True)[:, 60:].any())
        with self.assertRaisesRegex(ValueError, 'Mismatched'):
            support.supported_planes(anchors, predicted[:60], fill=False)

    def test_no_evidence_in_the_photos_means_no_new_stereo_rays(self):
        anchors = np.full((192, 192), 2.)
        predicted = anchors.copy()
        anchors[90:102, 90:102] = 0
        rows = [dict(pose=dict(position=dict(x=step*.1, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                     intrinsics=dict(width=192, height=192, fx=180, fy=180, cx=96, cy=96, perFrame=True))
                for step in (-1, 0, 1)]
        flat = np.full((192, 192, 3), 127, dtype='uint8')
        self.assertFalse(support.repair(rows, [flat]*3, anchors, predicted).any())
        sharp = np.random.default_rng(17).integers(10, 220, flat.shape, dtype='uint8')
        images = [np.roll(sharp, offset, axis=1) for offset in (9, 0, -9)]
        filled = support.repair(rows, images, anchors, predicted)
        self.assertAlmostEqual(filled[96, 96], 2.)
        narrow = support.narrow_correction(rows, images, anchors, predicted)
        self.assertAlmostEqual(narrow[60, 60], 2.)
        self.assertFalse(support.narrow_correction(rows, [flat]*3, anchors, predicted).any())
        poisoned = anchors.copy()
        poisoned[::2] = 9.
        np.testing.assert_array_equal(support.narrow_correction(rows, images, poisoned, predicted), narrow)
        masked = predicted.copy()
        masked[60, 60] = 0.
        self.assertEqual(support.narrow_correction(rows, images, anchors, masked)[60, 60], 0.)
        # Even a perfect reprojection cannot use centre-axis anchors as
        # evidence on both sides of an unsupported image half.
        for axis in np.indices(anchors.shape):
            for unsupported in (axis > 96, axis < 96):
                boundary = predicted.copy()
                boundary[unsupported] = 0
                boundary[96, 96] = 0
                self.assertEqual(support.supported_planes(boundary, predicted, fill=True)[96, 96], 0)
                self.assertEqual(support.repair(rows, images, boundary, predicted)[96, 96], 0)

    def test_append_never_replaces_stereo_or_duplicates_a_voxel(self):
        points = np.array([[1., 1, 1], [2., 2, 2]])
        colors = np.zeros((2, 3), 'uint8')
        original = points, colors, dict(sweeps=[dict(offset=0, count=2)])
        extras = np.array([[1.001, 1, 1], [3., 3, 3], [3., 3., 3.001]])
        after, rgb, meta = support.append_unique(original, [(extras, np.full((3, 3), 3, 'uint8'), [1, 2, 3])])
        np.testing.assert_array_equal(after[:2], points)
        np.testing.assert_array_equal(rgb[:2], colors)
        self.assertEqual(len(after), 3)
        self.assertEqual(meta['sweeps'][1], dict(indices=[1, 2, 3], offset=2, count=1, estimatedFill=True))

    def test_scorer_refuses_missing_or_repeated_headings_even_when_both_clouds_match(self):
        groups = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
        a, b, c = (dict(indices=g) for g in groups)
        refusal = dict(c, reason='No texture')
        meta = dict(sweeps=[a, b], rejected=[refusal])
        self.assertEqual(compare.headings(meta, groups),
                         dict(accepted=[2, 5], rejected=[dict(index=8, reason='No texture')]))
        for sweeps in ([a], [b, b], [a, c], [b, a]):
            with self.assertRaisesRegex(ValueError, 'sweep'):
                compare.headings(dict(meta, sweeps=sweeps), groups)
        for invalid in ([], [c], [refusal, refusal]):
            with self.assertRaisesRegex(ValueError, 'sweep'):
                compare.headings(dict(meta, rejected=invalid), groups)
        fill = dict(a, estimatedFill=True)
        for extra in ([], [fill], [fill, fill]):
            with self.assertRaisesRegex(ValueError, 'repair'):
                compare.headings(dict(meta, sweeps=[a, b, *extra]), groups, repaired=True)

    def test_recovery_cannot_drop_rooms_or_change_a_baseline_in_the_suite(self):
        entry = dict(predictionsSha256='test', reference=123)
        previous = dict(entry, stereo=dict(after=10), dense=dict(after=9))
        candidate = dict(entry, stereo=dict(before=10), dense=dict(before=9))
        prior = dict(a=previous, b=previous)
        compare.verify_suite(dict(a=candidate, b=candidate), prior)
        with self.assertRaisesRegex(ValueError, 'replay rooms'):
            compare.verify_suite(dict(a=candidate), prior)
        with self.assertRaisesRegex(ValueError, 'Changed baseline'):
            compare.verify_suite(dict(a=candidate, b=dict(candidate, dense=dict(before=8))), prior)

    def test_rescore_rejects_unverified_headings_and_forged_extra_rays(self):
        groups = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
        row = dict(pose=dict(position=dict(x=0, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                   intrinsics=dict(width=192, height=192, fx=180, fy=180, cx=96, cy=96, perFrame=True))
        rows = {i: row for _, i, _ in groups}
        depth = np.zeros((192, 192))
        depth[4, 4:9:4] = 2.
        points, _ = support.lift(row, depth, np.zeros_like(depth), 4)
        predictions = dict.fromkeys(rows, depth)
        old = [dict(indices=g, count=2, offset=2*i) for i, g in enumerate(groups[:2])]
        prior = dict(stride=4, sweeps=old, rejected=[dict(indices=groups[2], reason='flat pan')])
        base = np.vstack([points, points]), prior, None
        proof = dict(kind='shared-plane', support=600, witness=5, angleDeg=3., rmsM=.01)
        part = dict(indices=groups[2], count=2, offset=4, recovery=proof)

        def validate(extra=points, records=(part,)):
            candidate = np.vstack([base[0], extra]), dict(stride=4, sweeps=old+list(records), rejected=[]), None
            return compare.recovered_slices(base, candidate, groups, rows, predictions, 'dense')
        ledger, added = validate()
        self.assertEqual(ledger['recovered'], [8])
        self.assertEqual(added[0]['offset'], 0)
        # A valid stereo plane can be absent from the original dense arm when
        # that camera did not supply enough scale anchors for the model.
        stereo = dict(prior, sweeps=old + [dict(s, estimatedFill=True) for s in old])
        no_scale = dict(indices=groups[1], reason='Insufficient scale anchors')
        sparse = points, dict(prior, sweeps=old[:1], rejected=[no_scale, *prior['rejected']]), None
        dense = dict(stride=4, sweeps=[old[0], dict(part, offset=2)], rejected=[no_scale])
        candidate = np.vstack([points, points]), dense, None
        with self.assertRaisesRegex(ValueError, 'plane support'):
            compare.recovered_slices(sparse, candidate, groups, rows, predictions, 'dense')
        checked, _ = compare.recovered_slices(sparse, candidate, groups, rows, predictions, 'dense',
                                              stereo_baseline=stereo)
        self.assertEqual(checked['accepted'], [2, 8])
        self.assertEqual(checked['rejected'], [dict(index=5, reason=no_scale['reason'])])
        for records in ([], [part, part], [dict(part, indices=groups[1])]):
            with self.assertRaisesRegex(ValueError, 'unexpected recovery'):
                validate(records=records)
        for invalid in (dict(proof, witness=8), dict(proof, support=350), dict(proof, rmsM=.1)):
            with self.assertRaisesRegex(ValueError, 'plane support'):
                validate(records=[dict(part, recovery=invalid)])
        for invalid in (points[::-1], points[[0, 0]], points + [.01, .01, .01]):
            with self.assertRaisesRegex(ValueError, 'recovery rays'):
                validate(invalid)
        predictions[8] = np.zeros_like(depth)
        with self.assertRaisesRegex(ValueError, 'masked model ray'):
            validate()

    def test_recover_cli_on_saved_triplets_with_nonfixture_indices_and_no_reference(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            session, predictions, output = root/'saved walk', root/'posed', root/'result'
            session.mkdir()
            rows = []
            texture = np.random.default_rng(18).integers(24, 230, (240, 320, 3), dtype='uint8')
            for i in range(9):
                step = i % 3 - 1
                index = 11 + 7*i
                filename = f'kf-{index:05d}.jpg'
                pixels = np.roll(texture, -12*step, axis=1)
                region = np.s_[120:] if i < 6 else np.s_[88:152, 128:192]
                pixels[region] = np.roll(texture, -6*step, axis=1)[region]
                Image.fromarray(pixels).save(session/filename, quality=95)
                rows.append(dict(index=index, file=filename, epoch=9, arRunId='walk', scaleMode='webxr-metric',
                                 intrinsics=dict(width=320, height=240, fx=240, fy=240, cx=160, cy=120, perFrame=True),
                                 pose=dict(position=dict(x=.08*step, y=4*(i//3), z=0),
                                           rotation=dict(x=0, y=0, z=0, w=1))))
            (session/'keyframes.jsonl').write_text('\n'.join(map(json.dumps, rows)))
            # Stub only neural inference. Use the worker's real calibration checks,
            # file formats, masks and digests, then a separate process for recovery.
            def fake(views, mode):
                z = np.full((240, 320), 1.7)
                return [(z, np.ones_like(z), z > 0, v['intrinsics']) for v in views]
            support.model.infer(session, predictions, [r['index'] for r in rows], fake, group_size=3)
            cmd = [sys.executable, '-B', ROOT/'scripts/mapanything_support.py',
                   session, predictions, output, '--recover']
            proc = subprocess.run(cmd, check=True, capture_output=True, text=True, cwd=root)
            report = json.loads(proc.stdout)
            self.assertEqual(set(report), {'dense', 'stereo'})
            groups, predicted, _, digest = support.load_inputs(session, predictions)
            for arm, method in [('dense', 'local'), ('stereo', 'stereo')]:
                self.assertGreater(report[arm]['after'], report[arm]['before'])
                a = compare.read_cloud(output/f'{arm}-before.glb', compare.ARMS[arm]['after'], digest)
                b = compare.read_cloud(output/f'{arm}-after.glb', 'mapanything-recovered-'+method, digest)
                ledger, _ = compare.recovered_slices(a, b, groups, {r['index']: r for r in rows}, predicted, arm)
                self.assertEqual(ledger['recovered'], [60])
                self.assertEqual(ledger['evidence'][0]['kind'], 'secondary-surface')
            (session/rows[-1]['file']).write_bytes(b'changed')
            cmd[-2] = root/'blocked'
            stale = subprocess.run(cmd, capture_output=True, text=True, cwd=root)
            self.assertNotEqual(stale.returncode, 0)
            self.assertFalse(cmd[-2].exists())

    def test_two_synthetic_sweeps_run_without_references_and_refuse_stale_depth(self):
        with tempfile.TemporaryDirectory() as tmp:
            session = Path(tmp)
            rows = []
            texture = np.random.default_rng(32).integers(15, 220, (240, 320, 3), dtype='uint8')
            for i in range(6):
                step = i % 3 - 1
                pixels = np.vstack([np.roll(texture[:120], -12*step, axis=1),
                                    np.roll(texture[120:], -6*step, axis=1)])
                file = f'kf-{i:05d}.jpg'
                Image.fromarray(pixels).save(session/file, quality=95)
                rows.append(dict(index=i, file=file, epoch=1, arRunId='walk', scaleMode='webxr-metric',
                                 intrinsics=dict(width=320, height=240, fx=240, fy=240, cx=160, cy=120, perFrame=True),
                                 pose=dict(position=dict(x=.08*step, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))))
            (session/'keyframes.jsonl').write_text('\n'.join(map(json.dumps, rows)))
            def fake(views, mode):
                z = np.full((240, 320), 1.7)
                z[120:] = 3.
                return [(z, np.ones_like(z), z > 0, v['intrinsics']) for v in views]
            folder, out = session/'model', session/'output'
            support.model.infer(session, folder, list(range(6)), fake, group_size=3)
            clouds = support.export(session, folder, out)
            self.assertEqual(set(clouds), {'stereo', 'dense'})
            self.assertEqual(len(list(out.glob('*.glb'))), 4)
            loaded = {}
            for arm, pair in clouds.items():
                for stage, (xyz, _, info) in pair.items():
                    self.assertFalse(info['measured'])
                    stored = compare.read_cloud(out/f'{arm}-{stage}.glb', info['method'], info['predictionsSha256'])
                    loaded[arm, stage] = stored
                    np.testing.assert_array_equal(stored[0], xyz.astype('<f4'))
            cameras = {r['index']: r for r in rows}
            first = loaded['dense', 'before']
            second = loaded['dense', 'after']
            groups, predicted, _, digest = support.load_inputs(session, folder)
            compare.same_rays(first, second, cameras, predicted)
            recovered = session/'recovered'
            candidates = support.export(session, folder, recovered, recover=True)
            for arm, pair in candidates.items():
                self.assertEqual((out/f'{arm}-after.glb').read_bytes(), (recovered/f'{arm}-before.glb').read_bytes())
                fresh = compare.read_cloud(recovered/f'{arm}-after.glb', pair['after'][2]['method'], digest)
                ledger, extra = compare.recovered_slices(loaded[arm, 'after'], fresh, groups, cameras, predicted, arm)
                self.assertEqual(ledger['accepted'], [1, 4])
                self.assertFalse(ledger['recovered'] or extra)
            with self.assertRaisesRegex(ValueError, 'rays changed'):
                compare.same_rays(first, (second[0][::-1], *second[1:]), cameras, predicted)
            # Even forging both clouds with matching duplicated pixels fails against the source mask.
            fake = first[0].copy()
            fake[0] = fake[1]
            forged = fake, *first[1:]
            with self.assertRaisesRegex(ValueError, 'rays changed'):
                compare.same_rays(forged, forged, cameras, predicted)
            with self.assertRaisesRegex(ValueError, 'exists'):
                support.export(session, folder, out)
            (folder/'kf-00001.f32').write_bytes(b'stale')
            with self.assertRaisesRegex(ValueError, 'Stale predicted'):
                support.load_inputs(session, folder)
            manifest = json.loads((folder/'predictions.json').read_text())
            manifest['mode'] = 'rgbd'
            (folder/'predictions.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, 'pinned posed'):
                support.load_inputs(session, folder)
