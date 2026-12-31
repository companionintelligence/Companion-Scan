"""Free space for measured depth patches without moving boundaries."""

import numpy as np


def _flat_fans(vertices, faces, centres, order, start):
    """Find closed, oriented six-triangle fans with a safe retriangulation."""
    incident = order[start[centres, None] + np.arange(6)]
    a = faces[incident // 3, (incident + 1) % 3]
    b = faces[incident // 3, (incident + 2) % 3]
    # Every neighbour has one incoming and one outgoing edge. Walking all
    # six edges must visit all six neighbours, including at mesh seams.
    ordered = np.sort(a, axis=1)
    closed = (ordered == np.sort(b, axis=1)).all(axis=1) & (np.diff(ordered, axis=1) > 0).all(axis=1)
    ring = [a[:, 0]]
    for _ in range(5):
        ring.append(b[np.arange(len(a)), (a == ring[-1][:, None]).argmax(axis=1)])
    ring = np.stack(ring, axis=1)
    closed &= (np.sort(ring, axis=1) == ordered).all(axis=1)
    centres, ring = centres[closed], ring[closed]

    # Require every old and new triangle to face the same way and have
    # positive projected area. The entire fan must sit within a sub-mm
    # slab on either side of the centre, with no long new edges.
    local = vertices[ring] - vertices[centres, None]
    normals = np.cross(local, np.roll(local, -1, axis=1))
    axis = normals.sum(axis=1)
    axis /= np.maximum(1e-12, np.linalg.norm(axis, axis=1))[:, None]
    residual = np.abs(np.einsum('ijk,ik->ij', local, axis)).max(axis=1)
    flat = (residual < .00085) & (np.einsum('ijk,ik->ij', normals, axis) > 1e-6).all(axis=1)
    centres, ring, local, axis = centres[flat], ring[flat], local[flat], axis[flat]
    target = np.full(len(centres), -1)
    for i in range(6):
        points = np.roll(local, -i, axis=1)
        edges = points[:, 1:] - points[:, :1]
        normal = np.cross(edges[:, :-1], edges[:, 1:])
        safe = (np.einsum('ijk,ik->ij', normal, axis) > 1e-5).all(axis=1)
        safe &= (np.einsum('ijk,ijk->ij', edges, edges) <= .11**2).all(axis=1)
        use = safe & (target < 0)
        target[use] = ring[use, i]
    ok = target >= 0
    return centres[ok], ring[ok], target[ok], residual[flat][ok]


def _edge_ids(a, b, size):
    return np.minimum(a, b).astype(np.int64) * size + np.maximum(a, b)


def compact_flats(vertices, faces, need):
    """Exchange pairs of flat triangles for the same number of patch faces.

    Only the original TSDF participates. No patch vertex can be collapsed.
    Every fan retains its boundary, and no two selected fans share a face.
    Return unchanged faces when a safe contraction is unavailable.
    """
    if need <= 0:
        return faces
    degree = np.bincount(faces.ravel(), minlength=len(vertices))
    centres = np.flatnonzero(degree == 6)
    if not len(centres):
        return faces
    start = np.cumsum(degree) - degree
    order = np.argsort(faces.ravel(), kind='stable')
    batches = [_flat_fans(vertices, faces, centres[i:i+8192], order, start)
               for i in range(0, len(centres), 8192)]
    ids, ring, target, errors = (np.concatenate(columns) for columns in zip(*batches))
    if not len(ids):
        return faces

    # Take non-neighbouring local minima, preferring the flattest fans.
    limit = (need + 1) // 2
    score = np.full(len(vertices), np.inf)
    score[ids] = errors + ids * 1e-14
    chosen = np.zeros(len(ids), dtype=bool)
    for _ in range(5):
        take = score[ids] < score[ring].min(axis=1)
        chosen |= take
        if np.count_nonzero(chosen) >= limit or not take.any():
            break
        score[ids[take]] = np.inf
        score[ring[take]] = np.inf
    selected = np.flatnonzero(chosen)
    selected = selected[np.argsort(errors[selected], kind='stable')[:limit]]
    # A new diagonal must not be an edge elsewhere, including diagonals
    # added by another contraction on a neighbouring fan.
    boundary = ring[selected]
    apex = target[selected, None]
    opposite = (boundary != apex) & (np.roll(boundary, 1, axis=1) != apex) & (np.roll(boundary, -1, axis=1) != apex)
    diagonals = _edge_ids(apex, boundary, len(vertices))[opposite].reshape(-1, 3)
    edges = _edge_ids(faces, np.roll(faces, 1, axis=1), len(vertices))
    _, inv, counts = np.unique(diagonals.ravel(), return_inverse=True, return_counts=True)
    conflict = np.isin(diagonals, edges) | (counts[inv].reshape(-1, 3) > 1)
    selected = selected[~conflict.any(axis=1)]
    replace = np.arange(len(vertices))
    replace[ids[selected]] = target[selected]
    updated = replace[faces]
    kept = updated[(updated != np.roll(updated, 1, axis=1)).all(axis=1)]
    return kept if len(faces) - len(kept) == 2 * len(selected) else faces
