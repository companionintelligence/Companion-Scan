# Capture and save under load

Run this before a hardware session to distinguish a server storage problem from a tracking or transport problem. Keep evidence for physical hardware, browser emulation and local HTTP load in separate columns.

## Exercise a disposable server

Use the repository Node version and install the locked root dependencies. From the repository root run the [capture benchmark](../../scripts/bench-capture-save.mjs).

```sh
node scripts/bench-capture-save.mjs 4 60
```

The arguments select concurrent clients (1–12) and frames per client (1–100). Start with one client, then repeat at 4, 8 and 12. Save each JSON result alongside the commit, machine, concurrent jobs and time. Run more than once before comparing machines. The harness accepts no remote endpoint. It uses a [temporary local server](../../tests/unit/server/server_core_harness.ts), synthetic JPEGs and an [empty glTF scene](../../tests/unit/server/georef_server_support.ts). A successful walk requires every frame index in order, a unique saved scan, a stable filename when the same upload is retried, and a successful finalize response. Check failedWalks, verifiedScans, verifiedFramesPerSecond and per-stage p95ms. Retry and finalize have one sample each per client.

This isolates HTTP and storage on one machine. It cannot measure tracking, model throughput, reconstruction accuracy, battery life or network performance. Compare with the [save and retry tests](../../tests/unit/server/scan_upload_restart.test.ts) and [on-save processing tests](../../tests/unit/server/masks_on_save.test.ts) when investigating missing work.

## Run the same route on hardware

Use a private test account, a space cleared for capture and a separate reviewer account. Record the app version, server revision, headset browser or native runtime, connection and available sensors. Verify the installed signing identity before updating. Keep existing walks and queued uploads. Stop if the app is busy, the signature differs or the device reports thermal problems.

1. Start with one device. Open [the scan controls](../testing/SCAN_CONTROLS.md), verify the destination and account, then capture one room. Mark a fixed floor point and direction when supported. Record two independent wall lengths and a diagonal.
2. Repeat with a second device using the same marks in the same order. Check floor, walls, ceiling, a close object and an occluded object. Check that the wrist Start button triggers once and the counter advances on Quest. If a browser supplies poses without images, record a preview result and skip photo and reconstruction claims.
3. Ask which objects are visible. Select a cited object, look elsewhere and ask what changed. Test interruption and resume if voice is available. Record whether highlighting matches the selected object. Confirm the client and server support the same [live evidence fields](../../tests/unit/node/scene_client.test.ts). Run the [immersive browser checks](../../tests/mock-webxr-conversation.spec.ts) separately.
4. Save, wait for the queue to drain and reopen the room in the editor. Check the persisted mark, direction, plane counts, camera path, tags and geometry against the two measured walls and diagonal. Record absolute error and the offset between independent marks. Keep separate scans if alignment is unverified.
5. Repeat overlapping walks with one more supported device at a time. Separate start delay, capture stalls, queue depth, time from Finish to saved room, time to model and time to editor display. Check the [review workflow](../product/SCAN_A_ROOM.md) on desktop while another upload runs. Record crashes, background interruptions and tracking resets. Exercise reconnect on a disposable walk before trying a longer session.

| Device | Build and runtime | Duration | Frames sent / saved | Peak queue | Save delay | Plane and tag errors | Model available | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| One row per run | | | | | | | | |

Do not put scene photos, account identifiers, pairing links, access tokens or device serials into the public report.

## Test a tracking interruption separately

Start a disposable phone walk with photos enabled. Set the two floor spots, record a short clear view and note the photo count. If the app reports a shift, choose **Save this part**. Record whether the first part saved and the next part opened. Do not count every new server session as another press of Start. Use the [tracking flow tests](../../tests/unit/node/wp-09b-reanchor-flow.test.ts) for a reproducible interruption.

| Check | What to record |
| --- | --- |
| Earlier segment | Compare stored photo records and camera poses with the floor’s tracking interval. Flag a floor that came entirely from a later interval. Preserve the photos for review. |
| After tracking returns | Find the measured floor again. Place both marks in the original order and finish. Check the saved room and generated plan in [Capture status](../paired-room.md). A tag can survive without a valid direction. |
| Repeated save | Compare finalized sessions, linked models and photo indices separately. A repeated response is not proof of a duplicate room. Keep any photos without a model visible in the report. |
| Other device | Check the heading, wall agreement and measured distances before combining. Multiple floor regions and partial walls need a visual check even if the point was stored. |

Count photo upload, detection, Ask, room save and finalization responses separately. Report errors, median, p95 and maximum time by route. Separate fast preview requests when the client can identify them. Compare the same short route with an empty job queue and with masking or splat training in progress. Sample memory and storage waits alongside GPU use. A successful upload can coincide with a failed detection or long delays before Finish. Verify processed results in the editor, including whether the proposed objects are distinct.
