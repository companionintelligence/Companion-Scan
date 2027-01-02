"""Exercise the simulator adapter without Open3D, external assets or a device."""
import hashlib
import json
import math
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


replay = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'support/replay-fused-depth.py'))
supplemental_files = replay['supplemental_files']
replay_python = replay['replay_python']
summary = replay['supplemental_summary']


def digest(data):
    return hashlib.sha256(data).hexdigest()


class SupplementalReplayTests(unittest.TestCase):
    def test_preview_never_counts_as_a_finished_replay(self):
        for fallback in ('checkpoint', 'samples'):
            (self.out/'summary.json').write_text(json.dumps(dict(depthFallback=fallback)))
            with self.assertRaisesRegex(ValueError, 'incomplete depth refinement'):
                replay['verify'](self.out, 48)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.out = self.root / 'output'
        self.session = self.root / 'example/first'
        self.folder = self.root / 'extra/example'
        for path in (self.out, self.session, self.folder):
            path.mkdir(parents=True)
        lens = dict(width=480, height=360, fx=350, fy=350, cx=240, cy=180)
        rows = [{'intrinsics': lens, 'epoch': 0, 'index': i, 'arRunId': 'virtual-example-first',
                     'pose': {'position': {'x': math.sin(i*math.pi/9), 'y': 1.5, 'z': math.cos(i*math.pi/9)}}}
                for i in range(48)]
        manifest = ''.join(json.dumps(r) + '\n' for r in rows).encode()
        (self.session / 'keyframes.jsonl').write_bytes(manifest)
        self.frames = []
        self.meta = dict(kind='simulator-overhead-depth-v1', room='example', unit='millimetre',
                         type='uint16le', anchor=46, firstPassSha256=digest(manifest),
                         sourceMeshSha256=digest(b'mesh'), captures=[])
        for i, side in enumerate((-1, 1)):
            pose = [[1, 0, 0, side * .09], [0, 1, 0, 1.6], [0, 0, 1, 0], [0, 0, 0, 1]]
            self.frames.append([480, 360, 350, 350, 240, 180, pose])
            depth = b'\x20\x03' * (480 * 360)
            name = f'{i}.u16'
            (self.folder / name).write_bytes(depth)
            self.meta['captures'].append(dict(sourceIndex=46, side=side, file=name, depthSha256=digest(depth)))
        self.write_meta()

    def write_meta(self):
        data = json.dumps(self.frames).encode()
        (self.folder / 'frames.json').write_bytes(data)
        self.meta['framesSha256'] = digest(data)
        (self.folder / 'provenance.json').write_text(json.dumps(self.meta))

    def test_source_and_raster_hashes_are_binding(self):
        with self.assertRaises(ValueError):
            (self.folder / 'frames.json').write_text('[]')
            supplemental_files(self.folder, self.session)
        self.write_meta()
        (self.folder / '0.u16').write_bytes(b'\0' * (480 * 360 * 2))
        with self.assertRaisesRegex(ValueError, 'depth'):
            supplemental_files(self.folder, self.session)
        manifest = self.session / 'keyframes.jsonl'
        manifest.write_bytes(b' ' + manifest.read_bytes())
        with self.assertRaisesRegex(ValueError, 'provenance'):
            supplemental_files(self.folder, self.session)

    def test_calibration_cannot_be_replaced_by_a_hash_match(self):
        valid = json.dumps(self.frames)
        for index, value in ((0, 1024), (2, 0.), (2, 400.), (5, float('nan'))):
            self.frames = json.loads(valid)
            self.frames[0][index] = value
            self.write_meta()
            with self.assertRaisesRegex(ValueError, 'camera'):
                supplemental_files(self.folder, self.session)
        self.frames = json.loads(valid)
        self.frames[0][6][2][2] = -1
        self.write_meta()
        with self.assertRaisesRegex(ValueError, 'camera'):
            supplemental_files(self.folder, self.session)

    def test_reject_invalid_paths_count_and_size(self):
        self.meta['captures'][1]['file'] = '../0.u16'
        self.write_meta()
        with self.assertRaisesRegex(ValueError, 'camera'):
            supplemental_files(self.folder, self.session)
        self.meta['captures'][1]['file'] = '1.u16'
        self.write_meta()
        (self.folder / '0.u16').write_bytes(b'\0' * (480 * 360 * 2 + 1))
        with self.assertRaisesRegex(ValueError, 'file'):
            supplemental_files(self.folder, self.session)
        self.frames *= 7
        self.meta['captures'] *= 7
        self.write_meta()
        with self.assertRaisesRegex(ValueError, 'provenance'):
            supplemental_files(self.folder, self.session)

    def write_floor(self):
        floor = self.folder / 'floor'
        floor.mkdir()
        data = json.dumps(self.frames * 2).encode()
        (floor / 'frames.json').write_bytes(data)
        meta = dict(kind='simulator-floor-depth-v1', room='example', target=[1, 0, 2], poses=[25, 42],
                    firstPassSha256=self.meta['firstPassSha256'], sourceMeshSha256=self.meta['sourceMeshSha256'],
                    framesSha256=digest(data), captures=[])
        for i in range(4):
            name = f'{i}.u16'
            depth = b'\x88\x03' * (480 * 360)
            (floor / name).write_bytes(depth)
            meta['captures'].append(dict(file=name, depthSha256=digest(depth)))
        (floor / 'provenance.json').write_text(json.dumps(meta))
        return floor, meta

    def test_floor_requires_four_views_with_matching_source_and_finite_target(self):
        floor, meta = self.write_floor()
        self.assertEqual(len(supplemental_files(floor, self.session, floor=True)), 5)
        for change in (dict(target=[0, float('nan'), 0]), dict(poses=[3, 48]), dict(poses=[4, 4]),
                       dict(captures=meta['captures'][:2]), dict(sourceMeshSha256=digest(b'other'))):
            (floor / 'provenance.json').write_text(json.dumps({**meta, **change}))
            with self.assertRaisesRegex(ValueError, 'provenance'):
                supplemental_files(floor, self.session, floor=True)
        (floor / 'provenance.json').write_text(json.dumps(meta))
        (floor / '3.u16').write_bytes(b'\0' * (480 * 360 * 2))
        with self.assertRaisesRegex(ValueError, 'depth'):
            supplemental_files(floor, self.session, floor=True)
        fused = dict(frames=48, followupFrames=12, floorFrames=4)
        self.assertEqual(summary(fused, 4, floor=True), {'offered': 4, 'accepted': 4})
        with self.assertRaises(ValueError):
            summary(dict(floorFrames=2), 4, floor=True)

    def write_sweep(self, *, parallax=False):
        name = 'parallax' if parallax else 'sweep'
        sweep = self.folder / name
        sweep.mkdir()
        rows = [json.loads(line) for line in (self.session/'keyframes.jsonl').read_bytes().splitlines()]
        lens = [800, 600, 480, 480, 400, 300] if parallax else self.frames[0][:6]
        poses = replay['sweep_poses'](rows, parallax=parallax)
        frames = [lens + [pose + [[0, 0, 0, 1]]] for pose in poses]
        data = json.dumps(frames).encode()
        (sweep / 'frames.json').write_bytes(data)
        meta = dict(self.meta, kind=f'simulator-{name}-depth-v1', framesSha256=digest(data), captures=[])
        depth = b'\x20\x03' * (lens[0] * lens[1])
        (sweep / '0.u16').write_bytes(depth)
        sha = digest(depth)
        for i in range(18):
            file = f'{i}.u16'
            if i:
                os.link(sweep / '0.u16', sweep / file)
            meta['captures'].append({'sourceIndex': i, 'file': file, 'depthSha256': sha})
        (sweep / 'provenance.json').write_text(json.dumps(meta))
        return sweep, meta

    def test_parallax_has_distinct_poses_calibration_and_acceptance(self):
        folder, meta = self.write_sweep(parallax=True)
        files = supplemental_files(folder, self.session, parallax=True)
        self.assertEqual(len(files), 19)
        self.assertEqual(len(files['0.u16']), 2 * 800 * 600)
        self.assertEqual(summary({'sweepFrames': 18}, 18, parallax=True)['accepted'], 0)
        self.assertEqual(summary({'parallaxFrames': 18}, 18, parallax=True)['accepted'], 18)
        for offered, accepted in [(18, 12), (12, 12), (0, 18)]:
            with self.assertRaises(ValueError):
                summary({'parallaxFrames': accepted}, offered, parallax=True)
        for wrong in ({'sweep': True}, {'floor': True, 'parallax': True}, {'sweep': True, 'parallax': True}):
            with self.assertRaises(ValueError):
                supplemental_files(folder, self.session, **wrong)
        for change in ({'anchor': 47}, {'sourceMeshSha256': digest(b'other')}, {'unit': 'metre'},
                       {'captures': meta['captures'][::-1]}, {'captures': meta['captures'][:-2]}):
            (folder / 'provenance.json').write_text(json.dumps({**meta, **change}))
            with self.assertRaises(ValueError):
                supplemental_files(folder, self.session, parallax=True)
        for variant in ('resolution', 'focal length', 'principal point', 'sector', 'translation'):
            frames = json.loads(files['frames.json'])
            if variant == 'resolution':
                frames[0][:6] = self.frames[0][:6]
            elif variant == 'focal length':
                frames[0][2] = 350
            elif variant == 'principal point':
                frames[0][4] += .5
            elif variant == 'sector':
                frames[0] = frames[1]
            else:
                frames[0][-1][1][3] += .001
            data = json.dumps(frames).encode()
            (folder / 'frames.json').write_bytes(data)
            (folder / 'provenance.json').write_text(json.dumps(dict(meta, framesSha256=digest(data))))
            with self.subTest(variant=variant), self.assertRaisesRegex(ValueError, 'camera'):
                supplemental_files(folder, self.session, parallax=True)

    @unittest.skipUnless(os.name == 'posix', 'POSIX simulator launcher')
    def test_parallax_rejects_symlinks_and_short_rasters_even_with_matching_hashes(self):
        folder, meta = self.write_sweep(parallax=True)
        alias = self.root / 'alias'
        alias.symlink_to(folder, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'directory'):
            supplemental_files(alias, self.session, parallax=True)
        path = folder / '0.u16'
        path.unlink()
        path.symlink_to(folder / '1.u16')
        with self.assertRaisesRegex(ValueError, 'file'):
            supplemental_files(folder, self.session, parallax=True)
        path.unlink()
        short = (self.folder / '0.u16').read_bytes()
        path.write_bytes(short)
        meta['captures'][0]['depthSha256'] = digest(short)
        (folder / 'provenance.json').write_text(json.dumps(meta))
        with self.assertRaisesRegex(ValueError, 'depth'):
            supplemental_files(folder, self.session, parallax=True)

    def test_sweep_requires_all_sectors_in_their_planned_poses_and_same_source(self):
        sweep, meta = self.write_sweep()
        files = supplemental_files(sweep, self.session, sweep=True)
        self.assertEqual(len(files), 19)
        self.assertEqual(summary({'sweepFrames': 18}, 18, sweep=True), {'offered': 18, 'accepted': 18})
        self.assertEqual(summary({}, 18, sweep=True)['accepted'], 0)
        for offered, accepted in [(18, 12), (12, 12), (0, 18)]:
            with self.assertRaises(ValueError):
                summary({'sweepFrames': accepted}, offered, sweep=True)
        for change in ({'anchor': 47}, {'sourceMeshSha256': digest(b'other')}, {'type': 'float'},
                       {'captures': meta['captures'][:-1]}, {'captures': meta['captures'][::-1]}):
            (sweep / 'provenance.json').write_text(json.dumps({**meta, **change}))
            with self.assertRaises(ValueError):
                supplemental_files(sweep, self.session, sweep=True)
        frames = json.loads(files['frames.json'])
        frames[17] = frames[0]
        data = json.dumps(frames).encode()
        (sweep / 'frames.json').write_bytes(data)
        (sweep / 'provenance.json').write_text(json.dumps(dict(meta, framesSha256=digest(data))))
        with self.assertRaisesRegex(ValueError, 'sweep camera'):
            supplemental_files(sweep, self.session, sweep=True)

    def test_no_supplement_keeps_interpreter_and_separate_counts(self):
        with replay_python(Path(sys.executable), self.out, {}) as actual:
            self.assertEqual(str(actual), sys.executable)
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertEqual(summary({'frames': 48}, 12), {'offered': 12, 'accepted': 0})
        self.assertEqual(summary({'frames': 48, 'followupFrames': 12}, 12), {'offered': 12, 'accepted': 12})
        with self.assertRaises(ValueError):
            summary({'frames': 48, 'followupFrames': 10}, 12)

    @unittest.skipUnless(os.name == 'posix', 'POSIX simulator launcher')
    def test_exact_interpreter_and_only_verified_bytes_reach_fuse(self):
        cwd = self.out / 'scan-geometry-test'
        cwd.mkdir()
        (cwd / 'frames.json').write_text(json.dumps(self.frames * 24))
        (self.folder / 'unrelated.txt').write_text('never stage')
        files = supplemental_files(self.folder, self.session)
        floor, _ = self.write_floor()
        floor_files = supplemental_files(floor, self.session, floor=True)
        python = self.root / "venv 'test'; python"
        python.symlink_to(sys.executable)
        worker = self.root / 'scripts/open3d_geometry.py'
        worker.parent.mkdir()
        worker.write_text('import json, sys\nprint(json.dumps([sys.executable, *sys.argv]))\n')
        sweep, _ = self.write_sweep()
        sweep_files = supplemental_files(sweep, self.session, sweep=True)
        parallax, _ = self.write_sweep(parallax=True)
        parallax_files = supplemental_files(parallax, self.session, parallax=True)
        wrapper = replay_python(python, self.out, files, floor_files, sweep_files=sweep_files,
                                parallax_files=parallax_files)
        with patch.dict(replay_python.__wrapped__.__globals__, ROOT=self.root), wrapper as launcher:
            (self.folder / '0.u16').write_bytes(b'changed since validation')
            (parallax / '0.u16').write_bytes(b'changed since validation')
            run = subprocess.run([str(launcher), str(worker), 'fuse'], cwd=cwd, capture_output=True,
                                 text=True, timeout=30)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(json.loads(run.stdout), [str(python), str(worker), 'fuse'])
            staged = cwd / 'followup'
            self.assertEqual({p.name for p in staged.iterdir()}, {'0.u16', '1.u16', 'frames.json'})
            self.assertEqual((staged / '0.u16').read_bytes(), files['0.u16'])
            self.assertEqual({p.name: p.read_bytes() for p in (cwd / 'floor').iterdir()}, floor_files)
            self.assertEqual({p.name: p.read_bytes() for p in (cwd / 'sweep').iterdir()}, sweep_files)
            self.assertEqual({p.name: p.read_bytes() for p in (cwd / 'parallax').iterdir()}, parallax_files)
        self.assertFalse(launcher.exists())
        (self.folder / '0.u16').write_bytes(files['0.u16'])
        link = self.folder / '1.u16'
        link.unlink()
        link.symlink_to(self.folder / '0.u16')
        with self.assertRaisesRegex(ValueError, 'file'):
            supplemental_files(self.folder, self.session)

    @unittest.skipUnless(os.name == 'posix', 'POSIX simulator launcher')
    def test_worker_guide_survives_cleanup_and_is_bound_to_input_manifest(self):
        cwd = self.out / 'scan-geometry-guide'
        cwd.mkdir()
        (cwd / 'frames.json').write_text(json.dumps(self.frames * 24))
        worker = self.root / 'scripts/open3d_geometry.py'
        worker.parent.mkdir()
        worker.write_text("from pathlib import Path\nPath('floor-guide.json').write_text('{}')\n")
        files = supplemental_files(self.folder, self.session)
        wrapper = replay_python(Path(sys.executable), self.out, files, session=self.session)
        with patch.dict(replay_python.__wrapped__.__globals__, ROOT=self.root), wrapper as launcher:
            subprocess.run([str(launcher), str(worker), 'fuse'], cwd=cwd, check=True, timeout=30)
            (cwd / 'floor-guide.json').unlink()
        guide = json.loads((self.out / 'floor-guide.json').read_bytes())
        expected = hashlib.sha256((self.session / 'keyframes.jsonl').read_bytes()).hexdigest()
        self.assertEqual(guide, {'firstPassSha256': expected})
