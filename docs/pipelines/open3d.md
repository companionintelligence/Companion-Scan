# Refine a pair of walks and inspect fused depth

Open3D runs as an optional CPU worker. Each feature has its own switch. A server
without either switch keeps its normal wall matcher, depth samples and room model.

## Enable on a test server

Use a private Python 3.11 environment on the server. Point each switch at the
absolute path to its interpreter. The container includes the worker script and
[dependency pins](../../scripts/requirements-open3d.txt). Install those dependencies
in the runtime environment separately. The worker downloads no models.

~~~sh
python3.11 -m venv "$WORK/o3d"
"$WORK/o3d/bin/python" -m pip install -r scripts/requirements-open3d.txt
export SCAN_OPEN3D_PYTHON="$WORK/o3d/bin/python"
export SCAN_TSDF_PYTHON="$WORK/o3d/bin/python"
~~~

Pass the variables to the Scan server when starting it. Unset the corresponding
variable and restart to turn a feature off. Existing job proposals and GLBs
remain readable. Restrict access to the scratch volume like the scan library.
The [launcher](../../server/register/open3d.ts) writes normalized arrays to a
private directory, clears the child environment apart from explicit runtime
settings and removes the files when the call ends. Nested fusion uses the room
job's workspace so the parent can clean up on cancellation.

## Check a placement

1. Start a placement check on two calibrated metric walks in the same Place.
   The [matcher](../../server/register/place_register.ts) chooses the best wall
   proposal. A refusal, unknown scale or unreadable cloud leaves refinement off.
2. If the [fit passes](../../scripts/open3d_geometry.py), compare **Wall match**
   and **Surface refinement** in the editor. Use **Show** to preview the shift.
   Inspect corners and doorways. The residual measures distances to local
   tangent planes on held-out samples. It cannot certify room dimensions.
3. Choose one move with **Apply**. The [patch guard](../../tests/unit/server/open3d.test.ts)
   checks the job, matrix, score and original placements. A moved reference
   requires another comparison. Running the check cannot move either walk.

The worker downsamples each input independently and reserves spatial cells
before point-to-plane ICP. Surface normals must constrain both horizontal axes.
The correction preserves floor height and scale. It permits at most 2° of yaw
and 8 cm of motion at the median of the seeded moving voxels, subject to
[absolute bounds](../../tests/unit/server/open3d-pivot.test.ts). Both directions
must improve on fixed correspondences and retain at least 45% support. These
limits are pilot settings. They still need calibration against independent
walks. The refinement deadline is 45 seconds.

### Rooms with dense furniture

The [placement checks](../../tests/unit/server/registration_bands.test.ts)
include a room whose low furniture obscures the wall match. For metric pairs
with measured floors, strong two-way coverage and one broad peak, the matcher
can ask two upper sections to confirm the same move. Each must pass the usual
gates independently. All three transforms must agree within 5 cm across the
moving cloud. A missing or conflicting section leaves a weak match refused.
A full-room proposal takes precedence over a partial one. The
[editor message](../../tests/unit/node/wp-15a-register-proposal.test.ts)
identifies the weaker section's overlap. Review the fit before applying.

## Inspect a reconstruction

Rebuild the room from a metric tracking segment with registered depth. In
Explore choose **Fused depth**. **Show samples** starts on so thin structures
remain visible. Toggle it off to inspect just the triangles. Try the cutaway,
clay and wireframe views. Open **Point cloud** for the measured samples alone.
See the [browser exercise](../../tests/mock-explore-room-model.spec.ts).

The [frame filter](../../server/layers/open3d_surface.ts) takes up to 48
evenly spaced millimetre depth maps from one run and epoch for the base volume.
See [targeted returns](#check-a-targeted-return-without-changing-the-base-walk) for the additional detail pass. The
[decoder](../../server/layers/lidar_layer.ts) checks the recorded depth digest
when present and validates sensor dimensions. Unknown depth registration,
mixed frames, truncated clouds and unsupported rasters stop fusion. The
worker first tries 3.2 cm voxels for up to 160,000 measured cloud points to
keep narrow surfaces such as [door jambs](../../tests/unit/python/test_open3d_geometry.py).
Larger clouds use 4 cm voxels directly. If the fine pass falls outside the
geometry budget, it retries once at 4 cm within the same deadline. Check
`fusedDepth.voxelM` in the room summary for the actual grid spacing.

The [background checks](../../tests/unit/python/test_open3d_background.py)
cover optional recovery behind a measured depth edge. A parallax sequence can
supply a tiny patch near existing geometry if several camera positions agree.
The worker checks visibility before accepting it. If the combined patch and
edge adjustment fail the measured-ray checks, the previous edge-only proposal
still has to pass those checks independently.

[Queue and publication tests](../../tests/unit/server/room_queue.test.ts) exercise one active
room build per server process and up to eight waiting jobs. A requested rebuild
can move ahead of an automatic job once. After that, the oldest waiting job
goes next. Requests within each group stay in order. Cancelling a waiting job
frees its slot. This queue neither coordinates multiple servers nor
changes the job pump's persistent state.

The worker [checkpoints supported triangles](../../tests/unit/python/test_open3d_checkpoint.py)
inside its private workspace before refinement. If detail recovery adds faces,
the worker writes a second snapshot into a separate temporary directory and
renames it into place. Only a fusion timeout can select a snapshot. The reader
tries the detailed one first, then the base if the later one is missing or invalid.
The preview records which stage survived in `checkpointStage`. A first build may publish a preview marked `depthFallback` as
`checkpoint` or, without usable geometry, `samples`. A preview cannot replace
an existing room model. Rebuild to request full detail. Cancellation skips
publication and the [simulator guard](../../tests/unit/python/test_replay_fused_depth.py)
rejects both preview states from full-room scores.

Both resolutions allow at most 2,500 blocks and 750,000 vertices, and
require 20 to 500,000 supported triangles. Each vertex must be within
5.5 cm of a measured sample. Vertices supported only by return depth
without nearby RGB use neutral gray. The 14 cm
truncation band controls interpolation around a depth reading. It does not
fill arbitrary holes or set measurement accuracy. If the centre of the floor
or ceiling is missing, turn back toward the middle of the room at several
points along your walk. Slowly tilt down and then up at each stop.

The [room writer](../../scripts/reconstruct-room.mjs) keeps the original
default scene. A separate scene marked `open3d-tsdf-v1` carries the mesh.
A timeout after 90 seconds, an unavailable worker or an oversized result
keeps the previous reconstruction path. The derived layer contributes no
new area, object sightings, registration evidence or rescan confirmations.

For [persistent identity](scan-tags.md), test the separate
`SCAN_MASK_SURFACE_ASSOCIATION=1` switch on measured masks before enabling
it broadly. [Conversational retries](conversational-rescan.md) require a new
observation on the original target. [Generated objects](object-mesh.md)
open in a separate review window.

## Repeat the simulator comparison

Use an absolute, fresh directory for WORK and the saved simulator rooms from
[continuous walks](continuous-walk.md) for ROOMS. Run from the repository root
with Node dependencies installed and the environment above. Each pass uses
480 × 360 images from archived simulator data.

~~~sh
node --test tests/unit/server/registration_bands.test.ts tests/unit/node/simulator_return.test.ts tests/unit/server/open3d*.test.ts tests/unit/server/lidar_layer.test.ts
OMP_NUM_THREADS=2 "$SCAN_OPEN3D_PYTHON" -m unittest discover -s tests/unit/python -p 'test_open3d*.py'
for pass in level sweep return ceiling-step return-support
do
  arg=
  if [ "$pass" = sweep ]; then arg=--tilt; fi
  if [ "$pass" = return ]; then arg=--return; fi
  if [ "$pass" = ceiling-step ]; then arg=--ceiling-step; fi
  if [ "$pass" = return-support ]; then arg=--return-support; fi
  dir="$WORK/$pass"
  node tests/support/render-geometry-pairs.mjs "$ROOMS" "$dir/views" $arg
  node tests/support/score-geometry-pairs.mjs "$dir/views" "$dir/alignment" $arg
  python3 tests/support/replay-fused-depth.py "$dir/views" "$dir/models"
  OMP_NUM_THREADS=2 "$SCAN_TSDF_PYTHON" tests/support/score-fused-depth.py \
    "$dir/models" "$dir/alignment" "$dir/scores.json" "$dir/views" --also-second
  node tests/support/score-vertical-depth.mjs "$ROOMS" "$dir/views" "$dir/models" "$dir/vertical"
done
node tests/support/check-return-support.mjs "$WORK/ceiling-step/views" "$WORK/return-support/views"
~~~

- The [renderer](../../tests/support/render-geometry-pairs.mjs) generates two
  interlaced walks and a third scoring path. The sweep leaves the 18 original
  views intact and adds 12 down and 12 up on each input walk. The
  [return pass](../../tests/support/geometry-views.mjs) keeps those 42 images
  and looks inward, down and up, from three positions on that walk for
  48 captures per input. The 18 scoring views stay fixed. These horizontal
  checks alone cannot establish floor or ceiling coverage.
- The [ceiling experiment](../../tests/unit/node/simulator_return.test.ts)
  re-renders only the last three views halfway toward the centre of each
  capture ring, with a steeper upward pitch. It keeps the 48-frame budget
  and the held-out views. Compare both horizontal and vertical errors.
  These are virtual camera positions. A person may have furniture in the way.
- The [return support check](../../tests/support/check-return-support.mjs)
  compares the ceiling-step capture to a second rendering of the same poses.
  The [simulator renderer](../../tests/support/render-continuous-walk.mjs)
  looks beyond the nearest six source photos for missing pixels in the final
  six first-pass views. It selects supporting cameras from up to 24 candidates
  and repeats visibility and colour agreement checks. Every original nonzero
  depth must match. Both other walks must keep their original image and depth
  hashes. Count additional supported pixels separately from fused surface
  coverage. This experiment changes the simulator inputs only.
- For a separate [camera position experiment](../../tests/unit/node/simulator_return.test.ts),
  pass `--floor-step` to the renderer and registration scorer. It moves only
  the three downward return cameras inward and pitches them more steeply.
  Moving closer can lose source coverage. Compare against the original
  ceiling-step run before recommending a change to the walking path.
- The [vertical check](../../tests/support/score-vertical-depth.mjs) casts from
  the mean of the first 18 camera positions, straight up and straight down.
  Compare the first surface in the exported GLB with the simulator mesh at
  each reference pixel between 0.1 and 6 m. Coral means missing, teal is within
  5 cm, gold is between 5 and 10 cm and purple is over 10 cm. Dark pixels lie
  outside the reference range. Count furniture and fixtures in view. These
  images measure visible depth, not total floor area or real device accuracy.
- The [registration score](../../tests/support/score-geometry-pairs.mjs) uses
  a known 2° yaw and a translation of +6.7 cm X and −4.9 cm Z. Compare RMS
  displacement on the third path after the wall match and after the proposed
  correction. Report refusals separately.
- The [room replay](../../tests/support/replay-fused-depth.py) reconstructs
  only the first walk and checks the actual GLB and summary. The
  [depth score](../../tests/support/score-fused-depth.py) compares displayed
  points, triangles and their union to held-out samples. This one-way distance
  can miss extra surfaces. Also check the first triangle hit along every
  fourth row and column against measured camera Z. Count missing rays and
  errors over 10 cm separately. The optional second ring checks the original
  18 views of the other walk, which also took part in registration.

Compare the same inputs before changing coverage. If you tune on the third
path, reserve the second ring for confirmation and keep new rooms for future
validation. These synthetic poses and depths have shared source geometry.
They cannot establish accuracy on a physical headset or phone.

## Try an alternate floor view

This opt-in [selector](../../tests/support/select-return-views.mjs) tests a
capture policy on the simulator. Use the return-support views above and a
second rendering with three alternate camera positions. The extra positions
are a capture cost. Each reconstruction still gets exactly 48 views.

~~~sh
node --test tests/unit/node/return_view_selection.test.ts tests/unit/node/simulator_return.test.ts
node tests/support/render-geometry-pairs.mjs "$ROOMS" "$WORK/floor-step/views" --floor-step
dir="$WORK/selected"
mkdir "$dir"
node tests/support/select-return-views.mjs "$WORK/return-support/views" "$WORK/floor-step/views" "$dir/views" > "$dir/choices.json"
node tests/support/score-geometry-pairs.mjs "$dir/views" "$dir/alignment" --selected-returns
python3 tests/support/replay-fused-depth.py "$dir/views" "$dir/models"
OMP_NUM_THREADS=2 "$SCAN_TSDF_PYTHON" tests/support/score-fused-depth.py \
  "$dir/models" "$dir/alignment" "$dir/scores.json" "$dir/views" --also-second
node tests/support/score-vertical-depth.mjs "$ROOMS" "$dir/views" "$dir/models" "$dir/vertical"
~~~

The [tests](../../tests/unit/node/return_view_selection.test.ts) cover
selection without evaluation paths, repeated surfaces, mismatched tracking
runs and image/depth integrity. The selector samples registered first-pass
depth at a stride of four, backprojects it into 4 cm cells and checks all
eight combinations of return views. It maximizes distinct cells missing from
the other 45 views. Ties prefer fewer substitutions. The three digits in
`choices.json` refer to first-pass indices 42, 43 and 44 respectively. A
one selects the alternate photo, depth and pose together. A zero preserves
the original capture. Only after all choices are final does the tool copy
the two evaluation paths unchanged.

Compare against the return-support scores using the same rooms and checks.
Count missing rays and depth errors separately. A new cell can be noisy or
obscured by furniture. This metric alone cannot confirm floor coverage or
certify that a physical walk is safe.

## Check depth at silhouettes and across a floor

The optional [depth worker](../../scripts/open3d_detail.py) checks up to 12
steep floor or ceiling views from the reconstruction input. On meshes with
at most 400,000 used vertices it tests a half-voxel correction towards
observations. It can retract vertices in measured free space and restore
nearby continuous patches lost at the grid resolution. A patch needs
support from a second viewpoint at least 12 cm away. A clear sightline
through its centre vetoes the patch. The [geometry tests](../../tests/unit/python/test_open3d_detail.py)
cover holes, depth jumps, repeated poses, conflicting observations, face
orientation, support distance and budgets.

For edges near the camera the worker checks registered samples from
individual steep views. A sample within 2 cm or three within 5 cm and
within 2 cm of the local plane can confirm an edge. An unobstructed
contradictory view still vetoes it. The worker can use oblique sweeps
at least 45° from horizontal for patches under 2.25 m. It limits the
patch pass to 30 views, with at most 5 × 1,024² additional pixels.
See the [edge, sweep and range tests](../../tests/unit/python/test_open3d_detail.py).

When foreground patches exceed the triangle limit, the worker can
[retriangulate flat interiors](../../scripts/open3d_budget.py). A closed
six-triangle fan can become four triangles if its boundary, orientation
and edge constraints hold. This leaves room for pairs of measured patch
triangles within the same limit. See the [mesh tests](../../tests/unit/python/test_open3d_budget.py).

On these dense meshes, the worker can also move vertices toward local
planes fitted to eight nearby measurements. For clipped overhead views
that fit the budget it restricts the correction to near-vertical sides
away from open edges. Both paths check winding, distance to measured
samples, and whether the correction improves on the accepted fallback.
See the [support and fallback checks](../../tests/unit/python/test_open3d_detail.py).

When a close obstruction clips an upward sweep, a second pass can pull
back interior edges that project into empty space. Two cameras at least
12 cm apart must see the edge within 1 cm. A depth measurement agreeing
with its existing position vetoes the move. The worker checks at most
4,096 source cells around the exposed edges for continuous measured
surfaces. At the 65,536 patch triangle limit, new faces can replace
only whole pairs that no sampled input ray hit. The exchange preserves
all base faces. The [visibility and edge tests](../../tests/unit/python/test_open3d_detail.py)
cover missing support, visible half-pairs and the fallback.

The [completion pass](../../scripts/open3d_completion.py) can then revisit
a clipped sweep that still has room for detail. It checks small ceiling
triangles against two separated cameras, local surface normals and clear
sightlines. Calibrated pixel footprints can recover thin surfaces. Up to
1,024 additional continuous tiles must pass a second-camera check and
visibility tests at the centre, four corners and four edge midpoints.
See the [ceiling tests](../../tests/unit/python/test_open3d_ceiling.py).

A protruding edge can hide the floor behind furniture. The
[floor pass](../../scripts/open3d_floor.py) requires different views
through the edge to the same measured floor. It restricts removal to a
connected, unsupported boundary region and keeps directly observed side
faces. Short triangles between measured floor points fill local gaps.
See the [floor tests](../../tests/unit/python/test_open3d_floor.py).

The initial completion proposal keeps prior patches and can simplify closed, flat
interiors to keep the total within the original base count plus 65,536
triangles and the overall face limit. It falls back to the previous mesh
if it cannot fit or any sampled input view loses hits. Per-view coverage
compares hit counts. It does not guarantee the same pixels remain covered.
See the [completion tests](../../tests/unit/python/test_open3d_completion.py).

The worker checks proposed changes against at most 524,288 sampled rays
from the input. It requires at least as many hits, more hits within 5 cm
and no increase in errors over 10 cm compared with the original mesh.
These checks reuse training observations. Score separate views before
drawing conclusions about a different camera position.

The [simulator recovery pass](../../tests/support/recover-floor-returns.mjs)
can try up to six additional captures when at least a quarter of the
three floor returns have no usable depth. It compares ring and inward
views with wider source photo support. The camera set still has 48 frames.
It changes only if the new set gains valid rays and independently confirmed
cells without reducing the number of distinct cells. See the [selection tests](../../tests/unit/node/recover_floor_returns.test.ts).
This is a simulated acquisition experiment. It cannot supply new
measurements to a saved physical scan.

Add `--rebalance` to the recovery command to try up to six extra oblique
floor views after recovering sparse floor returns. Otherwise, repeated
depth jumps in overhead returns can trigger three new ceiling candidates.
The [selector](../../tests/support/rebalance-returns.mjs) can exchange up
to two nonadjacent upper tilts. The other captures must still see at least
99% of the original overhead cells. All 18 horizontal views and all three
ceiling return poses stay fixed. In the ceiling case, the selector also
tries wider photo support for the original return with the most depth
edges. It accepts this projection only if it gains valid pixels and
keeps every previous valid depth exactly. The 48-view limit applies to the base volume. It
excludes candidate exposures. See the [selection tests](../../tests/unit/node/rebalance_floor_views.test.ts)
and [capture pair checks](../../tests/unit/node/rebalance_masking.test.ts).

For a close obstruction, add `--rebalance --near-overhead` to the
[recovery pass](../../tests/support/recover-floor-returns.mjs). If an
upward tilt mostly measures surfaces closer than 25 cm and a ceiling
return also sees a nearby obstruction, the [simulator](../../tests/support/near-overhead.mjs)
can try three positions farther back if it kept the initial floor returns.
A downward tilt can be repurposed
only if other cameras at least 12 cm away already see 98% of its sampled
cells. The provisional exchange must increase distinct coverage, retain
at least 99% of the original overhead cells and keep at least 99% of
the count of cells seen from multiple views.

Before committing the exchange, the simulator retries sparse and
neighbouring floor views from the same poses. It rejects retries that
alter valid depths. For up to eight remaining cells it can
[aim one floor camera](../../tests/support/aim-floor-return.mjs) at the
gaps and capture a replacement photo and depth pair. The final set must
retain every original floor cell on both the stride-four grid and the
full pixel grid. Both grids count distinct 4 cm cells observed from
downward views. They do not identify a continuous walkable surface.
The [selection tests](../../tests/unit/node/near_overhead.test.ts)
cover rejected exchanges and full-resolution checks. Use
`nearOverhead.postRepair` for the counts after floor recovery.

After that check the [wide camera](../../tests/support/wide-ceiling.mjs)
can retake one ceiling return from the side and retry up to two upper
tilts at their original poses. Its photo and registered depth use the
same updated focal lengths. Both distinct and multi-view cell counts
must increase. The floor checks and 99% overhead retention still apply.
See [camera and rollback tests](../../tests/unit/node/wide_ceiling.test.ts).
All selection uses first-pass observations. Only 48 pairs enter the base volume,
including any accepted replacements.

Starting with the selected views above, compare a baseline and candidate
in separate directories. Run the original build on the original inputs
and the candidate on the recovered inputs. Keep the simulator rooms and
the two evaluation paths fixed. Use the same scorer for both builds.

~~~sh
work="$WORK/recovery"
mkdir "$work"
node tests/support/recover-floor-returns.mjs "$ROOMS" "$WORK/selected/views" "$work/views" --rebalance --near-overhead > "$work/selection.json"
node tests/support/score-geometry-pairs.mjs "$work/views" "$work/alignment" --selected-returns
python3 tests/support/replay-fused-depth.py "$work/views" "$work/models"
"$SCAN_TSDF_PYTHON" tests/support/score-fused-depth.py "$work/models" "$work/alignment" "$work/scores.json" "$work/views" --also-second
node tests/support/score-vertical-depth.mjs "$ROOMS" "$work/views" "$work/models" "$work/vertical"
node tests/support/score-vertical-depth.mjs "$ROOMS" "$work/views" "$work/models" "$work/offsets" --offsets
node tests/support/score-vertical-depth.mjs "$ROOMS" "$WORK/selected/views" "$WORK/selected/models" "$WORK/selected/offsets" --offsets
node tests/support/score-vertical-depth.mjs "$ROOMS" "$work/views" "$work/models" "$work/extra" --extra
node tests/support/score-vertical-depth.mjs "$ROOMS" "$WORK/selected/views" "$WORK/selected/models" "$WORK/selected/extra" --extra
node tests/support/score-vertical-depth.mjs "$ROOMS" "$work/views" "$work/models" "$work/tilted" --tilted
node tests/support/score-vertical-depth.mjs "$ROOMS" "$WORK/selected/views" "$WORK/selected/models" "$WORK/selected/tilted" --tilted
for group in vertical offsets extra tilted; do
  node tests/support/compare-depth-coverage.mjs "$WORK/selected/$group/$group.json" "$work/$group/$group.json" --require-view-coverage
done
~~~

The [offset check](../../tests/unit/node/offset_probes.test.ts) uses four
positions halfway between the original ring and its centre. Each position
looks both up and down, tilted 15 degrees inward. The comparison reports
individual losses and fails on lower room coverage, fewer accurate rays or
more large errors in the selected group. Inspect the per-view losses even
when the whole room improves. Append `--require-view-coverage` to the
comparison command to also fail when any individual view loses coverage.
Use `--require-ray-coverage` with the original PNGs next to each JSON file
to [catch swapped hits within a view](../../tests/unit/node/offset_probes.test.ts).
It verifies the reference mask, palette and per-class counts. The per-view
output separates corrected errors, hidden errors, new errors in gaps and
new errors on previously covered rays. Any lost hit fails this check.
Verify that the first 18 poses and check paths match between runs. Equal
counts alone cannot establish identical camera poses. Coverage includes wrong hits. Report missing
depth separately from wrong depth.

The [additional probes](../../tests/unit/node/offset_probes.test.ts)
use the midpoints of four different ring segments. Each camera is 65%
of the way from the centre to its midpoint with a 7° turn and a 65°
tilt above or below horizontal. The scorer rejects positions that
coincide with a capture or another probe. Across nine rooms the three
sets contain 18 centre, 72 offset and 72 additional views.

The [tilted floor check](../../tests/unit/node/offset_probes.test.ts)
adds a 77° downward view in every sector of the original camera ring.
Each camera sits 65% of the way out from the centre toward a point 56%
along its ring segment and turns 3° inward from the radial direction.
The last segment closes the ring. Across nine rooms these 162 extra
views test whether removing an occluder exposes an unfilled gap. Use
`--require-view-coverage` on each group and inspect the two horizontal
passes separately. These are repeatable regression views. Use fresh,
unseen camera paths before generalizing the measured improvements.

### Check a targeted return without changing the base walk

The [depth plan tests](../../tests/unit/server/open3d_depth_plan.test.ts)
cover which views qualify. When a walk has more depth frames than the
48 base views, the worker can also check up to 12 steep upward views,
four downward views, a further 18 steep upward views and up to 18
oblique upward views from the same tracking run. Each pass uses separate
frames left out of the base walk. For known raster sizes the planner
spaces fewer frames along the arc when needed to fit the 4 million
pixel sweep limit and 21 million upward pixel limit. The base and
initial overhead views keep priority. Each group needs at least
two eligible frames. A [bad optional calibration](../../tests/unit/python/test_open3d_geometry.py)
leaves the primary reconstruction available. A 48-frame capture alone
does not get additional measurements in production.

This repair is for a clipped overhead surface with measured detail and
room in the mesh budget. Its [silhouette pass](../../tests/unit/python/test_open3d_silhouette.py)
tries smaller cells near supported edges. The [floor pass](../../tests/unit/python/test_open3d_floor.py)
uses two measured borders to suggest a target. [Oblique returns](../../tests/unit/python/test_open3d_rescan.py)
can fill a seam near that target when the original views and the new
depth agree. An ordinary floor-only walk may never activate this path.
[Acceptance tests](../../tests/unit/python/test_open3d_completion.py) cover
per-view sampling, support, face limits and retaining an earlier ceiling
repair. These checks cannot guarantee depth accuracy from an unseen angle.

The optional [return sweep](../../scripts/open3d_sweep.py) runs only
after the first overhead repair passes. It compares the new observations
with existing detail. Near a conflict, it proposes small continuous
surfaces and [edge footprints](../../scripts/open3d_return_edges.py)
independently. It clips triangles that block measured sightlines, tests
for repeated disagreement from different viewpoints, then checks again
in case removing a front patch exposed an error behind it.

The sweep appends up to 65,536 further triangles within the overall
500,000 face and 750,000 vertex limits. It never removes earlier
triangles. The [sweep tests](../../tests/unit/python/test_open3d_sweep.py)
cover depth breaks, occlusion, partial clipping and budget fallback.
More geometry can still put the wrong surface first from another angle.
Compare the exact sets of newly inaccurate, corrected and missing pixels
alongside the totals. Report changes for each camera.

The [oblique pass](../../scripts/open3d_parallax.py) uses a shallower
view of an edge after the steep sweep succeeds. The camera’s upward
component must exceed 0.70 and be at most 0.85. It checks projected
depth in overlapping images before filling a gap. Positions in the
same centimetre cell count once. Each previously covered sample in
the worker’s strided validation set must remain covered. It can trim small
parts of a provisional sweep triangle when a measured ray passes
through it and other geometry covers the same area. It preserves the
pre-sweep surface. Uncoloured additions require a nearby measurement
from one of the return passes. The [parallax tests](../../tests/unit/python/test_open3d_parallax.py)
cover occlusion, missing depth, calibration, range support and budget
fallback. A sampled coverage check cannot guarantee every unseen angle.

The [foreground pass](../../scripts/open3d_occlusion.py) revisits rays
where a provisional surface is at least 5.5 cm behind a measured return.
It fits short triangles using those measurements and their immediate
neighbours. A calibrated ray can veto a proposed occluder. No additional
camera views or reference geometry are needed. The [foreground tests](../../tests/unit/python/test_open3d_occlusion.py)
cover the existing mesh prefix, depth breaks and memory limits.

At an edge, a measured foreground point can appear in front of the
older mesh in a neighbouring image. The [continuation tests](../../tests/unit/python/test_open3d_occlusion.py)
check that extensions need an existing fit, three independent positions
and a clear margin. The worker probes a slightly wider triangle to catch
rays that graze the edge. It exports only measured faces at their original
size. A blocked probe can reveal another blocker behind it, so both
the probe and actual face checks repeat after deletions.

A valid depth measurement can also land just outside the visible mesh.
The [gap tests](../../tests/unit/python/test_open3d_occlusion.py) cover
this case. A missing mesh hit cannot start a surface. Once both foreground
fits succeed, the worker can extend them with measurements within 7 mm
of both the layer and a foreground discrepancy. Four distinct camera
positions must support a new sample and six must support each proposed
face centre. Edges must be shorter than 10 mm. The worker spends only
the remaining face budget, then checks the new faces and their expanded
margins against the captured rays.

After a foreground or edge repair passes validation, the worker casts
the original unresolved pixels again. Only a measured surface more than
55 mm in front of a finite hit can seed this pass. It reconstructs a
one-pixel neighbourhood, rejects edges of 12 mm or longer and requires
four independent camera positions to support each face centre. Three
or fewer positions may disagree. Existing faces are excluded regardless
of winding. Camera vetoes remove individual faces. Insufficient support or a failed [per-camera
coverage check](../../tests/unit/python/test_open3d_completion.py) keeps
the last verified surface. An overflow discards the residual pass rather
than selecting the first cameras in the walk.

A source pixel can already have the right depth while a neighbouring
view sees through a narrow gap. After a successful revisit, the worker
looks for a measured step over 55 mm between neighbouring pixels. It
uses only the near side, within 14 mm of the provisional layer. Zero
depth cannot establish a step. At least three camera positions must
support a corner, and four must support a face centre. Centres within
0.2 mm of the mesh are discarded. In at least one direction from a
recorded camera, the mesh behind the proposed centre must be over 5.5%
farther away. At most one in sixteen directions may lack a backdrop.
The worker tests both the actual facets and a 15% wider margin against
capture rays. It adds at most 16,384 faces and respects the remaining
mesh budget. If any validation pixel loses coverage, the worker keeps
the previous mesh. The [silhouette tests](../../tests/unit/python/test_open3d_occlusion.py)
exercise the two distance thresholds, missing depths and camera order.

Validation batches the bounded set of rays for a camera group and splits
the results back into individual masks. Large point sets can triangulate
independent slabs concurrently within the ray thread limit. Results are
combined in their original order. Large nearest-colour queries share that
thread limit. The worker sorts each triangle’s three vertex indices into
one 63-bit key for duplicate checks and preserves the first occurrence’s
winding. It falls back to a row comparison outside that index range.
See the [mask tests](../../tests/unit/python/test_open3d_detail.py)
and the [camera coverage tests](../../tests/unit/python/test_open3d_completion.py).

The [edge pass](../../scripts/open3d_clearance.py) checks the opposite
case. If two camera positions see through a provisional sweep face, the
worker tests smaller pieces against nearby measurements. A free ray
closer to a piece’s centre than 40% of the nearest surface distance can
propose a cut. More distant rays need directional evidence that the
piece lies outside the edge. Both cases require a verified backdrop. It keeps the
original triangle when a new corner lacks support. It also checks the
surface behind a proposed cut and restores pieces that protect measured
depth. The [edge tests](../../tests/unit/python/test_open3d_clearance.py)
cover these guards and the fallback to the last accepted mesh. Both
passes use the [bounded ray checks](../../tests/unit/python/test_open3d_sweep.py)
to skip pixels outside a projected patch. After deleting a triangle, the
worker retests rays that hit it, including rays that previously agreed.
After subdivision it retests the entire batch. The [backdrop check](../../tests/unit/python/test_open3d_parallax.py)
reuses results at identical witness points across neighbouring triangles.
It batches at most 524,288 rays at a time. Large vote counts split the
points across the worker's thread budget and keep all observations of a
point together. Temporary depth checks can use separate triangle corners.
The exported mesh still shares vertices.

The strict cut retains the 5 mm border around any unsupported piece.
This version determines which foreground edges to add. A second cut
can remove a piece only when at least six distinct 1 cm camera cells
measured depth more than 55 mm beyond it. The worker checks seven points
per piece from recorded origins, interior positions and their mean.
The alternative needs at least 65 clear viewpoints, including the mean.
It permits a partial miss from at most one in 32 viewpoints, excluding
the mean from the count used to set the limit, capped at four. A view
that misses all seven points always vetoes the cut. Both variants keep a
5 mm border around their respective unsupported pieces.

The worker validates each cut separately against capture rays. Only
after accepting the strict mesh and stitching measured edges can it
transfer those additions onto the alternative. An edited prefix, shared
indices, an exhausted mesh budget or failed per-camera checks keep the
accepted stitched mesh. This preserves measured details that changing
the triangulation order could otherwise drop. For evaluation,
compare the same camera poses, count lost rays and distinguish newly
filled gaps with incorrect depths from errors on existing hits.

For scattered repairs, the [ray tests](../../tests/unit/python/test_open3d_sweep.py)
compare the union of projected patch boxes with full-frame casts. Each
box encloses every corner of its triangles. If a box crosses the near
plane, the worker checks the full image. The [completion tests](../../tests/unit/python/test_open3d_completion.py)
check that reusing visibility masks for the same surface cannot hide a
lost sample. The masks expire at the end of the refinement. The
[ceiling tests](../../tests/unit/python/test_open3d_ceiling.py) cover
reuse of the triangulation across the two ceiling passes. Each pass
still checks visibility against its own geometry.

In the simulator, keep the original room meshes in `ROOMS`, the 48-frame
fixture sets in `RGBD` and the registration clouds in `CLOUDS`. Set
`SCAN_TSDF_PYTHON` to the Open3D interpreter. Choose new output paths for
each run. The supplemental replay requires a POSIX host. Both the
[upward](../../tests/unit/node/supplemental_overhead.test.ts) and
[downward](../../tests/unit/node/supplemental_floor.test.ts) camera plans
use first-pass measurements before rendering additional depth. The
simulator can revisit a spot that a person might not be able to reach.

```sh
node tests/support/supplemental-overhead.mjs "$ROOMS" "$RGBD" returns
python3 tests/support/replay-fused-depth.py "$RGBD" guide-run --supplemental returns
node tests/support/supplemental-floor.mjs "$ROOMS" "$RGBD" returns guide-run
node tests/support/supplemental-sweep.mjs "$ROOMS" "$RGBD" returns
node tests/support/supplemental-sweep.mjs "$ROOMS" "$RGBD" returns --parallax
python3 tests/support/replay-fused-depth.py "$RGBD" with-returns --supplemental returns
"$SCAN_TSDF_PYTHON" tests/support/score-fused-depth.py with-returns "$CLOUDS" score.json "$RGBD" --also-second --supplemental returns
```

The [simulated sweep](../../tests/support/supplemental-sweep.mjs) adds 18
depth-only exposures for a clipped ceiling. It selects poses from the
first camera ring before rendering. To measure the effect of extra views,
run the replay after the floor step, again after the steep sweep and
once more after the optional `--parallax` pass. That last pass collects
18 extra 800 × 600 axial depth frames, looking up at 55°. It costs
16.5 MiB of raw sensor data per qualifying scene. The [replay tests](../../tests/unit/python/test_replay_fused_depth.py)
check the calibration and rederive poses from the first walk. A replay
stages these separately from the 48 base frames. It exercises the worker
without simulating production frame selection from a longer walk.

For a fair comparison, separately run the same solver without
`--supplemental` and report the number of extra exposures. The
[replay checks](../../tests/unit/python/test_replay_fused_depth.py)
bind the optional frames and guide to the first pass. Review
`fusedDepth.followupFrames`, `fusedDepth.floorFrames`,
`fusedDepth.sweepFrames` and `fusedDepth.parallaxFrames` for accepted
exposures. `fusedDepth.uncolored` counts neutral gray vertices that lack
a nearby RGB sample. The [scorer](../../tests/unit/python/test_score_fused_depth.py)
checks these against registered return depth at the same 5.5 cm support
limit. Never include held-out or second-pass frames in the inputs.

## Check photo detail on a phone depth mesh

For a test server already running the depth worker, set `SCAN_TSDF_PHOTOS=1` and restart. Choose **Build room** on a metric phone walk with registered depth and approved camera photos. In **Explore → Fused depth → Surface style**, compare **Photo detail** with **Original**. Turn off **Show samples** to inspect the texture alone. Use **Depth evidence** for the original surface and samples. See the [Explore tests](../../tests/mock-explore-room-model.spec.ts).

The [phone atlas tests](../../tests/unit/server/room_photo_atlas.test.ts) cover changed calibration, masked samples, depth edges, exposure, stationary cameras and the optional Open3D build. The [atlas worker](../../scripts/lib/room-photo-atlas.mjs) tries up to 24 registered views. Two camera positions separated by at least 3 cm must agree on the same side of the surface. It rejects a sample when any of four nearby depth readings differs from the projected surface by more than 5.5 cm. These filters do not establish physical accuracy. Colour comes from the original vertices when photo support is missing. The percentage in Explore describes texture samples rather than floor area.

This pass preserves the original depth scene and adds a separately textured copy of its triangles. The lighting is baked in. A missing or oversized texture leaves the original depth layer available within the existing file budget. Keep the GLB private because photographs may reveal identifiable details. Unset the switch and restart to disable the pass for future builds.

To exercise the optional build test with Open3D installed, run `SCAN_TSDF_PYTHON="$WORK/o3d/bin/python" node tests/unit/server/room_photo_atlas.test.ts`.

### CPU limits for reconstruction

The [server worker](../../server/register/open3d.ts) uses up to four
threads for fusion ray queries when Node reports eight or more available
logical CPUs. Smaller hosts use two, or one on a single CPU. On a shared
host set `SCAN_OPEN3D_RAY_THREADS` to `1` or `2` in the server environment
to lower the cap. A setting of `4` still respects the host limit. This
does not change the alignment budget or the 90-second fusion deadline.
See the [worker limit tests](../../tests/unit/server/open3d.test.ts).
