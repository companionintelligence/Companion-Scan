"""Validate a prepared field deck, audit real masks separately and export observations for Ask."""
from __future__ import annotations

import argparse
import csv
import json
import math
from pathlib import Path

from rehearse_field import DECK, PROGRESS, sha
from rehearse_hdri import WIDTH, HEIGHT, VIEWS, project
from score_hdri_rehearsals import match, MAX_INSTANCES, REVISIONS, THRESHOLD


def require(ok, message):
    if not ok:
        raise ValueError(message)


def points(scene, i):
    """The same camera center supports yaw/pitch changes only within a single still."""
    temporal = 'timepoints' in scene
    marks = scene['timepoints'][i] if temporal else scene['reference']
    require(0 < len(marks) <= 5, 'Expected one to five reviewed points')
    result = []
    for j, (kind, x, y) in enumerate(marks):
        require(isinstance(kind, str) and isinstance(x, int) and isinstance(y, int) and
                0 <= x < WIDTH and 0 <= y < HEIGHT, 'Invalid annotated pixel')
        xy = [x, y] if temporal else project(x, y, *VIEWS[i][1:3])
        if xy:
            result.append(dict(id=j, label=kind, xy=xy))
    return result


def checked_views(folder, scene):
    views = json.loads((folder/'views.json').read_text())
    require(len(views) == len(VIEWS), 'Missing view')
    previous = -1
    for i, view in enumerate(views):
        name = f'kf-{i:05d}.jpg'
        require(view['file'] == name and sha(folder/name) == view['sha256'], 'Modified or reordered frame')
        if 'timepoints' in scene:
            case, dy, pitch, ev = f't{int(PROGRESS[i]*100):02d}', 0, 0, 0
            require(isinstance(view['index'], int) and view['index'] == scene['indices'][i] > previous and
                    math.isfinite(view['seconds']) and view['seconds'] >= 0, 'Invalid video frame index')
            previous = view['index']
        else:
            case, dy, pitch, ev = VIEWS[i]
        require((view['case'], view['yaw'], view['pitch'], view['ev']) ==
                (case, (scene['yaw']+dy) % 360, pitch, ev), 'Mismatched pose')
        view['points'] = points(scene, i)
    return views


def score_mode(views, scene, mode, path):
    data = json.loads(path.read_text())
    require(data['labels'] == scene['prompt'].split(', ') and data['models'] == REVISIONS and
            data['threshold'] == THRESHOLD and data['focus'] == ([] if mode == 'wide' else scene['focus']),
            'Unmatched worker settings')
    require(len(views) == len(data['frames']), 'Missing mask frame')
    for v, frame in zip(views, data['frames']):
        require((frame['file'], frame['sha256'], frame['width'], frame['height']) ==
                (v['file'], v['sha256'], WIDTH, HEIGHT), 'Mismatched mask input')
        instances = frame['instances']
        require(len(instances) <= MAX_INSTANCES, 'Too many masks')
        hits = match(v['points'], instances)
        v[mode] = dict(hits=hits, ms=frame['elapsedMs'], device=data['device'],
                       instances=[{k: item[k] for k in ('label', 'detectorScore', 'review', 'bboxPx')}
                                  for item in instances])


def collect(root, *, references_only=False, allow_partial=False):
    deck = json.loads(DECK.read_text())
    paired = []
    for key, scene in deck.items():
        folder = root/key
        scene['views'] = checked_views(folder, scene)
        if references_only:
            continue
        if allow_partial and not all((folder/f'{m}.json').exists() for m in ('wide', 'focus')):
            continue
        for mode in ('wide', 'focus'):
            score_mode(scene['views'], scene, mode, folder/f'{mode}.json')
        paired.extend(scene['views'])
    totals = dict(scenes=len(deck), views=sum(len(s['views']) for s in deck.values()),
                  paired=len(paired), pairedPoints=sum(len(v['points']) for v in paired))
    for mode in ('wide', 'focus'):
        totals[mode] = sum(len(v[mode]['hits']) for v in paired)
    for mode, other, change in [('wide', 'focus', 'lost'), ('focus', 'wide', 'gained')]:
        totals[change] = sum(len(v[mode]['hits'].keys() - v[other]['hits'].keys()) for v in paired)
    return dict(totals=totals, scenes=deck)


def checklist(result, stream):
    writer = csv.writer(stream)
    writer.writerow(['scene', 'group', 'view', 'frame', 'x', 'y', 'label', 'broad', 'focused',
                     'broad_ms', 'focused_ms', 'change'])
    for key, scene in result['scenes'].items():
        for v in scene['views']:
            for point in v['points']:
                row = [key, scene['group'], v['case'], v.get('index'), *point['xy'], point['label']]
                if 'focus' not in v:
                    writer.writerow([*row, '', '', '', '', 'reference only'])
                    continue
                # The shared scorer uses string keys for JSON compatibility.
                wide, focus = (str(point['id']) in v[mode]['hits'] for mode in ('wide', 'focus'))
                change = {(True, True): 'retained', (True, False): 'lost',
                          (False, True): 'gained', (False, False): 'missed'}
                writer.writerow([*row, int(wide), int(focus), v['wide']['ms'], v['focus']['ms'],
                                 change[wide, focus]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    choice = parser.add_mutually_exclusive_group()
    choice.add_argument('--references-only', action='store_true')
    choice.add_argument('--allow-partial', action='store_true')
    args = parser.parse_args()
    result = collect(args.output, references_only=args.references_only, allow_partial=args.allow_partial)
    (args.output/'field.json').write_text(json.dumps(result, ensure_ascii=False, allow_nan=False))
    with (args.output/'points.csv').open('w', newline='') as file:
        checklist(result, file)
    print(result['totals'])


if __name__ == '__main__':
    main()
