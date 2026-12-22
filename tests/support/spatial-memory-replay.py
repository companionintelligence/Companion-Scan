"""Local, simulator-only fixture for check-loci-shadow.mjs. Prints private observations to stdout."""
import argparse
import json
import math
from pathlib import Path
from PIL import Image


def replay(rooms):
    records, queries = [], []
    origin = 1700000000000  # Synthetic UTC epoch. Preserve the simulator's relative capture times.
    for session in sorted(rooms.glob('*/sess-meta-posed')):
        rows = (session/'keyframes.jsonl').read_text().splitlines()
        for n, line in enumerate(rows):
            row = json.loads(line)
            name = f'kf-{n:05d}.jpg'
            if row['index'] != n or row['file'] != name or row.get('poseUnavailable'):
                raise ValueError('Expected chronological posed simulator frames')
            with Image.open(session/name) as img:
                # A tiny deterministic appearance descriptor, not a semantic embedding.
                color = list(img.convert('RGB').resize((4, 4)).tobytes()) + [1]
            xyz = [row['pose']['position'][axis] for axis in 'xyz']
            stamp = origin + round(row['timestamp'])
            if stamp < origin or not all(map(math.isfinite, xyz)):
                raise ValueError('Invalid observation')
            scope = f"{session.parent.name}/stage-{row['epoch']}/color-thumbnail-v1"
            records.append(dict(scope=scope, xyz=xyz, timeMs=stamp, embedding=color, id=name))
            query = dict(scope=scope, xyz=xyz, sinceMs=origin-1, untilMs=stamp, limit=4, radiusM=.75)
            if n % 2:
                query['embedding'] = color
            queries.append(query)
    if not queries:
        raise ValueError('No simulator frames')
    return dict(records=records, queries=queries)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rooms', type=Path)
    print(json.dumps(replay(parser.parse_args().rooms), allow_nan=False))
