"""Additional local models for instance masks and biological suggestions. Only setup uses the network."""
import argparse
from functools import lru_cache
import hashlib
import io
import math
import os
from pathlib import Path
import sys

RF = "Roboflow/rf-detr-seg-nano"
RF_SMALL = "Roboflow/rf-detr-seg-small"
RF_MEDIUM = "Roboflow/rf-detr-seg-medium"
RF_LARGE = "Roboflow/rf-detr-seg-large"
EOMT = "tue-mps/coco_panoptic_eomt_small_640_2x"
# Contiguous COCO panoptic IDs in this checkpoint, distinct from RF-DETR's sparse COCO IDs.
SURFACES = range(80, 133)
MASK_ENGINES = {
    **{repo.split("/")[1]: repo for repo in (RF, RF_SMALL, RF_MEDIUM, RF_LARGE)},
    "eomt-small-coco": EOMT,
}
BIO = "imageomics/bioclip-2"
REVISIONS = {
    RF: "472badbc863609789ce1f69311244c670bdfd2b9",
    RF_SMALL: "f4dbd7b1421861b638a68ceb50dbde7d64395307",
    RF_MEDIUM: "f9bac6edd3c55fb39f765c3425464dccfde0d503",
    RF_LARGE: "ae012d516cf1fedb21df93fb384debe15df68f29",
    EOMT: "10f5326794a8ce7e0e975791033ae1c13aec3767",
    BIO: "2957b322090f9cb17ae72c71981c7218a28d81e0",
}
FILES = {
    RF: {"model.safetensors": "769bf8c0d180f3a4d0dc7fedfbfe561023d1b00754e669b6aac16d713b8c4050",
         "config.json": "b35addc90a2c9e919c2f381d777024315e3ba203df8f11ec76bcab4e70aa85ce",
         "preprocessor_config.json": "3482ec4d8f229bcbcc49a9f8483d731bb691cd6907bacbaffd8123ca20877e46"},
    RF_SMALL: {"model.safetensors": "1cfe10da7c4f13453d4ebb061f73e856fbbf563ca2e09d9035e0826d7c982a5b",
               "config.json": "ed122e9233d559ab8b8552e192cda5e57a87d2ccb30d7f926ead280f0ee819aa",
               "preprocessor_config.json": "d7a4562ce4ebbbba4904e82edcb415f3f7637c0b9e98752d2cbc6a06bdf25740"},
    RF_MEDIUM: {"model.safetensors": "0b1656792d51e2ecfaa49434248c0093bac883f9b75723e04a1ba23f45666d64",
                "config.json": "06ec0a120caa83a73847f966cc0ac20b4faaf063a4876f830fc353d7dd561f4e",
                "preprocessor_config.json": "54287bdd487c98a439f9c8c8039b69544dce6fc1735dca50ca4de4d5bbf27382"},
    RF_LARGE: {"model.safetensors": "bbb71fab0e669e4f31a38fbbc44eced73ba1217ea2e731565897b1b7620cddf1",
               "config.json": "76d1e45708f8f87d6d48d3033b20c08daae22dbda4c8a7c5491474468e86eca1",
               "preprocessor_config.json": "b15339bf32be68cf4aa1905e14d7755aaf20457aa8c33dc15b38e837fa41393b"},
    EOMT: {"model.safetensors": "516b0b23acace639cc27739593881dda1c0010b3bec06aae138b615717fb8855",
           "config.json": "de222958bcd41d63e57059ffb42bfedbe6dddc6f8ac61529af8558e86667d2cc",
           "preprocessor_config.json": "8088c2597646d2a84effdfd11682ce70fd5e950c787fa86b4f4d9be706ddeef7"},
    BIO: {"open_clip_model.safetensors": "b7b2bf6fbc95799e42630e394cf95803892ab447c1a8ab629dbc82fbeaf7dfef",
          "open_clip_config.json": "1bf947e96e943fe50efd5c3e26c37f843a2fa3c358967719a68c8a6d17ce68c8"},
}
ROOT = Path(__file__).resolve().parents[1] / ".runtime/scan-tags/weights"


def directory(repo, install=False):
    folder = ROOT / repo.split("/")[1]
    for name, expected in FILES[repo].items():
        path = folder / name
        if path.is_file():
            with path.open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() == expected:
                    continue
        if not install:
            print("Missing or incorrect weights for " + repo, file=sys.stderr)
            raise SystemExit(78)
        from urllib.request import urlopen
        from tempfile import NamedTemporaryFile
        import shutil
        folder.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=folder, delete=False) as tmp:
            temp = Path(tmp.name)
            try:
                with urlopen(f"https://huggingface.co/{repo}/resolve/{REVISIONS[repo]}/{name}", timeout=120) as remote:
                    shutil.copyfileobj(remote, tmp)
                tmp.close()
                with temp.open("rb") as f:
                    if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                        raise ValueError("Checkpoint digest mismatch for " + name)
                os.replace(temp, path)
            finally:
                temp.unlink(missing_ok=True)
    return folder


def category_ids(categories, labels, panoptic):
    """Accept COCO names and surface families like 'floor', retaining specific output labels."""
    accepted = set()
    unknown = set(labels)
    for index, name in categories.items():
        if name == "N/A":  # unused IDs in RF-DETR
            continue
        names = {name}
        if panoptic and index in SURFACES:
            names.add(name.partition("-")[0])
        unknown.difference_update(names)
        if not labels or not names.isdisjoint(labels):
            accepted.add(index)
    if unknown:
        raise ValueError("Unknown COCO class. Leave the prompt blank for all classes.")
    return accepted


def encode_segments(result, categories, accepted, panoptic, size, encode, limit):
    import numpy as np
    from PIL import Image

    # A panoptic map stores one segment ID per pixel. RF-DETR returns one
    # independent plane per proposal, so overlapping masks must stay intact.
    segments = [(i, item) for i, item in enumerate(result["segments_info"]) if item["label_id"] in accepted]
    segments.sort(key=lambda pair: (panoptic and pair[1]["label_id"] in SURFACES, -pair[1]["score"]))
    masks = result["segmentation"]
    if panoptic:
        masks = masks.cpu().numpy()
    instances = []
    for i, item in segments:
        mask = masks == item["id"] if panoptic else masks[i].cpu().numpy()
        if mask.shape != size[::-1]:
            mask = np.asarray(Image.fromarray(mask).resize(size, Image.Resampling.NEAREST))
        instance = encode({"label": categories[item["label_id"]], "confidence": item["score"]}, mask, None)
        if not instance:
            continue
        if panoptic and item["label_id"] in SURFACES:
            # A material region is not a discrete object. Keep its pixels for review, never lift it.
            instance["review"].append("surface")
        instances.append(instance)
        if len(instances) == limit:
            break
    return instances


@lru_cache(maxsize=1 if os.environ.get("SCAN_WORKER_MASK_WARM") == "1" else 0)
def _fixed_model(repo, device):
    """One pinned model per process. Never key on or retain any frame, prompt or job."""
    import torch
    from transformers import AutoImageProcessor

    panoptic = repo == EOMT
    if panoptic:
        from transformers import EomtForUniversalSegmentation as Model
    else:
        from transformers import RfDetrForInstanceSegmentation as Model
    folder = directory(repo)
    processor = AutoImageProcessor.from_pretrained(folder, local_files_only=True)
    model = Model.from_pretrained(folder, local_files_only=True, use_safetensors=True, dtype=torch.float32)
    model.to(device).eval()
    return processor, model


def fixed_segmenter(repo, device, labels, threshold, encode, limit):
    import torch
    from PIL import Image

    panoptic = repo == EOMT
    processor, model = _fixed_model(repo, device)
    categories = model.config.id2label
    accepted = category_ids(categories, labels, panoptic)

    @torch.inference_mode()
    def run(raw):
        with Image.open(io.BytesIO(raw)) as source:
            if source.width * source.height > 32 * 1024 * 1024:
                raise ValueError("Mask frame exceeds pixel budget")
            image = source.convert("RGB")
        w, h = image.size
        inputs = processor(images=image, return_tensors="pt").to(device)
        output = model(**inputs)
        # Limit expansion of the mask logits. Restore one binary map at a time at the original resolution.
        scale = min(1, (640 if panoptic else 1024) / max(w, h))
        size = (max(1, round(h * scale)), max(1, round(w * scale)))
        if panoptic:
            result = processor.post_process_panoptic_segmentation(
                output, target_sizes=[size], threshold=threshold, stuff_classes=list(SURFACES))[0]
        else:
            result = processor.post_process_instance_segmentation(
                output, target_sizes=[size], threshold=threshold, return_binary_maps=True)[0]
        return w, h, encode_segments(result, categories, accepted, panoptic, (w, h), encode, limit)
    return run


# Compare only within the detector's exact prompt family. Botanical field
# labels describe visible forms. In particular, a trunk cannot vote for an
# ornamental plant, and fungus suggestions never name species or edibility.
GROUPS = {
    "plant": ("fern", "moss", "grass", "shrub", "vine", "seedling", "succulent", "herbaceous plant"),
    "houseplant": ("snake plant", "aloe vera", "sunflower", "spider plant", "agave", "daisy", "monstera", "orchid", "cactus"),
    "tree": ("broadleaf tree", "conifer", "palm tree", "leafless tree"),
    "wood": ("fallen log", "tree stump", "standing tree trunk", "fallen branch"),
    "leaf": ("simple leaf", "compound leaf", "needle cluster", "fern frond"),
    "flower": ("single flower", "flower cluster", "flower bud", "spent flower"),
    "fungus": ("cap and stem mushroom", "shelf fungus", "puffball fungus", "coral fungus", "cup fungus"),
    "fruit": ("fruit cluster", "single fruit", "split fruit"),
    "conifer cone": ("open conifer cone", "closed conifer cone", "conifer cone cluster"),
    "vegetable": ("leafy vegetable", "root vegetable", "stem vegetable", "flowering vegetable"),
    "animal": ("dog", "cat", "budgerigar", "robin", "squirrel", "goldfish", "rabbit", "hamster", "pigeon", "sparrow",
               "chipmunk", "clownfish", "deer", "horse", "cow", "sheep"),
}
ALIASES = {name: group for group, names in GROUPS.items() for name in (*names, group)}
ALIASES.update({
    "potted plant": "plant", "fern": "plant", "bush": "plant", "sapling": "plant",
    "tree trunk": "wood", "tree bark": "wood", "deadwood": "wood", "stump": "wood",
    "leaves": "leaf", "blossom": "flower", "flowers": "flower", "wildflower": "flower",
    "pine cone": "conifer cone", "pinecone": "conifer cone", "mushroom": "fungus", "mushrooms": "fungus", "fungi": "fungus",
    "bird": "animal", "fish": "animal", "pet": "animal", "wildlife": "animal",
})


def biology_candidates(group, scores):
    """Abstain on weak separation. The raw cosine gap is an uncalibrated heuristic."""
    names = GROUPS[group]
    if len(scores) != len(names) or any(not math.isfinite(s) or abs(s) > 1 for s in scores):
        return []
    ranked = sorted(range(len(names)), key=scores.__getitem__, reverse=True)
    best, second = ranked[:2]
    if scores[best] <= 0 or scores[best] - scores[second] < 0.01:
        return []
    return [{"label": names[i], "cosine": round(scores[i], 5)} for i in ranked[:3]]


def bioclip(device, *, min_side=20, species=False):
    import open_clip
    import torch
    from PIL import Image

    name = "local-dir:" + str(directory(BIO))
    model, _, transform = open_clip.create_model_and_transforms(name, device=device, require_pretrained=True)
    model.eval()
    tokenizer = open_clip.get_tokenizer(name)
    text = {}  # Each job pays for only the prompt families present in its photos.

    if species:
        import inat_species
        classify = inat_species.classifier(model, tokenizer, device)

    def encode(crop):
        return model.encode_image(transform(crop)[None].to(device), normalize=True)

    @torch.inference_mode()
    def suggest(raw, instances):
        image = None
        for item in instances:
            label = " ".join(item["label"].casefold().split())
            group = ALIASES.get(label)
            subgroup = inat_species.eligible(item, label) if species else None
            if (not group and not subgroup) or item["review"]:
                continue
            x, y, r, b = item["bboxPx"]
            if min(r-x+1, b-y+1) < min_side:
                if group:
                    item["biologySkipped"] = "small-crop"
                if subgroup:
                    item["speciesSkipped"] = "small-crop"
                continue
            if image is None:
                image = Image.open(io.BytesIO(raw)).convert("RGB")
            pad = round(0.1 * max(r-x+1, b-y+1))
            crop = image.crop((max(0, x-pad), max(0, y-pad), min(image.width, r+1+pad), min(image.height, b+1+pad)))
            vec = encode(crop)
            if subgroup:
                def tight_vector():
                    # At a frame edge the padding may be fully clipped.
                    w, h = r-x+1, b-y+1
                    dx, dy = (w//12, h//12) if crop.size == (w, h) else (0, 0)
                    return encode(image.crop((x+dx, y+dy, r+1-dx, b+1-dy)))
                classify(item, subgroup, vec, tight_vector)
            if not group:
                continue
            if group not in text:
                prompts = [f"a photo of the {x}." for x in GROUPS[group]]
                text[group] = model.encode_text(tokenizer(prompts).to(device), normalize=True)
            candidates = biology_candidates(group, (vec @ text[group].T)[0].cpu().tolist())
            if not candidates:
                item["biologySkipped"] = "ambiguous"
                continue
            item["biology"] = {"status": "unconfirmed", "group": group, "candidates": candidates}
    return suggest


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--install", action="store_true", required=True)
    parser.add_argument("--engine", choices=MASK_ENGINES)
    args = parser.parse_args()
    # Keep the historical scan-tags setup small. Other checkpoints are opt-in.
    for repo in ([MASK_ENGINES[args.engine]] if args.engine else [RF, BIO]):
        directory(repo, install=True)
        print("Verified " + repo)
