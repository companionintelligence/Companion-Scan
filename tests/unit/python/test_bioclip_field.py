"""Offline field prompt and abstention checks, independent of model downloads."""
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
import scan_tag_models as models


class FieldSuggestions(unittest.TestCase):
    def test_outdoor_prompts_only_compare_compatible_forms(self):
        cases = {
            "tree": "tree", "tree trunk": "wood", "fallen log": "wood", "shrub": "plant",
            "fern": "plant", "moss": "plant", "seedling": "plant", "flower": "flower",
            "leaf": "leaf", "pine cone": "conifer cone", "fruit": "fruit", "vegetable": "vegetable",
            "potted plant": "plant", "houseplant": "houseplant", "mushroom": "fungus", "fungus": "fungus",
            "squirrel": "animal", "wildlife": "animal", "wildflower": "flower", "stump": "wood",
        }
        for label, expected in cases.items():
            self.assertEqual(models.ALIASES[label], expected)
        for unrelated in ("tree stand", "mushroom lamp", "flower pot", "fruit bowl", "traffic cone", "chair", "plant pot"):
            self.assertNotIn(unrelated, models.ALIASES)
        self.assertFalse(set(models.GROUPS["houseplant"]) & set(models.GROUPS["tree"]))
        self.assertEqual(set(models.GROUPS["fungus"]), {
            "cap and stem mushroom", "shelf fungus", "puffball fungus", "coral fungus", "cup fungus",
        })

    def test_near_ties_invalid_vectors_and_nonpositive_winners_abstain(self):
        for values in ([.8, .8, .1, .1], [.809, .8, .1, .1], [0, -.2, -.3, -.4],
                       [.8, .5, .4, float("nan")], [1.2, .5, .4, .1], [.8, .5]):
            self.assertEqual(models.biology_candidates("tree", values), [])

    def test_stable_rank_preserves_unscaled_cosines_and_limit(self):
        self.assertEqual(models.biology_candidates("tree", [.12, .214567, -.2, .16]), [
            {"label": "conifer", "cosine": .21457},
            {"label": "leafless tree", "cosine": .16},
            {"label": "broadleaf tree", "cosine": .12},
        ])

    def test_crops_cannot_change_detection_or_assign_an_authoritative_taxon(self):
        torch, clip, pil, model = (MagicMock() for _ in range(4))
        torch.inference_mode.return_value = lambda run: run
        image = pil.Image.open.return_value.convert.return_value
        image.width = image.height = 100
        clip.create_model_and_transforms.return_value = model, None, MagicMock()
        scores = (model.encode_image.return_value @ model.encode_text.return_value.T)[0].cpu().tolist
        scores.side_effect = [[.23, .12, .01, .1], [.2, .201, .02, .1]]
        with patch.dict(sys.modules, {"open_clip": clip, "torch": torch, "PIL": pil}), \
                patch.object(models, "directory", return_value=Path("offline")):
            suggest = models.bioclip("cpu", min_side=64)
            self.assertFalse(model.encode_text.called)
            items = [dict(label=name, review=[], bboxPx=[0, 0, 63, 63])
                     for name in (" Tree ", "tree", "tree", "flower", "mushroom lamp")]
            items[2]["bboxPx"][2] = 62
            items[3]["review"].append("surface")
            suggest(b"test", items)
        self.assertEqual(items[0]["label"], " Tree ")
        self.assertEqual(items[0]["biology"]["status"], "unconfirmed")
        self.assertEqual(items[0]["biology"]["group"], "tree")
        self.assertEqual(items[1]["biologySkipped"], "ambiguous")
        self.assertEqual(items[2]["biologySkipped"], "small-crop")
        for item in items[1:]:
            self.assertNotIn("biology", item)
        self.assertEqual(model.encode_text.call_count, 1)
        self.assertEqual(model.encode_image.call_count, 2)


if __name__ == "__main__":
    unittest.main()
