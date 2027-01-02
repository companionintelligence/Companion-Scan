"""Bounded, PLY-bound directional colour for distant features.

The atlas uses OpenGL right/up/back axes and edge-based pixel coordinates.
Only directions with observed colour contribute. It adds no geometry or depth.
"""
import base64
from dataclasses import dataclass
import hashlib
import re
import struct

import numpy as np


SCHEMA = 'companion.directional-rgb.v1'
FIELDS = {'schema', 'width', 'height', 'fx', 'fy', 'cx', 'cy', 'axes', 'rgba', 'sha256'}
MAX_EDGE = 512
MAX_TEXELS = 45_000


@dataclass(frozen=True, eq=False)
class Background:
    axes: np.ndarray
    rgba: np.ndarray
    fx: float
    fy: float
    cx: float
    cy: float

    @property
    def width(self):
        return self.rgba.shape[1]

    @property
    def height(self):
        return self.rgba.shape[0]


def _require(ok):
    if not ok:
        raise ValueError('Invalid directional background or camera.')


def _dimensions(width, height):
    _require(all(type(n) is int and 1 <= n <= MAX_EDGE for n in (width, height)))


def _matrix(data):
    a = np.asarray(data)
    _require(a.shape == (3, 3) and a.dtype.kind in 'fiu' and
             np.isfinite(a).all() and a.min() >= -1.e8 and a.max() <= 1.e8)
    return a.astype(float, copy=False)


def _rotation(data):
    a = _matrix(data)
    _require(np.max(np.abs(a @ a.T - np.eye(3))) < 1.e-5 and
             abs(np.linalg.det(a) - 1) < 1.e-5)
    return a


def _digest(ply_sha256, bg):
    _require(type(ply_sha256) is str and re.fullmatch('[0-9a-f]{64}', ply_sha256))
    _require(1 <= bg.fx <= 8192 and 1 <= bg.fy <= 8192 and
             0 <= bg.cx <= bg.width and 0 <= bg.cy <= bg.height)
    alpha = bg.rgba[..., 3]
    _require(np.any(alpha == 255) and np.all((alpha == 0) | (alpha == 255)) and
             not np.any(bg.rgba[alpha == 0, :3]))
    # Keep the wire digest independent of JSON number formatting and key order.
    header = struct.pack('<II13d', bg.width, bg.height, bg.fx, bg.fy, bg.cx, bg.cy,
                         *bg.axes.ravel())
    return hashlib.sha256(bytes.fromhex(ply_sha256) + header + bg.rgba.tobytes()).hexdigest()


def encode(ply_sha256: str, axes: np.ndarray, rgba: np.ndarray, fx, fy, cx, cy) -> dict:
    """Bind the camera and RGBA8 texels to this specific PLY."""
    _require(isinstance(rgba, np.ndarray) and rgba.ndim == 3 and
             rgba.shape[2] == 4 and rgba.dtype == np.uint8)
    height, width, _ = rgba.shape
    _dimensions(width, height)
    _require(width*height <= MAX_TEXELS and isinstance(axes, np.ndarray))
    lens = (fx, fy, cx, cy)
    _require(all((type(n) in (int, float) or isinstance(n, (np.integer, np.floating)))
                 and 0 <= n <= 8192 for n in lens))
    # Normalize negative zero before hashing. JSON round trips can drop its sign.
    bg = Background(_rotation(axes) + 0., rgba, *(float(n) + 0. for n in lens))
    digest = _digest(ply_sha256, bg)
    return dict(schema=SCHEMA, width=width, height=height, fx=bg.fx, fy=bg.fy,
                cx=bg.cx, cy=bg.cy, axes=bg.axes.tolist(),
                rgba=base64.b64encode(rgba.tobytes()).decode('ascii'), sha256=digest)


def decode(ply_sha256: str, doc: dict) -> Background:
    """Reject malformed or mismatched metadata before using any colour."""
    _require(type(doc) is dict and doc.keys() == FIELDS and
             type(doc['schema']) is str and doc['schema'] == SCHEMA)
    w, h = doc['width'], doc['height']
    _dimensions(w, h)
    _require(w*h <= MAX_TEXELS)
    axes = doc['axes']
    _require(type(axes) is list and len(axes) == 3 and
             all(type(row) is list and len(row) == 3 and
                 all(type(x) in (int, float) and -2 <= x <= 2 for x in row) for row in axes))
    lens = [doc[k] for k in ('fx', 'fy', 'cx', 'cy')]
    _require(all(type(n) in (int, float) and 0 <= n <= 8192 for n in lens))
    text = doc['rgba']
    _require(type(text) is str and len(text) == 4*((4*w*h+2)//3))
    raw = base64.b64decode(text, validate=True)
    _require(len(raw) == 4*w*h and base64.b64encode(raw).decode('ascii') == text)
    rgba = np.frombuffer(raw, np.uint8).reshape(h, w, 4)
    rotation = _rotation(axes)
    rotation.setflags(write=False)
    bg = Background(rotation, rgba, *map(float, lens))
    _require(type(doc['sha256']) is str and doc['sha256'] == _digest(ply_sha256, bg))
    return bg


def _neighbours(coord, size):
    # Bilinear sampling clamps to the edge only inside the observed field.
    pos = np.clip(coord - .5, 0, size - 1)
    left = pos.astype(np.intp)
    return left, np.minimum(left + 1, size - 1), (pos - left)[:, None]


def sample(background: Background, K, R, width, height) -> np.ndarray:
    """Render linear interpolation of stored RGB on black, in [0, 1].

    OpenCV pixel centres are integers. Map each camera ray to the atlas
    through world space, ignoring translation even between the eyes in XR.
    """
    _require(isinstance(background, Background))
    _dimensions(width, height)
    K, R = _matrix(K), _rotation(R)
    _require(np.allclose(K[2], [0, 0, 1]) and K[0, 1] == K[1, 0] == 0 and
             min(K[0, 0], K[1, 1]) > 0)
    y, x = np.indices((height, width), dtype=float)
    with np.errstate(over='ignore', divide='ignore', invalid='ignore'):
        x = (x - K[0, 2]) / K[0, 0]
        y = (y - K[1, 2]) / K[1, 1]
        rays = np.stack((x, y, np.ones_like(x)), axis=-1) @ (R @ background.axes)
        right, up, back = np.moveaxis(rays, -1, 0)
        u = background.cx + background.fx * right / -back
        v = background.cy - background.fy * up / -back
    valid = ((back < 0) & (u >= 0) & (u < background.width) &
             (v >= 0) & (v < background.height))
    x0, x1, wx = _neighbours(u[valid], background.width)
    y0, y1, wy = _neighbours(v[valid], background.height)
    # Binary alpha and black transparent texels make the stored RGB premultiplied.
    rgb = background.rgba[..., :3] / 255.
    top = (1 - wx)*rgb[y0, x0] + wx*rgb[y0, x1]
    bottom = (1 - wx)*rgb[y1, x0] + wx*rgb[y1, x1]
    result = np.zeros((height, width, 3))
    result[valid] = (1 - wy)*top + wy*bottom
    return result
