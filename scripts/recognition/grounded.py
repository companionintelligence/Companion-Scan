"""Optional heavier local reference. The source pack also used these two model families."""
from pathlib import Path
import torch
import cv2
from PIL import Image
from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection, Sam2Model, Sam2Processor

from detect import collect
from views import H, W
import json
import sys

profile = sys.argv[1] if len(sys.argv) == 2 else "labels"
assert profile in ("general", "labels", "context")
vocabulary = "general" if profile == "context" else profile
LABELS = json.loads(Path(__file__).with_name(vocabulary + ".json").read_text())
# A greenhouse and a house have overlapping word pieces. Use distinct terms
# for building types across every input, with no scene-specific prompts.
terms = {"house": "residential home"} if profile == "context" else {}

torch.set_num_threads(4)
device = 'mps' if torch.backends.mps.is_available() else 'cpu'
revisions = {"IDEA-Research/grounding-dino-tiny": "a2bb814dd30d776dcf7e30523b00659f4f141c71",
             "facebook/sam2.1-hiera-tiny": "de431c4043854a71d8101e17995dfe596bf101a5"}
dino, sam = revisions


def load(cls, name):
    return cls.from_pretrained(name, revision=revisions[name], local_files_only=True)


dp = load(AutoProcessor, dino)
dm = load(AutoModelForZeroShotObjectDetection, dino).to(device).eval()
sp = load(Sam2Processor, sam)
sm = load(Sam2Model, sam).to(device).eval()
prompt = '. '.join(terms.get(word, word) for word in LABELS) + '.'
# Choose the class containing the strongest token, even with overlapping synonyms.
tokens = dp.tokenizer(prompt, return_offsets_mapping=True)
classes = [prompt[:a].count('.') for a, b in tokens['offset_mapping'] if a != b]
idx = [j for j, (a, b) in enumerate(tokens['offset_mapping']) if a != b and prompt[a:b] != '.']


@torch.inference_mode()
def predict(bgr):
    image = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    result = dm(**dp(images=image, text=prompt, return_tensors="pt").to(device))
    probs, cls = result.logits[0].cpu()[:, idx].sigmoid().max(1)
    boxes, proposals = [], []
    for k in torch.nonzero(probs >= .22).flatten().tolist():
        label = LABELS[classes[idx[cls[k]]-1]]
        if label == "person":
            continue
        x, y, w, h = result.pred_boxes[0, k].cpu().tolist()
        boxes.append([max(0, x-w/2)*W, max(0, y-h/2)*H, min(1, x+w/2)*W, min(1, y+h/2)*H])
        proposals.append((label, float(probs[k])))
    if not boxes:
        return []
    inputs = sp(images=image, input_boxes=[boxes], return_tensors="pt").to(device)
    out = sm(**inputs)
    choice = out.iou_scores[0].argmax(-1).cpu()
    masks = out.pred_masks.cpu()[0, torch.arange(len(boxes)), choice][:, None]
    masks = sp.post_process_masks(masks[None], [[H, W]])[0]
    return [(label, prob, mask[0].numpy().astype("uint8"))
            for (label, prob), mask in zip(proposals, masks)]


if __name__ == "__main__":
    import hashlib
    collect(Path("grounded-" + profile), dict(revisions, vocabulary=hashlib.sha256(prompt.encode()).hexdigest()), predict)
