# Spatial memory and reconstruction replay

For the editor, see [Ask and compare visits](ask-visit-memory.md). For saved photo checks, see [landmark recovery](landmark-recovery.md).

Open **Scans → Compare visits** in an editable Place to inspect the two observations of a Thing. For a supported sighting, the saved assistant can answer “What was near it?” The [MCP contract](../operations/SPATIAL_MCP.md#find-what-was-nearby) describes how to look around a dated observation. A missing object, a manual placement or two photos from different tracking frames do not prove movement.

## How evidence moves through Scan

1. The camera supplies a pose, tracking epoch and optional registered depth. The web guide checks when a frame was requested and when the server accepted it. It can check one surface patch or fall back to a particular walk tile. An unrelated tile cannot complete the task. Native Quest checks the acknowledged camera exposure before advancing its pose-based sweep. Exact patch verification on native Quest remains open.
2. [Focused masks](grounded-sam2.md) process uncertain views first when registered depth and matching broad detections support reordering. Every selected photo is processed. Results return to capture order before fusion.
3. [MapAnything](mapanything.md) can run alongside room reconstruction when enabled locally. The owner can download an experimental GLB after successful room publication. Optional inference adds job time. An invalid or unavailable worker leaves the ordinary room path available. Keep measured floor plans, object positions, accepted scans and scale separate.
4. [Spatial history](../../server/agent_mcp/nearby_memory.ts) uses the caller's visible observations each time. The index partitions by Place, area and verified calibration frame. When area or frame identifiers are missing, the search stays inside one scan. Manual, hidden, ambiguous or superseded observations cannot supply distances. A visit comparison must still belong to the current authorized revision before the editor highlights a target.

## Check an optional LOCI index

Server lookups use [exact search](../../server/spatial_memory.ts). This offline experiment compares [LOCI](https://github.com/zd87pl/loci-db/tree/60dd72e53770cdd5330fa07a31195b46389c3570) against it. It makes no database changes. Use a fresh private working folder and already authorized simulator data. The temporary observation file contains positions and appearance descriptors. Never treat a scope supplied by an external caller as a permission.

Set ROOMS to a simulator suite with suite.json and one directory per room containing room.json and sess-meta-posed. Use a Python environment with Pillow for the fixture. Use Node 26 for direct TypeScript imports.

~~~sh
umask 077
WORK=$(mktemp -d)
uv venv --python 3.12 "$WORK/env"
uv pip install --python "$WORK/env/bin/python" 'hilbertcurve==2.0.5'
git clone https://github.com/zd87pl/loci-db "$WORK/loci"
git -C "$WORK/loci" checkout --detach 60dd72e53770cdd5330fa07a31195b46389c3570
export LOCI_PYTHON="$WORK/env/bin/python"
PYTHONPATH="$WORK/loci" "$LOCI_PYTHON" -B tests/unit/python/test_loci_shadow.py
python3 -B tests/support/spatial-memory-replay.py "$ROOMS" > "$WORK/observations.json"
PYTHONPATH="$WORK/loci" node scripts/check-loci-shadow.mjs "$WORK/observations.json"
~~~

The [fixture](../../tests/support/spatial-memory-replay.py) preserves relative capture times on a synthetic clock. Each query excludes the current and future frames. It selects at most four prior hits within 75 cm. Half the queries also compare 4 × 4 color thumbnails. These descriptors exercise vector ranking without testing semantic recognition. The SDK overfetches candidates around time and distance boundaries. Scan rechecks the exact radius, half-open time interval, scope and feature dimensions before ranking. One mismatch fails the command.

## Inspect the replay

Use a fresh output directory. Keep reference depth outside the model's input directory. The [worker setup](mapanything.md) covers two independent model folders, paired scoring and the optional error grids.

~~~sh
mkdir "$WORK/tracked" "$WORK/sweeps"
for folder in "$ROOMS"/*/sess-meta-posed
do
  room=$(basename "$(dirname "$folder")")
  node scripts/replay-tracked-room.mjs --session "$folder" --room "$ROOMS/$room/room.json" --out "$WORK/tracked/$room" || exit 1
  node tests/support/webxr-stereo-fixture.mjs "$ROOMS/$room" 0,1,2,3 "$WORK/sweeps/$room" || exit 1
done
node scripts/replay-camera-path.mjs "$ROOMS" "$WORK/tracked" "$WORK/paths"
~~~

Open paths/index.html locally. The camera view is the recorded left-eye photo. The path and floor plan come from the simulator. A projected gap is a suggestion for another view. Incomplete geometry may hide an occluder. Do not count a projection as a photographed patch. Keep the folder private as it contains every source image.

## Recover a wall from a saved WebXR walk

Use the [local support command](../../scripts/mapanything_support.py) when several headings contain mostly flat surfaces. It works with the original calibrated JPEGs and keyframes in `SESSION` and [posed MapAnything predictions](mapanything.md#run-on-selected-images) in `WORK/candidate`. The web download alone lacks the per-frame predictions. Recovery stays offline and writes to a fresh directory. It does not replace a saved room, a measured floor plan or the server's GLB.

Choose two to four disjoint triplets in increasing capture order with one metric WebXR run and tracking epoch. Each triplet needs a centre photograph and a mostly sideways step of 4–50 cm on each side, with similar orientation and sufficient shared texture. Supply matching per-frame calibration and images no larger than 960 pixels on either axis. Use `--mode posed --group-size 3` when making predictions. Reserve at least two textured sweeps with real depth variation. The solver cannot use a stationary panorama or a walk with only ambiguous planes.

~~~sh
umask 077
"$PY" scripts/mapanything_support.py "$SESSION" "$WORK/candidate" "$WORK/recovered" --recover
~~~

Inspect the coloured point clouds in a GLB viewer. Each `*-before.glb` reproduces the corresponding [existing local solver](mapanything.md#repair-local-scale-and-inspect-stereo-gaps-offline) result. Each `*-after.glb` is an experimental estimate.

- **Stereo** retains every existing point. It can add a rejected heading only after the original depth, image and silhouette checks. A second coherent depth patch or an independently accepted view of the same extended plane must resolve the ambiguity. A recovered heading cannot vouch for another one. Conflicts with observed free space and previously occupied centimetre cells are excluded.
- **Dense** additionally checks narrow patches on existing rays against nearby stereo anchors and both side photos. On a recovered heading it keeps only locally supported, photo-verified model rays. The solver can omit the dense pair when no original view supports model scaling.

The GLB node extras record each recovered sweep under `sweeps[].recovery` and any remaining refusal under `rejected`. If a heading still fails, include a textured corner and a nearby object on the next sideways pass. The [CLI regression](../../tests/unit/python/test_mapanything_support.py) runs a separate process against a saved synthetic walk with arbitrary indices, a stubbed neural predictor and no reference images. It checks both GLB pairs and rejects a changed source photo. The [geometry tests](../../tests/unit/python/test_webxr_stereo.py) also cover uniform pans, clutter, line-like witnesses and repeated or mixed tracking frames.

~~~sh
"$PY" -B -m unittest discover -s tests/unit/python -p test_mapanything_support.py -v
"$PY" -B -m unittest discover -s tests/unit/python -p test_webxr_stereo.py -v
~~~

### Score the same rays and recovered views separately

For a simulator replay, first [generate and score the original local comparison](mapanything.md#repair-local-scale-and-inspect-stereo-gaps-offline) under `WORK/coverage`. Keep the original poses, filenames, predictions and default four-pixel stride. Freeze all new GLBs before scoring.

~~~sh
mkdir "$WORK/recovery"
for fixture in "$WORK"/sweeps/*
do
  name=$(basename "$fixture")
  "$PY" scripts/mapanything_support.py "$fixture/session" "$WORK/mapped/$name" \
    "$WORK/recovery/$name" --recover || exit 1
done
"$PY" tests/support/score-mapanything-support.py "$WORK/sweeps" "$WORK/mapped" \
  "$WORK/recovery" --previous "$WORK/coverage"
~~~

The [scorer](../../tests/support/score-mapanything-support.py) checks the previous GLB digests, original camera rays, contributing headings and reference cell counts. Read `matchedAfter` for estimates on original rays, `newRays` for the extra headings and `newCells` for their additional unique coverage. Avoid adding coverage percentages from overlapping views.

In the nine-room development replay, all 36 headings contributed after recovery, up from 30. The inputs were the same 108 rendered views and frozen predictions. Each 2 cm reference cell counts once when a sample falls within 25 mm of its reference. Results below weight rooms by reference cell count.

| Estimate | Before | Same rays after correction | With recovered views | Errors over 10 cm on original rays | New rays with errors over 10 cm |
|---|---:|---:|---:|---:|---:|
| Stereo | 23.38% | 23.38% | 26.67% | 0 → 0 of 494,007 | 0 of 67,931 |
| Dense | 23.93% | 24.71% | 27.71% | 153,075 → 149,062 of 512,091 | 0 of 44,358 |

Corridor recovered both missing views. Stereo coverage rose from 7.21% to 18.74% and dense coverage from 5.50% to 15.85%. Large gaps remain. These fixtures informed development and share geometry with the renderer. The replay cannot establish precision on unfamiliar rooms, moving objects or real hardware.

### Compare recovery with a stereo and model hybrid

Run the [offline comparison](../../scripts/mapanything_support.py) again with `--hybrid`. This mode produces a new pair of estimates from the same JPEGs, poses and model predictions. Its before files reproduce the previous `--recover` outputs byte for byte. Keep reference depth outside the reconstruction inputs.

~~~sh
mkdir "$WORK/hybrid"
for fixture in "$WORK"/sweeps/*; do
  name=$(basename "$fixture")
  "$PY" scripts/mapanything_support.py "$fixture/session" "$WORK/mapped/$name" \
    "$WORK/hybrid/$name" --hybrid || exit 1
done
"$PY" tests/support/score-mapanything-support.py "$WORK/sweeps" "$WORK/mapped" \
  "$WORK/hybrid" --previous "$WORK/recovery" --hybrid
~~~

The [regressions](../../tests/unit/python/test_mapanything_support.py) exercise three separate changes.

1. Stereo preserves its original points. To close a hole, both lateral matches must agree with a local plane supported in all four quadrants. Both side photos must support the candidate and fitted depths. The added slices carry `reciprocalFill`.
2. Dense keeps each original camera pixel. A verified stereo depth on that pixel can correct a discrepancy of at least 1 cm. Read `stereoCorrections` and `matchedAfter` to isolate this effect.
3. The combined cloud adds observations from the precision stereo cloud on previously unused pixels and unoccupied centimetre cells. The [scorer](../../tests/support/score-mapanything-support.py) checks that every `stereoOnly` point comes from the same heading and excludes model-guided gap fills. Treat `newRays` as extra stereo samples. Their coverage gain cannot be attributed to the neural model.

This nine-room development replay uses the same 36 centre views and frozen predictions as recovery. Coverage is weighted by reference cell count to match the preceding table.

| Estimate | Previous | Same rays | With extra stereo | Errors over 10 cm on original rays | New rays with errors over 10 cm |
|---|---:|---:|---:|---:|---:|
| Stereo | 26.67% | 26.67% | 27.11% | 0 → 0 of 561,938 | 0 of 10,770 |
| Dense | 27.71% | 27.95% | 35.88% | 149,062 → 147,628 of 556,449 | 0 of 384,747 |

In Corridor, 599 corrections raised dense coverage from 15.85% to 16.01%. Another 43,103 stereo samples added 6,229 unique reference cells, bringing combined coverage to 23.59%. At the 25 mm threshold the corrected rays gained 441 matches and lost 17. Most of the corridor remains unobserved or outside that tolerance. This opt-in experiment leaves production reconstruction and measured surfaces unchanged.

## Send the first triplet through a disposable server

Set the absolute worker paths and device as described in [MapAnything setup](mapanything.md#enable-the-optional-server-download). The [integration check](../../tests/support/replay-mapanything-job.mjs) opens a fresh loopback server, uploads the first three translated Game Room photos using the Quest request format and saves the simulator planes and mesh. It requests a room job, checks that the measured and experimental downloads are distinct, then withdraws just that disposable session and requires both downloads to return 404. It needs no deployed server or device.

~~~sh
node tests/support/replay-mapanything-job.mjs "$WORK/sweeps/GameRoom/session" "$ROOMS/GameRoom/room.json"
~~~

## December 21 replay

This run used 712 archived Meta XR Simulator photos and 108 rendered WebXR inputs. It reused no previous model scores. The simulated reference surfaces share geometry with the renderer. Physical accuracy, unseen rooms and live sensor timing still require separate tests.

Splat PSNR compares 60 and 600 training steps on identical captured poses, with up to 48 views, a 448-pixel long side and a holdout interval of five. It is a rendering comparison independent of the depth models. Mean PSNR rose from 15.55 to 18.23 dB and mean SSIM from 0.768 to 0.809.

Coverage compares stereo-scaled Depth Anything V2 Metric Indoor Small to MapAnything Apache. Each 2 cm surface cell counts once if a point lands within 25 mm of its reference sample. The large-error column uses only rays available to both models. Lower is better there.

| Room | PSNR in dB | Coverage | Errors over 10 cm | Common rays |
|---|---:|---:|---:|---:|
| Bedroom | 15.75 → 18.80 | 16.59% → 25.20% | 38.68% → 20.59% | 74,698 |
| Game Room | 14.51 → 17.68 | 9.38% → 17.01% | 59.13% → 37.27% | 55,601 |
| Living Room | 17.00 → 20.12 | 12.35% → 10.32% | 39.32% → 34.41% | 72,885 |
| Corridor | 12.69 → 15.68 | 4.92% → 2.97% | 55.31% → 36.94% | 24,453 |
| Furniture-filled Room | 17.98 → 18.81 | 11.62% → 22.37% | 48.67% → 24.68% | 47,127 |
| High-ceiling Room | 18.31 → 19.51 | 14.82% → 19.47% | 58.42% → 36.19% | 65,670 |
| L-shape Room | 12.76 → 15.37 | 4.85% → 7.66% | 70.14% → 46.63% | 55,182 |
| Office | 14.75 → 20.12 | 11.14% → 26.88% | 79.08% → 53.98% | 74,831 |
| Trapezoidal Room | 16.21 → 17.97 | 10.70% → 10.24% | 40.94% → 39.08% | 41,584 |

**Decision.** Keep MapAnything optional. Mean room coverage rose from 10.71% to 15.79%, with regressions in Living Room, Corridor and Trapezoidal Room. On 512,031 common rays, errors over 10 cm fell from 54.72% to 36.71%. The candidate excluded 63,969 baseline-supported rays. Four-heading precision stereo achieved 24.33% mean coverage with zero errors over 10 cm among 462,965 retained samples. Its sampling policy differs. Favor measured geometry and collect additional translated views around gaps.

**Retrieval.** Exact and LOCI-assisted rankings agreed on 712 queries and 1,372 returned observations. A single local run took 11.8 ms for exact lookup and 226.6 ms for the separate process including launch, index construction and reranking. Compare warm p95 latency, memory and recall on larger multi-visit histories before considering a live index.

**Field checks.** For 39 HDRIs and five clips, the earlier and fresh Apple MPS focused runs hit 531 and 538 of the same 600 reviewed landmark points. All seven additional matches came from one scene, Abandoned Slipway. In a separate comparison, CUDA on stills and MPS on clips hit 447 points broad and 520 focused. Dropping 57 image-only repeats would lose eight hits. The production scheduler deferred zero views because these frames lack registered depth. These are point checks rather than counts of unique objects or measurements of false-positive rates.
