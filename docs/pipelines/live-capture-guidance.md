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
