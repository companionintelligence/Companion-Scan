"""The resident model cache is opt-in and excludes per-job configuration and data."""
import importlib.util
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch


class FixedModelLifetime(unittest.TestCase):
    def test_only_warm_worker_reuses_verified_weights(self):
        script = Path(__file__).resolve().parents[3] / "scripts" / "scan_tag_models.py"
        for enabled, expected_loads in (("0", 2), ("1", 1)):
            with self.subTest(enabled=enabled), patch.dict(os.environ, SCAN_WORKER_MASK_WARM=enabled):
                spec = importlib.util.spec_from_file_location("isolated_fixed", script)
                models = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(models)
                processor, model = Mock(), Mock()
                api = Mock(AutoImageProcessor=processor, RfDetrForInstanceSegmentation=model)
                with patch.dict(sys.modules, torch=Mock(), transformers=api), patch.object(models, "directory") as check:
                    models._fixed_model(models.RF_SMALL, "cpu")
                    models._fixed_model(models.RF_SMALL, "cpu")
                    self.assertEqual(check.call_count, expected_loads)
                    self.assertEqual(processor.from_pretrained.call_count, expected_loads)
                    self.assertEqual(model.from_pretrained.call_count, expected_loads)
                    models._fixed_model(models.RF, "cpu")
                    self.assertEqual(check.call_count, expected_loads + 1)
                    self.assertTrue(model.from_pretrained.call_args.kwargs["local_files_only"])
                    self.assertTrue(model.from_pretrained.call_args.kwargs["use_safetensors"])
                    self.assertLessEqual(models._fixed_model.cache_info().currsize, 1)
