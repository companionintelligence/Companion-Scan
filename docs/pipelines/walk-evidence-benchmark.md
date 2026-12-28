# Finding evidence in saved walkthroughs

Use the [strong-tag rule](../../src/viewer/walk-evidence.ts) for review. With the [current detector](../../server/nanodet.ts), it found support for **5 of 20 answerable questions** here. Its five answers had clean photo lists. The broader tag search surfaced more useful pairs, but four of its answers had no marked photos of that class anywhere in the sequence. A search result is a tag match. It cannot prove absence, object identity or geometry.

This is a small offline test of photo retrieval. It exercises neither Uspace nor the accuracy of 3D reconstruction. The two optional vision models run in separate processes outside Scan. None of the benchmark code, imagery or weights belongs on the save, upload or capture path.

## Held-out results

The [labels](../../scripts/benchmarks/walk/labels.json) cover 64 test views from eight rooms. The shared vocabulary is chair, couch, TV, bed, dining table, potted plant, sink and bicycle. Of 512 view and label combinations, 95 were marked visible. Each room contributes eight questions, yielding 64. A first answer succeeds only when both cited views are marked visible. **Clean through end** further requires every later citation to be correct. Early answers precede the second marked view or occur without two marked views.

| Method | Correct hits / all hits | Photo recall | Correct first pairs / answers | Clean through end | Early | Abstentions |
|---|---:|---:|---:|---:|---:|---:|
| NanoDet, strong tags | 17 / 20 | 17.9% | 5 / 5 | 5 | 0 | 59 |
| NanoDet, all tags | 67 / 87 | 70.5% | 14 / 20 | 14 | 6 | 44 |
| SigLIP | 33 / 45 | 34.7% | 11 / 16 | 11 | 4 | 48 |
| OWLv2 | 82 / 106 | 86.3% | 15 / 22 | 13 | 7 | 42 |

A blanket-covered couch generated bed answers from all-tag search, SigLIP and OWLv2. Computer displays generated a TV answer from all-tag search. A second hit can repeat the same mistake, especially in overlapping views. The stronger rule still yielded three false single-view matches. It missed fifteen eligible pairs, so the interface needs to distinguish no qualifying evidence from no object.

**Outside the detector vocabulary.** Lamp, monitor and door are valid [room labels](../../src/shared/quest-frame-tags.ts). They are absent from NanoDet’s label table. Of 24 held-out questions about these objects, 12 had at least two marked views. SigLIP answered four correctly at first, with two lists still clean at the end. OWLv2 returned 17 answers, 9 with correct initial pairs and 4 clean through the end. These candidates provide photo-level signals only. OWLv2 had the best recall on the shared classes but added incorrect links, including TV matches on office monitors. Keep any future opt-in evaluation separate from saved boxes and never supply generated or placeholder coordinates as evidence.

## Cost on one Linux desktop

AMD Ryzen Threadripper PRO 7985WX. One warm-up followed by 96 views, one JPEG at a time. Separate processes used two model intra-op threads and one inter-op thread. Timings include JPEG decode, preprocessing and scoring from in-memory bytes. First pass includes model initialization and warm-up after imports and weight verification for the Python runs. The NanoDet first pass includes its dynamic imports and weight check. Peak resident memory is for each entire process. These measurements can vary with other host work. They do not establish mobile or headset performance.

| CPU method | Warm p50 / p95 (ms per view) | First pass (ms) | Peak MiB |
|---|---:|---:|---:|
| NanoDet, 416 | 25.89 / 27.60 | 95 | 213 |
| SigLIP, 224 | 749.17 / 793.26 | 975 | 1,199 |
| SigLIP, fixed prompts encoded once | 211.09 / 222.86 | 974 | 1,166 |
| OWLv2, 960 | 12,375.41 / 16,554.01 | 11,387 | 2,240 |

The [in-memory lookup](../../scripts/benchmarks/walk/nanodet.mjs) took 2.37 µs median and 3.56 µs p95 across 1,056 calls. These tiny eight-view lookups exclude index construction, rendering, permission checks, source validation and fetching a selected photo. Encoding fixed prompts once retained all 1,056 SigLIP scores on this CPU. It still took about eight times NanoDet's median per-view inference time.

A separate [synthetic scale test](../../scripts/benchmarks/walk/scale.mjs) built the evidence index in 10.83 ms for 2,000 frames with eight strong tags each across 20 tracking segments. Across 1,000 full-length lookups alternating dense and absent classes, p50 was 0.051 ms and p95 0.096 ms on this desktop.

## Method and limitations

- The [projection script](../../scripts/benchmarks/walk/project.mjs) takes eight headings 45° apart, pitched 10° down with a 90° horizontal field of view. It samples the tonemapped panoramas at the nearest source pixel and emits 1280 × 960 JPEGs at quality 80. Each sequence is a rotation at one station. Views overlap and do not independently corroborate detections.
- An AI reviewer visually annotated the projections **before inference**, counting recognizable partial views and mirror images. There was no independent human adjudication. Chairs include high-backed bar seating, couches include upholstered booths, and TVs exclude computer monitors. A faucet alone does not qualify as a sink. Bicycle is an absent control. Small, partial and ambiguous objects are sources of label uncertainty. These exploratory results do not replace the [real-camera fixture policy](../../test-data/real/README.md).
- The [NanoDet replay](../../scripts/benchmarks/walk/nanodet.mjs) feeds the bundled detector’s results to the [walk reader and tag filter](../../src/viewer/walk-model.ts). Each panorama uses sparse original IDs and one simulated valid tracking segment. Strong matches require a non-conflicting label and score of at least 0.60. The [production lookup](../../src/viewer/walk-evidence.ts) must return exactly the expected photo IDs at every prefix. The comparison with all labels accepts any retained detector hit. Each view counts once per label.
- The [vision runner](../../scripts/benchmarks/walk/vision.py) prompts both Google models with “a photo of a {label}.” in lowercase. SigLIP uses the image-text score, OWLv2 the maximum patch score for each prompt. Both use sigmoid. The [scorer](../../scripts/benchmarks/walk/score.py) selects one threshold per model maximizing micro F₀.₅ over the eight shared labels in four calibration rooms. Ties favor the higher threshold. The resulting floors were 0.001493 for SigLIP and 0.266965 for OWLv2. They are model-specific operating points. There was no training, no per-room tuning and no panorama shared between calibration and test.
- A larger evaluation needs independently annotated, consented walking sequences with real translation, motion blur, repeat visits, occlusion, lighting changes and tracking resets. Verify false citations and abstentions on each target device and measure any interference with saving. For boundary cases such as invalid tracking and repeated IDs see the [evidence tests](../../tests/unit/node/walk_evidence.test.ts).

## Rights and sources

The [Poly Haven CC0 asset terms](https://polyhaven.com/license) cover these public indoor photos. The [asset manifest](../../scripts/benchmarks/walk/panoramas.json) pins downloaded bytes. Credits go to Greg Zaal, Jarod Guest (Warm Restaurant processing), Adrian Kubasa (Modern Bathroom), Sergej Majboroda (Comfy Cafe) and Oliksiy Yakovlyev (Hospital Room). No user photos, private spaces supplied by users, or personal account data were used.

The [bundled NanoDet-Plus notice](../../meta/app/src/main/assets/NANODET-LICENSE.txt), [SigLIP weight card](https://huggingface.co/google/siglip-base-patch16-224/blob/7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed/README.md) and [OWLv2 weight card](https://huggingface.co/google/owlv2-base-patch16-ensemble/blob/cfd3195ba4ea9592eec887ded089f4c08eff231d/README.md) list Apache 2.0. The benchmark uses [Transformers](https://github.com/huggingface/transformers/blob/v4.57.6/LICENSE) and [PyTorch](https://github.com/pytorch/pytorch/blob/v2.8.0/LICENSE) with local safetensors. These are candidates for commercial use under their published terms. Review the exact distribution, notices and dependencies before shipping. This experiment imports no Uspace or VGGT code. [Uspace’s third-party notices](https://github.com/H-EmbodVis/Uspace/blob/d0c01b3c0e3a0429d203169c7a4214aca7e05c14/THIRD_PARTY_NOTICES.md) list a noncommercial license for the adapted camera components.

## Reproduce from the repository root

Use Linux x86-64, Node 26.15.1 with the locked project dependencies, uv, curl and Python 3.12.15. The first block downloads public fixtures and optional model files to a new directory. Use a fresh shell and keep that directory outside the project. Review [Poly Haven's API terms](https://polyhaven.com/our-api) before fetching assets.

```sh
set -eu
D=scripts/benchmarks/walk
W=$(mktemp -d)
mkdir "$W/panoramas"
uv venv --python 3.12.15 "$W/env"
PY="$W/env/bin/python"
uv pip install --python "$PY" --only-binary=:all: --index https://download.pytorch.org/whl/cpu torch==2.8.0+cpu torchvision==0.23.0+cpu
uv pip install --python "$PY" --only-binary=:all: transformers==4.57.6 huggingface-hub==0.36.2 sentencepiece==0.2.1 protobuf==6.33.5 numpy==2.3.5 pillow==12.1.1 scipy==1.16.3
for id in $(node -p 'Object.keys(require("./scripts/benchmarks/walk/panoramas.json")).join(" ")')
do
  curl -fsSL -A 'CompanionScan/0.2.8 (https://github.com/companionintelligence/Companion-Scan; local benchmark)' \
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/extra/Tonemapped%20JPG/$id.jpg" -o "$W/panoramas/$id.jpg"
done
export HF_HOME="$W/hf" HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1
"$W/env/bin/hf" download google/siglip-base-patch16-224 --revision 7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed --include '*.json' '*.safetensors' '*.model'
"$W/env/bin/hf" download google/owlv2-base-patch16-ensemble --revision cfd3195ba4ea9592eec887ded089f4c08eff231d --include '*.json' '*.safetensors' 'merges.txt'
```

Run the following in the same shell. The benchmark runs offline and accepts only the listed fixture names. The [scorer tests](../../scripts/benchmarks/walk/test_score.py) need just Python. The NanoDet run also works without the optional Python models.

```sh
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=2
"$PY" "$D/test_score.py"
node "$D/scale.mjs"
node "$D/project.mjs" "$W/panoramas" "$W/frames"
node "$D/nanodet.mjs" "$W/frames" > "$W/nano.json"
for model in siglip siglip_cached owlv2
do
  "$PY" "$D/vision.py" "$model" "$W/frames" > "$W/$model.json"
done
"$PY" "$D/score.py" "$W/nano.json" "$W/siglip.json" "$W/siglip_cached.json" "$W/owlv2.json"
```
