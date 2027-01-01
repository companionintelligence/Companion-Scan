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
