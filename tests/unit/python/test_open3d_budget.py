"""The depth worker may trade a flat interior fan for two patch faces."""

from collections import Counter
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

try:
    import numpy as np
except ModuleNotFoundError:
    np = None

if np is not None:
    spec = spec_from_file_location("open3d_budget", Path(__file__).resolve().parents[3] / "scripts/open3d_budget.py")
    budget = module_from_spec(spec)
    spec.loader.exec_module(budget)


def fan(radius=.04, height=0.):
    a = np.arange(6) * np.pi / 3
    ring = np.column_stack((np.cos(a), np.sin(a), np.zeros(6))) * radius
    vertices = np.vstack(([0., 0., height], ring))
    faces = np.array([[0, i + 1, (i + 1) % 6 + 1] for i in range(6)], dtype=np.uint32)
    return vertices, faces


def boundary(faces):
    directed = Counter(zip(faces.ravel(), np.roll(faces, -1, axis=1).ravel()))
    reverse = Counter({(b, a): count for (a, b), count in directed.items()})
    return directed - reverse


@unittest.skipIf(np is None, "Run with scripts/requirements-open3d.txt")
class FlatFanTests(unittest.TestCase):
    def assert_retriangulated(self, vertices, faces, removed):
        v, f = vertices.copy(), faces.copy()
        updated = budget.compact_flats(v, f, removed)
        np.testing.assert_array_equal(vertices, v)
        np.testing.assert_array_equal(faces, f)
        self.assertEqual(len(faces) - len(updated), removed)
        self.assertEqual(boundary(faces), boundary(updated))
        self.assertEqual(len(np.unique(np.sort(updated, axis=1), axis=0)), len(updated))

        def area(triangles):
            a, b, c = vertices[triangles].transpose(1, 0, 2)
            return np.cross(b - a, c - a)

        axis = area(faces).sum(axis=0)
        self.assertTrue((area(updated) @ axis > 0).all())
        np.testing.assert_allclose(area(updated).sum(axis=0), axis, atol=1e-10)
        return updated

    def test_flat_fan_keeps_its_directed_boundary_in_either_winding(self):
        vertices, faces = fan()
        # Rotate the plane upright and vary the centre's index in each face.
        vertices = vertices[:, [2, 0, 1]] + [1., 2., -3.]
        faces = np.array([np.roll(faces[i], i % 3) for i in [4, 0, 1, 5, 2, 3]])
        for order in (faces, faces[:, ::-1]):
            updated = self.assert_retriangulated(vertices, order, 2)
            self.assertEqual(set(updated.ravel()), set(range(1, 7)))

    def test_open_reversed_nonmanifold_and_disconnected_rings_stay_intact(self):
        vertices, faces = fan()
        reversed_edge = faces.copy()
        reversed_edge[1] = [0, 3, 2]
        doubled = faces.copy()
        doubled[-1] = doubled[0]
        split = faces.copy()
        split[2] = [0, 3, 1]
        split[5] = [0, 6, 4]
        for f in (faces[:-1], reversed_edge, doubled, split):
            with self.subTest(faces=f.tolist()):
                np.testing.assert_array_equal(budget.compact_flats(vertices, f, 10), f)

    def test_slabs_slivers_and_long_diagonals(self):
        for vertices, faces in (fan(height=.00086), fan(radius=.001), fan(radius=.06)):
            np.testing.assert_array_equal(budget.compact_flats(vertices, faces, 2), faces)
        self.assert_retriangulated(*fan(height=.00084), 2)

    def test_diagonal_already_used_by_another_triangle_blocks_contraction(self):
        vertices, faces = fan()
        vertices = np.vstack((vertices, [0., 0., .1]))
        faces = np.vstack((faces, [1, 4, 7]))
        np.testing.assert_array_equal(budget.compact_flats(vertices, faces, 2), faces)

    def test_two_fans_cannot_both_add_the_same_diagonal(self):
        vertices, faces = fan()
        # A second fan in the XZ plane shares endpoints 1 and 4 but no edges.
        other = vertices[[0, 2, 3, 5, 6]][:, [0, 2, 1]]
        vertices = np.vstack((vertices, other))
        other_faces = np.array([7, 1, 8, 9, 4, 10, 11])[faces]
        self.assertEqual(len(budget.compact_flats(vertices, other_faces, 2)), 4)
        both = np.vstack((faces, other_faces))
        np.testing.assert_array_equal(budget.compact_flats(vertices, both, 4), both)

    def test_adjacent_fans_do_not_consume_the_same_face(self):
        vertices = np.array([[x, y, 0.] for y in range(3) for x in range(4)]) * .025
        faces = np.array([f for i in (0, 1, 2, 4, 5, 6)
                          for f in ([i, i+1, i+5], [i, i+5, i+4])])
        # Two interior vertices have six neighbours each but share two triangles.
        updated = budget.compact_flats(vertices, faces, 4)
        self.assertEqual(len(updated), len(faces) - 2)
        self.assertEqual(boundary(updated), boundary(faces))
        self.assertEqual(len(set(updated.ravel()) & {5, 6}), 1)

    def test_requested_budget_rounds_up_by_pairs_and_prefers_flatter_fans(self):
        vertices, faces = fan(height=.0005)
        v, f = fan()
        vertices = np.vstack((vertices, v + [.2, 0., 0.]))
        faces = np.vstack((faces, f + 7))
        for need, saved in ((-1, 0), (0, 0), (1, 2), (2, 2), (3, 4), (99, 4)):
            with self.subTest(need=need):
                updated = budget.compact_flats(vertices, faces, need)
                self.assertEqual(len(faces) - len(updated), saved)
                if saved == 2:
                    self.assertIn(0, updated)
                    self.assertNotIn(7, updated)
