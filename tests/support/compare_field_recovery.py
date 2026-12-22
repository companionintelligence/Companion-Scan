"""Compare two complete focused mask runs on the same field deck, without touching either."""
from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
from score_field import DECK, checked_views, require, score_mode


def changes(scene_id, scene, views):
    """Keep point IDs local to a scene. Each timepoint has its own annotations."""
    for view in views:
        for point in view['points']:
            mark = str(point['id'])
            a, b = (mark in view[pass_id]['hits'] for pass_id in ('before', 'after'))
            state = ('retained' if b else 'lost') if a else ('gained' if b else 'missed')
            yield dict(scene=scene_id, view=view['case'], sha256=view['sha256'],
                       label=point['label'], mark=point['id'] + 1, x=point['xy'][0], y=point['xy'][1],
                       group=view['case'] if 'timepoints' in scene else 'panorama',
                       before=int(a), after=int(b), outcome=state)


def summarize(rows):
    grouped = {}
    for row in rows:
        key = row['scene'], row['group'], row['mark']
        pair = grouped.setdefault(key, [False, False])
        pair[0] |= bool(row['before'])
        pair[1] |= bool(row['after'])
    outcomes = Counter(r['outcome'] for r in rows)
    return dict(checks=len(rows), before=sum(r['before'] for r in rows),
                after=sum(r['after'] for r in rows),
                **{key: outcomes[key] for key in ('retained', 'lost', 'gained', 'missed')},
                groups=len(grouped), seenBefore=sum(a for a, b in grouped.values()),
                seenAfter=sum(b for a, b in grouped.values()))


def compare(deck_dir, before, after):
    rows, devices = [], set()
    frames = 0
    for name, scene in json.loads(DECK.read_text()).items():
        views = checked_views(deck_dir / name, scene)
        for label, path in [('before', before), ('after', after)]:
            score_mode(views, scene, 'focus', path / name / 'focus.json')
            for view in views:
                result = view.pop('focus')
                devices.add(result['device'])
                view[label] = result
        require(len(devices) == 1, 'Mixed inference backends. Compare each backend separately.')
        frames += len(views)
        rows.extend(changes(name, scene, views))
    return dict(device=devices.pop(), frames=frames, **summarize(rows)), rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('deck', 'before', 'after', 'report'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    totals, rows = compare(args.deck, args.before, args.after)
    args.report.mkdir()
    (args.report / 'summary.json').write_text(json.dumps(totals, indent=2) + '\n')
    with (args.report / 'changes.csv').open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps(totals))


if __name__ == '__main__':
    main()
