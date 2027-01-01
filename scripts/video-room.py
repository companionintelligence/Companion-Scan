"""Build an editable, nonmetric proposal from one continuous video, locally."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

# Configure before importing OpenCV. The CLI never invokes a hosted service.
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS'] = str(16_777_216)
os.environ['OPENCV_IO_MAX_IMAGE_WIDTH'] = '16384'
os.environ['OPENCV_IO_MAX_IMAGE_HEIGHT'] = '16384'


def package_editor(glb):
    """Bundle from the installed Scan checkout, never from the input directory."""
    script = Path(__file__).resolve().with_name('room-editor.mjs')
    try:
        subprocess.run(['node', str(script), str(glb), str(glb.with_suffix('.html'))],
                       cwd=script.parent.parent, check=True, timeout=120,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError('Could not build the private editor. Check the repository Node version '
                         'and npm ci, or retry without --editor.') from exc


def run(args):
    from video_room.frames import prepare, strongest_segment
    from video_room.quality import check_views
    from video_room.solve import solve_frames
    from video_room.scene import build_scene
    import cv2
    cv2.setNumThreads(4)
    cv2.setRNGSeed(27)
    target = args.output.absolute()
    if target.exists() or target.is_symlink() or not target.parent.is_dir():
        raise ValueError('Choose a new output folder under an existing directory.')
    with TemporaryDirectory(prefix='.scan-work-', dir=target.parent) as temp:
        work = Path(temp)
        walk = prepare(args.source, args.frames, work, args.max_frames, check_views=args.check_views)
        if args.best_segment:
            walk = strongest_segment(walk)
        print(f'Solving {len(walk.frames)} overlapping views locally…', file=sys.stderr, flush=True)
        solution = solve_frames(walk.frames, work, focal_px=args.focal_px)
        if not args.fast:
            from video_room.refine import refine_flow
            solution = refine_flow(solution, walk.frames)
        if args.stereo or args.dense:
            from video_room.stereo import refine_stereo
            solution = refine_stereo(solution, walk.frames)
        # Use the undisturbed stereo observations for independent pose checks
        # so --dense and --stereo measure coverage from the same viewpoints.
        tracking = solution
        if args.dense:
            from video_room.dense import refine_dense
            solution = refine_dense(solution, walk.frames)
        glb = work/'room.glb'
        stats = build_scene(solution, walk.frames, glb, photo_detail=args.photo_detail)
        if args.check_views:
            from video_room.holdout import evaluate
            baseline = None
            if args.photo_detail:
                baseline = work/'baseline.glb'
                build_scene(solution, walk.frames, baseline)
            checks = evaluate(tracking, walk, glb, baseline)
        else:
            checks = check_views(tracking, walk, glb)
        report = dict(schema='companion.video-room.report.v1', measured=False,
                      input=walk.stats, tracking=solution['metrics'], geometry=stats,
                      withheld=checks, warnings=[
                          'Partial appearance estimate in arbitrary units. Do not infer dimensions or what moved.',
                          'Movable components are geometric suggestions. They can split or merge objects.',
                          'The embedded texture may show private details of the original scene.'])
        if args.photo_detail:
            report['warnings'].append('Gap triangles are inferred from overlapping photos. See geometry.appearance. '
                                      'Light and shadows are baked into the texture.')
        if walk.stats.get('omitted_at_cuts'):
            report['warnings'].append('Only the strongest continuous section is represented.')
        if not stats['components']:
            report['warnings'].append('No separable components had enough support. Surfaces only.')
        if checks.get('scored', checks['registered']) < 2:
            report['warnings'].append('Insufficient independent viewpoints to assess appearance.')
        if args.check_views and checks['scored'] < checks['attempted']:
            report['warnings'].append('Incomplete holdout. See withheld.failures before comparing scores.')
        elif checks['registered'] < checks['attempted']:
            report['warnings'].append('Some held-out viewpoints could not be checked. Only registered views are scored.')
        if any(v['coverage'] < .5 or v['mean_rgb_error'] > 30 for v in checks['views']):
            report['warnings'].append('Gaps or appearance mismatches in held-out views. Inspect before editing.')
        (work/'review.json').write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')
        if args.editor:
            package_editor(glb)
        # No partial GLB on failure. Reserve the destination exclusively and
        # move the validated binary last. Never reuse a prior job directory.
        target.mkdir(mode=0o700)
        staged = []
        try:
            for name in ['review.json', *(['room.html'] if args.editor else []), 'room.glb']:
                (work/name).rename(target/name)
                staged.append(target/name)
        except OSError:
            for file in staged:
                file.unlink(missing_ok=True)
            if not any(target.iterdir()):
                target.rmdir()
            raise
    action = 'Open the private room.html offline.' if args.editor else 'Open room.glb in Scan’s room editor.'
    print(f"Private room.glb and review.json ready. {stats['components']} movable candidates, "
          f"{stats['surfaces']} fixed surfaces. {action}")
    for warning in report['warnings']:
        print(warning, file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='MP4, MOV or WebM. Use --frames for a folder instead.')
    parser.add_argument('output', type=Path, help='New private result folder')
    parser.add_argument('--frames', action='store_true', help='Read ordered JPEG or PNG images')
    parser.add_argument('--editor', action='store_true', help='Build a self-contained private room.html with Node')
    density = parser.add_mutually_exclusive_group()
    density.add_argument('--fast', action='store_true', help='Skip the second, calibrated optical flow pass')
    density.add_argument('--stereo', action='store_true', help='Also test stereo matches across three adjacent views')
    density.add_argument('--dense', action='store_true',
                         help='Include stereo, distributed patch tracks and multi-view gap checks')
    parser.add_argument('--photo-detail', action='store_true',
                        help='Match camera exposure, blend visible detail and check gaps from both ends')
    parser.add_argument('--max-frames', type=int, default=32, help='Maximum training views (8–96)')
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--check-views', action='store_true',
                           help='Withhold the final ten consecutive frames before training (18+ inputs)')
    selection.add_argument('--best-segment', action='store_true',
                           help='Use only the longest run of directly overlapping keyframes after a cut')
    parser.add_argument('--focal-px', type=float, help='Known focal length at the prepared image size, in pixels')
    args = parser.parse_args()
    if os.name == 'posix':
        os.umask(0o077)
    try:
        run(args)
    except ImportError:
        parser.error('Install requirements from scripts/video_room/requirements.txt in a Python 3.12 environment.')
    except ValueError as exc:
        parser.error(str(exc))
    except OSError:
        parser.error('Could not read the input or write the new private folder.')


if __name__ == '__main__':
    main()
