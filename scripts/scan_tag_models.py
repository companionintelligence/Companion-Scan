"""Additional local models for instance masks and biological suggestions. Only setup uses the network."""
import hashlib
import io
import os
from pathlib import Path
import sys

RF = "Roboflow/rf-detr-seg-nano"
BIO = "imageomics/bioclip-2"
REVISIONS = {RF: "472badbc863609789ce1f69311244c670bdfd2b9", BIO: "2957b322090f9cb17ae72c71981c7218a28d81e0"}
FILES = {
    RF: {"model.safetensors": "769bf8c0d180f3a4d0dc7fedfbfe561023d1b00754e669b6aac16d713b8c4050",
         "config.json": "b35addc90a2c9e919c2f381d777024315e3ba203df8f11ec76bcab4e70aa85ce",
         "preprocessor_config.json": "3482ec4d8f229bcbcc49a9f8483d731bb691cd6907bacbaffd8123ca20877e46"},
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


def rf_segmenter(device, labels, threshold, encode, limit):
    import torch
    from PIL import Image
    from transformers import AutoImageProcessor, RfDetrForInstanceSegmentation

    folder = directory(RF)
    processor = AutoImageProcessor.from_pretrained(folder, local_files_only=True)
    model = RfDetrForInstanceSegmentation.from_pretrained(folder, local_files_only=True).to(device).eval()
    vocabulary = set(model.config.id2label.values())
    if set(labels) - vocabulary:
        raise ValueError("Unknown RF-DETR COCO class. Leave the prompt blank for all classes.")

    @torch.inference_mode()
    def run(raw):
        image = Image.open(io.BytesIO(raw)).convert("RGB")
        w, h = image.size
        inputs = processor(images=image, return_tensors="pt").to(device)
        output = model(**inputs)
        # Limit expansion of the mask logits. Restore one binary map at a time at the original resolution.
        scale = min(1, 1024 / max(w, h))
        size = (max(1, round(h * scale)), max(1, round(w * scale)))
        result = processor.post_process_instance_segmentation(
            output, target_sizes=[size], threshold=threshold, return_binary_maps=True)[0]
        instances = []
        for i, item in enumerate(result["segments_info"]):
            label = model.config.id2label[item["label_id"]]
            if labels and label not in labels:
                continue
            mask = result["segmentation"][i].cpu().numpy()
            if size != (h, w):
                import numpy as np
                mask = np.asarray(Image.fromarray(mask).resize((w, h), Image.Resampling.NEAREST))
            instance = encode({"label": label, "confidence": item["score"]}, mask, None)
            if instance:
                instances.append(instance)
            if len(instances) == limit:
                break
        return w, h, instances
    return run


# Only compare compatible candidates. Scores are cosine similarities, never species confidences.
GROUPS = {
    "plant": ("snake plant", "aloe vera", "sunflower", "spider plant", "agave", "daisy", "fern", "monstera", "orchid", "cactus"),
    "animal": ("dog", "cat", "budgerigar", "robin", "squirrel", "goldfish", "rabbit", "hamster", "pigeon", "sparrow",
               "chipmunk", "clownfish", "deer", "horse", "cow", "sheep"),
}
ALIASES = {name: group for group, names in GROUPS.items() for name in (*names, group)}
ALIASES.update({"potted plant": "plant", "flower": "plant", "tree": "plant", "houseplant": "plant",
                "bird": "animal", "fish": "animal", "pet": "animal", "wildlife": "animal"})


def bioclip(device, *, min_side=20):
    import open_clip
    import torch
    from PIL import Image

    name = "local-dir:" + str(directory(BIO))
    model, _, transform = open_clip.create_model_and_transforms(name, device=device, require_pretrained=True)
    model.eval()
    tokenizer = open_clip.get_tokenizer(name)
    with torch.inference_mode():
        text = {g: model.encode_text(tokenizer([f"a photo of the {x}." for x in names]).to(device), normalize=True)
                for g, names in GROUPS.items()}

    @torch.inference_mode()
    def suggest(raw, instances):
        image = None
        for item in instances:
            group = ALIASES.get(item["label"].casefold())
            if not group or item["review"]:
                continue
            x, y, r, b = item["bboxPx"]
            if min(r-x+1, b-y+1) < min_side:
                item["biologySkipped"] = "small-crop"
                continue
            if image is None:
                image = Image.open(io.BytesIO(raw)).convert("RGB")
            pad = round(0.1 * max(r-x+1, b-y+1))
            crop = image.crop((max(0, x-pad), max(0, y-pad), min(image.width, r+1+pad), min(image.height, b+1+pad)))
            vec = model.encode_image(transform(crop)[None].to(device), normalize=True)
            scores = (vec @ text[group].T)[0].cpu().tolist()
            item["biology"] = {"status": "unconfirmed", "group": group, "candidates": [
                {"label": GROUPS[group][i], "cosine": round(scores[i], 5)}
                for i in sorted(range(len(scores)), key=lambda i: -scores[i])[:3]]}
    return suggest


if __name__ == "__main__" and sys.argv[1:] == ["--install"]:
    for repo in REVISIONS:
        directory(repo, install=True)
        print("Verified " + repo)
