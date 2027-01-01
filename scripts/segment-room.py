"""Partition a private model with local suggestions or reviewed outlines."""
import argparse
import json
import os
from pathlib import Path
import struct

os.environ['OPENCV_IO_MAX_IMAGE_PIXELS'] = str(16_777_216)
os.environ['OPENCV_IO_MAX_IMAGE_WIDTH'] = '16384'
os.environ['OPENCV_IO_MAX_IMAGE_HEIGHT'] = '16384'


def main():
    import cv2
    import numpy as np
    from video_room.auto_segment import auto_segment, NoSuggestions
    from video_room.frames import _photos
    from video_room.segment import MAX_BYTES, _read_file, segment

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--frames', type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--seeds', type=Path)
    mode.add_argument('--auto', action='store_true', help='Suggest locked furniture groups offline.')
    args = parser.parse_args()
    if os.name == 'posix':
        os.umask(0o077)
    cv2.setNumThreads(3)
    cv2.setRNGSeed(27)
    if args.output.exists() or args.output.is_symlink() or not args.output.parent.is_dir():
        parser.error('Choose a new private folder under an existing directory.')
    try:
        if args.frames.is_symlink():
            parser.error('Use original local keyframes.')
        raw, files = _read_file(args.model, MAX_BYTES), _photos(args.frames)
        if args.auto:
            model, report = auto_segment(raw, files)
        else:
            model, report = segment(raw, files, json.loads(_read_file(args.seeds, 2*1024**2)))
        text = json.dumps(report, indent=2, allow_nan=False)+'\n'
    except NoSuggestions as exc:
        parser.error(str(exc))
    except (ValueError, KeyError, TypeError, IndexError, struct.error, OSError, OverflowError,
            RecursionError, cv2.error, np.linalg.LinAlgError):
        if args.auto:
            parser.error('No reliable automatic result. Check the local model and frames or use --seeds.')
        parser.error('Check the local GLB and masks. Each item needs two distinct, registered views.')
    try:
        args.output.mkdir(mode=0o700)
        written = []
        try:
            for name, data in [('segments.json', text.encode()), ('room.glb', model)]:
                path = args.output/name
                with path.open('xb') as f:
                    written.append(path)
                    f.write(data)
        except OSError:
            for path in written:
                path.unlink(missing_ok=True)
            args.output.rmdir()
            raise
    except OSError:
        parser.error('Could not create the new private result folder.')
    kind = 'locked suggestions for review' if args.auto else 'reviewed items'
    print(f"Grouped {len(report['segments'])} {kind}. Keep room.glb and segments.json private.")


if __name__ == '__main__':
    main()
