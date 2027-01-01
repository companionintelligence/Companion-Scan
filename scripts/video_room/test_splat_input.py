"""Synthetic phone walk and dataset checks. No captured photos are used."""
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import splat_input as si
from .frames import Walk
from .worker import inventory


def room_walk(folder):
    """Generate 18 training and 10 distinct return images at three depths."""
    w, h, focal = 384, 256, 340.
    v, u = np.mgrid[:h, :w].astype(np.float32)
    rays = np.stack(((u - (w-1)/2)/focal, (v - (h-1)/2)/focal, np.ones_like(u)), axis=-1)
    rng = np.random.default_rng(419)
    textures = []
    for tint in [(192, 167, 149), (100, 149, 205), (119, 174, 134)]:
        noise = rng.normal(0., 58., (600, 900)).astype(np.float32)
        noise = cv2.GaussianBlur(noise, (5, 5), .82)
        for _ in range(260):
            x, y = rng.integers([100, 110], [800, 490])
            cv2.circle(noise, (x, y), int(rng.integers(2, 12)), float(rng.uniform(-83, 51)), 2)
        textures.append(np.clip(noise[:, :, None] + tint, 0, 255).astype(np.uint8))
    for i, offset in enumerate(np.r_[np.linspace(-.76, .76, 18), np.linspace(.71, -.61, 10)]):
        # A short arc in front of a wall and two closer, overlapping panels.
        center = [offset, .075*np.sin(3*offset)+(.055 if i >= 18 else 0), -.28*offset**2]
        rot = cv2.Rodrigues(np.array([0., -.19*offset, .025*offset]))[0]
        direction = rays @ rot.T
        frame = np.zeros((h, w, 3), np.uint8)
        for j, depth in enumerate((5.3, 3.4, 2.25)):
            point = direction * ((depth-center[2])/direction[:, :, 2:]) + center
            x, y = point[:, :, 0], point[:, :, 1]
            visible = (np.ones_like(x, dtype=bool) if j == 0 else
                       ((x > .24) & (x < 1.55) & (y > -.68) & (y < .55)) if j == 1 else
                       ((x > -.77) & (x < .07) & (y > -.30) & (y < .62)))
            value = cv2.remap(textures[j], (x*focal/depth + 450).astype('f'),
                              (y*focal/depth + 300).astype('f'), cv2.INTER_LINEAR)
            frame[visible] = value[visible]
        if not cv2.imwrite(str(folder/f'frame-{i:06}.jpg'), frame, [cv2.IMWRITE_JPEG_QUALITY, 97]):
            raise ValueError('Could not write fixture.')


class SplatInputTest(unittest.TestCase):
    def setUp(self):
        parent = TemporaryDirectory()
        self.addCleanup(parent.cleanup)
        self.root = Path(parent.name).resolve()
        self.source = self.root/'private-phone'
        self.source.mkdir()
        self.work = self.root/'work'
        self.work.mkdir()

    def test_private_phone_export_to_nerfstudio_with_ten_unseen_views(self):
        # The phone reports a placeholder pose. Only visual observations
        # should control alignment and none of the pose metadata may leak.
        room = self.source/'walk-1'/'room-1-epoch-0'
        part = room/'part-1'
        part.mkdir(parents=True)
        room_walk(part)
        rows = [dict(file='part-1/'+path.name, timestamp=i*250, scaleMode='native-metric',
                     position=[99999, 0, 0], rotation=[0, 0, 0, 1])
                for i, path in enumerate(sorted(part.iterdir()))]
        (room/'poses.json').write_text(json.dumps(dict(version=1, frames=rows)))
        stage = self.root/'stage'
        stage.mkdir()
        jobs, _ = inventory(self.source, stage)
        data, views, metrics = si.prepare_splat(stage/jobs[0], True, self.work)
        self.assertEqual(metrics['trainingFrames'], 18)
        self.assertEqual(metrics['geometry']['registered_frames'], 18)
        self.assertEqual(metrics['registeredChecks'], 10, metrics)
        self.assertEqual(metrics['failures'], [])
        self.assertEqual(len(views), 10)
        self.assertNotIn(str(self.root), json.dumps(metrics, allow_nan=False))
        self.assertEqual({f.name for f in data.iterdir()}, {'images', 'transforms.json', 'sparse_pc.ply'})
        self.assertEqual(len(list((data/'images').iterdir())), 18)
        text = (data/'transforms.json').read_text()
        for marker in ('private-phone', 'frame-', 'timestamp', 'native-metric', 'walk-', 'check-'):
            self.assertNotIn(marker, text)
        doc = json.loads(text)
        points = si.read_seed(data)
        self.assertEqual(doc['ply_file_path'], 'sparse_pc.ply')
        self.assertEqual(points.shape, (metrics['geometry']['sparse_points'], 3))
        self.assertGreater(len(points), 160)
        self.assertEqual(len(doc['frames']), 18)
        np.testing.assert_allclose(doc['frames'][0]['transform_matrix'], np.eye(4), atol=1.e-6)
        for i, row in enumerate(doc['frames']):
            self.assertEqual(row['file_path'], f'images/{i:04}.png')
            pixels = cv2.imread(str(data/row['file_path']), cv2.IMREAD_UNCHANGED)
            self.assertEqual(pixels.shape, (row['h'], row['w'], 4))
            self.assertTrue((pixels[:, :, 3] == 255).all())
            self.assertEqual(row['cx'], row['w']/2)
            self.assertEqual(row['cy'], row['h']/2)
            camera = np.array(row['transform_matrix'])
            xyz = (points-camera[:3, 3]) @ camera[:3, :3]
            self.assertGreater((xyz[:, 2] < 0).mean(), .95)
        for i, view in enumerate(views):
            self.assertEqual(view['image'].shape, (doc['h'], doc['w'], 3))
            self.assertEqual(view['image'].dtype, np.uint8)
            self.assertAlmostEqual(view['K'][0, 2], doc['cx']-.5)
            self.assertEqual(view['t'].shape, (3,))
            self.assertAlmostEqual(np.linalg.det(view['R']), 1.)
            # Compare channel order with the final ten original frames.
            src = cv2.imread(str(part/f'frame-{18+i:06}.jpg'))[:, :, ::-1]
            np.testing.assert_allclose(view['image'].mean((0, 1)), src.mean((0, 1)), atol=3.)

    def test_video_is_split_before_the_solver_and_metadata_stays_out(self):
        room_walk(self.source)
        video = self.root/'private clip.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-framerate', '24', '-i',
                        str(self.source/'frame-%06d.jpg'), '-vcodec', 'mpeg4', '-q:v', '2',
                        '-metadata', 'title=private title', str(video)], check=True)
        with patch.object(si, 'solve_frames', side_effect=ValueError('reached solver')) as solve:
            with self.assertRaisesRegex(ValueError, 'reached solver'):
                si.prepare_splat(video, False, self.work)
            inputs = solve.call_args.args[0]
        self.assertEqual(len(inputs), 18)
        self.assertTrue(all(p.name.startswith('walk-') and b'private' not in p.read_bytes()
                            for p in inputs))
        self.assertEqual(len(list((self.work/'frames').glob('check-*'))), 10)
        self.assertFalse((self.work/'train').exists())

    def test_repeated_checks_never_reach_solver_and_short_input_is_refused(self):
        room_walk(self.source)
        images = sorted(self.source.iterdir())
        shutil.copyfile(images[6], images[-1])
        with patch.object(si, 'solve_frames') as solve:
            with self.assertRaisesRegex(ValueError, 'Repeated holdout'):
                si.prepare_splat(self.source, True, self.work)
            for img in images[17:]:
                img.unlink()
            short = self.root/'short'
            short.mkdir()
            with self.assertRaisesRegex(ValueError, 'at least 18'):
                si.prepare_splat(self.source, True, short)
            solve.assert_not_called()
        self.assertFalse((self.work/'train').exists())

    def test_failed_and_repeated_placements_keep_their_slots(self):
        points = np.array([[x/8, y/8, 2.] for x in range(-3, 4) for y in range(-3, 4)])
        k = np.array([[100., 0., 64.], [0., 100., 64.], [0., 0., 1.]])
        pose = dict(R=np.eye(3), t=np.zeros(3))
        near = dict(R=np.eye(3), t=np.array([.001, 0., 0.]))
        other = dict(R=np.eye(3), t=np.array([.1, 0., 0.]))
        camera = dict(width=128, height=128, K=k, dist=np.zeros(5))
        k, maps = si._projection(camera)
        image = np.zeros((128, 128, 3), np.uint8)
        walk = Walk([None], [(None, [])]*10, {})
        failures = []
        fit = (image, other, 49)
        with patch.object(si, '_read', return_value=image), patch.object(si, '_locate',
                side_effect=[None, cv2.error(), (image, near, 49), fit]+[fit]*6):
            views = si._views(dict(points=points, cameras=[pose]), walk, [si._thumb(image)], k, maps, failures)
        self.assertEqual([i for i, view in enumerate(views) if view is not None], [3])
        self.assertEqual([x['sample'] for x in failures], [1, 2, 3, 5, 6, 7, 8, 9, 10])
        self.assertEqual([x['reason'] for x in failures[:3]], ['pose', 'pose', 'insufficient-new-view'])

    def test_transparent_sources_cannot_be_relabeled_opaque(self):
        path = self.source/'photo.jpg'
        for dtype in (np.uint8, np.uint16):
            rgba = np.full((128, 128, 4), np.iinfo(dtype).max, dtype)
            path.write_bytes(cv2.imencode('.png', rgba)[1].tobytes())
            si._require_opaque(self.source)
            rgba[1, 1, 3] -= 1
            path.write_bytes(cv2.imencode('.png', rgba)[1].tobytes())
            with self.assertRaisesRegex(ValueError, 'opaque'):
                si._require_opaque(self.source)

    def test_lens_correction_never_scores_black_padding(self):
        k = np.array([[200., 0., 159.5], [0., 200., 119.5], [0., 0., 1.]])
        camera = dict(width=320, height=240, K=k, dist=np.array([.15, 0., 0., 0., 0.]))
        pinhole, maps = si._projection(camera)
        corrected = cv2.remap(np.full((240, 320), 255, np.uint8), *maps, cv2.INTER_LINEAR)
        h, w = corrected.shape
        self.assertTrue((corrected == 255).all())
        self.assertLess(h, 240)
        self.assertLess(w, 320)
        np.testing.assert_allclose(pinhole[:2, 2], [(w-1)/2, (h-1)/2])

    def test_perspective_transform_inverts_the_pose_and_only_flips_camera_axes(self):
        rotation = cv2.Rodrigues(np.array([.52, -.2, .33]))[0]
        shift = np.array([1.2, -.5, .75])
        pose = np.asarray(si._transform(dict(R=rotation, t=shift)))
        xyz = np.array([2.6, 1.2, -3.1])
        point = rotation @ xyz + shift
        np.testing.assert_allclose(pose @ np.r_[point*[1., -1., -1.], 1.], np.r_[xyz, 1.])

    def test_seed_is_fixed_layout_finite_and_exact_length(self):
        points = np.arange(600, dtype=float).reshape(-1, 3)
        colors = np.full((200, 3), 77, np.uint8)
        si._seed(self.work, dict(points=points, colors=colors, metrics=dict(sparse_points=190)))
        np.testing.assert_array_equal(si.read_seed(self.work), points[:190])
        path = self.work/'sparse_pc.ply'
        data = path.read_bytes()
        for blob in (data+b'!', data[:-1], data.replace(b'float x', b'uchar x'),
                     data[:-15]+np.array([np.inf], '<f4').tobytes()+data[-11:]):
            path.write_bytes(blob)
            with self.assertRaisesRegex(ValueError, 'training seed'):
                si.read_seed(self.work)
