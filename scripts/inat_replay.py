"""Explicit local development replay on public, CC0 iNaturalist observations.

No default download. Only the listed public fixture IDs may be fetched.
The worker never imports this script. No detector, private data or API key.
"""
import argparse
from collections import Counter
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import sys

import inat_species
import scan_tag_models


def photo(row, folder):
    pid = int(row["photoId"])
    if folder is not None:
        raw = (folder / f"{pid}.jpg").read_bytes()
    else:
        from urllib.request import Request, urlopen
        url = f"https://inaturalist-open-data.s3.amazonaws.com/photos/{pid}/medium.jpg"
        request = Request(url, headers={"User-Agent": "CompanionScan-field-evaluation/1.0"})
        with urlopen(request, timeout=20) as response:
            raw = response.read(4 << 20)
    if hashlib.sha256(raw).hexdigest() != row["sha256"]:
        raise ValueError(f"Public fixture {pid} changed. Verify the observation and license before replacing it.")
    return raw


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--photos", type=Path, help="Local copies of the pinned medium images as <photoId>.jpg")
    inputs.add_argument("--public-cc0", action="store_true", help="Fetch the 26 fixed public samples in memory")
    parser.add_argument("--device", choices=("cpu", "cuda", "mps"), default="cpu")
    args = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    from PIL import Image

    with Path(__file__).with_name("inat-replay.tsv").open(encoding="utf-8") as source:
        rows = list(csv.DictReader(source, delimiter="\t"))
    ids = {t["taxonId"] for group in inat_species.catalog().values() for t in group}
    suggest = scan_tag_models.bioclip(args.device, species=True)
    counts = {"listed": Counter(), "unlisted": Counter()}
    for row in rows:
        raw = photo(row, args.photos)
        with Image.open(io.BytesIO(raw)) as image:
            width, height = image.size
        item = dict(label=row["label"], review=[], bboxPx=[0, 0, width-1, height-1])
        suggest(raw, [item])
        expected = int(row["taxonId"])
        lead = item.get("species", {}).get("candidates", [{}])[0]
        outcome = "abstained" if not lead else "match" if lead["taxonId"] == expected else "wrong"
        counts["listed" if expected in ids else "unlisted"][outcome] += 1
        print(row["observationId"], row["name"], outcome, lead.get("name", item.get("speciesSkipped")), file=sys.stderr)
    print(json.dumps({"catalog": inat_species.CATALOG, "device": args.device, "counts": counts}))


if __name__ == "__main__":
    main()
