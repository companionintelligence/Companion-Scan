# UI flow screenshots

Ordinary Playwright runs keep screenshots and mobile layout measurements in the test output directory. Use `SCAN_SCREENSHOT_DIR` to collect the galleries together. Point it at a scratch directory to review the images before updating the docs.

To refresh this gallery, start a mock API and Vite with a seeded world and a saved Place. From the repository root, run the following command against those test servers.

```bash
SCAN_SCREENSHOT_DIR=docs/ui-flow npx playwright test --project=chromium-mock mock-ui-mobile mock-ui-desktop --workers=1
```

The [mobile spec](../../tests/mock-ui-mobile.spec.ts) writes `mobile/`, including `measurements.json`. The [desktop spec](../../tests/mock-ui-desktop.spec.ts) writes `desktop/`. To refresh only one gallery, pass only its spec name. A single worker keeps the two specs from interleaving their scans.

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

## desktop/: the editor at 1440×900

The [desktop spec](../../tests/mock-ui-desktop.spec.ts) takes them on the mock's own home, so the furniture is coloured blocks.

| File | Screen |
| --- | --- |
| `01-editor-overview.png` | A place: the plan and the rooms on the left, the rooms in 3D |
| `02-room-scans.png` | A room's scans, each with what to check |
| `03-place-settings.png` | Place settings |
| `04-scan.png` | A scan and what can be made from it |
| `05-splat-toolbox.png` | The photo-real 3D tools, under Advanced on a scan |
| `06-show.png` | Show: what the view draws |
| `07-plan.png` | Plan: from straight above |
| `08-measure.png` | Measure, with the strip that says what to do next |
| `09-street-map.png` | The street map of the places |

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
