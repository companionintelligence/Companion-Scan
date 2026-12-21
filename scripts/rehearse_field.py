"""Offline panorama and temporal walkthrough. Keep pixels and raw masks out of the checkout."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path

from rehearse_hdri import ROOT, WIDTH, HEIGHT, CX, CY, FOCAL, frames

DECK = ROOT / 'tests/fixtures/field-rehearsals.json'
PROGRESS = (.05, .25, .50, .75, .95)


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for block in iter(lambda: file.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def write_result(path, data):
    # An interim review can read completed pairs while the next one runs.
    tmp = path.with_suffix('.partial')
    tmp.write_text(json.dumps(data, allow_nan=False))
    tmp.replace(path)


def video(path, folder, scene):
    """Sample by decoded frame index. No reprojection of annotations across time."""
    import cv2
    import numpy as np
    from PIL import Image
    if sha(path) != scene['sha256']:
        raise ValueError(f'Unexpected clip revision: {path.name}')
    cap = cv2.VideoCapture(str(path))
    output = []
    try:
        total, fps = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)), cap.get(cv2.CAP_PROP_FPS)
        if total < 10 or not math.isfinite(fps) or fps <= 0:
            raise ValueError('Expected a constant-rate panorama clip')
        x = (np.arange(WIDTH, dtype='float32')[None, :] - CX) / FOCAL
        y = (CY - np.arange(HEIGHT, dtype='float32')[:, None]) / FOCAL
        alt = np.arctan2(y, np.hypot(x, 1))
        lon = np.arctan(x) + math.radians(scene['yaw'])
        u = np.broadcast_to((.5 + lon/(2*math.pi))*1920 - .5, alt.shape).copy()
        v = (.5 - alt/math.pi)*960 - .5
        # Sequential grab avoids decoder-specific seeks near keyframes.
        cursor = 0
        for i, share in enumerate(PROGRESS):
            index = round((total - 1) * share)
            if index != scene['indices'][i]:
                raise ValueError('Video timing differs from the reviewed reference frames')
            while cursor <= index:
                if not cap.grab():
                    raise ValueError(f'Truncated clip at {cursor}')
                cursor += 1
            ok, image = cap.retrieve()
            if not ok or image.shape != (960, 1920, 3):
                raise ValueError(f'Expected a 2:1 1920 × 960 frame: {path.name}')
            view = cv2.remap(image, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
            dest = folder / f'kf-{i:05d}.jpg'
            Image.fromarray(view[:, :, ::-1]).save(dest, quality=95, subsampling=0)
            output.append(dict(file=dest.name, case=f't{int(share*100):02d}', yaw=scene['yaw'], pitch=0,
                               ev=0, index=index, seconds=round(index/fps, 3), sha256=sha(dest)))
    finally:
        cap.release()
    return output


def prepare(source, output, deck):
    import cv2
    cv2.setNumThreads(2)
    for name, scene in deck.items():
        path = source / scene['file']
        folder = output / name
        folder.mkdir(parents=True, exist_ok=True)
        render = video if path.suffix == '.mp4' else frames
        views = render(path, folder, scene)
        for v in views:
            v.pop('points', None)  # Score separately, never tell the model which pixels to find.
        write_result(folder/'views.json', views)
        print(name, len(views), flush=True)


def detect(output, deck, requested):
    """Reuse a single worker for the sweep, with a fresh proposal pass for each view."""
    import torch
    import grounded_sam2_worker as worker
    from _torch_device import resolve_mask_device
    from transformers import Sam2Model, Sam2Processor

    device = resolve_mask_device(torch, requested).device
    dino_path, sam_path = worker.checkpoints()
    detector = worker.KeyframeDetector(dino_path, device, whole_phrases=True)
    if detector.device != device:
        raise RuntimeError('Detector lost its requested device')
    processor = Sam2Processor.from_pretrained(sam_path)
    model, loaded = Sam2Model.from_pretrained(sam_path, output_loading_info=True)
    if any(loaded[k] for k in ('missing_keys', 'mismatched_keys', 'error_msgs')):
        raise RuntimeError('Incomplete SAM 2 image weights')
    model.to(device).eval()
    for name, scene in deck.items():
        folder = output / name
        labels = worker.parse_labels(scene['prompt'])
        views = json.loads((folder/'views.json').read_text())
        for mode, focus in [('wide', []), ('focus', scene['focus'])]:
            def run(raw):
                return worker.grounded(raw, labels, .30, detector, processor, model, device, focus=focus)
            results = []
            for view in views:
                result = worker.segment(folder / view['file'], run, None)
                if result['sha256'] != view['sha256']:
                    raise ValueError('Input changed during inference')
                results.append(result)
            data = dict(device=device, labels=labels, threshold=.30, focus=focus,
                        models=worker.REVISIONS, frames=results)
            write_result(folder/f'{mode}.json', data)
            print(name, mode, device, len(results), sum(r['elapsedMs'] for r in results), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--device', default='auto')
    parser.add_argument('--scene', action='append')
    parser.add_argument('--prepare-only', action='store_true')
    os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', OPENCV_IO_ENABLE_OPENEXR='1')
    os.environ.setdefault('PYTORCH_ENABLE_MPS_FALLBACK', '1')
    args = parser.parse_args()
    deck = json.loads(DECK.read_text())
    if args.scene:
        deck = {key: deck[key] for key in args.scene}
    if ROOT in args.output.resolve().parents or ROOT == args.output.resolve():
        parser.error('Select an output outside the repository')
    prepare(args.source, args.output, deck)
    if not args.prepare_only:
        detect(args.output, deck, args.device)


if __name__ == '__main__':
    main()
