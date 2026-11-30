"""Writes Scan's prior as the text model OpenVPS's hloc_build_map.py reads.

    python3 prior_to_text.py --input_dir <dir> --output_dir <dir> [--image_dir <dir>] [--min_images 15]

--input_dir (or --model_dir) holds the prior the Scan server uploaded: cameras.bin, images.bin and
points3D.bin. --output_dir gets cameras.txt, images.txt and points3D.txt: the model the from_poses branch of
hloc_build_map.py reads (`read_model(prior_model_path, ext=".txt")`) and converts back to binary
in the same folder. It is the --input_model_dir of hloc_generate_config.py, whose images/ folder
holds the keyframes. With --image_dir, every image the prior registers must be a file there, at
its name (e.g. <session>/kf-00001.jpg), with its camera's width and height.

The text is written by HLOC's own read_write_model, and read back and compared, so the prior's
camera ids, models, params and poses reach the build unchanged.

Prints one JSON line on success, {"cameras": n, "images": n, "points3D": n}. On failure it prints
one line to stderr, naming ids and counts but no path or image name, and exits 1.
Runs in the worker image, where HLOC is installed.
"""

import argparse
import json
import re
import sys
from pathlib import Path, PurePosixPath

import numpy as np
from hloc.utils.read_write_model import CAMERA_MODEL_NAMES, read_model, write_model

MODEL_FILES = ("cameras", "images", "points3D")
# hloc_build_map.py asks pairs_from_poses for 15 neighbours per image (torch.topk), which needs
# at least 15 images.
DEFAULT_MIN_IMAGES = 15
SAFE_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


class PriorError(Exception):
    pass


def check_name(name):
    """A relative POSIX path of safe segments: no '..', no absolute path, no backslash."""
    if not isinstance(name, str) or not name or "\\" in name or name.startswith("/"):
        return False
    parts = PurePosixPath(name).parts
    return all(SAFE_SEGMENT.match(p) and p not in (".", "..") for p in parts)


def jpeg_size(path):
    """(width, height) from the image header, without decoding it."""
    from PIL import Image  # Pillow comes with torchvision and matplotlib

    with Image.open(path) as im:
        return im.size


def read_prior(model_dir):
    model_dir = Path(model_dir)
    for f in MODEL_FILES:
        if not (model_dir / f"{f}.bin").is_file():
            raise PriorError(f"the prior has no {f}.bin")
    try:
        return read_model(str(model_dir), ext=".bin")
    except Exception as ex:  # a truncated or foreign file
        raise PriorError(f"cannot read the prior model ({type(ex).__name__})") from None


def validate(cameras, images, image_dir=None, min_images=DEFAULT_MIN_IMAGES):
    if not cameras:
        raise PriorError("the prior has no camera")
    if len(images) < min_images:
        raise PriorError(f"the prior registers {len(images)} images; a map needs at least {min_images}")
    for camera_id, cam in cameras.items():
        if cam.model not in CAMERA_MODEL_NAMES:
            raise PriorError(f"camera {camera_id} has an unknown model")
        if len(cam.params) != CAMERA_MODEL_NAMES[cam.model].num_params:
            raise PriorError(f"camera {camera_id} has {len(cam.params)} params for {cam.model}")
        if not np.all(np.isfinite(cam.params)) or cam.width <= 0 or cam.height <= 0:
            raise PriorError(f"camera {camera_id} has invalid params or size")
    seen = set()
    for image_id, img in images.items():
        if not check_name(img.name):
            raise PriorError(f"image {image_id} has an unsafe name")
        if img.name in seen:
            raise PriorError(f"image {image_id} repeats another image's name")
        seen.add(img.name)
        if img.camera_id not in cameras:
            raise PriorError(f"image {image_id} names camera {img.camera_id}, which the prior lacks")
        if not (np.all(np.isfinite(img.qvec)) and np.all(np.isfinite(img.tvec))):
            raise PriorError(f"image {image_id} has no finite pose")
        if abs(np.linalg.norm(img.qvec) - 1.0) > 1e-6:
            raise PriorError(f"image {image_id} has a rotation that is not a unit quaternion")
        if image_dir is not None:
            path = Path(image_dir) / img.name
            if not path.is_file():
                raise PriorError(f"image {image_id} is missing from the image folder")
            cam = cameras[img.camera_id]
            try:
                size = jpeg_size(path)
            except Exception:
                raise PriorError(f"image {image_id} cannot be read") from None
            if tuple(size) != (cam.width, cam.height):
                raise PriorError(f"image {image_id} is {size[0]}x{size[1]}, its camera {img.camera_id} is {cam.width}x{cam.height}")


def same_model(a, b):
    """True when two read_model results hold the same cameras and image poses, exactly."""
    ca, ia, pa = a
    cb, ib, pb = b
    if set(ca) != set(cb) or set(ia) != set(ib) or set(pa) != set(pb):
        return False
    for k in ca:
        x, y = ca[k], cb[k]
        if (x.model, x.width, x.height) != (y.model, y.width, y.height) or not np.array_equal(x.params, y.params):
            return False
    for k in ia:
        x, y = ia[k], ib[k]
        if (x.name, x.camera_id) != (y.name, y.camera_id):
            return False
        if not (np.array_equal(x.qvec, y.qvec) and np.array_equal(x.tvec, y.tvec)):
            return False
    return True


def prior_to_text(model_dir, output_dir, image_dir=None, min_images=DEFAULT_MIN_IMAGES):
    cameras, images, points3D = read_prior(model_dir)
    validate(cameras, images, image_dir, min_images)
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    write_model(cameras, images, points3D, str(out), ext=".txt")
    if not same_model((cameras, images, points3D), read_model(str(out), ext=".txt")):
        raise PriorError("the text model does not read back as the prior")
    return {"cameras": len(cameras), "images": len(images), "points3D": len(points3D)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input_dir", "--model_dir", dest="model_dir", required=True,
                        help="folder with the prior's cameras.bin, images.bin, points3D.bin")
    parser.add_argument("--output_dir", required=True, help="folder for cameras.txt, images.txt, points3D.txt")
    parser.add_argument("--image_dir", default=None, help="folder of keyframes, checked against the prior")
    parser.add_argument("--min_images", type=int, default=DEFAULT_MIN_IMAGES)
    args = parser.parse_args(argv)
    try:
        summary = prior_to_text(args.model_dir, args.output_dir, args.image_dir, args.min_images)
    except PriorError as ex:
        print(f"prior_to_text: {ex}", file=sys.stderr)
        return 1
    print(json.dumps(summary))
    return 0


if __name__ == "__main__":
    sys.exit(main())
