"""Render independent perspective views and project their masks to a common 90° camera."""
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2] / "public/simulation"
W, H = 960, 720
# Yaw, pitch and horizontal field of view in degrees.
VIEWS = [(0, 0, 90), (-16, 0, 80), (16, 0, 80), (0, 0, 106)] + [
    (yaw, pitch, 56) for pitch in (-13, 13) for yaw in (-23, 0, 23)
]
LABELS = json.loads(Path(__file__).with_name("labels.json").read_text())
cv2.setNumThreads(2)


def cameras():
    # Do not pass annotations or a Compass projection to any detector.
    keys = "name title yaw origin reachM model depthRevision frameSha256 source exrSha256 gridSha256 textureSha256"
    scenes = json.loads((ROOT / "environments.json").read_text())
    return [{k: s[k] for k in keys.split()} for s in scenes]


def rotation(yaw, pitch):
    h, p = np.radians([yaw, pitch])
    c, s, a, b = np.cos(h), np.sin(h), np.cos(p), np.sin(p)
    return np.array([[c, -s*b, s*a], [0, a, b], [-s, -c*b, c*a]])


def basis(view):
    h, p, fov = VIEWS[view]
    f = W / 2 / np.tan(np.radians(fov / 2))
    return rotation(h, p) @ np.array([[1/f, 0, (.5-W/2)/f], [0, -1/f, (H/2-.5)/f], [0, 0, 1]])


def render(env, folder):
    image = cv2.imread(str(ROOT / (env["name"] + ".webp")))
    folder.mkdir(exist_ok=True, parents=True)
    y, x = np.mgrid[:H, :W].astype(np.float32)
    for i in range(len(VIEWS)):
        mat = (rotation(env["yaw"], 0) @ basis(i)).astype(np.float32)
        r, u, f = [a*x + b*y + c for a, b, c in mat]
        px = (.5 + np.arctan2(r, f)/(2*np.pi)) * image.shape[1] - .5
        py = (.5 - np.arctan2(u, np.hypot(r, f))/np.pi) * image.shape[0] - .5
        rgb = cv2.remap(image, px.astype("f"), py.astype("f"), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
        assert cv2.imwrite(str(folder / f"{i}.jpg"), rgb, [cv2.IMWRITE_JPEG_QUALITY, 85])


def projected(mask, view):
    if not view:
        return mask
    return cv2.warpPerspective(mask, np.linalg.inv(basis(0)) @ basis(view), (W, H), flags=cv2.INTER_NEAREST)


if __name__ == "__main__":
    import sys
    for camera in cameras():
        render(camera, Path(sys.argv[1]) / camera["name"])
        print(camera["name"], len(VIEWS))
