"""Synthetic, offline checks for projected furniture masks."""
import ast
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from .scene import _glb
from .segment import (FIXED, PORTABLE, camera, consensus, group, load, projected_votes, raster, read_seeds,
                      _unpack, _digest)


def _fixture():
    rng = np.random.default_rng(275)
    atlas = rng.integers(10, 230, (720, 960, 3), np.uint8)
    atlas = cv2.GaussianBlur(atlas, (7, 7), 1.3)
    view = dict(eye=[0, 0, 0], target=[0, 0, -1], up=[0, 1, 0], fov=60, aspect=4/3)
    parts = []
    for left, right, depth, kind in [(-3.35, -.08, -5., 'surface'), (.08, 2.6, -4., 'component')]:
        u, v = np.meshgrid(np.linspace(left, right, 19), np.linspace(-1.9, 1.9, 21))
        vertices = np.stack([u, v, np.full_like(u, depth)], -1)
        rows, cols = np.indices((20, 18))
        indices = (rows*19 + cols).reshape(-1, 1) + [0, 1, 19, 19, 1, 20]
        xyz = vertices.reshape(-1, 3)[indices].reshape(-1, 3, 3)
        uv = xyz[:, :, :2] * [.14, -.23] + .5
        parts.append((kind, xyz, uv))
    return _glb(parts, atlas, view)


class SegmentationTest(unittest.TestCase):
    def test_offline_collector_matches_cli_labels_and_script_digest(self):
        page = (Path(__file__).resolve().parents[1] / 'room-masks.html').read_text(encoding='utf8')
        script = page.split('<script>')[1].split('</script>')[0]
        digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        self.assertIn(f"script-src 'sha256-{digest}'", page)
        for table, allowed in [('fixed', FIXED), ('portable', PORTABLE)]:
            labels = ast.literal_eval(script.split(f'const {table} = ')[1].splitlines()[0])
            self.assertCountEqual(labels, allowed)

    def test_triangle_votes_respect_occlusion_and_mask_conflict(self):
        owner = np.array([[0, 0, 0, -1, 1, 1, 1]]*5)
        left = np.array([[0, 0], [.4, 0], [.4, 1], [0, 1]])
        right = left+[.6, 0]
        masks = {0: [left], 1: [right]}
        result = projected_votes(owner, masks, 3)
        np.testing.assert_array_equal(result, [1, 2, 0])
        masks[2] = [left]
        np.testing.assert_array_equal(projected_votes(owner, masks, 3), [0, 2, 0])

    def test_rays_need_parallax_and_no_conflict(self):
        xyz = np.zeros((4, 3, 3))
        xyz[:, :, 2] = -3
        poses = [dict(R=np.eye(3), t=np.array([x, 0, 0])) for x in [0., .002, .4]]
        votes = np.array([[1, 1, 1, 2], [0, 1, 1, 1], [1, 0, 2, 2]])
        np.testing.assert_array_equal(consensus(xyz, poses, votes), [1, 0, 0, 0])

    def test_builtins_invalid_frames_and_duplicated_masks(self):
        files = [Path('frame')]*2
        for label, editable, ids in [('Sink', True, [0, 1]), ('Unknown', False, [0, 1]),
                                     ('Chair', True, [0, 0]), ('Chair', True, [0, -1]),
                                     ('Chair', True, [0, 1])]:
            masks = [dict(frame=i, sha256='a'*64, outlines=[[[0, 0], [1, 0], [0, 1]]]) for i in ids]
            part = dict(label=label, editable=editable, masks=masks)
            with self.assertRaises(ValueError):
                read_seeds(dict(schema='companion.room-seeds.v1', parts=[part]), files)

    def test_mixed_group_preserves_static_source_lock(self):
        mesh, _, _ = load(_fixture())
        count = len(mesh[0])
        poses = [dict(R=np.eye(3), t=np.array([x, 0, 0])) for x in [0., .4]]
        masks = [dict(label='Table', editable=True)]
        votes = np.ones((2, count), int)
        entries, items, stats = group(mesh, masks, votes, poses)
        self.assertEqual(len(entries), 1)
        self.assertEqual(items[0]['sourceIds'], ['surface-1', 'component-1'])
        self.assertFalse(items[0]['editable'])
        self.assertEqual(stats['labeledTriangles'], count)

    def test_cli_only_regroups_visible_faces(self):
        source = _fixture()
        mesh, view, texture = load(source)
        ref, size = camera(view)
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            frames = root/'private-frames'
            frames.mkdir()
            model = root/'private.glb'
            model.write_bytes(source)
            parts = [dict(label='Upper cabinets', editable=False, masks=[]),
                     dict(label='Chair', editable=True, masks=[])]
            for i, offset in enumerate([-.12, .12]):
                pose = dict(ref, t=np.array([offset, 0., 0.]))
                img, owner = raster(mesh, pose, size)
                file = frames/f'secret-{i}.png'
                self.assertTrue(cv2.imwrite(str(file), img))
                for j, item in enumerate(parts):
                    mask = (owner >= 0) & (mesh[2][owner] == j)
                    y, x = np.nonzero(mask)
                    a, b = float(x.min()+5)/size[0], float(x.max()-5)/size[0]
                    c, d = float(y.min()+5)/size[1], float(y.max()-5)/size[1]
                    item['masks'].append(dict(frame=i, sha256=_digest(file.read_bytes()),
                        outlines=[[[a, c], [b, c], [b, d], [a, d]]]))
            seeds = root/'private-seeds.json'
            seeds.write_text(json.dumps(dict(schema='companion.room-seeds.v1', parts=parts)))
            cli = Path(__file__).resolve().parents[1] / 'segment-room.py'

            def invoke(target):
                return subprocess.run([sys.executable, str(cli), str(model), str(target),
                                       '--frames', str(frames), '--seeds', str(seeds)],
                                      cwd=root, capture_output=True, timeout=80)

            target = root/'result'
            run = invoke(target)
            self.assertEqual(run.returncode, 0, run.stderr)
            report = (target/'segments.json').read_bytes()
            result = (target/'room.glb').read_bytes()
            r = json.loads(report)
            self.assertIs(r['measured'], False)
            self.assertEqual(r['modelSha256'], hashlib.sha256(result).hexdigest())
            self.assertEqual([e['editable'] for e in r['segments']], [False, True])
            self.assertEqual([e['views'] for e in r['segments']], [2, 2])
            self.assertGreater(r['diagnostics']['labeledTriangles'], len(mesh[0])*.8)
            for marker in (b'secret-', b'private-', str(root).encode(),
                           parts[0]['masks'][0]['sha256'].encode()):
                self.assertNotIn(marker, report + result + run.stdout + run.stderr)
            if os.name == 'posix':
                self.assertEqual(target.stat().st_mode & 0o077, 0)
            output, camera_info, png = load(result)
            self.assertEqual(texture, png)
            self.assertEqual(view, camera_info)
            # UVs uniquely identify each triangle in the procedural atlas.
            def ordered(model):
                uv = model[1].reshape(len(model[1]), -1)
                packed = np.column_stack([uv, model[0].reshape(len(uv), -1)])
                return packed[np.lexsort(uv.T)]
            np.testing.assert_allclose(ordered(mesh), ordered(output), atol=1.e-5)
            self.assertEqual(model.read_bytes(), source)
            self.assertNotEqual(invoke(target).returncode, 0)
            self.assertEqual((target/'room.glb').read_bytes(), result)
            (frames/'secret-1.png').write_bytes(b'changed')
            self.assertNotEqual(invoke(root/'other').returncode, 0)
            self.assertFalse((root/'other').exists())

    def test_no_remote_resources_or_unbounded_texture(self):
        raw = _fixture()
        doc, data = _unpack(raw)
        self.assertEqual(len(data), doc['buffers'][0]['byteLength'])
        for changed in (raw[:-4], raw.replace(b'image/png', b'image/jpg'),
                        raw.replace(b'"measured":false', b'"measured":true ')):
            with self.assertRaises(ValueError):
                load(changed)
