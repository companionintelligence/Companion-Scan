# UI flow screenshots

For pairing, Ask Companion and editor evidence, start with the [current screen tour](../images/screens/current/README.md). The gallery below uses browser fixtures. Verify [camera input, voice and save receipts](../testing/SCAN_CONTROLS.md) separately on each target.

[Current screen tour](../images/screens/current/README.md) · [Scan a room](../product/SCAN_A_ROOM.md) · [Rehearse Ask Companion](../product/SCANNER_REHEARSALS.md)

| Start a walk | Review things | Save the room | Recover offline |
| --- | --- | --- | --- |
| [![Walk](mobile/08-camera-walking.png)](mobile/08-camera-walking.png) | [![Things](mobile/09-things.png)](mobile/09-things.png) | [![Finish](mobile/12-finish.png)](mobile/12-finish.png) | [![Local save](mobile/14-saved-on-this-phone.png)](mobile/14-saved-on-this-phone.png) |

Use Node 26 and Playwright Chromium. From the repository root, start the [isolated capture runner](../../tests/support/refresh-gallery.ts).

```bash
npm run docs:screens
```

The [mobile spec](../../tests/mock-ui-mobile.spec.ts) writes `mobile/`, including `measurements.json`. The [desktop spec](../../tests/mock-ui-desktop.spec.ts) writes `desktop/`. Ordinary Playwright runs write to test output. Set `SCAN_SCREENSHOT_DIR` to collect these two specs in a scratch directory.

## What produced these

The phone screens use the scripted 8th Wall mock (`?mock=xr8`). Its coloured blocks stand in for camera input. The [older phone app captures](../../README.md#phone-apps) came from simulators and emulators.

`mock-ui-mobile` makes up what the app would read from a Scan server: a home with two rooms and their things, the
AI's answers, what `/upload-scan` says and which video stages the server has. So a picture never shows a scan that
another spec left on the server. Everything drawn is the app's own.

## mobile/: 393×852 at 2× (iPhone 15 metrics), unless noted

They are in the order a person meets them. The screens' words and states are tested in the `mock-footprint-*` specs.

| Open | Screen |
| --- | --- |
| [01](mobile/01-welcome.png) | The first run, in the app |
| [02](mobile/02-your-first-room.png) | The first run's second page: how to walk a room and whether to send photos for 3D |
| [03](mobile/03-home-empty.png) | Home before anything has been scanned |
| [04](mobile/04-home.png) | Home with two rooms, their things and the ways to scan |
| [05](mobile/05-your-places.png) | Your places |
| [06](mobile/06-new-place.png) | New place |
| [07](mobile/07-camera-first-seconds.png) | The camera as a walk starts |
| [08](mobile/08-camera-walking.png) | The camera with things found and labelled |
| [09](mobile/09-things.png) | Things, opened during the walk |
| [10](mobile/10-more.png) | More, opened during the walk |
| [11](mobile/11-leave-this-scan.png) | Back during a walk asks first |
| [12](mobile/12-finish.png) | Finish: what the walk found, the room's name and where it saves |
| [13](mobile/13-saved.png) | The Room page a save opens, with its toast |
| [14](mobile/14-saved-on-this-phone.png) | Finish with no connection |
| [15](mobile/15-server-refused.png) | Finish when the server refuses the scan |
| [16](mobile/16-room-page.png) | A room opened from Home |
| [17](mobile/17-video.png) | Scan from a video, with a video chosen |
| [18](mobile/18-settings.png) | Settings |
| [19](mobile/19-motion-off.png) | Safari was refused motion, so the walk can't start |
| [20](mobile/20-new-place-small.png) | New place at **375×667** (iPhone SE metrics) |
| [21](mobile/21-new-place-keyboard.png) | The same sheet at **375×340**, a simulated keyboard. See below |
| [Measurements](mobile/measurements.json) | Where New place and its button end at each of the three sizes |

## desktop/: the editor at 1440×900

The [desktop spec](../../tests/mock-ui-desktop.spec.ts) opens generated test scans in the default world. **Unassigned** means the scans have no room assignment. The street map shows the empty state without a basemap. For a named room and its contents, see [the sample Home](../images/screens/current/editor.png).

[![Editor with a generated room and the layer menu open](desktop/06-show.png)](desktop/06-show.png)

| Open | Screen |
| --- | --- |
| [01](desktop/01-editor-overview.png) | Editor overview with unassigned scans and the Rooms panel |
| [02](desktop/02-room-scans.png) | Unassigned scans and their review prompts |
| [03](desktop/03-place-settings.png) | Place settings |
| [04](desktop/04-scan.png) | A scan and what can be made from it |
| [05](desktop/05-splat-toolbox.png) | The photo-real 3D tools, under Advanced on a scan |
| [06](desktop/06-show.png) | Show: what the view draws |
| [07](desktop/07-plan.png) | Plan: from straight above |
| [08](desktop/08-measure.png) | Measure, with the strip that says what to do next |
| [09](desktop/09-street-map.png) | Street map with no basemap configured |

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
