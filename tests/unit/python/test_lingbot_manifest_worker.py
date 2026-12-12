#!/usr/bin/env python3
"""Unit tests for scripts/lingbot_map_worker.py: its manifest, the frames it takes, and what it makes of the model's answer.

Run with plain stdlib, no torch and no lingbot_map:

    python3 -m unittest tests/unit/python/test_lingbot_manifest_worker.py

Under -I a bare file path cannot be imported (-I keeps the working directory off
sys.path), so the isolated run goes through discover:

    python3 -I -B -m unittest discover -s tests/unit/python -p test_lingbot_manifest_worker.py

The worker is loaded by path. Its module-level imports are standard library only:
torch and lingbot_map are imported inside run().

What is pinned for the manifest is the verdict rule in _write_manifest. A skip or an
error keeps an earlier degenerate verdict (its quality and remediation) beside its own
status and reason. An ok payload drops the verdict. A prior manifest that cannot be
read, is not a JSON object, or has no degenerate verdict gives a plain write.

What is pinned for the reconstruction is run() itself, on a made-up room and a stand-in
model that answers the way upstream's does (TheCloudIsTheRoom and the classes after it;
they need numpy and Pillow, and are skipped without). No test here, and no CI, runs the
real model.
"""
import contextlib
import importlib.util
import io
import json
import math
import os
import pickle
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

try:
    import numpy as np
    from PIL import Image
except ImportError:
    np = None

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


# ── What the worker makes of the model's answer ──────────────────────────────

# A room 4 x 2.5 x 3 around the origin, every wall its own colour.
HALF = (2.0, 1.25, 1.5)
PAINT = [(200, 30, 30), (30, 200, 30), (30, 30, 200), (200, 200, 30), (30, 200, 200), (200, 30, 200)]
FOCAL = 900.0  # of the one phone that took the photos, in their own pixels
SIZE, PATCH = 56, 14  # a small model: upstream's is 518 and 14


def camera(x, y, z, yaw, pitch):
    """A camera-to-world [R | centre]: the camera's right, down and ahead as columns."""
    (cy, sy), (cp, sp) = ((math.cos(a), math.sin(a)) for a in (yaw, pitch))
    return np.array([[cy, sy * sp, sy * cp, x], [0, cp, -sp, y], [-sy, cy * sp, cy * cp, z]])


def picture_shape(w, h):
    """The photo's height at the model's width, before and after the crop to a square."""
    scaled = round(h * (SIZE / w) / PATCH) * PATCH
    return scaled, min(scaled, SIZE)


class Tensor:
    """The few things the worker asks of a torch tensor, around a numpy array."""

    def __init__(self, values):
        self.values = np.asarray(values, dtype=np.float32)
        self.shape = self.values.shape

    def detach(self):
        return self

    float = cpu = detach

    def to(self, _device):
        return self

    def numpy(self):
        return self.values


class Room:
    """What a perfect model would answer for photos of these sizes taken by these cameras, with these focal lengths."""

    def __init__(self, sizes, cameras, focals):
        self.sizes, self.cameras = sizes, cameras
        self.height = max(picture_shape(*size)[1] for size in sizes)
        # White, as upstream pads a photo that is shorter than another of its batch.
        self.pictures = np.ones((len(sizes), 3, self.height, SIZE))
        self.depth = np.full((len(sizes), self.height, SIZE), 1.0)
        self.confidence = np.full((len(sizes), self.height, SIZE), 9.0)
        self.walls = np.full((len(sizes), self.height, SIZE), -1)
        self.pose_enc = []
        for i, ((w, h), c2w, focal) in enumerate(zip(sizes, cameras, focals)):
            scaled, shown = picture_shape(w, h)
            fx, fy, top = focal * SIZE / w, focal * scaled / h, (self.height - shown) // 2
            self.pose_enc.append([c2w, 2 * math.atan(self.height / 2 / fy), 2 * math.atan(SIZE / 2 / fx)])
            v, u = np.mgrid[top:top + shown, 0:SIZE]
            rays = np.stack([(u - SIZE / 2) / fx, (v - self.height / 2) / fy, np.ones(u.shape)], axis=-1) @ c2w[:, :3].T
            with np.errstate(divide="ignore"):
                # How far along the ray each of the six walls is: the nearest one ahead is the one seen.
                reach = np.stack([(side * HALF[k] - c2w[k, 3]) / rays[..., k] for k in range(3) for side in (-1, 1)])
            reach[reach <= 1e-9] = np.inf
            self.walls[i, top:top + shown] = reach.argmin(axis=0)
            self.depth[i, top:top + shown] = reach.min(axis=0)
            self.pictures[i][:, top:top + shown] = np.moveaxis(np.array(PAINT)[reach.argmin(axis=0)] / 255, -1, 0)

    def answer(self):
        """In the shapes GCTBase.forward returns them, the batch of one included."""
        return {
            "pose_enc": self.pose_enc,
            "depth": Tensor(self.depth[None, ..., None]),
            "depth_conf": Tensor(self.confidence[None]),
        }


def decode(pose_enc, size):
    """pose_encoding_to_extri_intri: the camera as it is, and the lens its angles of view give a picture of this size."""
    height, width = size
    lenses = [
        [[width / 2 / math.tan(across / 2), 0, width / 2], [0, height / 2 / math.tan(down / 2), height / 2], [0, 0, 1]]
        for _, down, across in pose_enc
    ]
    return Tensor([[c2w for c2w, _, _ in pose_enc]]), Tensor([lenses])


class Positions:
    """Upstream's table of 3D positions: made in 64-bit numbers, and not a weight, so `Module.to` does not move it."""

    def __init__(self):
        self.freqs = types.SimpleNamespace(dtype="complex128", to=lambda dtype: types.SimpleNamespace(dtype=dtype))


# One name per part is enough: the worker asks only whether a part has any weight.
PUBLISHED = ("aggregator.rope3d", "aggregator.scale_token", "camera_head.trunk", "depth_head.scratch")


def model_class(room, made, answer=None):
    """A GCTStream with upstream's option names and defaults, and the parts those options give it."""

    class GCTStream:
        def __init__(self, img_size=SIZE, patch_size=PATCH, enable_camera=True, enable_point=False,
                     enable_local_point=False, enable_depth=True, sliding_window_size=-1, num_frame_for_scale=1,
                     enable_3d_rope=False, kv_cache_sliding_window=64, kv_cache_scale_frames=8, use_sdpa=False,
                     camera_num_iterations=4):
            made.update({k: v for k, v in locals().items() if k not in ("self", "made")})
            self.names = ["aggregator.scale_token"] + (["aggregator.rope3d"] if enable_3d_rope else [])
            parts = {"camera_head.trunk": enable_camera, "depth_head.scratch": enable_depth,
                     "point_head.scratch": enable_point, "local_point_head.scratch": enable_local_point}
            self.names += [name for name, built in parts.items() if built]
            self.positions = Positions() if enable_3d_rope else None

        def modules(self):
            return [part for part in (self, self.positions) if part]

        def state_dict(self):
            return dict.fromkeys(self.names)

        def load_state_dict(self, weights, strict):
            assert strict is False
            return [n for n in self.names if n not in weights], [n for n in weights if n not in self.names]

        def to(self, _device):
            return self

        eval = __enter__ = lambda self: self

        def __call__(self, images):
            assert images.shape == (len(room.sizes), 3, room.height, SIZE)
            # The table goes to the GPU here, at the first picture. This is what an Apple GPU says to 64-bit numbers.
            if self.positions and self.positions.freqs.dtype == "complex128":
                raise TypeError("Cannot convert a MPS Tensor to float64 dtype as the MPS framework doesn't support float64.")
            return room.answer() if answer is None else answer

    return GCTStream


@unittest.skipUnless(np, "numpy and Pillow are not installed for this interpreter")
class RoomCase(unittest.TestCase):
    LANDSCAPE, PORTRAIT = (1280, 720), (720, 1280)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.session = Path(tmp.name)

    def walk(self, *sizes, focals=(FOCAL,) * 4):
        """A session of one photo per size, no camera at the origin or square to the walls."""
        spots = [(0.3, 0.1, -0.2, 0.4, 0.1), (-0.8, 0.2, 0.5, 2.1, -0.2), (1.1, -0.3, 0.7, 4.0, 0.15), (0.1, 0, 0.9, 5.2, 0)]
        with (self.session / "keyframes.jsonl").open("w") as fh:
            for i, size in enumerate(sizes):
                Image.new("RGB", size).save(self.session / f"kf-{i:05d}.jpg")
                fh.write(json.dumps({"index": i, "file": f"kf-{i:05d}.jpg"}) + "\n")
        return Room(sizes, [camera(*spot) for spot in spots[:len(sizes)]], focals)

    def run_worker(self, room, weights=PUBLISHED, answer=None, args=(), env=None):
        """worker.run() on the room. Returns its exit code, the manifest, and the options the model was built with."""
        made = {}
        checkpoint = self.session / "lingbot-map.pt"
        checkpoint.write_bytes(b"")

        def load(_path, **how):
            made["load"] = how
            if isinstance(weights, Exception):
                raise weights
            return dict.fromkeys(weights)

        torch = types.SimpleNamespace(load=load, no_grad=contextlib.nullcontext,
                                      complex64="complex64", complex128="complex128")
        upstream = {
            "GCTStream": model_class(room, made, answer),
            "load_and_preprocess_images": lambda paths, mode, image_size, patch_size: Tensor(room.pictures),
            "pose_encoding_to_extri_intri": decode,
        }
        argv = ["--session-dir", str(self.session), "--model-path", str(checkpoint), "--device", "cpu", *args]
        quiet = {k: v for k, v in os.environ.items() if not k.startswith("LINGBOT_MAP_")}
        with mock.patch.object(worker, "_try_import_torch", return_value=(torch, None)), \
                mock.patch.object(worker, "_try_import_lingbot", return_value=(upstream, None)), \
                mock.patch.object(worker, "_exit_with_parent"), \
                mock.patch.dict(os.environ, {**quiet, **(env or {})}, clear=True), \
                contextlib.redirect_stderr(io.StringIO()):
            code = worker.main(argv)
        return code, json.loads((self.session / MANIFEST).read_text()), made

    def cloud(self):
        """The PLY's positions and colours."""
        head, body = (self.session / "lingbot-map.point-cloud.ply").read_bytes().split(b"end_header\n", 1)
        kinds = {"float": "<f4", "uchar": "u1"}
        fields = [line.split()[1:] for line in head.decode("ascii").splitlines() if line.startswith("property")]
        points = np.frombuffer(body, dtype=[(name, kinds[kind]) for kind, name in fields])
        self.assertIn(f"element vertex {len(points)}", head.decode("ascii").splitlines())
        return (np.stack([points[k] for k in ("x", "y", "z")], axis=1).astype(float),
                np.stack([points[k] for k in ("red", "green", "blue")], axis=1).astype(int))

    def poses(self):
        return json.loads((self.session / "lingbot-map.poses.json").read_text())


class TheCloudIsTheRoom(RoomCase):
    def assert_on_its_walls(self, xyz, rgb):
        """Every point is on the wall whose colour it has, and inside the room."""
        for wall, paint in enumerate(PAINT):
            on = xyz[(rgb == paint).all(axis=1)]
            if len(on):
                k, side = divmod(wall, 2)
                self.assertLess(np.abs(on[:, k] - (2 * side - 1) * HALF[k]).max(), 1e-4)
        self.assertLess((np.abs(xyz) - HALF).max(), 1e-4)
        self.assertTrue(np.isin(rgb @ [1, 256, 65536], np.array(PAINT) @ [1, 256, 65536]).all())

    def test_each_pixel_is_a_point_on_the_wall_it_shows_in_that_walls_colour(self):
        room = self.walk(self.LANDSCAPE, self.LANDSCAPE, self.LANDSCAPE)
        code, manifest, _ = self.run_worker(room)
        self.assertEqual((code, manifest["status"]), (0, "ok"))
        xyz, rgb = self.cloud()
        self.assert_on_its_walls(xyz, rgb)
        self.assertEqual(len(xyz), room.depth.size)
        self.assertEqual((manifest["pointCount"], manifest["unsurePoints"]), (room.depth.size, 0))
        self.assertGreaterEqual(len(np.unique(rgb, axis=0)), 4)

    def test_a_pixel_the_model_is_unsure_of_is_left_out_and_counted(self):
        room = self.walk(self.LANDSCAPE, self.LANDSCAPE)
        window = room.walls == np.bincount(room.walls.ravel()).argmax()
        room.confidence[window] = 1.5
        room.depth[window] *= 40
        _, manifest, _ = self.run_worker(room)
        xyz, rgb = self.cloud()
        self.assert_on_its_walls(xyz, rgb)
        self.assertEqual((len(xyz), manifest["unsurePoints"]), ((~window).sum(), window.sum()))
        self.assertEqual(manifest["params"]["confidenceThreshold"], 1.5)
        self.run_worker(room, args=["--confidence-threshold", "1.2"])
        self.assertEqual(len(self.cloud()[0]), room.depth.size)

    def test_a_pixel_without_a_depth_is_not_a_point(self):
        room = self.walk(self.LANDSCAPE)
        room.depth[0, 0, :3] = (math.nan, math.inf, -1)
        _, manifest, _ = self.run_worker(room)
        self.assertEqual(len(self.cloud()[0]), room.depth.size - 3)
        self.assertEqual(manifest["unsurePoints"], 0)

    def test_the_white_bars_around_a_shorter_photo_are_not_points(self):
        room = self.walk(self.PORTRAIT, self.LANDSCAPE)
        self.assertTrue((room.walls[1] == -1).any())
        self.run_worker(room)
        xyz, rgb = self.cloud()
        self.assert_on_its_walls(xyz, rgb)
        self.assertEqual(len(xyz), (room.walls >= 0).sum())


class ThePosesFile(RoomCase):
    def test_holds_the_cameras_as_the_model_gave_them_and_the_lens_in_its_pictures_pixels(self):
        room = self.walk(self.LANDSCAPE, self.LANDSCAPE)
        self.run_worker(room)
        poses = self.poses()
        self.assertEqual(poses["imageSize"], {"width": SIZE, "height": 28})
        for frame, c2w, file in zip(poses["frames"], room.cameras, ("kf-00000.jpg", "kf-00001.jpg")):
            self.assertEqual(frame["file"], file)
            np.testing.assert_allclose(frame["cameraToWorld"], c2w, atol=1e-6)
            want = [[FOCAL * SIZE / 1280, 0, SIZE / 2], [0, FOCAL * 28 / 720, 14], [0, 0, 1]]
            np.testing.assert_allclose(frame["intrinsicsMatrix"], want, rtol=1e-5)

    def test_gives_the_phones_lens_in_the_photos_own_pixels(self):
        # The portrait photo is cropped top and bottom before the model sees it, and the landscape one is not.
        for size in (self.LANDSCAPE, self.PORTRAIT):
            with self.subTest(size=size):
                self.run_worker(self.walk(size, size))
                lens = self.poses()["camera"]
                self.assertNotIn("otherCameras", self.poses())
                want = {"fx": FOCAL, "fy": FOCAL, "cx": size[0] / 2, "cy": size[1] / 2, "width": size[0], "height": size[1]}
                self.assertEqual(lens.keys(), want.keys())
                for key, value in want.items():
                    self.assertAlmostEqual(lens[key], value, delta=1e-2)

    def test_a_walk_with_photos_of_two_shapes_gives_a_lens_for_each_the_commoner_first(self):
        self.run_worker(self.walk(self.LANDSCAPE, self.PORTRAIT, self.PORTRAIT, focals=(1000, 880, 920)))
        poses = self.poses()
        self.assertEqual(len(poses["otherCameras"]), 1)
        for lens, size, focal in ((poses["camera"], self.PORTRAIT, FOCAL), (poses["otherCameras"][0], self.LANDSCAPE, 1000)):
            self.assertEqual((lens["width"], lens["height"]), size)
            self.assertAlmostEqual(lens["fx"], focal, delta=1e-2)
            self.assertAlmostEqual(lens["fy"], focal, delta=1e-2)

    def test_one_poor_guess_does_not_move_the_lens(self):
        room = self.walk(self.LANDSCAPE, self.LANDSCAPE, self.LANDSCAPE)
        room.pose_enc[1][1:] = [0.3, 0.3]
        self.run_worker(room)
        self.assertAlmostEqual(self.poses()["camera"]["fx"], FOCAL, delta=1e-2)

    def test_a_photo_stored_on_its_side_is_measured_the_way_the_model_saw_it(self):
        path = self.session / "turned.jpg"
        exif = Image.Exif()
        exif[0x0112] = 6
        Image.new("RGB", self.LANDSCAPE).save(path, exif=exif)
        self.assertEqual(worker._photo_size(path), self.PORTRAIT)


class TheModelIsBuiltAsPublished(RoomCase):
    def test_with_3d_positions_four_camera_passes_and_no_point_heads(self):
        _, manifest, made = self.run_worker(self.walk(self.LANDSCAPE))
        want = {"enable_3d_rope": True, "camera_num_iterations": 4, "enable_camera": True, "enable_depth": True,
                "enable_point": False, "enable_local_point": False}
        self.assertEqual({k: made[k] for k in want}, want)
        self.assertEqual({k: manifest["params"]["modelOptions"][k] for k in want}, want)
        self.assertEqual(manifest["params"]["imageSize"], SIZE)
        self.assertEqual(manifest["weights"], {"missing": 0, "unexpected": 0})

    def test_with_its_positions_in_numbers_an_apple_gpu_has(self):
        code, manifest, _ = self.run_worker(self.walk(self.LANDSCAPE))
        self.assertEqual((code, manifest["status"], manifest.get("error")), (0, "ok", None))

    def test_from_a_checkpoint_that_may_not_run_code_as_it_is_read(self):
        _, _, made = self.run_worker(self.walk(self.LANDSCAPE))
        self.assertIs(made["load"]["weights_only"], True)

    def test_the_memory_saving_options_still_apply(self):
        env = {"LINGBOT_MAP_CAMERA_ITERS": "1", "LINGBOT_MAP_KV_WINDOW": "24", "LINGBOT_MAP_SCALE_FRAMES": "3"}
        _, _, made = self.run_worker(self.walk(self.LANDSCAPE), env=env)
        self.assertEqual((made["camera_num_iterations"], made["kv_cache_sliding_window"], made["num_frame_for_scale"]), (1, 24, 3))


class NoiseIsAnError(RoomCase):
    """A run that cannot make a real cloud says which part is missing, and leaves the last run's files alone."""

    def assert_error(self, naming, **how):
        room = self.walk(self.LANDSCAPE)
        before = {name: f"the last run's {name}" for name in ("lingbot-map.point-cloud.ply", "lingbot-map.poses.json")}
        for name, text in before.items():
            (self.session / name).write_text(text)
        code, manifest, _ = self.run_worker(room, **how)
        self.assertEqual((code, manifest["status"]), (3, "error"))
        self.assertIn(naming, manifest["error"])
        self.assertEqual({name: (self.session / name).read_text() for name in before}, before)
        return manifest

    def test_a_part_of_the_model_the_checkpoint_has_no_weights_for(self):
        for part in ("aggregator", "camera_head", "depth_head"):
            with self.subTest(part=part):
                manifest = self.assert_error(part, weights=[n for n in PUBLISHED if not n.startswith(part)])
                self.assertGreaterEqual(manifest["weights"]["missing"], 1)

    def test_a_checkpoint_that_holds_more_than_weights(self):
        torchs_words = "Re-running `torch.load` with `weights_only` set to `False` will likely succeed"
        manifest = self.assert_error("the checkpoint lingbot-map.pt", weights=pickle.UnpicklingError(torchs_words))
        self.assertNotIn("weights_only", manifest["error"], "the reader is not told how to switch the check off")

    def test_some_weights_missing_from_a_part_is_recorded_and_not_an_error(self):
        _, manifest, _ = self.run_worker(self.walk(self.LANDSCAPE), weights=[*PUBLISHED[1:], "point_head.scratch"])
        self.assertEqual((manifest["status"], manifest["weights"]), ("ok", {"missing": 1, "unexpected": 1}))

    def test_an_answer_without_a_depth(self):
        self.assert_error("depth, depth_conf", answer={"pose_enc": [], "world_points": Tensor([[0, 0, 0]])})

    def test_cameras_that_are_not_numbers(self):
        answer = Room([self.LANDSCAPE], [np.full((3, 4), math.nan)], [FOCAL])
        self.assert_error("not numbers", answer=answer.answer())


if __name__ == "__main__":
    unittest.main(verbosity=2)
