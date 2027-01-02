"""Optional geometry worker. Only normalized arrays enter its private working directory."""
import json
from pathlib import Path
import sys

if __name__ == '__main__':
    from _exit_with_parent import exit_with_parent
    exit_with_parent('open3d-geometry')

import numpy as np
import open3d as o3d
from scipy.spatial import cKDTree


def cloud(xyz):
    return o3d.geometry.PointCloud(o3d.utility.Vector3dVector(xyz))


def partition(xyz, held):
    if xyz.ndim != 2 or xyz.shape[1] != 3 or len(xyz) > 250000 or not np.isfinite(xyz).all():
        raise ValueError("Invalid cloud")
    if np.max(np.abs(xyz), initial=0) > 1000:
        raise ValueError("Invalid local coordinates")
    # Split by spatial cells so repeated samples of one point do not leak
    # into both fitting and checking. No dependence on the GLB vertex order.
    cell = np.floor(xyz / .061).astype(np.int64)
    keep = (cell @ [73856093, 19349663, 83492791]) % 5 != held
    return cloud(xyz[keep]).voxel_down_sample(.034), np.asarray(cloud(xyz[~keep]).voxel_down_sample(.034).points)


def apply(points, transform):
    return points @ transform[:3, :3].T + transform[:3, 3]


def normals(points):
    points.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=.13, max_nn=32))
    return np.asarray(points.normals)


def refine(moving, reference):
    """The caller has already applied the accepted wall seed. Return a small
    y-up adjustment only. Neither scale nor floor height may be changed."""
    source, a = partition(moving, 0)
    target, b = partition(reference, 1)
    if min(len(a), len(b), len(source.points), len(target.points)) < 120:
        return None
    n = normals(target)
    m = normals(source)
    p, q = np.asarray(source.points), np.asarray(target.points)
    pa, qb = cKDTree(p), cKDTree(q)
    # Refuse a single wall or a corridor with no end constraints. Only normals
    # supported by a nearby sample on the other side count.
    near = pa.query(q)[0] < .09
    if near.sum() < 120:
        return None
    walls = n[near][:, [0, 2]]
    if np.linalg.eigvalsh(walls.T @ walls / len(walls))[0] < .04:
        return None
    icp = o3d.pipelines.registration
    result = icp.registration_icp(source, target, .10, np.eye(4),
        icp.TransformationEstimationPointToPlane(icp.TukeyLoss(.055)),
        icp.ICPConvergenceCriteria(max_iteration=30))
    raw = result.transformation
    if not np.isfinite(raw).all() or result.fitness < .45 or raw[1, 1] < .9999:
        return None
    yaw = np.arctan2(raw[0, 2], raw[0, 0])
    delta = np.eye(4)
    delta[0, 0] = delta[2, 2] = np.cos(yaw)
    delta[0, 2], delta[2, 0] = np.sin(yaw), -np.sin(yaw)
    # Rotation about the room centre also translates the Place origin. Keep
    # the ICP displacement at the median of the fitting voxels when dropping
    # pitch and roll. Holdout points must not influence the pivot.
    pivot = np.median(p, axis=0)
    step = raw[:3, :3] @ pivot + raw[:3, 3] - pivot
    delta[[0, 2], 3] = (pivot + step - delta[:3, :3] @ pivot)[[0, 2]]
    if (abs(yaw) > np.deg2rad(2) or np.linalg.norm(step) > .08
            or np.linalg.norm(delta[:3, 3]) > 1.):
        return None

    def check(points, tree, ns, change):
        dist, idx = tree.query(points)
        valid = dist < .08
        # Fixed correspondences for the entire comparison. Moving a difficult
        # point out of range must never improve the reported residual.
        if valid.mean() < .45 or valid.sum() < 100:
            return None
        lhs = points[valid]
        rhs = tree.data[idx[valid]]
        normals = ns[idx[valid]]
        def error(pts):
            return np.mean(np.sum((pts - rhs) * normals, axis=1)**2)
        shifted = apply(points, change)
        after = tree.query(shifted)[0]
        if (after < .08).mean() + .002 < valid.mean() or np.mean(np.minimum(after, .10)**2) > np.mean(np.minimum(dist, .10)**2) + 1e-6:
            return None
        prev, new = error(lhs), error(shifted[valid])
        return (prev, new, min(valid.mean(), (after < .08).mean()), int(valid.sum())) if new < prev else None

    forward = check(a, qb, n, delta)
    reverse = check(b, pa, m, np.linalg.inv(delta))
    if not forward or not reverse:
        return None
    before, after = np.sqrt(np.mean([forward[:2], reverse[:2]], axis=0))
    if after > .035 or before - after < .0001:
        return None
    return dict(delta=delta.T.ravel().tolist(), pivotXZ=pivot[[0, 2]].tolist(),
                beforeM=before, residualM=after,
                overlap=min(forward[2], reverse[2]), samples=forward[3]+reverse[3])


def read_xyz(name):
    return np.fromfile(name + '.f32', dtype='<f4').reshape(-1, 3).astype(float)


FINE_M = .032
COARSE_M = .04
TRUNC_M = .14
MAX_FACES = 500000
# Two triangles per sample cell on a plane, scaled by the finer grid area.
# This estimate can only skip the fine attempt. Always enforce the real caps.
MAX_FINE_SAMPLES = int(MAX_FACES / (2 * (COARSE_M / FINE_M)**2))


class SurfaceBudget(ValueError):
    """A smaller grid may fit. Never retry invalid input or a runtime failure."""


def reserve_blocks(blocks, depth, pose, fx, fy, cx, cy, voxel_m=COARSE_M):
    """Bound allocation before integration. Each sampled point can touch up
    to eight 16³ voxel blocks. Include a small margin for float conversion."""
    step = depth[::4, ::4]
    y, x = np.nonzero(step)
    z = step[y, x] * .001
    rays = np.column_stack([(4*x + .5-cx)*z/fx, -(4*y + .5-cy)*z/fy, -z])
    points = apply(rays, pose)
    block_m = 16 * voxel_m
    margin = TRUNC_M + .001
    lower = np.floor((points-margin)/block_m).astype(np.int64)
    upper = np.floor((points+margin)/block_m).astype(np.int64)
    # Intrinsic and pose bounds keep the axis spans below 512 blocks.
    for i in range(8):
        side = [bool(i & bit) for bit in (1, 2, 4)]
        keys = np.where(side, upper, lower) @ [1, 512, 512**2]
        blocks.update(np.unique(keys).tolist())
        if len(blocks) > 2500:
            raise SurfaceBudget("TSDF volume budget")


def fuse(folder):
    """Scalable TSDF, geometry only. Transfer colour solely from nearby
    registered samples. A separate review layer, never extra measurements."""
    frames = json.loads((folder/'frames.json').read_text())
    if not 2 <= len(frames) <= 48:
        raise ValueError("Invalid frame count")
    ref = np.fromfile(folder/'observed.f32', dtype='<f4').reshape(-1, 3)
    if not 100 <= len(ref) <= 4000000:
        raise ValueError("Mesh budget")
    support = cKDTree(ref)
    if len(ref) <= MAX_FINE_SAMPLES:
        try:
            integrate(folder, frames, support, FINE_M)
            return
        except SurfaceBudget:
            # Release the finer volume and its arrays before allocating again.
            pass
    integrate(folder, frames, support, COARSE_M)


def calibrated_depth(folder, i, frame):
    w, h, fx, fy, cx, cy, transform = frame
    pose = np.asarray(transform, dtype=float)
    if (not 1 <= w*h <= 1048576 or not min(w,h) > 0
            or not .25*w < fx < 10*w or not .25*h < fy < 10*h
            or not 0 <= cx <= w or not 0 <= cy <= h
            or pose.shape != (4,4) or not np.isfinite(pose).all()
            or np.max(np.abs(pose[:3,3])) > 50
            or not np.allclose(pose[3], [0,0,0,1])
            or not np.allclose(pose[:3,:3].T @ pose[:3,:3], np.eye(3), atol=1e-4)):
        raise ValueError("Invalid calibrated view")
    depth = np.fromfile(folder/f'{i}.u16', dtype='<u2').reshape(h, w)
    if depth.size != w*h or depth.max() > 6000 or np.linalg.det(pose[:3,:3]) < .999:
        raise ValueError("Invalid volume input")
    return pose, depth


def followup_depth(folder, *, floor=False, sweep=False, parallax=False):
    path = folder / ('parallax' if parallax else 'sweep' if sweep else 'floor' if floor else 'followup')
    if not path.is_dir():
        return []
    frames = json.loads((path / 'frames.json').read_text())
    if not 2 <= len(frames) <= (18 if sweep or parallax else 4 if floor else 12):
        raise ValueError("Invalid supplemental frame count")
    for i, frame in enumerate(frames):
        pose, _ = calibrated_depth(path, i, frame)
        if floor and pose[1, 2] < .70:
            raise ValueError('Expected downward depth')
        if parallax and not -.85 <= pose[1, 2] < -.70:
            raise ValueError("Expected oblique depth")
        if not floor and not parallax and pose[1, 2] > -.85:
            raise ValueError("Expected upward depth")
    return frames


def optional_depth(folder, *, floor=False, sweep=False, parallax=False):
    """A rejected return must never suppress the original calibrated walk."""
    try:
        return followup_depth(folder, floor=floor, sweep=sweep, parallax=parallax)
    except (OSError, TypeError, ValueError, OverflowError, KeyError):
        return []


def checkpoint_surface(folder, vertices, triangles, colors, voxel_m, *, detailed=False):
    """Publish only complete, supported geometry within this invocation.
    Keep a successful fine result if refinement retries at a coarser scale.
    Failure to cache must not prevent a normal solve.
    """
    # Each stage is an atomic directory on the same filesystem. A killed
    # refinement cannot damage the earlier lower-cost snapshot.
    name = 'checkpoint-detail' if detailed else 'checkpoint'
    ready = folder/name
    temp = folder/(name + '.tmp')
    try:
        if ready.exists():
            return
        temp.mkdir(mode=0o700)
        vertices.astype('<f4').tofile(temp/'vertices.f32')
        triangles.astype('<u4').tofile(temp/'faces.u32')
        colors.astype('<u4').tofile(temp/'colors.u32')
        (temp/'fusion.json').write_text(json.dumps(dict(voxelM=voxel_m, truncationM=TRUNC_M)))
        temp.rename(ready)
    except OSError:
        # The parent removes the entire private workspace, including partials.
        pass


def integrate(folder, frames, support, voxel_m):
    volume = o3d.pipelines.integration.ScalableTSDFVolume(
        voxel_length=voxel_m, sdf_trunc=TRUNC_M,
        color_type=o3d.pipelines.integration.TSDFVolumeColorType.NoColor,
        depth_sampling_stride=4)
    blocks = set()
    for i, frame in enumerate(frames):
        w, h, fx, fy, cx, cy, _ = frame
        pose, depth = calibrated_depth(folder, i, frame)
        # Open3D places pixel centres on integers and looks along +Z with Y down.
        k = o3d.camera.PinholeCameraIntrinsic(w, h, fx, fy, cx-.5, cy-.5)
        extrinsic = np.diag([1., -1., -1., 1.]) @ np.linalg.inv(pose)
        reserve_blocks(blocks, depth, pose, fx, fy, cx, cy, voxel_m)
        rgbd = o3d.geometry.RGBDImage.create_from_color_and_depth(
            o3d.geometry.Image(np.zeros((h, w, 3), dtype=np.uint8)),
            o3d.geometry.Image(depth), depth_scale=1000., depth_trunc=6.)
        volume.integrate(rgbd, k, extrinsic)
    surface = volume.extract_triangle_mesh()
    del volume
    v = np.asarray(surface.vertices)
    if len(v) > 750000:
        raise SurfaceBudget("Mesh budget")
    distance, ids = support.query(v)
    faces = np.asarray(surface.triangles)
    faces = faces[(distance[faces] <= .055).all(axis=1)]
    if not 20 <= len(faces) <= MAX_FACES:
        raise SurfaceBudget("Supported surface outside face budget")
    used, inverse = np.unique(faces.ravel(), return_inverse=True)
    from open3d_detail import CaptureViews, recover_detail
    checkpoint_surface(folder, v[used], inverse.reshape(-1, 3), ids[used], voxel_m)
    # Only the primary and repeated overhead walks retain evidence.
    # Keep these local so a coarse retry, another room, or a different
    # account can never reuse measurements from an earlier attempt.
    frames = CaptureViews(folder, frames)
    points, triangles, colors = recover_detail(
        folder, frames, support, v[used], inverse.reshape(-1, 3), voxel_m, ids[used], MAX_FACES)
    if len(triangles) > len(faces):
        checkpoint_surface(folder, points, triangles, colors, voxel_m, detailed=True)
    from open3d_completion import complete_detail
    accepted, guide, metadata = [], {}, dict(voxelM=voxel_m, truncationM=TRUNC_M)
    points, triangles, colors = complete_detail(
        folder, frames, support, points, triangles, colors, len(faces), MAX_FACES,
        followup=CaptureViews(folder/'followup', optional_depth(folder)), accepted=accepted,
        floor=optional_depth(folder, floor=True),
        sweep=optional_depth(folder, sweep=True), parallax=optional_depth(folder, parallax=True),
        guide=guide, metadata=metadata)
    points.astype('<f4').tofile(folder/'vertices.f32')
    colors.astype('<u4').tofile(folder/'colors.u32')
    triangles.astype('<u4').tofile(folder/'faces.u32')
    if guide:
        (folder / 'floor-guide.json').write_text(json.dumps(guide, allow_nan=False))
    if accepted:
        metadata["followupFrames"] = accepted[0]
    (folder/'fusion.json').write_text(json.dumps(metadata))


if __name__ == '__main__':
    if sys.argv[1] == 'align':
        answer = refine(read_xyz('moving'), read_xyz('reference'))
        Path('result.json').write_text(json.dumps(answer, allow_nan=False))
    elif sys.argv[1] == 'fuse':
        fuse(Path.cwd())
    else:
        raise ValueError("Unknown task")
