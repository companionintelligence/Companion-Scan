"""Offline Depth Anything V2 indoor pilot. Requires calibrated poses and cached weights.
Writes candidate camera-Z arrays for an experiment, never a trusted depth attachment.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import time

import numpy as np
from PIL import Image

MODEL = 'depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf'
REVISION = '8078d68a9c75a972131914f6afd0c1723be0da7f'


def load_predictor(device):
    import torch
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    config = dict(revision=REVISION, local_files_only=True, trust_remote_code=False)
    processor = AutoImageProcessor.from_pretrained(MODEL, **config)
    model = AutoModelForDepthEstimation.from_pretrained(
        MODEL, use_safetensors=True, **config).to(device).eval()
    if model.config.depth_estimation_type != 'metric':
        raise ValueError('Relative depth cannot substitute for camera Z')

    @torch.inference_mode()
    def predict(image):
        batch = processor(images=image, return_tensors='pt').to(device)
        depth = model(**batch).predicted_depth
        return torch.nn.functional.interpolate(
            depth.unsqueeze(1), size=(image.height, image.width),
            mode='bicubic', align_corners=False)[0, 0].cpu().numpy()
    return predict


def depth_candidate(row, raw, predict):
    intr = row['intrinsics']
    with Image.open(io.BytesIO(raw)) as im:
        if (im.format != 'JPEG' or im.width * im.height > 8_000_000
                or im.size != (intr['width'], intr['height']) or im.getexif().get(274, 1) != 1):
            raise ValueError('Expected a calibrated, upright JPEG')
        depth = np.asarray(predict(im.convert('RGB')), dtype='<f4')
        if depth.shape != (im.height, im.width):
            raise ValueError('Depth must match the calibrated image')
    valid = np.isfinite(depth) & (depth > 0) & (depth <= 20)
    if not valid.any():
        raise ValueError('No usable predictions')
    return np.where(valid, depth, np.float32(0))


def infer(session, out, predict, step=1, offset=0, device='cpu'):
    if not 0 <= offset < step or not (1 <= step <= 1000):
        raise ValueError('Invalid frame selection')
    manifest = session / 'keyframes.jsonl'
    if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size > 32 << 20:
        raise ValueError('Missing or oversized keyframe manifest')
    frames = [json.loads(line) for line in manifest.read_bytes().splitlines() if line.strip()]
    chosen = frames[offset::step]
    if not 1 <= len(chosen) <= 120:
        raise ValueError('Select 1 to 120 frames')
    out.mkdir(parents=True, exist_ok=False)
    results = []
    for row in chosen:
        index = row['index']
        if type(index) is not int or not 0 <= index < 2**53 or row['file'] != f'kf-{index:05d}.jpg':
            raise ValueError('Expected an indexed keyframe')
        path = session / row['file']
        if not path.is_file() or path.is_symlink() or path.stat().st_size > 16 << 20:
            raise ValueError('Missing or oversized local photo')
        raw = path.read_bytes()
        start = time.perf_counter()
        depth = depth_candidate(row, raw, predict)
        ms = round(1000 * (time.perf_counter() - start), 2)
        with (out / (path.stem + '.f32')).open('xb') as f:
            f.write(depth.tobytes())
        results.append(dict(file=path.name, imageSha256=hashlib.sha256(raw).hexdigest(),
                            depthSha256=hashlib.sha256(depth.tobytes()).hexdigest(),
                            elapsedMs=ms, valid=int(np.count_nonzero(depth))))
    data = dict(schemaVersion=1, model=MODEL, revision=REVISION, device=device, experimental=True,
                encoding='little-endian float32 camera-Z in predicted metres, zero invalid',
                frames=results)
    (out / 'predictions.json').write_text(json.dumps(data, indent=2))
    return data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('session', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--device', choices=['cpu', 'mps', 'cuda'], default='cpu')
    parser.add_argument('--step', type=int, default=1)
    parser.add_argument('--offset', type=int, default=0)
    args = parser.parse_args()
    print(json.dumps(infer(args.session, args.output, load_predictor(args.device),
                           args.step, args.offset, args.device)))
