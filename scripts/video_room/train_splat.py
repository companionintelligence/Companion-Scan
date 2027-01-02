"""Train and check a private room with Brush 0.3.0 on this machine."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile

import cv2
import numpy as np

from . import distant, outliers, panes, scenery, worker
from .splat_input import prepare_splat, read_seed
from .splat_score import score


STEPS = 30_000
MAX_SPLATS = 300_000
DEGREE = 3
VERSION = 'brush-cli 0.3.0'
ENTRY = re.compile(r'walk-[1-9][0-9]{0,15}/room-[1-9][0-9]{0,15}-epoch-[0-9]{1,16}/'
                   r'(?:poses\.json|part-[1-9][0-9]*/frame-[0-9]{6,16}\.jpg)')
ERRORS = (*worker.ERRORS, RuntimeError, cv2.error, np.linalg.LinAlgError, ArithmeticError,
          zipfile.BadZipFile, subprocess.SubprocessError)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def unpack(source, scratch):
    """Only accept the stored files produced by Scan. Never extract supplied paths blindly."""
    if source.is_dir():
        return source
    check(source.is_file() and source.stat().st_size <= 72*worker.MB, 'Use one Scan phone ZIP at a time.')
    result = scratch/'walk'
    result.mkdir(mode=0o700)
    remaining = 68*worker.MB
    with zipfile.ZipFile(source) as archive:
        check(0 < len(archive.filelist) <= 11024, 'Unexpected archive size.')
        for item in archive.infolist():
            name = item.orig_filename
            check(len(name) < 150 and ENTRY.fullmatch(name) and name == item.filename and
                  stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG) and
                  item.compress_type == zipfile.ZIP_STORED and not item.flag_bits & 1 and
                  0 < item.file_size == item.compress_size <= min(32*worker.MB, remaining),
                  'Use the original Scan ZIP without repacking it.')
            remaining -= item.file_size
            path = result/name
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            worker.write(path, archive.read(item))
    return result


def brush_binary():
    """Select a locally installed executable. No shell, installer or remote trainer."""
    selected = os.environ.get('BRUSH_BIN')
    path = shutil.which(selected) if selected else shutil.which('brush_app') or shutil.which('brush-cli')
    check(path, 'Set BRUSH_BIN to your local Brush 0.3.0 executable.')
    path = Path(path).resolve()
    check(path.suffix.lower() not in ('.cmd', '.bat'), 'Choose the native Brush executable.')
    version = subprocess.run([str(path), '--version'], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, check=True, timeout=20)
    check(version.stdout.strip() == VERSION.encode(), 'Use Brush 0.3.0 for this pipeline.')
    return str(path)


def fit(binary, train, work, count, *, layered=False):
    """A fresh output directory prevents a trainer failure from reusing a previous model."""
    exports = work/'export'
    exports.mkdir(mode=0o700)
    command = [binary, str(train), '--total-steps', str(STEPS), '--max-splats', str(MAX_SPLATS),
               '--sh-degree', str(DEGREE), '--seed', '42', '--match-alpha-weight', '0.05' if layered else '0.01',
               '--export-every', str(STEPS),
               '--export-path', str(exports), '--export-name', 'room_{iter}.ply']
    # Keep the trainer's paths and progress output out of the public report.
    with (work/'brush.log').open('xb+') as log:
        subprocess.run(command, cwd=work, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                       env={**os.environ, 'RUST_LOG': 'brush_cli=info'}, timeout=4*3600, check=True)
        log.seek(0)
        output = log.read(2*worker.MB+1)
    loads = re.findall(rb'Loaded dataset with (\d+) training, (\d+) eval views', output)
    check(len(output) <= 2*worker.MB and loads and
          all(int(a) <= count and int(b) == 0 for a, b in loads) and int(loads[-1][0]) == count and
          output.count(b'Done training!') == 1, 'Brush did not confirm the expected training set.')
    name = f'room_{STEPS}.ply'
    check(worker.children(exports, 1) == {name}, 'Missing final Brush checkpoint.')
    model = exports/name
    check(worker.direct(model) and model.is_file() and 0 < model.stat().st_size <= 128*worker.MB,
          'Invalid or oversized Brush export.')
    return model


def angle_check(frames, opening=None):
    """Count training frusta covering each direction in a 90 degree square.

    Only rotation matters for directions at infinity. This diagnoses limited
    angular capture, never depth, visibility, parallax or headset readiness.
    """
    n = 96
    axis = (np.arange(n)+.5)*2/n-1
    x, y = np.meshgrid(axis, -axis)
    # OpenGL camera-to-world, +Y up and -Z ahead. Rows hold unit-plane rays.
    matrices = np.asarray([frame['transform_matrix'] for frame in frames], dtype=float)
    check(matrices.shape == (len(frames), 4, 4) and np.isfinite(matrices).all(),
          'Invalid training poses.')
    rotations = matrices[:, :3, :3]
    check(np.allclose(rotations.transpose(0, 2, 1) @ rotations, np.eye(3), atol=1.e-5)
          and np.all(np.linalg.det(rotations) > 0), 'Invalid training rotations.')
    index = len(frames)//2 if opening is None else opening
    world = np.stack((x, y, -np.ones_like(x)), axis=-1) @ rotations[index].T
    support = np.zeros(x.shape, dtype=int)
    for frame, rotation in zip(frames, rotations, strict=True):
        lens = [frame[k] for k in ('w', 'h', 'fl_x', 'fl_y', 'cx', 'cy')]
        check(np.isfinite(lens).all() and min(lens[:4]) > 0, 'Invalid training lens.')
        u, v, z = np.moveaxis(world @ rotation, -1, 0)
        depth = -z
        # Use pixel edges in the corrected images and avoid dividing by zero.
        col = frame['fl_x']*u + frame['cx']*depth
        row = -frame['fl_y']*v + frame['cy']*depth
        support += ((depth > 0) & (col >= 0) & (col < frame['w']*depth) &
                    (row >= 0) & (row < frame['h']*depth))
    covered = support >= 2
    third = n//3
    bands = dict(top=covered[:third], bottom=covered[-third:],
                 left=covered[:, :third], right=covered[:, -third:])
    return dict(fieldDegrees=90, samples=covered.size, minimumPhotos=2,
                supported=int(covered.sum()),
                thinBands=[name for name, band in bands.items() if band.mean() < .9])


def opening_view(frames):
    """Try a recorded central heading when a long side pass biases capture order."""
    middle = len(frames)//2
    current = angle_check(frames)
    if not current['thinBands']:
        return middle, current
    # Find the real training camera whose forward direction best spans the
    # extremes of the walk. The worst angle matters first, then typical overlap.
    axes = np.asarray([frame['transform_matrix'] for frame in frames])[:, :3, 2]
    similarity = axes @ axes.T
    worst = similarity.min(axis=1)
    median = np.median(similarity, axis=1)
    index = max(range(len(frames)), key=lambda i: (worst[i], median[i], -abs(i-middle)))
    if index != middle and worst[index] > 0:
        alternative = angle_check(frames, index)
        if (alternative['supported'] > current['supported'] and
                len(alternative['thinBands']) < len(current['thinBands'])):
            return index, alternative
    return middle, current


def camera(train, count):
    document = json.loads(worker.read(train/'transforms.json', worker.MB))
    frames = document['frames']
    check(8 <= count == len(frames) <= 96, 'Inconsistent training set.')
    index, angles = opening_view(frames)
    frame = frames[index]
    initial = dict(transform=frame['transform_matrix'], height=frame['h'],
                   fovX=math.degrees(2*math.atan(frame['w']/(2*frame['fl_x']))),
                   fovY=math.degrees(2*math.atan(frame['h']/(2*frame['fl_y']))))
    return initial, angles


def _extract_scenery(train, pane_file):
    from . import pane_picker
    try:
        document = json.loads(worker.read(worker.root(pane_file), 64*1024), object_pairs_hook=worker.unique)
    except (UnicodeError, ValueError, RecursionError) as error:
        raise ValueError('Invalid window selection file.') from error
    check(isinstance(document, dict) and document.get('calibration') == pane_picker.calibration(train),
          'Window selections do not match the current training photos and cameras.')
    frames = json.loads(worker.read(train/'transforms.json', worker.MB))['frames']
    polygons = panes.triangulate(frames, document)
    return distant.separate(train, frames, polygons, panes.masks)


def _pair(model, layer):
    """Mark layered PLYs before hashing, so a plain report cannot open one by mistake."""
    data = worker.read(model, 128*worker.MB)
    if layer is None:
        return worker.digest(data), None, None
    header = b'ply\nformat binary_little_endian 1.0\n'
    marker = b'comment companion.directional-rgb.v1\n'
    check(data.startswith(header) and len(data)+len(marker) <= 128*worker.MB and
          marker not in data[:8192], 'Unexpected training export.')
    data = header + marker + data[len(header):]
    model.write_bytes(data)
    digest = worker.digest(data)
    metadata = scenery.encode(digest, **layer)
    return digest, metadata, scenery.decode(digest, metadata)


def build(source, folder, target, binary, limit, *, pane_file=None, pick=False):
    """Expose the paired model and report together only after an independent render."""
    with TemporaryDirectory(prefix='.scan-train-', dir=target.parent) as tmp:
        work = Path(tmp)
        print('Solving cameras with ten views set aside…', flush=True)
        train, views, metrics = prepare_splat(source, folder, work, count=limit)
        if pick:
            from .pane_picker import write_picker
            write_picker(train, target)
            print('Private training preview saved. Open it locally to mark the glass.')
            return 0
        count = metrics['trainingFrames']
        initial, angles = camera(train, count)
        print(f'At least two training photos face {angles["supported"]} of {angles["samples"]} '
              'sampled directions in a 90-degree view. Visibility is unverified.', flush=True)
        if angles['thinBands']:
            print('VR may show gaps or streaks. Before the final ten photos, add overlapping '
                  'passes toward these edges (' + ', '.join(angles['thinBands']) + ').', flush=True)
        seed = read_seed(train)
        check(len(views) == 10 and len(seed) <= MAX_SPLATS, 'Invalid split or seed.')
        print(f'Training {STEPS} steps on {count} cameras. {metrics["registeredChecks"]}/10 checks placed.',
              flush=True)
        layer = _extract_scenery(train, pane_file) if pane_file else None
        model = fit(binary, train, work, count, layered=layer is not None)
        removed = outliers.filter_unsupported(model, train, seed) if layer is not None else 0
        if removed:
            print(f"Removed {removed} oversized splats without visible training support.", flush=True)
        digest, metadata, background = _pair(model, layer)
        print('Rendering the saved model at the withheld cameras…', flush=True)
        result = score(model, views, seed=seed, background=background)
        check(result['degree'] == DEGREE and result['count'] + removed <= MAX_SPLATS and
              result['attempted'] == 10 and result['registered'] == metrics['registeredChecks'],
              'The model or its checks were inconsistent.')
        report = dict(schema='companion.trained-room.v1', bytes=model.stat().st_size,
                      sha256=digest, trainingFrames=count,
                      iterations=STEPS, camera=initial, quality=result, trainer=VERSION, wideView=angles,
                      split='tail-10', measured=False, missingViews=metrics['failures'])
        if metadata is not None:
            report.update(schema='companion.trained-room.v2', scenery=metadata)
        encoded = worker.encode(report)
        check(len(encoded) <= 256*1024, 'The paired report exceeds the viewer limit.')
        output = work/'result'
        output.mkdir(mode=0o700)
        model.rename(output/'room.ply')
        worker.write(output/'quality.json', encoded)
        check(not target.exists() and worker.direct(target), 'Choose a new output folder.')
        output.rename(target)
    if result['passed']:
        print('Passed the ten-view appearance checks. Physical scale is unknown.')
        return 0
    print('Review only. Checks needing attention:', ', '.join(result['reasons']))
    if result['worst']:
        w = result['worst']
        print(f'Check {w["sample"]}, row {w["row"]+1}, column {w["col"]+1} in a 4 by 4 grid.')
    print('Make another slow side pass with overlapping views and steady light.')
    return 3


def run(args):
    source, target = worker.root(args.source), worker.root(args.output)
    check(target.parent.is_dir() and not target.exists() and source != target and
          source not in target.parents and target not in source.parents, 'Choose a new, separate output folder.')
    valid = (source.is_dir() or source.is_file()) if args.archive else (
        source.is_dir() if args.frames else source.is_file())
    check(valid,
          'Select a local clip, a folder with --frames or a Scan export with --archive.')
    pick = getattr(args, 'pick_panes', False)
    pane_file = getattr(args, 'panes', None)
    check(not pick or (not pane_file and target.suffix.lower() == '.html'),
          'Choose a new HTML file for the private pane picker.')
    options = dict(pick=pick, pane_file=pane_file) if pick or pane_file else {}
    binary = None if pick else brush_binary()
    if not args.archive:
        return build(source, args.frames, target, binary, args.max_frames, **options)
    with TemporaryDirectory(prefix='.scan-archive-', dir=target.parent) as tmp:
        stage = Path(tmp)
        jobs, _ = worker.inventory(unpack(source, stage), stage)
        if options:
            check(len(jobs) == 1, 'Window selections require one continuous room part.')
            return build(stage/next(iter(jobs)), True, target, binary, args.max_frames, **options)
        target.mkdir(mode=0o700)
        status = 0
        for index, job in enumerate(jobs, 1):
            print(f'{index}/{len(jobs)} {job}', flush=True)
            try:
                code = build(stage/job, True, target/job, binary, args.max_frames)
            except ERRORS as exc:
                failure(exc)
                code = 1
            if status != 1:
                status = code or status
    return status


def failure(exc):
    if isinstance(exc, subprocess.SubprocessError):
        print('Brush failed or timed out. Check the local GPU and Brush version.', file=sys.stderr)
    elif type(exc) is ValueError and len(str(exc)) < 200 and not any(c in str(exc) for c in '/\\\n'):
        print(str(exc), file=sys.stderr)
    else:
        print('Check the input, local solver and available space. No new model was accepted.', file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='One phone video, ordered photos or Scan export')
    parser.add_argument('output', type=Path, help='New private folder outside the input')
    kind = parser.add_mutually_exclusive_group()
    kind.add_argument('--archive', action='store_true', help='An original Whole home ZIP or its extracted folder')
    kind.add_argument('--frames', action='store_true', help='A single continuous sequence of JPEG or PNG images')
    glass = parser.add_mutually_exclusive_group()
    glass.add_argument('--pick-panes', action='store_true', help='Write a private HTML picker instead of training')
    glass.add_argument('--panes', type=Path, help='Use reviewed panes from the picker for this exact training set')
    parser.add_argument('--max-frames', type=int,
                        help='8 to 96 training views (default 96 for photos, 64 for video)')
    args = parser.parse_args()
    # Preserve extra side passes in phone walks. Leave the video sample
    # cadence unchanged and split off the return images before selection.
    if args.max_frames is None:
        args.max_frames = 96 if args.archive or args.frames else 64
    if not 8 <= args.max_frames <= 96:
        parser.error('Use 8 to 96 training views.')
    if os.name == 'posix':
        os.umask(0o077)
    try:
        return run(args)
    except ERRORS as exc:
        failure(exc)
        return 1


if __name__ == '__main__':
    sys.exit(main())
