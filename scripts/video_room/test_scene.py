"""Procedural, calibrated test scenes. No personal captures or network access."""
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

if __package__:
    from .scene import _depth_evidence, _View, build_scene
else:
    from scene import _depth_evidence, _View, build_scene


def _fixture(folder, *, gap=False):
    def grid(x, y, z):
        xx, yy = np.meshgrid(x, y)
        return np.stack([xx, yy, np.full_like(xx, z)], axis=2).reshape(-1, 3)

    x = np.linspace(-2.25, 2.25, 25)
    wall = grid(x, np.linspace(-1.5, 1.5, 17), -6)
    if gap:
        points = wall[np.abs(wall[:, 0]) >= 0.7]
    else:
        front = grid(np.linspace(-0.4, 0.4, 10), np.linspace(-0.55, 0.55, 13), -3)
        points = np.concatenate((wall, front))
    frames, cameras = [], []
    for i, eye in enumerate([-0.8, -0.4, 0, 0.4, 0.8]):
        x, y, z = points.T
        uv = np.column_stack([160+220*(x-eye)/-z, 120-220*y/-z])
        seen = np.ones(len(points), bool)
        if not gap:
            # The front panel hides part of the wall from each angle.
            seen &= ~((z == -6) & (np.abs((x+eye)/2) < 0.4) & (np.abs(y/2) < 0.55))
        cameras.append(dict(index=i, width=320, height=240, R=np.diag([1., -1., -1.]),
                            t=np.array([-eye, 0, 0]), K=np.array([[220, 0, 160], [0, 220, 120], [0, 0, 1]]),
                            dist=np.zeros(5), ids=np.flatnonzero(seen), uv=uv[seen]))
        v, u = np.indices((240, 320))
        wall_x = (u-160)*6/220+eye
        image = np.zeros((240, 320, 3), np.uint8)
        image[:] = (198, 130, 60)
        image[:, :, 1] += ((np.cos(6*wall_x)+1)*18).astype(np.uint8)
        image[(np.abs(wall_x) > 2.6) | (np.abs(v-120) > 70)] = (255, 0, 255)
        if not gap:
            image[(np.abs((u-160)*3/220+eye) <= 0.4) & (np.abs(v-120) <= 40)] = (25, 60, 225)
        frames.append(folder / f'private-{i}.png')
        assert cv2.imwrite(str(frames[-1]), image)
    return dict(points=points, cameras=cameras), frames


def _read_glb(path):
    data = path.read_bytes()
    magic, version, size, n, kind = struct.unpack_from('<4sIII4s', data)
    assert (magic, version, size, kind) == (b'glTF', 2, len(data), b'JSON')
    document = json.loads(data[20:20+n])
    binary = data[n+28:]
    assert struct.unpack_from('<I4s', data, n+20) == (len(binary), b'BIN\0')

    def view(i):
        v = document['bufferViews'][i]
        return binary[v['byteOffset']:v['byteOffset']+v['byteLength']]

    def geometry(i):
        attr = document['accessors'][i]
        return np.frombuffer(view(attr['bufferView']), '<f4').reshape(attr['count'], -1)

    parts = []
    for node in document['nodes']:
        attrs = document['meshes'][node['mesh']]['primitives'][0]['attributes']
        parts.append((node, geometry(attrs['POSITION']), geometry(attrs['TEXCOORD_0'])))
    image = cv2.imdecode(np.frombuffer(view(document['images'][0]['bufferView']), np.uint8), 1)
    return document, parts, image


class SceneTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.output = self.folder / 'room.glb'

    def test_anchored_local_geometry_and_occlusion(self):
        solution, frames = _fixture(self.folder)
        report = build_scene(solution, frames, self.output)
        doc, parts, atlas = _read_glb(self.output)
        self.assertEqual((report['surfaces'], report['components']), (1, 1))
        self.assertEqual(report['bytes'], self.output.stat().st_size)
        self.assertFalse(doc['scenes'][0]['extras']['measured'])
        self.assertFalse(report['measured'])
        self.assertFalse(any('uri' in ref for ref in doc['images'] + doc['buffers']))
        self.assertNotIn('private-', json.dumps(doc))
        self.assertNotIn(str(self.folder), json.dumps(doc))
        self.assertFalse(((atlas[:, :, 0] > 230) & (atlas[:, :, 2] > 230)).any())
        self.assertEqual(sum(len(pos)//3 for _, pos, _ in parts), report['triangles'])
        for node, pos, uv in parts:
            editable = node['extras']['editable']
            self.assertEqual(node['extras']['kind'], 'component' if editable else 'surface')
            self.assertAlmostEqual(float(pos[:, 1].min()), 0)
            self.assertAlmostEqual(float(pos[:, 0].min()+pos[:, 0].max()), 0)
            world = pos + node['translation']
            np.testing.assert_allclose(world[:, 2], -3 if editable else -6, atol=1e-5)
            self.assertTrue(((uv > 0) & (uv < 1)).all())
            x, y = (uv.reshape(-1, 3, 2).mean(1)*len(atlas)).astype(int).T
            color = atlas[y, x]
            self.assertGreater(np.mean(color[:, 2 if editable else 0] > 150), 0.97)
            if not editable:
                # No foreground object baked onto the wall behind it.
                self.assertFalse((color[:, 2] > 160).any())

    def test_real_tracks_behind_a_floating_triangle_disprove_it(self):
        # The fourth point projects into the interior. The fifth touches an edge.
        xyz = np.array([[-1., -1., -3.], [1., -1., -3.], [0., 1., -3.],
                        [0., 0., -6.], [0., -2., -6.]])
        cam = _View(0, (320, 240), np.array([[220., 0, 160], [0, 220., 120], [0, 0, 1.]]),
                    np.zeros(5), np.diag([1., -1., -1.]), np.zeros(3), np.ones(5, bool))
        faces = np.array([[0, 1, 2]])
        self.assertEqual(_depth_evidence(cam, xyz, faces)[-1].tolist(), [1])
        cam.observed[3] = False
        self.assertEqual(_depth_evidence(cam, xyz, faces)[-1].tolist(), [0])

    def test_transient_foreground_is_not_projected_into_the_scene(self):
        solution, frames = _fixture(self.folder, gap=True)
        # A saturated occluder in the reference camera has no other supporting view.
        image = cv2.imread(str(frames[2]))
        image[85:145, 99:125] = (255, 0, 255)
        cv2.imwrite(str(frames[2]), image)
        build_scene(solution, frames, self.output)
        doc, _, atlas = _read_glb(self.output)
        self.assertFalse(((atlas[:, :, 0] > 230) & (atlas[:, :, 2] > 230)).any())
        view = doc['scenes'][0]['extras']['view']
        np.testing.assert_allclose(view['eye'], [0, 0, 0])
        np.testing.assert_allclose(view['target'], [0, 0, -6])
        np.testing.assert_allclose(view['up'], [0, 1, 0])

    def test_no_triangles_across_empty_strip(self):
        solution, frames = _fixture(self.folder, gap=True)
        build_scene(solution, frames, self.output)
        _, parts, _ = _read_glb(self.output)
        for node, pos, _ in parts:
            x = (pos[:, 0]+node['translation'][0]).reshape(-1, 3)
            self.assertTrue(((x.min(1) > 0) | (x.max(1) < 0)).all())

    def test_no_geometry_from_bad_or_repeated_views(self):
        for error in ('track', 'pose', 'baseline', 'nonfinite', 'inconsistent', 'bad_image', 'out_of_range', 'collinear'):
            with self.subTest(error=error):
                solution, frames = _fixture(self.folder, gap=True)
                cams = solution['cameras']
                if error == 'track':
                    for cam in cams:
                        cam['uv'] += 10
                if error == 'out_of_range':
                    cams[0]['ids'][0] = len(solution['points'])
                if error == 'bad_image':
                    frames[-1].write_bytes(b'invalid keyframe')
                if error == 'collinear':
                    for cam in cams:
                        row = cam['uv'][:, 1] == 120
                        cam['uv'] = cam['uv'][row]
                        cam['ids'] = cam['ids'][row]
                if error == 'pose':
                    cams[0]['R'][0, 0] = 0
                if error == 'baseline':
                    solution['cameras'] = [dict(cams[0], index=i) for i in range(len(cams))]
                if error == 'nonfinite':
                    solution['points'][0, 2] = np.nan
                if error == 'inconsistent':
                    solution['cameras'] = [cams[0], cams[-1]]
                    cv2.imwrite(str(frames[-1]), np.zeros((240, 320, 3), np.uint8))
                with self.assertRaises(ValueError):
                    build_scene(solution, frames, self.output)
                self.assertFalse(self.output.exists())

    def test_never_overwrites_an_existing_export(self):
        solution, frames = _fixture(self.folder)
        self.output.write_bytes(b'prior')
        with self.assertRaises(FileExistsError):
            build_scene(solution, frames, self.output)
        self.assertEqual(self.output.read_bytes(), b'prior')


if __name__ == '__main__':
    unittest.main()
