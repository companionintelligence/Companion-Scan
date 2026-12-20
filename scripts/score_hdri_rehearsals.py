"""Score paired raw masks at reprojected positive points. Requires Pillow, no model or GPU."""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import statistics
from pathlib import Path

from PIL import Image

from grounded_sam2_worker import MAX_INSTANCES, REVISIONS
from rehearse_hdri import HEIGHT, ROOT, VIEWS, WIDTH, project

FIXTURE = ROOT / 'tests/fixtures/hdri-rehearsals.json'
MODES = ('wide', 'focus')
THRESHOLD = .30
# Directed scoring aliases only. The workshop prompt names the fixture more
# specifically than its reference. Do not generalize free-form labels.
ALIASES = {
    'monitor': ('computer monitor', 'tv'),
    'bag': ('handbag', 'hanging bag'),
    'light': ('fluorescent light',),
    'saw': ('power saw',),
    'shelf': ('shelving unit',),
}


def match(points, instances):
    """Maximize distinct matches first, then total detector score, without a SciPy dependency."""
    # There are five reference points, so at most 32 subsets. Each mask can extend a subset once.
    best = {frozenset(): (0., {})}
    for j, item in enumerate(instances):
        confidence = item['detectorScore']
        if not 0 <= confidence <= 1 or not isinstance(item['review'], list):
            raise ValueError('Invalid mask confidence or review flags')
        with Image.open(io.BytesIO(base64.b64decode(item['maskPng'], validate=True)), formats=['PNG']) as mask:
            if mask.size != (WIDTH, HEIGHT) or mask.mode != '1':
                raise ValueError('Expected a binary mask at frame resolution')
            area = WIDTH * HEIGHT - mask.histogram()[0]
            if not area or area != item['areaPx']:
                raise ValueError('Mask area mismatch')
            if item['review'] or confidence < THRESHOLD:
                continue
            covered = [str(p['id']) for p in points
                       if item['label'] in (p['label'], *ALIASES.get(p['label'], ()))
                       and mask.getpixel(tuple(p['xy']))]
        for ids, (score, hits) in list(best.items()):
            for key in covered:
                if key in ids:
                    continue
                target = ids | {key}
                if target not in best or score + confidence > best[target][0]:
                    best[target] = (score + confidence, {**hits, key: j})
    return max(best.values(), key=lambda entry: (len(entry[1]), entry[0]))[1]


def stats(views):
    result = dict(frames=len(views), checks=sum(len(v['points']) for v in views))
    for mode, other, change in [('wide', 'focus', 'lost'), ('focus', 'wide', 'gained')]:
        rows = [v[mode] for v in views]
        result[mode] = dict(hits=sum(len(r['hits']) for r in rows), masks=sum(r['masks'] for r in rows),
                            held=sum(r['held'] for r in rows), medianMs=statistics.median(r['ms'] for r in rows))
        result[change] = sum(len(v[mode]['hits'].keys() - v[other]['hits'].keys()) for v in views)
    return result


def landmark_coverage(views, mode):
    """Separate landmark consistency from repeated exposures in one panorama.

    Group only after scoring. A hit on another ray never repairs a missing
    mask, and an offscreen reference is not a failed observation.
    """
    sightings = {}
    for view in views:
        orientation = (view['yaw'], view['pitch'])
        for point in view['points']:
            key = str(point['id'])
            sightings.setdefault(key, []).append((orientation, key in view[mode]['hits']))
    counts = dict(markers=len(sightings), seen=0, consistent=0,
                  otherAngle=0, exposureOnly=0, unseen=0)
    for observations in sightings.values():
        angles = {angle for angle, hit in observations if hit}
        counts['seen'] += bool(angles)
        counts['consistent'] += all(hit for _, hit in observations)
        for angle, hit in observations:
            if not hit:
                category = 'otherAngle' if angles - {angle} else 'exposureOnly' if angles else 'unseen'
                counts[category] += 1
    return counts


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verified_views(folder, name, scene):
    """Validate view rays and JPEG hashes before scoring or timing a rerun."""
    views = json.loads((folder / 'views.json').read_text())
    if len(views) != len(VIEWS):
        raise ValueError(f'{name}: incomplete view set')
    for i, (case, dy, pitch, ev) in enumerate(VIEWS):
        file = f'kf-{i:05d}.jpg'
        points = [dict(id=j, label=label, xy=xy) for j, (label, x, y) in enumerate(scene['reference'])
                  if (xy := project(x, y, dy, pitch)) is not None]
        if views[i] != dict(file=file, case=case, yaw=(scene['yaw'] + dy) % 360, pitch=pitch, ev=ev,
                            points=points, sha256=sha(folder / file)):
            raise ValueError(f'{name}/{case}: camera, point or frame hash mismatch')
        with Image.open(folder / file, formats=['JPEG']) as image:
            if image.size != (WIDTH, HEIGHT):
                raise ValueError(f'{name}/{case}: wrong image resolution')
    return views


def score(root, manifest, source=None):
    """Require both modes for every listed scene and all five prescribed camera settings."""
    scenes = {}
    device = None
    for name, scene in manifest.items():
        if source is not None and sha(source / (name + '_4k.exr')) != scene['sha256']:
            raise ValueError(f'{name}: source revision mismatch')
        folder = root / name
        views = verified_views(folder, name, scene)
        for mode in MODES:
            data = json.loads((folder / (mode + '.json')).read_text())
            device = device or data['device']
            expected = dict(schemaVersion=1, engine='grounded-sam2', models=REVISIONS, threshold=THRESHOLD,
                            labels=scene['prompt'].split(', '), sessionId=name, device=device,
                            maxInstancesPerFrame=MAX_INSTANCES)
            for key, value in expected.items():
                if data.get(key) != value:
                    raise ValueError(f'{name}/{mode}: mismatched {key}')
            if not device or data.get('focusLabels', []) != (scene['focus'] if mode == 'focus' else []):
                raise ValueError(f'{name}/{mode}: missing device or incorrect focus labels')
            if len(data['frames']) != len(views):
                raise ValueError(f'{name}/{mode}: incomplete worker output')
            for view, frame in zip(views, data['frames']):
                items = frame['instances']
                if (frame['file'] != view['file'] or frame['sha256'] != view['sha256']
                        or (frame['width'], frame['height']) != (WIDTH, HEIGHT)
                        or not isinstance(frame['elapsedMs'], int) or frame['elapsedMs'] < 0
                        or len(items) > MAX_INSTANCES):
                    raise ValueError(f"{name}/{mode}/{view['case']}: mismatched worker frame")
                view[mode] = dict(hits=match(view['points'], items), masks=len(items),
                                  held=sum(bool(m['review']) for m in items), ms=frame['elapsedMs'])
        landmarks = {mode: landmark_coverage(views, mode) for mode in MODES}
        scenes[name] = dict(totals=stats(views), views=views, landmarks=landmarks)
    all_views = [view for scene in scenes.values() for view in scene['views']]
    return dict(schemaVersion=1, method='Distinct non-review masks scoring at least 0.30 at visible marked pixels. '
                'Positive point coverage only. No precision, depth or camera translation measurement.',
                models=REVISIONS, device=device, sourceVerified=source is not None, aliases=ALIASES,
                totals=stats(all_views), scenes=scenes,
                cases={case: stats([v for v in all_views if v['case'] == case]) for case, *_ in VIEWS})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path, help='Output directory from rehearse_hdri.py')
    parser.add_argument('--source', type=Path, help='Also verify the 4K source EXR files against the fixture')
    args = parser.parse_args()
    try:
        result = score(args.root, json.loads(FIXTURE.read_text()), args.source)
    except (KeyError, ValueError, OSError, TypeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2, allow_nan=False))
