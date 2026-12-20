"""Reproject marked Poly Haven rays and compare broad and focused detection on identical frames."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
# Degrees relative to the marked view. Last two cases isolate exposure at fixed pose.
VIEWS = [('level', 0, 0, 0), ('up', -18, 18, 0), ('down', 18, -18, 0),
         ('shadow', 0, 0, -1.5), ('bright', 0, 0, 1.5)]
WIDTH, HEIGHT, FOCAL = 960, 720, 480
CX, CY = (WIDTH-1)/2, (HEIGHT-1)/2


def project(x, y, yaw, pitch):
    """Marked pixel in the level camera to a pinhole view about the same optical center."""
    x, y = (x-CX)/FOCAL, (CY-y)/FOCAL
    a, b = math.radians(yaw), math.radians(pitch)
    z = x*math.sin(a) + math.cos(a)
    depth = y*math.sin(b) + z*math.cos(b)
    if depth <= 0:
        return None
    u = round(CX + FOCAL*(x*math.cos(a)-math.sin(a))/depth)
    v = round(CY - FOCAL*(y*math.cos(b)-z*math.sin(b))/depth)
    return [u, v] if 0 <= u < WIDTH and 0 <= v < HEIGHT else None


def frames(path, folder, scene):
    # Only use the EXR decoder for the pinned sources below. Expose in linear space.
    if hashlib.sha256(path.read_bytes()).hexdigest() != scene['sha256']:
        raise ValueError(f'Unexpected panorama revision: {path.name}')
    os.environ['OPENCV_IO_ENABLE_OPENEXR'] = '1'
    import cv2
    import numpy as np
    from PIL import Image
    image = cv2.imread(str(path), cv2.IMREAD_ANYDEPTH | cv2.IMREAD_COLOR)
    if image is None or image.shape != (2048, 4096, 3):
        raise ValueError(f'Expected a 4K EXR: {path.name}')
    np.clip(np.nan_to_num(image, copy=False), 0, 65000, out=image)
    exposure = .19 / max(float(np.median(cv2.cvtColor(image[::4, ::4], cv2.COLOR_BGR2GRAY))), 1e-5)
    x = (np.arange(WIDTH, dtype='float32')[None, :] - CX) / FOCAL
    y = (CY - np.arange(HEIGHT, dtype='float32')[:, None]) / FOCAL
    output = []
    for i, (case, dy, pitch, ev) in enumerate(VIEWS):
        yaw = (scene['yaw'] + dy) % 360
        a = math.radians(pitch)
        z = math.cos(a) - y*math.sin(a)
        alt = np.arctan2(y*math.cos(a)+math.sin(a), np.hypot(x, z))
        lon = np.arctan2(x, z) + math.radians(yaw)
        u = (.5 + lon/(2*math.pi))*image.shape[1] - .5
        v = (.5 - alt/math.pi)*image.shape[0] - .5
        linear = cv2.remap(image, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
        lum = cv2.cvtColor(linear, cv2.COLOR_BGR2GRAY)
        q = lum * exposure * 2**ev
        film = q*(2.51*q+.03)/(q*(2.43*q+.59)+.14)
        rgb = np.clip(linear[:, :, ::-1] * (.86*film/(lum+1e-8))[:, :, None] + .14*film[:, :, None], 0, 1)
        srgb = np.where(rgb < .0031308, 12.92*rgb, 1.055*rgb**(1/2.4)-.055)
        dest = folder / f'kf-{i:05d}.jpg'
        Image.fromarray((255*srgb+.5).astype('uint8')).save(dest, quality=95, subsampling=0)
        points = [dict(id=j, label=label, xy=p) for j, (label, px, py) in enumerate(scene['reference'])
                  if (p := project(px, py, dy, pitch)) is not None]
        output.append(dict(file=dest.name, case=case, yaw=yaw, pitch=pitch, ev=ev, points=points,
                           sha256=hashlib.sha256(dest.read_bytes()).hexdigest()))
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--worker-python', default=sys.executable)
    parser.add_argument('--device', default='auto')
    parser.add_argument('--scene', action='append')
    parser.add_argument('--prepare-only', action='store_true')
    args = parser.parse_args()
    manifest = json.loads((ROOT/'tests/fixtures/hdri-rehearsals.json').read_text())
    for name in args.scene or manifest:
        scene = manifest[name]
        folder = args.output / name
        folder.mkdir(exist_ok=True, parents=True)
        views = frames(args.source / (name+'_4k.exr'), folder, scene)
        (folder/'views.json').write_text(json.dumps(views, indent=2))
        if args.prepare_only:
            continue
        for mode in ['wide', 'focus']:
            out = folder/(mode+'.json')
            command = [args.worker_python, str(ROOT/'scripts/grounded_sam2_worker.py'), '--session-dir', str(folder),
                       '--engine', 'grounded-sam2', '--device', args.device, '--threshold', '0.30',
                       '--prompt', scene['prompt'], '--raw-masks', '--out', str(out)]
            if mode == 'focus':
                command += ['--focus='+label for label in scene['focus']]
            for frame in views:
                command.extend(['--frame', frame['file']])
            with (folder/(mode+'.log')).open('w') as log:
                subprocess.run(command, check=True, stdout=log, stderr=subprocess.STDOUT, timeout=600)
            data = json.loads(out.read_text())
            if [f['sha256'] for f in data['frames']] != [v['sha256'] for v in views]:
                raise ValueError(f'Mismatched inputs for {name}')
            print(name, mode, data['device'], sum(len(f['instances']) for f in data['frames']), flush=True)


if __name__ == '__main__':
    main()
