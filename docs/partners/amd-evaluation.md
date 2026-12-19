# Companion Scan on an AMD system

**Proposed evaluation for CES 2027** · No AMD results have been collected for this protocol.

How soon can someone open a useful room after a walk, and what does a faster preview leave out? Pick one AMD system, an engineering contact and a reference configuration. Agree on the minimum useful output and a quality budget before collecting timings.

## Three-minute demonstration

1. **Capture.** Follow [Scan a room](../product/SCAN_A_ROOM.md). Show the phone coverage map and the Quest wrist controls. State which frames are fixtures. Explain how two floor marks identify an origin and a direction. Check the saved marks before comparing walks.
2. **Inspect.** In the synthetic studio, select the work table. Find it on the floor plan, then inspect the point cloud from behind the table. Ask which camera saw the far side. The reference scene has authored labels. A depth-only result must not inherit them.
3. **Decide.** Pick one stage to profile. Start with local object suggestions or a geometry preview. Keep model training and interactive viewing as separate runs. Decide who will supply the device, driver, model weights and approved test scene.

The synthetic example demonstrates calibrated projection and inspection. It provides no measurement of live camera tracking, recognition accuracy, headset frame rate or AMD acceleration. A generated surface must remain distinguishable from camera evidence.

## Trial design

- Freeze one approved input manifest. Hash the source, record units and poses, split by viewpoint and reserve the same unseen views for both systems. Exclude reference geometry and held-out images from model inputs. Use an independent measured distance to check scale.
- Record the OS, CPU, GPU or NPU, driver, framework, model revision, memory limits, precision and power mode. Verify the execution device for **each** stage with a trace. Keep CPU fallback and unconfirmed runs out of accelerator timings. Count them separately.
- Run the same work on the reference path and the candidate. Alternate order, use a fresh process for each cold run, warm up before steady-state runs and keep retries. Aim for five cold runs and thirty measured warm runs per configuration. Report sample counts alongside the median and nearest-rank p95. Treat small-sample tails as exploratory.
- Start the end-to-end clock at acceptance of the last required input. Stop the preview clock when a person can orbit the result. Stop the full clock after the exported model reopens. Use a monotonic clock on the same host for those intervals. Do not sum overlapping decode, queue, transfer, compute and validation durations.
- Compare the same camera poses and valid pixel masks. Report absolute depth error in metres, the fraction of reference area with no supported reconstruction, and scale error on the measured span. For detection, count correct, false and missed tags against a fixed inventory. Keep unsupported areas visible. Discarding every hard pixel can improve a mean error while making a room less useful.
- Save the input and output hashes, trace, sample count, timings, peak memory, fixed views and failure reasons. Include energy only when the measurement boundaries and units are known. Check that the room reopens with its scale and tags intact. Agree on next steps using quality and speed together.

## Model interface

Give an approved model only the requested evidence, with source frame IDs, calibration, coordinate frame and units. Require the result to identify the source revision, model version, inferred regions and confidence or abstention. Review it as a separate layer. Reject stale revisions, mismatched transforms and unapproved uploads. A World Labs Atlas adapter is a proposal. A hosted experiment needs separate permission, provider access and a retention agreement.

## Reproduce the product checks

Use the [scanner test guide](../testing/SCAN_CONTROLS.md) for the UI. From the repository root, run the following with the test dependencies installed.

```sh
node --test tests/unit/server/scan_manifest_calibration.test.ts tests/unit/server/pipeline_splat_glb.test.ts tests/unit/server/editor_splat_alignment.test.ts
```

These [calibration](../../tests/unit/server/scan_manifest_calibration.test.ts), [splat container](../../tests/unit/server/pipeline_splat_glb.test.ts) and [alignment](../../tests/unit/server/editor_splat_alignment.test.ts) checks cover data contracts. Use the [room viewer tests](../../tests/mock-explore-room-model.spec.ts) to exercise the display separately. None of these checks establishes hardware speed.
