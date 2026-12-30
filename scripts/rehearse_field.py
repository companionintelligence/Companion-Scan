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


def recover(folder, data, detector, processor, model, embeddings):
    """Revisit only the frames from this one scene with the live worker's focus rules."""
    import cv2
    import grounded_sam2_worker as worker
    import mask_recovery

    threshold = data['threshold']
    worker._configure_registration(cv2, len(data['frames']))

    def detect(raw, file, query):
        return detector.compact_boxes(raw, list(query), threshold)

    def detail(raw, file, region):
        return mask_recovery.inspect_crop(raw, region, detector, threshold)

    def segment(raw, boxes):
        return worker.segment_boxes(raw, boxes, processor, model, data['device'], embeddings=embeddings)

    mask_recovery.revisit(data['frames'], lambda file: worker.read_frame(folder / file), detect, segment,
                          data['labels'], data['focus'], threshold, worker.MAX_INSTANCES, cv2=cv2,
                          detail=detail, encode=worker.encode_instance)
    data['focusRecovery'] = {'registeredPrompts': True}


def detect(output, deck, requested, *, recover_focus=False):
    """Reuse a single worker for the sweep, with a fresh proposal pass for each view."""
    import torch
    import grounded_sam2_worker as worker
    from _torch_device import resolve_mask_device

    device = resolve_mask_device(torch, requested).device
    dino_path, sam_path = worker.checkpoints()
    detector = worker.KeyframeDetector(dino_path, device, whole_phrases=True)
    if detector.device != device:
        raise RuntimeError('Detector lost its requested device')
    processor, model = worker.load_sam2_image(sam_path, device)
    for name, scene in deck.items():
        folder = output / name
        labels = worker.parse_labels(scene['prompt'])
        views = json.loads((folder/'views.json').read_text())
        modes = [('focus', scene['focus'])] if recover_focus else [('wide', []), ('focus', scene['focus'])]
        for mode, focus in modes:
            embeddings = worker.PhotoEmbeddings() if recover_focus else None

            def run(raw):
                return worker.grounded(raw, labels, .30, detector, processor, model, device, focus=focus,
                                       embeddings=embeddings)
            results = []
            for view in views:
                result = worker.segment(folder / view['file'], run, None)
                if result['sha256'] != view['sha256']:
                    raise ValueError('Input changed during inference')
                results.append(result)
            data = dict(device=device, labels=labels, threshold=.30, focus=focus,
                        models=worker.REVISIONS, frames=results)
            if recover_focus:
                write_result(folder/'initial.json', data)
                recover(folder, data, detector, processor, model, embeddings)
            write_result(folder/f'{mode}.json', data)
            print(name, mode, device, len(results), sum(r['elapsedMs'] for r in results), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--device', default='auto')
    parser.add_argument('--scene', action='append')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--prepare-only', action='store_true')
    mode.add_argument('--recover-focus', action='store_true',
                      help='Run only the focused sweep. Save initial.json before recovery and focus.json after.')
    os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', OPENCV_IO_ENABLE_OPENEXR='1')
    os.environ.setdefault('PYTORCH_ENABLE_MPS_FALLBACK', '1')
    args = parser.parse_args()
    deck = json.loads(DECK.read_text())
    if args.scene:
        deck = {key: deck[key] for key in args.scene}
    if ROOT in args.output.resolve().parents or ROOT == args.output.resolve():
        parser.error('Select an output outside the repository')
    if args.recover_focus and any((args.output / key / file).exists() for key in deck
                                  for file in ('initial.json', 'wide.json', 'focus.json')):
        parser.error('Use fresh scene folders for focused recovery')
    prepare(args.source, args.output, deck)
    if not args.prepare_only:
        detect(args.output, deck, args.device, recover_focus=args.recover_focus)


if __name__ == '__main__':
    main()
