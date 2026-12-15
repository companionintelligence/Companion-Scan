"""Check depth geometry, isolated input and upstream call contracts without downloading weights."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from generate_object_mesh import generate
from object_mesh import prepare, visible_surface


def digest(data):
    return hashlib.sha256(data).hexdigest()


class ObjectTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = folder = Path(temp.name)
        self.jpg = folder / 'kf-00000.jpg'
        Image.new('RGB', (40, 40), (190, 60, 40)).save(self.jpg)
        self.depth = folder / 'kf-00000.depth'
        self.depth.write_bytes(np.full((40,40), 2000, dtype='<u2').tobytes())
        intrinsics = dict(width=40, height=40, fx=100, fy=100, cx=20, cy=20)
        row = dict(file=self.jpg.name, intrinsics=intrinsics,
                   pose=dict(position=dict(x=1, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                   depth=dict(file=self.depth.name, width=40, height=40, unit='millimetre', type='uint16le',
                              registration='color-frame', encoding='raw', intrinsics=intrinsics))
        self.pose = folder / 'keyframes.jsonl'
        self.pose.write_text(json.dumps(row))
        mask = np.zeros((40,40), dtype=bool)
        mask[5:25, 10:30] = True
        mask[15:18, 15:18] = False
        buf = io.BytesIO()
        Image.fromarray(mask).save(buf, format="PNG")
        self.view = dict(file=self.jpg.name, scanId='scan-a', index=0, source='grounded-sam2',
                         recordSha256=digest(self.pose.read_bytes()), imageSha256=digest(self.jpg.read_bytes()),
                         depthSha256=digest(self.depth.read_bytes()), maskSha256=digest(buf.getvalue()))
        self.item = dict(maskPng=base64.b64encode(buf.getvalue()).decode(), areaPx=int(mask.sum()), review=[])
        frame = dict(file=self.jpg.name, sha256=self.view['imageSha256'], recordSha256=self.view['recordSha256'],
                     height=40, width=40, instances=[self.item])
        self.result = dict(engine='grounded-sam2', sessionId=folder.name, scanId='scan-a', frames=[frame])
        self.masks = folder / 'grounded-sam2.json'
        self.masks.write_text(json.dumps(self.result))

    def test_observed_points_are_metric_and_do_not_span_mask_holes(self):
        prepare(self.folder, self.view, self.folder, True)
        positions = np.fromfile(self.folder/'positions', dtype='<f4').reshape(-1, 3)
        faces = np.fromfile(self.folder/'indices', dtype='<u4').reshape(-1, 3)
        self.assertGreater(len(faces), 500)
        self.assertLess(faces.max(), len(positions))
        self.assertTrue((positions[:,2] == -2).all())
        self.assertAlmostEqual(positions[:,0].min(), 1 + (10.5-20)*2/100, places=5)
        normals = np.cross(positions[faces[:,1]]-positions[faces[:,0]], positions[faces[:,2]]-positions[faces[:,0]])
        self.assertTrue((normals[:,2] > 0).all())
        centers = positions[faces].mean(axis=1)
        self.assertFalse(((np.abs(centers[:,0]-0.93)<0.02) & (np.abs(centers[:,1]-0.07)<0.02)).any())
        self.assertFalse((self.folder/'object.png').exists())

    def test_keep_two_supported_surfaces_and_drop_a_remote_speck(self):
        mask = np.zeros((40,40), dtype=bool)
        mask[2:12,2:12] = mask[20:24,12:17] = mask[30:32,35:39] = True
        y,x = np.nonzero(mask)
        xyz = np.column_stack([x/100, -y/100, -np.ones(len(x))])
        grid = (y*40+x, xyz, -xyz[:,2], 1)
        visible_surface(Image.new('RGB', (40,40)), mask, grid, self.folder)
        vertices = np.fromfile(self.folder/'positions', dtype='<f4').reshape(-1,3)
        self.assertEqual(len(vertices), 120)
        self.assertLess(vertices[:,0].max(), 0.2)

    def test_generator_gets_only_the_foreground_and_empty_padding(self):
        prepare(self.folder, self.view, self.folder, False)
        with Image.open(self.folder/'object.png') as image:
            pixels = np.array(image)
        self.assertEqual(pixels.shape, (24,24,4))
        self.assertEqual((pixels[:,:,3] == 255).sum(), 391)
        self.assertFalse(pixels[pixels[:,:,3] == 0].any())
        self.assertFalse((self.folder/'positions').exists())

    def test_changed_pose_depth_rgb_mask_or_review_stops_generation(self):
        for path in (self.pose, self.depth, self.jpg):
            original = path.read_bytes()
            path.write_bytes(original+b' ')
            with self.assertRaises(ValueError):
                prepare(self.folder, self.view, self.folder, False)
            path.write_bytes(original)
        for change in ({'review':['sparse-depth']}, {'review':[], 'maskPng':'AA=='}):
            self.item.update(change)
            self.masks.write_text(json.dumps(self.result))
            with self.assertRaises(ValueError):
                prepare(self.folder, self.view, self.folder, False)
        self.assertFalse((self.folder/'object.png').exists())

    def test_generator_adapters_export_the_mesh_and_keep_the_alpha_channel(self):
        prepare(self.folder, self.view, self.folder, False)
        image, dest = self.folder/'object.png', self.folder/'generated.glb'
        mesh = Mock()
        sam = Mock(return_value={'glb':mesh})
        trellis = Mock()
        trellis.run.return_value = [Mock()]
        direct = Mock(return_value=mesh)
        shape = Mock(return_value=[mesh])
        libs = {
            'inference':SimpleNamespace(Inference=Mock(return_value=sam)),
            'trellis2.pipelines':SimpleNamespace(Trellis2ImageTo3DPipeline=Mock(from_pretrained=Mock(return_value=trellis))),
            'o_voxel':SimpleNamespace(postprocess=Mock(to_glb=Mock(return_value=mesh))),
            'direct3d':SimpleNamespace(Direct3DV3Pipeline=Mock(from_pretrained=Mock(return_value=direct))),
            'direct3d.utils.inputs':SimpleNamespace(generate_coarse_mesh=Mock(return_value='coarse'), load_vecshape=Mock()),
            'hy3dshape.pipelines':SimpleNamespace(Hunyuan3DDiTFlowMatchingPipeline=Mock(from_pretrained=Mock(return_value=shape))),
            'torch':Mock(),
        }
        with patch.dict(sys.modules, libs), patch.object(sys, 'path', list(sys.path)), patch.dict('os.environ'):
            for engine in ('sam-3d-objects', 'trellis2', 'direct3d-v3', 'hunyuan3d-2.1'):
                mesh.reset_mock()
                generate(engine, image, dest)
                mesh.export.assert_called_once_with(str(dest))
        rgb, mask = sam.call_args.args
        self.assertFalse(rgb[~mask].any())
        self.assertEqual(mask.sum(), 391)
        self.assertEqual(trellis.run.call_args.args[0].mode, 'RGBA')
        self.assertEqual(direct.call_args.args[1], 'coarse')
        self.assertTrue(direct.call_args.kwargs['background_removed'])
        self.assertEqual(shape.call_args.kwargs['image'].mode, 'RGBA')


if __name__ == '__main__':
    unittest.main()
