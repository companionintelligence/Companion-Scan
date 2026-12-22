"""Serve a single approved, fixed-category model over the private worker's stdio."""
import gc
import json
import math
import os
from pathlib import Path
import queue
import re
import sys
import threading
from types import SimpleNamespace


def job(line, engine):
    from scan_tag_models import MASK_ENGINES
    session, names, threshold = json.loads(line)
    if engine not in MASK_ENGINES or not re.fullmatch(r"sess-[A-Za-z0-9]{6}", session):
        raise ValueError("Invalid batch")
    if not isinstance(names, list) or not 1 <= len(names) <= 16 or len(names) != len(set(names)) or any(
            not re.fullmatch(r"kf-[0-9]{1,8}\.jpg", name) for name in names):
        raise ValueError("Invalid frames")
    if type(threshold) not in (int, float) or not math.isfinite(threshold) or not 0.1 <= threshold <= 1:
        raise ValueError("Invalid threshold")
    folder = Path("jobs").resolve() / session / "sess-worker"
    if folder.resolve(strict=True) != folder:
        raise ValueError("Invalid session directory")
    return SimpleNamespace(session_dir=folder, frame=names, engine=engine, threshold=float(threshold),
                           scan_id=None, focus=[], prioritize_focus=False, bioclip=False,
                           evidence_only=False, raw_masks=True, out=folder / "masks.json")


def read_requests(requests):
    # Parent pipe closing must also stop an in-flight GPU job. This reader, unlike
    # exit_with_parent, handles one bounded command at a time on that same pipe.
    try:
        while line := sys.stdin.buffer.readline(4097):
            if len(line) > 4096 or not line.endswith(b"\n"):
                break
            requests.put_nowait(line)
            del line
    finally:
        os._exit(1)


def main(engine, device):
    requests = queue.Queue(maxsize=1)
    threading.Thread(target=read_requests, args=(requests,), daemon=True).start()
    # Reserve stdout for single-byte acknowledgements, including during imports.
    ack = os.dup(1)
    os.dup2(2, 1)
    os.environ["SCAN_WORKER_MASK_WARM"] = "1"
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    import torch
    from grounded_sam2_worker import infer
    from _torch_device import resolve_mask_device
    chosen = resolve_mask_device(torch, device)
    for _ in range(16):
        if infer(job(requests.get(), engine), [], chosen, torch) != 0:
            raise RuntimeError("Fixed inference failed")
        gc.collect()
        if chosen.is_cuda:
            torch.cuda.empty_cache()
        os.write(ack, b"K")
    os._exit(0)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    finally:
        # Avoid interpreter shutdown deadlocking with the pipe reader.
        os._exit(1)
