"""Camera-space surface hints derived from candidate camera-Z depth.

The fourth byte is a geometric status, never a semantic class. No point is
created, moved, deleted or interpreted as measured depth by this module.
"""
import cv2
import numpy as np

FORMAT = "normal-edge-v1"
# Codes for the fourth byte. A gap is an unknown neighbour, distinct from
# observed depth on either side of a discontinuity.
NORMAL, EDGE, GAP, UNKNOWN = 0, 1, 2, 3


def surface_hints(depth, intrinsics):
    """RGB signed unit normal in OpenCV axes ×127, plus one unsigned status byte.

    Pixel centres use integer coordinates. Compute central differences between
    opposite 3D rays, orient toward the camera, and abstain near holes or jumps.
    Work in strips so a high-resolution JPEG doesn't require a full XYZ cloud.
    """
    z = np.asarray(depth, dtype=np.float32)
    k = np.asarray(intrinsics, dtype=np.float32)
    if (z.ndim != 2 or min(z.shape) < 3 or z.size > 8_000_000 or k.shape != (3, 3)
            or not np.isfinite(k).all() or min(k[0, 0], k[1, 1]) <= 0 or k[0, 1] or k[1, 0]
            or not np.array_equal(k[2], [0, 0, 1])):
        raise ValueError("Expected a bounded camera-Z grid and pinhole intrinsics")
    h, w = z.shape
    result = np.zeros((h, w, 4), np.int8)
    valid = np.isfinite(z) & (z > 0) & (z <= 20)
    z = np.where(valid, z, np.float32(0))
    result[:, :, 3] = np.where(valid, GAP, UNKNOWN)
    fx, fy = k[0, 0], k[1, 1]
    u = (np.arange(1, w-1, dtype=np.float32) - k[0, 2]) / fx

    for start in range(1, h-1, 96):
        end = min(h-1, start+96)
        strip = z[start-1:end+1]
        centre = strip[1:-1, 1:-1]
        left, right = strip[1:-1, :-2], strip[1:-1, 2:]
        top, bottom = strip[:-2, 1:-1], strip[2:, 1:-1]
        jump = np.maximum(np.float32(.025), centre * np.float32(.04))
        edge = np.zeros(centre.shape, bool)
        intact = centre > 0
        for adjacent in (left, right, top, bottom):
            edge |= (centre > 0) & (adjacent > 0) & (np.abs(centre - adjacent) > jump)
            intact &= adjacent > 0
        tile = result[start:end, 1:-1]
        tile[edge, 3] = EDGE
        v = (np.arange(start, end, dtype=np.float32)[:, None] - k[1, 2]) / fy
        # For p = z * [u,v,1], the row and column differences have
        # derivatives dz plus the pixel step divided by focal length.
        dzx, dzy = right - left, bottom - top
        dx = np.stack([u*dzx + (left+right)/fx, v*dzx, dzx], axis=-1)
        dy = np.stack([u*dzy, v*dzy + (top+bottom)/fy, dzy], axis=-1)
        normal = np.cross(dy, dx)
        length = np.linalg.norm(normal, axis=-1)
        support = intact & ~edge & np.isfinite(length) & (length > 1.e-12)
        tile[support, :3] = np.rint(127 * normal[support] / length[support, None]).astype(np.int8)
        tile[support, 3] = NORMAL

    # The inverse crop repeats some model pixels. A single-pixel derivative
    # can alias these steps into stripes. Inside a fully supported 7x7 patch,
    # fit a plane in inverse depth, which is affine in camera-ray coordinates.
    # Do not cross an unknown pixel or edge, or modify the depth itself.
    radius = 3
    ok = (result[:, :, 3] == NORMAL).astype(np.uint8)
    ok = cv2.erode(ok, np.ones((7, 7), np.uint8), borderType=cv2.BORDER_CONSTANT, borderValue=0)
    ramp = np.arange(-3, 4, dtype=np.float32) / 28
    mean = np.ones(7, dtype=np.float32) / 7
    x = (np.arange(w, dtype=np.float32) - k[0, 2]) / fx
    for start in range(radius, h-radius, 96):
        end = min(h-radius, start+96)
        mask = ok[start:end] > 0
        if not np.any(mask):
            continue
        y = (np.arange(start, end, dtype=np.float32)[:, None] - k[1, 2]) / fy
        d = z[start-radius:end+radius]
        inv = np.divide(1., d, out=np.zeros_like(d), where=d > 0)
        a = cv2.sepFilter2D(inv, -1, ramp, mean)[radius:-radius] * fx
        b = cv2.sepFilter2D(inv, -1, mean, ramp)[radius:-radius] * fy
        c = cv2.sepFilter2D(inv, -1, mean, mean)[radius:-radius] - a*x - b*y
        normal = -np.stack([a, b, c], axis=-1)
        length = np.linalg.norm(normal, axis=-1)
        mask &= np.isfinite(length) & (length > 1.e-12)
        result[start:end][mask, :3] = np.rint(127 * normal[mask] / length[mask, None]).astype(np.int8)

    counts = np.bincount(result[:, :, 3].ravel(), minlength=4)
    return result, dict(zip(("normals", "edges", "gaps", "unknown"), map(int, counts)))
