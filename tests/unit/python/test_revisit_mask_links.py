"""A previous observation is supporting evidence for review, never an automatic replacement."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from revisit_mask_links import candidates, verified_views


class RevisitTests(unittest.TestCase):
    def test_different_epochs_duplicate_images_and_stale_poses_are_rejected(self):
        with tempfile.TemporaryDirectory() as where:
            folder, rows, frames = Path(where), {}, []
            for i in range(2):
                name = f"kf-{i:05d}.jpg"
                digest = hashlib.sha256(bytes([i])).hexdigest()
                (folder / name).write_bytes(bytes([i]))
                frames.append(dict(sha256=digest, file=name, recordSha256=digest))
                row = dict(simulated=True, imageSha256=digest, epoch=0, depth=dict(source="simulator-mesh"))
                rows[name] = row, digest
            verified_views(folder, rows, frames)
            with self.assertRaises(ValueError):
                verified_views(folder, rows, [frames[0]] * 2)
            for key, value in [("epoch", 1), ("poseUnavailable", True), ("simulated", False)]:
                old = row.copy()
                row[key] = value
                with self.assertRaises(ValueError):
                    verified_views(folder, rows, frames)
                row.clear()
                row.update(old)
            (folder / name).write_bytes(b"changed")
            with self.assertRaises(ValueError):
                verified_views(folder, rows, frames)

    def test_no_second_tag_when_a_surface_already_has_a_placement(self):
        def tag(x, start):
            return dict(worldPos=dict(x=x, y=0, z=0), cells5cm=[[i, 0, 0] for i in range(start, start+100)],
                        views={"a": 0, "b": 0, "c": 0})

        current = tag(0, 0)
        near = tag(.1, 100)
        overlap = tag(1, 70)
        sparse = dict(tag(2, 190), views={"a": 0})
        eligible = tag(2, 190)
        self.assertEqual([i for i, _, _ in candidates([current], [near, overlap, sparse, eligible])], [3])
