"""Exact checkpoints used by the YOLO-free evaluation path. No remote Python code."""
import hashlib
from pathlib import Path

MODELS = {
    "dino": ("IDEA-Research/grounding-dino-tiny", "a2bb814dd30d776dcf7e30523b00659f4f141c71",
             "1a2412ef99bd74bcd3c2a246fa1e48581f8889a1300c9051974741314fc042f3"),
    "sam": ("facebook/sam2.1-hiera-tiny", "de431c4043854a71d8101e17995dfe596bf101a5",
            "48c14467e5cf9e51870511feb72c89688e82dd74523142c0538b663e193ac2a7"),
    "owl": ("google/owlv2-base-patch16-ensemble", "cfd3195ba4ea9592eec887ded089f4c08eff231d",
            "e1e130b9e404cf91a75ad45644c1da9d7fa5284085eecc864266a6923efb99e7"),
    "siglip": ("google/siglip2-base-patch16-224", "75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2",
               "612923381c76ec5a9bed335d1c48827e3f2e506ac31b044b63b2031fadee6a0b"),
}


def revisions(*keys):
    return {MODELS[key][0]: MODELS[key][1] for key in keys}


def verify(key, folder):
    name, _, digest = MODELS[key]
    with (Path(folder) / "model.safetensors").open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError("Unexpected checkpoint for " + name)


if __name__ == "__main__":
    import argparse
    from huggingface_hub import snapshot_download

    p = argparse.ArgumentParser(description="Verify local weights. Only --fetch permits downloads.")
    p.add_argument("--fetch", action="store_true")
    args = p.parse_args()
    for key, (name, revision, _) in MODELS.items():
        dest = Path(key) if key in ("owl", "siglip") else None
        if args.fetch or not dest:
            dest = snapshot_download(name, revision=revision, local_dir=dest, local_files_only=not args.fetch,
                                     allow_patterns=["*.json", "*.txt", "tokenizer.model", "model.safetensors",
                                                     "README.md", "LICENSE*", "NOTICE*"])
        verify(key, dest)
        print(name, revision, "verified")
