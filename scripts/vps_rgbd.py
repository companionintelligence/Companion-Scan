"""Private RGB-D localization. Cache only registered reference features in a single-session worker."""
import argparse
import base64
from dataclasses import dataclass, field
import hashlib
import io
import json
from pathlib import Path
import re
import sys

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from mask_geometry import lens, pose, records, samples

cv2.setNumThreads(2)
MAX_VIEWS = 16
MAX_POOL = 32
GRID = 8
MAX_WIDE_FEATURES = 2800
MAX_BINARY_FEATURES = 1800


def grayscale(raw):
    with Image.open(io.BytesIO(raw)) as im:
        if im.format != 'JPEG' or im.width * im.height > 8_000_000 or im.getexif().get(274, 1) != 1:
            raise ValueError('Expected an upright JPEG')
        return np.array(im.convert("L"))


def features(raw):
    gray = grayscale(raw)
    kp, desc = cv2.SIFT_create(nfeatures=1600).detectAndCompute(gray, None)
    if desc is None:
        return gray.shape, None, None
    # RootSIFT. Use pixel centres consistently with mask_geometry and the PINHOLE calibration.
    desc = np.sqrt(desc / np.maximum(1., desc.sum(axis=1, keepdims=True)))
    return gray.shape, np.array([k.pt for k in kp]) + 0.5, desc


def ratio_matches(desc, train, limit):
    """Return the same Lowe-ratio winners as exact L2 matching, in query order.

    For unit RootSIFT descriptors, squared distance is 2 * (1 - dot).
    The two best scores from *different* blocks give the true best score
    and a lower bound on the runner-up, even if the two nearest neighbours
    are in one block. Only prune impossible rows and points beyond that
    bound. OpenCV computes the final two distances and handles all ties.
    """
    if len(train) < 2:
        return
    # Keep a generous margin above float32 dot-product roundoff (128 terms)
    # and the tolerance on unit length. Non-unit rows take the original path.
    margin = 2e-4
    blocks = 8
    bounded = (len(train) >= 256 and desc.shape[1] == 128 and
               all(np.all(np.abs(np.einsum('ij,ij->i', d, d)-1.) < 1e-5)
                   for d in (desc, train)))
    # SIFT may return more keypoints than requested when many responses tie.
    # Bound each float32 score tile at 4 MiB even on repeated textures.
    tile = max(1, min(512, (1 << 20) // len(train)))
    for start in range(0, len(desc), tile):
        query = desc[start:start+tile]
        ids = np.arange(len(query))
        mask = None
        if bounded:
            similarity = query @ train.T
            stop = len(train) // blocks * blocks
            peaks = similarity[:, :stop].reshape(len(query), blocks, -1).max(axis=2)
            if stop < len(train):
                peaks[:, -1] = np.maximum(peaks[:, -1], similarity[:, stop:].max(axis=1))
            best = peaks.max(axis=1)
            peaks[ids, peaks.argmax(axis=1)] = -np.inf
            runner = peaks.max(axis=1)
            ids = np.flatnonzero(1.-best <= limit**2*(1.-runner) + margin)
            if not len(ids):
                continue
            mask = (similarity[ids] >= runner[ids, None]-margin).view(np.uint8)
            query = query[ids]
        dist, indices = cv2.batchDistance(query, train, cv2.CV_32F, mask=mask, normType=cv2.NORM_L2, K=2)
        # DMatch exposes single-precision distances as Python floats.
        first, second = dist.T.astype(np.float64)
        good = np.flatnonzero(first < limit*second)
        if len(good):
            yield start+ids[good], indices[good, 0], first[good], first[good]/second[good]


def diverse_indices(rows):
    """Use complementary centres and optical axes, including the ends of the capture."""
    if len(rows) <= MAX_POOL:
        return list(range(len(rows)))
    vectors = []
    for _, row, _ in rows:
        pos, rotation = pose(row['pose'])
        vectors.append(np.r_[pos, rotation.apply([0., 0., -1.])])
    vectors = np.asarray(vectors)
    chosen = [0, len(rows)-1]
    nearest = np.sum((vectors-vectors[0])**2, axis=1)
    nearest[0] = -1
    while len(chosen) < MAX_POOL:
        nearest = np.minimum(nearest, np.sum((vectors-vectors[chosen[-1]])**2, axis=1))
        nearest[chosen[-1]] = -1
        chosen.append(int(np.argmax(nearest)))
    return sorted(chosen)


def digest(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 16 << 20:
        raise ValueError('Invalid reference')
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def inventory(folder):
    """Recheck content, including same-size replacements with preserved mtimes."""
    rows = records(folder)
    usable = [(name, row, fingerprint) for name, (row, fingerprint) in sorted(rows.items())
              if re.fullmatch(r'kf-[0-9]{5}\.jpg', name) and row.get('depth') and row.get('pose')]
    epochs = {(row.get('arRunId'), row.get('epoch', 0)) for row, _ in rows.values()}
    if len(epochs) != 1 or len(usable) < 2:
        raise ValueError('Need two registered RGB-D views from one tracking epoch')
    fingerprint = hashlib.sha256()
    for name in sorted(rows):
        fingerprint.update(rows[name][1].encode())
    selected = []
    for i in diverse_indices(usable):
        name, row, _ = usable[i]
        depth = row['depth']['file']
        if depth not in (name[:-4]+'.depth', name[:-4]+'.sensor-depth.png'):
            raise ValueError('Invalid depth reference')
        sha, depth_sha = digest(folder/name), digest(folder/depth)
        if row.get('imageSha256', sha) != sha or row.get('depthSha256', depth_sha) != depth_sha:
            raise ValueError('Changed reference')
        fingerprint.update((sha + depth_sha).encode())
        selected.append((name, row, sha, depth_sha))
    return selected, fingerprint.hexdigest()


@dataclass
class Reference:
    views: list
    hashes: set
    fingerprint: str
    stereo: list = field(default_factory=list)
    binary: list = field(default_factory=list)
    sparse: bool = False


def reference(folder, prior=None, *, sparse=False):
    selected, fingerprint = inventory(folder)
    if prior and prior.fingerprint == fingerprint and prior.sparse == sparse:
        return prior
    views, hashes, stereo, binary = [], set(), [], []
    for name, row, sha, depth_sha in selected:
        if sha in hashes:
            continue
        hashes.add(sha)
        raw = (folder/name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != sha:
            raise ValueError('Changed keyframe')
        (h, w), xy, desc = features(raw)
        if desc is None:
            continue
        frame = dict(file=name, width=w, height=h, sha256=sha)
        px, xyz, _, density = samples(folder, frame, row)
        if frame['depthSha256'] != depth_sha:
            raise ValueError('Changed depth')
        if len(px) < 50:
            continue
        centres = np.column_stack((px % w, px // w)) + 0.5
        tree = cKDTree(centres)
        distance, index = tree.query(xy)
        radius = min(3., 0.85/np.sqrt(density))
        valid = distance <= radius
        if valid.sum() >= 50:
            views.append((desc[valid], xyz[index[valid]]))
            # Only build secondary features for verified, registered RGB-D references.
            if row.get('intrinsics'):
                bundle = wide_image(raw, row['intrinsics'])
                if bundle is None:
                    continue
                stereo_view = calibrated_features(raw, row['intrinsics'], row['pose'], bundle)
                if stereo_view is not None:
                    stereo.append(stereo_view)
                    points = binary_features(bundle) if sparse else None
                    if points is not None:
                        xy2, desc2 = points
                        distance2, index2 = tree.query(xy2)
                        ok = distance2 <= radius
                        if ok.sum() >= 50:
                            binary.append((desc2[ok], xyz[index2[ok]], stereo_view.centre))
    if len(views) < 2:
        raise ValueError('Insufficient reference features')
    return Reference(views, hashes, fingerprint, stereo, binary, sparse)


def complementary(scores, counts, limit=MAX_VIEWS):
    """Greedily cover the query grid, then use the strongest remaining views for cross-checks."""
    remaining = [i for i, count in enumerate(counts) if count]
    chosen = []
    best = np.zeros(scores.shape[1])
    while remaining and len(chosen) < limit:
        gain = np.maximum(scores-best, 0).sum(axis=1)
        index = max(remaining, key=lambda i: (gain[i], counts[i]))
        best = np.maximum(scores[index], best)
        chosen.append(index)
        remaining.remove(index)
    return sorted(chosen)


def consensus(candidates, xy, K, r, t, radius, *, winners=None):
    """Resolve competing descriptor votes again using the seeded camera.
    A ratio winner can project onto a repeated feature instead of the observed
    one. Permit reassignment only inside the existing reprojection budget.
    Each image pixel and each 2 mm map cell can support the pose once."""
    xyz = np.array([m[2] for m in candidates])
    uv = xy[[m[1] for m in candidates]]
    error = cv2.projectPoints(xyz, r, t, K, None)[0].reshape(-1, 2) - uv
    squared = np.sum(error**2, axis=1)
    ahead = xyz @ cv2.Rodrigues(r)[0][2] + t.ravel()[2]
    keep = np.flatnonzero((squared <= radius**2) & (ahead > 0))
    seen2, seen3, chosen = set(), set(), []
    for i in keep[np.argsort(squared[keep], kind='stable')]:
        pixel, cell = tuple(uv[i].astype(int)), tuple(np.rint(xyz[i]*500).astype(int))
        if pixel in seen2 or cell in seen3:
            continue
        seen2.add(pixel)
        seen3.add(cell)
        chosen.append(i)
    if winners is not None:
        winners.extend(chosen)
    return xyz[chosen], uv[chosen]


def solve(candidates, xy, K, w, h, *, ranked=False, stereo=False, independent=False, winners=None):
    # Repeated observations of the same feature cannot vote more than once.
    seen2, seen3, obj, img = set(), set(), [], []
    for _, idx, pt in sorted(candidates, key=lambda item: item[0]):
        pixel, cell = tuple(xy[idx].astype(int)), tuple(np.rint(pt*500).astype(int))
        if pixel in seen2 or cell in seen3:
            continue
        seen2.add(pixel)
        seen3.add(cell)
        obj.append(pt)
        img.append(xy[idx])
    # checkRevisit only considers independent checks with at least 50
    # inliers. Duplicate features cannot reach that gate by voting twice.
    if len(obj) < (50 if ranked or independent else 12):
        return None
    X, uv = np.array(obj), np.array(img)
    # With paired rays, seed from the strongest descriptor ratios, then measure
    # support over the full set of independently chosen correspondences.
    n = 80 if ranked else len(X)
    ok, r, t, inliers = cv2.solvePnPRansac(X[:n], uv[:n], K, None, iterationsCount=1200,
                                         reprojectionError=4., confidence=.999, flags=cv2.SOLVEPNP_EPNP)
    if not ok or inliers is None or len(inliers) < 10:
        return None
    if ranked:
        seed = inliers[:, 0]
        r, t = cv2.solvePnPRefineLM(X[seed], uv[seed], K, None, r, t)
        X, uv = consensus(candidates, xy, K, r, t, 4.)
        if len(X) < 10:
            return None
        r, t = cv2.solvePnPRefineLM(X, uv, K, None, r, t)
        X, uv = consensus(candidates, xy, K, r, t, 3. if stereo else 4., winners=winners)
        if len(X) < 50:
            return None
    else:
        X, uv = X[inliers[:, 0]], uv[inliers[:, 0]]
    if cv2.contourArea(cv2.convexHull(uv.astype('f'))) < .04*w*h:
        return None
    r, t = cv2.solvePnPRefineLM(X, uv, K, None, r, t)
    R = cv2.Rodrigues(r)[0]
    if np.any((X @ R.T + t.ravel())[:, 2] <= 0):
        return None
    error = cv2.projectPoints(X, r, t, K, None)[0].reshape(-1, 2) - uv
    centre = -R.T @ t.ravel()
    q = Rotation.from_matrix(R.T @ np.diag([1., -1., -1.])).as_quat()
    return dict(position=dict(zip('xyz', centre)), rotation=dict(zip('xyzw', q)), inliers=len(X),
                matches=max(len(obj), len(X)), reprojectionErrorPx=float(np.sqrt(np.mean(np.sum(error**2, axis=1)))))


@dataclass
class WideView:
    xy: np.ndarray
    descriptors: np.ndarray
    centre: np.ndarray
    rays: np.ndarray
    projection: np.ndarray


def wide_image(raw, intrinsics):
    """Stereographic patches preserve local angles near the edges of a wide field of view.
    Map every feature back to its original pinhole pixel for all geometric checks."""
    gray = grayscale(raw)
    h, w = gray.shape
    fx, fy, cx, cy = lens(intrinsics, w, h)
    if not (.1*w <= fx <= 10*w and .1*h <= fy <= 10*h and 0 < cx < w and 0 < cy < h):
        return None
    scale = 1.4*np.sqrt(fx*fy)

    def radius(r):
        return 2*scale*r/(1+np.sqrt(1+r*r))

    u, v = radius(cx/fx), radius(cy/fy)
    width, height = u+radius((w-cx)/fx), v+radius((h-cy)/fy)
    factor = min(1., 1800/max(width, height), np.sqrt(1500000/(width*height)))
    u, v, scale = u*factor, v*factor, scale*factor
    width, height = int(np.ceil(width*factor)), int(np.ceil(height*factor))

    def pinhole(x, y):
        x, y = (x+.5-u)/scale, (y+.5-v)/scale
        d = np.maximum(1-.25*(x*x+y*y), .001)
        return x*fx/d+cx-.5, y*fy/d+cy-.5

    y, x = np.ogrid[:height, :width]
    map_x, map_y = pinhole(x.astype('f'), y.astype('f'))
    image = cv2.remap(gray, map_x.astype('f'), map_y.astype('f'), cv2.INTER_LINEAR,
                      borderMode=cv2.BORDER_REPLICATE)
    mask = ((map_x >= 2) & (map_x <= w-3) & (map_y >= 2) & (map_y <= h-3)).astype('uint8')
    return image, mask, pinhole, (fx, fy, cx, cy)


def binary_features(bundle):
    image, mask, pinhole, _ = bundle
    orb = cv2.ORB_create(nfeatures=MAX_BINARY_FEATURES, fastThreshold=5, scaleFactor=1.25, edgeThreshold=12)
    kp, desc = orb.detectAndCompute(image, mask*255)
    if desc is None or len(desc) < 2:
        return None
    pixels = np.array([k.pt for k in kp[:MAX_BINARY_FEATURES]])
    return np.asarray(pinhole(*pixels.T)).T+.5, desc[:MAX_BINARY_FEATURES]


def calibrated_features(raw, intrinsics, camera=None, bundle=None):
    bundle = bundle or wide_image(raw, intrinsics)
    if bundle is None:
        return None
    image, mask, pinhole, (fx, fy, cx, cy) = bundle
    kp, desc = cv2.SIFT_create(nfeatures=MAX_WIDE_FEATURES, contrastThreshold=.017).detectAndCompute(image, mask)
    if desc is None or len(desc) < 2:
        return None
    # OpenCV may keep more than nfeatures for equal scores.
    kp, desc = kp[:MAX_WIDE_FEATURES], desc[:MAX_WIDE_FEATURES]
    desc = np.sqrt(desc / np.maximum(1., desc.sum(axis=1, keepdims=True)))
    xy = np.asarray(pinhole(*np.array([k.pt for k in kp]).T)).T+.5
    if camera is None:
        return xy, desc
    centre, rotation = pose(camera)
    rot = rotation.as_matrix() @ np.diag([1., -1., -1.])
    K = np.array([[fx, 0., cx], [0., fy, cy], [0., 0., 1.]])
    rays = np.c_[xy, np.ones(len(xy))] @ np.linalg.inv(K).T @ rot.T
    return WideView(xy, desc, centre, rays, rot @ K.T)


def triangulate(left, i, right, j):
    """Intersect two registered map rays. The query pose plays no role."""
    a, b = left.rays[i], right.rays[j]
    baseline = right.centre-left.centre
    aa, ab, bb = (np.sum(x*y, axis=1) for x, y in ((a, a), (a, b), (b, b)))
    at, bt = a @ baseline, b @ baseline
    det = aa*bb-ab*ab
    s = (bb*at-ab*bt)/np.maximum(det, 1e-8)
    t = (ab*at-aa*bt)/np.maximum(det, 1e-8)
    xyz = (left.centre+a*s[:, None]+right.centre+b*t[:, None])*.5
    # Require parallax, two positive metric depths and <= 2 px error in BOTH cameras.
    keep = (det > .004*aa*bb) & (s > .12) & (s < 12) & (t > .12) & (t < 12)
    for view, ids in ((left, i), (right, j)):
        uvz = (xyz-view.centre) @ view.projection
        err = uvz[:, :2]-view.xy[ids]*uvz[:, 2:]
        keep &= (uvz[:, 2] > 0) & (np.sum(err**2, axis=1) <= 4*uvz[:, 2]**2)
    return xyz, keep


def agrees(xyz, uv, centre, camera):
    projection = (xyz-centre) @ camera
    z = projection[:, 2]
    err = projection[:, :2]-uv*z[:, None]
    return (z > 0) & (np.sum(err**2, axis=1) <= 4.**2*z**2)


def raw_support(result, candidates, xy, K):
    """Project every candidate, including competing locations for the same query pixel."""
    centre, rot = pose(result)
    pixels = np.array([m[1] for m in candidates])
    xyz = np.array([m[2] for m in candidates])
    return pixels, agrees(xyz, xy[pixels], centre, rot.as_matrix() @ np.diag([1., -1., -1.]) @ K.T)


def unambiguous(result, candidates, agree, xy, K, w, h):
    # Fit a second pose independently to the unexplained alternatives, not
    # merely to the first winner per descriptor. Refuse contradictory poses.
    return no_conflict(result, [m for m, hit in zip(candidates, agree) if not hit], xy, K, w, h)


def no_conflict(result, remaining, xy, K, w, h):
    if len(remaining) < 50:
        return True
    alternative = solve(remaining, xy, K, w, h, ranked=True)
    if alternative:
        centre, rot = pose(result)
        other, orientation = pose(alternative)
        if np.linalg.norm(other-centre) > .25 or np.degrees((orientation.inv()*rot).magnitude()) > 5:
            return False
    return True


def corroborated(result, candidates, pairs, xy, K, w, h, *, anchors=None, winners=None):
    """Check the pooled answer against the original, uncollapsed hypotheses.
    Two copies of the same wall can nominate the very same query pixels."""
    # Unlike measured depth, a pair of moving cameras can share the same pose
    # offset. Demand a residual budget of one pixel RMS per image coordinate.
    if not result['reprojectionErrorPx'] <= (2.5 if anchors is not None else np.sqrt(2.)):
        return False
    pixels, agree = raw_support(result, candidates, xy, K)
    if winners is None:
        # A pose supplied independently of solve still needs the same one-to-one gate.
        centre, rotation = pose(result)
        R = np.diag([1., -1., -1.]) @ rotation.as_matrix().T
        winners = []
        consensus(candidates, xy, K, cv2.Rodrigues(R)[0], -R @ centre,
                  4. if anchors is not None else 3., winners=winners)
    final = [k for k in winners if agree[k]]
    if len(final) < 50:
        return False
    # Competing depths for one pixel cannot lift a floor-only pose off the floor.
    heights = np.array([candidates[k][2][1] for k in final])
    if np.count_nonzero(np.abs(heights-np.median(heights)) > .10) < 4:
        return False

    # No single reference can be essential. Require ten distinct query pixels
    # corroborating the pose even after removing every pair using that image.
    observations = {}
    votes = {}
    tracks = {}
    linked_cells = set()
    linked = 0
    for k in np.flatnonzero(agree):
        tracks.setdefault(pixels[k], []).append(k)
    for k in final:
        a, b = pairs[k]
        pixel = pixels[k]  # Each winner already owns a unique pixel and 2 mm cell.
        votes[pixel] = {a, b}
        point = candidates[k][2]
        cell = tuple(np.rint(point*500).astype(int))
        if anchors is not None:
            observations.setdefault(a, set()).add(cell)
        # A second view must confirm this winner's location. Both endpoint
        # cells are reserved so one sample cannot witness several neighbours.
        if cell in linked_cells:
            continue
        for other in tracks[pixel]:
            i, j = pairs[other]
            if anchors is None:
                independent = len({a, b, i, j}) >= 3
            else:
                independent = np.linalg.norm(anchors[i]-anchors[a]) >= .1
            witness = candidates[other][2]
            if not independent or np.linalg.norm(point-witness) > .1:
                continue
            second = tuple(np.rint(witness*500).astype(int))
            if second in linked_cells:
                continue
            linked_cells.update((cell, second))
            linked += 1
            votes[pixel].intersection_update((i, j))
            if anchors is not None:
                observations.setdefault(i, set()).add(second)
            break
    if linked < 10:
        return False
    if anchors is not None:
        # Rotating at one point is not independent support. Only voted-for
        # registered pixels count, and the views must have a physical baseline.
        supporting = [anchors[i] for i, points in observations.items() if len(points) >= 10]
        if not any(np.linalg.norm(a-b) >= .1 for i, a in enumerate(supporting) for b in supporting[:i]):
            return False
    used = {i for required in votes.values() for i in required}
    if not votes or any(sum(i not in required for required in votes.values()) < 10 for i in used):
        return False
    return unambiguous(result, candidates, agree, xy, K, w, h)


def omitted_views_agree(result, views, chosen, counts, nearest, ratios, xy, K, w, h):
    """A weaker copy of a wall can fall outside the selected views. Give
    unselected cameras veto power only, never additional votes for a pose."""
    if len(chosen) < MAX_VIEWS or len(views) <= MAX_VIEWS:
        return True
    omitted = [i for i, count in enumerate(counts) if count and i not in chosen]
    if not omitted or np.count_nonzero(np.any(nearest[omitted] >= 0, axis=0)) < 50:
        return True
    centre, rot = pose(result)
    camera = rot.as_matrix() @ np.diag([1., -1., -1.]) @ K.T
    # Reuse the existing matches. Bound storage to one unexplained 3D point
    # per query feature, including pairs crossing the shortlist boundary.
    best = np.full(len(xy), np.inf)
    points = np.empty((len(xy), 3))
    prior = list(chosen)
    for i in omitted:
        for j in prior:
            score = ratios[i]*ratios[j]
            ids = np.flatnonzero((nearest[i] >= 0) & (nearest[j] >= 0) & (score < best))
            if not len(ids):
                continue
            xyz, keep = triangulate(views[i], nearest[i, ids], views[j], nearest[j, ids])
            if not keep.any():
                continue
            keep &= ~agrees(xyz, xy[ids], centre, camera)
            update = ids[keep]
            best[update] = score[update]
            points[update] = xyz[keep]
        prior.append(i)
    ids = np.flatnonzero(np.isfinite(best))
    return no_conflict(result, list(zip(best[ids], ids, points[ids])), xy, K, w, h)


def stereo_solve(raw, intrinsics, views, K, w, h):
    """A depth sample from a sparse mesh may belong to the background instead of
    the object. Try the feature in two registered views before refusing the query."""
    if len(views) < 3:
        return None
    query = calibrated_features(raw, intrinsics)
    if query is None:
        return None
    xy, desc = query
    bins = np.clip((xy * GRID / [w, h]).astype(int), 0, GRID-1)
    cells = bins[:, 1]*GRID + bins[:, 0]
    scores = np.zeros((len(views), GRID*GRID))
    counts = np.zeros(len(views), dtype=int)
    nearest = np.full((len(views), len(xy)), -1, dtype=int)
    ratios = np.ones(nearest.shape)
    for i, view in enumerate(views):
        for ids, train, _, ratio in ratio_matches(desc, view.descriptors, .96):
            # A weaker neighbour may only contribute in a pair after both
            # rays pass triangulation. It never nominates a view on its own.
            nearest[i, ids] = train
            ratios[i, ids] = ratio
            strong = ratio < .77
            counts[i] += np.count_nonzero(strong)
            np.maximum.at(scores[i], cells[ids[strong]], 1.-ratio[strong])
    chosen = complementary(scores, counts)
    candidates, pairs = [], []
    for k, i in enumerate(chosen):
        for j in chosen[:k]:
            ids = np.flatnonzero((nearest[i] >= 0) & (nearest[j] >= 0))
            if not len(ids):
                continue
            xyz, keep = triangulate(views[i], nearest[i, ids], views[j], nearest[j, ids])
            good = ids[keep]
            candidates.extend(zip(ratios[i, good]*ratios[j, good], good, xyz[keep]))
            pairs.extend([(i, j)]*len(good))
    winners = []
    result = solve(candidates, xy, K, w, h, ranked=True, stereo=True, winners=winners)
    if result is None:
        return None
    if not corroborated(result, candidates, pairs, xy, K, w, h, winners=winners):
        return None, 0
    if not omitted_views_agree(result, views, chosen, counts, nearest, ratios, xy, K, w, h):
        return None, 0
    return result, len(chosen)


def sparse_solve(raw, intrinsics, views, K, w, h):
    """Last resort for images short on SIFT features. Use only registered-depth
    samples and corroborate on physically separated reference photos."""
    if len(views) < 2:
        return None
    bundle = wide_image(raw, intrinsics)
    if bundle is None:
        return None
    features = binary_features(bundle)
    if features is None:
        return None
    xy, desc = features
    bins = np.clip((xy * GRID / [w, h]).astype(int), 0, GRID-1)
    cells = bins[:, 1]*GRID + bins[:, 0]
    scores = np.zeros((len(views), GRID*GRID))
    counts = np.zeros(len(views), dtype=int)
    matched = []
    for i, (train, xyz, _) in enumerate(views):
        # Keep the exact two nearest descriptors. Materialize Python records
        # only for matches passing the ratio test.
        distances, indices = cv2.batchDistance(desc, train, cv2.CV_32S, normType=cv2.NORM_HAMMING, K=2)
        ids = np.flatnonzero(distances[:, 0] < .77*distances[:, 1])
        ratios = distances[ids, 0]/distances[ids, 1]
        counts[i] = len(ids)
        np.maximum.at(scores[i], cells[ids], 1-ratios)
        matched.extend((a, j, pt, i) for a, j, pt in zip(ratios, ids, xyz[indices[ids, 0]]))
    chosen = complementary(scores, counts)
    if len(chosen) < 2 or len(matched) < 50:
        return None
    all_points = [(r, k, x) for r, k, x, i in matched]
    selected = [k for k, (_, _, _, i) in enumerate(matched) if i in chosen]
    winners = []
    result = solve([all_points[k] for k in selected], xy, K, w, h, ranked=True, winners=winners)
    if not result:
        return None
    pairs = [(i, i) for _, _, _, i in matched]
    anchors = [centre for _, _, centre in views]
    if not corroborated(result, all_points, pairs, xy, K, w, h, anchors=anchors,
                        winners=[selected[k] for k in winners]):
        return None
    return result, len(chosen)


def localize(frame, ref):
    raw = base64.b64decode(frame['image']['base64'], validate=True)
    if hashlib.sha256(raw).hexdigest() in ref.hashes:
        return None
    (h, w), xy, desc = features(raw)
    k = frame['intrinsics']
    if (h, w) != (k['height'], k['width']) or desc is None:
        return None
    K = np.array([[k['fx'], 0, k['cx']], [0, k['fy'], k['cy']], [0, 0, 1]], dtype=float)
    bins = np.clip((xy * GRID / [w, h]).astype(int), 0, GRID-1)
    cells = bins[:, 1]*GRID + bins[:, 0]
    scores = np.zeros((len(ref.views), GRID*GRID))
    matched = []
    for index, (train, points) in enumerate(ref.views):
        matches = []
        for ids, neighbours, distances, ratios in ratio_matches(desc, train, .77):
            matches.extend(zip(distances, ids, points[neighbours]))
            np.maximum.at(scores[index], cells[ids], 1.-ratios)
        matched.append(matches)
    chosen = complementary(scores, list(map(len, matched)))
    result = solve([match for i in chosen for match in matched[i]], xy, K, w, h)
    selected = len(chosen)
    geometry = 'registered-depth'
    if result is None or result['inliers'] < 50:
        retry = stereo_solve(raw, k, ref.stereo, K, w, h)
        if retry is not None:
            # A challenged pose is a veto. Never retry it with another descriptor.
            result, selected = retry
            geometry = 'triangulated'
        elif ref.sparse and len(desc) < 800:
            backup = sparse_solve(raw, k, ref.binary, K, w, h)
            if backup:
                result, selected = backup
                geometry = 'wide-depth'
    if result is None:
        return None
    # evaluate() refuses the whole pair before inspecting any independent
    # poses if this result is weak. Retain it for the original refusal reason.
    if result['inliers'] < 50 or result['reprojectionErrorPx'] > 4:
        result.update(selectedViews=selected, checks=[], geometry=geometry)
        return result
    if geometry != 'triangulated':
        # A repeat can be strong only in aggregate. Include even the views not
        # chosen for the first solve, before collapsing matches by query pixel.
        candidates = [match for group in matched for match in group]
        if len(candidates) >= 50:
            _, agree = raw_support(result, candidates, xy, K)
            if not unambiguous(result, candidates, agree, xy, K, w, h):
                return None
    # A repeated texture can produce two strong but distant hypotheses. Independent PnP from
    # individual keyframes lets the server refuse that case before publishing a tracking transform.
    checks = []
    for matches in matched:
        if len(matches) >= 50:
            check = solve(matches, xy, K, w, h, independent=True)
            if check is not None:
                checks.append(check)
    result.update(selectedViews=selected, checks=checks, geometry=geometry)
    return result


def answer(folder, data, prior, *, sparse=False):
    if not 2 <= len(data['frames']) <= 3:
        raise ValueError("Expected two or three queries")
    ref = reference(folder, prior, sparse=sparse)
    # position.ts evaluate() requires a pose for every submitted image.
    # Once one is missing, keep the response shape but skip doomed solves.
    results = [None] * len(data['frames'])
    for i, frame in enumerate(data['frames']):
        results[i] = localize(frame, ref)
        if results[i] is None:
            break
    if inventory(folder)[1] != ref.fingerprint:
        raise ValueError("Reference changed during query")
    print(json.dumps(dict(fingerprint=ref.fingerprint, views=len(ref.views), reused=ref is prior,
                          results=results), allow_nan=False), flush=True)
    return ref


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--session', type=Path, required=True)
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--sparse-depth', action='store_true')
    args = parser.parse_args()
    if args.serve:
        cached = None
        # Exactly one reference in memory. A closed pipe ends the worker even on parent death.
        while line := sys.stdin.buffer.readline():
            cached = answer(args.session, json.loads(line), cached, sparse=args.sparse_depth)
            del line
    else:
        answer(args.session, json.load(sys.stdin), None, sparse=args.sparse_depth)
