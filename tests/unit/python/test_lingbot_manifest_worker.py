#!/usr/bin/env python3
"""Unit tests for the manifest write in scripts/lingbot_map_worker.py.

Run with plain stdlib, no torch and no lingbot_map:

    python3 -m unittest tests/unit/python/test_lingbot_manifest_worker.py

Under -I a bare file path cannot be imported (-I keeps the working directory off
sys.path), so the isolated run goes through discover:

    python3 -I -B -m unittest discover -s tests/unit/python -p test_lingbot_manifest_worker.py

The worker is loaded by path. Its module-level imports are standard library only:
torch and lingbot_map are imported inside run(), which these tests never call.

What is pinned is the verdict rule in _write_manifest. A skip or an error keeps an
earlier degenerate verdict (its quality and remediation) beside its own status and
reason. An ok payload drops the verdict. A prior manifest that cannot be read, is not
a JSON object, or has no degenerate verdict gives a plain write.
"""
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

WORKER = Path(__file__).resolve().parents[3] / "scripts" / "lingbot_map_worker.py"
MANIFEST = "lingbot-map.manifest.json"


def load_worker():
    spec = importlib.util.spec_from_file_location("lingbot_map_worker", WORKER)
    module = importlib.util.module_from_spec(spec)
    # Registered before it runs: the worker's dataclass has string annotations, and
    # dataclasses looks the module up in sys.modules while it builds the class.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


worker = load_worker()

# Shaped the way server/lingbot-map/lingbot_map.ts writes a degenerate verdict.
DEGENERATE_QUALITY = {
    "degenerate": True,
    "status": "needs-rescan",
    "reasons": ["collapsed-extent"],
    "extentRatio": 0.04,
}
DEGENERATE_REMEDIATION = "The walk was too short for the room. Walk it again, end to end."
DEGENERATE_PRIOR = {
    "status": "error",
    "error": "The 3D reconstruction collapsed: its points span only a few centimetres.",
    "quality": DEGENERATE_QUALITY,
    "remediation": DEGENERATE_REMEDIATION,
}
INSTALL_HINT = "Install torch + lingbot-map (see README)."


class ManifestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.session = Path(self._tmp.name)
        self.path = self.session / MANIFEST

    def tearDown(self):
        self._tmp.cleanup()

    def write_prior(self, text):
        self.path.write_text(text, encoding="utf-8")

    def write_prior_json(self, obj):
        self.write_prior(json.dumps(obj))

    def written(self):
        return json.loads(self.path.read_text(encoding="utf-8"))


class SkipAndErrorKeepTheVerdict(ManifestCase):
    def test_skip_keeps_quality_and_remediation_with_its_own_status_and_reason(self):
        self.write_prior_json(DEGENERATE_PRIOR)
        worker._write_manifest(self.session, {
            "status": "skipped",
            "skippedReason": "torch import failed: No module named 'torch'",
            "remediation": INSTALL_HINT,
        })
        m = self.written()
        self.assertEqual(m["status"], "skipped")
        self.assertEqual(m["skippedReason"], "torch import failed: No module named 'torch'")
        self.assertEqual(m["quality"], DEGENERATE_QUALITY)
        # The verdict's remediation is the fix for the cloud, so it replaces the install hint.
        self.assertEqual(m["remediation"], DEGENERATE_REMEDIATION)

    def test_error_keeps_quality_and_remediation_with_its_own_status_and_reason(self):
        self.write_prior_json(DEGENERATE_PRIOR)
        worker._write_manifest(self.session, {
            "status": "error",
            "error": "RuntimeError: CUDA out of memory",
            "traceback": "Traceback (most recent call last): ...",
        })
        m = self.written()
        self.assertEqual(m["status"], "error")
        self.assertEqual(m["error"], "RuntimeError: CUDA out of memory")
        self.assertEqual(m["quality"], DEGENERATE_QUALITY)
        self.assertEqual(m["remediation"], DEGENERATE_REMEDIATION)

    def test_skip_with_no_degenerate_verdict_keeps_its_own_remediation(self):
        self.write_prior_json({"status": "ok", "pointCount": 900, "quality": {"degenerate": False}})
        payload = {"status": "skipped", "skippedReason": "model checkpoint not found", "remediation": INSTALL_HINT}
        worker._write_manifest(self.session, payload)
        self.assertEqual(self.written(), payload)


class OkDropsTheVerdict(ManifestCase):
    def test_ok_payload_drops_quality_and_remediation(self):
        self.write_prior_json(DEGENERATE_PRIOR)
        ok = {
            "status": "ok",
            "pointCount": 900,
            "artifacts": {"pointCloud": "lingbot-map.point-cloud.ply", "poses": "lingbot-map.poses.json"},
        }
        worker._write_manifest(self.session, ok)
        m = self.written()
        self.assertEqual(m, ok)
        self.assertNotIn("quality", m)
        self.assertNotIn("remediation", m)


class UnreadablePriorGivesAPlainWrite(ManifestCase):
    def assert_plain_write(self):
        payload = {"status": "skipped", "skippedReason": "model checkpoint not found", "remediation": INSTALL_HINT}
        worker._write_manifest(self.session, payload)
        self.assertEqual(self.written(), payload)

    def test_no_prior_manifest(self):
        self.assert_plain_write()

    def test_prior_is_not_json(self):
        self.write_prior("{not json")
        self.assert_plain_write()

    def test_prior_is_not_utf8(self):
        self.path.write_bytes(b"\xff\xfe\x00 garbage")
        self.assert_plain_write()

    def test_prior_is_a_json_list(self):
        self.write_prior_json([DEGENERATE_PRIOR])
        self.assert_plain_write()

    def test_prior_is_a_json_scalar(self):
        self.write_prior("42")
        self.assert_plain_write()

    def test_prior_whose_quality_is_not_an_object(self):
        self.write_prior_json({"status": "error", "quality": "degenerate", "remediation": DEGENERATE_REMEDIATION})
        self.assert_plain_write()


def frames(n):
    return [worker.FrameMeta(file=f"kf-{i:05d}.jpg", index=i, timestamp_ms=i * 500.0, pose=None, intrinsics=None) for i in range(n)]


def js_sample_evenly(items, limit):
    """src/shared/sample-even.ts, transcribed: the rule the worker must match frame for frame."""
    import math

    slots = math.floor(limit)
    if slots < 1:
        return []
    n = len(items)
    if n <= slots:
        return list(items)
    if slots == 1:
        return [items[math.floor((n - 1) / 2)]]
    # Math.round rounds half up, which Python's round() does not.
    return [items[math.floor((i * (n - 1)) / (slots - 1) + 0.5)] for i in range(slots)]


class SampleFramesSpreadsOverTheWalk(unittest.TestCase):
    """The worker used to keep the first max_frames frames, so with the 16-frame cap a 120-frame walk was
    reconstructed from its first 8 s."""

    def files(self, sampled):
        return [f.index for f in sampled]

    def test_sixteen_of_120_reach_the_last_frame(self):
        picked = self.files(worker._sample_frames(frames(120), 1, 16))
        self.assertEqual(len(picked), 16)
        self.assertEqual(picked[0], 0)
        self.assertEqual(picked[-1], 119)
        self.assertEqual(picked, sorted(set(picked)))

    def test_matches_the_shared_typescript_rule(self):
        for n in (2, 3, 16, 17, 31, 120, 299, 300):
            for cap in (1, 2, 3, 15, 16, 24, 512):
                with self.subTest(n=n, cap=cap):
                    want = [f.index for f in js_sample_evenly(frames(n), cap)]
                    self.assertEqual(self.files(worker._sample_frames(frames(n), 1, cap)), want)

    def test_one_slot_takes_the_middle_frame(self):
        self.assertEqual(self.files(worker._sample_frames(frames(9), 1, 1)), [4])
        self.assertEqual(self.files(worker._sample_frames(frames(10), 1, 1)), [4])

    def test_a_walk_under_the_cap_is_used_whole(self):
        self.assertEqual(self.files(worker._sample_frames(frames(10), 1, 16)), list(range(10)))

    def test_no_cap_uses_every_frame(self):
        self.assertEqual(self.files(worker._sample_frames(frames(40), 1, 0)), list(range(40)))

    def test_the_keyframe_interval_applies_before_the_cap(self):
        # Every 3rd of 60 is 20 frames (0..57); 5 of those spread out.
        self.assertEqual(self.files(worker._sample_frames(frames(60), 3, 5)), [0, 15, 30, 42, 57])

    def test_an_empty_session_samples_nothing(self):
        self.assertEqual(worker._sample_frames([], 1, 16), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
