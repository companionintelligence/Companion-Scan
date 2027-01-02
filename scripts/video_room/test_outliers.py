"""Test filtering with training poses and synthetic PLY rows, without images."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from . import outliers, splat_score
from .test_splat_score import gaussian, write


class OutlierTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.train = Path(temp.name)
        self.ply = self.train/'export.ply'
        self.seed = np.random.default_rng(17).uniform(-1., 1., (1000, 3)) + [0, 0, -4]
        self.rows = [gaussian(p) for p in self.seed]
        self.far = gaussian((20, 0, -4), scale=(.1, 12, .1))
        self.frames = [dict(transform_matrix=np.eye(4).tolist(), fl_x=100., fl_y=100.,
                            w=160, h=120, cx=80., cy=60.) for _ in range(8)]
        self.save_frames()

    def save_frames(self):
        (self.train/'transforms.json').write_text(json.dumps(dict(frames=self.frames)))

    def clean(self):
        return outliers.filter_unsupported(self.ply, self.train, self.seed)

    def test_only_extreme_unseen_and_distant_rows_removed_without_changing_retained_bytes(self):
        rows = [*self.rows, gaussian((0, 0, -24), scale=(10, .1, .1)),  # centre in frame
                gaussian((20, 0, -4)),                                # ordinary size
                gaussian((0, 0, -2), scale=(.1, 9, .1)),               # near seed
                gaussian((2, 0, -1), scale=(.1, 9, .1))]               # near seed, offscreen
        write(self.ply, *rows)
        expected = self.ply.read_bytes()
        write(self.ply, *rows[:40], self.far, *rows[40:])
        self.assertEqual(self.clean(), 1)
        self.assertEqual(self.ply.read_bytes(), expected)
        self.assertEqual(self.clean(), 0)
        self.assertEqual(self.ply.read_bytes(), expected)

    def test_one_observation_even_at_an_edge_is_enough_to_keep_a_splat(self):
        # The last camera sees this centre on its right edge using its own
        # principal point and translation. The other seven do not see it.
        last = self.frames[-1]
        last['transform_matrix'][0][3] = 16.
        last['cx'] = 60.
        self.save_frames()
        write(self.ply, self.far, *self.rows)
        original = self.ply.read_bytes()
        self.assertEqual(self.clean(), 0)
        self.assertEqual(self.ply.read_bytes(), original)

    def test_invalid_original_cannot_turn_into_a_success(self):
        # Large enough to run the cleanup but unambiguously planar.
        flat = [dict(row, z=-4) for row in self.rows]
        original = write(self.ply, self.far, *flat)
        self.assertFalse(splat_score._geometry(original, self.seed))
        before = self.ply.read_bytes()
        self.assertEqual(self.clean(), 0)
        self.assertEqual(self.ply.read_bytes(), before)

    def test_cull_budget_and_post_filter_geometry_both_guard_replacement(self):
        for candidates, rows in [([self.far]*2, self.rows), ([self.far], self.rows[:-1])]:
            with self.subTest(count=len(rows)):
                original = write(self.ply, *candidates, *rows)
                self.assertTrue(splat_score._geometry(original, self.seed))
                before = self.ply.read_bytes()
                with self.assertRaises(ValueError):
                    self.clean()
                self.assertEqual(self.ply.read_bytes(), before)
                self.assertEqual({p.name for p in self.train.iterdir()}, {'transforms.json', 'export.ply'})

    def test_incomplete_or_invalid_training_data_cannot_authorize_removal(self):
        write(self.ply, self.far, *self.rows)
        before = self.ply.read_bytes()
        self.frames[-1]['transform_matrix'][1][1] = -1.
        for _ in range(2):
            self.save_frames()
            with self.assertRaises(ValueError):
                self.clean()
            self.assertEqual(self.ply.read_bytes(), before)
            self.frames.pop()

    def _occlusion_scene(self, positions, depth=20., origin=2.):
        # Aim down -Z beside the seed cloud. At one fifth of the target
        # depth the two camera rays cross x = origin and origin + 0.4.
        for frame, offset in zip(self.frames, positions, strict=True):
            frame['transform_matrix'][0][3] = origin + offset
        self.save_frames()
        self.giant = gaussian((origin, 0, -depth), scale=(.1, 12, .1))
        self.blockers = [gaussian((origin+x, 0, -depth/5), scale=(.1,)*3, opacity=.85)
                         for x in (0., .4) for _ in range(2)]

    def _retained(self, rows):
        original = write(self.ply, *self.rows, *rows, self.giant)
        self.assertTrue(splat_score._geometry(original, self.seed))
        before = self.ply.read_bytes()
        self.assertEqual(self.clean(), 0)
        self.assertEqual(self.ply.read_bytes(), before)

    def test_two_displaced_views_both_blocked_by_compact_foreground(self):
        self._occlusion_scene([0., .5]*4)
        write(self.ply, *self.rows, *self.blockers)
        expected = self.ply.read_bytes()
        write(self.ply, self.giant, *self.rows, *self.blockers)
        self.assertEqual(self.clean(), 1)
        self.assertEqual(self.ply.read_bytes(), expected)

    def test_one_clear_view_or_one_border_observation_protects_the_centre(self):
        self._occlusion_scene([0., .5]*3 + [0., 2.])
        self._retained(self.blockers)
        self._occlusion_scene([0., .5]*3 + [0., 0.])
        self.frames[-1]['cx'] = self.frames[-1]['w']
        self.save_frames()
        self._retained(self.blockers)

    def test_duplicate_tiny_baseline_or_offscreen_positions_cannot_confirm_occlusion(self):
        for offset in (0., .01, 30.):
            with self.subTest(offset=offset):
                self._occlusion_scene([0., offset]*4)
                self._retained(self.blockers)

    def test_weak_or_distant_blockers_and_giants_cannot_support_removal(self):
        self._occlusion_scene([0., .5]*4)
        # Only the second view has a complete foreground layer.
        self._retained(self.blockers[1:])
        # Dense foreground beyond half the target's depth is insufficient.
        self._retained([gaussian((2+x, 0, -12), scale=(.15,)*3, opacity=.99)
                        for x in (0., .2) for _ in range(2)])
        # An oversized axis along depth can have a small projected footprint.
        self._retained([dict(row, scale_2=0.) for row in self.blockers])
        # Two oversized splats along the same ray cannot certify each other.
        self._retained([gaussian((2, 0, -9), scale=(12., 12., .1), opacity=.999)])

    def test_near_centre_outside_seed_is_retained_even_when_hidden(self):
        self._occlusion_scene([0., .5]*4, depth=2.5, origin=6.)
        self._retained(self.blockers)

    def test_each_observation_must_exceed_the_opacity_gate_and_have_strict_depth_separation(self):
        self._occlusion_scene([0., .5]*4)
        for opacity, removed in ((.949, 0), (.951, 1)):
            blockers = [gaussian((2+x, 0, -4), scale=(.1,)*3, opacity=opacity) for x in (0., .4)]
            write(self.ply, *self.rows, *blockers, self.giant)
            self.assertEqual(self.clean(), removed)
        # Exactly half the target depth is insufficient even at high opacity.
        self._retained([gaussian((2+x, 0, -10), scale=(.1,)*3, opacity=.999) for x in (0., .25)])

    def test_hidden_and_offscreen_candidates_share_one_removal_limit(self):
        self._occlusion_scene([0., .5]*4)
        write(self.ply, *self.rows, *self.blockers, self.giant, self.far)
        before = self.ply.read_bytes()
        with self.assertRaisesRegex(ValueError, 'Too many unsupported'):
            self.clean()
        self.assertEqual(self.ply.read_bytes(), before)
