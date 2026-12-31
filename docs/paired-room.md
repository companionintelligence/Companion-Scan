# Scan the same room twice

For illustrated phone, Quest and browser controls, see [Scan a room](product/SCAN_A_ROOM.md). Use the [capture checklist](testing/SCAN_CONTROLS.md#verify-the-saved-room) to verify both saves before combining.

Sign in to the **same account and server** on both devices. On the phone, open
**Settings → Check capture setup** to check the server, Place and available
processing. Make sure both devices can see the same two floor spots. Use a
distinctive corner for A and another spot about two metres away for B.

1. On the phone open **More ways to scan** beside **Scan a room**, then choose
   **Start or join a room → Start room**. Select the
   Place and room, or give the walk a short name. Choose **Get room code**.
2. In Quest Settings choose **Join room**. Enter the eight digits before the
   ten-minute timer ends. Check the destination. One code selects one walk.
   It cannot sign anyone in or grant access to a different account. A server
   restart, reference change or deleted room means you need a new code.
3. On Quest choose **Enable camera** and **Allow room** if prompted.
   With permission and tracking, the [idle scanner reads the saved Quest room](../meta/app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt)
   automatically. If needed, complete **Space Setup**. Check the outline. Choose
   **Start scan**, verify the destination, then choose **Start + room**. Mesh sharing
   requires a separate choice. **Photos only** skips the plan and floor marks.
4. Mark A then B in the same order on each device. On Quest choose **Sync point**.
   Point with your free hand. Wait for **Ready**, [pinch thumb to index finger](../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPinchTest.kt)
   and release fully. Repeat on the same floor at least 60 cm away. A or the
   trigger also places a mark. Check **Sync point set** and both map numbers.
   Take in the floor, two adjoining walls and ceiling.
   - On Quest, **Stop & save** [pauses new photos](../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureGatesTest.kt)
     if the pair is incomplete. Choose **Resume to mark floor** to start or
     **Resume to mark 2** to keep mark 1 and finish. **Resume scan** continues
     the walk. **Save without sync**
     keeps this walk separate. [Stop options](../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
   - On the phone Finish screen choose **Mark two floor spots** if needed.
     Check for **Sync point ready** and choose **Save with sync point**.
5. In the signed-in browser open **Capture status** at `/capture/console`.
   Check each saved point and direction and its floor plan. The photo count
   alone cannot verify a match. If a point was rejected, check tracking and
   repeat the two spots in a new pass. The room code only selects a destination.
6. In the editor choose **Review scan → Compare walks**. Compare paths,
   arrows and wall agreement before overlaying. A combined GLB is a new
   export. Keep both originals for edits and follow-up work. A comparison
   bookmark lasts for the browser tab and is checked again when you reopen it.

### If the phone says tracking shifted

**Save this part** keeps the earlier part and begins a new one. Hold the
phone steady until the floor is visible again. Mark A and B again in the
same order. A tag named **Sync point** on the earlier part may still be
visible even when the direction is no longer valid. Use the part whose
saved room and floor plan both confirm the mark. Leave the others separate.

The [interruption checklist](release/device-load.md#test-a-tracking-interruption-separately)
covers photo counts and how to check the saved parts.

See the [phone tests](../tests/unit/node/shared_room.test.ts),
[Quest room tests](../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/RoomJoinTest.kt),
[Finish tests](../tests/unit/node/footprint_finish.test.ts) and
[editor scenarios](../tests/mock-editor-paired-walks.spec.ts).

## Inspect a delayed save

Use `GET /api/scan/v1` for same-origin links and protocol versions, then
`/api/scan/v1/openapi.json` for the capture endpoints. Discovery is public.
Use the normal browser session or the device bearer token on the configured
server. MCP, when advertised, uses its own Place credential.

The capture console lists the signed-in account’s 30 most recent walks.
`GET /capture/receipts/{id}` checks the session and linked scan ownership,
reads the saved geometry and compares the direction to the saved plan.
A measured tracking segment is reported only when the structural planes agree.
The server owner also sees worker configuration, usage and recent timings.
These measurements cover up to 256 attempts per stage since startup. They
cannot establish whether an idle worker is currently reachable.

For a failed stage use **Retry** on that stage. The server checks edit access
and reuses the stored input. A concurrent retry or a newer attempt blocks a
second run. Retry does not synthesize a missing point or reinstate deleted
photos. See the [signed-in server tests](../tests/unit/server/capture_rooms.test.ts)
and [tracking tests](../tests/unit/server/phone_sync.test.ts).

## Switch servers or accounts

Finish sending a walk before switching. The phone and web scan outbox bind
a room model to the original server and verified account at walk start. The
outbox checks them again before sending the GLB or creating its room. A signed-in
server checks the account again on receipt. Redirects are refused.

In **Scans on this phone**, a waiting model can resume after you return to its
original server and account. An older local model with no verified destination
stays on the device. Changing accounts will not assign it a new destination.
Keep that local copy. These checks cover the model outbox and its room update.
Streaming keyframes use their own session and upload path.

See the [account switch tests](../tests/unit/node/scan_destination.test.ts),
[queued upload tests](../tests/unit/node/scan_outbox.test.ts) and
[write precondition tests](../tests/unit/server/scan_destination.test.ts).
