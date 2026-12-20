"""A previous observation is supporting evidence for review, never an automatic replacement."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from revisit_mask_links import candidates, links, verified_views


class RevisitTests(unittest.TestCase):
    @patch("revisit_mask_links.records", return_value={})
    @patch("revisit_mask_links.verified_views")
    def test_an_earlier_label_must_reference_its_own_accepted_masks(self, _views, _records):
        def observation(name):
            return dict(file=name, instances=[dict(label="painting", review=[]),
                                              dict(label="chair", review=[]),
                                              dict(label="painting", review=["needs-another-view"])])

        current = dict(frames=[observation("new")], objects=[])
        tag = dict(label="painting", worldPos=dict(x=0, y=0, z=0),
                   cells5cm=[[x, 0, 0] for x in range(70)], views={"a": 0, "b": 0, "c": 0})
        prior = dict(frames=[observation(n) for n in "abc"], objects=[tag])
        self.assertEqual(links(Path("."), current, prior), [])
        for name, index in [("new", 0), ("c", -1), ("c", 1), ("c", 2), ("c", 3), ("c", False)]:
            with self.subTest(name=name, index=index), self.assertRaisesRegex(ValueError, "mask reference"):
                obj = dict(tag, views={"a": 0, "b": 0, name: index})
                links(Path("."), current, dict(prior, objects=[obj]))
        with self.assertRaisesRegex(ValueError, "mask reference"):
            links(Path("."), current, dict(prior, objects=[tag, tag]))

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
