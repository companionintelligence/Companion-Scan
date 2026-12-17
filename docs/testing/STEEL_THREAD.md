# Synthetic Scan round trip

Run the following from the repository root with Node 26. Use a fresh local Scan service with mock inference, temporary data directories, and no accounts. Each run writes test Places, sessions, keyframes, scans and label edits. The harness requires a loopback origin and refuses redirects. It leaves test data in the disposable service for inspection.

```sh
node --test tests/unit/node/steel_thread_*.test.ts
node scripts/steel-thread.mjs --server http://127.0.0.1:19100 --noise none --seeds 1,2
node scripts/steel-thread.mjs --server http://127.0.0.1:19100 --noise medium --seeds 1,2
node scripts/steel-thread.mjs --server http://127.0.0.1:19100 --noise high --seeds 1,2
```

Each seed covers a rectangular living room, an L-shaped office and a narrow bedroom. Check the per-room steps, object scores, paired identities and calibration fields of the JSON report. The default output is under `test-data/steel-thread/`. Choose an explicit filename with `--out`.

The no-noise control requires perfect detection F1 at both overlap thresholds and perfect identity precision and recall for paired sightings. Each synthetic sighting has an oriented box. The reference keeps its measured yaw and all three extents independently of the server response. The server can fall back to axis-aligned facts for older scans. See [scoring tests](../../tests/unit/node/steel_thread_scoring.test.ts) for the rotation-loss control.

Noisy runs check completion and report the resulting quality. Passing those steps alone makes no guarantee about accuracy. [The flow](../../scripts/steel-thread.mjs) uses two synthetic GLB uploads per room, waits for server jobs and reads back the editor's changes over HTTP. It does not exercise hardware, real camera images, visual reconstruction, floor measurements, authentication or the browser UI. See the [contract tests](../../tests/unit/node/steel_thread_contract.test.ts), [upload tests](../../tests/unit/node/steel_thread_upload.test.ts) and [argument and polling tests](../../tests/unit/node/steel_thread_flow.test.ts).
