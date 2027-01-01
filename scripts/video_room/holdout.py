"""Score an untouched contiguous tail, including omissions and paired color error."""
import cv2
import numpy as np

from .frames import _read
from .quality import _locate, geometry, render


def _regions(frame, error, visible, valid):
    """Screen-space error and coverage stay separate. A missing pixel has no color."""
    for row, ys in zip(('top', 'middle', 'bottom'), np.array_split(np.arange(error.shape[0]), 3)):
        for col, xs in zip(('left', 'center', 'right'), np.array_split(np.arange(error.shape[1]), 3)):
            tile = np.ix_(ys, xs)
            total = int(valid[tile].sum())
            if total < 150:
                continue
            mask = visible[tile]
            count = int(mask.sum())
            yield dict(sample=frame, region=f'{row}-{col}', pixels=count, coverage=round(count/total, 4),
                       mean_rgb_error=round(float(error[tile][mask].mean()), 2) if count >= 150 else None)


def _paired(total, pixels):
    scores = dict(pixels=pixels, baseline_mean_rgb_error=None, detail_mean_rgb_error=None)
    if pixels:
        scores.update(baseline_mean_rgb_error=round(float(total[0]/pixels), 2),
                      detail_mean_rgb_error=round(float(total[1]/pixels), 2))
    return scores


def evaluate(solution, walk, glb, baseline=None):
    """No tuning from these observations. Both models must already be finalized."""
    if walk.stats.get('holdout') != 'tail-10' or len(walk.checks) != 10:
        raise ValueError('Expected the complete ten-frame independent holdout.')
    mesh = geometry(glb)
    # A large wall can have a visible sliver while most triangles are unseen.
    # Keep triangle indices through the depth test before reducing to part IDs.
    indices = np.arange(len(mesh[2]))
    indexed = (mesh[0], mesh[1], indices, mesh[3], mesh[4])
    observed_triangles = np.zeros(len(indices), bool)
    other = geometry(baseline) if baseline else None
    failures, views, regions = [], [], []
    seen = set()
    support = {}
    total = np.zeros(2)
    pixels = registered = 0
    for i, (path, near) in enumerate(walk.checks, 1):
        image = _read(path)
        try:
            fit = _locate(solution, walk.frames, image, near)
        except cv2.error:
            fit = None
        if fit is None:
            failures.append(dict(sample=i, reason='pose'))
            continue
        registered += 1
        observed, camera, inliers = fit
        h, w = observed.shape[:2]
        try:
            predicted, triangles = render(indexed, camera, w, h)
            if other is not None:
                base, base_owner = render(other, camera, w, h)
        except (cv2.error, ValueError):
            failures.append(dict(sample=i, reason='render'))
            continue
        size = predicted.shape[1::-1]

        def reference(source):
            undistorted = cv2.undistort(source, camera['K'], camera['dist'])
            return cv2.resize(undistorted, size, interpolation=cv2.INTER_AREA)

        # Exclude the synthetic black margins introduced by lens correction.
        valid = reference(np.full((h, w), 255, np.uint8)) == 255
        visible = valid & (triangles >= 0)
        if visible.sum() < 150:
            failures.append(dict(sample=i, reason='coverage'))
            continue
        observed_triangles[triangles[visible]] = True
        owner = mesh[2][triangles]
        actual = reference(observed)
        error = cv2.absdiff(predicted, actual).mean(2)
        row = dict(sample=i, inliers=inliers, coverage=round(float(visible.sum()/valid.sum()), 4),
                   mean_rgb_error=round(float(error[visible].mean()), 2))
        if other is not None:
            common = visible & (base_owner >= 0)
            n = int(common.sum())
            sums = np.array([cv2.absdiff(base, actual)[common].sum()/3, error[common].sum()])
            row['common'] = _paired(sums, n)
            row['baseline_coverage'] = round(float((valid & (base_owner >= 0)).sum()/valid.sum()), 4)
            total += sums
            pixels += n
        views.append(row)
        regions.extend(_regions(i, error, visible, valid))
        for index in np.unique(owner[visible]):
            name = mesh[3][index]
            seen.add(name)
            mask = visible & (owner == index)
            if mask.sum() >= 80:
                support.setdefault(name, []).append(float(error[mask].sum())/owner.size)
    ranked = sorted([(sum(v), name) for name, v in support.items() if len(v) >= 2], reverse=True)
    worst = max((r for r in regions if r['mean_rgb_error'] is not None),
                key=lambda r: r['mean_rgb_error'], default=None)
    report = dict(attempted=len(walk.checks), registered=registered, scored=len(views),
                  pose_failures=len(walk.checks)-registered, failures=failures, views=views,
                  inspect_first=[name for _, name in ranked[:3]], worst_region=worst,
                  least_covered_region=min(regions, key=lambda r: r['coverage'], default=None),
                  unobserved_surfaces=sorted(set(mesh[3])-seen),
                  weakly_observed_surfaces=sorted(seen-{name for _, name in ranked}))
    counts = np.bincount(mesh[2][~observed_triangles], minlength=len(mesh[3]))
    report['triangles'] = len(indices)
    report['unobserved_triangles'] = int(counts.sum())
    report['unobserved_by_part'] = {mesh[3][i]: int(counts[i]) for i in np.flatnonzero(counts)}
    if other is not None:
        report['common'] = _paired(total, pixels)
    return report
