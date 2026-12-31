"""The LibreYOLO26 installer, with no network and no export."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
import libreyolo26_export as setup


class Install(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for target, name, value in [(setup, "ROOT", self.root), (setup.yolo_masks, "ROOT", self.root / "weights")]:
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_every_weight_is_pinned_to_a_commit_and_a_digest(self):
        pins = [pin for sizes in setup.WEIGHTS.values() for pin in sizes.values()]
        self.assertEqual(len(pins), 6)
        self.assertEqual(len({digest for _, digest in pins}), 6)
        for revision, digest in pins:
            self.assertRegex(revision, r"^[0-9a-f]{40}$")
            self.assertRegex(digest, r"^[0-9a-f]{64}$")

    def test_a_changed_weight_file_is_never_opened(self):
        with patch.object(setup, "fetch", return_value=b"something else") as fetch, self.assertRaisesRegex(ValueError, "pinned"):
            setup.export("detect", "m", self.root)
        fetch.assert_called_once()
        self.assertEqual(list(self.root.iterdir()), [])

    def test_each_task_gets_its_model_manifest_and_licence_files_and_is_not_overwritten(self):
        graph, notices = b"graph", {"LICENSE": b"Apache", "NOTICE": b"LibreYOLO"}
        info = {"sha256": hashlib.sha256(graph).hexdigest()}
        for task, folder in [("detect", self.root / "libreyolo26"), ("segment", self.root / "weights/libreyolo26-seg")]:
            with self.subTest(task=task), patch.object(setup, "export", return_value=(graph, notices)) as export, \
                    patch.object(setup, "detection_manifest", return_value=info), \
                    patch.object(setup.yolo_masks, "manifest_for", return_value=info):
                setup.install(task, "m")
                self.assertEqual({p.name for p in folder.iterdir()}, {"model.onnx", "manifest.json", "LICENSE", "NOTICE"})
                self.assertEqual(json.loads((folder / "manifest.json").read_text()), info)
                self.assertEqual((folder / "model.onnx").read_bytes(), graph)
                with self.assertRaises(FileExistsError):
                    setup.install(task, "s")
                export.assert_called_once()

    def test_a_failed_export_leaves_nothing_behind(self):
        with patch.object(setup, "export", side_effect=ValueError("no")), self.assertRaises(ValueError):
            setup.install("detect", "m")
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
