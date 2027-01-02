"""Prepare a single verified mask. Only masked pixels or a visible depth surface leave this process."""
import argparse
import base64
import hashlib
import io
import json
import math
import re
from pathlib import Path

import numpy as np
from PIL import Image

from _exit_with_parent import exit_with_parent
from mask_geometry import records, samples, support


def read(path, limit, digest=None):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Invalid source file")
    data = path.read_bytes()
    if digest is not None and hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Source changed")
    return data


def visible_surface(image, mask, grid, out):
    """Join nearby measured pixels in image space. Reject holes, silhouettes and depth jumps."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import Delaunay

    pixels, xyz, z, density = grid
    keep = mask.ravel()[pixels]
    pixels, xyz, z = pixels[keep], xyz[keep], z[keep]
    if len(z) < 24:
        raise ValueError("Not enough depth to form a surface")
    error = np.abs(z - np.median(z))
    keep = error <= min(0.65, max(0.06, 3.5*np.median(error)))
    pixels, xyz = pixels[keep], xyz[keep]
    width = mask.shape[1]
    uv = np.column_stack((pixels % width, pixels // width))
    # At most one sample per image cell for large masks. Never invent a vertex.
    step = max(1, math.ceil(math.sqrt(len(pixels) / (50000 * density))))
    if step > 1:
        _, ids = np.unique(uv // step, return_index=True, axis=0)
        uv, xyz, pixels = uv[ids], xyz[ids], pixels[ids]
    if len(uv) < 3 or len(uv) > 320000:
        raise ValueError("Unsupported depth grid")
    # Delaunay is CCW in image coordinates, where positive Y points down.
    faces = Delaunay(uv).simplices[:, ::-1]
    valid = np.ones(len(faces), dtype=bool)
    for a,b in ((0,1),(1,2),(2,0)):
        i,j = faces[:,a], faces[:,b]
        valid &= np.linalg.norm(uv[i]-uv[j], axis=1) <= 2.5 * max(step, 1 / math.sqrt(density))
        valid &= np.linalg.norm(xyz[i]-xyz[j], axis=1) <= 0.05
        mid = (uv[i]+uv[j])//2
        valid &= mask[mid[:,1],mid[:,0]]
    center = uv[faces].sum(axis=1)//3
    faces = faces[valid & mask[center[:,1],center[:,0]]]
    if len(faces):
        # Retain separate surfaces like a screen and its stand. Suppress isolated
        # specks with fewer than half the 24 samples needed to support a mask.
        edges = (faces.ravel(), np.roll(faces, -1, axis=1).ravel())
        graph = coo_matrix((np.ones(faces.size, dtype=bool), edges), shape=(len(uv), len(uv)))
        _, component = connected_components(graph, directed=False)
        faces = faces[np.bincount(component)[component[faces[:, 0]]] >= 12]
    if not len(faces):
        raise ValueError("No connected surface in this view")
    used, indices = np.unique(faces.ravel(), return_inverse=True)
    rgb = np.asarray(image).reshape(-1,3)[pixels[used]].astype(float)/255
    linear = np.where(rgb <= 0.04045, rgb/12.92, ((rgb+0.055)/1.055)**2.4)
    xyz[used].astype('<f4').tofile(out/'positions')
    linear.astype('<f4').tofile(out/'colors')
    indices.astype('<u4').tofile(out/'indices')


def evidence(folder, view):
    """One verified mask with its picture, its depth samples and its pose record."""
    file = view['file']
    if not re.fullmatch(r'kf-[0-9]{5}\.jpg', file):
        raise ValueError("Unsupported frame name")
    masks = "megadetector-sam2.json" if view['source'] == "megadetector-sam2" else "grounded-sam2.json"
    result = json.loads(read(folder/masks, 32 << 20))
    if result['engine'] != view['source'] or result['sessionId'] != folder.name or result['scanId'] != view['scanId']:
        raise ValueError("Mask source changed")
    frame, = [f for f in result['frames'] if f['file'] == file]
    row, digest = records(folder)[file]
    if digest != view['recordSha256'] or frame.get('recordSha256') != digest or frame['sha256'] != view['imageSha256']:
        raise ValueError("Keyframe evidence changed")
    item = frame['instances'][view['index']]
    encoded = base64.b64decode(item['maskPng'], validate=True)
    if item['review'] or hashlib.sha256(encoded).hexdigest() != view['maskSha256']:
        raise ValueError("Mask changed or needs review")
    raw = read(folder/file, 32 << 20, view['imageSha256'])
    with Image.open(io.BytesIO(raw)) as source, Image.open(io.BytesIO(encoded)) as alpha:
        if (source.size != alpha.size or source.size != (frame['width'],frame['height'])
                or source.width * source.height > 16777216 or alpha.format != "PNG"):
            raise ValueError("Invalid image or mask dimensions")
        image = source.convert("RGB")
        mask = np.asarray(alpha.convert('L')) > 0
    if not 0 < int(mask.sum()) == item['areaPx'] < mask.size*0.9:
        raise ValueError("Invalid mask area")
    grid = samples(folder, frame, row)
    if frame['depthSha256'] != view['depthSha256'] or support(item, grid) is None:
        raise ValueError("Depth is stale or insufficient")
    return image, mask, grid, row


def prepare(folder, view, out, observed):
    image, mask, grid, _ = evidence(folder, view)
    if observed:
        visible_surface(image, mask, grid, out)
    else:
        # A transparent pixel can still contain the original RGB. Start with zeros in all channels.
        rgba = np.zeros((*mask.shape, 4), dtype=np.uint8)
        rgba[mask,:3] = np.asarray(image)[mask]
        rgba[mask,3] = 255
        obj = Image.fromarray(rgba)
        left,top,right,bottom = obj.getbbox()
        border = max(2, round(0.1 * max(right-left,bottom-top)))
        obj.crop((left-border,top-border,right+border,bottom+border)).save(out/'object.png')


if __name__ == "__main__":
    exit_with_parent("object-mesh")
    parser = argparse.ArgumentParser()
    parser.add_argument('--session', required=True, type=Path)
    parser.add_argument('--view', required=True, type=json.loads)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--observed', action='store_true')
    args = parser.parse_args()
    prepare(args.session, args.view, args.out, args.observed)
