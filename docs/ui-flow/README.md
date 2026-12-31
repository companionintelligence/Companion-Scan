# UI flow screenshots

[First scan](#first-scan) · [Phone and tablet](#phone-and-tablet) · [Home in 3D](#home-in-3d) · [Quick capture](#quick-capture) · [Save and recover](#save-and-recover) · [Small screens](#does-new-place-fit-a-small-phone) · [Desktop editor](#desktop-editor) · [Reproduce](#what-produced-these)

Use these 52 screens to find a control, compare layouts or check the outcome of a save. Open any image at full size. The app ran in Chromium with synthetic rooms and scripted camera input. The coloured blocks in the walk stand in for furniture.

[Pairing and Ask Companion](../images/screens/current/README.md) · [Device gallery](../images/screens/devices/README.md) · [Browser tools](../images/screens/browser/README.md) · [Scan a room](../product/SCAN_A_ROOM.md) · [Camera, voice and save checks](../testing/SCAN_CONTROLS.md)

## First scan

Start in **Places** if you have several spaces. Open the Place you want or choose **New place**. A Place holds rooms and their visits. For a second walk through the same kitchen, keep the same Place.

| 01 · Welcome | 02 · Walk and photo choices | 03 · Empty Home |
| --- | --- | --- |
| [![Start a first room scan](mobile/01-welcome.png)](mobile/01-welcome.png) | [![First walk instructions with the server photo choice](mobile/02-your-first-room.png)](mobile/02-your-first-room.png) | [![Home before the first walk](mobile/03-home-empty.png)](mobile/03-home-empty.png) |
| **04 · Rooms awaiting alignment** | **05 · Switch Places** | **06 · Name a Place** |
| [![Two rooms still to line up](mobile/04-home.png)](mobile/04-home.png) | [![Places with List and Map controls](mobile/05-your-places.png)](mobile/05-your-places.png) | [![New place sheet and Save place](mobile/06-new-place.png)](mobile/06-new-place.png) |

Choose **Scan a room**. Follow the floor prompt, move slowly, then open **Things** to check a sighting. **More** includes the photo controls. The back action asks before leaving a walk.

| 07 · Begin moving | 08 · Check labels | 09 · Review Things |
| --- | --- | --- |
| [![Camera guidance at the start](mobile/07-camera-first-seconds.png)](mobile/07-camera-first-seconds.png) | [![Desk and monitor tags over scripted camera input](mobile/08-camera-walking.png)](mobile/08-camera-walking.png) | [![Things found on the walk](mobile/09-things.png)](mobile/09-things.png) |
| **10 · Walk options** | **11 · Leave or keep scanning** | **22 · Choose a model in Ask** |
| [![More options during a walk](mobile/10-more.png)](mobile/10-more.png) | [![Confirmation before leaving the walk](mobile/11-leave-this-scan.png)](mobile/11-leave-this-scan.png) | [![Ask Companion with AI model choices expanded](mobile/22-live-model.png)](mobile/22-live-model.png) |

## Phone and tablet

The same example Home has 25 marked things and one without a position. Tap a marker for its name. Open **Things** to find items by room, including the item without a marker. Use the arrow beside **Scan a room** for more ways to scan.

| Compare | Plan | Pick the sofa | More ways to scan |
| --- | --- | --- | --- |
| Phone | [![Phone Home plan](mobile/glance.png)](mobile/glance.png) | [![Sofa selected on phone](mobile/glance-picked.png)](mobile/glance-picked.png) | [![Phone scan choices](mobile/glance-ways.png)](mobile/glance-ways.png) |
| Tablet | [![Tablet Home plan](tablet/glance.png)](tablet/glance.png) | [![Sofa selected on tablet](tablet/glance-picked.png)](tablet/glance-picked.png) | [![Tablet scan choices](tablet/glance-ways.png)](tablet/glance-ways.png) |

| Compare | Things by room | Places before selection | Ask AI about Home |
| --- | --- | --- | --- |
| Phone | [![Things on phone](mobile/glance-things.png)](mobile/glance-things.png) | [![Choose a Place on phone](mobile/glance-places.png)](mobile/glance-places.png) | [![Ask AI on phone](mobile/glance-ask.png)](mobile/glance-ask.png) |
| Tablet | [![Things on tablet](tablet/glance-things.png)](tablet/glance-things.png) | [![Choose a Place on tablet](tablet/glance-places.png)](tablet/glance-places.png) | [![Ask AI on tablet](tablet/glance-ask.png)](tablet/glance-ask.png) |

The [Home checks](../../tests/mock-footprint-home.spec.ts) exercise both widths. They check that the action bar stays on one row, that each button is at least 44 × 44 CSS pixels and that **Ask AI** opens on the selected Place. These views use 390 × 844 and 1024 × 1366 CSS pixels.

## Home in 3D

Choose **See in 3D** on Home. Tap a room name to dim the others, then choose **Open Living room** to inspect that room. Here the bedroom still needs **Line up**, so the shared view and plan leave it out. In **Plan**, pinch to enlarge the drawing while the controls stay in place.

| See in 3D | Pick a room | Plan | Pinch to zoom |
| --- | --- | --- | --- |
| [![Three labelled rooms with a separate Bedroom alignment prompt](mobile/home-in-3d.png)](mobile/home-in-3d.png) | [![Living room selected with 18 things and Open Living room](mobile/room-picked.png)](mobile/room-picked.png) | [![Rough plan of Hall, Living room and Kitchen](mobile/plan.png)](mobile/plan.png) | [![Zoomed plan with the toolbar still visible](mobile/plan-zoomed.png)](mobile/plan-zoomed.png) |

The [3D Home checks](../../tests/mock-footprint-home-3d.spec.ts) open a generated Place at 411 × 960, check the room labels against object labels and confirm that the page itself stays at 1× zoom.

## Quick capture

Use **More ways to scan → Quick capture** for one observation. A photo, video, imported file or voice note can have a title and checklist. Here the owner used **Arrow** to mark an example fitting. **Saved on this device** means the draft is local. To send it later, reopen **Inbox** with the same account, open the observation and choose **Send**. Check for **Received by server**.

| Start a capture | Check the receipt |
| --- | --- |
| [<img src="mobile/quick-capture.png" width="235" alt="Quick capture with Photo, Video, Import, Voice and the visit checklist">](mobile/quick-capture.png) | [<img src="mobile/quick-receipt.png" width="235" alt="Marked Supply line example with Received by server, Visit brief and Preview and share">](mobile/quick-receipt.png) |

The [Quick capture check](../../tests/mock-quick-capture.spec.ts) uses a 390 × 844 viewport and a generated image. It verifies that the second account sees an empty inbox and the first account can send the original mark and checklist. The example server address and receipt time come from that local test.

## Save and recover

On **Finish**, check both the room name and the destination. The tablet check enters **Study**, rotates the viewport and saves. The room page must reopen under the same name.

| Tablet · New place | Tablet · Finish in portrait | Tablet · Finish in landscape |
| --- | --- | --- |
| [![Tablet form with Studio entered](tablet/01-new-place.png)](tablet/01-new-place.png) | [![Study and Save room on a portrait tablet](tablet/02-finish.png)](tablet/02-finish.png) | [![Study and Save room survive rotation](tablet/03-finish-landscape.png)](tablet/03-finish-landscape.png) |

| 12 · Name and destination | 13 · Server accepted | 14 · Local copy | 15 · Server refused |
| --- | --- | --- | --- |
| [![Office ready to save](mobile/12-finish.png)](mobile/12-finish.png) | [![Office saved on its room page](mobile/13-saved.png)](mobile/13-saved.png) | [![Saved on this phone during an outage](mobile/14-saved-on-this-phone.png)](mobile/14-saved-on-this-phone.png) | [![Server refusal with Try again and Scans on this phone](mobile/15-server-refused.png)](mobile/15-server-refused.png) |

A save confirms where the walk went. Check the room page for missing floor coverage before relying on a plan. If the phone kept the only copy, use **Scans on this phone** to retry on the original server. [How to check a save](../product/SCAN_A_ROOM.md#check-the-save)

| 16 · Reopen a room | 17 · Review a video | 18 · Check the server | 19 · Motion denied |
| --- | --- | --- | --- |
| [![Saved Living room and its tags](mobile/16-room-page.png)](mobile/16-room-page.png) | [![Video selected before sending](mobile/17-video.png)](mobile/17-video.png) | [![Settings with server and photo options](mobile/18-settings.png)](mobile/18-settings.png) | [![Simulated motion permission refusal](mobile/19-motion-off.png)](mobile/19-motion-off.png) |

## Does New place fit a small phone?

**Save place** stays 12 CSS pixels above the bottom of each test viewport. The shorter sheet lets the form scroll above the button. Chromium simulated the keyboard by reducing the viewport height. The on-screen keyboard and system insets still need [device checks](../testing/SCAN_CONTROLS.md).

| 06 · Standard | 20 · Small | 21 · Keyboard simulated |
| --- | --- | --- |
| [![New place at 393 by 852](mobile/06-new-place.png)](mobile/06-new-place.png) | [![New place at 375 by 667](mobile/20-new-place-small.png)](mobile/20-new-place-small.png) | [![Save place visible at 375 by 340](mobile/21-new-place-keyboard.png)](mobile/21-new-place-keyboard.png) |

| Viewport | Sheet height | Save place bottom |
| --- | --- | --- |
| 393 × 852 | 375 px | 840 px |
| 375 × 667 | 375 px | 655 px |
| 375 × 340 | 204 px | 328 px |

[Measurements](mobile/measurements.json) · [Tablet dialog checks](../../tests/mock-tablet-dialogs.spec.ts)

## Desktop editor

Open a Place in the editor to check the scans, review a model or measure. The generated scans here appear under **Unassigned** because they have no room assignment. [Open a named room and inspect evidence](../images/screens/current/README.md#ask-find-and-verify).

| 01 · Overview | 02 · Room scans | 03 · Place settings |
| --- | --- | --- |
| [![Rooms beside the generated 3D scene](desktop/01-editor-overview.png)](desktop/01-editor-overview.png) | [![Unassigned scans and review prompts](desktop/02-room-scans.png)](desktop/02-room-scans.png) | [![Selected Place settings](desktop/03-place-settings.png)](desktop/03-place-settings.png) |
| **04 · Scan details** | **05 · Advanced 3D tools** | **06 · Show layers** |
| [![Review and processing options for a scan](desktop/04-scan.png)](desktop/04-scan.png) | [![Advanced splat tools](desktop/05-splat-toolbox.png)](desktop/05-splat-toolbox.png) | [![Layer switches under Show](desktop/06-show.png)](desktop/06-show.png) |
| **07 · Plan** | **08 · Measure** | **09 · Offline pin, no basemap** |
| [![Top-down plan](desktop/07-plan.png)](desktop/07-plan.png) | [![Measure strip prompts for the next point](desktop/08-measure.png)](desktop/08-measure.png) | [![Street map drawer with a pin on a blank field because tiles are disabled](desktop/09-street-map.png)](desktop/09-street-map.png) |

## What produced these

Use Node 26 at the repository root. The [capture runner](../../tests/support/refresh-gallery.ts) starts a temporary server and local web app, seeds generated rooms and stages the full set before copying into the gallery, [screen tour](../images/screens/current/README.md) and [scan controls](../product/SCAN_A_ROOM.md).

```bash
npm ci
npx playwright install chromium
npm run docs:screens
```

- The [phone and tablet tests](../../tests/mock-ui-mobile.spec.ts) script camera input, motion access, model choices and upload responses. Numbered phone views use 393 × 852 CSS pixels at 2× unless marked. Tablet Finish uses 1024 × 1366 and 1366 × 1024.
- The [desktop test](../../tests/mock-ui-desktop.spec.ts) opens the web editor at 1440 × 900. The runner sets `MAP_TILE_SOURCE=none` so no tile provider receives location requests.
- Ordinary Playwright runs keep images under test output. Set `SCAN_SCREENSHOT_DIR` to a scratch directory for the numbered tests or `SHOTS` for Home comparisons and 3D plans. The runner also copies the Quick capture form and receipt from the offline test output. The full runner keeps its own staging directory. Review the captures before committing.
