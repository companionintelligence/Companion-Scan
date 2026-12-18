# Replay a walk through Scan

Use [replay-scan-session.mjs](../../scripts/replay-scan-session.mjs) to send a recorded or generated walk through an isolated Scan server on loopback. This exercises authenticated multipart uploads, Quest Save, registration, recognition checkpoints, room persistence, floor plans, reconstruction and optional Brush training. Both services shut down after the run. The server has a new temporary library and a test sign-in.

The default detector is the local NanoDet model. A loopback adapter supplies its predictions to Scan through an Ollama-compatible response with a test model name. This tests the JPEG preparation and tagging pipeline without contacting a live Hub. Use a live Hub test to measure language model throughput. The empty detector is a test fixture for transport and duplicate suppression.

## Generate controlled inputs

Use Node 26 with the locked dependencies installed. Each output directory must be new and its parent must exist. Run from the repository root. The first example requires the NanoDet weights in the checkout or `SCAN_NANODET_PATH`. The remaining examples also require COLMAP on PATH or `COLMAP_BIN`.

```sh
node scripts/virtual-scan-run.ts ./fixtures all
node scripts/replay-scan-session.mjs --session fixtures/sess-virtual-kitchen \
  --geometry transport --retry --out ./upload
node scripts/replay-scan-session.mjs --session fixtures/sess-virtual-kitchen \
  --geometry solve --retry --out ./solve
for sample in wrong-track rotation-only; do
  node scripts/replay-scan-session.mjs --session "fixtures/sess-virtual-$sample" \
    --geometry solve --expect rescan --out "./rejected-$sample"
done
```

The [virtual paths guide](VIRTUAL_SCAN_PATHS.md) covers dropped images, reset tracking, synthetic ground truth and the browser recorder for catalog scenes and PICO or Android room imports. To replay those recordings pass the directory containing `keyframes.jsonl` as `--session`. Room imports exercise Scan's renderer. They do not test camera permissions or a headset runtime.

## Use the Meta simulator

Generate a suite with [the stereo converter](META_SIMULATOR_REPLAY.md). The left eye drives the solver. Keep the right eye for separate evaluation. For a short positive control, translate through a small arc facing a single textured part of the room. A panoramic survey with little overlap between viewpoints is a useful failure case. Test both.

```sh
mkdir room-reports
for room in suite/*/; do
  node scripts/replay-scan-session.mjs --session "${room}sess-meta-posed" \
    --room "${room}room.json" --reference "${room}replay.json" \
    --geometry transport --retry --out "room-reports/$(basename "$room")" || exit 1
done
```

The reference compares frame and plane counts, floor area within 0.011 m² and ceiling height within 2 mm after Save. These are serialization tolerances against the same input geometry. They cannot establish sensor accuracy. Use the pose-free session to isolate tracking from image matching. Select `--retry` to repeat Save and verify one solve, at most one training job and one recognition request per distinct JPEG. Each original headset observation must remain on its frame and the session must agree with the saved scan.

## Train on an approved pool

Use only generated scenes or captures approved for every enrolled worker in [the compute roster](../operations/SCAN_COMPUTE.md). Only `--pool` enables remote dispatch. A local fallback fails the pooled check. Omit the flag to use local COLMAP and Brush (`BRUSH_BIN` or `brush-cli`). Rescan controls run locally so a failed worker cannot count as a geometric rejection.

```sh
SCAN_COMPUTE_DIR=/private/approved-roster node scripts/replay-scan-session.mjs \
  --session fixtures/sess-virtual-kitchen --geometry train --iterations 200 \
  --retry --pool --timeout 600 --out ./trained
```

Read `report.json` even on failure. The process exits unsuccessfully on an unexpected rejection, unsaved tags, incomplete recognition, duplicate reconstruction, missing floor plan, invalid GLB or failed splat validation. Transport skips real geometry. A completed job alone can mean a solver skipped. Solve and train require ready manifests. A 200-iteration training run checks the pipeline and file integrity. Inspect held-out views and use the production training budget before judging visual fidelity.

Reports count frame observations, including repeated appearances of the same object. Timing fields for jobs and recognition are elapsed milliseconds since Save started, so concurrent intervals overlap. Worker times reflect accepted remote responses. Outputs can include camera poses, geometry, worker names and rendered appearance. Store them privately and keep them out of source control.
