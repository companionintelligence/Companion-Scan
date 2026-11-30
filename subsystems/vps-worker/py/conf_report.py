"""Reports HLOC's own confs for a build profile, as the pinned HLOC in this image defines them.

    python3 conf_report.py [--feature_conf superpoint_aachen] [--matcher_conf superpoint+lightglue]
                           [--retrieval_conf netvlad | --retrieval_conf none] [--gpu]

Prints one JSON line:

    { "features": <HLOC's extract_features conf>, "retrieval": <its conf> | null,
      "matcher": <HLOC's match_features conf>,
      "names": { "features": ..., "matcher": ..., "retrieval": ... | null },
      "versions": { "hloc", "pycolmap", "torch", "python" },
      "gpu": { "cuda", "name", "totalMemoryMiB", "capability" } }      (only with --gpu)

The service copies `features` and `retrieval` into build.json's `preprocessing` (WorkerBuildRecord),
so a revision records the confs that built it rather than a hand-typed copy. A conf HLOC does not
define exits 2, naming the field. This reports; it does not enforce the licence fence, which is
the service's (it builds only superpoint_aachen, superpoint+lightglue and netvlad).
Runs in the worker image, where HLOC is installed.
"""

import argparse
import copy
import json
import platform
import sys

PROFILE = {"features": "superpoint_aachen", "matcher": "superpoint+lightglue", "retrieval": "netvlad"}


def gpu_report():
    import torch

    if not torch.cuda.is_available():
        return {"cuda": False, "name": None, "totalMemoryMiB": None, "capability": None}
    index = torch.cuda.current_device()
    props = torch.cuda.get_device_properties(index)
    return {
        "cuda": True,
        "name": torch.cuda.get_device_name(index),
        "totalMemoryMiB": int(props.total_memory // (1024 * 1024)),
        "capability": f"{props.major}.{props.minor}",
    }


def conf_report(feature_conf, matcher_conf, retrieval_conf, gpu=False):
    import hloc
    import pycolmap
    import torch
    from hloc import extract_features, match_features

    missing = []
    if feature_conf not in extract_features.confs:
        missing.append("features")
    if matcher_conf not in match_features.confs:
        missing.append("matcher")
    if retrieval_conf is not None and retrieval_conf not in extract_features.confs:
        missing.append("retrieval")
    if missing:
        raise KeyError(", ".join(missing))
    report = {
        "features": copy.deepcopy(extract_features.confs[feature_conf]),
        "retrieval": None if retrieval_conf is None else copy.deepcopy(extract_features.confs[retrieval_conf]),
        "matcher": copy.deepcopy(match_features.confs[matcher_conf]),
        "names": {"features": feature_conf, "matcher": matcher_conf, "retrieval": retrieval_conf},
        "versions": {
            "hloc": getattr(hloc, "__version__", None),
            "pycolmap": getattr(pycolmap, "__version__", None),
            "torch": torch.__version__,
            "python": platform.python_version(),
        },
    }
    if gpu:
        report["gpu"] = gpu_report()
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--feature_conf", default=PROFILE["features"])
    parser.add_argument("--matcher_conf", default=PROFILE["matcher"])
    parser.add_argument("--retrieval_conf", default=PROFILE["retrieval"], help="a conf name, or none")
    parser.add_argument("--gpu", action="store_true", help="also report CUDA and the device")
    args = parser.parse_args(argv)
    retrieval = None if args.retrieval_conf.lower() in ("", "none", "null") else args.retrieval_conf
    try:
        report = conf_report(args.feature_conf, args.matcher_conf, retrieval, gpu=args.gpu)
    except KeyError as ex:
        print(f"conf_report: HLOC defines no such conf for: {ex.args[0]}", file=sys.stderr)
        return 2
    print(json.dumps(report, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
