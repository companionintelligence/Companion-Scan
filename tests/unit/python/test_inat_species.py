"""Offline checks for the versioned field catalog and optional crop classifier."""
import csv
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
import inat_species as field
import scan_tag_models as models


class FieldCatalog(unittest.TestCase):
    def test_snapshot_has_distinct_official_ids_and_only_supported_groups(self):
        groups = field.catalog()
        self.assertEqual({k: len(v) for k, v in groups.items()}, {"plant": 186, "animal": 296})
        taxa = groups["plant"] + groups["animal"]
        names = {row["taxonId"]: row["name"] for row in taxa}
        self.assertEqual(len(names), len(taxa))
        self.assertEqual(len(set(names.values())), len(taxa))
        self.assertEqual(names[57983], "Helianthus annuus")
        self.assertEqual(names[48662], "Danaus plexippus")
        self.assertTrue(all(r["group"] == "plant" for r in groups["plant"]))
        for row in groups["animal"]:
            self.assertIn(row["group"], {"bird", "mammal", "arachnid", "insect", "mollusk",
                                         "fish", "amphibian", "reptile", "other"})
        for identifier, name in names.items():
            self.assertGreater(identifier, 0)
            self.assertRegex(name, "^[A-Z][a-z]+ [a-z-]+$")

    def test_reference_manifest_keeps_out_of_list_controls(self):
        path = Path(field.__file__).with_name("inat-replay.tsv")
        with path.open(encoding="utf-8") as fixture:
            samples = list(csv.DictReader(fixture, delimiter="\t"))
        taxa = {r["taxonId"]: r["name"] for values in field.catalog().values() for r in values}
        self.assertEqual(len({r["photoId"] for r in samples}), 26)
        self.assertEqual(len({r["observationId"] for r in samples}), 26)
        self.assertEqual(sum(int(r["taxonId"]) in taxa for r in samples), 16)
        for row in samples:
            self.assertRegex(row["sha256"], "^[a-f0-9]{64}$")
            self.assertIn(row["label"], field.SUBGROUP)
            identifier = int(row["taxonId"])
            if identifier in taxa:
                self.assertEqual(taxa[identifier], row["name"])
            else:
                self.assertNotIn(row["name"], taxa.values())

    def test_taxonomy_substitution_rejected(self):
        with patch.object(Path, "read_text", return_value='{"taxa":[]}'), self.assertRaises(ValueError):
            field.catalog()

    def test_small_image_review_and_unrelated_labels_cannot_force_a_match(self):
        for label in ("mushroom", "fungus", "toadstool", "houseplant", "fruit", "vegetable",
                      "dog", "person", "chair", "plant pot", "tree stand", "moss", "rock"):
            item = {}
            self.assertIsNone(field.eligible(item, label))
            self.assertEqual(item, {"speciesSkipped": "unsupported"})
        for reason, review, edge in [("review", ["near-full-frame"], 99), ("small-crop", [], 62)]:
            item = dict(review=review, bboxPx=[0, 0, edge, 99])
            self.assertIsNone(field.eligible(item, "tree"))
            self.assertEqual(item["speciesSkipped"], reason)
        self.assertEqual(field.eligible(dict(review=[], bboxPx=[0, 0, 63, 99]), "butterfly"), "insect")

    def test_weak_or_unstable_scores_and_wrong_animal_groups_abstain(self):
        taxa = [{"group": "mammal"}, {"group": "bird"}, {"group": "bird"}]
        for scores in ([.92, .78, .6], [.1, .68, .3], [.2, .81, .8], [.2, .84, .84],
                       [.4, .85, float("nan")], [.4, float("inf"), 0], [.4, 1.3, 0], [.4, .9]):
            self.assertEqual(field.ranking(taxa, "bird", scores), [])
        self.assertEqual(field.ranking(taxa, "animal", [.72, .9, .73]), [1, 2])


class OptionalSpecies(unittest.TestCase):
    def test_local_crop_shortlist_preserves_detector_and_rejects_disagreeing_views(self):
        # This label only activates the species comparison. No generic animal fallback.
        torch, clip, pil, model = (MagicMock() for _ in range(4))
        torch.inference_mode.return_value = lambda run: run
        image = pil.Image.open.return_value.convert.return_value
        image.width, image.height = 256, 256
        image.crop.return_value.size = (120, 120)
        clip.create_model_and_transforms.return_value = model, None, MagicMock()
        vector = model.encode_image.return_value
        values = (vector @ torch.cat.return_value.T)[0].cpu().tolist
        animals = field.catalog()["animal"]
        def leader(name):
            return [.741234 if row["name"] == name else .5 for row in animals]
        monarch, bee = leader("Danaus plexippus"), leader("Apis mellifera")
        values.side_effect = [monarch, monarch, monarch, bee, [.5] * len(animals)]
        items = [dict(label="Butterfly", review=[], bboxPx=[80, 80, 179, 179], detectorScore=.88)
                 for _ in range(3)]
        with patch.dict(sys.modules, {"open_clip": clip, "torch": torch, "PIL": pil}), \
                patch.object(models, "directory", return_value=Path("offline")), \
                patch("socket.socket.connect", side_effect=AssertionError("network access")):
            models.bioclip("cpu")(b"frame", items)
            self.assertFalse(model.encode_image.called)
            self.assertFalse(any("species" in item or "speciesSkipped" in item for item in items))
            suggest = models.bioclip("cpu", species=True)
            self.assertFalse(model.encode_text.called)
            suggest(b"frame", items)
        self.assertEqual(items[0]["species"], {
            "status": "unconfirmed", "catalog": "inat-field-v1", "group": "animal", "compared": 296,
            "candidates": [{"taxonId": 48662, "name": "Danaus plexippus", "cosine": .74123}],
        })
        for item in items:
            self.assertEqual(item["label"], "Butterfly")
            self.assertEqual(item["detectorScore"], .88)
            self.assertNotIn("biology", item)
        for item in items[1:]:
            self.assertNotIn("species", item)
            self.assertEqual(item["speciesSkipped"], "ambiguous")
        self.assertEqual(model.encode_image.call_count, 5)
        self.assertEqual(model.encode_text.call_count, 10)  # one bank of 296, in batches of 32
        image.crop.assert_any_call((70, 70, 190, 190))
        image.crop.assert_any_call((80, 80, 180, 180))

    def test_species_is_independent_of_the_broad_descriptor_shortlist(self):
        torch, clip, pil, model = (MagicMock() for _ in range(4))
        torch.inference_mode.return_value = lambda run: run
        image = pil.Image.open.return_value.convert.return_value
        image.width, image.height = 120, 120
        image.crop.return_value.size = (120, 120)
        clip.create_model_and_transforms.return_value = model, None, MagicMock()
        vector = model.encode_image.return_value
        (vector @ model.encode_text.return_value.T)[0].cpu().tolist.return_value = [.2] * 4
        (vector @ torch.cat.return_value.T)[0].cpu().tolist.return_value = [
            .75 if row["name"] == "Helianthus annuus" else .5 for row in field.catalog()["plant"]
        ]
        item = dict(label="flower", review=[], bboxPx=[0, 0, 119, 119])
        with patch.dict(sys.modules, {"open_clip": clip, "torch": torch, "PIL": pil}), \
                patch.object(models, "directory", return_value=Path("offline")):
            models.bioclip("cpu", species=True)(b"frame", [item])
        self.assertEqual(item["biologySkipped"], "ambiguous")
        self.assertEqual(item["species"]["candidates"][0]["taxonId"], 57983)
        image.crop.assert_any_call((10, 10, 110, 110))


if __name__ == "__main__":
    unittest.main()
