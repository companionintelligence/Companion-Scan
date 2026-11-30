"""In-container tests of Scan's patches to OpenVPS, and of the two helper scripts.

    python3 -B -m unittest discover -s /app/vps-worker/py -p 'test_*.py'

Runs in the worker image (docker run --rm --gpus all --shm-size=1g ...). It renders a small
synthetic room (textured planes, two cameras with different intrinsics, 18 keyframes in two
session folders and two held-out queries), writes it as a prior model, and builds a map from it
the way the service does: prior_to_text.py, hloc_generate_config.py with --build_mode triangulate,
hloc_build_map.py. The map folder is then cut down to the files the service keeps and served by
MapLocalizer's own FastAPI app, in process. No scan of a real place is used.

Checks, by patch:
  inliers                     quality appears once per pose, with sane numbers
  no-anchor-no-geopose        an answer with no anchor has "geopose": null
  reload-on-transform-change  a changed transform.json reloads without an explicit reload
  retrieval-consistent        the build writes global_features.h5 with from_poses pairs, and a map
                              without the file loads with retrieval off and still answers
  triangulate-from-prior      the built model keeps the prior's camera ids, models, sizes, params
                              (exact) and image ids, names, camera ids and poses (within 1e-9)
Lines starting with MEASURE report timings and GPU memory; they assert nothing.

Environment: OPENVPS_DIR (/app/openvps), HLOC_DIR (/app/Hierarchical-Localization), PYTHON (this
interpreter), VPS_TEST_KEEP=1 to keep the temporary folder.
"""

import base64
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import cv2
import numpy as np
import yaml
from hloc.utils.read_write_model import Camera, Image, read_model, rotmat2qvec, write_model
from scipy.spatial.transform import Rotation

OPENVPS_DIR = Path(os.environ.get("OPENVPS_DIR", "/app/openvps"))
HLOC_DIR = Path(os.environ.get("HLOC_DIR", "/app/Hierarchical-Localization"))
PYTHON = os.environ.get("PYTHON") or sys.executable
PY_DIR = Path(__file__).resolve().parent
SERVER_DIR = OPENVPS_DIR / "maplocalizer" / "server"
SCRIPTS_DIR = OPENVPS_DIR / "mapbuilder" / "scripts_mapping"
KEEP = os.environ.get("VPS_TEST_KEEP") == "1"
PROFILE = ["--feature_conf", "superpoint_aachen", "--matcher_conf", "superpoint+lightglue", "--retrieval_conf", "netvlad"]
# The files the service keeps in hloc_reconstruction/ (ticket 0001, "What stays")
KEPT_FILES = {"cameras.bin", "images.bin", "points3D.bin", "features.h5", "global_features.h5"}
ACCEPT = "application/vnd.oscp+json;version=2.0"


def measure(**values):
    print("MEASURE " + " ".join(f"{k}={v}" for k, v in values.items()), file=sys.stderr, flush=True)


def run(args, timeout=1800):
    """Runs a script as the service does: an argument array, no shell."""
    res = subprocess.run([PYTHON, *[str(a) for a in args]], capture_output=True, text=True, timeout=timeout, shell=False)
    if res.returncode != 0:
        tail = (res.stdout[-3000:] + "\n" + res.stderr[-3000:]).strip()
        raise AssertionError(f"{Path(str(args[0])).name} exited {res.returncode}:\n{tail}")
    return res


# ---------------------------------------------------------------- the synthetic room

PX_PER_M = 180
# Planes in a frame with y down and z forward: back wall, floor, left and right walls.
PLANES = [
    {"axis": 2, "value": 6.0, "a": (0, -5.0, 5.0), "b": (1, -3.5, 1.6), "seed": 11},
    {"axis": 1, "value": 1.6, "a": (0, -5.0, 5.0), "b": (2, -1.0, 6.0), "seed": 12},
    {"axis": 0, "value": -3.0, "a": (2, -1.0, 6.0), "b": (1, -3.5, 1.6), "seed": 13},
    {"axis": 0, "value": 3.5, "a": (2, -1.0, 6.0), "b": (1, -3.5, 1.6), "seed": 14},
]
CAMERAS = {
    7: Camera(id=7, model="PINHOLE", width=640, height=480, params=np.array([520.0, 515.0, 320.5, 239.5])),
    3: Camera(id=3, model="SIMPLE_RADIAL", width=640, height=480, params=np.array([500.0, 318.0, 242.0, -0.03])),
}


def make_texture(seed, width, height):
    rng = np.random.default_rng(seed)
    tex = np.full((height, width), 128, np.uint8)
    for _ in range(int(width * height / 700)):
        kind = int(rng.integers(0, 4))
        x, y = int(rng.integers(0, width)), int(rng.integers(0, height))
        size = int(math.exp(rng.uniform(math.log(4), math.log(90))))
        color = int(rng.integers(0, 256))
        if kind == 0:
            cv2.rectangle(tex, (x, y), (x + size, y + int(size * rng.uniform(0.3, 1.5))), color, -1)
        elif kind == 1:
            cv2.circle(tex, (x, y), max(2, size // 2), color, -1)
        elif kind == 2:
            pts = np.array([[x, y], [x + size, y + int(rng.integers(-size, size + 1))],
                            [x + int(rng.integers(-size, size + 1)), y + size]], np.int32)
            cv2.fillPoly(tex, [pts], color)
        else:
            end = (x + int(rng.integers(-size, size + 1)), y + int(rng.integers(-size, size + 1)))
            cv2.line(tex, (x, y), end, color, int(rng.integers(1, 4)))
    return cv2.GaussianBlur(tex, (0, 0), 0.8)


def textures():
    out = []
    for p in PLANES:
        w = int(round((p["a"][2] - p["a"][1]) * PX_PER_M))
        h = int(round((p["b"][2] - p["b"][1]) * PX_PER_M))
        out.append(make_texture(p["seed"], w, h))
    return out


def normalized(cam, u, v):
    """Undistorted normalized coordinates of pixel coordinates (COLMAP convention)."""
    if cam.model == "PINHOLE":
        fx, fy, cx, cy = cam.params
        return (u - cx) / fx, (v - cy) / fy
    if cam.model == "SIMPLE_RADIAL":
        f, cx, cy, k = cam.params
        xd, yd = (u - cx) / f, (v - cy) / f
        x, y = xd.copy(), yd.copy()
        for _ in range(30):
            scale = 1.0 + k * (x * x + y * y)
            x, y = xd / scale, yd / scale
        return x, y
    raise ValueError(cam.model)


def render(cam, R, t, texs, supersample=2):
    """A grayscale view of the room from world-to-camera pose (R, t), ray-cast and supersampled."""
    s = supersample
    u = (np.arange(cam.width * s) + 0.5) / s
    v = (np.arange(cam.height * s) + 0.5) / s
    uu, vv = np.meshgrid(u, v)
    x, y = normalized(cam, uu, vv)
    d_world = np.stack([x, y, np.ones_like(x)], -1) @ R
    centre = -R.T @ t
    depth = np.full(x.shape, np.inf)
    out = np.full(x.shape, 96.0, np.float32)
    for plane, tex in zip(PLANES, texs):
        ax = plane["axis"]
        with np.errstate(divide="ignore", invalid="ignore"):
            dist = (plane["value"] - centre[ax]) / d_world[..., ax]
            a_ax, a0, a1 = plane["a"]
            b_ax, b0, b1 = plane["b"]
            pa = centre[a_ax] + dist * d_world[..., a_ax]
            pb = centre[b_ax] + dist * d_world[..., b_ax]
            hit = (dist > 1e-6) & (dist < depth) & (pa >= a0) & (pa <= a1) & (pb >= b0) & (pb <= b1)
        map_x = np.where(hit, (pa - a0) * PX_PER_M, 0).astype(np.float32)
        map_y = np.where(hit, (pb - b0) * PX_PER_M, 0).astype(np.float32)
        sampled = cv2.remap(tex, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        out = np.where(hit, sampled.astype(np.float32), out)
        depth = np.where(hit, dist, depth)
    small = cv2.resize(out, (cam.width, cam.height), interpolation=cv2.INTER_AREA)
    return np.clip(np.rint(small), 0, 255).astype(np.uint8)


def pose(centre, yaw_deg, pitch_deg):
    """World-to-camera (R, t) for a camera at `centre` looking along +z, turned by yaw then pitch."""
    yaw, pitch = math.radians(yaw_deg), math.radians(pitch_deg)
    ry = np.array([[math.cos(yaw), 0, math.sin(yaw)], [0, 1, 0], [-math.sin(yaw), 0, math.cos(yaw)]])
    rx = np.array([[1, 0, 0], [0, math.cos(pitch), -math.sin(pitch)], [0, math.sin(pitch), math.cos(pitch)]])
    R = (ry @ rx).T
    return R, -R @ np.asarray(centre, float)


def map_views():
    views = []
    for i in range(18):
        col, row = i % 6, i // 6
        centre = (-1.0 + 0.4 * col, 0.08 * math.sin(i), -0.6 + 0.6 * row)
        yaw = -14.0 + 28.0 * ((i * 5) % 18) / 17.0
        camera_id = 7 if i < 9 else 3
        session, index = ("sess-a", i + 1) if i < 9 else ("sess-b", i - 8)
        views.append({"image_id": 101 + 2 * i, "camera_id": camera_id, "name": f"{session}/kf-{index:05d}.jpg",
                      "pose": pose(centre, yaw, 4.0 * math.cos(1.3 * i))})
    return views


QUERY_VIEWS = [
    {"camera_id": 7, "centre": (0.1, 0.03, -0.25), "yaw": 6.0, "pitch": -2.0},
    {"camera_id": 3, "centre": (-0.55, -0.05, 0.15), "yaw": -9.0, "pitch": 2.0},
]


def write_prior(model_dir, image_dir, texs, flip_sign_of=None):
    """Renders the keyframes and writes them with the prior (cameras.bin, images.bin, points3D.bin)."""
    images = {}
    for view in map_views():
        R, t = view["pose"]
        qvec = rotmat2qvec(R)
        if view["image_id"] == flip_sign_of:
            qvec = -qvec  # the same rotation, stored with w < 0
        path = Path(image_dir) / view["name"]
        path.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(path), render(CAMERAS[view["camera_id"]], R, t, texs), [cv2.IMWRITE_JPEG_QUALITY, 95])
        images[view["image_id"]] = Image(id=view["image_id"], qvec=qvec, tvec=np.asarray(t, float),
                                         camera_id=view["camera_id"], name=view["name"],
                                         xys=np.zeros((0, 2)), point3D_ids=np.zeros((0,), dtype=np.int64))
    Path(model_dir).mkdir(parents=True, exist_ok=True)
    write_model(dict(CAMERAS), images, {}, str(model_dir), ext=".bin")
    return images


def write_transform(map_dir, anchor=None):
    lat, lon, h = anchor if anchor else (None, None, None)
    identity = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
    (Path(map_dir) / "transform.json").write_text(json.dumps({"latitude": lat, "longitude": lon, "height": h, "matrix": identity}))


def quat_angle_deg(q1, q2):
    q1, q2 = np.asarray(q1, float), np.asarray(q2, float)
    dot = abs(float(np.dot(q1 / np.linalg.norm(q1), q2 / np.linalg.norm(q2))))
    return math.degrees(2.0 * math.acos(min(1.0, dot)))


def pose_differs(a, b):
    """Largest qvec/tvec difference between two read_model images, a quaternion's sign ignored."""
    dq = min(np.max(np.abs(a.qvec - b.qvec)), np.max(np.abs(a.qvec + b.qvec)))
    return max(float(dq), float(np.max(np.abs(a.tvec - b.tvec))))


# ---------------------------------------------------------------- tests without a map


class PatchedTypesTest(unittest.TestCase):
    """The response and result types after inliers and no-anchor-no-geopose (no GPU needed)."""

    @classmethod
    def setUpClass(cls):
        if str(SERVER_DIR) not in sys.path:
            sys.path.insert(0, str(SERVER_DIR))

    def test_response_keeps_null_geopose_and_quality_through_json(self):
        from oscp.geoposeprotocol_ext import GeoPoseResponseExtended

        quality = [{"inliers": 31, "reprojectionErrorPx": 1.25, "matches": 77}]
        d = GeoPoseResponseExtended(id="q", timestamp=1764480000000, geopose=None, quality=quality).to_json_dict()
        self.assertIn("geopose", d)
        self.assertIsNone(d["geopose"])
        self.assertEqual(d["quality"], quality)
        back = GeoPoseResponseExtended.fromJson(d)
        self.assertIsNone(back.geopose)
        self.assertEqual(back.quality, quality)
        # Upstream's default for no geopose was a GeoPose() at 0 deg, 0 deg, 0 m.
        self.assertEqual(GeoPoseResponseExtended().to_json_dict()["geopose"], None)

    def test_result_qualities_default_to_empty(self):
        from base_localizer import LocalizationQuality, LocalizationResult

        self.assertEqual(LocalizationResult(geoposes=[], framed_poses=[]).qualities, [])
        self.assertEqual(LocalizationQuality(inliers=5, reprojection_error_px=None, matches=9).to_json_dict(),
                         {"inliers": 5, "reprojectionErrorPx": None, "matches": 9})

    def test_reprojection_rms_px_is_the_rms_over_inliers(self):
        import pycolmap
        from hloc_localizer import reprojection_rms_px

        cam = pycolmap.Camera(model="PINHOLE", width=640, height=480, params=[500.0, 500.0, 320.0, 240.0])
        rng = np.random.default_rng(3)
        p3d = np.column_stack([rng.uniform(-1, 1, 50), rng.uniform(-1, 1, 50), rng.uniform(3, 6, 50)])
        p2d = np.column_stack([500 * p3d[:, 0] / p3d[:, 2] + 320, 500 * p3d[:, 1] / p3d[:, 2] + 240])
        identity = pycolmap.Rigid3d()
        mask = np.ones(50, bool)
        self.assertLess(reprojection_rms_px(cam, identity, p2d, p3d, mask), 1e-6)
        shifted = p2d + np.array([3.0, 4.0])
        self.assertAlmostEqual(reprojection_rms_px(cam, identity, shifted, p3d, mask), 5.0, places=6)
        shifted[:10] += 100.0  # outliers outside the mask do not count
        mask[:10] = False
        self.assertAlmostEqual(reprojection_rms_px(cam, identity, shifted, p3d, mask), 5.0, places=6)
        self.assertIsNone(reprojection_rms_px(cam, identity, p2d, p3d, np.zeros(50, bool)))


class HelperScriptsTest(unittest.TestCase):
    """prior_to_text.py and conf_report.py, on small fixtures (no GPU needed)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="vps-helpers-"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def fixture(self, names, size=(64, 48)):
        cameras = {5: Camera(id=5, model="OPENCV", width=size[0], height=size[1],
                             params=np.array([60.1, 59.9, 32.0, 24.0, -0.01, 0.002, 0.0001, -0.0002]))}
        images = {}
        for i, name in enumerate(names):
            R, t = pose((0.1 * i, 0.0, 0.0), 2.0 * i, 0.0)
            images[10 + i] = Image(id=10 + i, qvec=rotmat2qvec(R), tvec=t, camera_id=5, name=name,
                                   xys=np.zeros((0, 2)), point3D_ids=np.zeros((0,), dtype=np.int64))
        model = self.tmp / "model"
        model.mkdir()
        write_model(cameras, images, {}, str(model), ext=".bin")
        image_dir = self.tmp / "images"
        for name in names:
            if ".." in name or name.startswith("/"):
                continue
            p = image_dir / name
            p.parent.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(p), np.full((48, 64), 128, np.uint8))
        return model, image_dir, cameras, images

    def prior_to_text(self, *args):
        return subprocess.run([PYTHON, str(PY_DIR / "prior_to_text.py"), *map(str, args)],
                              capture_output=True, text=True, timeout=300, shell=False)

    def test_prior_to_text_writes_the_prior_unchanged(self):
        names = [f"sess-1/kf-{i:05d}.jpg" for i in range(15)]
        model, image_dir, cameras, images = self.fixture(names)
        out = self.tmp / "text"
        res = self.prior_to_text("--input_dir", model, "--output_dir", out, "--image_dir", image_dir)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout), {"cameras": 1, "images": 15, "points3D": 0})
        cams, imgs, _ = read_model(str(out), ext=".txt")
        self.assertTrue(np.array_equal(cams[5].params, cameras[5].params))
        for image_id, img in images.items():
            self.assertEqual(imgs[image_id].name, img.name)
            self.assertTrue(np.array_equal(imgs[image_id].qvec, img.qvec))
            self.assertTrue(np.array_equal(imgs[image_id].tvec, img.tvec))

    def test_prior_to_text_refuses_bad_priors_without_naming_paths(self):
        cases = [
            ([f"sess-1/kf-{i:05d}.jpg" for i in range(14)] + ["../escape.jpg"], {}, "unsafe name"),
            ([f"sess-1/kf-{i:05d}.jpg" for i in range(5)], {}, "at least 15"),
        ]
        for names, _, expected in cases:
            with self.subTest(expected=expected):
                shutil.rmtree(self.tmp, ignore_errors=True)
                self.tmp.mkdir()
                model, image_dir, _, _ = self.fixture(names)
                res = self.prior_to_text("--input_dir", model, "--output_dir", self.tmp / "text", "--image_dir", image_dir)
                self.assertEqual(res.returncode, 1)
                self.assertIn(expected, res.stderr)
                self.assertNotIn(str(self.tmp), res.stderr)
                self.assertNotIn("kf-", res.stderr)
        # a keyframe that is missing, and one whose size is not its camera's
        names = [f"sess-1/kf-{i:05d}.jpg" for i in range(15)]
        for damage, expected in (("missing", "missing"), ("resize", "its camera 5 is 64x48")):
            with self.subTest(expected=expected):
                shutil.rmtree(self.tmp, ignore_errors=True)
                self.tmp.mkdir()
                model, image_dir, _, _ = self.fixture(names)
                victim = image_dir / names[3]
                if damage == "missing":
                    victim.unlink()
                else:
                    cv2.imwrite(str(victim), np.full((40, 64), 128, np.uint8))
                res = self.prior_to_text("--input_dir", model, "--output_dir", self.tmp / "text", "--image_dir", image_dir)
                self.assertEqual(res.returncode, 1)
                self.assertIn(expected, res.stderr)
                self.assertNotIn("kf-", res.stderr)

    def test_conf_report_reads_the_profile_from_hloc(self):
        # As the service runs it (server/build.mjs): the features and retrieval confs, the matcher by default
        res = run([PY_DIR / "conf_report.py", "--feature_conf", "superpoint_aachen", "--retrieval_conf", "netvlad"], timeout=300)
        lines = [line for line in res.stdout.splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, res.stdout)
        report = json.loads(lines[0])
        self.assertEqual(report["names"], {"features": "superpoint_aachen", "matcher": "superpoint+lightglue", "retrieval": "netvlad"})
        self.assertEqual(report["features"]["model"]["name"], "superpoint")
        self.assertEqual(report["features"]["preprocessing"], {"grayscale": True, "resize_max": 1024})
        self.assertEqual(report["retrieval"]["model"]["name"], "netvlad")
        self.assertEqual(report["matcher"]["model"], {"name": "lightglue", "features": "superpoint"})
        self.assertEqual(report["versions"]["pycolmap"], "3.13.0")
        self.assertTrue(report["versions"]["torch"].startswith("2.4.1"))
        self.assertNotIn("gpu", report)
        none = json.loads(run([PY_DIR / "conf_report.py", "--retrieval_conf", "none", "--gpu"], timeout=300).stdout)
        self.assertIsNone(none["retrieval"])
        self.assertEqual(set(none["gpu"]), {"cuda", "name", "totalMemoryMiB", "capability"})
        measure(conf_report_gpu=json.dumps(none["gpu"], separators=(",", ":")))
        bad = subprocess.run([PYTHON, str(PY_DIR / "conf_report.py"), "--matcher_conf", "no-such-matcher"],
                             capture_output=True, text=True, timeout=300, shell=False)
        self.assertEqual(bad.returncode, 2)
        self.assertIn("matcher", bad.stderr)


# ---------------------------------------------------------------- a built map, served


class BuildAndLocalizeTest(unittest.TestCase):
    rev = "patchtest1"
    flipped_image_id = 109  # stored with w < 0 in the prior

    @classmethod
    def setUpClass(cls):
        # HLOC's feature and match loaders pass batches through /dev/shm. Docker's default 64 MiB
        # ends the matching stage with a bus error; upstream's compose file gives 4 GB.
        shm = os.statvfs("/dev/shm")
        shm_mib = shm.f_frsize * shm.f_blocks // 2**20
        assert shm_mib >= 1024, (f"/dev/shm is {shm_mib} MiB: run the container with --shm-size=4g "
                                 "(compose: shm_size), as upstream's compose file does")
        cls.tmp = Path(tempfile.mkdtemp(prefix="vps-patches-"))
        cls.maps = cls.tmp / "maps"
        # The layout server/build.mjs uses: the uploaded prior in input/prior, the keyframes in
        # input/images/<session>/, the text prior in input/
        rev_dir = cls.maps / cls.rev
        inputs = rev_dir / "input"
        cls.map_dir = rev_dir / "hlocMaps" / cls.rev
        cls.recon = cls.map_dir / "hloc_reconstruction"
        texs = textures()
        cls.prior_images = write_prior(inputs / "prior", inputs / "images", texs, flip_sign_of=cls.flipped_image_id)
        cls.queries = []
        for q in QUERY_VIEWS:
            R, t = pose(q["centre"], q["yaw"], q["pitch"])
            cam = CAMERAS[q["camera_id"]]
            ok, jpeg = cv2.imencode(".jpg", render(cam, R, t, texs), [cv2.IMWRITE_JPEG_QUALITY, 95])
            assert ok
            cls.queries.append({"camera": cam, "jpeg": jpeg.tobytes(), "centre": np.asarray(q["centre"], float),
                                "q_xyzw": Rotation.from_matrix(R.T).as_quat()})

        started = time.perf_counter()
        run([PY_DIR / "prior_to_text.py", "--input_dir", inputs / "prior", "--output_dir", inputs, "--image_dir", inputs / "images"])
        run([SCRIPTS_DIR / "hloc_generate_config.py", "--hloc_dir", HLOC_DIR, "--input_model_dir", inputs,
             "--output_dir", cls.recon, "--output_config_file", cls.map_dir / "config.yaml", *PROFILE,
             "--pairs_strategy", "from_poses", "--build_mode", "triangulate"])
        build = run([SCRIPTS_DIR / "hloc_build_map.py", "--config_file", cls.map_dir / "config.yaml"])
        cls.build_log = build.stdout
        measure(build_seconds=round(time.perf_counter() - started, 1), images=len(cls.prior_images))
        cls.built_files = sorted(p.name for p in cls.recon.iterdir())
        measure(build_outputs=",".join(cls.built_files))
        cls.built_model = read_model(str(cls.recon), ext=".bin")
        # Keep only what the service keeps, as MapLocalizer will find the map
        for p in cls.recon.iterdir():
            if p.name not in KEPT_FILES:
                shutil.rmtree(p) if p.is_dir() else p.unlink()
        write_transform(cls.map_dir)
        (rev_dir / "status.json").write_text(json.dumps({"status": "ok"}))
        shutil.rmtree(inputs)  # the keyframes and the prior are not kept either

        # MapLocalizer's own app, in process, reading this test's maps folder
        os.environ["UPLOADSDIR"] = str(cls.maps)
        os.environ["DEBUG"] = "False"
        os.environ["MAXLOADEDMAPS"] = "3"
        cls._cwd = os.getcwd()
        os.chdir(OPENVPS_DIR / "maplocalizer")
        if str(SERVER_DIR) not in sys.path:
            sys.path.insert(0, str(SERVER_DIR))
        import main as maplocalizer  # maplocalizer/server/main.py
        from fastapi.testclient import TestClient

        cls.ml = maplocalizer
        cls.client = TestClient(maplocalizer.app)
        assert maplocalizer.get_settings().uploadsDir == str(cls.maps)
        assert maplocalizer.get_settings().debug is False

        import torch

        cls.cuda = torch.cuda.is_available()
        if cls.cuda:
            torch.cuda.synchronize()
            free0, total = torch.cuda.mem_get_info()
            alloc0 = torch.cuda.memory_allocated()
        t0 = time.perf_counter()
        ok, err = maplocalizer.load_map_core(cls.rev)
        assert ok, err
        load_seconds = round(time.perf_counter() - t0, 1)
        if cls.cuda:
            torch.cuda.synchronize()
            free1, _ = torch.cuda.mem_get_info()
            measure(map_load_seconds=load_seconds,
                    gpu_one_map_device_mib=round((free0 - free1) / 2**20),
                    gpu_one_map_tensors_mib=round((torch.cuda.memory_allocated() - alloc0) / 2**20),
                    gpu_reserved_mib=round(torch.cuda.memory_reserved() / 2**20),
                    gpu_device_used_mib=round((total - free1) / 2**20), gpu_total_mib=round(total / 2**20))
        else:
            measure(map_load_seconds=load_seconds, cuda=False)

    @classmethod
    def tearDownClass(cls):
        try:
            for map_id in list(getattr(cls, "ml", None).localizers if hasattr(cls, "ml") else []):
                cls.ml._unload_map(map_id)
        finally:
            if hasattr(cls, "_cwd"):
                os.chdir(cls._cwd)
            if KEEP:
                print(f"VPS_TEST_KEEP: {cls.tmp}", file=sys.stderr)
            else:
                shutil.rmtree(cls.tmp, ignore_errors=True)

    def localize(self, map_id, query):
        cam = query["camera"]
        body = {
            "type": "geopose", "id": "patch-test", "timestamp": 1764480000000,
            "sensors": [{"type": "camera", "id": "cam0"}],
            "sensorReadings": {"cameraReadings": [{
                "timestamp": 1764480000000, "sensorId": "cam0",
                "privacy": {"dataRetention": [], "dataAcceptableUse": [], "dataSanitizationApplied": [], "dataSanitizationRequested": []},
                "sequenceNumber": 0, "imageFormat": "JPG", "size": [cam.width, cam.height],
                "imageBytes": base64.b64encode(query["jpeg"]).decode("ascii"),
                "imageOrientation": {"mirrored": False, "rotation": 0},
                "params": {"model": cam.model, "modelParams": [float(p) for p in cam.params]},
            }]},
        }
        return self.client.post("/localize/geopose", json=body, headers={"Accept": ACCEPT, "X-OpenVPS-Map-Id": map_id})

    # -- triangulate-from-prior

    def test_triangulate_keeps_the_prior_cameras_and_poses(self):
        self.assertIn("Kept the prior's 2 cameras and 18 image poses.", self.build_log)
        # retrieval-consistent writes the global features after the model, so stages run in the ticket's order
        self.assertLess(self.build_log.index("Kept the prior's"), self.build_log.index("Extracting global features"))
        cameras, images, points3D = self.built_model
        self.assertEqual(sorted(cameras), sorted(CAMERAS))
        for camera_id, cam in CAMERAS.items():
            out = cameras[camera_id]
            self.assertEqual((out.model, out.width, out.height), (cam.model, cam.width, cam.height))
            self.assertTrue(np.array_equal(out.params, cam.params), f"camera {camera_id} params changed")
        self.assertEqual(sorted(images), sorted(self.prior_images))
        worst = 0.0
        for image_id, img in self.prior_images.items():
            out = images[image_id]
            self.assertEqual((out.name, out.camera_id), (img.name, img.camera_id))
            worst = max(worst, pose_differs(out, img))
        self.assertLessEqual(worst, 1e-9)
        flipped = images[self.flipped_image_id].qvec
        measure(worst_pose_difference=f"{worst:.3g}", points3D=len(points3D),
                quaternion_sign_kept=bool(np.array_equal(flipped, self.prior_images[self.flipped_image_id].qvec)))
        self.assertGreater(len(points3D), 500)

    def test_the_kept_files_load_without_rigs_and_frames(self):
        import pycolmap

        self.assertTrue(KEPT_FILES <= set(self.built_files), self.built_files)
        rec = pycolmap.Reconstruction(str(self.recon))  # only the kept files are left
        self.assertEqual(rec.num_reg_images() if hasattr(rec, "num_reg_images") else len(rec.images), 18)
        self.assertEqual(sorted(c for c in rec.cameras), sorted(CAMERAS))

    # -- retrieval-consistent

    def test_build_writes_global_features_with_pairs_from_poses(self):
        import h5py

        with h5py.File(self.recon / "global_features.h5", "r") as fd:
            for img in self.prior_images.values():
                self.assertIn("global_descriptor", fd[img.name])
        self.assertIsNotNone(self.ml.localizers[self.rev].retrieval_conf)

    def test_a_map_without_global_features_loads_with_retrieval_off(self):
        rev2 = "patchtest2-noglobal"
        dst = self.copy_map(rev2, drop=("global_features.h5",))
        try:
            r = self.localize(rev2, self.queries[0])
            self.assertEqual(r.status_code, 200, r.text[:500])
            self.assertEqual(len(r.json()["poses"]), 1)
            loc = self.ml.localizers[rev2]
            self.assertIsNone(loc.retrieval_conf)
            self.assertFalse(hasattr(loc, "global_feature_extractor"))
        finally:
            self.ml._unload_map(rev2)
            shutil.rmtree(dst, ignore_errors=True)

    # -- GPU memory of resident maps (ticket 0001's risk: three maps on a 12 GiB GPU)

    def copy_map(self, rev2, drop=()):
        src, dst = self.maps / self.rev, self.maps / rev2
        shutil.copytree(src, dst)
        (dst / "hlocMaps" / self.rev).rename(dst / "hlocMaps" / rev2)
        map2 = dst / "hlocMaps" / rev2
        config = yaml.safe_load((map2 / "config.yaml").read_text())
        config["hloc_reconstruction"]["reconstruction_path"] = str(map2 / "hloc_reconstruction")
        (map2 / "config.yaml").write_text(yaml.dump(config))
        for name in drop:
            (map2 / "hloc_reconstruction" / name).unlink()
        return dst

    def test_three_resident_maps(self):
        import torch

        copies = ["patchtest-copy2", "patchtest-copy3"]
        folders = [self.copy_map(rev2) for rev2 in copies]
        try:
            self.assertEqual(self.localize(self.rev, self.queries[0]).status_code, 200)
            for rev2 in copies:
                r = self.localize(rev2, self.queries[1])
                self.assertEqual(r.status_code, 200, r.text[:500])
            self.assertEqual(sorted(self.ml.localizers), sorted([self.rev, *copies]))
            if self.cuda:
                torch.cuda.synchronize()
                free, total = torch.cuda.mem_get_info()
                measure(gpu_three_maps_device_used_mib=round((total - free) / 2**20),
                        gpu_three_maps_tensors_mib=round(torch.cuda.memory_allocated() / 2**20),
                        gpu_three_maps_reserved_mib=round(torch.cuda.memory_reserved() / 2**20),
                        gpu_peak_tensors_mib=round(torch.cuda.max_memory_allocated() / 2**20))
        finally:
            for rev2, folder in zip(copies, folders):
                self.ml._unload_map(rev2)
                shutil.rmtree(folder, ignore_errors=True)

    # -- inliers

    def test_quality_once_per_pose(self):
        for i, query in enumerate(self.queries):
            with self.subTest(query=i, model=query["camera"].model):
                started = time.perf_counter()
                r = self.localize(self.rev, query)
                elapsed = time.perf_counter() - started
                self.assertEqual(r.status_code, 200, r.text[:500])
                body = r.json()
                self.assertGreaterEqual(len(body["poses"]), 1)
                self.assertEqual(len(body["quality"]), len(body["poses"]))
                for q in body["quality"]:
                    self.assertEqual(set(q), {"inliers", "reprojectionErrorPx", "matches"})
                    self.assertIsInstance(q["inliers"], int)
                    self.assertGreaterEqual(q["inliers"], 20)
                    self.assertGreaterEqual(q["matches"], q["inliers"])
                    self.assertTrue(0.0 <= q["reprojectionErrorPx"] < 12.0, q)
                t = body["poses"][0]["pose"]["t"]
                q_xyzw = body["poses"][0]["pose"]["q"]
                position_error = float(np.linalg.norm(np.array([t["x"], t["y"], t["z"]]) - query["centre"]))
                angle_error = quat_angle_deg([q_xyzw[k] for k in "xyzw"], query["q_xyzw"])
                measure(query=i, seconds=round(elapsed, 2), inliers=body["quality"][0]["inliers"],
                        matches=body["quality"][0]["matches"],
                        reprojection_rms_px=round(body["quality"][0]["reprojectionErrorPx"], 3),
                        position_error_m=round(position_error, 4), angle_error_deg=round(angle_error, 3))
                self.assertLess(position_error, 0.05)
                self.assertLess(angle_error, 1.0)

    # -- no-anchor-no-geopose

    def test_an_answer_without_an_anchor_has_a_null_geopose(self):
        write_transform(self.map_dir)
        r = self.localize(self.rev, self.queries[0])
        self.assertEqual(r.status_code, 200, r.text[:500])
        body = r.json()
        self.assertIn("geopose", body)
        self.assertIsNone(body["geopose"])
        self.assertEqual(body["geoposes"], [])
        self.assertEqual(len(body["poses"]), 1)

    # -- reload-on-transform-change

    def test_a_changed_transform_reloads(self):
        write_transform(self.map_dir)
        self.assertIsNone(self.localize(self.rev, self.queries[0]).json()["geopose"])
        try:
            write_transform(self.map_dir, anchor=(47.3769, 8.5417, 408.0))
            body = self.localize(self.rev, self.queries[0]).json()
            self.assertIsNotNone(body["geopose"], "the anchor added on disk was not read")
            self.assertEqual(len(body["geoposes"]), 1)
            self.assertAlmostEqual(body["geopose"]["position"]["lat"], 47.3769, places=3)
            self.assertAlmostEqual(body["geopose"]["position"]["lon"], 8.5417, places=3)
        finally:
            write_transform(self.map_dir)
        body = self.localize(self.rev, self.queries[0]).json()
        self.assertIsNone(body["geopose"], "the anchor removed on disk was not read")
        self.assertEqual(body["geoposes"], [])


if __name__ == "__main__":
    unittest.main()
