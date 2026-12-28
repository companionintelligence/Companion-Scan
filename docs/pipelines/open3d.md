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

## Inspect a reconstruction

Rebuild the room from a metric tracking segment with registered depth. In
Explore choose **Fused depth**. **Show samples** starts on so thin structures
remain visible. Toggle it off to inspect just the triangles. Try the cutaway,
clay and wireframe views. Open **Point cloud** for the measured samples alone.
See the [browser exercise](../../tests/mock-explore-room-model.spec.ts).

The [frame filter](../../server/layers/open3d_surface.ts) takes up to 48
evenly spaced millimetre depth maps from one run and epoch. The
[decoder](../../server/layers/lidar_layer.ts) checks the recorded depth digest
when present and validates sensor dimensions. Unknown depth registration,
mixed frames, truncated clouds and unsupported rasters stop fusion. The
worker uses 4 cm voxels, a 14 cm truncation band and a budget of 2,500
blocks. Each triangle vertex must be within 5.5 cm of a measured sample.
Colours come from those samples. The band controls interpolation around a
depth reading. It does not fill arbitrary holes or set measurement accuracy.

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
node --test tests/unit/server/open3d*.test.ts tests/unit/server/lidar_layer.test.ts
OMP_NUM_THREADS=2 "$SCAN_OPEN3D_PYTHON" -m unittest discover -s tests/unit/python -p 'test_open3d*.py'
for pass in level sweep
do
  arg=
  if [ "$pass" = sweep ]; then arg=--tilt; fi
  dir="$WORK/$pass"
  node tests/support/render-geometry-pairs.mjs "$ROOMS" "$dir/views" $arg
  node tests/support/score-geometry-pairs.mjs "$dir/views" "$dir/alignment" $arg
  python3 tests/support/replay-fused-depth.py "$dir/views" "$dir/models"
  OMP_NUM_THREADS=2 "$SCAN_TSDF_PYTHON" tests/support/score-fused-depth.py \
    "$dir/models" "$dir/alignment" "$dir/scores.json" "$dir/views" --also-second
done
~~~

- The [renderer](../../tests/support/render-geometry-pairs.mjs) generates two
  interlaced walks and a third scoring path. The sweep leaves the 18 original
  views intact and adds 12 down and 12 up on each input walk.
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
