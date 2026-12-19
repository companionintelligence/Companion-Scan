"""Fixed-category mask contracts. No network, model downloads or PyTorch required."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

try:
    import numpy as np
    from PIL import Image
except ModuleNotFoundError:
    np = None

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import scan_tag_models as models
from grounded_sam2_worker import encode_instance


class Tensor:
    def __init__(self, pixels):
        self.pixels = np.array(pixels)

    def cpu(self):
        return self

    def numpy(self):
        return self.pixels


class MaskModels(unittest.TestCase):
    def test_operator_client_and_worker_agree_on_fixed_engines(self):
        output = subprocess.check_output([
            "node", "--input-type=module", "-e",
            "import { MASK_ENGINES } from './src/shared/mask-engines.ts';"
            "console.log(JSON.stringify(MASK_ENGINES.filter(e => e.kind === 'coco').map(e => e.id)))"
        ], cwd=ROOT)
        self.assertCountEqual(json.loads(output), models.MASK_ENGINES)
        self.assertEqual(len(set(models.MASK_ENGINES.values())), len(models.MASK_ENGINES))
        for repo in models.MASK_ENGINES.values():
            self.assertRegex(models.REVISIONS[repo], r"^[0-9a-f]{40}$")
            self.assertCountEqual(models.FILES[repo], ["config.json", "preprocessor_config.json", "model.safetensors"])
            for sha256 in models.FILES[repo].values():
                self.assertRegex(sha256, r"^[0-9a-f]{64}$")

    def test_offline_rejects_missing_or_wrong_weights_and_bad_download_is_never_published(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(models, "ROOT", Path(tmp)), \
                patch("urllib.request.urlopen", return_value=io.BytesIO(b"invalid")) as download, \
                patch.object(sys, "stderr", io.StringIO()):
            for repo in models.MASK_ENGINES.values():
                with self.assertRaises(SystemExit) as caught:
                    models.directory(repo)
                self.assertEqual(caught.exception.code, 78)
            folder = Path(tmp) / models.RF_LARGE.split("/")[1]
            folder.mkdir()
            weights = folder / "model.safetensors"
            weights.write_bytes(b"corrupt")
            with self.assertRaises(SystemExit):
                models.directory(models.RF_LARGE)
            download.assert_not_called()
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                models.directory(models.RF_LARGE, install=True)
            self.assertIn(models.REVISIONS[models.RF_LARGE], download.call_args.args[0])
            self.assertEqual(list(folder.iterdir()), [weights])
            self.assertEqual(weights.read_bytes(), b"corrupt")

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_rf_binary_masks_keep_overlaps_and_sparse_ids_while_filtering_and_resizing(self):
        categories = {0: "N/A", 62: "chair", 63: "couch"}
        self.assertEqual(models.category_ids(categories, [], False), {62, 63})
        selected = models.category_ids(categories, ["chair"], False)
        with self.assertRaisesRegex(ValueError, "Unknown COCO"):
            models.category_ids(categories, ["chair", "wall"], False)
        result = {
            "segments_info": [{"id": 1, "label_id": 63, "score": 0.91},
                              {"id": 2, "label_id": 62, "score": 0.89},
                              {"id": 3, "label_id": 62, "score": 0.88}],
            "segmentation": [Tensor([[True, True, True]]), Tensor([[True, True, False]]),
                             Tensor([[False, True, True]])],
        }
        masks = models.encode_segments(result, categories, selected, False, (6, 3), encode_instance, 12)
        self.assertEqual([m["bboxPx"] for m in masks], [[0, 0, 3, 2], [2, 0, 5, 2]])
        self.assertTrue(all(m["label"] == "chair" and m["areaPx"] == 12 and not m["review"] for m in masks))

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_panoptic_segment_ids_surface_families_and_object_priority(self):
        categories = {56: "chair", 87: "floor-wood", 122: "floor-other-merged", 131: "wall-other-merged"}
        self.assertEqual(models.category_ids(categories, ["floor"], True), {87, 122})
        self.assertEqual(models.category_ids(categories, ["wall"], True), {131})
        selected = models.category_ids(categories, [], True)
        result = {
            "segments_info": [{"id": 0, "label_id": 87, "score": 0.98},
                              {"id": 9, "label_id": 56, "score": 0.68}],
            "segmentation": Tensor([[0] * 9 + [9]]),
        }
        masks = models.encode_segments(result, categories, selected, True, (10, 1), encode_instance, 2)
        self.assertEqual([m["label"] for m in masks], ["chair", "floor-wood"])
        self.assertEqual(masks[0]["bboxPx"], [9, 0, 9, 0])
        self.assertEqual(masks[1]["review"], ["near-full-frame", "surface"])
        self.assertEqual(models.encode_segments(result, categories, selected, True, (10, 1), encode_instance, 1),
                         masks[:1])


def load_tests(loader, tests, pattern):
    # The lightweight model contract runs without numerical packages. Include
    # real pixel and geometry checks in npm run verify on CPU-capable builds.
    if pattern == "test_scan_tag_models.py":
        try:
            import scipy
            import numpy
            import PIL
        except ModuleNotFoundError:
            def unavailable():
                raise unittest.SkipTest("Install scripts/requirements-vps-cpu.txt for indoor mask tests")
            tests.addTest(unittest.FunctionTestCase(unavailable))
        else:
            for name in ("test_fuse_masks", "test_indoor_sampling", "test_mask_geometry"):
                tests.addTests(loader.loadTestsFromName(name))
    return tests


if __name__ == "__main__":
    unittest.main()
