"""Prepare held-out RGB-only query pairs from the same TUM walk as eval-grounded-sam2.py."""
import argparse
import base64
import io
import json
from pathlib import Path
import tarfile
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation


def pose(position, rotation):
    return dict(position=dict(zip('xyz', position)), rotation=dict(zip('xyzw', rotation.as_quat())))


def prepare(archive, report, dest):
    times = [float(Path(row["rgb"]).stem) for row in json.loads(report.read_text())["timing"]]
    with tarfile.open(archive) as data:
        rgb = {float(Path(m.name).stem):m for m in data if '/rgb/' in m.name and m.name.endswith('.png')}
        gt = np.loadtxt(data.extractfile(next(m for m in data if m.name.endswith('/groundtruth.txt'))))
        requests = []
        for i,t in enumerate(times):
            frames, truth = [], []
            for delta in (.35,.65):
                stamp = min(rgb, key=lambda r:abs(t+delta-r))
                assert stamp not in times
                buf = io.BytesIO()
                Image.open(data.extractfile(rgb[stamp])).convert("RGB").save(buf, format='JPEG', quality=92)
                p = gt[np.argmin(abs(gt[:,0]-stamp))]
                basis = Rotation.from_euler('x', -90, degrees=True)
                pos = basis.apply(p[1:4])
                rot = basis * Rotation.from_quat(p[4:]) * Rotation.from_euler('x', 180, degrees=True)
                if not frames:
                    origin, first = pos, rot
                truth.append(pose(pos, rot))
                frames.append(dict(timestampMs=round(stamp*1000), devicePose=pose(first.inv().apply(pos-origin), first.inv()*rot),
                    intrinsics=dict(model='PINHOLE', width=640, height=480, fx=517.3, fy=516.5, cx=318.6, cy=255.3),
                    image=dict(mimeType='image/jpeg', base64=base64.b64encode(buf.getvalue()).decode())))
            requests.append(dict(truth=truth, query=dict(requestId='desk-'+str(i), epoch=0, frames=frames)))
    dest.write_text(json.dumps(requests))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('archive', type=Path)
    ap.add_argument('report', type=Path)
    ap.add_argument('output', type=Path)
    opts = ap.parse_args()
    prepare(opts.archive, opts.report, opts.output)
