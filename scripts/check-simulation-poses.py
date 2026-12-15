"""Recover one held-out translated view per panorama with Scan's CPU VPS."""
import base64
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

import vps_rgbd

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/simulation"
QUERIES = ROOT / "tests/fixtures/simulation"


def rays(x, y, yaw):
    local = np.stack(((x-480)/480, (360-y)/480, -np.ones_like(x)), axis=-1)
    local /= np.linalg.norm(local, axis=-1, keepdims=True)
    return local @ yaw.as_matrix().T


def uv(directions):
    x, y, z = np.moveaxis(directions, -1, 0)
    return np.stack((.5 + np.arctan2(x, -z)/(2*np.pi), .5 - np.arcsin(y)/np.pi), axis=-1)


def reference(name, yaw):
    # Use only the original viewpoint, with a 90° horizontal field of view.
    pano = cv2.imread(str(ASSETS / (name + ".webp")))
    h, w = pano.shape[:2]
    y, x = np.indices((720, 960), dtype=np.float32)
    pixels = uv(rays(x+.5, y+.5, yaw)) * [w, h] - .5
    image = cv2.remap(pano, pixels.astype("f"), None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    jpeg = cv2.imencode(".jpg", image)[1].tobytes()
    _, xy, desc = vps_rgbd.features(jpeg)
    directions = rays(xy[:, 0], xy[:, 1], yaw)
    grid = np.fromfile(ASSETS / (name + ".bin"), dtype="<u2", count=513*257).reshape(257, 513)
    # Avoid assigning a depth across an occlusion edge. Use only intact cells.
    cells = uv(directions) * [512, 256]
    col, row = np.clip(cells.astype(int), 0, [511, 255]).T
    flags = np.fromfile(ASSETS / (name + ".bin"), dtype="u1", offset=grid.nbytes)
    index = row * 512 + col
    keep = (flags[index//4] >> (2*(index % 4)) & 3) == 3
    metres = cv2.remap(grid, cells.astype("f")[:, None, :], None, cv2.INTER_LINEAR) / 2000
    points = directions * metres
    digest = hashlib.sha256(jpeg).hexdigest()
    return vps_rgbd.Reference([(desc[keep], points[keep])], {digest}, digest)


def check(env):
    name = env["name"]
    yaw = Rotation.from_euler("y", -env["yaw"], degrees=True)
    ref = reference(name, yaw)
    # A frozen, z-buffered render from the original higher resolution asset.
    # No capture pose or prior is supplied to localize().
    query = (QUERIES / (name + ".jpg")).read_bytes()
    result = vps_rgbd.localize({
        "image": {"base64": base64.b64encode(query).decode("ascii")},
        "intrinsics": dict(fx=435, fy=435, cx=400, cy=300, width=800, height=600),
    }, ref)
    if not result:
        raise ValueError(f"{name} failed to localize")
    # The query is frame 30/120 of the original walk, at t=0.25.
    target = yaw.apply([-1., 0., -.36]) * env["reachM"]
    rotation = yaw * Rotation.from_euler("y", 12., degrees=True)
    position = [result["position"][k] for k in "xyz"]
    attitude = Rotation.from_quat([result["rotation"][k] for k in "xyzw"])
    error = np.linalg.norm(position - target)
    angle = np.rad2deg((rotation.inv() * attitude).magnitude())
    print(f"{name}  {error*1000:.1f} mm  {angle:.3f}°  {result['inliers']} inliers", flush=True)
    if not (error < .05 and angle < .5 and result["inliers"] >= 20):
        raise ValueError(f"{name} outside 5 cm / 0.5 degree / 20 inlier limits")


if __name__ == "__main__":
    envs = json.loads((ASSETS / "environments.json").read_text())
    if len(envs) != 15 or {env["name"] for env in envs} != {p.stem for p in QUERIES.glob("*.jpg")}:
        raise ValueError("Expected one held-out image per environment")
    for scene in envs:
        check(scene)
