"""Offline depth-boundary guidance and optional local MoGe comparison on calibrated sweeps."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import time

import cv2
import numpy as np

from feedforward_depth import depth_candidate
from mapanything_geometry import EDGE, GAP, surface_hints
import webxr_stereo as st
from webxr_stereo import require

# Research inputs only. No implicit model downloads or worker registration.
CHECKPOINTS = {
    "microsoft/moge-2-vits-normal": ("3e105a1bb4e1b8e432f7533703854b9397fd8905",
        "79a16621928c2bf0ed04659218c55c01075e950507f40bb3332fb4c873d3e1dc"),
    "microsoft/moge-3-vitl": ("cad1078e31a8f138e2d36af43f456832294eb814",
        "9b41b7b9f65ad80aab7ad686f5e9cc0d1fd33f1964022618dfbcd52fc1fb7925"),
}


def model_identity(model):
    revision, checkpoint = CHECKPOINTS[model]
    return dict(model=model, revision=revision, checkpointSha256=checkpoint, method="moge",
                mode="calibrated", groupSize=1, measured=False, experimental=True)


def field_of_view(lens):
    w, h = lens["width"], lens["height"]
    require(abs(lens["cx"] - w/2) < .01 and abs(lens["cy"] - h/2) < .01
            and np.isclose(lens["fx"], lens["fy"], rtol=1e-4) and lens["fx"] > 0,
            "Rectify an off-axis or non-square lens before prediction")
    return float(np.rad2deg(2*np.arctan(w/(2*lens["fx"]))))


def masked_z(depth, valid):
    z, mask = np.asarray(depth, dtype="<f4"), np.asarray(valid)
    require(mask.dtype == np.bool_ and mask.shape == z.shape and z.ndim == 2, "Need depth validity")
    return np.where(mask & np.isfinite(z) & (z > 0) & (z <= 20), z, np.float32(0))


def next_view(depth, k, stereo=None):
    """Suggest one supported vertical occlusion. Never certify the occluded surface."""
    hints, counts = surface_hints(depth, k)
    h, w = depth.shape
    result = dict(counts=counts, suggestion=None, measured=False)
    if min(h, w) < 48:
        return result
    # Predictions may suppress depth on silhouettes. Look across that excluded
    # band, requiring locally stable surfaces on both sides of the boundary.
    z = masked_z(depth, np.ones(depth.shape, bool))
    span = max(5, w // 32)
    left, right = z[:, :-2*span], z[:, 2*span:]
    status = hints[:, span:-span, 3]
    valid = ((np.minimum(left, right) > .15) & ((status == EDGE) | (status == GAP))
             & (np.abs(left - z[:, 3:3-2*span]) < .04 * left)
             & (np.abs(right - z[:, 2*span-3:-3]) < .04 * right))
    diff = np.subtract(right, left, where=valid, out=np.zeros_like(left, dtype=float))
    radius = max(4, h // 36)
    if stereo is not None:
        require(stereo.shape == z.shape, "Need registered stereo")
        # Check two small windows against independent precision stereo. A bare
        # model edge can also be a gradual incline or an invalid sky pixel.
        good = np.isfinite(stereo) & (stereo > .15) & (stereo <= 20)
        def box(a):
            return cv2.boxFilter(a, -1, (7, 7), normalize=False, borderType=cv2.BORDER_CONSTANT)
        count = box(good.astype(np.float32))
        observed = np.where(good, stereo, 0.).astype(np.float32)
        average = box(observed)/np.maximum(count, 1)
        variance = box(observed**2)/np.maximum(count, 1) - average**2
        stable = (count >= 6) & (variance <= .025**2)
        verified = stable[:, :-2*span] & stable[:, 2*span:]
        delta = average[:, 2*span:] - average[:, :-2*span]
    best = 0
    for direction, sign in (("right", 1), ("left", -1)):
        jumps = sign*diff > np.maximum(.10, .08*np.minimum(left, right))
        support = cv2.boxFilter(jumps.astype(np.float32), -1, (9, 2*radius+1),
                                normalize=False, borderType=cv2.BORDER_CONSTANT)
        if stereo is not None:
            jumps &= verified & (sign*delta > .125)
        support[~jumps] = 0
        support[:h//10] = support[-(h//10):] = 0
        support[:, :w//10] = support[:, -(w//10):] = 0
        y, x = np.unravel_index(support.argmax(), support.shape)
        if support[y, x] <= best or support[y, x] < radius*2:
            continue
        if (sign*diff[y-radius:y+radius+1, x-4:x+5] > .10).any(axis=1).sum() < radius * 1.5:
            continue
        best = int(support[y, x])
        result["suggestion"] = dict(pixel=[int(x)+span, int(y)], side=direction, supportPixels=best, span=span,
                                    reason="depth-edge", stereoChecked=stereo is not None, requiresNewPhoto=True)
    return result


def wider_hint(depth, stereo):
    """A proposed second look only. Require independent stereo support on
    two stable faces, never fill a hole or promote a prediction to depth."""
    require(stereo.shape == depth.shape and depth.ndim == 2, 'Need registered stereo')
    h, w = depth.shape
    if min(h, w) < 96:
        return None
    good = np.isfinite(stereo) & (stereo > .15) & (stereo <= 20)
    if good.sum() < 32:
        return None
    def box(array, window=(9, 9)):
        return cv2.boxFilter(array.astype('float32'), -1, window, normalize=False, borderType=cv2.BORDER_CONSTANT)
    count = box(good)
    raw = np.where(good, stereo, 0.)
    observed = box(raw)/np.maximum(count, 1)
    variance = box(raw*raw)/np.maximum(count, 1) - observed**2
    stable = (count >= 8) & (variance <= .035**2)
    z = masked_z(depth, depth > .15)
    # Reject smooth predicted ramps. Compare a shorter inner span with
    # the endpoints and require a persistent step in the same direction.
    best, result = 0, None
    for span in sorted({max(6, w//d) for d in (64, 32, 24, 16, 12, 10, 8)}):
        left, right = z[:, :-2*span], z[:, 2*span:]
        u, v = observed[:, :-2*span], observed[:, 2*span:]
        diff, delta = right-left, v-u
        third = span//3
        inner_left, inner_right = z[:, third:third-2*span], z[:, 2*span-third:-third]
        # Compare the inward slopes against the slope across the full span.
        # An absent inner sample may indicate a masked silhouette. Keep it
        # only when both independently backed endpoints have clear depth.
        bound = .42*third/span*np.abs(diff)
        edge = ((np.minimum(left, right) > .15) &
                ((inner_left == 0) | (np.abs(inner_left-left) < bound)) &
                ((inner_right == 0) | (np.abs(inner_right-right) < bound)) &
                (np.abs(diff) > np.maximum(.15, .10*np.minimum(left, right))))
        valid = (stable[:, :-2*span] & stable[:, 2*span:] &
                 (np.abs(delta) > .18) & (np.abs(right*u-left*v) < .1*np.maximum(right*u, left*v)))
        for direction, sign in (('left', -1), ('right', 1)):
            jumps = edge & (sign*diff > 0)
            hits = valid & jumps & (sign*delta > 0)
            if not hits.any():
                continue
            support = box(jumps, (5, 21))
            # A lone pair of windows cannot establish a vertical boundary.
            nearby = box(hits, (5, 31)) - box(hits, (5, 17))
            support[~hits | (nearby < 1)] = 0
            support[:h//10] = support[-(h//10):] = 0
            support[:, :w//10] = support[:, -(w//10):] = 0
            y, x = np.unravel_index(support.argmax(), support.shape)
            if support[y, x] < 80 or support[y, x] <= best:
                continue
            best = int(support[y, x])
            result = dict(pixel=[int(x)+span, int(y)], side=direction, supportPixels=best, span=span,
                          reason='paired-stereo-edge', stereoChecked=True, requiresNewPhoto=True, measured=False)
    return result


def read_moge(predictions, sources):
    """Optional frozen local predictions, bound to the exact posed RGB inputs.
    No model import, weight lookup or inference is performed by this reader."""
    raw = st.read(predictions/'predictions.json', limit=1 << 20)
    info = json.loads(raw)
    model = info.get('model')
    require(info.get('schemaVersion') == 1 and model in CHECKPOINTS, 'Expected pinned MoGe predictions')
    pin = model_identity(model)
    require(all(info.get(k) == v and type(info[k]) is type(v) for k, v in pin.items()),
            'Unexpected MoGe identity')
    frames = info['frames']
    require(len(frames) == len(sources) == 12, 'Expected four complete triplets')
    depths = {}
    for source, frame in zip(sources, frames):
        i = source['index']
        name = f'kf-{i:05d}'
        require(source['file'] == name+'.jpg' and 'inputDepthSha256' not in frame and
                all(frame.get(k) == source[k] for k in ('file', 'imageSha256', 'captureSha256')),
                'Mixed, stale or depth-conditioned MoGe input')
        values = st.read(predictions/(name+'.f32'), limit=4 << 20)
        require(sha256(values).hexdigest() == frame['depthSha256'], 'Stale MoGe prediction')
        depth = np.frombuffer(values, '<f4').reshape(source['height'], source['width'])
        require(np.isfinite(depth).all() and depth.min() >= 0 and depth.max() <= 20, 'Invalid MoGe depth')
        depths[i] = depth
    return depths, dict(**pin, predictionsSha256=sha256(raw).hexdigest())


def rank_views(rows, depths, anchors, groups):
    """Shadow evaluation only. Estimate reobservable gaps, never depth or safe travel.

    Project the anchor into two virtual cameras one more lateral baseline
    beyond the sweep. Score only pixels lacking precision stereo near a
    supported patch. Unknown regions and newly revealed surfaces earn no credit.
    """
    if not anchors:
        return []
    require(len({(r['arRunId'], r['epoch']) for r in rows}) == 1 and
            all(r['scaleMode'] == 'webxr-metric' and not r.get('poseUnavailable') for r in rows),
            'Expected one metric tracking frame')
    cameras = {r['index']: st.camera(r) for r in rows}
    choices = []
    for a, i, b in groups:
        if i not in anchors:
            continue
        k, pos, rot = cameras[i]
        lateral = {j: float((p-pos) @ rot[:, 0]) for j, (_, p, r) in cameras.items()
                   if r[:, 2] @ rot[:, 2] > .8}
        if lateral.get(a, 0) * lateral.get(b, 0) >= 0:
            continue
        depth, stereo = depths[i], anchors[i]
        require(depth.shape == stereo.shape, 'Need registered stereo')
        common = (depth > .15) & (stereo > .15) & (stereo <= 20)
        if common.sum() < 128:
            continue
        scale = float(np.median(stereo[common] / depth[common]))
        if not .5 <= scale <= 2:
            continue
        z = masked_z(depth * scale, depth > .15)
        reliable = common & (np.abs(z-stereo) <= .1 * stereo)
        if reliable.sum() < max(128, .5 * common.sum()):
            continue
        # Stay close to trusted samples, outside their 7x7 footprints,
        # and exclude holes and depth breaks in the predicted surface.
        near = cv2.dilate(reliable.astype('uint8'), np.ones((41, 41), 'uint8'))
        covered = cv2.dilate((stereo > 0).astype('uint8'), np.ones((7, 7), 'uint8'))
        kernel = np.ones((5, 5), 'uint8')
        smooth = cv2.dilate(z, kernel) - cv2.erode(z, kernel) < .04 * z
        gap = (near > 0) & (covered == 0) & smooth
        y, x = np.nonzero(z > .15)
        values = z[y, x]
        h, w = z.shape
        for j in (a, b):
            shift = 2 * lateral[j]
            baseline = min(abs(shift-other) for other in lateral.values())
            if baseline < .055 or abs(shift) > .5:
                continue
            # Pure horizontal translation leaves row and camera Z unchanged.
            # Z-buffer every surface before counting a projected gap once.
            u = np.rint(x - k[0, 0] * shift / values).astype(int)
            inside = (u >= 0) & (u < w)
            dest = y*w + u
            front = np.full(h*w, np.inf, dtype=values.dtype)
            np.minimum.at(front, dest[inside], values[inside])
            keep = inside & gap[y, x] & (k[0, 0] * baseline / values >= 2)
            pixels = dest[keep]
            visible = np.unique(pixels[values[keep] == front[pixels]]).size
            if visible:
                choices.append(dict(index=i, side='right' if shift > 0 else 'left',
                    offsetM=abs(shift), baselineM=baseline, expectedVisibleFraction=visible/(h*w),
                    requiresNewPhoto=True, measured=False))
    return sorted(choices, key=lambda c: (-c['expectedVisibleFraction'], -c['baselineM'], c['index'], c['side']))


def guide(session, predictions, *, include_model_only=False, rank=False, advisor=False, moge=None):
    from mapanything_support import load_inputs
    from mapanything_worker import MODEL
    groups, depths, sources, fingerprint = load_inputs(session, predictions)
    rows = st.records(session)
    shadow = None
    comparison = dict(status='unrun')
    if moge is not None:
        for source in sources:
            field_of_view(rows[source['index']]['intrinsics'])
        shadow, identity = read_moge(moge, sources)
        comparison = dict(status='recorded', **identity)
    try:
        accepted, _ = st.solve_sweeps(session, groups, precision=True)
    except st.NoSupport:
        accepted = []
    anchors = {s.rows[1]['index']: s.depth for s in accepted}
    frames = []
    for i, z in depths.items():
        k = st.camera(rows[i])[0]
        stereo = anchors.get(i, np.zeros_like(z))
        item = dict(index=i, **next_view(z, k, stereo))
        if include_model_only:
            item["modelOnly"] = next_view(z, k)["suggestion"]
        # Lock the abstention cohort before comparing either advisor.
        # Neither arm changes the first-pass response or certifies a target.
        if (advisor or shadow is not None) and item['suggestion'] is None:
            item['mapAdvisor'] = wider_hint(z, stereo)
            if shadow is not None:
                item['mogeAdvisor'] = wider_hint(shadow[i], stereo)
        frames.append(item)
    report = dict(predictionsSha256=fingerprint, frames=frames)
    if advisor or shadow is not None:
        report.update(model=MODEL, measured=False, moge=comparison)
    if rank:
        selected = [rows[i] for group in groups for i in group]
        report["shadowViews"] = rank_views(selected, depths, anchors, groups)
    return report


def load_model(name, path, device):
    require(path.is_file() and not path.is_symlink(), "Expected local checkpoint")
    with path.open("rb") as stream:
        digest = sha256()
        while chunk := stream.read(1 << 20):
            digest.update(chunk)
    require(digest.hexdigest() == CHECKPOINTS[name][1], "Unrecognized MoGe checkpoint")
    if name == "microsoft/moge-3-vitl":
        from moge.model.v3 import MoGeModel
    else:
        from moge.model.v2 import MoGeModel
    import torch
    network = MoGeModel.from_pretrained(str(path.resolve())).to(device).eval()

    @torch.inference_mode()
    def predict(image, fov):
        rgb = torch.from_numpy(np.array(image)).permute(2, 0, 1).to(device, dtype=torch.float32) / 255
        output = network.infer(rgb, fov_x=fov, apply_mask=False, use_fp16=False)
        return masked_z(output["depth"].cpu().numpy(), output["mask"].cpu().numpy())
    return predict


def predict_sweep(session, out, name, path, device):
    rows = st.records(session)
    require(len(rows) == 12, "Expected four triplets")
    fovs = {i: field_of_view(row["intrinsics"]) for i, row in rows.items()}
    predict = load_model(name, path, device)
    out.mkdir(mode=0o700)
    frames = []
    for i, row in rows.items():
        require(row["file"] == f"kf-{i:05d}.jpg", "Unexpected source file")
        raw = st.read(session / row["file"])
        start = time.perf_counter()
        depth = depth_candidate(row, raw, lambda image: predict(image, fovs[i]))
        ms = round(1000*(time.perf_counter() - start), 2)
        data = depth.astype("<f4").tobytes()
        (out / f"kf-{i:05d}.f32").write_bytes(data)
        capture = json.dumps(row, sort_keys=True, allow_nan=False).encode()
        frames.append(dict(file=row["file"], imageSha256=sha256(raw).hexdigest(),
                           captureSha256=sha256(capture).hexdigest(), depthSha256=sha256(data).hexdigest(),
                           valid=int(np.count_nonzero(depth)), elapsedMs=ms))
    result = dict(schemaVersion=1, device=device, frames=frames, **model_identity(name))
    (out / "predictions.json").write_text(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    subs = cli.add_subparsers(dest="command", required=True)
    hints = subs.add_parser("guide")
    hints.add_argument("session", type=Path)
    hints.add_argument("predictions", type=Path)
    hints.add_argument("--rank-views", action="store_true",
                       help="Offline only, rank hypothetical photo offsets by projected stereo gaps")
    hints.add_argument("--advisor", action="store_true", help="Evaluate paired edges on abstained views only")
    hints.add_argument("--moge", type=Path, help="Compare frozen MoGe predictions for this same session")
    infer = subs.add_parser("moge")
    infer.add_argument("session", type=Path)
    infer.add_argument("out", type=Path)
    infer.add_argument("model", choices=CHECKPOINTS)
    infer.add_argument("checkpoint", type=Path)
    infer.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    args = cli.parse_args()
    if args.command == "guide":
        print(json.dumps(guide(args.session, args.predictions, rank=args.rank_views,
                               advisor=args.advisor, moge=args.moge), allow_nan=False))
    else:
        predict_sweep(args.session, args.out, args.model, args.checkpoint, args.device)
