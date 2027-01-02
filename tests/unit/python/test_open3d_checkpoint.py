"""Files are only recoverable together within a single worker invocation."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3]/'scripts'))
try:
    from open3d_geometry import checkpoint_surface
except ModuleNotFoundError as exc:
    if exc.name != 'open3d':
        raise
    checkpoint_surface = None


@unittest.skipIf(checkpoint_surface is None, 'requires optional Open3D worker')
class Checkpoint(unittest.TestCase):
    def test_complete_or_absent_and_first_success_preserved(self):
        vertices = np.eye(3)
        triangles = np.array([[0, 1, 2]])
        colors = np.array([8, 9, 3])
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            ready = folder/'checkpoint'
            temp = folder/'checkpoint.tmp'
            temp.mkdir()
            checkpoint_surface(folder, vertices, triangles, colors, .032)
            self.assertFalse(ready.exists())
            temp.rmdir()
            checkpoint_surface(folder, vertices, triangles, colors, .032)
            checkpoint_surface(folder, vertices+1, triangles, colors, .04)
            self.assertFalse(temp.exists())
            self.assertEqual(json.loads((ready/'fusion.json').read_text()), dict(voxelM=.032, truncationM=.14))
            for name, kind, a in [('vertices.f32', '<f4', vertices), ('faces.u32', '<u4', triangles),
                                  ('colors.u32', '<u4', colors)]:
                np.testing.assert_array_equal(np.fromfile(ready/name, dtype=kind), a.ravel())

    def test_detail_stage_never_overwrites_base(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            tri = np.array([[0, 1, 2]])
            colors = np.arange(3)
            checkpoint_surface(folder, np.eye(3), tri, colors, .032)
            checkpoint_surface(folder, np.eye(3)*2, tri, colors, .032, detailed=True)
            for name, scale in [('checkpoint', 1), ('checkpoint-detail', 2)]:
                data = np.fromfile(folder/name/'vertices.f32', dtype='<f4').reshape(3,3)
                np.testing.assert_array_equal(data, np.eye(3)*scale)
