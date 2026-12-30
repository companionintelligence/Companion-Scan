"""Fuse repeated views before any annotations are opened for scoring."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import uuid

import cv2
import numpy as np
from views import ROOT, cameras, W, H, projected, rotation, basis


def mask_for(row):
    if "maskBits" in row:
        bits = np.frombuffer(base64.b64decode(row["maskBits"]), dtype="u1")
        grid = np.unpackbits(bits, bitorder="little").reshape(160, 160)
        mask = cv2.resize(grid[20:140], (W, H), interpolation=cv2.INTER_NEAREST)
    else:
        mask = cv2.imdecode(np.frombuffer(base64.b64decode(row["mask"]), dtype="u1"), 0)
    assert mask.shape == (H, W)
    return projected((mask > 0).astype("u1"), row["view"])


def overlap(a, b):
    intersection = cv2.countNonZero(cv2.bitwise_and(a, b))
    return intersection / max(1, cv2.countNonZero(a) + cv2.countNonZero(b) - intersection)


def clusters(rows, single, anchor=False):
    # Greedy association by projected mask IoU. Never give repeated proposals in
    # one view an extra vote, including when several models see the same frame.
    groups = []
    for row in sorted(rows, key=lambda r: (anchor and r["view"] != 0, -r["confidence"])):
        if single and row["view"] != 0:
            continue
        mask = mask_for(row)
        if cv2.countNonZero(mask) < 144:
            continue
        label = row["label"]
        existing = [(overlap(mask, g["mask"]), j) for j, g in enumerate(groups) if g["label"] == label]
        iou, index = max(existing, default=(0, None))
        if iou < .42:
            groups.append(dict(label=label, mask=mask, confidence=row["confidence"],
                               base=row["confidence"] if row["view"] == 0 else 0,
                               views={row["view"]: mask}))
        else:
            g = groups[index]
            g["views"].setdefault(row["view"], mask)
            g["confidence"] = max(g["confidence"], row["confidence"])
    for g in groups:
        masks = list(g["views"].values())
        primary = anchor and 0 in g["views"]
        if g["confidence"] < .20 or (not single and not primary and len(masks) == 1 and g["confidence"] < .45):
            continue
        # Prefer the strongest view when the other views tie.
        votes = np.sum(masks, axis=0, dtype=np.uint8)
        voted = (2*votes + g["mask"] > len(masks)).astype("u1")
        if primary:
            # Crops often clip the extent of a long object. Keep the complete
            # silhouette from the calibrated frame if the same object is seen.
            voted = g["views"][0]
        if cv2.countNonZero(voted) >= 144:
            yield g, voted, float(np.mean([overlap(voted, m) for m in masks]))


class Depth:
    """Independent ray/triangle check against the same cut, radial mesh as Scan."""
    def __init__(self, env):
        data = (ROOT / (env["name"] + ".bin")).read_bytes()
        assert hashlib.sha256(data).hexdigest() == env["gridSha256"]
        n = 513 * 257
        radius = np.frombuffer(data, dtype="<u2", count=n).reshape(257, 513) / 2000
        self.flags = data[n*2:]
        y, x = np.mgrid[:257, :513]
        yaw, pitch = (x / 512 - .5)*2*np.pi, (.5 - y / 256)*np.pi
        h = radius * np.cos(pitch)
        self.vertices = np.stack([h*np.sin(yaw), radius*np.sin(pitch), -h*np.cos(yaw)], -1).astype("f")
        self.camera = rotation(env["yaw"], 0) @ basis(0)

    def cast(self, x, y):
        ray = self.camera @ [x, y, 1]
        ray[2] *= -1
        ray /= np.linalg.norm(ray)
        col = int(((.5 + np.arctan2(ray[0], -ray[2])/(2*np.pi)) % 1)*512)
        row = int((.5 - np.arcsin(ray[1])/np.pi)*256)
        cell = row*512 + col
        flags = self.flags[cell//4] >> (2*(cell % 4))
        (a, b), (c, d) = self.vertices[row:row+2, col:col+2].astype(float)
        for bit, tri in [(1, [a,c,b]), (2, [c,d,b])]:
            if flags & bit:
                # If ray*t = sum(w_i*vertex_i) with sum(w_i)=1, solve for w_i/t.
                coords = np.linalg.solve(np.array(tri).T, ray)
                if min(coords) >= 0:
                    t = 1 / sum(coords)
                    if .5 <= t < 80:
                        return ray, t
        return None

    def sample(self, mask):
        # Long flat objects have many equal distance-transform maxima. Anchor
        # near the mask centroid, snapped inside an eroded silhouette to avoid
        # background in concave objects and missing triangles at depth cuts.
        x0, y0, w, h = cv2.boundingRect(mask)
        if not w or not h:
            return None
        local = mask[y0:y0+h, x0:x0+w]
        field = cv2.distanceTransform(np.pad(local, 1), cv2.DIST_L2, 5)[1:-1, 1:-1]
        m = cv2.moments(local)
        cx, cy = m["m10"]/m["m00"], m["m01"]/m["m00"]
        yy, xx = np.ogrid[:h, :w]
        cost = np.where(field >= min(6, field.max()*.5), (xx-cx)**2 + (yy-cy)**2, np.inf)
        for _ in range(32):
            y, x = np.unravel_index(np.argmin(cost), cost.shape)
            if not np.isfinite(cost[y, x]):
                break
            pixel = int(x+x0), int(y+y0)
            hit = self.cast(*pixel)
            if hit:
                return pixel, *hit
            cv2.circle(cost, (int(x), int(y)), 4, float("inf"), -1)
        return None


def distinct(groups, limit, preserve=False):
    # Several text categories can explain a single silhouette. Prefer repeated
    # evidence, and send one hypothesis per footprint to the review screen.
    def rank(item):
        group = item[0]
        if preserve and group["base"]:
            return 2 + group["base"]
        return group["confidence"] * (1 + .12 * min(5, len(group["views"])-1))

    kept = []
    for item in sorted(groups, key=rank, reverse=True):
        if any(overlap(item[1], other) >= .65 for other in kept):
            continue
        yield item
        kept.append(item[1])
        if len(kept) == limit:
            break


def build(env, folders, single, limit=None, anchor=False):
    depth = Depth(env)
    models, rows = {}, []
    for folder in folders:
        for model, digest in json.loads((folder / "models.json").read_text()).items():
            key = model if model not in models or models[model] == digest else model + "-" + digest[:12]
            models[key] = digest
        rows.extend(json.loads((folder / (env["name"] + ".json")).read_text()))
    tags = []
    skipped = 0
    groups = clusters(rows, single, anchor)
    for group, mask, agreement in (distinct(groups, limit, anchor) if limit else groups):
        hit = depth.sample(mask)
        if hit is None:
            skipped += 1
            continue
        pixel, ray, distance = hit
        x, y, w, h = cv2.boundingRect(mask)
        digest = hashlib.sha256(mask.tobytes()).hexdigest()
        key = env["name"] + "/" + group["label"] + "/" + digest
        uid = uuid.uuid5(uuid.NAMESPACE_URL, key)
        tags.append(dict(label=group["label"], confidence=round(group["confidence"], 6),
                         id="thing-sg-" + uid.hex, objectId=str(uid), maskId=digest[:16],
                         maskSha256=digest, maskIoU=round(agreement, 6), views=sorted(group["views"]),
                         bbox=[x/W, y/H, (x+w)/W, (y+h)/H], ray=ray.tolist(), pixel=pixel,
                         placement="depth" if distance > 5 else "hit-test",
                         position=(ray*distance).tolist(), rangeM=distance))
    return dict(env, objects=tags, models=models, unplaced=skipped)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("out", type=Path)
    p.add_argument("folders", nargs="+", type=Path)
    p.add_argument("--single", action="store_true")
    p.add_argument("--limit", type=int, choices=range(1, 51), metavar="1..50",
                   help="Cross-label mask suppression and maximum proposals per review")
    p.add_argument("--anchor", action="store_true", help="Prefer uncut silhouettes in the full frame")
    args = p.parse_args()
    scenes = [build(env, args.folders, args.single, args.limit, args.anchor) for env in cameras()]
    print(args.out, sum(len(s["objects"]) for s in scenes), "placed",
          sum(s["unplaced"] for s in scenes), "unplaced", [len(s["objects"]) for s in scenes])
    args.out.write_text(json.dumps(scenes, indent=2))
