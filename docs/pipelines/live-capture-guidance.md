# Capture a return pass

For several rooms, see [Whole home](whole-home-capture.md) and the [offline capture test](../../tests/mock-room-checkpoint.spec.ts).

Open **Scan a room** and start a walk. Follow the floor and ceiling prompts. Then keep a corner or other fixed feature in view as you move between surfaces. If the path is clear, revisit the same corner near the end of the loop. Stop and face your starting view before finishing.

## What the prompts mean

- **Turn slowly** suggests a direction where the camera has yet to pause. With automatic photos off, a fresh native or WebXR metric pose can guide this turn. A heading says nothing about image quality, successful saving or wall completeness. See the [pose-only tests](../../tests/unit/node/live_revisit.test.ts).
- **Step sideways** asks for another view of a nearby wall, table, counter, shelf or desk. The [surface tests](../../tests/unit/node/live_revisit.test.ts) exercise the latest acknowledged photo, mapped surface, native depth when available, openings and obstructions. A [standalone walk](../../tests/mock-room-checkpoint.spec.ts) can use retained local photos when calibrated poses and surfaces are available. Connected walks use acknowledged photos.
- **Pause here** gives the camera time to collect another angle. Seeing the prompt does not confirm a photograph. The [same tests](../../tests/unit/node/live_revisit.test.ts) check multiple small steps, receipt order, a second accepted angle and a return between two existing angles.
- **Revisit your starting spot** can appear once you have held four level headings and moved at least 1.5 m from the starting spot on a continuous metric walk. Near the start, match your original heading and height. The prompt retires after a steady return. The [room-loop tests](../../tests/unit/node/live_revisit.test.ts) check these conditions and resets. A return alone cannot verify alignment between visits.

## When guidance pauses

Tracking loss, unavailable images, other capture warnings and deliberate sweeps take priority. A new room, tracking epoch, pause or long sample gap clears the route. These suggestions never prevent finishing. The [camera priority tests](../../tests/unit/node/live_revisit.test.ts) and [browser test](../../tests/mock-live-revisit.spec.ts) exercise both the phone coach and the text consumed by the immersive walk panel.

If moving would be unsafe, stay where you are or finish the scan. Try another pass later. For a second visit, keep the same fixed features visible, including the corner between the sink and range in a kitchen. Check the [alignment report](visit-alignment.md) before comparing the resulting models.

## Verify a build

Run the [unit tests](../../tests/unit/node/live_revisit.test.ts) with `node tests/unit/node/live_revisit.test.ts`. With the development server running, use `npx playwright test --project=chromium-mock tests/mock-live-revisit.spec.ts`. The browser test supplies synthetic poses. For physical testing, repeat a real loop, pause tracking and confirm that no obsolete movement request persists.

## Check the angles during a private Whole home walk

On a standalone phone or the static site, face a cabinet edge or door frame near the middle of the area you want to view in VR. Start level. If clear, take a small step sideways, keeping that edge visible. Move along the counter and include both corners. Overlap this pass with higher and lower angles that include the ceiling line and the floor beside the cabinets. Keep the same lens and orientation. The [camera coach tests](../../tests/unit/node/room_pass.test.ts) and [offline phone test](../../tests/mock-room-checkpoint.spec.ts) cover this local guide.

Open the floor map to compare **retained** photos with the **30 views** goal. Some retained photos have too little detail, are still being checked or repeat a view. The live count uses only the current camera run, room and tracking epoch. It can go down as older photos leave local storage. A new room starts its own estimate. The grid tracks directions near the first clear, near-level view. Each square represents part of a 90° field. A dash means no repeated detail, a dot means partial support, and a check means at least 90% of its sampled directions crossed detailed parts of two photos. Look for missing squares first. [Angle and eviction tests](../../tests/unit/node/room_pass.test.ts)

Once the guide finds enough candidate views, overlapping detail from a side step and enough framing in all nine squares, it asks for **10 return photos**. Revisit the same edges from slightly different positions. Extra retained photos shift which ten will be tested. A gap in that last group can restart the count. Pause photos to review the map. You can always finish earlier. Poor texture or missing camera information can leave gaps in the guide. [Return and tracking tests](../../tests/unit/node/room_pass.test.ts)

The live estimate cannot certify depth, visibility, sharpness or reconstruction quality. The [private trainer](trained-phone-room.md) solves the cameras again, selects its own training images, checks a wider view around the middle camera and tests the actual model against the last ten photos. A full live grid can still lead to a request for another pass. [Training checks](../../scripts/video_room/test_train_splat.py)
