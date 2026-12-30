"""Run independently licensed comparison models against the same projected camera."""
import argparse
import json
from pathlib import Path

import torch
from PIL import Image
from transformers import AutoProcessor, AutoModel, AutoModelForZeroShotObjectDetection

from model_pins import verify
from views import cameras, H, W

WORDS = json.loads(Path(__file__).with_name("general.json").read_text())
DESCRIPTIONS = {
    "building": "a large city building, apartment block or commercial building",
    "house": "a residential house or home with a roof",
    "greenhouse": "a greenhouse or glasshouse with transparent glass walls for growing plants",
    "flower bed": "a flower bed in a garden",
    "painting": "a framed painting or picture on the wall",
    "nightstand": "a nightstand or bedside table",
    "stool": "a stool without a backrest",
}
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"


def load(key, folder):
    verify(key, folder)
    proc = AutoProcessor.from_pretrained(folder, local_files_only=True)
    cls = AutoModelForZeroShotObjectDetection if key == "owl" else AutoModel
    net = cls.from_pretrained(folder, local_files_only=True, use_safetensors=True).eval().to(DEVICE)
    return proc, net


def region(image, box, padding):
    x0, y0, x1, y1 = box
    dx, dy = (x1-x0)*padding, (y1-y0)*padding
    return image.crop((max(0, (x0-dx)*W), max(0, (y0-dy)*H),
                       min(W, (x1+dx)*W), min(H, (y1+dy)*H)))


@torch.inference_mode()
def siglip(proc, model, scenes, frames, words=WORDS, pads=(.04, .28)):
    if not pads or 16 % len(pads):
        raise ValueError("A batch must contain complete crop groups")
    texts = ["a photo of " + DESCRIPTIONS.get(label, "a " + label) + "." for label in words]
    tokens = proc.tokenizer(texts, padding="max_length", max_length=64, truncation=True, return_tensors="pt")
    language = torch.nn.functional.normalize(model.get_text_features(**tokens.to(DEVICE)), dim=-1)
    for scene in scenes:
        image = Image.open(frames / scene["name"] / "0.jpg").convert("RGB")
        crops = [region(image, obj["bbox"], pad) for obj in scene["objects"] for pad in pads]
        evidence = {}
        for k in range(0, len(crops), 16):
            inputs = proc.image_processor(images=crops[k:k+16], return_tensors="pt")
            embeddings = torch.nn.functional.normalize(model.get_image_features(**inputs.to(DEVICE)), dim=-1)
            dots = (embeddings @ language.T).reshape(-1, len(pads), len(words)).mean(1)
            scores = dots * model.logit_scale.exp() + model.logit_bias
            for j, logits in enumerate(scores.cpu().tolist()):
                obj = scene["objects"][k//len(pads) + j]
                evidence[obj["objectId"]] = dict(zip(words, [round(v, 5) for v in logits]))
        print(scene["name"], len(evidence), flush=True)
        yield scene["name"], evidence


@torch.inference_mode()
def owl(proc, model, frames):
    for scene in cameras():
        image = Image.open(frames / scene["name"] / "0.jpg").convert("RGB")
        inputs = proc(text=[["a photo of a " + s for s in WORDS]], images=image, return_tensors="pt")
        result = model(**inputs.to(DEVICE))
        pred = proc.post_process_object_detection(result, threshold=.05, target_sizes=[(H, W)])[0]
        rows = []
        for box, label, conf in zip(pred["boxes"].cpu(), pred["labels"].cpu(), pred["scores"].cpu()):
            if WORDS[label] != "person":
                rows.append(dict(label=WORDS[label], confidence=float(conf),
                                 bbox=(box/torch.tensor([W, H, W, H])).clamp(0, 1).tolist()))
        print(scene["name"], len(rows), flush=True)
        yield scene["name"], rows


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("model", choices=('siglip','owl'))
    p.add_argument("output", type=Path)
    p.add_argument("--scenes", type=Path)
    p.add_argument("--frames", type=Path, default=Path("frames"))
    args = p.parse_args()
    torch.set_num_threads(3)
    key = args.model
    processor, net = load(key, Path(key))
    if key == "siglip":
        results = siglip(processor, net, json.loads(args.scenes.read_text()), args.frames)
    else:
        results = owl(processor, net, args.frames)
    args.output.write_text(json.dumps(dict(results), indent=2))
