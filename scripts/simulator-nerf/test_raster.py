"""CPU z-buffer and room coverage checks. Requires a local C++17 compiler and NumPy."""

import ctypes
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

import geometry_check as geometry


def test():
    root = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        dst = Path(tmp) / "raster.so"
        subprocess.run(
            ["c++", "-std=c++17", "-O2", "-shared", "-fPIC", str(root / "raster.cpp"), "-o", str(dst)],
            check=True,
        )
        fn = ctypes.CDLL(str(dst)).raster
        fn.restype = None

        def render(tris):
            v = np.ascontiguousarray(tris, dtype="f")
            z = np.full((9, 9), np.inf, dtype="f")
            fn(
                9,
                9,
                *[ctypes.c_float(v) for v in (4.0, 4.0, 4.5, 4.5)],
                len(v),
                ctypes.c_void_p(v.ctypes.data),
                ctypes.c_void_p(z.ctypes.data),
            )
            return z

        near = [[-4, -4, 2], [4, -4, 2], [0, 4, 2]]
        far = [[-8, -8, 4], [8, -8, 4], [0, 8, 4]]
        assert render([near, far])[4, 4] == 2
        assert render([far, near[::-1]])[4, 4] == 2
        assert np.isinf(render([[[x, y, -z] for x, y, z in near]])).all()
        assert np.isinf(render([[[0, 0, 2]] * 3])).all()
        clipped = render([[[-0.05, -0.1, -1.0], [0.4, -0.1, 1.0], [0, 0.6, 0.8]]])
        assert np.isfinite(clipped).any() and clipped.min() >= 0.07999
        # Plane z=3+x/4 checked against its analytic pinhole depth.
        ramp = render([[[-6, -4, 1.5], [6, -4, 4.5], [0, 6, 3]]])
        for x in (2, 3, 4, 5, 6):
            assert abs(float(ramp[4, x]) - 3 / (1 - 0.25 * (x - 4) / 4)) < 0.00001
        ref = dict(
            xz=[[0, 0], [1, 0], [1, 1], [0.5, 1], [0.5, 0.5], [0, 0.5]], elevationM=0.0, areaM2=0.75
        )
        pts = np.array(
            [
                [0.12, 0.099, 0.12],
                [0.121, 0.0, 0.13],
                [0.7, 0.0, 0.9],
                [0.2, 0.0, 0.8],
                [0.3, 0.101, 0.1],
                [-0.4, 0.0, 0.2],
            ]
        )
        info, _ = geometry.inspect_plane(pts, ref, 0.25)
        assert info["inside_cells"] == 12 and info["occupied_cells"] == 3
        assert info["cells_with_point_within_10cm_pct"] == 16.67
    print(
        json.dumps(
            dict(
                first_hit=True,
                backfaces=True,
                near_clip=True,
                behind_eye=True,
                degenerate=True,
                perspective_depth=True,
                concave_plane=True,
                duplicate_cells=True,
                threshold=True,
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Python assertions required")
    test()
