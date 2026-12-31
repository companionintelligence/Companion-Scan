# Private reconstruction, splat and mask workers

The Scan server owns each walk, its permissions, the job queue and the published model. A private worker can run one SIFT COLMAP solve, Brush fit or [mask batch](#pool-object-masks) at a time. [Hub recognition](HUB_POOL.md) handles object labels separately. Enabling a Hub link alone grants no worker access.

## What changes for the scanner

With Quest enrichment enabled, Save registers the walk and queues recognition. Native boxes remain on the headset. The server adds image-space detections to the saved session and scan. It keeps the original keyframe log. Enrichment begins at Save on clients that first declare Quest at finalization. The setting for automatic training below also requires enrichment, a new eligible session, a first registered Quest Save, and a ready solve that produced a new GLB. A retry cannot queue a second train. Existing captures can still request training explicitly.

The server also builds a finished phone walk with eight photos or more by itself, five minutes after the last scanning: its 3D model on this machine, then its splat, which is trained on a worker when one is free. So the walk's photos go to the workers without anyone asking for that training. `SCAN_BUILD_AFTER_MIN=0` turns the automatic build off ([auto_build_server.test.ts](../../tests/unit/server/auto_build_server.test.ts)).

The server can schedule up to four independent worlds. Work on a shared world, session, filename or scan stays ordered. Other jobs, including deletes, form exclusive barriers. A single fit runs on one GPU. The server keeps the local binaries installed for capability checks and fallback. If workers are busy, offline or fail authentication, a job can run locally. Local fallback training uses one slot. The auto-train and scheduling rules are exercised by [quest_auto_train.test.ts](../../tests/unit/server/quest_auto_train.test.ts) and [world_job_parallel.test.ts](../../tests/unit/server/world_job_parallel.test.ts).

## Enroll a worker

Use only hosts approved to see the original photos and geometry. Enabling the compute directory applies to eligible jobs on the entire Scan server, including manually queued jobs on earlier captures and the automatic build of each finished phone walk. The app tells people that their photos go only to the Scan server ([PRIVACY.md](PRIVACY.md), section 3), so tell those who scan here about the workers before you enroll one. COLMAP receives original JPEGs, including any embedded metadata, and numeric lens fields. Brush receives the selected images, a camera dataset and an optional sparse seed. Treat the worker filesystem and OS account as trusted. A separate private directory on each machine holds its own keys and transient files. Session tokens, Hub keys and owner records stay on the coordinator.

1. Install the same COLMAP and Brush versions as the coordinator and verify their CLI and device support. In a private worker directory with mode 0700, place executables or launchers at `bin/colmap` and `bin/brush-cli`. Leave `SCAN_COMPUTE_DIR` unset on workers.
2. Build the standalone runner in a Scan checkout with the locked dependencies installed. Copy the resulting module into the worker directory over an authenticated channel.

```sh
node_modules/.bin/rolldown server/compute/worker.ts -p node -f esm --inline-dynamic-imports -o worker.mjs
```

3. Generate a distinct certificate in each private directory. For the coordinator use `name=coordinator` and `usage=clientAuth`. For a worker use its exact roster name and `usage=serverAuth`. Set the two variables before running this example. Rotate the pair and replace the matching public pin before expiration.

```sh
umask 077
mkdir -p tls
test ! -e tls/peer.key && test ! -e tls/peer.crt &&
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -x509 -days 365 \
  -subj "/CN=${name:?}.scan.internal" -addext "subjectAltName=DNS:$name.scan.internal" \
  -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=${usage:?}" \
  -out tls/peer.crt -keyout tls/peer.key
```

4. Exchange only public certificates using a verified channel. On a worker, save the coordinator certificate as `coordinator.crt`. On the coordinator save each worker certificate as `<name>.crt`. Never transfer private keys. The coordinator reads a private `pool.json` in the same directory as the worker pins. Use the actual Tailscale IPv4 address of each approved peer. Replace this example before use.

```json
[{"name":"worker-a","ip":"100.64.0.1","stages":["colmap","brush"]}]
```

5. Start the worker with its directory as the working directory. Run as an unprivileged user with a private umask. Keep TCP 18761 private to the coordinator. On a Linux AMD host select the hardware Vulkan ICD and verify the adapter before offering Brush. A CPU-only host can list only `colmap`.

```sh
umask 077
SCAN_WORKER_IP="$(tailscale ip -4 | head -1)" node worker.mjs
```

6. Verify `GET /ready` with the coordinator's client certificate, key, worker pin and the TLS name `<name>.scan.internal`. Expect 204 when idle and 503 when unavailable. Verify an unauthenticated client fails the handshake. To retire a worker, create `DRAIN` in its working directory, remove the entry from the coordinator roster, wait for jobs to finish, then stop it. A restart clears interrupted job directories in its private `jobs` folder.

## Configure the coordinator

```sh
SCAN_COMPUTE_DIR=/private/path/to/coordinator
SCAN_COMPUTE_SLOTS=4
SCAN_INFERENCE_CONCURRENCY=6
SCAN_QUEST_ENRICH=1
SCAN_QUEST_ENRICH_MAX_FRAMES=96
SCAN_QUEST_SPLAT_AUTO=1
```

Set the recognition pool independently using [HUB_POOL.md](HUB_POOL.md). Six recognition slots leave two for interactive requests when both engines are ready. Apply environment changes by restarting Scan when idle. To return to local processing, unset the compute directory and slot count. Unset the auto-training and enrichment flags and set `SCAN_BUILD_AFTER_MIN=0` to stop new automatic work. Disable extra Hub routing separately if needed.

## Pool object masks

Keep the coordinator’s local model environments available for fallback. Start with one worker already enrolled with mutual TLS. Only enroll machines approved to see original JPEGs, including embedded metadata. The setting applies to eligible jobs across the server, including earlier captures. See [packet tests](../../tests/unit/server/compute_pool.test.ts) and [evidence checks](../../tests/unit/python/test_fuse_masks.py).

1. Rebuild the worker module and install the four RF-DETR segmentation sizes and EoMT Small with `npm run setup:mask-engine -- <engine>`. Put the verified weights at `.runtime/scan-tags/weights` under the worker directory. Use the matching Scan scripts and Python environment on the worker. The executable `bin/mask-python` must run the local scan-tags interpreter. It may be a symlink or a launcher with runtime library settings.
2. Copy `scripts/{_exit_with_parent,_torch_device,grounded_sam2_worker,grounding_dino_server,mask_geometry,scan_tag_models,yolo_masks}.py` under the worker directory. The shared entry point imports the adapter. Pooled jobs do not need ONNX Runtime or YOLO weights. Set `SCAN_WORKER_MASKS=1` on the worker and optionally pin `SCAN_TAGS_DEVICE` to a verified device such as `rocm` or `cuda`. Restart when idle. Probe `GET /ready` with the coordinator certificate and `X-Scan-Stage: masks`.
3. Add `masks` to the approved worker’s stages in `pool.json`. Leave other workers unchanged. Enable `SCAN_MASK_POOL=1` on the coordinator with strict world authentication active. Unset it and restart to return to local processing. Removing the stage from the roster stops new batches without a restart.
4. In World → Advanced queue → Object masks, choose **Indoor cross-check**. The coordinator runs Grounded SAM 2 while the peer runs RF-DETR Small on the same photos. The peer receives the selected JPEGs, model ID and threshold. Pose records, depth and scan IDs stay on the coordinator. For standalone RF-DETR and EoMT, the peer can process the entire unfiltered batch. Prompts, BioCLIP and wildlife requests stay local.
5. Check the completed job’s `remoteFrames` and device summary. With the pool enabled, zero means all frames ran locally. Remove the stage and repeat to test fallback. The peer timeout is 90 seconds by default and can be shortened with `SCAN_MASK_PEER_TIMEOUT_MS`. A failed or rejected peer result can retry locally within the job deadline. Cancellation stops both branches.

A 16-photo indoor job with sufficient registered depth first tries eight views, then selects further views from unresolved masks and uncovered surfaces. The selector uses up to 128 candidate photos. It falls back to even sampling if geometry is unavailable. The coordinator combines both passes before assigning 3D tags. See [selection tests](../../tests/unit/python/test_indoor_sampling.py) and [multi-view tests](../../tests/unit/python/test_mask_geometry.py).

### Reuse a fixed model on a trusted peer

For consecutive batches, install `scripts/warm_mask_worker.py` alongside the matching
`scan_tag_models.py`, rebuild the runner, and set `SCAN_WORKER_MASK_WARM=1` on that
worker. Leave this unset for a separate Python process per job. Worker eligibility,
photo selection and coordinator validation are unchanged.

The first batch verifies and loads the weights. Subsequent batches with the same engine
reuse the model, applying the requested threshold to fresh photos. The worker deletes each
job directory as usual. This mode shares a Python process across jobs, so use it only where
that is acceptable. Restart the worker after changing weights or scripts.

The model exits after 60 seconds idle or 16 batches, on a different engine or geometry
job, or on cancellation. An unsupported first launch falls back to a single-use process
within the same deadline. To verify reuse, time two consecutive jobs with matching
settings and compare the decoded masks, hashes and model revisions, excluding elapsed
times. Check [worker lifecycle tests](../../tests/unit/server/warm_mask.test.ts).

#### December 21 fixed-model check

Each request used the same 16 public images and RF-DETR Seg Small at 0.30.
The test called the coordinator on the NVIDIA host and used the private
transport to one AMD ROCm worker. Elapsed time includes the worker request,
transfer and coordinator validation. It excludes the scan queue and capture.
All 14 completed requests matched the input hashes and returned the same 65
mask proposals. All proposals retained their review flags.

| Coordinator | Worker | First batch | Repeat times |
| --- | --- | ---: | --- |
| Original | Separate process per request | 10.195 s | 9.408, 6.923 s |
| Original | Warm helper enabled | 7.124 s | 3.671, 5.419, 7.746, 4.775 s |
| Updated | Warm helper enabled | 13.578 s | 4.583, 4.212, 1.998, 2.787, 5.829 s |

With the coordinator fixed, the median over three single-use requests was
9.408 seconds. The median of the four warm requests was 5.097 seconds.
After the coordinator update, the first request was slower than the old
median while the five repeats had a 4.212 second median. Disk load and
transfer times varied. A repeat cannot predict first-use latency.
The [vegetation replay](../pipelines/landmark-recovery.md) uses a separate
prompted model and its timing must be reported independently.

### Run masks on save

After testing the pool with a manual job, set `SCAN_MASK_AUTO=1` on the coordinator and restart it. Enable this only for a server whose users have approved sending their selected photos, including embedded metadata, to the enrolled workers. Removing the setting stops new automatic jobs. The manual queue still works.

For a new signed-in solo walk, enable camera frames, save and open the world's jobs. Look for **Indoor cross-check**. The server queues up to 16 photos when the walk is registered or linked to its uploaded GLB. Finalization returns `maskJobId` without waiting for inference. Read that job in the scan's world for completion, skipped setup or failure, then open the masks for review. A retry of the same save keeps the job ID. To repeat the analysis, queue it manually.

The [save route tests](../../tests/unit/server/masks_on_save.test.ts) cover both save paths and concurrent retries. Sessions opened before enrollment, takes, trailing sessions, missing photos and mismatched owners stay out of the automatic queue. Masking still requires strict authentication and the pool settings above.

## Verify

Run the synthetic benchmark from the checkout with the private coordinator settings and local tools. Each trial uses fresh files and checks the returned geometry. Compare wall time for the same number of successful jobs and check the actual worker names and fallback count. Short training runs test export and scheduling. They cannot establish how good a finished room looks.

```sh
BENCH_TRIALS=4 BENCH_ITERS=2000 node scripts/bench-scan-compute.mjs
node --test tests/unit/server/{compute_pool,quest_auto_train,quest_enrichment,world_job_parallel}.test.ts
```

The [packet and scheduling tests](../../tests/unit/server/compute_pool.test.ts) cover bounded transfers, file paths, cancellation, fallback and roster validation. The [Quest enrichment tests](../../tests/unit/server/quest_enrichment.test.ts) cover owner checks, deletion, restart recovery and preserving native observations.

### Review priority views

A pooled indoor cross-check or fixed-vocabulary mask job reserves at least half its selection budget for coverage. It favors sharp frames with uncommon labels, low scores or directions missing from the sampled walk. Uncommon means infrequent in this capture. A new camera direction alone cannot establish missing geometry. Where registered depth is available, overlapping pairs and measured surface gaps govern the indoor pass. The priority score can prefer one supported partner. It cannot add an unsupported pair.

Open a saved scan in Explore and expand **How views were selected** after processing. The counts may overlap. The pool figure counts frames whose returned evidence the coordinator accepted. A local retry never counts as remote work. Camera poses, local labels and priorities remain with the coordinator. No new inference service or pool permission is enabled.

See [sampling cases](../../tests/unit/node/indoor_sampling.test.ts), [packet checks](../../tests/unit/server/compute_pool.test.ts), [depth selection](../../tests/unit/python/test_indoor_sampling.py) and [Explore tests](../../tests/mock-explore-room-model.spec.ts).
