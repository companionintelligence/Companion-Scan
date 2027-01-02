"""Photo review regressions with independently generated camera-space observations."""
import json
import unittest
import cv2
import numpy as np

from .compare import compare


def view(name='view'):
    photo = np.full((240, 320, 3), 97, dtype=np.uint8)
    return dict(frame=name, render=photo.copy(), photo=photo,
                valid=np.ones((240, 320), dtype=bool), targets=[])


def target(i, x=80, y=60, size=80):
    return dict(id=str(i), label='Cabinet', box=[x/320, y/240, (x+size)/320, (y+size)/240])


def moved(name='view', dx=11, dy=-7):
    v = view(name)
    patch = np.random.default_rng(97).integers(0, 245, (20, 20, 3), dtype='uint8')
    patch = cv2.resize(patch, (80, 80), interpolation=cv2.INTER_NEAREST)
    v['render'][60:140, 80:160] = patch
    v['photo'][60+dy:140+dy, 80+dx:160+dx] = patch
    v['targets'].append(target('seat'))
    return v


class CompareTests(unittest.TestCase):
    def test_unchanged_illumination_jpeg_and_invalid_warp_boundaries(self):
        v = moved()
        v['photo'] = v['render'].copy()
        self.assertEqual(compare([v]), [])
        v['photo'] = cv2.imdecode(cv2.imencode('.jpg', v['photo'])[1], cv2.IMREAD_COLOR)
        v['photo'] = cv2.convertScaleAbs(v['photo'], alpha=.72, beta=26)
        v['valid'][:130, :155] = False
        v['render'][~v['valid']] = 0
        self.assertEqual(compare([v]), [])
        v['valid'][:] = False
        self.assertEqual(compare([v]), [])

    def test_subpixel_tolerance_and_coarse_pixel_sampling(self):
        v = moved()
        v['photo'] = v['render'].copy()
        v['render'] = np.roll(v['photo'], 1, axis=0)
        self.assertEqual(compare([v]), [])
        small = cv2.resize(v['photo'], (53, 40), interpolation=cv2.INTER_AREA)
        v['render'] = cv2.resize(small, (320, 240))
        self.assertEqual(compare([v]), [])

    def test_shift_moves_the_render_right_and_up_to_the_photo(self):
        issues = compare([moved()])
        self.assertEqual(len(issues), 1)
        issue = issues[0]
        self.assertEqual(issue['targetId'], 'seat')
        self.assertEqual(issue['kind'], 'alignment')
        self.assertAlmostEqual(issue['dx'], 11/320)
        self.assertAlmostEqual(issue['dy'], -7/240)
        self.assertEqual(issue['views'], 1)
        json.dumps(issues, allow_nan=False)
        v = moved()
        # Apply the measured offset to only the reconstructed object.
        dx = round(issue['dx'] * 320)
        dy = round(issue['dy'] * 240)
        patch = v['render'][60:140, 80:160].copy()
        v['render'][:] = 97
        v['render'][60+dy:140+dy, 80+dx:160+dx] = patch
        self.assertEqual(compare([v]), [])

    def test_ambiguous_repeats_flat_surfaces_and_failed_holdout_cannot_move(self):
        for test in ['flat', 'repeat', 'inconsistent']:
            v = moved()
            if test == 'inconsistent':
                v['photo'][104:140, 72:174] = 60
            elif test == 'flat':
                v['photo'][50:160, 72:174] = 180
                v['render'][:] = 95
            else:
                v['photo'][:] = 0
                v['render'][:] = 0
                for start in range(0, 299, 16):
                    v['photo'][:, start:start+8] = 225
                    v['render'][:, start+7:start+15] = 225
            issues = compare([v])
            self.assertTrue(issues)
            for row in issues:
                self.assertEqual(row['kind'], 'surface')
                self.assertEqual((row['dx'], row['dy']), (0., 0.))

    def test_tagged_and_untagged_missing_coverage_excludes_invalid_padding(self):
        v = view()
        v['coverage'] = v['valid'].copy()
        v['coverage'][60:140, 80:160] = False
        v['coverage'][20:45, 210:240] = False
        v['valid'][:, :58] = False
        v['coverage'][:, :58] = False
        v['targets'] = [target('seat')]
        rows = compare([v])
        self.assertEqual([r['targetId'] for r in rows], ['seat', None])
        self.assertTrue(all(r['kind'] == 'coverage' and not r['dx'] and not r['dy'] for r in rows))
        self.assertGreater(rows[0]['score'], rows[1]['score'])

    def test_global_limit_across_views_one_issue_per_target(self):
        v, other = moved('left'), moved('right')
        for name, n, x in [('large', 65, 5), ('small', 24, 102), ('medium', 50, 190)]:
            v['targets'].append(target(name, x, 170, n))
            v['render'][170:170+n, x:x+n] = 0
        # A redundant parent or nested target must not double count this change.
        v['targets'].append(target('zDuplicate', 5, 170, 65))
        issues = compare([v, other])
        self.assertEqual(len(issues), 3)
        self.assertEqual({i['targetId'] for i in issues}, {'large', 'medium', 'seat'})
        self.assertEqual(next(i for i in issues if i['targetId'] == 'seat')['views'], 2)
        self.assertEqual(issues, compare([other, v]))
        self.assertTrue(1 >= issues[0]['score'] >= issues[1]['score'] >= issues[2]['score'] > 0)

    def test_bad_masks_and_duplicate_views_fail(self):
        v = view()
        with self.assertRaises(ValueError):
            compare([v, v])
        with self.assertRaises(ValueError):
            compare([{**v, 'valid': np.ones(200)}])
        with self.assertRaises(ValueError):
            compare([{**v, 'render': v['render'][:-5]}])


if __name__ == '__main__':
    unittest.main()
