"""Offline, single-lens, CPU-only reconstruction of ordered JPEG keyframes.

Coordinates are in arbitrary units. The first optical center is the origin,
looking along -Z with +Y up. Gravity and physical scale are unobserved.
R @ X + t converts world positions to OpenCV (+X right, +Y down, +Z forward).
All pixel coordinates use the OpenCV convention, including tracked uv values.
"""
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
import pycolmap as colmap
from scipy.spatial import cKDTree


def _require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _stage(frames, folder):
    """Limit the solver to exactly these frames, even in a reused parent folder."""
    _require(6 <= len(frames) <= 96, 'Provide 6 to 96 ordered keyframes from one continuous shot')
    size = None
    previous = None
    distinct = 1
    for index, path in enumerate(frames):
        path = Path(path)
        _require(path.suffix.lower() in ('.jpg', '.jpeg') and not path.is_symlink() and path.is_file()
                 and path.stat().st_size <= 24 * 1024**2, 'Expected a local JPEG keyframe')
        raw = np.fromfile(path, dtype=np.uint8)
        _require(raw.size > 3 and raw[:3].tobytes() == b'\xff\xd8\xff', 'Expected JPEG data')
        try:
            image = cv2.imdecode(raw, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        except cv2.error as exc:
            raise ValueError('Invalid or oversized keyframe') from exc
        _require(image is not None, 'Unreadable JPEG keyframe')
        h, w = image.shape[:2]
        _require(min(w, h) >= 128 and w*h <= 16_000_000 and size in (None, (w, h)),
                 'Use equally sized JPEGs between 128 pixels per side and 16 megapixels')
        size = (w, h)
        small = cv2.cvtColor(cv2.resize(image, (192, 128), interpolation=cv2.INTER_AREA),
                             cv2.COLOR_BGR2GRAY)
        if previous is not None and cv2.absdiff(small, previous).mean() > 1.0:
            distinct += 1
        previous = small
        # Lossless staging strips file paths and EXIF priors. A shared lens is
        # fitted from the image evidence unless a known focal length is supplied.
        _require(cv2.imwrite(str(folder / f'{index:04}.png'), image,
                            [cv2.IMWRITE_PNG_COMPRESSION, 1]), 'Could not stage keyframes')
    _require(distinct >= 6, 'Too little motion. Move sideways while keeping the room in view')
    return size


def _map(folder, size, focal_px):
    root = folder.parent
    database = str(root / 'features.db')
    output = root / 'sparse'
    output.mkdir()
    reader = colmap.ImageReaderOptions(default_focal_length_factor=0.8)
    if focal_px is not None:
        reader.camera_params = f'{float(focal_px)},{size[0]/2},{size[1]/2},0'
    # Keep both extraction and matching serial. Completion order can change
    # image IDs and which inliers reach the incremental mapper first.
    # Loop retrieval is disabled so COLMAP never requests a vocabulary file.
    extraction = colmap.FeatureExtractionOptions(max_image_size=1600, num_threads=1, use_gpu=False)
    extraction.sift.max_num_features = 4608
    extraction.sift.peak_threshold = 0.0068
    colmap.set_random_seed(27)
    colmap.extract_features(database, str(folder), camera_mode=colmap.CameraMode.SINGLE,
                            camera_model='SIMPLE_RADIAL', reader_options=reader,
                            extraction_options=extraction, device=colmap.Device.cpu)
    pairing = colmap.SequentialPairingOptions(overlap=7, quadratic_overlap=False,
                                               loop_detection=False, num_threads=1)
    verification = colmap.TwoViewGeometryOptions()
    verification.ransac.random_seed = 27
    verification.ransac.max_error = 2.25
    matching = colmap.FeatureMatchingOptions(num_threads=1, use_gpu=False)
    colmap.match_sequential(database, matching_options=matching, pairing_options=pairing,
                            verification_options=verification, device=colmap.Device.cpu)
    options = colmap.IncrementalPipelineOptions(
        min_model_size=5, multiple_models=False, num_threads=1, random_seed=27,
        min_focal_length_ratio=.30, max_focal_length_ratio=2.5, max_extra_param=.26,
        ba_use_gpu=False, ba_refine_focal_length=focal_px is None, init_num_trials=80)
    options.mapper.abs_pose_refine_focal_length = focal_px is None
    options.mapper.random_seed = 27
    options.mapper.num_threads = 1
    options.mapper.init_min_tri_angle = 8
    options.mapper.init_min_num_inliers = 45
    options.mapper.abs_pose_max_error = 5
    options.mapper.filter_max_reproj_error = 2.8
    models = colmap.incremental_mapping(database, str(folder), str(output), options=options)
    _require(len(models) == 1, 'No single trackable scene. Move sideways rather than rotating in place')
    return next(iter(models.values()))


def _center(cam):
    return -cam['R'].T @ cam['t']


def _project(xyz, cam):
    q = xyz @ cam['R'].T + cam['t']
    p = q[:, :2] / np.maximum(q[:, 2:], 1e-10)
    p *= 1 + cam['dist'][0] * (p*p).sum(1, keepdims=True)
    return p * cam['K'][0, 0] + cam['K'][:2, 2], q[:, 2]


def _cameras(model, count):
    _require(model.num_reg_images() == count and model.num_cameras() == 1,
             'Tracking broke or a cut was detected. Use one continuous shot without zoom')
    images = sorted((model.image(i) for i in model.reg_image_ids()), key=lambda im: im.name)
    first = images[0]
    origin = first.projection_center()
    axes = np.diag([1., -1., -1.]) @ first.cam_from_world().matrix()[:, :3]
    cameras = []
    for i, im in enumerate(images):
        pose = im.cam_from_world().matrix()
        r, t = pose[:, :3], pose[:, 3]
        f, cx, cy, k1 = im.camera.params
        w, h = im.camera.width, im.camera.height
        _require(np.isfinite(pose).all() and np.isfinite(im.camera.params).all()
                 and .3 <= f/max(w, h) <= 2.5 and abs(k1) <= .26
                 and 1 + 3*k1*((w*w+h*h)/(4*f*f)) > .1,
                 'Unreliable intrinsics. Avoid zoom, stabilization crops and fisheye footage')
        # COLMAP locates the first pixel center at (0.5, 0.5), OpenCV at (0, 0).
        cameras.append(dict(index=i, width=w, height=h, R=r @ axes.T, t=r @ origin + t,
                            K=np.array([[f, 0, cx-.5], [0, f, cy-.5], [0, 0, 1]]),
                            dist=np.array([k1, 0., 0., 0., 0.]), ids=[], uv=[]))
    return images, cameras, origin, axes


def _sparse(model, count):
    images, cameras, origin, axes = _cameras(model, count)
    by_id = {im.image_id: (im, cam) for im, cam in zip(images, cameras)}
    points, colors = [], []
    for point_id in sorted(model.point3D_ids()):
        p = model.point3D(point_id)
        track = p.track.elements
        if p.error > 1.6 or len(track) < 3 or len({x.image_id for x in track}) != len(track):
            continue
        for elem in track:
            im, cam = by_id[elem.image_id]
            cam['ids'].append(len(points))
            cam['uv'].append(im.point2D(elem.point2D_idx).xy - .5)
        points.append(axes @ (p.xyz-origin))
        colors.append(p.color)
    xyz = np.array(points, dtype=float).reshape(-1, 3)
    n = len(xyz)
    _require(n >= 160 and np.isfinite(xyz).all(), 'Too few reliable multi-view points')
    first_ray = np.zeros_like(xyz)
    angle = np.zeros(n)
    valid = np.ones(n, bool)
    for cam in cameras:
        ids = cam['ids'] = np.asarray(cam['ids'], dtype=np.int64)
        uv = cam['uv'] = np.asarray(cam['uv']).reshape(-1, 2)
        projected, depth = _project(xyz[ids], cam)
        residual = np.linalg.norm(uv-projected, axis=1)
        valid[ids] &= ((depth > 0) & (residual <= 2.8) & (uv >= 0).all(1)
                       & (uv < [cam['width']-1, cam['height']-1]).all(1))
        rays = xyz[ids] - _center(cam)
        rays /= np.maximum(np.linalg.norm(rays, axis=1, keepdims=True), 1e-12)
        new = ~(first_ray[ids] != 0).any(1)
        first_ray[ids[new]] = rays[new]
        dot = (first_ray[ids] * rays).sum(1)
        angle[ids] = np.maximum(angle[ids], np.degrees(np.arccos(np.clip(dot, -1., 1.))))
    valid &= angle >= 2.
    _require(valid.sum() >= 160 and np.median(angle[valid]) >= 4.,
             'Insufficient triangulation. Move sideways and keep distinctive objects visible')
    remap = np.cumsum(valid) - 1
    for cam in cameras:
        keep = valid[cam['ids']]
        cam['ids'] = remap[cam['ids'][keep]]
        cam['uv'] = cam['uv'][keep]
    xyz = xyz[valid]
    metrics = _evidence(xyz, cameras)
    metrics.update(sparse_points=len(xyz), median_parallax_deg=float(np.median(angle[valid])))
    return xyz, np.asarray(colors, dtype=np.uint8)[valid], cameras, metrics


def _nonplanar(a, b):
    """Require positive support outside a valid planar fit."""
    matrix, fit = cv2.findHomography(a, b, cv2.RANSAC, 3.)
    return (matrix is not None and np.isfinite(matrix).all() and fit is not None
            and fit.mean() < .82 and (fit == 0).sum() >= 14)


def _evidence(points, cameras):
    """Reject cuts, stationary sweeps and weak geometry before adding flow tracks."""
    coverage, shared, errors = [], [], []
    nonplanar = set()
    for i, cam in enumerate(cameras):
        uv = cam['uv']
        _require(len(uv) >= 30, 'Weak camera tracking. Keep textured objects in view')
        hull = cv2.convexHull(uv.astype(np.float32))
        coverage.append(cv2.contourArea(hull) / (cam['width'] * cam['height']))
        proj, _ = _project(points[cam['ids']], cam)
        errors.extend(np.linalg.norm(uv-proj, axis=1))
        for j in range(i+1, min(i+6, len(cameras))):
            other = cameras[j]
            ids, a, b = np.intersect1d(cam['ids'], other['ids'], return_indices=True)
            if j == i+1:
                shared.append(len(ids))
            if len(ids) < 30:
                continue
            # Test the same tracks twice. Fitting the wrong lens can bend
            # a pure pan into apparent depth. Real lens distortion can also
            # bend it in the original pixels, so neither test alone suffices.
            left, right = uv[a], other['uv'][b]
            if not _nonplanar(left, right):
                continue
            pair = [cv2.undistortPoints(xy, view['K'], view['dist'], P=view['K']).reshape(-1, 2)
                    for view, xy in ((cam, left), (other, right))]
            if _nonplanar(*pair):
                nonplanar.add(i)
                break
    _require(min(coverage) >= .035 and np.median(coverage) >= .14,
             'Camera tracking covers too little of the frame')
    _require(min(shared) >= 16, 'Insufficient overlap between adjacent views. Remove cuts')
    _require(len(nonplanar) >= max(2, len(cameras)//6),
             'No reliable depth variation. Avoid pure rotation and flat scenes')
    centers = np.array([_center(cam) for cam in cameras])
    jumps = np.linalg.norm(np.diff(centers, axis=0), axis=1)
    _require(np.median(jumps) > 0 and jumps.max() < 9*np.median(jumps),
             'Discontinuous camera motion. Use one steady, uncut pass')
    _require(np.median(errors) < 1.3 and np.percentile(errors, 90) < 2.2,
             'Reprojection is too uncertain for reconstruction')
    return dict(registered_frames=len(cameras), min_shared_tracks=min(shared),
                median_coverage=float(np.median(coverage)), nonplanar_views=len(nonplanar),
                sparse_median_error_px=float(np.median(errors)),
                sparse_p90_error_px=float(np.percentile(errors, 90)),
                focal_px=float(cameras[0]['K'][0, 0]), radial_k1=float(cameras[0]['dist'][0]))


def _follow(a, b, src, dst, uv):
    """Forward/backward optical flow, initialized by nearby bundle-adjusted tracks."""
    _, ai, bi = np.intersect1d(src['ids'], dst['ids'], return_indices=True)
    shared_a, shared_b = src['uv'][ai], dst['uv'][bi]
    _, idx = cKDTree(shared_a).query(uv, k=3)
    guess = uv + np.median((shared_b - shared_a)[idx], axis=1).astype(np.float32)
    kw = dict(winSize=(17, 17), maxLevel=2, flags=cv2.OPTFLOW_USE_INITIAL_FLOW,
              criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 20, .01))
    tracked, ok, err = cv2.calcOpticalFlowPyrLK(a, b, uv, guess, **kw)
    back, reverse, _ = cv2.calcOpticalFlowPyrLK(b, a, tracked, uv.copy(), **kw)
    good = ((ok.ravel() > 0) & (reverse.ravel() > 0) & (err.ravel() < 14)
            & (np.linalg.norm(back-uv, axis=1) < .65) & (tracked > 2).all(1)
            & (tracked < [b.shape[1]-3, b.shape[0]-3]).all(1))
    return tracked, good


def _triangulate(views, obs):
    """Fit each point to all three rays. Check depth and residuals in every view."""
    centers = np.asarray([_center(v) for v in views])
    rays = []
    for v, xy in zip(views, obs):
        uv = cv2.undistortPoints(xy, v['K'], v['dist']).reshape(-1, 2)
        direction = np.column_stack((uv, np.ones(len(uv)))) @ v['R']
        rays.append(direction / np.linalg.norm(direction, axis=1, keepdims=True))
    rays = np.stack(rays)
    angle = np.linalg.norm(np.cross(rays[0], rays[2]), axis=1)
    # Each projection matrix removes the unobservable along-ray component.
    proj = np.eye(3) - rays[:, :, :, None] * rays[:, :, None, :]
    xyz = np.linalg.solve(proj.sum(0) + np.eye(3)*1e-12,
                          (proj @ centers[:, None, :, None]).sum(0))[:, :, 0]
    keep = np.isfinite(xyz).all(1) & (angle > np.sin(np.deg2rad(3.)))
    for view, xy in zip(views, obs):
        coords, depth = _project(xyz, view)
        keep &= (depth > 0) & (np.linalg.norm(coords-xy, axis=1) < .95)
    return xyz, keep


def _flow_neighbor(cameras, xyz, i, direction):
    """Very short frame intervals need a wider baseline for useful depth."""
    source = cameras[i]
    selected = i + direction
    for gap in (1, 2, 3):
        other = i + direction*gap
        if not 0 <= other < len(cameras):
            break
        shared = np.intersect1d(source['ids'], cameras[other]['ids'])
        if len(shared) < 16:
            break
        selected = other
        u = xyz[shared] - _center(source)
        v = xyz[shared] - _center(cameras[other])
        sine = np.linalg.norm(np.cross(u, v), axis=1)
        sine /= np.maximum(np.linalg.norm(u, axis=1)*np.linalg.norm(v, axis=1), 1e-12)
        if np.median(sine) >= np.sin(np.deg2rad(2.)):
            break
    return selected


def _densify(folder, cameras, xyz, colors):
    """Independently track corners over local triples with confirmed poses.

    Auxiliary points never help a weak sequence pass the SfM acceptance checks.
    Only measured correspondences are added. No filled-in depths or invented UVs.
    """
    chunks, rgb, count = [xyz], [colors], len(xyz)
    additions = [[] for _ in cameras]
    # Limit CPU cost and retained points even for long input sequences.
    last = len(cameras)-2
    for i in np.linspace(1, last, min(last, 24), dtype=int):
        indices = (_flow_neighbor(cameras, xyz, i, -1), i, _flow_neighbor(cameras, xyz, i, 1))
        views = [cameras[j] for j in indices]
        images = [cv2.imread(str(folder / f"{v['index']:04}.png")) for v in views]
        gray = [cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (5, 5), 1.) for im in images]
        uv = cv2.goodFeaturesToTrack(gray[1], maxCorners=4800, qualityLevel=.004,
                                     minDistance=5, blockSize=5)
        if uv is None:
            continue
        uv = uv.reshape(-1, 2)
        left, a = _follow(gray[1], gray[0], views[1], views[0], uv)
        right, b = _follow(gray[1], gray[2], views[1], views[2], uv)
        if not (a & b).any():
            continue
        tracks = [q[a & b] for q in (left, uv, right)]
        pts, ok = _triangulate(views, tracks)
        if not ok.any():
            continue
        # Use a median color across views to reduce view-dependent highlights.
        samples = []
        for im, coords in zip(images, tracks):
            x, y = np.rint(coords[ok]).astype(int).T
            samples.append(im[y, x, ::-1])
        rgb_samples = np.asarray(samples, dtype=float)
        reliable = np.ptp(rgb_samples, axis=0).mean(axis=1) < 58
        ok[ok] = reliable
        if not ok.any():
            continue
        ids = np.arange(count, count+int(ok.sum()))
        for j, q in zip(indices, tracks):
            additions[j].append((ids, q[ok]))
        count += len(ids)
        chunks.append(pts[ok])
        rgb.append(np.median(rgb_samples[:, reliable], axis=0).astype(np.uint8))
    for cam, extra in zip(cameras, additions):
        for column, key in enumerate(('ids', 'uv')):
            cam[key] = np.concatenate([cam[key]] + [track[column] for track in extra])
    return np.concatenate(chunks), np.concatenate(rgb)


def solve_frames(frames, work_dir, *, focal_px=None):
    """Recover relative 3D geometry, RGB samples, camera poses and observed tracks.

    Pass a chronological list of JPEG paths. Each returned camera has the original
    zero-based index, width, height, K, dist=[k1,0,0,0,0], R, t, and aligned ids
    and uv arrays. ids indexes rows of the global points and colors arrays.
    A known focal length in pixels refers to the supplied JPEG resolution.
    """
    work_dir = Path(work_dir)
    work_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='solve-', dir=work_dir) as tmp:
        folder = Path(tmp) / 'frames'
        folder.mkdir()
        log_level, threads = colmap.logging.minloglevel, cv2.getNumThreads()
        try:
            colmap.logging.minloglevel = int(colmap.logging.WARNING)
            cv2.setNumThreads(min(4, max(1, threads)))
            size = _stage(frames, folder)
            if focal_px is not None:
                _require(type(focal_px) in (float, int) and .3 <= focal_px/max(size) <= 2.5,
                         'Invalid focal length for the supplied resolution')
            model = _map(folder, size, focal_px)
            xyz, colors, cameras, metrics = _sparse(model, len(frames))
            xyz, colors = _densify(folder, cameras, xyz, colors)
        except (RuntimeError, cv2.error, np.linalg.LinAlgError) as exc:
            raise ValueError('Reconstruction failed. Check image quality and overlap') from exc
        finally:
            colmap.logging.minloglevel = log_level
            cv2.setNumThreads(threads)
        metrics.update(input_frames=len(frames), points=len(xyz),
                       flow_points=len(xyz)-metrics['sparse_points'],
                       observations=sum(len(cam['ids']) for cam in cameras))
        return dict(points=xyz, colors=colors, cameras=cameras, metrics=metrics)
