"""Open a generated scene in a fresh Pascal stdio server, edit one wall and undo.
Only run against trusted local test fixtures. No live editor or project is used.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile


def require(value, reason):
    if not value:
        raise ValueError(reason)


def verify(bun, mcp, scene):
    data = scene.read_bytes()
    source = json.loads(data)
    with tempfile.TemporaryDirectory(prefix="pascal-review-") as tmp:
        seed = Path(tmp, "seed.json")
        seed.write_bytes(data)
        env = dict(HOME=tmp, PASCAL_DATA_DIR=tmp, PATH=os.defpath, BUN_INSTALL_AUTO="disable")
        child = subprocess.Popen([bun, "--no-install", mcp, "--stdio", "--scene", seed], cwd=tmp,
                                 env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        counter = 0

        def rpc(method, params, notification=False):
            nonlocal counter
            counter += 1
            msg = dict(jsonrpc="2.0", method=method, params=params)
            if not notification:
                msg["id"] = counter
            child.stdin.write(json.dumps(msg) + "\n")
            child.stdin.flush()
            if notification:
                return
            for _ in range(16):
                if not select.select([child.stdout], [], [], 30)[0]:
                    raise TimeoutError(method)
                line = child.stdout.readline()
                require(line, "Pascal stopped")
                if line.startswith("{"):
                    reply = json.loads(line)
                    if reply.get("id") == counter:
                        require("result" in reply, method)
                        return reply["result"]
            raise ValueError("No matching reply")

        def call(name, **args):
            result = rpc("tools/call", dict(name=name, arguments=args))
            require(not result.get("isError"), name)
            return json.loads(result["content"][0]["text"])

        try:
            hello = rpc("initialize", dict(protocolVersion="2025-06-18", capabilities={},
                                          clientInfo=dict(name="scan-review", version="1.0")))
            rpc("notifications/initialized", {}, True)
            initial = call("get_scene")
            # Pascal can discard generated space separators when rebuilding the topology.
            def authored(g):
                return {k for k, v in g["nodes"].items() if v["type"] != "separator"}
            require(authored(initial) == authored(source), "Different scene loaded")
            for key, node in source["nodes"].items():
                if node["type"] in ("door", "window"):
                    loaded = initial["nodes"][key]
                    require(node["wallId"] == loaded["wallId"] and node["position"] == loaded["position"],
                            "Opening shifted during load")
            require(call("verify_scene")["valid"], "Invalid scene")
            wall = next(w for w in initial["nodes"].values() if w["type"] == "wall")
            wid, old = wall["id"], wall["height"]
            patch = dict(op="update", id=wid, data={"height": old + .10})
            require(call("apply_patch", patches=[patch])["appliedOps"] == 1, "Edit rejected")
            changed = call("get_scene")["nodes"][wid]["height"]
            require(math.isclose(changed, old + .10), "Edit missing")
            require(call("undo", steps=1)["undone"] == 1, "Undo rejected")
            require(call("get_scene")["nodes"][wid] == wall, "Undo incomplete")
            require(call("verify_scene")["valid"] and scene.read_bytes() == data, "Source changed")
            return dict(file=scene.name, sha256=hashlib.sha256(data).hexdigest(), mcp=hello["serverInfo"],
                        valid=True, wall=wall["name"], original=old, changed=changed, restored=True)
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mcp", type=Path, required=True, help="Path to the official pascal-mcp executable")
    parser.add_argument("scenes", type=Path, nargs="+")
    args = parser.parse_args()
    bun = shutil.which("bun")
    require(bun, "Install Bun first")
    for path in args.scenes:
        print(json.dumps(verify(bun, args.mcp.resolve(strict=True), path)), flush=True)
