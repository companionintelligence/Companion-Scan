# Change and release evidence

Link the commit, target, and check or artifact in the PR. Use synthetic,
consented, or scrubbed captures for evidence shared with reviewers.

| Change | Evidence |
| --- | --- |
| Server or pipeline | Link [server CI](../.github/workflows/server-ci.yml) or the relevant [subsystem tests](../.github/workflows/subsystem-tests.yml). Record the input fixture and the expected output. |
| Mobile capture | Link the [mobile build](../.github/workflows/mobile-build.yml) and identify the variant. Record JVM unit tests, instrumented-test compilation, simulator checks, and physical capture results independently. |
| Headset capture | Link the [Quest build](../.github/workflows/quest-build.yml). Record the authorized headset, exact build, capture mode and output when physically verified. |

## Record a candidate run

Keep a separate record per device, app variant and server revision. Use **passed**, **failed**, **blocked** or **not run** for each check. Include the observed result and a redacted evidence reference. A simulator pass or a successful install covers only that step.

| Field | Record |
| --- | --- |
| Build | Client and server commit, package or bundle ID, version, build number, signature status, artifact digest, channel |
| Runtime | Hardware model and OS, browser or app, selected provider, permissions, actual camera frames, tracking, fallback or preview |
| Capture | [Start and save](testing/SCAN_CONTROLS.md), destination, queued or uploaded frames, floor mark and plane receipts, editor readback |
| Ask | [Exact question](testing/ASK_SPATIAL_REHEARSAL.md), selected scope, local or connected reply, evidence, count and flag checks, speech availability |
| Repeated load | Device count, staggered or concurrent starts, run length, actual frame and request counts, response times, failed or delayed requests, queue drain, duplicate or missing scans |
| Recovery | Result after interruption, reconnect and reopen. Verify pending work stayed with its original account. [Retry cases](../tests/unit/node/wp-held-uploads.test.ts) |

To exercise storage first, run `node scripts/bench-capture-save.mjs 4 60` from the root with Node 26 and dependencies installed. The [loopback benchmark](../scripts/bench-capture-save.mjs) sends a synthetic JPEG 60 times per client and uploads empty binary glTF models with four clients. It measures the save path only. Record [device load](release/device-load.md) and model throughput separately.

Use a non-sensitive test Place for repeated runs. Start with a single-device baseline. Repeat the same walk and question set under the intended load. Capture first and subsequent response times separately. Review each device’s saved result before reporting aggregate throughput. Keep raw recordings, addresses, pairing codes and identifiers private. [Field test](testing/HOUSE_VALIDATION.md) · [Acceptance criteria](roadmap.md#release-gates)

## Distribution

Record build, signing, upload, tester access, submission, approval and public availability separately for each channel. Missing evidence leaves that step unconfirmed.

For release changes, include artifact digest, signing status, target, approval,
and the previous known-good build. The [target guides](targets/README.md)
describe target-specific checks.
