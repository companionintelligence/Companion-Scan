"""Rank visible discrepancies after registering each photo to its reconstruction.

Every box is in normalized photo coordinates. A suggested offset moves the
render right/down in that photo only. It does not estimate a world transform.
"""
import math
import cv2
import numpy as np


def _gray(image):
    return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)


def _exposure(render, photo, mask):
    """Robust gain and pedestal from common pixels, ignoring clipped samples."""
    x = _gray(render)
    y = _gray(photo)
    usable = mask & (x > 5) & (x < 250) & (y > 5) & (y < 250)
    if usable.sum() < 128:
        return render
    # Bound the fit independently of the frame resolution. Trim the worst
    # fifth each iteration to avoid fitting a changed patch as illumination.
    step = max(1, int(usable.sum()) // 30000)
    x, y = (a[usable][::step].astype(np.float64) for a in (x, y))
    gain, bias = 1., np.median(y - x)
    for _ in range(3):
        err = np.abs(y - x * gain - bias)
        ok = err <= np.percentile(err, 80)
        a, b = x[ok], y[ok]
        if a.std() > 10:
            gain = float(np.clip(np.mean((a-a.mean()) * (b-b.mean())) / a.var(), .45, 2.2))
        bias = float(np.clip(np.median(b - gain*a), -80, 80))
    return np.clip(render.astype(np.float32)*gain+bias, 0, 255).astype(np.uint8)


def _residual(photo, render, valid, coverage):
    # Never compare black padding or let blur sample across the warp boundary.
    # A missing render *inside* the common camera field is a distinct defect.
    kernel = np.ones((7, 7), np.uint8)
    missing = ~coverage & cv2.erode(valid.astype(np.uint8), kernel).astype(bool)
    common = cv2.erode((valid & coverage).astype(np.uint8), kernel).astype(bool)
    render = _exposure(render, photo, common)
    photo, render = [cv2.GaussianBlur(a, (7, 7), 1.35) for a in (photo, render)]

    # A one-pixel interval on both sides tolerates resampling of hard edges.
    # Ignore small differences in all channels, including JPEG noise.
    def outside(a, b):
        return cv2.max(cv2.subtract(a, cv2.dilate(b, None)),
                       cv2.subtract(cv2.erode(b, None), a))
    error = cv2.max(outside(photo, render), outside(render, photo))
    error = .5*(np.max(error, axis=2) + np.mean(error, axis=2))
    # A mismatch at only one spatial frequency is commonly a consequence of
    # downsampling or antialiasing. Require the colour error to survive pooling.
    coarse = cv2.absdiff(cv2.blur(render, (11, 11)), cv2.blur(photo, (11, 11)))
    error = np.minimum(error, 1.5*np.max(coarse, axis=2))
    severity = np.where(common, np.clip((error-20)/90, 0, 1), 0)
    severity[missing] = 1.
    return _gray(render), _gray(photo), common, missing, severity


def _offset(render, photo, valid, box):
    """Match the upper portion, then verify against pixels excluded from fitting."""
    x, y, a, b = box
    w, h = a-x, b-y
    height, width = render.shape
    if min(w, h) < 22 or not valid[y:b, x:a].all():
        return None
    # Leave room around the projection for a displaced edge. Do not search
    # the entire image for a different instance of the same object.
    mx, my = min(w//2, width//10), min(h//2, height//10)
    x0, y0 = max(0, x-mx), max(0, y-my)
    split = y + 2*h//3
    source = render[y:split, x:a]
    search = photo[y0:split+my, x0:a+mx]
    if source.std() < 10:
        return None
    scores = cv2.matchTemplate(search, source, cv2.TM_CCOEFF_NORMED)
    _, peak, _, (u, v) = cv2.minMaxLoc(scores)
    dx, dy = u+x0-x, v+y0-y
    if peak < .83 or math.hypot(dx, dy) < 3 or b+dy > height:
        return None
    # Reject repeating patterns and solutions on the search bounds.
    if min(u, v, scores.shape[1]-1-u, scores.shape[0]-1-v) == 0:
        return None
    scores[max(0, v-4):v+5, max(0, u-4):u+5] = -1
    if peak - scores.max() < .07 or not valid[y+dy:b+dy, x+dx:a+dx].all():
        return None
    for first, last in ((y, split), (split, b)):
        block = render[first:last, x:a]
        shifted = photo[first+dy:last+dy, x+dx:a+dx]
        before = cv2.absdiff(block, photo[first:last, x:a]).mean()
        after = cv2.absdiff(block, shifted).mean()
        if block.std() < 8 or before < 8 or after > .5*before or after > 18:
            return None
    return dx, dy


def _candidates(view):
    photo, render = view['photo'], view['render']
    if (not isinstance(photo, np.ndarray) or not isinstance(render, np.ndarray)
            or photo.ndim != 3 or photo.shape[2] != 3 or photo.shape != render.shape
            or photo.dtype != np.uint8 or render.dtype != np.uint8):
        raise ValueError('Expected an aligned pair of BGR images.')
    height, width = photo.shape[:2]
    valid = np.asarray(view['valid'], dtype=bool)
    coverage = np.asarray(view.get('coverage', valid), dtype=bool)
    if valid.shape != (height, width) or coverage.shape != valid.shape:
        raise ValueError('Expected one mask value per pixel.')
    if min(height, width) < 16 or not valid.any():
        return []
    source, reference, common, missing, error = _residual(photo, render, valid, coverage)
    active = error > .09
    pixels = width * height
    minimum = max(20, int(.00025*pixels))
    results = []

    def consider(box, target=None):
        x, y, a, b = box
        region = np.s_[y:b, x:a]
        changed = active[region]
        count = int(changed.sum())
        n = int(valid[region].sum())
        mass = float(error[region][changed].sum())
        if count < minimum or mass < .4*minimum or n < (b-y)*(a-x)*.45:
            return
        if target and count < n*.025:
            return  # Do not blame a whole wall for a small foreground defect.
        dx = dy = 0
        absent = int((missing[region] & changed).sum())
        if absent >= .4*mass:
            kind = 'coverage'
            detail = f'{absent/n:.0%} of this region has no rendered sample. Check coverage or capture another angle.'
        else:
            shift = _offset(source, reference, common, box) if target else None
            if shift:
                kind = 'alignment'
                dx, dy = shift
                detail = 'A local image shift improves the match on held-out pixels. Verify the outline before moving it.'
            else:
                kind = 'surface'
                detail = f'{count/n:.0%} of this region differs. Check the outline, texture and occlusions in the photo.'
        # Severity measures total image impact, not the probability of an error.
        score = math.sqrt(mass/pixels) * {'coverage': 1.2, 'alignment': 1.15, 'surface': 1.}[kind]
        results.append(dict(frame=view['frame'], targetId=target['id'] if target else None,
                            label=target['label'] if target else 'Unassigned region',
                            box=[x/width, y/height, a/width, b/height], kind=kind,
                            score=score, views=1, detail=detail, dx=dx/width, dy=dy/height))
        # The source and translated target are one correction. Include the
        # residual from the blur footprint at both edges only once.
        for u, v in {(0, 0), (dx, dy)}:
            active[max(y+v-2, 0):b+v+2, max(x+u-2, 0):a+u+2] = False

    # Assign the smallest matching object first. This keeps a chair visible
    # in front of the broader wall, without a second report for the same patch.
    bounds = []
    for target in view.get('targets', []):
        coords = np.asarray(target['box'], dtype=float)
        if coords.shape != (4,) or not np.isfinite(coords).all():
            raise ValueError('Invalid projected target.')
        x, y, a, b = np.rint(coords.clip(0, 1)*[width, height, width, height]).astype(int).tolist()
        if a > x and b > y:
            bounds.append(((a-x)*(b-y), (x, y, a, b), target))
    for _, box, target in sorted(bounds, key=lambda row: (row[0], row[2]['id'])):
        consider(box, target)

    # Cluster remaining residuals even on scans with no tagged objects.
    connected = cv2.morphologyEx(active.astype(np.uint8), cv2.MORPH_CLOSE,
                                 np.ones((9, 9), np.uint8))
    _, _, stats, _ = cv2.connectedComponentsWithStats(connected)
    for x, y, w, h, size in sorted(stats[1:].tolist(), key=lambda s: -s[4]):
        if size < minimum:
            break
        consider((x, y, x+w, y+h))
    return results


def compare(views):
    """One issue per stable target, preserving the best individual photo as evidence."""
    groups = {}
    frames = set()
    for view in views:
        frame = view['frame']
        if frame in frames:
            raise ValueError('A photo cannot independently corroborate itself.')
        frames.add(frame)
        for item in _candidates(view):
            # Untagged patches have no identity across cameras.
            key = item['targetId'] or (frame, tuple(item['box']))
            groups.setdefault(key, []).append(item)

    def order(issue):
        return (-issue['score'], issue['frame'], issue['targetId'] or '', issue['box'])

    ranked = []
    for matches in groups.values():
        best = min(matches, key=order)
        support = len({m['frame'] for m in matches if m['kind'] == best['kind']})
        best['views'] = support
        impact = best['score'] * (1 + .15*min(support-1, 3))
        best['score'] = round(1 - math.exp(-4 * impact), 5)
        ranked.append(best)
    return sorted(ranked, key=order)[:3]
