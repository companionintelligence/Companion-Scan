"""Offline LOCI 0.6 shadow index. Input must already be grant-filtered.
The server keeps exact search authoritative. No raw pictures, text or network I/O.
Return candidate identifiers only. Let Scan recheck eligibility and rank exactly.
"""
import datetime as dt
import json
import math
import sys
from collections import defaultdict

MAX_POINTS = 8192
MAX_QUERIES = 4096


def vector(v, n=None):
    if (not isinstance(v, list) or not 0 < len(v) <= 4096 or (n is not None and len(v) != n)
            or not all(type(x) in (int,float) and math.isfinite(x) for x in v)):
        raise ValueError("Invalid coordinates or embedding")
    return v


def stamp(ms):
    if type(ms) is not int or ms < 0 or ms > 4102444800000:
        raise ValueError("Expected integral epoch milliseconds")
    return dt.datetime.fromtimestamp(ms // 1000, dt.timezone.utc) + dt.timedelta(milliseconds=ms%1000)


def validate(item):
    if not isinstance(item['scope'], str) or not 0 < len(item['scope']) <= 1024:
        raise ValueError('Missing authorized scope')
    vector(item['xyz'],3)
    feature = item.get('embedding')
    if feature is not None:
        vector(feature)
        if not 0 < math.hypot(*feature) < math.inf:
            raise ValueError('Invalid embedding magnitude')


def search(records, queries):
    from loci import Loci, __version__
    if __version__ != '0.6.0':
        raise ValueError('Use the reviewed LOCI version')
    if not 0 <= len(records) <= MAX_POINTS or not 0 < len(queries) <= MAX_QUERIES:
        raise ValueError('Oversized shadow request')
    groups = defaultdict(list)
    ids = set()
    for r in records:
        validate(r)
        stamp(r['timeMs'])
        if not isinstance(r['id'],str) or not r['id'] or (r['scope'], r['id']) in ids:
            raise ValueError('Expected a distinct observation ID within its scope')
        ids.add((r['scope'],r['id']))
        groups[r['scope']].append(r)
    indexes = {}
    result = []
    for q in queries:
        validate(q)
        radius = q['radiusM']
        if type(radius) not in (int,float) or not math.isfinite(radius) or radius <= 0:
            raise ValueError('Invalid search radius')
        a,b = q['sinceMs'], q['untilMs']
        if stamp(a) >= stamp(b):
            raise ValueError('Invalid time range')
        scope = q['scope']
        dim = len(q.get('embedding') or [])
        key = (scope,dim)
        if key not in indexes:
            # One physical index per scope and feature dimension. A spatial-only
            # query still includes records without appearance features.
            candidates = [r for r in groups[scope] if not dim or len(r.get('embedding') or [])==dim]
            if not candidates:
                result.append([])
                continue
            coords = list(zip(*(r['xyz'] for r in candidates)))
            bounds = tuple((min(axis)-1,max(axis)+1) for axis in coords)
            index = Loci(vector_size=dim or 1, world_bounds=bounds, scene_id='local',
                         decay_lambda=0., spatial_resolution=4)
            for i,r in enumerate(candidates):
                index.observe(r['xyz'],t=stamp(r['timeMs']),embedding=r['embedding'] if dim else [1.],
                              metadata={'slot':i})
            indexes[key] = index,candidates,bounds
        index,candidates,bounds = indexes[key]
        # Clipping the query centre into the index requires enlarging the
        # search. Rerank against the original metre coordinates afterwards.
        centre = [max(lo,min(x,hi)) for x,(lo,hi) in zip(q['xyz'],bounds)]
        shift = math.dist(centre,q['xyz'])
        if shift > radius:
            result.append([])
            continue
        # Overfetch time boundaries to tolerate timestamp rounding inside SDK.
        hits = index.recall(centre,radius=radius+shift+1e-7,scene_id='local',
                            embedding=q.get('embedding') or [1.],limit=len(candidates),
                            time_window=(stamp(max(0,a-2)),stamp(min(4102444800000,b+2))))
        result.append([candidates[h.metadata['slot']]['id'] for h in hits])
    return result


if __name__ == '__main__':
    packet = sys.stdin.buffer.read(16*1024**2+1)
    if len(packet) > 16*1024**2:
        raise ValueError('Oversized shadow packet')
    data = json.loads(packet)
    print(json.dumps(search(data['records'],data['queries']),allow_nan=False))
