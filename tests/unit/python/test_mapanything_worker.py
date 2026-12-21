"""MapAnything worker boundaries. No neural model downloads or fixtures outside the test."""
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / "scripts"))
available = all(importlib.util.find_spec(n) for n in ("numpy", "PIL", "scipy", "cv2"))
if available:
    import numpy as np
    from PIL import Image
    import mapanything_worker as worker


@unittest.skipUnless(available, "Requires the stereo worker's NumPy, Pillow, OpenCV and SciPy dependencies")
class TestMapAnything(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.session = Path(temp.name) / "input"
        self.session.mkdir()
        self.out = self.session.parent / "predictions"
        self.rows = []
        for i in range(3):
            name = f"kf-{i:05d}.jpg"
            Image.new("RGB", (320, 240), color=(20, 56, 99)).save(self.session / name)
            self.rows.append(dict(
                file=name, index=i, arRunId="room", epoch=2, scaleMode="webxr-metric",
                intrinsics=dict(width=320, height=240, fx=220, fy=220, cx=160.5, cy=120.5, perFrame=True),
                pose=dict(position=dict(x=i*.25, y=1, z=0), rotation=dict(x=0, y=0, z=0, w=1))))
        self.write()

    def test_quest_fixed_focus_contract(self):
        fixture = root / "meta/app/src/test/resources/quest-keyframe.json"
        for i in range(3):
            row = json.loads(fixture.read_text())
            row["index"] = i
            row["file"] = self.rows[i]["file"]
            row["pose"]["position"]["x"] += i * .1
            Image.new("RGB", (1280, 960)).save(self.session / row["file"])
            self.rows[i] = row
        self.write()
        views, _, frame = worker.read_views(self.session, [0, 1, 2], "posed")
        self.assertEqual(frame["arRunId"], "quest-test-1")
        self.assertAlmostEqual(frame["baselineM"], .2)
        self.assertEqual(views[0]["intrinsics"][0, 0], 870)
        del self.rows[1]["intrinsics"]["perFrame"]
        self.write()
        with self.assertRaisesRegex(ValueError, "per-frame lens"):
            worker.read_views(self.session, [0, 1, 2], "posed")

    def write(self):
        (self.session / "keyframes.jsonl").write_text("".join(json.dumps(r)+"\n" for r in self.rows))

    def views(self, mode="posed", indices=None):
        return worker.read_views(self.session, [0, 2] if indices is None else indices, mode)[0]

    @staticmethod
    def predict(views, mode):
        arr = np.ones((240, 320), dtype=np.float32)
        return [(2 * arr, 3 * arr, arr > 0, v["intrinsics"].copy()) for v in views]

    def test_camera_axes_pixel_centres_and_camera_z(self):
        view = self.views()[1]
        self.assertEqual(view["intrinsics"][0, 2], 160)
        depth = np.zeros((240, 320), dtype=np.float32)
        depth[120, 160] = depth[98, 182] = 2.
        xyz, _ = worker.lift(view, depth)
        np.testing.assert_allclose(xyz, [[.7, 1.2, -2], [.5, 1, -2]], atol=1e-6)

    def test_source_grid_restored_without_extrapolating_a_crop_or_bad_pixels(self):
        view = self.views()[0]
        a = np.array([[.5, 0, -20], [0, .5, 0], [0, 0, 1]])
        img = np.ones((120, 120), dtype=np.float32)
        mask = img > 0
        mask[10, 10] = False
        conf = img.copy()
        conf[20, 10] = np.nan
        img[30, 10] = 22
        depth, score, transform = worker.restore(view, (img, conf, mask, a @ view["intrinsics"]))
        self.assertEqual(depth.shape, (240, 320))
        np.testing.assert_allclose(transform, a, atol=1e-10)
        self.assertEqual(depth[120, 160], 1)
        for pos in [(0, 0), (120, 310), (20, 60), (40, 60), (60, 60)]:
            self.assertEqual((depth[pos], score[pos]), (0, 0))

    def test_source_hashes_original_pose_explicit_selection_and_estimate_provenance(self):
        # A withheld photo must not be read by the predictor.
        (self.session / self.rows[1]["file"]).unlink()
        before = {p.name: p.read_bytes() for p in self.session.iterdir()}
        result = worker.infer(self.session, self.out, [0, 2], self.predict)
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.session.iterdir()})
        self.assertEqual(result, json.loads((self.out / "predictions.json").read_text()))
        self.assertEqual(result["model"], "facebook/map-anything-apache")
        self.assertEqual(result["baselineM"], .5)
        self.assertEqual([f["index"] for f in result["frames"]], [0, 2])
        self.assertFalse(result["measured"])
        self.assertTrue(result["experimental"])
        for f in result["frames"]:
            for suffix, field in [(".f32", "depthSha256"), (".conf.f32", "confidenceSha256"),
                                  (".hints.bin", "hintsSha256")]:
                file = self.out / (Path(f["file"]).stem + suffix)
                self.assertEqual(file.stat().st_size, 4*320*240)
                self.assertEqual(hashlib.sha256(file.read_bytes()).hexdigest(), f[field])
        glb = (self.out / "cloud.glb").read_bytes()
        self.assertEqual(glb[:4], b"glTF")
        self.assertEqual(hashlib.sha256(glb).hexdigest(), result["cloudSha256"])
        header = json.loads(glb[20:20+struct.unpack_from("<I", glb, 12)[0]])
        self.assertEqual(header["accessors"][0]["count"], result["pointCount"])
        extras = header["nodes"][0]["extras"]
        self.assertFalse(extras["measured"])
        self.assertFalse(extras["surfaceHints"]["semantic"])
        self.assertEqual(extras["hintCounts"][0]["normals"], (320-2)*(240-2))
        with self.assertRaisesRegex(ValueError, "exists"):
            worker.infer(self.session, self.out, [0, 2], self.predict)

    def test_reject_mixed_tracking_unavailable_and_wrong_image(self):
        for field, bad in [("arRunId", "other"), ("epoch", 3), ("poseUnavailable", True),
                           ("scaleMode", "arbitrary"), ("scaleMode", "native-metric"),
                           ("file", "../kf-00002.jpg"), ("imageSha256", "0"*64)]:
            with self.subTest(field=field):
                old = self.rows[2].copy()
                self.rows[2][field] = bad
                self.write()
                with self.assertRaises(ValueError):
                    self.views()
                self.rows[2] = old
        self.write()
        for indices in [[0], [0, 0], [2, 0], [1, 5]]:
            with self.assertRaises(ValueError):
                self.views(indices=indices)
        self.rows[2]["pose"]["position"]["x"] = .001
        self.write()
        with self.assertRaisesRegex(ValueError, "translation"):
            self.views()

    def test_rgbd_requires_real_registered_samples_and_keeps_them_separate(self):
        with self.assertRaisesRegex(ValueError, "registered"):
            self.views("rgbd")
        for row in self.rows:
            row["scaleMode"] = "native-metric"
        self.rows[0]["depth"] = dict(width=160, height=120, unit="millimetre", type="uint16le",
                                    registration="color-frame", file="kf-00000.depth", encoding="raw",
                                    intrinsics=self.rows[0]["intrinsics"])
        (self.session / "kf-00000.depth").write_bytes(np.full((120, 160), 1500, dtype="<u2").tobytes())
        self.write()
        self.assertNotIn("depth_z", self.views()[0])
        views = self.views("rgbd")
        self.assertEqual(np.count_nonzero(views[0]["depth_z"]), 120*160)
        self.assertEqual(views[0]["depth_z"].max(), 1.5)
        self.assertNotIn("depth_z", views[1])
        result = worker.infer(self.session, self.out, [0, 2], self.predict, mode="rgbd")
        f = result["frames"][0]
        self.assertNotEqual(f["inputDepthSha256"], f["depthSha256"])
        self.assertFalse(result["measured"])

    def test_failed_inference_publishes_nothing(self):
        def empty(views, mode):
            result = self.predict(views, mode)
            result[-1][0].fill(np.nan)
            return result
        with self.assertRaisesRegex(ValueError, "multi-view"):
            worker.infer(self.session, self.out, [0, 2], empty)
        self.assertEqual(list(self.out.parent.iterdir()), [self.session])

    def test_frame_changes_abort_publication(self):
        def mutate(views, mode):
            self.rows[2]["epoch"] += 1
            self.write()
            return self.predict(views, mode)
        with self.assertRaisesRegex(ValueError, "Capture changed"):
            worker.infer(self.session, self.out, [0, 2], mutate)
        self.assertFalse(self.out.exists())

    def test_separate_sweeps_never_infer_across_different_view_groups(self):
        self.rows.append(dict(self.rows[0], index=3, file="kf-00003.jpg"))
        (self.session / "kf-00003.jpg").write_bytes((self.session / "kf-00000.jpg").read_bytes())
        self.write()
        calls = []

        def grouped(views, mode):
            calls.append([float(v["camera_poses"][0, 3]) for v in views])
            return self.predict(views, mode)

        with self.assertRaisesRegex(ValueError, "equal groups"):
            worker.infer(self.session, self.out, [0, 1, 2, 3], grouped, group_size=3)
        result = worker.infer(self.session, self.out, [0, 1, 2, 3], grouped, group_size=2)
        self.assertEqual(result["groupSize"], 2)
        self.assertEqual(calls, [[0, .25], [.5, 0]])

    def test_normals_preserve_perspective_and_abstain_at_unknown_boundaries(self):
        k = np.array([[100, 0, 10], [0, 110, 56], [0, 0, 1]])
        # 3D plane Z = 2 + 0.5 X in OpenCV coordinates.
        z = np.tile(2 / (1 - .5 * (np.arange(37)-10) / 100), (145, 1)).astype(np.float32)
        z[:, 24:] += 1
        z[70, 8] = np.nan
        z[41, 4] = 0
        before = z.copy()
        grid, counts = worker.hints.surface_hints(z, k)
        self.assertEqual(grid.dtype, np.int8)
        self.assertEqual(grid.shape, (145, 37, 4))
        self.assertEqual(sum(counts.values()), z.size)
        self.assertEqual(counts["unknown"], 2)
        self.assertEqual(counts["edges"], 2 * (145-2))
        self.assertEqual(counts["gaps"], 8 + 2*37 + 2*(145-2))
        np.testing.assert_array_equal(grid[70, 8], [0, 0, 0, worker.hints.UNKNOWN])
        np.testing.assert_array_equal(grid[70, 9], [0, 0, 0, worker.hints.GAP])
        np.testing.assert_array_equal(grid[97, 23], [0, 0, 0, worker.hints.EDGE])
        np.testing.assert_array_equal(grid[97, 14], [57, 0, -114, worker.hints.NORMAL])
        np.testing.assert_array_equal(z, before)

    def test_repeated_model_pixels_do_not_stripe_a_tilted_wall(self):
        # Nearest-sample return to the source grid creates repeated pixels.
        k = np.array([[100, 0, 10], [0, 110, 56], [0, 0, 1]])
        scale = 392 / 480
        x = np.round(np.arange(160)*scale) / scale
        z = np.tile(2 / (1 - .20 * (x-10) / 100), (106, 1)).astype(np.float32)
        grid, _ = worker.hints.surface_hints(z, k)
        # A 20% gradient is about 25/127 along camera X.
        self.assertLess(np.max(np.abs(grid[50, 10:130, 0]-25)), 3)
        self.assertLess(np.std(grid[50, 10:130, 0]), 1.5)

    def test_normals_reject_a_non_camera_grid(self):
        with self.assertRaisesRegex(ValueError, "pinhole"):
            worker.hints.surface_hints(np.ones((20, 30)), np.zeros((3, 3)))

    def test_unapproved_checkpoint_rejected_before_model_import(self):
        (self.session / "config.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "configuration"):
            worker.load_predictor("cpu", self.session)
