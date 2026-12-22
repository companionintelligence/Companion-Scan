# Visual positioning and global objects

Scan can match a camera to a retained metric scan on CPU, or ask an active, fitted
[OpenVPS](https://github.com/OpenArCloud/openvps) map for a Place pose. Both return the
transform for the querying device's tracking frame. **A camera match establishes a local pose.
The accuracy of latitude and longitude depends on the survey or map anchor.**

## Place an object

To see a saved dashboard from the returning camera, follow the [WebXR viewer instructions](scene-graph.md).
The [pose replay](../../tests/unit/server/scan_tags.test.ts) checks that
`inverse(scanToScene × trackingToScan)` brings the solved camera back into the device's
tracking frame.

1. Locate the scan on the map. For an accurate site, register the Place origin, true bearing
   and height datum with measured control points. Grid placement alone gives no coordinates.
2. Select the object and open **Edit → Global position · WGS84**. Enter latitude and longitude
   in degrees. A height field appears only for a known vertical datum. Without one, Y stays fixed.
3. Use **Move to coordinates** to preview and **Save Transform** to persist the normal object edit.
   Check the placement uncertainty. The saved edit stays local to its scan, so moving the scan moves the object.
4. For the selected scan, choose **Located tags · GLB** or **Object points · GeoJSON** in **Advanced queue**.
   Share these only with people allowed to see positions.

The GeoJSON endpoint is `GET /worlds/:slug/scans/:scanId/objects.geojson`. Each feature uses the same
object ID and `earthPosition` as `tagged.glb?includeGeoPose=1`. Point coordinates are longitude,
latitude and, only for WGS84 ellipsoid height, metres. Orthometric heights carry their geoid model
in properties. A 409 means there are no located tags. The default tagged GLB omits object Earth
coordinates. The Place export job accepts `payload.includeGeoPose: true` and includes fused Things
only where all contributing scans are located. Stale placements, mirrors and arbitrary scale cannot
provide an object fix. A placement uncertainty describes the anchor and placement, without measuring
object detection error.

See the [browser test](../../tests/mock-spatial-editor.spec.ts), [export tests](../../tests/unit/server/world_export.test.ts)
and [HTTP replay](../../tests/unit/server/scan_tags.test.ts).

## Try a second capture without a GPU

On the Scan server, create the CPU environment and start the normal server with the variable set.

```sh
uv venv --python 3.12 .runtime/vps-cpu
uv pip install --python .runtime/vps-cpu/bin/python -r scripts/requirements-vps-cpu.txt
export VPS_RGBD_PYTHON="$PWD/.runtime/vps-cpu/bin/python"
```

The reference scan needs its session, registered depth, calibrated JPEGs and poses in metres in
one uninterrupted tracking epoch. Choose two or three distinct upright JPEGs from a **different**
visit with matching per-image pinhole calibration, timestamps in milliseconds and camera poses.
The [query helper](../../scripts/vps-query.mjs) reads a local Scan session directory and sends
only the selected fields to its output pipe. Set `SCAN_URL`, `WORLD`, `SCAN_ID`, `VISIT`
and the world owner credential privately. With account sign-in enabled also supply the normal
session credential, using the world's existing member-token mechanism.

```sh
node scripts/vps-query.mjs "$VISIT" kf-00001.jpg kf-00002.jpg |
  curl --fail-with-body --silent --show-error -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $OWNER_TOKEN" --data-binary @- \
    "$SCAN_URL/worlds/$WORLD/scans/$SCAN_ID/localize"
```

This example uses a world owner bearer on an install without separate account sign-in. Use a trusted
local or HTTPS server. The route checks owner access even on open installs. The CPU worker accepts one
query at a time with a 60 second limit. Use it for an occasional fix where views overlap. It
doesn't track every camera frame.

The [solver](../../scripts/vps_rgbd.py) builds depth-backed RootSIFT features from up to 32
keyframes chosen for varied camera positions and directions. For each query image it picks up to
16 views that cover complementary parts of an 8 × 8 image grid. It then fits and refines a pose
with RANSAC PnP. This adapts a [KV-SLAM](https://booksource1.github.io/kv-slam/) coverage idea
to classical matching. It doesn't run KV-SLAM or store transformer states.

The [adapter](../../server/vps/rgbd.ts) checks device motion separately, including first-to-last
motion on three-frame requests. A strong single-view solve more than 0.25 m or 5° from the
combined pose vetoes the fix as `ambiguous`. A successful response reports `provenance.views`
for the feature pool, `referenceReused` and per-frame `selectedViews` and `corroboratingViews`.
Zero corroborating views means only the pooled solve met the quality threshold.

Only one scan's reference features and fingerprints stay in worker memory between requests.
The worker checks keyframe records and the selected RGB and depth file hashes before and after
each query. It drops the cache on a scope change, session removal, failure or 60 seconds of
inactivity. It receives only images and intrinsics from the query and writes no query files.
See [selection and content checks](../../tests/unit/python/test_vps_rgbd.py),
[revisit and cache tests](../../tests/unit/server/vps_rgbd.test.ts) and
[owner HTTP tests](../../tests/unit/server/scan_tags.test.ts).

## Use a private OpenVPS map

Set `VPS_LOCALIZE=1` and `VPS_WORKER_URL` to the base URL of the [pinned, patched worker](../../subsystems/vps-worker/README.md).
Keep this unauthenticated worker on a network accessible only to the server. The reference
[OpenVPS stack](https://github.com/OpenArCloud/openvps) requires NVIDIA hardware. Review the
[feature and retrieval weights](../adr/0018-place-network-and-visual-localization.md) before any shared deployment.
The server rejects the stub. There must already be an active revision with a map-to-Place similarity
fit for the current frame. The query route does not build, fit or activate maps automatically.
See the [pilot and preflight](openvps.md).

```sh
VPS_PROJECT_ID="$PLACE_ID" node scripts/vps-query.mjs "$VISIT" kf-00001.jpg kf-00002.jpg |
  curl --fail-with-body --silent --show-error -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $SCANNER_TOKEN" --data-binary @- "$SCAN_URL/api/vps/localize"
```

Only active scanner bearer keys are accepted. A client can supply comma-separated keys and
`placeHint` IDs or a `coarse` position instead of `projectId`. At most three authorized maps
are queried. A competing map reaching 80% of the best minimum inlier count forces a refusal.
Scan checks the worker pin, response frame ID, CV convention, active revision and scanner access.
It derives a camera GeoPose from the current matching Place georeference only with ellipsoid height.
The worker's top-level GeoPose is ignored. See [HTTP tests with a simulated worker](../../tests/unit/server/vps_map_routes.test.ts).

## Consume a fix

The [request types](../../server/vps/position.ts) specify 2–3 frames, at least 200 ms apart and
within ten seconds, one tracking epoch, no EXIF, maximum eight megapixels per image. Each device pose
maps camera to tracking coordinates in metres, with +X right, +Y up, −Z forward and an XYZW quaternion.
The pilot requires 50 inliers per query image, RMS reprojection error at most 4 px and consecutive
motions agreeing within 0.25 m and 5°. A success is `outcome === 'accepted'`. Treat refused, failed
or stale queries as no fix. Discard a result if tracking reset after sending the request.

- CPU returns the latest camera `pose` and column-major `trackingToScan`. A located scan also
  supplies `trackingToScene` and camera `earthPosition`.
- OpenVPS returns `poses[0].pose`, `trackingToPlace` and, when available, `geopose`.
  The covariance is a bound from the held-out fit and motion disagreement when available.
- For a newly observed point multiply its tracking coordinates by the returned transform once.
  To render a saved tag on a device, multiply the matching scan or Place position by the inverse
  transform. Match the scan ID or Place frame generation first. A georeferenced Place has a
  separate rotation into the display scene. See the [coordinate tests](../../tests/unit/server/vps_position.test.ts).

## Cross-check with a registered printed marker

A client with an independently measured marker pose can add
[`markerCheck`](../../src/world/marker-check.ts) to either request. Include the same `epoch`,
the last marker `timestampMs` on the camera clock, the full
[`evidence`](../../src/world/fiducial-evidence.ts) and a rigid column-major transform in metres.

- For a located CPU scan, supply `frame: 'scene'`, `scanId`, `georefVersion` and `trackingToScene`.
- For OpenVPS, supply `frame: 'place'`, `projectId`, `frameId`, `revisionId` and `trackingToPlace`.

This optional check can only veto a fix. The server applies the capture session's verification
thresholds, requires a metric runtime, a matching expected tag and at least 0.3 m of scale
baseline. It refuses mismatched frames or epochs and observations more than 10 seconds from the
last camera image. At that camera position a difference above 0.25 m or 5° refuses the fix.
On success `provenance.markerCheck` reports `distanceM` and `angleDeg`. The client supplies the
expected marker identity, measurement and registration. The server does not authenticate the
printed sheet, run a detector or establish the registration. See
[marker checks](../../tests/unit/server/vps_rgbd.test.ts),
[OpenVPS HTTP tests](../../tests/unit/server/vps_map_routes.test.ts) and
[capture session tests](../../tests/unit/node/fiducial_tag_session.test.ts).

## Reproduce the CPU check

Set `ARCHIVE` to the [TUM Freiburg 1 Desk archive](scan-tags.md#real-scan-test) and export
`VPS_RGBD_PYTHON` pointing to a Python 3.11+ interpreter with
[the CPU dependencies](../../scripts/requirements-vps-cpu.txt). The
[fixture preparer](../../scripts/eval-grounded-sam2.py) writes the reference times, depth,
poses and point cloud without downloading or running a detector. The generated query file
contains images. Keep the replay directory private.

```sh
SCAN_TAG_TEST_DIR=$(mktemp -d) || exit 1
export SCAN_TAG_TEST_DIR
export VPS_RGBD_CASES="$SCAN_TAG_TEST_DIR/desk-cases.json"
"$VPS_RGBD_PYTHON" scripts/eval-grounded-sam2.py "$ARCHIVE" "$SCAN_TAG_TEST_DIR" --prepare-tags
"$VPS_RGBD_PYTHON" scripts/eval-vps-rgbd.py "$ARCHIVE" "$SCAN_TAG_TEST_DIR/timing.json" "$VPS_RGBD_CASES"
node --test --test-name-pattern='RGB-D localization' tests/unit/server/scan_tags.test.ts
"$VPS_RGBD_PYTHON" tests/unit/python/test_vps_rgbd.py
node --test tests/unit/server/vps_rgbd.test.ts
```

To replay the scene graph, set `VPS_RGBD_MASKS` to `masks.json` from the
[scan tag queue test](scan-tags.md#real-scan-test) and keep `masks.json.keyframes.jsonl`
beside it. The queue stamps each upload with its receipt time. [The replay test](../../tests/unit/server/scan_tags.test.ts)
checks the original record, photo and depth digests. Regenerate older queue results missing the
paired log. Direct worker results can use the original fixture log if their digests match.
Set `SCENE_GRAPH_REPLAY=1` and `SCAN_TAG_RESULTS` to a fresh output directory.
The test copies the evidence with temporary scan and session
IDs and sets an **invented** map anchor at 1° N, 1° E for GLB/GeoJSON agreement. Reference and
query images are disjoint but come from one walk. Ground truth supplies reference poses, simulated
device motion and error scoring. A production pilot still needs independent visits, realistic tracking
drift, wrong-room trials, surveyed control points and a physical client.
