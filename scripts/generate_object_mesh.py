"""Run only in an operator-configured upstream checkout. Input is an isolated RGBA crop."""
import argparse
import os
from pathlib import Path
import sys

from _exit_with_parent import exit_with_parent

SEED = 42


def generate(engine, source, dest):
    from PIL import Image

    image = Image.open(source).convert("RGBA")
    root = Path.cwd()
    sys.path.insert(0, str(root))
    if engine == "sam-3d-objects":
        import numpy as np
        os.environ.setdefault("CONDA_PREFIX", sys.prefix)
        sys.path.insert(0, str(root / "notebook"))
        from inference import Inference

        predict = Inference(str(root / "checkpoints/hf/pipeline.yaml"), compile=False)
        result = predict(np.asarray(image.convert("RGB")), np.asarray(image.getchannel("A")) > 0, seed=SEED)
        mesh = result["glb"]
    elif engine == "trellis2":
        from trellis2.pipelines import Trellis2ImageTo3DPipeline
        import o_voxel

        pipe = Trellis2ImageTo3DPipeline.from_pretrained("microsoft/TRELLIS.2-4B")
        pipe.cuda()
        asset = pipe.run(image, seed=SEED, pipeline_type="512")[0]
        asset.simplify(16777216)
        mesh = o_voxel.postprocess.to_glb(
            vertices=asset.vertices, faces=asset.faces, attr_volume=asset.attrs,
            coords=asset.coords, attr_layout=asset.layout, voxel_size=asset.voxel_size,
            aabb=[[-0.5]*3, [0.5]*3], decimation_target=100000, texture_size=2048,
            remesh=True, remesh_band=1, remesh_project=0, verbose=False)
    elif engine == "direct3d-v3":
        # Use the original foreground. Never start the optional Qwen image enhancer.
        from direct3d import Direct3DV3Pipeline
        from direct3d.utils.inputs import generate_coarse_mesh, load_vecshape

        vecshape = load_vecshape("wushuang98/VecShape", "cuda")
        coarse = generate_coarse_mesh(vecshape, str(source), SEED)
        del vecshape
        pipe = Direct3DV3Pipeline.from_pretrained("wushuang98/Direct3D-V3-1.1")
        pipe.to("cuda")
        mesh = pipe(image, coarse, resolution=1024, seed=SEED, target_faces=100000, background_removed=True)
    elif engine == "hunyuan3d-2.1":
        import torch
        sys.path.insert(0, str(root / "hy3dshape"))
        from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline

        pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained("tencent/Hunyuan3D-2.1")
        mesh = pipe(image=image, generator=torch.Generator(device="cuda").manual_seed(SEED))[0]
    else:
        raise ValueError("Unknown object mesh engine")
    if mesh is None:
        raise ValueError("No mesh returned")
    mesh.export(str(dest))


if __name__ == "__main__":
    exit_with_parent("object-mesh")
    parser = argparse.ArgumentParser()
    parser.add_argument("engine")
    parser.add_argument("source", type=Path)
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    generate(args.engine, args.source, args.dest)
