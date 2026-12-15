# UI flow screenshots

Generated, not hand-curated. Delete a folder and re-run its spec to rebuild it.

| Folder | Spec | Command |
| --- | --- | --- |
| `mobile/` | `tests/mock-ui-mobile.spec.ts` | `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64 npx playwright test --project=chromium-mock mock-ui-mobile --workers=1` |
| `desktop/` | `tests/mock-ui-desktop.spec.ts` | same, with `mock-ui-desktop` |

`--workers=1` is not optional: these specs share server-side session state with
every other `mock-*` spec, and a parallel run interleaves scans.

## What produced these

The phone screens run on the scripted 8th Wall mock (`?mock=xr8`), not on a phone, so the camera's picture is the
mock's coloured blocks. Real phones are in `docs/images/screens/phone/`.

`mock-ui-mobile` makes up what the app would read from a Scan server: a home with two rooms and their things, the
AI's answers, what `/upload-scan` says and which video stages the server has. So a picture never shows a scan that
another spec left on the server. Everything drawn is the app's own.

## mobile/: 393×852 at 2× (iPhone 15 metrics), unless noted

They are in the order a person meets them. The screens' words and states are tested in the `mock-footprint-*` specs.

| File | Screen |
| --- | --- |
| `01-welcome.png` | The first run, in the app |
| `02-your-first-room.png` | The first run's second page: how to walk a room and whether to send photos for 3D |
| `03-home-empty.png` | Home before anything has been scanned |
| `04-home.png` | Home with two rooms, their things and the ways to scan |
| `05-your-places.png` | Your places |
| `06-new-place.png` | New place |
| `07-camera-first-seconds.png` | The camera as a walk starts |
| `08-camera-walking.png` | The camera with things found and labelled |
| `09-things.png` | Things, opened during the walk |
| `10-more.png` | More, opened during the walk |
| `11-leave-this-scan.png` | Back during a walk asks first |
| `12-finish.png` | Finish: what the walk found, the room's name and where it saves |
| `13-saved.png` | The Room page a save opens, with its toast |
| `14-saved-on-this-phone.png` | Finish with no connection |
| `15-server-refused.png` | Finish when the server refuses the scan |
| `16-room-page.png` | A room opened from Home |
| `17-video.png` | Scan from a video, with a video chosen |
| `18-settings.png` | Settings |
| `19-motion-off.png` | Safari was refused motion, so the walk can't start |
| `20-new-place-small.png` | New place at **375×667** (iPhone SE metrics) |
| `21-new-place-keyboard.png` | The same sheet at **375×340**, a simulated keyboard. See below |
| `measurements.json` | Where New place and its button end at each of the three sizes |

## Does New place fit a small phone?

Someone reported that the old form, Create New Place Project, didn't and it ended 23 px past the bottom once a
keyboard was up. New place (wave 29, ticket 0004) fits all three, from `measurements.json`:

| Viewport | Sheet height | Save place ends at | Below the fold? |
| --- | --- | --- | --- |
| 393×852 (iPhone 15) | 375 px | 840 px | no |
| 375×667 (iPhone SE) | 375 px | 655 px | no |
| 375×340 (keyboard simulated) | 204 px | 328 px | no, the form scrolls above the button |

iOS Safari leaves roughly 340 px on an SE with its keyboard up. Headless Chromium has no keyboard, so the height is
set directly. No one has checked this on an iPhone.
