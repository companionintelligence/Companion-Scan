"""Bounded, local decoding for a single continuous shot or an ordered walk."""
from dataclasses import dataclass
import json
from pathlib import Path
import re
import subprocess

import cv2
import numpy as np


@dataclass
class Sample:
    path: Path
    index: int
    sharpness: float
    thumbnail: np.ndarray


@dataclass
class Walk:
    frames: list[Path]
    # (withheld observation, nearest training indices). Never pass these to SfM.
    checks: list[tuple[Path, list[int]]]
    stats: dict


def _run(args, timeout):
    try:
        return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL, timeout=timeout, check=True).stdout
    except FileNotFoundError as exc:
        raise ValueError('Install ffmpeg and ffprobe to decode a local video.') from exc
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise ValueError('Could not decode this file. Try a short, continuous MP4 clip.') from exc


def _video(source: Path, scratch: Path, count: int):
    if not source.is_file() or source.stat().st_size > 4 * 1024**3:
        raise ValueError('Choose a local video under 4 GiB.')
    with source.open('rb') as stream:
        header = stream.read(16)
    if header[4:8] == b'ftyp':
        fmt = 'mov'
    elif header[:4] == b'\x1aE\xdf\xa3':
        fmt = 'matroska'
    else:
        raise ValueError('Expected an MP4, MOV or WebM container, not a playlist or stream.')
    # Force the demuxer, keep network protocols off and never enable data references.
    inputs = ['-v', 'error', '-protocol_whitelist', 'file', '-f', fmt, '-i', str(source)]
    raw = _run(['ffprobe', *inputs, '-select_streams', 'V:0', '-of', 'json',
                '-show_entries', 'format=duration:stream=width,height,duration'], 25)
    try:
        meta = json.loads(raw)
        video = meta['streams'][0]
        duration = float(video.get('duration') or meta['format']['duration'])
        pixels = int(video['width']) * int(video['height'])
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ValueError('This file has no video track of known length.') from exc
    if not (0.5 <= duration <= 180 and 1 <= pixels <= 16_777_216):
        raise ValueError('Use 0.5–180 seconds of video up to 16 megapixels per frame.')
    # Sample the whole timeline, including the last interval. ffmpeg honors
    # phone rotation. Strip audio, EXIF, names and timestamps before processing.
    rate = min(24, 3 * count / duration)
    _run(['ffmpeg', '-nostdin', '-threads', '3', *inputs, '-map', '0:V:0', '-an', '-sn',
          '-dn', '-map_metadata', '-1', '-vf',
          f'fps={rate:.9f},scale=min(1440\\,iw):min(1440\\,ih):force_original_aspect_ratio=decrease:flags=lanczos:force_divisible_by=2',
          '-q:v', '2', '-frames:v', str(count * 3), '-threads', '2', '-n',
          str(scratch / 'frame-%04d.jpg')], 240)
    return sorted(scratch.glob('frame-*.jpg'))


def _photos(directory: Path):
    if not directory.is_dir():
        raise ValueError('Choose a folder of sequential JPEG or PNG frames.')
    files = [p for p in directory.iterdir() if p.suffix.lower() in ('.jpg', '.jpeg', '.png')]
    if len(files) > 480 or any(p.is_symlink() or not p.is_file() for p in files):
        raise ValueError('Use up to 480 ordinary image files without symbolic links.')
    def key(p):
        return [int(part) if part.isdigit() else part for part in re.split(r'(\d+)', p.name.casefold())]
    return sorted(sorted(files), key=key)


def _read(path: Path):
    if path.stat().st_size > 32 * 1024**2:
        raise ValueError('Use individual frames smaller than 32 MiB.')
    data = np.fromfile(path, np.uint8)
    if not data[:8].tobytes().startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')):
        raise ValueError('Expected a JPEG or PNG image.')
    try:
        image = cv2.imdecode(data, cv2.IMREAD_COLOR)
    except cv2.error as exc:
        raise ValueError('Invalid or oversized image.') from exc
    if image is None or min(image.shape[:2]) < 128 or image.shape[0] * image.shape[1] > 16_777_216:
        raise ValueError('Use clear frames between 128 pixels per side and 16 megapixels.')
    return image


def _tail_checks(files, chosen, train_paths, shape, scratch):
    """Freeze the predetermined checks. No substitution, ranking, or filtering."""
    used = [sample.thumbnail for sample in chosen]
    for path in train_paths:
        gray = cv2.cvtColor(_read(path), cv2.COLOR_BGR2GRAY)
        used.append(cv2.resize(gray, (96, 72), interpolation=cv2.INTER_AREA))
    checks = []
    for i, source in enumerate(files):
        # Keep the exact bytes we validated until evaluation. The solver only
        # sees the separate list of staged training images.
        path = scratch / f'check-{i:02}{source.suffix}'
        with source.open('rb') as f:
            data = f.read(32*1024**2 + 1)
        if len(data) > 32*1024**2:
            raise ValueError('Use individual frames smaller than 32 MiB.')
        with path.open('xb') as f:
            f.write(data)
        image = _read(path)
        if image.shape != shape:
            raise ValueError('Use the same lens, aspect ratio and orientation for every check.')
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        thumb = cv2.resize(gray, (96, 72), interpolation=cv2.INTER_AREA)
        if any(cv2.absdiff(old, thumb).mean() < 1.6 for old in used):
            raise ValueError('Repeated holdout or training view. Provide ten distinct final frames.')
        used.append(thumb)
        checks.append((path, list(range(len(chosen)-1, len(chosen)-6, -1))))
    return checks


def prepare(source: Path, folder: bool, scratch: Path, count: int, *, check_views=False) -> Walk:
    if not 8 <= count <= 96:
        raise ValueError('Choose 8–96 keyframes.')
    if source.is_symlink():
        raise ValueError('Choose an ordinary input path.')
    source = source.resolve()
    files = _photos(source) if folder else _video(source, scratch, count)
    if check_views and len(files) < 18:
        raise ValueError('Need at least 18 images for eight training frames and ten withheld views.')
    # Split before sharpness, de-duplication or even training bin assignment.
    training = files[:-10] if check_views else files
    samples = []
    shape = None
    for i, file in enumerate(training):
        image = _read(file)
        if shape is None:
            shape = image.shape
        if image.shape != shape:
            raise ValueError('Use one lens, aspect ratio and orientation throughout the walk.')
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        thumb = cv2.resize(gray, (96, 72), interpolation=cv2.INTER_AREA)
        sharpness = cv2.Laplacian(cv2.resize(gray, (400, 300), interpolation=cv2.INTER_AREA),
                                  cv2.CV_32F).var()
        if sharpness < 4 or (samples and cv2.absdiff(samples[-1].thumbnail, thumb).mean() < 1.6):
            continue
        samples.append(Sample(file, i, float(sharpness), thumb))
    if check_views and len(samples) < 8:
        raise ValueError('Need eight sharp training views before the ten withheld frames.')
    if len(samples) < 6:
        raise ValueError('Too few distinct, sharp views. Walk sideways and keep the same surfaces visible.')
    # One clear observation per time bin. Avoid over-weighting motion or
    # exposure changes. Ties resolve to the middle of the bin.
    chosen, reserve = [], []
    for indices in np.array_split(np.arange(len(samples)), min(count, len(samples))):
        mid = (indices[0] + indices[-1]) / 2
        best = max(indices, key=lambda j: samples[j].sharpness ** .5 / (1 + .18 * abs(j-mid)))
        chosen.append(samples[best])
        reserve.extend(samples[j] for j in indices if j != best)
    train_paths = []
    for i, sample in enumerate(chosen):
        target = scratch / f'walk-{i:04}.jpg'
        if folder:
            image = _read(sample.path)
            factor = min(1., 1600 / max(image.shape[:2]))
            if factor < 1:
                image = cv2.resize(image, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
            if not cv2.imwrite(str(target), image, [cv2.IMWRITE_JPEG_QUALITY, 96]):
                raise ValueError('Could not prepare the private frames.')
        else:
            sample.path.replace(target)
        train_paths.append(target)
    if check_views:
        checks = _tail_checks(files[-10:], chosen, train_paths, shape, scratch)
        return Walk(train_paths, checks, dict(input='frames' if folder else 'video',
                    decoded=len(files), selected=len(chosen), skipped_blur_or_repeat=len(training)-len(samples),
                    withheld=10, holdout='tail-10'))
    checks = []
    used = [sample.thumbnail for sample in chosen]
    # A loop can return to an earlier view. Check all training thumbnails
    # and prior checks, not only the immediately adjacent samples.
    for group in np.array_split(np.arange(len(reserve)), min(5, max(1, len(reserve)))):
        if not len(group):
            continue
        for index in sorted(group, key=lambda j: abs(j-group[len(group)//2])):
            ref = reserve[index]
            if any(cv2.absdiff(thumb, ref.thumbnail).mean() < 1.6 for thumb in used):
                continue
            nearest = sorted(range(len(chosen)), key=lambda j: abs(chosen[j].index-ref.index))
            checks.append((ref.path, nearest[:5]))
            used.append(ref.thumbnail)
            break
    return Walk(train_paths, checks, dict(input='frames' if folder else 'video',
                decoded=len(files), selected=len(chosen), skipped_blur_or_repeat=len(files)-len(samples),
                withheld=len(checks)))


def strongest_segment(walk: Walk):
    """Conservative optional cut detection. Never join two disconnected runs."""
    detector = cv2.SIFT_create(nfeatures=1600)
    matcher = cv2.BFMatcher()
    last = None
    bounds = [0]
    for i, path in enumerate(walk.frames):
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        scale = min(1., 720/max(image.shape))
        if scale < 1:
            image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        points, features = detector.detectAndCompute(image, None)
        xy = np.float32([point.pt for point in points])
        if last is not None:
            old, desc = last
            matches = [] if desc is None or features is None or len(xy)<2 else [
                x for x, y in matcher.knnMatch(desc, features, k=2) if x.distance < .72*y.distance]
            inliers = 0
            if len(matches) >= 18:
                before = old[[m.queryIdx for m in matches]]
                after = xy[[m.trainIdx for m in matches]]
                _, valid = cv2.findFundamentalMat(before, after, cv2.FM_RANSAC, 1.75, .995)
                inliers = int(valid.sum()) if valid is not None else 0
            if inliers < 36:
                bounds.append(i)
        last = xy, features
    bounds.append(len(walk.frames))
    start, stop = max(zip(bounds, bounds[1:]), key=lambda pair: pair[1]-pair[0])
    if stop-start < 6:
        raise ValueError('No continuous section of six overlapping views. Reshoot with smaller steps.')
    if stop-start != len(walk.frames):
        # Do not count held-out views near a cut against the wrong room.
        checks = [(path, [i-start for i in near if start<=i<stop]) for path, near in walk.checks
                  if all(start<=i<stop for i in near[:2])]
        walk.stats.update(omitted_at_cuts=len(walk.frames)-(stop-start),
                          chosen_keyframe_range=[start,stop-1], withheld=len(checks))
        return Walk(walk.frames[start:stop], checks, walk.stats)
    return walk
