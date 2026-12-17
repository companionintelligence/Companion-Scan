"""Create NumPy weights and a CUDA reference tile from local checkpoints."""

import sys

from pathlib import Path
import numpy as np
import torch
from field import Field, image, predict, rays

torch.set_num_threads(2)
torch.set_float32_matmul_precision("high")
for folder in sys.argv[1:]:
    root = Path(folder)
    state = torch.load(root / "field.pt", map_location="cpu", weights_only=True)
    np.savez_compressed(root / "field.npz", **{k: v.numpy() for k, v in state["state"].items()})
    net = Field(state["center"], state["radius"], state["res"]).cuda()
    net.load_state_dict(state["state"])
    net.eval()
    image(predict(net, rays(state["novel"][0], 84), 88), 84).save(root / "cuda-reference.png")
