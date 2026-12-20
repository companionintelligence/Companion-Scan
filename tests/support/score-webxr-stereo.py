"""Score an offline simulated WebXR triplet. The solver never receives reference depth."""
import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import webxr_stereo as stereo


def score(d, truth):
    valid = np.isfinite(truth) & (truth > 0)
    support = valid & (d > 0)
    error = np.abs(d[support] - truth[support])
    stereo.require(error.size, 'No pixels with reference depth')
    return dict(points=int((d > 0).sum()), scored=len(error), coverage=len(error)/int(valid.sum()),
                medianCm=100*float(np.median(error)), p90Cm=100*float(np.percentile(error, 90)),
                over10cm=int((error > .1).sum()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    rows, images = stereo.load(args.fixture/'session', [60, 72, 84])
    points, rgb, depth, pair = stereo.fuse(rows, images)
    cloud = stereo.glb(points, rgb)
    truth = np.frombuffer(stereo.read(args.fixture/'reference.f32'), dtype='<f4').reshape(depth.shape)
    result = dict(pair=score(pair, truth), consensus=score(depth, truth))
    args.output.mkdir()
    (args.output/'cloud.glb').write_bytes(cloud)
    (args.output/'score.json').write_text(json.dumps(result, indent=2) + '\n')
    # A common 0–6 m scale. Black is missing. Never inpaint unsupported depth.
    for name, d in [('pair', pair), ('consensus', depth), ('reference', truth)]:
        heat = cv2.applyColorMap((255*np.clip(d/6, 0, 1)).astype('uint8'), cv2.COLORMAP_TURBO)
        heat[(d <= 0) | ~np.isfinite(d)] = 0
        stereo.require(cv2.imwrite(str(args.output/(name+'.png')), heat), 'Could not save depth preview')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
