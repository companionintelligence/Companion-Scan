"""Check that changes in paired recall cannot disappear in the total."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'support'))
from compare_field_recovery import changes, summarize


class FieldDiffTest(unittest.TestCase):
    @staticmethod
    def views():
        return [dict(case=case, sha256='a'*64, points=[dict(id=0, label='tree', xy=[1, 2])],
                     before=dict(hits=before), after=dict(hits=after))
                for case, before, after in [('level', {'0': 1}, {}), ('up', {}, {'0': 0})]]

    def test_a_gain_and_loss_of_the_same_panorama_point_are_both_visible(self):
        rows = list(changes('forest', {}, self.views()))
        self.assertEqual([r['outcome'] for r in rows], ['lost', 'gained'])
        self.assertEqual(summarize(rows), dict(checks=2, before=1, after=1, retained=0, lost=1,
                                               gained=1, missed=0, groups=1, seenBefore=1, seenAfter=1))

    def test_never_join_video_frames_or_points_in_different_scenes(self):
        rows = list(changes('clip', {'timepoints': []}, self.views()))
        rows.extend(changes('forest', {}, self.views()))
        rows.extend(changes('garden', {}, self.views()))
        self.assertEqual(summarize(rows)['groups'], 4)
        self.assertEqual(summarize(rows)['seenAfter'], 3)
        self.assertEqual(summarize(rows)['seenBefore'], 3)
