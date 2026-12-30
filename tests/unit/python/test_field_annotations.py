"""Exercise the post-hoc audit through the production scorer, without real images or models."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'support'))
import audit_field_annotations as audit
from rehearse_field import PROGRESS
from rehearse_hdri import HEIGHT, VIEWS, WIDTH
from score_field import REVISIONS, THRESHOLD


def mask(label, xy):
    image = Image.new('1', (WIDTH, HEIGHT))
    image.putpixel(xy, 1)
    stream = io.BytesIO()
    image.save(stream, format='PNG')
    return dict(label=label, areaPx=1, detectorScore=.8, review=[], bboxPx=[*xy, *xy],
                maskPng=base64.b64encode(stream.getvalue()).decode())


class AnnotationAudit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.root = Path(folder.name)
        cls.deck = json.loads(audit.DECK.read_text())
        cls.review = json.loads(audit.REVIEW.read_text())
        groups = {g['scene']: g for g in cls.review['groups']}
        for key, scene in cls.deck.items():
            path = cls.root / key
            path.mkdir()
            views, frames = [], []
            for i, (case, dy, pitch, ev) in enumerate(VIEWS):
                file = f'kf-{i:05d}.jpg'
                raw = (key + file).encode()
                (path / file).write_bytes(raw)
                digest = hashlib.sha256(raw).hexdigest()
                frame = dict(file=file, sha256=digest, width=WIDTH, height=HEIGHT, elapsedMs=0, instances=[])
                view = dict(file=file, sha256=digest, yaw=(scene['yaw']+dy) % 360, pitch=pitch, ev=ev, case=case)
                if 'timepoints' in scene:
                    case = f't{int(PROGRESS[i]*100):02d}'
                    view.update(case=case, index=scene['indices'][i], seconds=i, yaw=scene['yaw'], pitch=0, ev=0)
                if key in groups and case in groups[key]['views']:
                    groups[key]['views'][case] = digest
                    if key == 'machine_shop_01':
                        frame['instances'] = [mask('box', (491, 469) if case == 'down' else (650, 664))]
                    else:
                        frame['instances'] = [mask('window', (172, 65))]
                if key == 'comfy_cafe' and case == 'up':
                    frame['instances'] = [mask('chair', (322, 697))]
                views.append(view)
                frames.append(frame)
            (path / 'views.json').write_text(json.dumps(views))
            result = dict(labels=scene['prompt'].split(', '), models=REVISIONS, threshold=THRESHOLD,
                          focus=scene['focus'], frames=frames, device='cpu')
            (path / 'focus.json').write_text(json.dumps(result))

    def run_audit(self, review):
        with patch.object(audit, 'REVIEW') as fixture:
            fixture.read_text.return_value = json.dumps(review)
            return audit.audit(self.root, self.root, self.root)

    def test_preserves_denominator_and_scores_every_view_in_both_runs(self):
        report = self.run_audit(self.review)
        for key, hits in [('original', 0), ('candidate', 9)]:
            result = report[key]
            self.assertEqual((result['frames'], result['checks']), (220, 600))
            self.assertEqual((result['before'], result['after']), (hits, hits))
        self.assertEqual(len(report['edits']), 9)
        self.assertTrue(any(row['scene'] == 'comfy_cafe' and row['view'] == 'up' and row['label'] == 'chair'
                            for row in report['remainingMisses']))

    def test_rejects_source_anchor_and_frame_drift(self):
        group = self.review['groups'][1]
        scene = self.deck[group['scene']]
        for change in [dict(original=['window',172,219]), dict(sourceSha256='0'*64),
                       dict(candidate=scene['timepoints'][0][0])]:
            with self.assertRaises(ValueError):
                audit.amend(scene, {**group, **change})
        for views in [{**group['views'], 't75':'0'*64}, {'t50':group['views']['t50']}]:
            with self.assertRaisesRegex(ValueError, 'unreviewed JPEG'):
                self.run_audit(dict(self.review, groups=[self.review['groups'][0], dict(group, views=views)]))

    def test_rejects_missing_and_duplicate_groups_or_points(self):
        group = self.review['groups'][0]
        for groups in [[group], [group, group]]:
            with self.assertRaisesRegex(ValueError, 'group'):
                self.run_audit(dict(self.review, groups=groups))
        point = dict(scene='room', view='up', mark=1)
        with self.assertRaisesRegex(ValueError, 'Duplicate point'):
            audit.keyed([point, point])
        # Changing a panorama ray so that it projects into a different set of views is invalid.
        moved = dict(group, candidate=['box', 480, 360])
        with self.assertRaisesRegex(ValueError, 'dropped or added points'):
            self.run_audit(dict(self.review, groups=[moved, self.review['groups'][1]]))
