"""Opt-in BioCLIP 2 comparisons against a pinned subset of iNaturalist taxa.

All inference uses local assets. Scientific names and IDs come from the
catalog. No image, coordinates or request data go to a taxonomy service.
"""
import hashlib
import json
import math
from pathlib import Path

CATALOG = "inat-field-v1"
CATALOG_SHA256 = "759796a4e9269f3c596e594dcbe1b8e02e8c839e20c30c7f72c950f715fbef7e"
MIN_SIDE = 64
# Conservative uncalibrated heuristics specific to the frozen prompt and vocabulary.
MIN_COSINE = 0.69
MIN_GAP = 0.025

# A label must designate a supported subject. E.g. "plant pot", "mushroom",
# "moss", pets, food and garden equipment do not trigger forced matches.
SUBJECTS = {
    "plant": ("plant", "potted plant", "tree", "tree trunk", "tree bark", "leaf", "leaves",
              "flower", "flowers", "wildflower", "blossom", "shrub", "bush", "sapling",
              "seedling", "fern", "grass", "vine", "conifer", "pine cone", "pinecone"),
    "animal": ("animal", "wildlife"),
    "bird": ("bird", "robin", "crow", "duck", "goose", "sparrow", "woodpecker"),
    "mammal": ("mammal", "rabbit", "squirrel", "deer", "fox", "raccoon", "coyote"),
    "insect": ("insect", "butterfly", "moth", "bee", "bumblebee", "wasp", "ant",
               "ladybug", "beetle", "dragonfly", "grasshopper", "caterpillar"),
    "fish": ("fish",),
    "amphibian": ("amphibian", "frog", "toad", "salamander"),
    "reptile": ("reptile", "turtle", "lizard", "snake"),
    "mollusk": ("snail", "slug", "mollusk", "mollusc"),
    "arachnid": ("spider", "arachnid"),
}
SUBGROUP = {name: key for key, names in SUBJECTS.items() for name in names}


def catalog():
    data = json.loads(Path(__file__).with_name(CATALOG + ".json").read_text(encoding="utf-8"))
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    if hashlib.sha256(canonical).hexdigest() != CATALOG_SHA256:
        raise ValueError("Unexpected iNaturalist field catalog. Restore the pinned taxonomy file.")
    return {group: [row for row in data["taxa"] if (row["group"] == "plant") == (group == "plant")]
            for group in ("plant", "animal")}


def eligible(item, label):
    """Skip unsupported labels before decoding the image or allocating text embeddings."""
    subgroup = SUBGROUP.get(label)
    if not subgroup:
        item["speciesSkipped"] = "unsupported"
    elif item["review"]:
        item["speciesSkipped"] = "review"
    else:
        x, y, r, b = item["bboxPx"]
        if min(r-x+1, b-y+1) < MIN_SIDE:
            item["speciesSkipped"] = "small-crop"
        else:
            return subgroup
    return None


def ranking(taxa, subgroup, scores):
    """Reject weak, tied, invalid or contradictory leaders without forcing a winner."""
    if len(scores) != len(taxa) or any(not math.isfinite(v) or abs(v) > 1 for v in scores):
        return []
    order = sorted(range(len(taxa)), key=scores.__getitem__, reverse=True)
    first, second = order[:2]
    if scores[first] < MIN_COSINE or scores[first] - scores[second] < MIN_GAP:
        return []
    if subgroup != "animal" and taxa[first]["group"] != subgroup:
        return []
    return [i for i in order[:3] if scores[i] >= MIN_COSINE and taxa[i]["group"] == taxa[first]["group"]]


def classifier(model, tokenizer, device):
    """Encode each species list once per job, batching to bound accelerator memory."""
    import torch

    groups, text = catalog(), {}

    def classify(item, subgroup, vector, tight_vector):
        group = "plant" if subgroup == "plant" else "animal"
        taxa = groups[group]
        if group not in text:
            prompts = [f"a photo of the {t['name']}." for t in taxa]
            text[group] = torch.cat([
                model.encode_text(tokenizer(prompts[i:i+32]).to(device), normalize=True)
                for i in range(0, len(prompts), 32)
            ])
        embeddings = text[group].T
        scores = (vector @ embeddings)[0].cpu().tolist()
        order = ranking(taxa, subgroup, scores)
        # A second crop of this same frame checks framing sensitivity. It
        # supplies no independent evidence or geographic confirmation.
        if order:
            other = ranking(taxa, subgroup, (tight_vector() @ embeddings)[0].cpu().tolist())
            if not other or order[0] != other[0]:
                order = []
            else:
                order = [i for i in order if i in other]
        if not order:
            item["speciesSkipped"] = "ambiguous"
            return
        item["species"] = {
            "status": "unconfirmed", "catalog": CATALOG, "group": group,
            "compared": len(taxa),
            "candidates": [{"taxonId": taxa[i]["taxonId"], "name": taxa[i]["name"],
                            "cosine": round(scores[i], 5)} for i in order],
        }
    return classify
