import json
import unittest
from unittest.mock import patch

from score import FILES, FRAMES, LABELS, QUERIES, calibrate, check_inputs, compare, trial


class EvidenceTests(unittest.TestCase):
    def test_labels(self):
        rooms = LABELS["test"] + LABELS["calibration"]
        self.assertEqual(len(rooms), len(set(rooms)))
        self.assertEqual(set(rooms), set(LABELS["turns"]))
        files = json.loads((FILES / "panoramas.json").read_text())
        self.assertEqual(set(rooms), set(files))
        self.assertEqual(len(rooms), len(set(files.values())))
        self.assertEqual(len(QUERIES), len(set(QUERIES)))
        for queries in LABELS["turns"].values():
            for label, turns in queries.items():
                self.assertIn(label, QUERIES)
                self.assertEqual(turns, sorted(set(turns) & set(range(8))))

    def test_incomplete_output_and_nonfinite_scores_fail(self):
        scores = {frame: dict.fromkeys(QUERIES, 1) for frame in FRAMES}
        check_inputs(scores)
        scores[FRAMES[0]][QUERIES[0]] = float("nan")
        self.assertRaises(ValueError, check_inputs, scores)
        del scores[FRAMES[0]]
        self.assertRaises(ValueError, check_inputs, scores)

    def test_reject_mismatched_photos_and_prompt_cache(self):
        def result(method, value):
            return {
                "methods": {method: {f: dict.fromkeys(QUERIES, value) for f in FRAMES}},
                "ms": [10] * len(FRAMES), "first_ms": 90, "peak_kib": 800,
                "hashes": dict(zip(FRAMES, FRAMES)),
            }

        base = result("siglip", 0.7)
        with self.assertRaisesRegex(ValueError, "Cached"):
            compare([base, result("siglip_cached", 0.8)])
        other = result("siglip_cached", 0.7)
        self.assertEqual(len(compare([base, other])), 2)
        other["hashes"][FRAMES[0]] = "changed"
        with self.assertRaisesRegex(ValueError, "Mismatched"):
            compare([base, other])

    def test_held_out_labels_cannot_affect_threshold(self):
        scores = {frame: dict.fromkeys(QUERIES, 0.0057) for frame in FRAMES}
        with patch.dict(LABELS["turns"], {r: None for r in LABELS["test"]}):
            self.assertEqual(calibrate(scores), 0.0057)

    def test_one_hit_abstains(self):
        self.assertEqual(trial([0, 2], [1, 0, 0.59], 0.6)["abstained"], 1)
        self.assertEqual(trial([0, 2], [1, 0, 0.6], 0.6)["supported"], 1)

    def test_late_false_hit_invalidates_final_list(self):
        result = trial([0, 1], [1, 1, 1], 1)
        self.assertEqual(result["supported"], 1)
        self.assertEqual(result["supported_through_end"], 0)
        self.assertEqual(result["wrong_links_through_end"], 1)

    def test_answers_can_be_wrong_even_when_two_photos_eventually_exist(self):
        first = trial([2, 3], [1, 1, 1, 1], 1)
        self.assertEqual((first["tp"], first["fp"], first["early"], first["supported"]), (2, 2, 1, 0))
        late = trial([0, 1], [0, 1, 1], 1)
        self.assertEqual((late["early"], late["supported"]), (0, 0))
        absent = trial([], [1, 1], 1)
        self.assertEqual((absent["eligible"], absent["answered"], absent["early"]), (0, 1, 1))


if __name__ == "__main__":
    unittest.main()
