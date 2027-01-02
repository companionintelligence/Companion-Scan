"""Ray-trace small rooms with a known answer, save them as a capture session and ask for the object's place and size."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from object_mesh import evidence
from place_object_mesh import View, fit, place

W, H, F = 320, 240, 260
# Boxes as (centre, size), in the object's own unit. Front is +z and the foot is at y = 0.
CHAIR = [((0, .45, 0), (.5, .08, .5)), ((0, .78, -.22), (.5, .6, .06))] + [
    ((x, .2, z), (.06, .42, .06)) for x in (-.2, .2) for z in (-.2, .2)]
KETTLE = [((0, .5, 0), (.8, 1, .8)), ((0, .55, .6), (.12, .6, .4))]
STOOL = [((0, .45, 0), (.5, .1, .5)), ((0, .2, 0), (.12, .4, .12))]


def mesh(boxes):
    corner = np.array([[x, y, z] for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)])
    faces = np.array([[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1],
                      [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]])
    return (np.concatenate([corner*s + c for c, s in boxes]),
            np.concatenate([faces + 8*i for i in range(len(boxes))]))


def trace(origin, rays, boxes, turn=0., scale=1., at=(0, 0, 0)):
    """Distance along each ray to the nearest box."""
    o = place((origin-np.asarray(at))[None], -turn, 1/scale, 0)[0]
    d = place(rays, -turn, 1/scale, 0)
    best = np.full(len(rays), np.inf)
    with np.errstate(divide='ignore', invalid='ignore'):
        for c, s in boxes:
            a, b = ((np.asarray(c) + side*np.asarray(s)/2 - o)/d for side in (-1, 1))
            near, far = np.minimum(a, b).max(axis=1), np.maximum(a, b).min(axis=1)
            best = np.where((near <= far) & (near > 0), np.minimum(best, near), best)
    return best


class PlacementTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def capture(self, boxes, turn, scale, at, cameras, blockers=()):
        rng = np.random.default_rng(3)
        rows, frames, views = [], [], []
        x, y = np.meshgrid(np.arange(W)+.5, np.arange(H)+.5)
        rays = np.column_stack(((x.ravel()-W/2)/F, (H/2-y.ravel())/F, -np.ones(W*H)))
        for n, eye in enumerate(cameras):
            eye = np.asarray(eye, dtype=float)
            back = eye - (np.asarray(at) + [0, .4, 0])
            back /= np.linalg.norm(back)
            right = np.cross([0, 1, 0], back)
            right /= np.linalg.norm(right)
            rot = Rotation.from_matrix(np.column_stack([right, np.cross(back, right), back]))
            world = rot.apply(rays)
            thing = trace(eye, world, boxes, turn, scale, at)
            room = trace(eye, world, [((0, -.05, 0), (12, .1, 12)), ((0, 1.5, -3), (12, 3, .1)), *blockers])
            depth = np.minimum(thing, room)
            depth = np.where(np.isfinite(depth), depth + rng.normal(0, .004, len(depth)), 0)
            mask = (thing < room).reshape(H, W)
            name = f'kf-{n:05d}'
            Image.new('RGB', (W, H), (120, 90, 60)).save(self.folder/(name+'.jpg'))
            raw = np.round(np.clip(depth, 0, 12)*1000).astype('<u2').tobytes()
            (self.folder/(name+'.depth')).write_bytes(raw)
            intrinsics = dict(width=W, height=H, fx=F, fy=F, cx=W/2, cy=H/2)
            line = json.dumps(dict(file=name+'.jpg', intrinsics=intrinsics,
                pose=dict(position=dict(zip('xyz', eye.tolist())), rotation=dict(zip('xyzw', rot.as_quat().tolist()))),
                depth=dict(file=name+'.depth', width=W, height=H, unit='millimetre', type='uint16le',
                           registration='color-frame', encoding='raw', intrinsics=intrinsics)))
            png = io.BytesIO()
            Image.fromarray(mask).save(png, format='PNG')
            sha = lambda data: hashlib.sha256(data).hexdigest()
            image = sha((self.folder/(name+'.jpg')).read_bytes())
            rows.append(line)
            frames.append(dict(file=name+'.jpg', sha256=image, recordSha256=sha(line.encode()), width=W, height=H,
                instances=[dict(maskPng=base64.b64encode(png.getvalue()).decode(), areaPx=int(mask.sum()), review=[])]))
            views.append(dict(file=name+'.jpg', scanId='scan-a', index=0, source='grounded-sam2', imageSha256=image,
                recordSha256=sha(line.encode()), depthSha256=sha(raw), maskSha256=sha(png.getvalue())))
        (self.folder/'keyframes.jsonl').write_text('\n'.join(rows))
        (self.folder/'grounded-sam2.json').write_text(json.dumps(dict(
            engine='grounded-sam2', sessionId=self.folder.name, scanId='scan-a', frames=frames)))
        self.views = views
        return [View(*evidence(self.folder, v)[1:]) for v in views]

    def check(self, result, boxes, turn, scale, at, far=.03):
        self.assertTrue(result['accepted'], result)
        vertices, _ = mesh(boxes)
        linear = np.array(result['matrix']).reshape(4, 4).T
        placed = vertices @ linear[:3, :3].T + linear[:3, 3]
        error = np.linalg.norm(placed - place(vertices, turn, scale, np.asarray(at)), axis=1)
        self.assertLess(error.max(), far, result)

    def test_a_chair_gets_its_size_place_and_direction(self):
        # The generator's unit and origin are arbitrary: this one is 2.7 times too small and off centre.
        turn, scale, at = 2.2, .95, (.4, 0, -.6)
        views = self.capture(CHAIR, turn, scale, at, [(1.6, 1.4, 1.2), (-1.2, 1.3, 1), (.2, 1.5, 1.6)])
        vertices, faces = mesh(CHAIR)
        result = fit(vertices/2.7 + [5, 1, -3], faces, views)
        linear = np.array(result['matrix']).reshape(4, 4).T
        linear[:3, 3] += linear[:3, :3] @ [5, 1, -3]
        linear[:3, :3] /= 2.7
        self.check(dict(result, matrix=linear.T.ravel()), CHAIR, turn, scale, at)
        self.assertTrue(result['checkedOnUnseenView'])
        self.assertFalse(result['facingUncertain'])
        self.assertAlmostEqual(result['sizeM'][1], np.ptp(vertices[:, 1])*scale, delta=.03)

    def test_a_handle_decides_which_way_a_kettle_faces(self):
        turn, scale, at = .6, .24, (0, .0, 0)
        views = self.capture(KETTLE, turn, scale, at, [(.9, .7, .7), (-.5, .8, .9)])
        result = fit(*mesh(KETTLE), views)
        self.check(result, KETTLE, turn, scale, at, .02)
        self.assertFalse(result['facingUncertain'])

    def test_a_hidden_handle_leaves_the_direction_open(self):
        # Both frames look at the far side, where the body hides the handle.
        views = self.capture(KETTLE, np.pi, .24, (0, 0, 0), [(.12, .2, 1.1), (-.12, .2, 1.1)])
        result = fit(*mesh(KETTLE), views)
        self.assertTrue(not result['accepted'] or result['facingUncertain'], result)

    def test_a_shape_that_is_the_same_from_every_side_leaves_no_doubt(self):
        views = self.capture(STOOL, .3, 1, (0, 0, 0), [(1.4, 1.2, 1), (-1, 1.2, 1.2)])
        result = fit(*mesh(STOOL), views)
        self.assertTrue(result['accepted'], result)
        self.assertFalse(result['facingUncertain'])

    def test_a_table_in_front_of_the_chair_does_not_shrink_it(self):
        turn, scale, at = .5, 1, (0, 0, -.4)
        blockers = [((.35, .3, .5), (.5, .06, .5)), ((.35, .15, .5), (.4, .3, .4))]
        views = self.capture(CHAIR, turn, scale, at, [(1.2, .8, 1.8), (-.9, 1, 1.5), (.3, 1.2, 1.9)], blockers)
        self.check(fit(*mesh(CHAIR), views), CHAIR, turn, scale, at, .05)

    def test_another_shape_is_refused(self):
        views = self.capture(CHAIR, .5, 1, (0, 0, 0), [(1.4, 1.2, 1.2), (-1, 1.2, 1.4), (0, 1.3, 1.8)])
        result = fit(*mesh([((0, .5, 0), (2.4, .3, .5))]), views)
        self.assertEqual((result['accepted'], result['reason']), (False, 'poor-fit'))
        self.assertNotIn('matrix', result)

    def test_one_spot_cannot_place_a_whole_object(self):
        views = self.capture(CHAIR, .5, 1, (0, 0, 0), [(1.4, 1.2, 1.2), (1.42, 1.2, 1.2)])
        self.assertEqual(fit(*mesh(CHAIR), views), dict(accepted=False, reason='one-side'))
        self.assertEqual(fit(*mesh(CHAIR), views[:1])['reason'], 'one-side')

    def test_broken_meshes_stop_the_fit(self):
        views = self.capture(CHAIR, .5, 1, (0, 0, 0), [(1.4, 1.2, 1.2), (-1, 1.2, 1.2)])
        vertices, faces = mesh(CHAIR)
        for bad in (vertices*0, vertices*np.nan, vertices*1e6):
            with self.assertRaises(ValueError):
                fit(bad, faces, views)


if __name__ == '__main__':
    unittest.main()
