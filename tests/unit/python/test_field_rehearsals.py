"""Field deck test vectors. No media, model downloads, hardware or network."""
import csv
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from rehearse_field import DECK, PROGRESS, detect, sha
from rehearse_hdri import VIEWS
from score_field import checked_views, checklist, points, score_mode
from score_hdri_rehearsals import ALIASES, FIXTURE, REVISIONS, THRESHOLD


class DeckTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.deck = json.loads(DECK.read_text())

    def test_focused_replay_records_first_pass_and_scopes_the_cache_by_scene(self):
        import grounded_sam2_worker as worker
        import rehearse_field

        detector = Mock(device='cpu')
        deck = {k: self.deck[k] for k in ('bathroom', 'blinds')}
        caches = []

        def revisit(folder, data, detector, processor, model, embeddings):
            caches.append(embeddings)
            data['frames'][0]['elapsedMs'] += 4

        def segment(path, run, _):
            run(path.read_bytes())
            return dict(file=path.name, sha256=sha(path), elapsedMs=1)

        with (tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, {'torch': Mock()}),
              patch('_torch_device.resolve_mask_device', return_value=detector),
              patch.object(worker, 'checkpoints', return_value=(None, None)),
              patch.object(worker, 'KeyframeDetector', return_value=detector),
              patch.object(worker, 'load_sam2_image', return_value=(None, None)),
              patch.object(worker, 'grounded') as grounded, patch.object(worker, 'segment', segment),
              patch.object(rehearse_field, 'recover', revisit)):
            root = Path(tmp)
            for key in deck:
                path = root / key / 'kf-00000.jpg'
                path.parent.mkdir()
                path.write_bytes(key.encode())
                (path.parent/'views.json').write_text(json.dumps([dict(file=path.name, sha256=sha(path))]))
            detect(root, deck, 'cpu', recover_focus=True)
            self.assertIsNot(caches[0], caches[1])
            self.assertEqual(grounded.call_count, len(deck))
            for index, (key, scene) in enumerate(deck.items()):
                self.assertIs(grounded.call_args_list[index].kwargs['embeddings'], caches[index])
                folder = root / key
                self.assertFalse((folder/'wide.json').exists())
                for name, elapsed in [('initial', 1), ('focus', 5)]:
                    data = json.loads((folder / f'{name}.json').read_text())
                    self.assertEqual(data['focus'], scene['focus'])
                    self.assertEqual(data['frames'][0]['elapsedMs'], elapsed)

    def test_unique_two_to_one_inputs_and_roles(self):
        self.assertEqual(len(self.deck), 44)
        self.assertEqual(len({s['sha256'] for s in self.deck.values()}), 44)
        self.assertEqual(len({s['question'] for s in self.deck.values()}), 44)
        self.assertEqual(sum('timepoints' in s for s in self.deck.values()), 5)
        for key, s in self.deck.items():
            self.assertRegex(key, r'^[a-z0-9_]+$')
            self.assertEqual(Path(s['file']).name, s['file'])
            self.assertRegex(s['sha256'], r'^[a-f0-9]{64}$')
            self.assertIn(s['group'], {'Home', 'Work', 'Field', 'Garden'})
            self.assertTrue(s['review'] and s['title'])
            self.assertEqual('timepoints' in s, s['file'].endswith('.mp4'))
            self.assertEqual('reference' in s, s['file'].endswith('.exr'))
            labels = set(s['prompt'].split(', '))
            self.assertTrue(1 <= len(s['focus']) <= 2 and set(s['focus']) <= labels)
            self.assertTrue(2 <= len(labels) <= 16)
            if 'timepoints' in s:
                self.assertEqual(len(s['timepoints']), len(PROGRESS))
            for i in range(5):
                for mark in points(s, i):
                    kind = mark['label']
                    self.assertTrue({kind, *ALIASES.get(kind, ())} & labels, (key, kind))

    def test_known_exr_rays_preserved(self):
        old = json.loads(FIXTURE.read_text())
        common = old.keys() & self.deck.keys()
        self.assertEqual(len(common), 11)
        for key in common:
            for field, value in old[key].items():
                self.assertEqual(self.deck[key][field], value, key)

    def test_laptop_appears_mid_clip_without_carrying_an_annotation_back(self):
        clip = self.deck['01431746']
        present = ['laptop' in {p['label'] for p in points(clip, i)} for i in range(5)]
        self.assertEqual(present, [False, False, True, True, True])
        for scene in self.deck.values():
            if 'reference' in scene:
                self.assertEqual(points(scene, 0), points(scene, 3))
                self.assertEqual(points(scene, 0), points(scene, 4))

    def test_changed_pixels_or_pose_cannot_reuse_results(self):
        scene = self.deck['reading_room']
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            rows = []
            for i, (case, dy, pitch, ev) in enumerate(VIEWS):
                frame = path / f'kf-{i:05d}.jpg'
                frame.write_bytes(bytes([i]))
                rows.append(dict(file=frame.name, sha256=sha(frame), case=case,
                                 yaw=(scene['yaw'] + dy) % 360, pitch=pitch, ev=ev))
            manifest = path / 'views.json'
            manifest.write_text(json.dumps(rows))
            self.assertEqual(len(checked_views(path, scene)), 5)
            rows[1]['pitch'] = 0
            manifest.write_text(json.dumps(rows))
            with self.assertRaisesRegex(ValueError, 'pose'):
                checked_views(path, scene)
            (path / rows[0]['file']).write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'Modified'):
                checked_views(path, scene)

    def test_cannot_treat_wide_results_as_focused(self):
        scene = self.deck['01431746']
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'focus.json'
            path.write_text(json.dumps(dict(labels=scene['prompt'].split(', '), models=REVISIONS,
                                            threshold=THRESHOLD, focus=[], frames=[])))
            with self.assertRaisesRegex(ValueError, 'worker settings'):
                score_mode([], scene, 'focus', path)

    def test_each_point_tracks_the_same_ray_across_passes_and_distinguishes_pending(self):
        marks = [dict(id=i, label='lamp', xy=[80*i, 90]) for i in range(4)]
        v = dict(case='level', points=marks, wide=dict(ms=4, hits={'0': 0, '2': 1}),
                 focus=dict(ms=8, hits={'1': 1, '2': 0}))
        pending = dict(case='bright', points=marks[:1])
        report = dict(scenes=dict(test=dict(group='Home', views=[v, pending])))
        stream = io.StringIO()
        checklist(report, stream)
        stream.seek(0)
        rows = list(csv.DictReader(stream))
        self.assertEqual([row['change'] for row in rows],
                         ['lost', 'gained', 'retained', 'missed', 'reference only'])
        self.assertEqual(rows[-1]['focused'], '')


if __name__ == '__main__':
    unittest.main()
