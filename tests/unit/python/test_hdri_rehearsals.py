"""Offline regression checks. No panoramas or inference required."""
import base64
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from rehearse_hdri import CX, CY, HEIGHT, VIEWS, WIDTH, project
from score_hdri_rehearsals import FIXTURE, MAX_INSTANCES, REVISIONS, match, score, sha


def mask(label, *pixels, confidence=.8, held=False):
    image = Image.new('1', (WIDTH, HEIGHT))
    for xy in pixels:
        image.putpixel(xy, 1)
    stream = io.BytesIO()
    image.save(stream, format='PNG')
    return dict(label=label, areaPx=len(pixels), review=['check'] if held else [],
                detectorScore=confidence, maskPng=base64.b64encode(stream.getvalue()).decode())


class CameraTest(unittest.TestCase):
    def test_identity_and_edges(self):
        for xy in [(0, 0), (959, 719), (131, 124)]:
            self.assertEqual(project(*xy, 0, 0), list(xy))
        self.assertIsNone(project(CX, CY, 180, 0))  # Behind.
        self.assertIsNone(project(CX, CY, 50, 0))   # Beyond horizontal field.
        self.assertIsNone(project(CX, CY, 0, -40))  # Beyond vertical field.

    def test_yaw_pitch_signs_and_combination(self):
        # Camera turns to the right or up, so a fixed center ray moves left or down.
        self.assertEqual(project(480, 360, 45, 0), [0, 360])
        self.assertEqual(project(480, 360, 0, 30), [480, 637])
        self.assertEqual(project(480, 360, 18, -18), [316, 204])

    def test_dataset_retains_all_markers_and_cases(self):
        scenes = json.loads(FIXTURE.read_text())
        self.assertEqual(len(scenes), 15)
        self.assertEqual([case for case, *_ in VIEWS], ['level', 'up', 'down', 'shadow', 'bright'])
        for scene in scenes.values():
            self.assertEqual(len(scene['reference']), 5)
            for _, x, y in scene['reference']:
                self.assertEqual(project(x, y, 0, 0), [x, y])


class AssignmentTest(unittest.TestCase):
    def test_fixture_specific_light_counts_only_in_the_supported_direction(self):
        pt = (501, 119)
        point = dict(id=3, label='light', xy=pt)
        self.assertEqual(match([point], [mask('fluorescent light', pt)]), {'3': 0})
        self.assertEqual(match([point], [mask('light switch', pt)]), {})
        self.assertEqual(match([{**point, 'label': 'fluorescent light'}], [mask('light', pt)]), {})

    def test_reassigns_broad_mask_and_prefers_stronger_exact_pixel(self):
        a, b = (50, 100), (80, 300)
        pts = [dict(id=0, label='shrub', xy=a), dict(id=4, label='shrub', xy=b)]
        items = [mask('shrub', a, b), mask('shrub', a, confidence=.4), mask('shrub', a)]
        self.assertEqual(len(match(pts, items[:1])), 1)
        self.assertEqual(match(pts, items), {'0': 2, '4': 0})

    def test_exact_aliases_review_threshold_and_pixel(self):
        xy = (30, 50)
        pts = [dict(id=3, label='monitor', xy=xy)]
        bad = [mask('monitor stand', xy), mask('tv', xy, held=True), mask('monitor', (50, 30)),
               mask('monitor', xy, confidence=.29)]
        self.assertEqual(match(pts, bad), {})
        self.assertEqual(match(pts, bad + [mask('computer monitor', xy, confidence=.30)]), {'3': 4})
        with self.assertRaisesRegex(ValueError, 'area'):
            match(pts, [dict(mask('monitor', xy), areaPx=7)])


class PairTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / 'scene'
        self.folder.mkdir()
        source = self.root / 'scene_4k.exr'
        source.write_bytes(b'test panorama')
        self.manifest = {'scene': dict(sha256=sha(source), yaw=0, reference=[['bag', 480, 360]],
                                       prompt='bag, chair', focus=['bag'])}
        self.views = []
        self.runs = {}
        for i, (case, dy, pitch, ev) in enumerate(VIEWS):
            path = self.folder / f'kf-{i:05d}.jpg'
            Image.new('RGB', (WIDTH, HEIGHT), (10 * i, 0, 0)).save(path)
            p = dict(id=0, label='bag', xy=project(480, 360, dy, pitch))
            self.views.append(dict(file=path.name, sha256=sha(path), case=case, yaw=dy % 360, pitch=pitch,
                                   ev=ev, points=[p]))
        self.write('views', self.views)
        for mode in ('wide', 'focus'):
            frames = []
            for i, view in enumerate(self.views):
                items = [mask('handbag', tuple(view['points'][0]['xy']))] if (i == 0) == (mode == 'wide') else []
                frames.append(dict(file=view['file'], sha256=view['sha256'], width=WIDTH, height=HEIGHT,
                                   elapsedMs=i+1, instances=items))
            self.runs[mode] = dict(schemaVersion=1, sessionId='scene', engine='grounded-sam2', models=REVISIONS,
                                   threshold=.3, device='cpu', labels=['bag', 'chair'], frames=frames,
                                   focusLabels=['bag'] if mode == 'focus' else [], maxInstancesPerFrame=MAX_INSTANCES)
            self.write(mode, self.runs[mode])

    def write(self, stem, content):
        (self.folder / (stem + '.json')).write_text(json.dumps(content))

    def evaluate(self):
        return score(self.root, self.manifest, self.root)

    def test_losses_and_gains_count_separately(self):
        result = self.evaluate()
        self.assertEqual(result['totals']['checks'], 5)
        self.assertEqual(result['totals']['gained'], 4)
        self.assertEqual(result['totals']['lost'], 1)
        self.assertEqual(result['totals']['focus']['medianMs'], 3)
        self.assertEqual(result['cases']['level']['lost'], 1)
        self.assertEqual(result['cases']['bright']['focus']['hits'], 1)

    def test_rejects_mismatched_worker_inputs(self):
        original = self.runs['focus']
        for change in [dict(models={}), dict(focusLabels=[]), dict(device='other'), dict(labels=['chair']),
                       dict(frames=original['frames'][:-1]), dict(frames=original['frames'][::-1]),
                       dict(frames=[dict(f, sha256='stale') for f in original['frames']])]:
            with self.subTest(field=next(iter(change))), self.assertRaises(ValueError):
                self.write('focus', dict(original, **change))
                self.evaluate()

    def test_rejects_incomplete_or_tampered_inputs(self):
        self.write('views', self.views[:-1])
        with self.assertRaisesRegex(ValueError, 'incomplete view'):
            self.evaluate()
        self.write('views', self.views)
        (self.folder / 'kf-00003.jpg').write_bytes(b'different image')
        with self.assertRaisesRegex(ValueError, 'hash mismatch'):
            self.evaluate()
        (self.root / 'scene_4k.exr').write_bytes(b'wrong panorama')
        with self.assertRaisesRegex(ValueError, 'revision mismatch'):
            self.evaluate()
        (self.root / 'scene_4k.exr').unlink()
        with self.assertRaises(FileNotFoundError):
            self.evaluate()


if __name__ == '__main__':
    unittest.main()
