# One phone walk through several rooms

Choose **More ways to scan → Whole home**. For a private walk, use Scan in standalone mode or on the static site. If you want to choose each photo, turn off Auto photos before starting and use the shutter. The [offline browser test](../../tests/mock-room-checkpoint.spec.ts) uses that path and keeps the network disconnected during capture and export.

## Walk the rooms

1. Follow the [floor, ceiling and return prompts](live-capture-guidance.md). Face a fixed corner or the edge of a cabinet. If you can move safely, shift sideways and keep the edge in view.
2. Check **Last photo**. Each square describes a region of the picture, ordered from the upper left. An amber **!** flags a dark, washed-out or low-detail area. Try diffuse light or include an edge. A blue dot marks detail. A green check suggests overlap with the preceding usable view. A blank wall may stay amber even when sharply focused. These [image checks](../../tests/unit/node/home_capture.test.ts) need no depth sensor. They cannot prove that a surface has been reconstructed or a photo retained.
3. Keep both doorposts visible as you cross an open doorway. With metric tracking, measured floor and a clear crossing, a [checkpoint](../../tests/unit/node/home_capture.test.ts) starts a new pass and resets the room prompts. If the number does not advance, tap the floor map and **Start next room**. A manual break cannot confirm a connection. Inspect the [room links](home-stitch.md) in the map before finishing.
4. Finish normally. The [walk tests](../../tests/unit/node/live_revisit.test.ts) cover the shared camera coach, including held and lost tracking. Physical devices can supply different tracking and camera information.

## Keep a private copy

In the map, tap **Export private room photos** and review the count before confirming. After a restart, look for the same action under the saved session in History. Only eligible retained photos appear. Low-quality frames can be dropped, untracked shots have no checkpoint, and the normal storage budget still applies. Export before clearing the session. The [storage and export tests](../../tests/unit/node/home_capture.test.ts) cover ordering, restarts, interrupted access, deletion, size limits and isolation from account-bound photos.

The ZIP contains private JPEGs and local camera positions. Save it in a private folder. In the phone app, choose a local destination on each share sheet. Long walks can produce several numbered ZIPs. The [platform file helper](../../src/shared/save-file.ts) imposes a size limit on each phone export. Keep each ZIP in its own directory when unzipping.

Each `walk-N/room-N-epoch-N` folder represents one capture segment in one tracking frame. The [archive test](../../tests/unit/node/home_capture.test.ts) checks the split. The adjacent `poses.json` lists JPEG paths, camera timestamps, positions and quaternion rotations in x, y, z, w order. Camera time is a device clock. Its units vary by runtime. Check the scale mode before interpreting distances. A lens can include only the field of view. No dense depth grid or corrected room transform is implied.

To build a model, follow the [video room setup](video-room.md) and give `--frames` a single `part-N` folder of ordered JPEGs. Review [held-out views](dense-room.md) before editing. Never concatenate unrelated tracking epochs. Recovering photographs after a restart does not restore the previous live coordinate frame.

## Device check

Repeat a kitchen-to-hall walk with the network off. Review the last photo under side lighting, move laterally and check the doorway. Repeat with a blocked doorway, tracking interrupted, and a phone with no measured planes. Reopen the scan, verify each retained file opens, and compare the two room folders against the camera order. Confirm the share sheet can be cancelled. Keep the photos and measurements private.

## Continue a private walk

On the same device and browser, reload Scan and choose **Review saved rooms**. If needed, tap **Load to continue**, then **Continue in room …**. History shows each camera run and tracking epoch separately, with the doorway sketch from the last retained tracked photo in that epoch when available. Take a photo after checking each connection. The next number follows the highest retained whole-home photo checkpoint.

The [restart test](../../tests/mock-room-checkpoint.spec.ts) checks that the previous photos and poses survive byte for byte and that the next room exports in its own walk folder. A fresh camera origin is unaligned. The [history tests](../../tests/unit/node/home_history.test.ts) keep these tracks separate even when their epoch numbers match. There is no automatic upload or cross-run alignment. Clearing local storage removes the history.

## What stays private

Scan encrypts new standalone **Whole home** photos, camera poses and checkpoint details together in the browser database. Each row keeps its session, run and capture identifiers visible. The [storage tests](../../tests/unit/node/home_vault.test.ts) check that the browser can reopen the photo with the same nonextractable key, that moving it between records fails, and that signing in hides local checkpoints. If the browser cannot store the key, keep Scan open and export the retained photos before closing the tab.

This protection applies to the local photo records. Older photos, ordinary scans, separate session summaries and downloaded ZIPs may remain unencrypted. The browser stores the key with the encrypted record. A person using your unlocked browser profile or code running on the same site can still access the photos. Use a separate browser profile on a shared device.
